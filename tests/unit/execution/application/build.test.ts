/**
 * Unit tests for the request builder: the four stages and the two ways out of them.
 *
 * This is the pipeline's public entry point, so the tests here are about the *seams between* stages rather than about
 * rules — which stage's issues come first, whether a refusal carries a request at all, and whether the value that comes
 * back is sealed. The rules themselves are covered beside their own file; repeating them here would produce a second,
 * slower copy of `validate.test.ts`.
 *
 * Everything asserted against `EXECUTION_DEFAULTS` or `EXECUTION_LIMITS` rather than a literal, so a policy change
 * updates one file and no test starts failing for the right reason at the wrong place.
 */
import { describe, expect, it, vi } from "vitest";

import {
  FIXED_TIMESTAMP,
  brokenClock,
  fixedClock,
  issueCodes,
  makeInput,
  resolvedSecrets,
  stagingEnvironment,
  type MakeInputOverrides,
} from "../../../helpers/execution-request.js";

import type { Clock } from "~/core/application/ports.js";
import { ExecutionMode } from "~/core/domain/execution.js";
import {
  buildExecutionRequest,
  createExecutionRequestBuilder,
} from "~/execution/application/build.js";
import type { CypressExecutionRequest } from "~/execution/domain/contracts.js";
import { EXECUTION_REQUEST_CONTRACT_VERSION } from "~/execution/domain/contracts.js";
import { EXECUTION_DEFAULTS } from "~/execution/domain/defaults.js";
import { EXECUTION_LIMITS } from "~/execution/domain/policy.js";

/** The outcome for an input built from the shared fixture. */
function outcome(
  overrides: MakeInputOverrides = {},
  clock: Clock = fixedClock,
) {
  return buildExecutionRequest(makeInput(overrides), { clock });
}

/** The request, for the cases that expect one. Fails loudly rather than returning `undefined`. */
function request(
  overrides: MakeInputOverrides = {},
  clock: Clock = fixedClock,
): CypressExecutionRequest {
  const result = outcome(overrides, clock);

  if (!result.ok) {
    throw new Error(
      `Expected a valid request, received: ${issueCodes(result).join(", ")}`,
    );
  }

  return result.request;
}

/** A clock that counts how often the pipeline asks it what time it is. */
function countingClock(): {
  readonly clock: Clock;
  readonly reads: () => number;
} {
  let reads = 0;

  return {
    clock: {
      now: () => {
        reads += 1;
        return new Date(FIXED_TIMESTAMP);
      },
      monotonicMs: () => 0,
    },
    reads: () => reads,
  };
}

/* -------------------------------------------------------------------------- */
/* The happy path                                                              */
/* -------------------------------------------------------------------------- */

describe("buildExecutionRequest: a valid request", () => {
  it("returns the sealed request with every field resolved", () => {
    const built = request();

    expect(built.contractVersion).toBe(EXECUTION_REQUEST_CONTRACT_VERSION);
    expect(built.executionId).toBe("run-20261203-0500");
    expect(built.requestedAt).toBe(FIXED_TIMESTAMP);
    expect(built.projectRoot).toBe("/tmp/qat-project");
    expect(built.environment).toBe("staging");
    expect(built.mode).toBe(ExecutionMode.Headless);
    expect(built.browser).toStrictEqual({ name: "electron", channel: null });
    expect(built.specSelection).toStrictEqual({ kind: "all" });
    expect(built.options).toStrictEqual({ ...EXECUTION_DEFAULTS.options });
    expect(built.cypressConfigFile).toBeNull();
    expect(built.arguments).toStrictEqual([]);
  });

  it("records exactly one origin per option, and no legacy keys", () => {
    const built = request({ user: { timeoutMs: 120_000 } });

    // The full key set, rather than a spot check. `timeout` used to be its own option and was folded into `options`;
    // asserting the complete list is what would catch it being reintroduced through a widened type or a cast, which a
    // `toBeUndefined()` on a single key cannot do — and cannot even be written, since that key no longer exists.
    expect(Object.keys(built.provenance).sort()).toStrictEqual([
      "arguments",
      "browser",
      "cypressConfigFile",
      "environment",
      "mode",
      "options",
      "resolvedEnvironment",
      "specSelection",
    ]);

    expect(built.provenance.options).toBe("user");
    expect(built.provenance.mode).toBe("default");
    expect(built.provenance.environment).toBe("environment-profile");
  });

  it("derives the timestamp from the supplied clock", () => {
    const clock: Clock = {
      now: () => new Date("2026-01-02T03:04:05.678Z"),
      monotonicMs: () => 0,
    };

    expect(request({}, clock).requestedAt).toBe("2026-01-02T03:04:05.678Z");
  });

  it("returns a deep-frozen request", () => {
    const built = request();

    expect(Object.isFrozen(built)).toBe(true);
    expect(Object.isFrozen(built.browser)).toBe(true);
    expect(Object.isFrozen(built.specSelection)).toBe(true);
    expect(Object.isFrozen(built.options)).toBe(true);
    expect(Object.isFrozen(built.arguments)).toBe(true);
    expect(Object.isFrozen(built.provenance)).toBe(true);
  });

  it("carries the resolved environment by reference, with its secrets still redacted", () => {
    const resolved = stagingEnvironment({
      secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
    });

    const built = request({ environment: { id: "staging", resolved } });

    expect(built.resolvedEnvironment).toBe(resolved);
    expect(JSON.stringify(built)).not.toContain("super-secret");
  });

  it("survives a JSON round-trip when no environment was resolved", () => {
    const built = request({ environment: { id: "staging", resolved: null } });

    // A request that *does* carry secrets is deliberately not round-trippable — the container serialises to
    // `[redacted]`, so the copy differs from the original by design. This case covers the shape everything else relies
    // on: no `undefined` values, no class instances, no Maps.
    expect(JSON.parse(JSON.stringify(built))).toStrictEqual(built);
  });
});

/* -------------------------------------------------------------------------- */
/* Refusals                                                                    */
/* -------------------------------------------------------------------------- */

describe("buildExecutionRequest: refusals", () => {
  it("refuses a broken clock without throwing", () => {
    const refused = outcome({}, brokenClock);

    expect(() => outcome({}, brokenClock)).not.toThrow();
    expect(issueCodes(refused)).toStrictEqual(["requested-at-invalid"]);
  });

  it("refuses a clock that does not return a Date", () => {
    // Defensive: the port says `Date`, a future implementation may disagree, and the pipeline must answer with an issue
    // rather than with `undefined.toISOString()`.
    const notADate = {
      now: () => "soon",
      monotonicMs: () => 0,
    } as unknown as Clock;

    expect(issueCodes(outcome({}, notADate))).toStrictEqual([
      "requested-at-invalid",
    ]);
  });

  it("returns issues instead of a request", () => {
    const refused = outcome({ user: { timeoutMs: 999 } });

    expect(refused.ok).toBe(false);
    expect("request" in refused).toBe(false);
  });

  it("freezes the issues it returns", () => {
    const refused = outcome({ user: { timeoutMs: 999 } });

    expect(refused.ok).toBe(false);
    if (refused.ok) return;

    expect(Object.isFrozen(refused.issues)).toBe(true);
  });

  it("reports a schema fault by code", () => {
    expect(issueCodes(outcome({ user: { timeoutMs: 999 } }))).toStrictEqual([
      "timeout-out-of-range",
    ]);
  });

  it("reports resolution faults before schema faults", () => {
    // Both stages fail here. A malformed flag list is the likelier cause of a bad request, and the order is part of the
    // contract: the same input must always produce the same sequence of codes.
    const refused = outcome({ user: { arguments: ["--dev"], timeoutMs: 999 } });

    expect(issueCodes(refused)).toStrictEqual([
      "argument-unknown",
      "timeout-out-of-range",
    ]);
  });

  it("refuses the smallest allowed budget when the default grace would not fit", () => {
    // The two-field coupling from the policy table, at the level a caller experiences it.
    expect(
      issueCodes(
        outcome({ user: { timeoutMs: EXECUTION_LIMITS.minTimeoutMs } }),
      ),
    ).toStrictEqual(["termination-grace-exceeds-timeout"]);
  });

  it("accepts the smallest allowed budget once the grace fits inside it", () => {
    const accepted = outcome({
      user: { timeoutMs: EXECUTION_LIMITS.minTimeoutMs, terminationGraceMs: 0 },
    });

    expect(accepted.ok).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Mapping                                                                     */
/* -------------------------------------------------------------------------- */

describe("buildExecutionRequest: mapping", () => {
  it("turns paired tokens into structured arguments", () => {
    const built = request({
      user: { arguments: ["--tag", "smoke", "--parallel"] },
    });

    expect(built.arguments).toStrictEqual([
      { flag: "--tag", value: "smoke", source: "user" },
      { flag: "--parallel", value: null, source: "user" },
    ]);
  });

  it("records configuration as the source when the tokens came from configuration", () => {
    const built = request({ configuration: { arguments: ["--tag", "smoke"] } });

    expect(built.arguments[0]?.source).toBe("configuration");
    expect(built.provenance.arguments).toBe("configuration");
  });

  it("keeps a browser channel", () => {
    const built = request({
      user: { browser: { name: "chrome", channel: "canary" } },
    });

    expect(built.browser).toStrictEqual({ name: "chrome", channel: "canary" });
  });

  it("copies the nested objects rather than handing back the defaults table", () => {
    const built = request();

    // Sealing freezes whatever it is given, so an aliased default would become a frozen default shared by every later
    // request in the process: a change to one would have looked like a change to all of them.
    expect(built.browser).not.toBe(EXECUTION_DEFAULTS.browser);
    expect(built.specSelection).not.toBe(EXECUTION_DEFAULTS.specSelection);
    expect(built.options).not.toBe(EXECUTION_DEFAULTS.options);
    expect(built.arguments).not.toBe(EXECUTION_DEFAULTS.arguments);
  });
});

/* -------------------------------------------------------------------------- */
/* The bound builder                                                           */
/* -------------------------------------------------------------------------- */

describe("createExecutionRequestBuilder", () => {
  it("binds the clock once and takes only input afterwards", () => {
    const build = createExecutionRequestBuilder(fixedClock);
    const result = build(makeInput());

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.request.requestedAt).toBe(FIXED_TIMESTAMP);
  });

  it("reads the clock exactly once per build", () => {
    const { clock, reads } = countingClock();
    const build = createExecutionRequestBuilder(clock);

    build(makeInput());
    build(makeInput());

    // Once per build, not once per field: a timestamp is one fact, and reading it twice is how a request ends up with a
    // start and an end that are not the same moment.
    expect(reads()).toBe(2);
  });

  it("refuses through the same path as the unbound builder", () => {
    const build = createExecutionRequestBuilder(brokenClock);

    expect(issueCodes(build(makeInput()))).toStrictEqual([
      "requested-at-invalid",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Purity                                                                      */
/* -------------------------------------------------------------------------- */

describe("buildExecutionRequest: purity", () => {
  it("is deterministic for the same input and clock", () => {
    expect(outcome()).toStrictEqual(outcome());
  });

  it("does not read the ambient environment", () => {
    const original = process.env;

    process.env = new Proxy(
      {},
      {
        get: () => {
          throw new Error("the request pipeline must not read process.env");
        },
      },
    );

    try {
      expect(outcome().ok).toBe(true);
    } finally {
      process.env = original;
    }
  });

  it("does not consult the machine clock", () => {
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("the request pipeline must use the injected clock");
    });

    try {
      expect(outcome().ok).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });

  it("does not mutate the input it was given", () => {
    const input = makeInput({ user: { arguments: ["--tag", "smoke"] } });

    buildExecutionRequest(input, { clock: fixedClock });

    expect(input.user).toStrictEqual({ arguments: ["--tag", "smoke"] });
  });
});
