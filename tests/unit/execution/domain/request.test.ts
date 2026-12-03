/**
 * Unit tests for the request domain helpers: sealing, projection, hand-off, summary.
 *
 * What this file deliberately does *not* test: whether a request is valid. That is the schema's job and lives beside it.
 * These tests start from a request that already passed validation — built by the real pipeline through the shared helper,
 * so a fixture cannot describe a shape the pipeline would never produce — and then ask only what this module does to it.
 *
 * The redaction tests read as blobs on purpose. `JSON.stringify(request)` and `JSON.stringify(metadata)` are exactly the
 * two mistakes a future contributor will make in a log line, so both are asserted to be safe rather than trusted to be.
 */
import { describe, expect, it } from "vitest";

import {
  FIXED_TIMESTAMP,
  buildOrFail,
  makeInput,
  resolvedSecrets,
  specificationPatterns,
  stagingEnvironment,
} from "../../../helpers/execution-request.js";

import { BaseUrlSource, ExecutionMode } from "~/core/domain/execution.js";
import type { CypressExecutionRequest } from "~/execution/domain/contracts.js";
import { EXECUTION_DEFAULTS } from "~/execution/domain/defaults.js";
import {
  describeExecutionRequest,
  sealExecutionRequest,
  toCoreExecutionRequest,
  toExecutionMetadata,
} from "~/execution/domain/request.js";

/** A request that passed the real schema, for the cases that do not care how it was built. */
function validRequest(
  input: Parameters<typeof buildOrFail>[0] = makeInput(),
): CypressExecutionRequest {
  return buildOrFail(input);
}

/* -------------------------------------------------------------------------- */
/* Sealing                                                                     */
/* -------------------------------------------------------------------------- */

describe("sealExecutionRequest", () => {
  it("freezes the request and every nested value", () => {
    const request = validRequest(
      makeInput({
        user: {
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
          arguments: ["--tag", "smoke"],
          specSelection: {
            kind: "specs",
            specPatterns: specificationPatterns(2),
          },
        },
      }),
    );

    const sealed = sealExecutionRequest(request);

    expect(Object.isFrozen(sealed)).toBe(true);
    expect(Object.isFrozen(sealed.browser)).toBe(true);
    expect(Object.isFrozen(sealed.specSelection)).toBe(true);
    expect(Object.isFrozen(sealed.options)).toBe(true);
    expect(Object.isFrozen(sealed.arguments)).toBe(true);
    expect(Object.isFrozen(sealed.arguments[0])).toBe(true);
    expect(Object.isFrozen(sealed.provenance)).toBe(true);
  });

  it("refuses a mutation after sealing", () => {
    const sealed = sealExecutionRequest(validRequest());

    const mutate = (): void => {
      (sealed as unknown as { mode: string }).mode = ExecutionMode.Interactive;
    };

    expect(mutate).toThrow(TypeError);
  });

  it("refuses a push after sealing", () => {
    const sealed = sealExecutionRequest(validRequest());

    const mutate = (): void => {
      (sealed.arguments as unknown as unknown[]).push({});
    };

    expect(mutate).toThrow(TypeError);
  });

  it("is idempotent: sealing a sealed request returns the same reference", () => {
    const sealed = sealExecutionRequest(validRequest());

    expect(sealExecutionRequest(sealed)).toBe(sealed);
  });

  it("leaves the secret container intact rather than walking into it", () => {
    const request = validRequest(
      makeInput({
        environment: {
          id: "staging",
          resolved: stagingEnvironment({
            secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
          }),
        },
      }),
    );

    const sealed = sealExecutionRequest(request);

    // Still frozen, and still usable by the one caller allowed to read values: the framework adapter.
    expect(Object.isFrozen(sealed.resolvedEnvironment?.secrets)).toBe(true);
    expect(
      sealed.resolvedEnvironment?.secrets.entriesForFramework(),
    ).toStrictEqual([["API_TOKEN", "super-secret"]]);
  });

  it("makes the whole request safe to stringify", () => {
    const sealed = sealExecutionRequest(
      validRequest(
        makeInput({
          environment: {
            id: "staging",
            resolved: stagingEnvironment({
              secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
            }),
          },
        }),
      ),
    );

    const serialised = JSON.stringify(sealed);

    expect(serialised).not.toContain("super-secret");
    expect(serialised).toContain("[redacted]");
  });
});

/* -------------------------------------------------------------------------- */
/* Metadata projection                                                         */
/* -------------------------------------------------------------------------- */

describe("toExecutionMetadata", () => {
  it("projects every field a stored record needs", () => {
    const request = validRequest(
      makeInput({
        user: {
          mode: ExecutionMode.Interactive,
          browser: { name: "chrome", channel: "canary" },
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
          arguments: ["--tag", "smoke", "--parallel"],
          specSelection: {
            kind: "specs",
            specPatterns: specificationPatterns(3),
          },
          timeoutMs: 120_000,
          retries: 2,
        },
      }),
    );

    expect(toExecutionMetadata(request)).toStrictEqual({
      contractVersion: 1,
      executionId: "run-20261203-0500",
      requestedAt: FIXED_TIMESTAMP,
      projectRoot: "/tmp/qat-project",
      environment: {
        id: "staging",
        baseUrl: "https://staging.example.test",
        baseUrlSource: BaseUrlSource.Configuration,
      },
      mode: ExecutionMode.Interactive,
      browser: { name: "chrome", channel: "canary" },
      specSelection: { kind: "specs", specPatterns: specificationPatterns(3) },
      cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
      arguments: [
        { flag: "--tag", value: "smoke" },
        { flag: "--parallel", value: null },
      ],
      options: {
        timeoutMs: 120_000,
        retries: 2,
        collectEvidence: false,
        failFast: false,
        terminationGraceMs: 10_000,
      },
      secrets: { count: 0, names: [] },
      provenance: request.provenance,
    });
  });

  it("reports names and a count for secrets, never a value", () => {
    const request = validRequest(
      makeInput({
        environment: {
          id: "staging",
          resolved: stagingEnvironment({
            variables: { API_URL: "https://staging.example.test" },
            secrets: resolvedSecrets({
              API_TOKEN: "super-secret",
              DB_PASSWORD: "hunter2",
            }),
          }),
        },
      }),
    );

    const metadata = toExecutionMetadata(request);
    const serialised = JSON.stringify(metadata);

    expect(metadata.secrets).toStrictEqual({
      count: 2,
      names: ["API_TOKEN", "DB_PASSWORD"],
    });
    expect(serialised).not.toContain("super-secret");
    expect(serialised).not.toContain("hunter2");
    // Non-secret variables do not appear at all: metadata records neither their values nor their names.
    expect(serialised).not.toContain("API_URL");
  });

  it("describes a request with no resolved environment as an explicit absence", () => {
    const request = validRequest(
      makeInput({ environment: { id: "staging", resolved: null } }),
    );

    const metadata = toExecutionMetadata(request);

    expect(metadata.environment).toStrictEqual({
      id: "staging",
      baseUrl: null,
      baseUrlSource: BaseUrlSource.None,
    });
    expect(metadata.secrets).toStrictEqual({ count: 0, names: [] });
  });

  it("falls back to the documented defaults for options the request omits", () => {
    const { options, ...rest } = validRequest();
    const withoutOptionalOptions: CypressExecutionRequest = {
      ...rest,
      options: {
        timeoutMs: options.timeoutMs,
        retries: options.retries,
        collectEvidence: options.collectEvidence,
      },
    };

    const { failFast, terminationGraceMs } = toExecutionMetadata(
      withoutOptionalOptions,
    ).options;

    // Asserted against the defaults table rather than against literals: a second copy of "10000" in a test is a second
    // place to forget when the shipped value changes.
    expect(failFast).toBe(EXECUTION_DEFAULTS.options.failFast);
    expect(terminationGraceMs).toBe(
      EXECUTION_DEFAULTS.options.terminationGraceMs,
    );
  });

  it("returns a frozen, plain-data projection", () => {
    const metadata = toExecutionMetadata(validRequest());

    expect(Object.isFrozen(metadata)).toBe(true);
    expect(Object.isFrozen(metadata.options)).toBe(true);
    expect(Object.isFrozen(metadata.arguments)).toBe(true);
    // Round-trip equality proves nothing exotic survives: no class instance, no accessor, no undefined key.
    expect(JSON.parse(JSON.stringify(metadata))).toStrictEqual(metadata);
  });

  it("is deterministic for the same request", () => {
    const request = validRequest();

    expect(toExecutionMetadata(request)).toStrictEqual(
      toExecutionMetadata(request),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Hand-off to the shared domain                                               */
/* -------------------------------------------------------------------------- */

describe("toCoreExecutionRequest", () => {
  it("maps the identifiers, selection and options onto the shared request", () => {
    const request = validRequest();
    const core = toCoreExecutionRequest(request);

    expect(core.executionId).toBe(request.executionId);
    expect(core.environment).toBe(request.environment);
    expect(core.specSelection).toBe(request.specSelection);
    expect(core.mode).toBe(request.mode);
    expect(core.options).toBe(request.options);
  });

  it("reduces the browser to its name, dropping the channel", () => {
    const request = validRequest(
      makeInput({ user: { browser: { name: "chrome", channel: "canary" } } }),
    );

    // The documented loss: core models a browser as one string, and the adapter reads the channel from this module.
    expect(toCoreExecutionRequest(request).browser).toBe("chrome");
  });

  it("omits the resolved environment rather than passing null through", () => {
    const core = toCoreExecutionRequest(
      validRequest(
        makeInput({ environment: { id: "staging", resolved: null } }),
      ),
    );

    expect("resolvedEnvironment" in core).toBe(false);
  });

  it("passes a resolved environment through by reference", () => {
    const request = validRequest();
    const core = toCoreExecutionRequest(request);

    expect(core.resolvedEnvironment).toBe(request.resolvedEnvironment);
  });

  it("attaches a signal only when one was supplied", () => {
    const request = validRequest();

    expect("signal" in toCoreExecutionRequest(request)).toBe(false);

    const controller = new AbortController();
    expect(toCoreExecutionRequest(request, controller.signal).signal).toBe(
      controller.signal,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Log summary                                                                 */
/* -------------------------------------------------------------------------- */

describe("describeExecutionRequest", () => {
  it("summarises a run in one line", () => {
    const summary = describeExecutionRequest(validRequest());

    expect(summary).toBe(
      "run run-20261203-0500 · environment staging · headless · electron · all specifications · 0 variable(s), 0 secret(s) · 15m budget",
    );
  });

  it("joins the browser channel when one was selected", () => {
    const request = validRequest(
      makeInput({ user: { browser: { name: "chrome", channel: "canary" } } }),
    );

    expect(describeExecutionRequest(request)).toContain("chrome:canary");
  });

  it.each([
    [{ kind: "all" } as const, "all specifications"],
    [{ kind: "suite", suite: "smoke" } as const, "suite smoke"],
    [
      { kind: "spec", specPattern: "cypress/e2e/login.cy.ts" } as const,
      "1 specification",
    ],
    [
      { kind: "specs", specPatterns: specificationPatterns(3) } as const,
      "3 specifications",
    ],
  ])(
    "describes a %o selection without listing its patterns",
    (specSelection, expected) => {
      const request = validRequest(makeInput({ user: { specSelection } }));

      expect(describeExecutionRequest(request)).toContain(expected);
    },
  );

  it.each([
    [45_000, "45s"],
    [60_000, "1m"],
    [900_000, "15m"],
  ])("renders a %ims budget as %s", (timeoutMs, expected) => {
    const request = validRequest(makeInput({ user: { timeoutMs } }));

    expect(describeExecutionRequest(request)).toContain(`${expected} budget`);
  });

  it("counts variables and secrets separately without naming either", () => {
    const request = validRequest(
      makeInput({
        environment: {
          id: "staging",
          resolved: stagingEnvironment({
            variables: {
              API_URL: "https://staging.example.test",
              REGION: "eu",
            },
            secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
          }),
        },
      }),
    );

    const summary = describeExecutionRequest(request);

    expect(summary).toContain("2 variable(s), 1 secret(s)");
    expect(summary).not.toContain("super-secret");
    expect(summary).not.toContain("API_URL");
  });

  it("is safe for a diagnostic log without a redaction pass", () => {
    const request = validRequest(
      makeInput({
        environment: {
          id: "staging",
          resolved: stagingEnvironment({
            baseUrl: "https://staging.example.test",
            secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
          }),
        },
      }),
    );

    expect(describeExecutionRequest(request)).not.toContain("super-secret");
  });
});
