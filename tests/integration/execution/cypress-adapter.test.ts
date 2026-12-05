/**
 * Integration tests for the execution pipeline.
 *
 * "Integration" here means one thing precisely, so the file is not mistaken for something stronger:
 * **every layer of the execution module is real and composed together**, and only the two things
 * that would reach outside the process are stubbed — the process invoker and the framework version
 * verdict. Interpretation, argument construction, environment assembly, planning, the refusal
 * bridge, classification and both projections all run for real, which is what makes the assertions
 * below statements about the module rather than about one function.
 *
 * What is deliberately absent: the project layer. Building `CypressInstallationEvidence` from a
 * directory under `tests/fixtures/cypress/` requires the evidence collector that the composition
 * root still lists as unwritten — `cypress: (root) => collectCypressFacts(root, { executables,
 * files })`. Until it exists, a test that claimed to exercise detection end to end would be
 * inventing that collector inside a test, which is the one thing this suite is trying not to do.
 *
 * The orchestration below is also a stand-in: `launch()` performs the four steps the run command
 * will perform, in the order the composition comments describe. Keeping it in the test means the
 * intended order is written down and exercised before the production orchestrator exists, and the
 * pipeline can be asserted as a whole today.
 *
 * Two things this suite pins deliberately, because both are invisible until something breaks in
 * production: the **emission order** of the argument vector — published by the argument module as
 * its role order — and the distinction between a **blocking** issue, which refuses a plan, and an
 * **advisory** one, which is recorded and ignored.
 */
import { describe, expect, it } from "vitest";

import {
  evidence,
  firstAttempt,
  makeAdapter,
  planOptions,
  processResult,
  runInput,
  streamCapture,
  stubInvoker,
  supportedVersion,
  throwingInvoker,
} from "../../helpers/cypress-adapter.js";

import type { ExecutionOptions } from "~/core/domain/execution.js";
import { ResolvedSecrets } from "~/core/domain/secret-values.js";
import {
  describeExecutionAttempt,
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  recordAdapterRefusal,
  recordExecutionAttempt,
  toExecutionSummary,
  type CypressAdapter,
  type CypressAdapterIssue,
  type CypressExecutionRequest,
  type CypressInstallationEvidence,
  type ExecutionAttempt,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const DEFAULT_OPTIONS: ExecutionOptions = {
  timeoutMs: 900_000,
  terminationGraceMs: 10_000,
  retries: 0,
  failFast: false,
  collectEvidence: false,
};

/**
 * A request describing a run with every option exercised: a browser channel, an explicit
 * configuration file, two approved extras and a retry override, so the argument vector has
 * something to get wrong.
 *
 * `specSelection` says "run whatever the project configures" on purpose. The specs in this suite
 * arrive as resolved patterns on the plan options, which is the only place a resolved selection is
 * allowed to live — so a regression that made the adapter re-read the request would show up as a
 * run against the whole suite instead of the two files below.
 *
 * The extras are dashboard labels with recording switched off, which the argument module reports as
 * an advisory. That is deliberate for the happy path — it keeps a warning in the pipeline so the
 * advisory path is exercised — but it means a test that asserts an exact issue list must either use
 * `bareRequest()` or filter by severity.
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
    resolvedEnvironment: {
      baseUrl: "https://staging.example.test",
      baseUrlSource: "profile" as never,
      variables: { GREETING: "hello" },
      secrets: ResolvedSecrets.from([["API_TOKEN", "resolved-secret-value"]]),
    },
    mode: "headless",
    browser: { name: "chrome", channel: "canary" },
    specSelection: { kind: "all" },
    options: { ...DEFAULT_OPTIONS, retries: 2 },
    cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
    arguments: [
      { flag: "--tag" as const, value: "smoke", source: "user" as const },
      { flag: "--group" as const, value: "api", source: "user" as const },
    ],
    provenance: Object.fromEntries(
      EXECUTION_OPTION_KEYS.map((key) => [key, "default"]),
    ),
  };

  return { ...base, ...overrides } as unknown as CypressExecutionRequest;
}

/**
 * The same request without dashboard extras.
 *
 * A note is worth making here rather than in each test: with recording off, `--tag` and `--group`
 * are advisory, so they change the *issue list* without changing whether a plan is produced. Any
 * test that asserts an issue list by exact equality wants this fixture, so that the assertion is
 * about one decision.
 */
function bareRequest(
  overrides: Partial<CypressExecutionRequest> = {},
): CypressExecutionRequest {
  return request({ arguments: [], ...overrides });
}

const SPECS = ["cypress/e2e/login.cy.ts", "cypress/e2e/cart.cy.ts"];

/** The ambient environment the assembler supplies: a search path and one credential it must drop. */
const AMBIENT = {
  PATH: "/usr/local/bin:/usr/bin",
  MY_CI_TOKEN: "must-not-be-inherited",
};

/** A selection far past the portable command-line ceiling. */
const OVERSIZE_PATTERNS: readonly string[] = Array.from(
  { length: 200 },
  (_, index) => `cypress/e2e/${"x".repeat(200)}-${index}.cy.ts`,
);

type LaunchResult =
  | { readonly kind: "recorded"; readonly attempt: ExecutionAttempt }
  | {
      readonly kind: "unplannable";
      readonly issues: readonly CypressAdapterIssue[];
    };

/** The codes of the issues that actually refused something. */
function blockingCodes(
  issues: readonly CypressAdapterIssue[],
): readonly string[] {
  return issues
    .filter((issue) => issue.severity === "blocking")
    .map((issue) => issue.code);
}

/**
 * The four steps the run command will perform, in the order they are meant to happen.
 *
 * Written here rather than imported because the orchestrator does not exist yet. When it does, this
 * function should be replaced by a call to it — and the assertions below should then be checking the
 * same behaviour through the real thing.
 */
async function launch(
  adapter: CypressAdapter,
  candidate: CypressExecutionRequest,
  installationEvidence: CypressInstallationEvidence,
): Promise<LaunchResult> {
  const installation = adapter.interpret(installationEvidence);

  const planned = adapter.plan(
    candidate,
    installation,
    planOptions({ ambientEnvironment: AMBIENT, specPatterns: SPECS }),
  );

  if (!planned.ok) {
    return { kind: "unplannable", issues: planned.issues };
  }

  const outcome = await adapter.run(runInput(candidate, planned.plan));

  const recorded =
    outcome.kind === "completed"
      ? recordExecutionAttempt(candidate, outcome.observation)
      : recordAdapterRefusal(candidate, outcome, firstAttempt());

  if (!recorded.ok) {
    throw new Error(
      `Expected a record; got ${recorded.issues.map((issue) => issue.code).join(", ")}`,
    );
  }

  return { kind: "recorded", attempt: recorded.attempt };
}

/* -------------------------------------------------------------------------- */
/* A project that can launch                                                  */
/* -------------------------------------------------------------------------- */

describe("a launchable installation, run end to end", () => {
  it("builds the exact invocation the plan describes", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({
      invoke: stub.invoke,
      isSupportedVersion: supportedVersion(),
    });

    await launch(adapter, request(), evidence());

    expect(stub.calls).toHaveLength(1);
    // Written in the argument module's published role order: command, browser, configuration file,
    // configuration override, specifications, approved extras. Extras are sorted by flag, so
    // `--group` precedes `--tag` regardless of the order they were typed in on the request.
    expect(stub.calls[0]?.arguments).toStrictEqual([
      "run",
      "--browser",
      "chrome:canary",
      "--config-file",
      "/tmp/qat-project/cypress.config.ts",
      "--config",
      "retries=2",
      "--spec",
      SPECS.join(","),
      "--group",
      "api",
      "--tag",
      "smoke",
    ]);
    expect(stub.calls[0]?.command).toBe(
      "/tmp/qat-project/node_modules/.bin/cypress",
    );
    expect(stub.calls[0]?.workingDirectory).toBe("/tmp/qat-project");
    expect(stub.calls[0]?.timeoutMs).toBe(900_000);
  });

  it("emits the selection as one token and never as several", async () => {
    // A second `--spec` would be a second opinion about what runs, and the framework would keep
    // only one of them.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    await launch(adapter, request(), evidence());

    const argv = stub.calls[0]?.arguments ?? [];

    expect(argv.filter((argument) => argument === "--spec")).toHaveLength(1);
    expect(argv[argv.indexOf("--spec") + 1]).toBe(SPECS.join(","));
  });

  it("records dashboard flags without recording as an advisory, not a refusal", () => {
    // The distinction the rest of this file depends on: an advisory changes the issue list and
    // nothing else, so a run still starts and still produces a record.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const planned = adapter.plan(
      request(),
      adapter.interpret(evidence()),
      planOptions({ ambientEnvironment: AMBIENT, specPatterns: SPECS }),
    );

    if (!planned.ok) throw new Error("expected a plan");

    // A successful outcome carries only the plan; issues that did not prevent planning live on it.
    const { issues } = planned.plan;

    // Asserted before `every`, because `[].every(...)` is vacuously true — without this the test
    // would keep passing after the advisory stopped being produced at all.
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((issue) => issue.severity === "advisory")).toBe(true);
    expect(blockingCodes(issues)).toStrictEqual([]);
    expect(stub.calls).toStrictEqual([]);
  });

  it("hands the child a curated environment and nothing else", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    await launch(adapter, request(), evidence());

    const environment = stub.calls[0]?.environment ?? {};
    expect(Object.keys(environment).sort()).toStrictEqual(
      [
        "API_TOKEN",
        "CYPRESS_baseUrl",
        "GREETING",
        "PATH",
        "QAT_ENVIRONMENT",
        "QAT_RUN_ID",
      ].sort(),
    );
    expect(environment["MY_CI_TOKEN"]).toBeUndefined();
    expect(environment["API_TOKEN"]).toBe("resolved-secret-value");
    expect(environment["CYPRESS_baseUrl"]).toBe("https://staging.example.test");
  });

  it("keeps every secret out of the argument vector", async () => {
    // The reason the environment exists at all: a process argument list is readable by other users
    // on the host, so nothing value-bearing may appear in it.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    await launch(adapter, request(), evidence());

    const argv = (stub.calls[0]?.arguments ?? []).join(" ");
    expect(argv).not.toContain("resolved-secret-value");
    expect(argv).not.toContain("staging.example.test");
    expect(argv).not.toContain("hello");
  });

  it("records an attempt with output references rather than output content", async () => {
    const stub = stubInvoker(
      processResult({
        exitCode: 0,
        standardOutput: streamCapture("2 passing"),
        standardError: streamCapture(""),
      }),
    );
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const result = await launch(adapter, request(), evidence());

    if (result.kind !== "recorded") {
      throw new Error(`unplannable: ${result.issues.length}`);
    }
    const { attempt } = result;

    expect(attempt.process.exitCode).toBe(0);
    // No infrastructure failure: a clean exit is the framework's own success signal, and the verdict
    // that goes with it belongs to a report reader this build does not have yet.
    expect(attempt.failure).toBeNull();
    expect(attempt.output.standardOutput?.bytes).toBe(
      streamCapture("2 passing").bytes,
    );
    expect(attempt.output.standardOutput?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(attempt)).not.toContain("2 passing");
  });

  it("projects a history row that is safe to store and to paste", async () => {
    const stub = stubInvoker(processResult({ exitCode: 0 }));
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const result = await launch(adapter, request(), evidence());
    if (result.kind !== "recorded") throw new Error("expected a record");

    const summary = toExecutionSummary(result.attempt);

    expect(summary.executionId).toBe("run-20261203-0500");
    expect(summary.exitCode).toBe(0);
    expect(summary.failureCode).toBeNull();
    expect(summary.durationMs).toBe(1_500);
    expect(summary.environment).toBe("staging");

    const serialised = JSON.stringify(summary);
    expect(serialised).not.toContain("resolved-secret-value");
    expect(serialised).not.toContain("https://staging.example.test");
  });

  it("describes the attempt in one safe line", async () => {
    const stub = stubInvoker(processResult({ exitCode: 0 }));
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const result = await launch(adapter, request(), evidence());
    if (result.kind !== "recorded") throw new Error("expected a record");

    const line = describeExecutionAttempt(result.attempt);

    expect(line).toContain("run-20261203-0500");
    expect(line).toContain("staging");
    expect(line).toContain("chrome:canary");
    expect(line).not.toContain("resolved-secret-value");
    expect(line).not.toContain("staging.example.test");
  });
});

/* -------------------------------------------------------------------------- */
/* A project that cannot launch                                               */
/* -------------------------------------------------------------------------- */

describe("an installation that cannot be launched", () => {
  it("refuses during planning, before any process is named", async () => {
    // The strongest statement in the file about the ordering: the invoker is never called, so the
    // refusal demonstrably happened before a launch could have been attempted.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const result = await launch(
      adapter,
      request(),
      evidence({ executablePath: null }),
    );

    expect(result.kind).toBe("unplannable");
    expect(
      result.kind === "unplannable" && result.issues.map((issue) => issue.code),
    ).toStrictEqual(["cypress-binary-missing"]);
    expect(stub.calls).toStrictEqual([]);
  });

  it("refuses an unsupported version the same way", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({
      invoke: stub.invoke,
      isSupportedVersion: () => false,
    });

    const result = await launch(adapter, request(), evidence());

    expect(result.kind).toBe("unplannable");
    expect(
      result.kind === "unplannable" && result.issues.map((issue) => issue.code),
    ).toContain("cypress-version-unsupported");
    expect(stub.calls).toStrictEqual([]);
  });

  it("refuses before naming a process when the selection cannot be expressed", () => {
    // An argument refusal is a planning refusal: nothing is spawned, and the issue names the class
    // of problem rather than a flag the operator never typed. The body is synchronous on purpose —
    // planning is a pure function, so a refusal here provably precedes any launch attempt.
    //
    // `bareRequest()` rather than `request()`: dashboard flags with recording off are advisory, and
    // an advisory in this list would make an exact-equality assertion about two things at once.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const planned = adapter.plan(
      bareRequest(),
      adapter.interpret(evidence()),
      planOptions({
        ambientEnvironment: AMBIENT,
        specPatterns: OVERSIZE_PATTERNS,
      }),
    );

    expect(planned.ok).toBe(false);
    expect(planned.ok === false && blockingCodes(planned.issues)).toStrictEqual(
      ["cypress-arguments-too-large"],
    );
    expect(stub.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* A process that fails to start                                              */
/* -------------------------------------------------------------------------- */

describe("a launch that never starts", () => {
  it("records a not-started attempt rather than losing the run", async () => {
    // A refusal is still an outcome: history has no holes, so the attempt exists and says plainly
    // that nothing ran.
    const throwing = throwingInvoker();
    const { adapter } = makeAdapter({ invoke: throwing.invoke });

    const result = await launch(adapter, request(), evidence());

    if (result.kind !== "recorded") throw new Error("expected a record");
    const { attempt } = result;

    expect(throwing.calls).toHaveLength(1);
    expect(attempt.process.started).toBe(false);
    expect(attempt.process.exitCode).toBeNull();
    expect(attempt.lifecycle.startedAt).toBeNull();
    expect(attempt.lifecycle.durationMs).toBeNull();
    expect(attempt.failure?.code).toBe("PROCESS_SPAWN_FAILED");
    expect(attempt.framework.version).toBe("13.6.0");
  });

  it("stores a row that names the failure and no duration", async () => {
    const { adapter } = makeAdapter({ invoke: throwingInvoker().invoke });

    const result = await launch(adapter, request(), evidence());
    if (result.kind !== "recorded") throw new Error("expected a record");

    const summary = toExecutionSummary(result.attempt);

    expect(summary.failureCode).toBe("PROCESS_SPAWN_FAILED");
    expect(summary.exitCode).toBeNull();
    expect(summary.durationMs).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                             */
/* -------------------------------------------------------------------------- */

describe("what the pipeline promises beyond one run", () => {
  it("produces the same record for the same inputs", async () => {
    const run = async (): Promise<ExecutionAttempt> => {
      const stub = stubInvoker(processResult({ exitCode: 0 }));
      const { adapter } = makeAdapter({ invoke: stub.invoke });
      const result = await launch(adapter, request(), evidence());

      if (result.kind !== "recorded") throw new Error("expected a record");
      return result.attempt;
    };

    expect(await run()).toStrictEqual(await run());
  });

  it("never puts a credential into anything a reader can see", async () => {
    // One sweep over every projection the pipeline produces, because each is a separate chance for a
    // secret to escape and each is rendered by different code.
    const stub = stubInvoker(processResult({ exitCode: 0 }));
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const result = await launch(adapter, request(), evidence());
    if (result.kind !== "recorded") throw new Error("expected a record");

    const readable = [
      JSON.stringify(result.attempt),
      JSON.stringify(toExecutionSummary(result.attempt)),
      describeExecutionAttempt(result.attempt),
    ].join("\n");

    expect(readable).not.toContain("resolved-secret-value");
  });
});
