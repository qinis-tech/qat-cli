/**
 * Unit tests for invocation building.
 *
 * The argument vector and the child environment are the two places where a run can differ from
 * the plan an auditor saw, so every case here is a literal comparison rather than a "contains"
 * check wherever that is possible: an ordering change should fail the suite, not slip through an
 * assertion that was satisfied by a different position.
 *
 * Two escapes appear in this file, and both are fixture-only. `request()` casts once, because a
 * real request comes from the pipeline and this fixture supplies only the fields the module
 * under test reads. `baseUrlSource` is `never`, because it is one of the fields the module never
 * reads — the environment layer produces it, and a fixture that guessed its vocabulary would be
 * asserting against its own guess. When `tests/helpers/execution-request.ts` exists, both disappear
 * and nothing else in this file changes.
 */
import { describe, expect, it } from "vitest";

import {
  AMBIENT,
  brokenInstallation,
  installation,
  planOptions,
} from "../../../../helpers/cypress-adapter.js";

import {
  ExecutionMode,
  type ExecutionOptions,
} from "~/core/domain/execution.js";
import { ResolvedSecrets } from "~/core/domain/secret-values.js";
import {
  buildCypressArguments,
  buildCypressEnvironment,
  buildInvocationPlan,
  describeInvocationPlan,
  MAX_ARGUMENT_BYTES,
  type CypressInvocationInput,
} from "~/execution/adapters/cypress/index.js";
import {
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  type CypressArgument,
  type CypressExecutionRequest,
  type CypressInstallation,
  type CypressInvocationPlan,
  type CypressPlanOptions,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** The options a run states when it has no opinion: no retries, no fail-fast, fifteen minutes. */
const DEFAULT_OPTIONS: ExecutionOptions = {
  timeoutMs: 900_000,
  terminationGraceMs: 10_000,
  retries: 0,
  failFast: false,
  collectEvidence: false,
};

/**
 * The options a request carries when the termination grace was never provided.
 *
 * Expressed by omission, because under `exactOptionalPropertyTypes` an absent property and a
 * present-but-`undefined` one are different types — and omission is the shape a request produced
 * upstream actually carries. Only `terminationGraceMs` can be omitted: `retries` is a required
 * member, so "absent retries" is not a state this fixture could describe even if it wanted to.
 */
const OPTIONS_WITHOUT_GRACE: ExecutionOptions = {
  timeoutMs: 900_000,
  retries: 0,
  failFast: false,
  collectEvidence: false,
};

/**
 * A resolved environment with one plain variable and one secret.
 *
 * `baseUrlSource` is `never` rather than a string literal: the invocation builder never reads it,
 * and asserting one of the environment layer's values here would make this fixture a second
 * opinion about a vocabulary it does not own.
 */
const RESOLVED_ENVIRONMENT = {
  baseUrl: "https://staging.example.test",
  baseUrlSource: "profile" as never,
  variables: { GREETING: "hello" },
  secrets: ResolvedSecrets.from([["API_TOKEN", "resolved-secret-value"]]),
};

/**
 * A request supplying the fields the invocation builder reads.
 *
 * `specSelection` is the shared "run everything the project configures" member rather than an
 * empty placeholder. That matters here: the planner takes its selection from `options.specPatterns`,
 * so a test that wants `--spec` must supply patterns *and* a request that expresses no selection of
 * its own — otherwise a regression that silently re-read the request would pass unnoticed.
 *
 * `provenance` is generated, because this module reads neither it nor the selection.
 */
function request(
  overrides: Partial<CypressExecutionRequest> = {},
): CypressExecutionRequest {
  const base = {
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: "run-20261203-0500",
    requestedAt: "2026-12-03T05:00:00.000Z",
    projectRoot: "/tmp/qat-project",
    environment: "staging",
    resolvedEnvironment: RESOLVED_ENVIRONMENT,
    mode: ExecutionMode.Headless,
    browser: { name: "chrome", channel: null },
    specSelection: { kind: "all" },
    options: DEFAULT_OPTIONS,
    cypressConfigFile: null,
    arguments: [],
    provenance: Object.fromEntries(
      EXECUTION_OPTION_KEYS.map((key) => [key, "default"]),
    ),
  };

  return { ...base, ...overrides } as unknown as CypressExecutionRequest;
}

function withOptions(
  overrides: Partial<ExecutionOptions>,
): CypressExecutionRequest {
  return request({ options: { ...DEFAULT_OPTIONS, ...overrides } });
}

/**
 * Assembles the input the planner takes.
 *
 * `specPatterns` is offered here as a convenience, not as a field of the input: the planner reads
 * it from `options`, and the helper only shortens the spelling. Writing it in two places would
 * reintroduce exactly the ambiguity the single field removed — whichever location a call site
 * forgot to populate would silently win, and the symptom would be a run against every spec.
 *
 * An explicit `options.specPatterns` is honoured when no shorthand is given, so a test can pass a
 * whole plan-options object and still mean what it says.
 */
function input(
  overrides: {
    readonly request?: CypressExecutionRequest;
    readonly installation?: CypressInstallation;
    readonly options?: Partial<CypressPlanOptions>;
    readonly specPatterns?: readonly string[];
  } = {},
): CypressInvocationInput {
  return {
    request: overrides.request ?? request(),
    installation: overrides.installation ?? installation(),
    options: planOptions({
      ...overrides.options,
      specPatterns:
        overrides.specPatterns ?? overrides.options?.specPatterns ?? [],
    }),
  };
}

/** A plan that must exist; a refusal here is a fixture bug, not the subject of the test. */
function planOf(candidate: CypressInvocationInput): CypressInvocationPlan {
  const outcome = buildInvocationPlan(candidate);
  if (!outcome.ok) {
    throw new Error(
      `Expected a plan; got ${outcome.issues.map((issue) => issue.code).join(", ")}`,
    );
  }
  return outcome.plan;
}

/** Bytes of a rendered argv, counted the way the builder's limit is measured. */
function argvBytes(args: readonly string[]): number {
  return new TextEncoder().encode(args.join("\u0000")).length;
}

/* -------------------------------------------------------------------------- */
/* Arguments                                                                   */
/* -------------------------------------------------------------------------- */

describe("the argument vector", () => {
  it("always starts with the run subcommand and the browser", () => {
    expect(buildCypressArguments(input()).arguments).toStrictEqual([
      "run",
      "--browser",
      "chrome",
    ]);
  });

  it("passes a channel by appending it to the browser name", () => {
    const args = buildCypressArguments(
      input({
        request: request({ browser: { name: "chrome", channel: "canary" } }),
      }),
    );

    expect(args.arguments).toStrictEqual(["run", "--browser", "chrome:canary"]);
  });

  it("omits the spec flag when nothing was selected, so the framework applies its own pattern", () => {
    expect(buildCypressArguments(input()).arguments).not.toContain("--spec");
  });

  it("takes the selection from the plan options, not from the request", () => {
    // The request says "whatever the project configures"; the options say otherwise. The options
    // win, because that is the only place a resolved selection is allowed to live.
    const args = buildCypressArguments(
      input({
        specPatterns: ["cypress/e2e/login.cy.ts"],
        request: request({ specSelection: { kind: "all" } }),
      }),
    );

    expect(args.arguments).toContain("--spec");
  });

  it("passes one selected spec", () => {
    const args = buildCypressArguments(
      input({ specPatterns: ["cypress/e2e/login.cy.ts"] }),
    );

    expect(args.arguments).toContain("--spec");
    expect(args.arguments[args.arguments.indexOf("--spec") + 1]).toBe(
      "cypress/e2e/login.cy.ts",
    );
  });

  it("joins a selection into a single comma-separated argument", () => {
    const patterns = [
      "cypress/e2e/a.cy.ts",
      "cypress/e2e/b.cy.ts",
      "cypress/e2e/c.cy.ts",
    ];
    const args = buildCypressArguments(input({ specPatterns: patterns }));

    expect(args.arguments[args.arguments.indexOf("--spec") + 1]).toBe(
      patterns.join(","),
    );
    expect(
      args.arguments.filter((argument) => argument === "--spec"),
    ).toHaveLength(1);
  });

  it("preserves spaces inside a selected path without quoting it", () => {
    // A selector is an argument-vector element, so a space needs nothing added — and adding a
    // quote would become part of the file name the framework looks for.
    const args = buildCypressArguments(
      input({ specPatterns: ["cypress/e2e/login page.cy.ts"] }),
    );
    const selector = args.arguments[args.arguments.indexOf("--spec") + 1];

    expect(selector).toBe("cypress/e2e/login page.cy.ts");
    expect(selector?.startsWith('"')).toBe(false);
  });

  it("asks for a window only when the request is interactive", () => {
    // `ExecutionMode` names intent; `--headed` is the framework's spelling of it. There is no
    // `"headed"` member, and passing one would now reach the exhaustive switch's `assertNever`
    // and throw — which is the reason this test uses the domain constant rather than a literal.
    expect(buildCypressArguments(input()).arguments).not.toContain("--headed");
    expect(
      buildCypressArguments(
        input({ request: request({ mode: ExecutionMode.Interactive }) }),
      ).arguments,
    ).toContain("--headed");
  });

  it("passes an explicit configuration file", () => {
    const args = buildCypressArguments(
      input({
        request: request({
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
        }),
      }),
    );

    expect(args.arguments).toContain("--config-file");
    expect(args.arguments).toContain("/tmp/qat-project/cypress.config.ts");
  });

  it("emits only the settings the request chose", () => {
    expect(buildCypressArguments(input()).arguments).not.toContain("--config");

    const withRetries = buildCypressArguments(
      input({ request: withOptions({ retries: 2 }) }),
    );
    expect(
      withRetries.arguments[withRetries.arguments.indexOf("--config") + 1],
    ).toBe("retries=2");

    const withBoth = buildCypressArguments(
      input({ request: withOptions({ retries: 2, failFast: true }) }),
    );
    expect(withBoth.arguments[withBoth.arguments.indexOf("--config") + 1]).toBe(
      "retries=2,failFast=true",
    );
  });

  it("treats the required default of zero retries as no opinion, not as a value", () => {
    // `retries` is required in `ExecutionOptions`, so "absent" is not a state a request can be
    // in; zero is the value that means "whatever the project configured", and it must emit
    // nothing at all — not `retries=0`, and never `retries=undefined`.
    const args = buildCypressArguments(
      input({ request: withOptions({ retries: 0, failFast: false }) }),
    );

    expect(args.arguments).not.toContain("--config");
    expect(args.arguments.join(" ")).not.toContain("undefined");
  });

  it("emits approved extras in a stable order regardless of how they were typed", () => {
    const first = request({
      arguments: [
        { flag: "--tag", value: "smoke", source: "user" },
        { flag: "--group", value: "api", source: "user" },
      ],
    });
    const second = request({
      arguments: [
        { flag: "--group", value: "api", source: "user" },
        { flag: "--tag", value: "smoke", source: "user" },
      ],
    });

    const args = buildCypressArguments(input({ request: first })).arguments;

    expect(args).toStrictEqual(
      buildCypressArguments(input({ request: second })).arguments,
    );
    expect(args.slice(args.indexOf("--group"))).toStrictEqual([
      "--group",
      "api",
      "--tag",
      "smoke",
    ]);
  });

  it("does not reorder the request's own argument list", () => {
    const requestArguments: readonly CypressArgument[] = [
      { flag: "--tag", value: "smoke", source: "user" },
      { flag: "--group", value: "api", source: "user" },
    ];

    buildCypressArguments(
      input({ request: request({ arguments: requestArguments }) }),
    );

    expect(requestArguments.map((argument) => argument.flag)).toStrictEqual([
      "--tag",
      "--group",
    ]);
  });

  it("is deterministic", () => {
    const candidate = input({ specPatterns: ["cypress/e2e/login.cy.ts"] });

    expect(buildCypressArguments(candidate)).toStrictEqual(
      buildCypressArguments(candidate),
    );
  });
});

describe("the command-line limit", () => {
  /** 200 selectors of ~215 characters: comfortably past the portable ceiling. */
  const oversizePatterns = (): readonly string[] =>
    Array.from(
      { length: 200 },
      (_, index) => `cypress/e2e/${"x".repeat(200)}-${index}.cy.ts`,
    );

  it("refuses an invocation that would exceed the platform limit", () => {
    const args = buildCypressArguments(
      input({ specPatterns: oversizePatterns() }),
    );

    // A refusal yields no vector at all. Half a command line would silently change what runs,
    // so there is nothing here to measure — only an issue to read.
    expect(args.arguments).toStrictEqual([]);
    expect(args.issues.map((issue) => issue.code)).toStrictEqual([
      "cypress-arguments-too-large",
    ]);
    expect(args.issues[0]?.severity).toBe("blocking");
    expect(args.issues[0]?.hint).not.toBe("");
  });

  it("reports how far past the limit the invocation would have been", () => {
    // The size is the actionable part of this refusal: it tells an operator whether they are a
    // few hundred bytes over or a whole suite over. It survives on the message because the
    // builder's evidence is folded there.
    const [issue] = buildCypressArguments(
      input({ specPatterns: oversizePatterns() }),
    ).issues;

    const reported = Number(
      /(\d+) bytes/.exec(issue?.message ?? "")?.[1] ?? "0",
    );

    expect(reported).toBeGreaterThan(MAX_ARGUMENT_BYTES);
    expect(issue?.message).toContain("bytes allowed");
  });

  it("accepts a vector that fits", () => {
    const args = buildCypressArguments(
      input({ specPatterns: ["cypress/e2e/login.cy.ts"] }),
    );

    expect(argvBytes(args.arguments)).toBeLessThan(MAX_ARGUMENT_BYTES);
    expect(args.arguments).toContain("--spec");
    expect(args.issues).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Environment                                                                 */
/* -------------------------------------------------------------------------- */

describe("the child environment", () => {
  it("carries the search path and nothing else from the ambient environment", () => {
    const env = buildCypressEnvironment(
      input({
        options: {
          ambientEnvironment: {
            ...AMBIENT,
            MY_CI_TOKEN: "must-not-be-inherited",
          },
        },
      }),
    );

    expect(env.environment["PATH"]).toBe(AMBIENT["PATH"]);
    expect(env.environment["MY_CI_TOKEN"]).toBeUndefined();
    expect(env.issues).toStrictEqual([]);
  });

  it("accepts the Windows spelling of the search path", () => {
    const env = buildCypressEnvironment(
      input({ options: { ambientEnvironment: { Path: "C:\\Windows" } } }),
    );

    expect(env.environment["Path"]).toBe("C:\\Windows");
    expect(env.issues).toStrictEqual([]);
  });

  it("refuses to start a child with no search path at all", () => {
    const env = buildCypressEnvironment(
      input({ options: { ambientEnvironment: {} } }),
    );

    expect(env.issues.map((issue) => issue.code)).toStrictEqual([
      "cypress-environment-incomplete",
    ]);
    expect(env.issues[0]?.path).toBe("environment.PATH");
    expect(env.issues[0]?.severity).toBe("blocking");
    expect(env.issues[0]?.hint).not.toBe("");
  });

  it("adds resolved variables and resolved secrets", () => {
    const env = buildCypressEnvironment(input());

    expect(env.environment["GREETING"]).toBe("hello");
    expect(env.environment["API_TOKEN"]).toBe("resolved-secret-value");
  });

  it("passes the resolved base URL as configuration rather than as an argument", () => {
    const candidate = input();

    expect(
      buildCypressEnvironment(candidate).environment["CYPRESS_baseUrl"],
    ).toBe("https://staging.example.test");
    expect(buildCypressArguments(candidate).arguments.join(" ")).not.toContain(
      "staging.example.test",
    );
  });

  it("copes with a request that resolved no environment", () => {
    const env = buildCypressEnvironment(
      input({ request: request({ resolvedEnvironment: null }) }),
    );

    expect(env.environment["CYPRESS_baseUrl"]).toBeUndefined();
    expect(env.environment["GREETING"]).toBeUndefined();
    expect(env.issues).toStrictEqual([]);
  });

  it("states the run identity every spec can rely on", () => {
    const env = buildCypressEnvironment(input());

    expect(env.environment["QAT_RUN_ID"]).toBe("run-20261203-0500");
    expect(env.environment["QAT_ENVIRONMENT"]).toBe("staging");
  });

  it("lets a profile define neither of the identity variables", () => {
    // Derived values are applied last, so a profile cannot redefine the run it belongs to.
    const env = buildCypressEnvironment(
      input({
        request: request({
          resolvedEnvironment: {
            ...RESOLVED_ENVIRONMENT,
            variables: {
              QAT_RUN_ID: "not-the-run",
              QAT_ENVIRONMENT: "not-the-environment",
            },
          },
        }),
      }),
    );

    expect(env.environment["QAT_RUN_ID"]).toBe("run-20261203-0500");
    expect(env.environment["QAT_ENVIRONMENT"]).toBe("staging");
  });
});

/* -------------------------------------------------------------------------- */
/* The plan                                                                    */
/* -------------------------------------------------------------------------- */

describe("the plan", () => {
  it("refuses before building anything when the installation cannot launch", () => {
    const outcome = buildInvocationPlan(
      input({ installation: brokenInstallation() }),
    );

    expect(outcome.ok).toBe(false);
    expect(
      outcome.ok === false && outcome.issues.map((issue) => issue.code),
    ).toStrictEqual(["cypress-binary-missing"]);
  });

  it("refuses when the environment would produce a child that cannot run", () => {
    const outcome = buildInvocationPlan(
      input({ options: { ambientEnvironment: {} } }),
    );

    expect(outcome.ok).toBe(false);
    expect(
      outcome.ok === false && outcome.issues.map((issue) => issue.code),
    ).toStrictEqual(["cypress-environment-incomplete"]);
  });

  it("refuses when the vector would exceed the platform limit", () => {
    const patterns = Array.from(
      { length: 200 },
      (_, index) => `cypress/e2e/${"x".repeat(200)}-${index}.cy.ts`,
    );

    expect(buildInvocationPlan(input({ specPatterns: patterns })).ok).toBe(
      false,
    );
  });

  it("hands the process seam the executable, the root and the request's budget", () => {
    const plan = planOf(input({ specPatterns: ["cypress/e2e/login.cy.ts"] }));

    expect(plan.command).toBe(installation().executable);
    expect(plan.workingDirectory).toBe("/tmp/qat-project");
    expect(plan.framework).toStrictEqual({
      name: "cypress",
      version: "13.6.0",
    });
    expect(plan.timeout).toStrictEqual({
      overallMs: 900_000,
      terminationGraceMs: 10_000,
    });
    expect(plan.arguments[0]).toBe("run");
    expect(plan.arguments).toContain("--spec");
  });

  it("resolves an absent termination grace to the documented default rather than to zero", () => {
    const plan = planOf(
      input({ request: request({ options: OPTIONS_WITHOUT_GRACE }) }),
    );

    expect(plan.timeout.terminationGraceMs).toBeGreaterThan(0);
    expect(plan.timeout.terminationGraceMs).toBeLessThan(
      plan.timeout.overallMs,
    );
  });

  it("is frozen, so a later layer cannot edit the launch", () => {
    const plan = planOf(input());

    expect(Object.isFrozen(plan)).toBe(true);
    expect(Object.isFrozen(plan.timeout)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The fingerprint                                                             */
/* -------------------------------------------------------------------------- */

describe("the fingerprint", () => {
  it("is a lower-case SHA-256 digest", () => {
    expect(planOf(input()).fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is stable for identical launches", () => {
    expect(planOf(input()).fingerprint).toBe(planOf(input()).fingerprint);
  });

  it("changes when the arguments change", () => {
    const other = request({
      arguments: [{ flag: "--tag", value: "smoke", source: "user" }],
    });

    expect(planOf(input({ request: other })).fingerprint).not.toBe(
      planOf(input()).fingerprint,
    );
  });

  it("changes when the selection changes", () => {
    expect(
      planOf(input({ specPatterns: ["cypress/e2e/a.cy.ts"] })).fingerprint,
    ).not.toBe(planOf(input()).fingerprint);
  });

  it("is unchanged when only a secret value changes", () => {
    // The whole point of hashing names rather than values: two runs that differ solely in a
    // credential must be indistinguishable to an auditor.
    const other = request({
      resolvedEnvironment: {
        ...RESOLVED_ENVIRONMENT,
        secrets: ResolvedSecrets.from([["API_TOKEN", "a-different-secret"]]),
      },
    });

    expect(planOf(input({ request: other })).fingerprint).toBe(
      planOf(input()).fingerprint,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The safe summary                                                            */
/* -------------------------------------------------------------------------- */

describe("the safe summary", () => {
  it("names the flags and counts the variables, and nothing else", () => {
    const candidate = input({
      specPatterns: ["cypress/e2e/login.cy.ts"],
      request: request({
        arguments: [{ flag: "--tag", value: "smoke", source: "user" }],
      }),
    });

    const summary = describeInvocationPlan(planOf(candidate));

    expect(summary).toContain("--spec");
    expect(summary).toContain("--tag");
    expect(summary).toContain("environment variable(s)");
    // Values are never part of the summary: a spec path and a tag can each carry a customer name.
    expect(summary).not.toContain("login.cy.ts");
    expect(summary).not.toContain("smoke");
    // Neither is a secret, nor the base URL that travels beside it.
    expect(summary).not.toContain("resolved-secret-value");
    expect(summary).not.toContain("staging.example.test");
  });

  it("shows a short fingerprint that a reader can match against a full one", () => {
    const plan = planOf(input());

    expect(describeInvocationPlan(plan)).toContain(
      plan.fingerprint.slice(0, 12),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("what invocation building promises beyond its output", () => {
  it("reads no ambient state: the child environment is exactly what was assembled", () => {
    process.env["QAT_TEST_AMBIENT_SENTINEL"] = "leak";
    try {
      const env = buildCypressEnvironment(input());

      expect(Object.keys(env.environment).sort()).toStrictEqual(
        [
          "API_TOKEN",
          "CYPRESS_baseUrl",
          "GREETING",
          "PATH",
          "QAT_ENVIRONMENT",
          "QAT_RUN_ID",
        ].sort(),
      );
    } finally {
      delete process.env["QAT_TEST_AMBIENT_SENTINEL"];
    }
  });
});
