/**
 * Unit tests for precedence resolution: argument pairing, the order layers win in, and the normalisation
 * that happens at the boundary.
 *
 * Two halves, and they fail for different reasons. `pairApprovedArguments` is a token-stream parser, so its tests are
 * about where a flag ends and its value begins — the index arithmetic that decides whether `--parallel --tag smoke`
 * produces a tag. `resolveExecutionCandidate` is the precedence table, so its tests are about *which layer wins* and
 * whether the winner is recorded, not about validation, which has not run yet at this stage.
 *
 * Nothing here builds a request. Resolution produces a candidate, and a candidate is allowed to hold a value the schema
 * will later refuse — so asserting on the candidate is asserting on the layer under test, which is the point.
 */
import { describe, expect, it } from "vitest";

import {
  FIXED_TIMESTAMP,
  makeInput,
  specificationPatterns,
  stagingEnvironment,
  type MakeInputOverrides,
} from "../../../helpers/execution-request.js";

import { BaseUrlSource, ExecutionMode } from "~/core/domain/execution.js";
import {
  pairApprovedArguments,
  resolveExecutionCandidate,
} from "~/execution/application/resolve.js";
import type { ExecutionRequestIssue } from "~/execution/domain/contracts.js";
import { EXECUTION_DEFAULTS } from "~/execution/domain/defaults.js";

/** Resolves an input from the shared fixture, stamped with the fixed instant. */
function resolve(overrides: MakeInputOverrides = {}) {
  return resolveExecutionCandidate(makeInput(overrides), FIXED_TIMESTAMP);
}

/** The candidate alone, for the many cases that do not care about pairing issues. */
function resolveCandidate(overrides: MakeInputOverrides = {}) {
  return resolve(overrides).candidate;
}

/** Issue codes, in the order produced. */
function codes(issues: readonly ExecutionRequestIssue[]): readonly string[] {
  return issues.map((issue) => issue.code);
}

/* -------------------------------------------------------------------------- */
/* Pairing                                                                     */
/* -------------------------------------------------------------------------- */

describe("pairApprovedArguments", () => {
  it("pairs a valued flag with the token after it, and a switch with nothing", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--tag", "smoke", "--parallel"],
      "user",
    );

    expect(issues).toStrictEqual([]);
    expect(paired).toStrictEqual([
      { flag: "--tag", value: "smoke", source: "user" },
      { flag: "--parallel", value: null, source: "user" },
    ]);
  });

  it("accepts an empty list", () => {
    expect(pairApprovedArguments([], "default")).toStrictEqual({
      arguments: [],
      issues: [],
    });
  });

  it("preserves the order the user wrote", () => {
    const { arguments: paired } = pairApprovedArguments(
      ["--group", "nightly", "--tag", "smoke", "--parallel"],
      "user",
    );

    expect(paired.map((argument) => argument.flag)).toStrictEqual([
      "--group",
      "--tag",
      "--parallel",
    ]);
  });

  it("records the layer that supplied the tokens", () => {
    const { arguments: paired } = pairApprovedArguments(
      ["--tag", "smoke"],
      "configuration",
    );

    expect(paired[0]?.source).toBe("configuration");
  });

  it("refuses a bare value that belongs to no flag", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["smoke"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-not-a-flag"]);
    expect(issues[0]?.path).toBe("arguments[0]");
    expect(paired).toStrictEqual([]);
  });

  it("refuses an inline value rather than parsing it", () => {
    // `--tag=smoke` is unambiguous to a human and ambiguous to a parser: it could be one token or two. Refusing it keeps
    // the pairing rule single — a flag is a flag, a value is the next token — instead of growing a second grammar.
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--tag=smoke"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-inline-value"]);
    expect(paired).toStrictEqual([]);
  });

  it("refuses a reserved flag and names the option that owns it", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--spec", "cypress/e2e/login.cy.ts"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-reserved"]);
    expect(issues[0]?.message).toContain("specSelection");
    expect(paired).toStrictEqual([]);
  });

  it("consumes the value of a reserved flag instead of reporting it twice", () => {
    // One mistake, one issue. The path belongs to the flag that was refused; reporting it again as "a value belonging to
    // no flag" would send the reader looking for an argument they never wrote.
    const { issues } = pairApprovedArguments(
      ["--spec", "cypress/e2e/login.cy.ts"],
      "user",
    );

    expect(issues).toHaveLength(1);
    expect(codes(issues)).toStrictEqual(["argument-reserved"]);
  });

  it("consumes the value of an unknown flag instead of reporting it twice", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--dev", "smoke"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-unknown"]);
    expect(paired).toStrictEqual([]);
  });

  it("does not consume a following flag when refusing one", () => {
    // The skip is bounded by `isFlagToken`: a refused flag may swallow its value, never the next flag.
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--spec", "--parallel"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-reserved"]);
    expect(paired).toStrictEqual([
      { flag: "--parallel", value: null, source: "user" },
    ]);
  });

  it("keeps pairing the tokens that follow a refused flag", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--spec", "cypress/e2e/login.cy.ts", "--tag", "smoke"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-reserved"]);
    expect(paired).toStrictEqual([
      { flag: "--tag", value: "smoke", source: "user" },
    ]);
  });

  it("phrases a credential flag as an action, not as a field name", () => {
    const { issues } = pairApprovedArguments(["--key", "deadbeef"], "user");

    // `resolvedEnvironment` is not an option a user can set, so the message must not point at it.
    expect(codes(issues)).toStrictEqual(["argument-reserved"]);
    expect(issues[0]?.message).toContain("secret");
    expect(issues[0]?.message).not.toContain("resolvedEnvironment");
  });

  it("refuses a flag outside the allow-list", () => {
    const { issues } = pairApprovedArguments(["--dev"], "user");

    expect(codes(issues)).toStrictEqual(["argument-unknown"]);
  });

  it("reports a repeated flag but keeps both occurrences", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--tag", "smoke", "--tag", "ci"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-duplicate"]);
    // Both are paired: the candidate describes what was written, and the schema is what refuses it. Dropping the second
    // here would make the refusal depend on which stage noticed first.
    expect(paired).toHaveLength(2);
  });

  it("refuses a value supplied to a switch, and consumes it", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--parallel", "true"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-value-unexpected"]);
    expect(paired).toStrictEqual([
      { flag: "--parallel", value: null, source: "user" },
    ]);
    // Exactly one issue: the stray token was consumed rather than re-reported as a value belonging to no flag.
    expect(issues).toHaveLength(1);
  });

  it("refuses a valued flag at the end of the list", () => {
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--tag"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-value-missing"]);
    expect(paired).toStrictEqual([]);
  });

  it("never swallows the following flag as a value", () => {
    // The failure mode this test exists for: `--parallel --tag smoke` becoming a run with no tags.
    const { arguments: paired, issues } = pairApprovedArguments(
      ["--tag", "--parallel"],
      "user",
    );

    expect(codes(issues)).toStrictEqual(["argument-value-missing"]);
    expect(paired).toStrictEqual([
      { flag: "--parallel", value: null, source: "user" },
    ]);
  });

  it("reports every structural fault in one pass", () => {
    const { issues } = pairApprovedArguments(
      ["smoke", "--dev", "--tag=ci"],
      "user",
    );

    expect(codes(issues)).toStrictEqual([
      "argument-not-a-flag",
      "argument-unknown",
      "argument-inline-value",
    ]);
  });

  it("does not mutate the tokens it was given", () => {
    const tokens = Object.freeze(["--tag", "smoke"]);

    expect(() => pairApprovedArguments(tokens, "user")).not.toThrow();
    expect(tokens).toStrictEqual(["--tag", "smoke"]);
  });

  it("is deterministic", () => {
    expect(pairApprovedArguments(["--tag", "smoke"], "user")).toStrictEqual(
      pairApprovedArguments(["--tag", "smoke"], "user"),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Precedence                                                                  */
/* -------------------------------------------------------------------------- */

describe("resolveExecutionCandidate: precedence", () => {
  it("applies every documented default when nothing is supplied", () => {
    const candidate = resolveCandidate();

    expect(candidate.mode).toBe(EXECUTION_DEFAULTS.mode);
    expect(candidate.browser).toStrictEqual({
      name: "electron",
      channel: null,
    });
    expect(candidate.specSelection).toStrictEqual({ kind: "all" });
    expect(candidate.cypressConfigFile).toBe(
      EXECUTION_DEFAULTS.cypressConfigFile,
    );
    expect(candidate.arguments).toStrictEqual([]);
    expect(candidate.options).toStrictEqual({ ...EXECUTION_DEFAULTS.options });
  });

  it("records every origin as default when nothing is supplied", () => {
    expect(resolveCandidate().provenance).toStrictEqual({
      environment: "environment-profile",
      resolvedEnvironment: "environment-profile",
      mode: "default",
      browser: "default",
      specSelection: "default",
      cypressConfigFile: "default",
      arguments: "default",
      options: "default",
    });
  });

  it("lets a user option beat resolved configuration", () => {
    const candidate = resolveCandidate({
      user: { mode: ExecutionMode.Interactive, timeoutMs: 30_000, retries: 1 },
      configuration: {
        mode: ExecutionMode.Headless,
        timeoutMs: 60_000,
        retries: 5,
      },
    });

    expect(candidate.mode).toBe(ExecutionMode.Interactive);
    expect(candidate.options.timeoutMs).toBe(30_000);
    expect(candidate.options.retries).toBe(1);
    expect(candidate.provenance.mode).toBe("user");
    expect(candidate.provenance.options).toBe("user");
  });

  it("lets resolved configuration beat the default", () => {
    const candidate = resolveCandidate({
      configuration: {
        mode: ExecutionMode.Interactive,
        browser: { name: "firefox", channel: null },
        retries: 3,
        collectEvidence: true,
      },
    });

    expect(candidate.mode).toBe(ExecutionMode.Interactive);
    expect(candidate.browser).toStrictEqual({ name: "firefox", channel: null });
    expect(candidate.options.retries).toBe(3);
    expect(candidate.options.collectEvidence).toBe(true);
    expect(candidate.provenance.mode).toBe("configuration");
    expect(candidate.provenance.browser).toBe("configuration");
    expect(candidate.provenance.options).toBe("configuration");
  });

  it("honours an explicit zero rather than falling through to configuration", () => {
    const candidate = resolveCandidate({
      user: { retries: 0 },
      configuration: { retries: 5 },
    });

    expect(candidate.options.retries).toBe(0);
    expect(candidate.provenance.options).toBe("user");
  });

  it("honours an explicit false rather than falling through to configuration", () => {
    const candidate = resolveCandidate({
      user: { failFast: false },
      configuration: { failFast: true },
    });

    expect(candidate.options.failFast).toBe(false);
  });

  it("honours an explicit empty argument list as a decision", () => {
    const candidate = resolveCandidate({
      user: { arguments: [] },
      configuration: { arguments: ["--tag", "smoke"] },
    });

    expect(candidate.arguments).toStrictEqual([]);
    expect(candidate.provenance.arguments).toBe("user");
  });

  it("has no configuration layer for the selection", () => {
    const candidate = resolveCandidate({
      user: {
        specSelection: {
          kind: "specs",
          specPatterns: specificationPatterns(2),
        },
      },
    });

    expect(candidate.specSelection).toStrictEqual({
      kind: "specs",
      specPatterns: specificationPatterns(2),
    });
    expect(candidate.provenance.specSelection).toBe("user");
  });

  it("reports the strongest origin for the compound options key", () => {
    // `retries` comes from configuration, `failFast` from the user. Recording `configuration` would blame the wrong layer
    // the first time somebody read the record to explain the run.
    const candidate = resolveCandidate({
      user: { failFast: true },
      configuration: { retries: 4 },
    });

    expect(candidate.provenance.options).toBe("user");
  });

  it("reports the configuration origin when only configuration contributes", () => {
    const candidate = resolveCandidate({
      configuration: { terminationGraceMs: 5_000 },
    });

    expect(candidate.provenance.options).toBe("configuration");
  });

  it("covers every option key exactly once", () => {
    expect(Object.keys(resolveCandidate().provenance).sort()).toStrictEqual([
      "arguments",
      "browser",
      "cypressConfigFile",
      "environment",
      "mode",
      "options",
      "resolvedEnvironment",
      "specSelection",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Normalisation                                                               */
/* -------------------------------------------------------------------------- */

describe("resolveExecutionCandidate: normalisation", () => {
  it("turns an absent browser channel into an explicit null", () => {
    const candidate = resolveCandidate({
      user: { browser: { name: "chrome" } },
    });

    // `undefined` must not reach the candidate: it would be indistinguishable from "not provided" in a frozen record.
    expect(candidate.browser).toStrictEqual({ name: "chrome", channel: null });
  });

  it("carries the resolved environment through by reference", () => {
    const resolved = stagingEnvironment({ baseUrl: "https://qa.example.test" });
    const candidate = resolveCandidate({ environment: { id: "qa", resolved } });

    expect(candidate.resolvedEnvironment).toBe(resolved);
    expect(candidate.environment).toBe("qa");
  });

  it("uses an empty identifier when no environment was reported", () => {
    const candidate = resolveCandidate({
      environment: { id: null, resolved: null },
    });

    // The schema turns this into `environment-missing`; resolution's job is to make the absence representable, not to
    // throw over it.
    expect(candidate.environment).toBe("");
    expect(candidate.resolvedEnvironment).toBeNull();
  });

  it("passes the caller-supplied identity through untouched", () => {
    const candidate = resolveCandidate({
      executionId: "run-20261203-1234",
      projectRoot: "/srv/checkout",
    });

    expect(candidate.executionId).toBe("run-20261203-1234");
    expect(candidate.projectRoot).toBe("/srv/checkout");
  });

  it("does not read the clock", () => {
    // `requestedAt` arrives as an argument, so two resolutions of one input at two different moments are identical.
    expect(resolveCandidate().requestedAt).toBe(FIXED_TIMESTAMP);
  });

  it("surfaces pairing faults beside the candidate instead of inside it", () => {
    const { candidate, issues } = resolve({ user: { arguments: ["--dev"] } });

    expect(codes(issues)).toStrictEqual(["argument-unknown"]);
    expect(candidate.arguments).toStrictEqual([]);
  });

  it("keeps the base URL and its source from the resolution", () => {
    const candidate = resolveCandidate();

    expect(candidate.resolvedEnvironment?.baseUrl).toBe(
      "https://staging.example.test",
    );
    expect(candidate.resolvedEnvironment?.baseUrlSource).toBe(
      BaseUrlSource.Configuration,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Ownership                                                                   */
/* -------------------------------------------------------------------------- */

describe("resolveExecutionCandidate: ownership", () => {
  it("hands back objects it owns rather than references into the defaults table", () => {
    const candidate = resolveCandidate();

    // A candidate that shared structure with a module constant would read as a value and behave as a view: a later stage
    // mutating one candidate would silently change the default for every later one in the process.
    expect(candidate.browser).not.toBe(EXECUTION_DEFAULTS.browser);
    expect(candidate.specSelection).not.toBe(EXECUTION_DEFAULTS.specSelection);
    expect(candidate.options).not.toBe(EXECUTION_DEFAULTS.options);
    expect(candidate.arguments).not.toBe(EXECUTION_DEFAULTS.arguments);
  });

  it("detaches the candidate from the arrays the caller passed", () => {
    const patterns = ["cypress/e2e/a.cy.ts"];
    const candidate = resolveCandidate({
      user: { specSelection: { kind: "specs", specPatterns: patterns } },
    });

    patterns.push("cypress/e2e/b.cy.ts");

    expect(candidate.specSelection).toStrictEqual({
      kind: "specs",
      specPatterns: ["cypress/e2e/a.cy.ts"],
    });
  });

  it("still carries the resolved environment by reference", () => {
    // The other half of the rule, asserted here so the distinction is visible in one place: decisions are copied,
    // resolutions are carried. Copying the environment would let this module drift from what the resolver decided.
    const resolved = stagingEnvironment();
    const candidate = resolveCandidate({
      environment: { id: "staging", resolved },
    });

    expect(candidate.resolvedEnvironment).toBe(resolved);
  });
});

/* -------------------------------------------------------------------------- */
/* Purity                                                                      */
/* -------------------------------------------------------------------------- */

describe("resolveExecutionCandidate: purity", () => {
  it("is deterministic for the same input", () => {
    expect(resolve().candidate).toStrictEqual(resolve().candidate);
  });

  it("does not mutate the input it was given", () => {
    const input = makeInput({ user: { arguments: ["--tag", "smoke"] } });

    resolveExecutionCandidate(input, FIXED_TIMESTAMP);

    expect(input.user).toStrictEqual({ arguments: ["--tag", "smoke"] });
  });
});
