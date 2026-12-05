/**
 * Integration tests for argument mapping.
 *
 * The unit suite proves the builder's rules in isolation; this file proves the *mapping survives the
 * journey* — from a validated request, through the argument module and the adapter's plan, to the
 * exact vector the process seam is handed. That is a different question, and the one that matters:
 * a rule can be right in a unit test and still be bypassed by the code that wires it up.
 *
 * One case goes further and crosses a real operating-system boundary, because the claim "a space is
 * preserved" is only interesting if a shell is not in the way. The harness spawns for that check;
 * production never does, which is exactly the property being demonstrated.
 *
 * Imports are split on purpose. `describeInvocationPlan` is an implementation function, published
 * only by the adapter package. `CypressPlanOutcome` and `CypressInvocationPlan` are port contracts,
 * published by the module surface — taking them from the implementation would make this suite depend
 * on *the Cypress adapter* where it should depend on *an adapter*.
 */
import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";

import { describe, expect, it } from "vitest";

import {
  evidence,
  makeAdapter,
  planOptions,
  runInput,
  stubInvoker,
} from "../../helpers/cypress-adapter.js";

import {
  ExecutionMode,
  type ExecutionOptions,
} from "~/core/domain/execution.js";
import { ResolvedSecrets } from "~/core/domain/secret-values.js";
import { describeInvocationPlan } from "~/execution/adapters/cypress/index.js";
import {
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  type CypressAdapterIssue,
  type CypressExecutionRequest,
  type CypressInvocationPlan,
  type CypressPlanOutcome,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const SECRET = "resolved-secret-value";
const BASE_URL = "https://staging.example.test";
const CONFIG_FILE = "/tmp/qat-project/cypress.config.ts";

const DEFAULT_OPTIONS: ExecutionOptions = {
  timeoutMs: 900_000,
  terminationGraceMs: 10_000,
  retries: 0,
  failFast: false,
  collectEvidence: false,
};

const AMBIENT = {
  PATH: "/usr/local/bin:/usr/bin",
  MY_CI_TOKEN: "must-not-be-inherited",
};

/** Selectors that are awkward but legal: a space, and a scoped path with a plus. */
const AWKWARD_SPECS: readonly string[] = [
  "cypress/e2e/login page.cy.ts",
  "@scope/cypress/e2e/a+b.cy.ts",
];

/** The same request shape as the adapter suite, with awkward-but-expressible selections. */
function request(
  overrides: Partial<CypressExecutionRequest> = {},
): CypressExecutionRequest {
  const base: CypressExecutionRequest = {
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: "run-20261203-0500",
    requestedAt: "2026-12-03T05:00:00.000Z",
    projectRoot: "/tmp/qat-project",
    environment: "staging",
    resolvedEnvironment: {
      baseUrl: BASE_URL,
      baseUrlSource: "profile" as never,
      variables: { GREETING: "hello" },
      secrets: ResolvedSecrets.from([["API_TOKEN", SECRET]]),
    },
    mode: ExecutionMode.Headless,
    browser: { name: "electron", channel: null },
    specSelection: { kind: "all" },
    options: { ...DEFAULT_OPTIONS, retries: 2 },
    cypressConfigFile: CONFIG_FILE,
    arguments: [{ flag: "--tag", value: "smoke,ci", source: "user" }],
    provenance: Object.fromEntries(
      EXECUTION_OPTION_KEYS.map((key) => [key, "default"]),
    ) as CypressExecutionRequest["provenance"],
  };

  const merged: CypressExecutionRequest = { ...base, ...overrides };
  return merged;
}

/** Plans an invocation with the stub standing in for the process utility. */
function planFor(
  specPatterns: readonly string[],
  overrides: Partial<CypressExecutionRequest> = {},
): { outcome: CypressPlanOutcome; stub: ReturnType<typeof stubInvoker> } {
  const stub = stubInvoker();
  const { adapter } = makeAdapter({ invoke: stub.invoke });
  const candidate = request(overrides);

  const outcome = adapter.plan(
    candidate,
    adapter.interpret(evidence()),
    planOptions({ ambientEnvironment: AMBIENT, specPatterns }),
  );

  return { outcome, stub };
}

/** The plan, or a failure that names why it could not be produced. */
function planOrThrow(outcome: CypressPlanOutcome): CypressInvocationPlan {
  if (!outcome.ok) {
    throw new Error(
      `expected a plan; got ${outcome.issues.map((issue) => issue.code).join(", ")}`,
    );
  }
  return outcome.plan;
}

/** The codes of the issues that actually refused something. */
function blockingCodes(
  issues: readonly CypressAdapterIssue[],
): readonly string[] {
  return issues
    .filter((issue) => issue.severity === "blocking")
    .map((issue) => issue.code);
}

/* -------------------------------------------------------------------------- */
/* The vector the seam receives                                              */
/* -------------------------------------------------------------------------- */

describe("the vector handed to the process seam", () => {
  it("is the plan's argv, element for element", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const candidate = request();

    const planned = adapter.plan(
      candidate,
      adapter.interpret(evidence()),
      planOptions({ ambientEnvironment: AMBIENT, specPatterns: AWKWARD_SPECS }),
    );
    const plan = planOrThrow(planned);

    await adapter.run(runInput(candidate, plan));

    expect(stub.calls[0]?.arguments).toStrictEqual(plan.arguments);
  });

  it("follows the published role order", () => {
    const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);

    expect(plan.arguments).toStrictEqual([
      "run",
      "--browser",
      "electron",
      "--config-file",
      CONFIG_FILE,
      "--config",
      "retries=2",
      "--spec",
      AWKWARD_SPECS.join(","),
      "--tag",
      "smoke,ci",
    ]);
  });

  it("keeps a selector with a space inside a single element", () => {
    const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);
    const selector = plan.arguments[plan.arguments.indexOf("--spec") + 1];

    expect(selector).toContain("login page.cy.ts");
    expect(selector).not.toContain('"');
    expect(selector?.startsWith("cypress/e2e/login page.cy.ts")).toBe(true);
  });

  it("emits exactly one spec token, however many selectors were chosen", () => {
    const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);

    expect(plan.arguments.filter((token) => token === "--spec")).toHaveLength(
      1,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Across a real operating-system boundary                                   */
/* -------------------------------------------------------------------------- */

describe("a real process boundary", () => {
  /**
   * What the child reports about itself.
   *
   * Passed with `-e`, so no fixture file is needed and nothing is written to disk except stdout.
   */
  const PROBE =
    "process.stdout.write(JSON.stringify({ argv: process.argv.slice(1), cwd: process.cwd() }))";

  /** A plan whose working directory exists, so a real child can be started in it. */
  function realPlan(): CypressInvocationPlan {
    return planOrThrow(
      planFor(["cypress/e2e/login page.cy.ts"], {
        projectRoot: tmpdir(),
        cypressConfigFile: null,
      }).outcome,
    );
  }

  it("delivers the vector unchanged, with the working directory the plan named", () => {
    const plan = realPlan();

    // The harness spawns here, standing in for the approved process utility, which every other
    // assertion in this file reaches through the adapter's seam. `shell: false` is the whole point:
    // with a shell in the chain the space-bearing selector would be split in two.
    const child = spawnSync(
      process.execPath,
      ["-e", PROBE, ...plan.arguments],
      {
        cwd: plan.workingDirectory,
        shell: false,
        encoding: "utf8",
      },
    );

    expect(child.status).toBe(0);

    const payload = JSON.parse(child.stdout) as {
      argv: readonly string[];
      cwd: string;
    };

    expect(payload.argv).toStrictEqual(plan.arguments);
    expect(payload.cwd).toBe(plan.workingDirectory);
  });

  it("proves the space is still there after the boundary", () => {
    // Reading it back from the plan would only prove the plan; this reads it from the child.
    const plan = realPlan();
    const child = spawnSync(
      process.execPath,
      ["-e", PROBE, ...plan.arguments],
      {
        cwd: plan.workingDirectory,
        shell: false,
        encoding: "utf8",
      },
    );

    const payload = JSON.parse(child.stdout) as { argv: readonly string[] };
    const selector = payload.argv[payload.argv.indexOf("--spec") + 1];

    expect(selector).toBe("cypress/e2e/login page.cy.ts");
  });
});

/* -------------------------------------------------------------------------- */
/* Values the grammar refuses                                                */
/* -------------------------------------------------------------------------- */

describe("a selector the grammar cannot express", () => {
  it.each([
    ["a command substitution", "cypress/e2e/$(id).cy.ts"],
    ["an ampersand", "cypress/e2e/a&b.cy.ts"],
    ["a semicolon", "cypress/e2e/a;b.cy.ts"],
    ["a backtick", "cypress/e2e/`b`.cy.ts"],
    [
      "a comma, which is the framework's own separator",
      "cypress/e2e/a,b.cy.ts",
    ],
  ])("refuses %s before a process is named", (_label, selector) => {
    // The mapping's security property is not that hostile characters arrive verbatim; it is that
    // they never leave the builder, because the accepted alphabet has no room for them.
    const { outcome, stub } = planFor([selector]);

    expect(outcome.ok).toBe(false);
    expect(outcome.ok === false && blockingCodes(outcome.issues)).toStrictEqual(
      ["cypress-arguments-invalid"],
    );
    expect(stub.calls).toStrictEqual([]);
  });

  it("refuses an extra whose value contains shell syntax", () => {
    const { outcome, stub } = planFor(AWKWARD_SPECS, {
      arguments: [{ flag: "--tag", value: "smoke;calc", source: "user" }],
    });

    expect(outcome.ok).toBe(false);
    expect(stub.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Secrets                                                                    */
/* -------------------------------------------------------------------------- */

describe("secrets", () => {
  it("are absent from the vector and present in the environment", () => {
    const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);
    const argv = plan.arguments.join(" ");

    expect(argv).not.toContain(SECRET);
    expect(argv).not.toContain(BASE_URL);
    expect(plan.environment["API_TOKEN"]).toBe(SECRET);
    expect(plan.environment["CYPRESS_baseUrl"]).toBe(BASE_URL);
  });

  it("are never inherited from the ambient environment", () => {
    const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);

    expect(plan.environment["MY_CI_TOKEN"]).toBeUndefined();
  });

  it("do not change the fingerprint of an otherwise identical launch", () => {
    const first = planOrThrow(planFor(AWKWARD_SPECS).outcome);
    const second = planOrThrow(
      planFor(AWKWARD_SPECS, {
        resolvedEnvironment: {
          baseUrl: BASE_URL,
          baseUrlSource: "profile" as never,
          variables: { GREETING: "hello" },
          secrets: ResolvedSecrets.from([["API_TOKEN", "a-different-secret"]]),
        },
      }).outcome,
    );

    expect(second.fingerprint).toBe(first.fingerprint);
  });
});

/* -------------------------------------------------------------------------- */
/* The safe description                                                       */
/* -------------------------------------------------------------------------- */

describe("the safe description of a mapped invocation", () => {
  const plan = planOrThrow(planFor(AWKWARD_SPECS).outcome);

  it("names the flags and counts the selection", () => {
    const line = describeInvocationPlan(plan);

    expect(line).toContain("--spec");
    expect(line).toContain("--tag");
    expect(line).toContain("environment variable(s)");
  });

  it("withholds selector names, extra values, secrets and the base URL", () => {
    const line = describeInvocationPlan(plan);

    expect(line).not.toContain("login page.cy.ts");
    expect(line).not.toContain("smoke,ci");
    expect(line).not.toContain(SECRET);
    expect(line).not.toContain(BASE_URL);
  });
});
