/**
 * Unit tests for the Cypress adapter.
 *
 * The adapter is a composition, so these tests are about wiring rather than about logic: does
 * `interpret` reach the interpreter with the injected verdict, does `plan` forward the spec
 * patterns it was given, and does `run` produce an observation that the recorder will actually
 * accept. The interesting assertions are therefore the ones that would fail if a dependency were
 * silently ignored.
 *
 * No process is spawned and no Cypress is installed: the invoker is a stub, the version verdict is
 * a stub, and the installation evidence is a literal — which is exactly what the port's injection
 * points are for.
 */
import { describe, expect, it } from "vitest";

import {
  evidence,
  firstAttempt,
  installation,
  makeAdapter,
  planOptions,
  processResult,
  runInput,
  streamCapture,
  stubInvoker,
  supportedVersion,
  throwingInvoker,
  unsupportedVersion,
} from "../../../../helpers/cypress-adapter.js";

import type { ExecutionOptions } from "~/core/domain/execution.js";
import { ResolvedSecrets } from "~/core/domain/secret-values.js";
import {
  CYPRESS_ADAPTER_COMPATIBILITY,
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  recordExecutionAttempt,
  type CypressAdapter,
  type CypressAdapterCompatibility,
  type CypressExecutionRequest,
  type CypressInstallation,
  type CypressInvocationPlan,
  type CypressRefusal,
  type CypressRunOutcome,
  type ExecutionObservation,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const DEFAULT_OPTIONS: ExecutionOptions = {
  timeoutMs: 900_000,
  terminationGraceMs: 10_000,
  retries: 0,
  failFast: false,
  collectEvidence: false,
};

/**
 * A request the adapter can plan and run against.
 *
 * The same placeholder fixture the invocation suite uses, for the same reason: the real shape is
 * produced by the request pipeline, and this one supplies only the fields the adapter reads.
 * `specSelection` and `provenance` are values no layer here looks at.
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
    browser: { name: "chrome", channel: null },
    specSelection: {},
    options: DEFAULT_OPTIONS,
    cypressConfigFile: null,
    arguments: [],
    provenance: Object.fromEntries(
      EXECUTION_OPTION_KEYS.map((key) => [key, "default"]),
    ),
  };

  return { ...base, ...overrides } as unknown as CypressExecutionRequest;
}

/** Plans through the adapter itself, so the wiring is exercised rather than assumed. */
function planOf(
  adapter: CypressAdapter,
  candidate: CypressExecutionRequest = request(),
  target: CypressInstallation = installation(),
  patterns: readonly string[] = [],
): CypressInvocationPlan {
  const outcome = adapter.plan(
    candidate,
    target,
    planOptions({ specPatterns: patterns }),
  );

  if (!outcome.ok) {
    throw new Error(
      `Expected a plan; got ${outcome.issues.map((issue) => issue.code).join(", ")}`,
    );
  }
  return outcome.plan;
}

/** Narrows a completed run, failing with the refusal's reason when it is not one. */
function completed(outcome: CypressRunOutcome): ExecutionObservation {
  if (outcome.kind !== "completed") {
    throw new Error(`Expected a completed run; got ${outcome.failure.code}`);
  }
  return outcome.observation;
}

/** Narrows a refusal. */
function refused(outcome: CypressRunOutcome): CypressRefusal {
  if (outcome.kind !== "refused") {
    throw new Error("Expected a refusal, got an observation");
  }
  return outcome;
}

/* -------------------------------------------------------------------------- */
/* The port                                                                    */
/* -------------------------------------------------------------------------- */

describe("the port", () => {
  it("names the framework it drives", () => {
    expect(makeAdapter().adapter.name).toBe("cypress");
  });

  it("keeps interpretation and planning synchronous", () => {
    // Only `run` touches the world; a caller that had to await the other two would have lost the
    // ability to refuse before doing any work.
    const { adapter } = makeAdapter();

    expect(adapter.interpret(evidence())).not.toBeInstanceOf(Promise);
    expect(planOf(adapter)).not.toBeInstanceOf(Promise);
  });
});

/* -------------------------------------------------------------------------- */
/* Interpretation                                                              */
/* -------------------------------------------------------------------------- */

describe("interpretation", () => {
  it("reaches a usable descriptor for launchable evidence", () => {
    const descriptor = makeAdapter().adapter.interpret(evidence());

    expect(descriptor.detected).toBe(true);
    expect(descriptor.executable).toBe(
      "/tmp/qat-project/node_modules/.bin/cypress",
    );
    expect(descriptor.issues).toStrictEqual([]);
  });

  it("uses the injected verdict rather than deciding support itself", () => {
    // The adapter has no range arithmetic of its own: the same evidence is supported under one
    // predicate and blocked under another, and nothing else changes.
    const supported = makeAdapter({
      isSupportedVersion: supportedVersion(),
    }).adapter.interpret(evidence());
    const unsupported = makeAdapter({
      isSupportedVersion: unsupportedVersion(),
    }).adapter.interpret(evidence());

    expect(supported.issues).toStrictEqual([]);
    expect(unsupported.issues.map((issue) => issue.code)).toStrictEqual([
      "cypress-version-unsupported",
    ]);
  });

  it("quotes the compatibility declaration it was built with", () => {
    const compatibility: CypressAdapterCompatibility = {
      ...CYPRESS_ADAPTER_COMPATIBILITY,
      supportedRange: ">=99.0.0 <100.0.0",
      verifiedReleases: Object.freeze(["99.1.0"]),
    };

    const result = makeAdapter({
      isSupportedVersion: unsupportedVersion(),
      compatibility,
    }).adapter.interpret(evidence());

    expect(result.issues[0]?.message).toContain(">=99.0.0 <100.0.0");
  });

  it("falls back to the shipped declaration when no override is given", () => {
    const result = makeAdapter({
      isSupportedVersion: unsupportedVersion(),
    }).adapter.interpret(evidence());

    expect(result.issues[0]?.message).toContain(
      CYPRESS_ADAPTER_COMPATIBILITY.supportedRange,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Planning                                                                    */
/* -------------------------------------------------------------------------- */

describe("planning", () => {
  it("builds a launchable plan from the request and the descriptor", () => {
    const plan = planOf(makeAdapter().adapter);

    expect(plan.command).toBe("/tmp/qat-project/node_modules/.bin/cypress");
    expect(plan.workingDirectory).toBe("/tmp/qat-project");
    expect(plan.arguments[0]).toBe("run");
  });

  it("forwards the spec patterns the caller resolved", () => {
    // The one field the adapter has to pass through by hand: the request carries a selection, the
    // planner needs patterns, and this is the seam where the two meet.
    const plan = planOf(makeAdapter().adapter, request(), installation(), [
      "cypress/e2e/login.cy.ts",
    ]);

    expect(plan.arguments).toContain("--spec");
    expect(plan.arguments[plan.arguments.indexOf("--spec") + 1]).toBe(
      "cypress/e2e/login.cy.ts",
    );
  });

  it("refuses to plan against a descriptor that cannot launch", () => {
    const outcome = makeAdapter().adapter.plan(
      request(),
      installation({ executablePath: null }),
      planOptions(),
    );

    expect(outcome.ok).toBe(false);
    expect(
      outcome.ok === false && outcome.issues.map((issue) => issue.code),
    ).toStrictEqual(["cypress-binary-missing"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Running                                                                     */
/* -------------------------------------------------------------------------- */

describe("a completed run", () => {
  it("hands back an observation rather than a verdict", async () => {
    const stub = stubInvoker(processResult({ exitCode: 2 }));
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const plan = planOf(adapter);

    const observation = completed(await adapter.run(runInput(request(), plan)));

    expect(observation.exitCode).toBe(2);
    // No status, no classification: deriving those is the attempt layer's job, and an adapter that
    // guessed one would be a second opinion about the same facts.
    expect(observation).not.toHaveProperty("status");
    expect(observation).not.toHaveProperty("classification");
  });

  it("takes the framework identity from the plan, not from the process", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const plan = planOf(
      adapter,
      request(),
      installation({ installedVersion: "12.17.4" }),
    );

    const observation = completed(await adapter.run(runInput(request(), plan)));

    expect(observation.framework).toStrictEqual({
      name: "cypress",
      version: "12.17.4",
    });
  });

  it("states plainly that no report was read", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const observation = completed(
      await adapter.run(runInput(request(), planOf(adapter))),
    );

    // `unknown` with source `none` is the truth today, and it is what a report reader will later
    // replace without the port changing.
    expect(observation.frameworkVerdict).toStrictEqual({
      outcome: "unknown",
      source: "none",
    });
  });

  it("reports the retry position it was given", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const plan = planOf(adapter);

    const first = completed(
      await adapter.run(runInput(request(), plan, { lineage: firstAttempt() })),
    );
    const retry = completed(
      await adapter.run(
        runInput(request(), plan, {
          lineage: { attempt: 2, parentExecutionId: "run-20261203-0455" },
        }),
      ),
    );

    expect(first.lineage).toStrictEqual({
      attempt: 1,
      parentExecutionId: null,
    });
    expect(retry.lineage).toStrictEqual({
      attempt: 2,
      parentExecutionId: "run-20261203-0455",
    });
  });

  it("carries the measurement through unchanged", async () => {
    const stub = stubInvoker(
      processResult({
        exitCode: 0,
        durationMs: 1_500,
        standardOutput: streamCapture("3 passing"),
        standardError: streamCapture("warning: something"),
      }),
    );
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    const observation = completed(
      await adapter.run(runInput(request(), planOf(adapter))),
    );

    expect(observation.timing.durationMs).toBe(1_500);
    expect(observation.standardOutput?.bytes).toBe(
      streamCapture("3 passing").bytes,
    );
    expect(observation.standardError?.stream).toBe("stderr");
    expect(observation.reportedFailureCode).toBeNull();
  });

  it("sends the invoker exactly what the plan said", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const plan = planOf(adapter);
    const controller = new AbortController();

    await adapter.run(
      runInput(request(), plan, {
        cancellation: controller.signal,
      }),
    );

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]?.command).toBe(plan.command);
    expect(stub.calls[0]?.arguments).toStrictEqual(plan.arguments);
    expect(stub.calls[0]?.timeoutMs).toBe(plan.timeout.overallMs);
    expect(stub.calls[0]?.terminationGraceMs).toBe(
      plan.timeout.terminationGraceMs,
    );
    expect(stub.calls[0]?.cancellation).toBe(controller.signal);
  });

  it("is refused by the recorder when the measurement claims no instant", async () => {
    // The other half of the contract above. A finished attempt must state when it finished, so a
    // measurement carrying a duration but no labels describes a run that ended at no particular
    // time — and the assembly prevents that by stamping both instants around the call. Keeping the
    // assertion here means the two halves stay visible together; if the seam ever stops stamping,
    // this test explains why the run pipeline would refuse to store a perfectly good run.
    const stub = stubInvoker(
      processResult({ startedAt: null, completedAt: null }),
    );
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const candidate = request();
    const observation = completed(
      await adapter.run(runInput(candidate, planOf(adapter))),
    );

    expect(recordExecutionAttempt(candidate, observation).ok).toBe(false);
  });
});

describe("a refused run", () => {
  it("reports a structured refusal instead of rejecting", async () => {
    const throwing = throwingInvoker();
    const { adapter } = makeAdapter({ invoke: throwing.invoke });

    const outcome = await adapter.run(runInput(request(), planOf(adapter)));

    expect(outcome.kind).toBe("refused");
  });

  it("records the failure as a launch failure, with a reduced cause", async () => {
    const { adapter } = makeAdapter({ invoke: throwingInvoker("boom").invoke });
    const plan = planOf(adapter);

    const refusal = refused(await adapter.run(runInput(request(), plan)));

    expect(refusal.failure.code).toBe("PROCESS_SPAWN_FAILED");
    expect(refusal.failure.phase).toBe("spawn");
    // A class name and an errno, never a message: platform text embeds paths and arguments.
    expect(Object.keys(refusal.failure.cause ?? {}).sort()).toStrictEqual([
      "code",
      "name",
    ]);
  });

  it("still knows which framework version was installed", async () => {
    // The attempt that follows is recorded as not started, and its version field is the first
    // thing anyone investigating the refusal will look for.
    const { adapter } = makeAdapter({
      invoke: throwingInvoker().invoke,
    });
    const plan = planOf(
      adapter,
      request(),
      installation({ installedVersion: "12.17.4" }),
    );

    expect(
      refused(await adapter.run(runInput(request(), plan))).frameworkVersion,
    ).toBe("12.17.4");
  });

  it("explains itself with one blocking issue a caller can render", async () => {
    const { adapter } = makeAdapter({ invoke: throwingInvoker().invoke });

    const refusal = refused(
      await adapter.run(runInput(request(), planOf(adapter))),
    );

    expect(refusal.issues.map((issue) => issue.code)).toStrictEqual([
      "cypress-process-unavailable",
    ]);
    expect(refusal.issues[0]?.severity).toBe("blocking");
    expect(refusal.issues[0]?.path).toBe("process");
  });

  it("freezes the refusal, so a caller cannot edit the failure it will record", async () => {
    const { adapter } = makeAdapter({ invoke: throwingInvoker().invoke });

    const refusal = refused(
      await adapter.run(runInput(request(), planOf(adapter))),
    );

    expect(Object.isFrozen(refusal)).toBe(true);
    expect(Object.isFrozen(refusal.issues)).toBe(true);
  });

  it("survives an invoker that throws before returning a promise", async () => {
    // The port says `run` does not reject; that has to hold for a synchronous throw too.
    const { adapter } = makeAdapter({
      invoke: () => {
        throw new Error("synchronous explosion");
      },
    });

    const refusal = refused(
      await adapter.run(runInput(request(), planOf(adapter))),
    );

    expect(refusal.failure.code).toBe("PROCESS_SPAWN_FAILED");
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("what the adapter promises beyond its output", () => {
  it("holds no state between adapters", () => {
    // Two adapters built with different verdicts must not be able to influence each other; a
    // module-level cache or singleton would make the second one answer with the first one's policy.
    const first = makeAdapter({ isSupportedVersion: supportedVersion() });
    const second = makeAdapter({ isSupportedVersion: unsupportedVersion() });

    expect(first.adapter.interpret(evidence()).issues).toStrictEqual([]);
    expect(
      second.adapter.interpret(evidence()).issues.map((issue) => issue.code),
    ).toStrictEqual(["cypress-version-unsupported"]);
    expect(first.adapter.interpret(evidence()).issues).toStrictEqual([]);
  });

  it("is deterministic for the same inputs", async () => {
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });
    const plan = planOf(adapter);

    const first = completed(await adapter.run(runInput(request(), plan)));
    const second = completed(await adapter.run(runInput(request(), plan)));

    expect(first).toStrictEqual(second);
  });

  it("does not spawn anything itself: the invoker is the only way out", async () => {
    // If the adapter ever reached for a process directly, the stub would not be called and this
    // observation would not exist.
    const stub = stubInvoker();
    const { adapter } = makeAdapter({ invoke: stub.invoke });

    completed(await adapter.run(runInput(request(), planOf(adapter))));

    expect(stub.calls).toHaveLength(1);
  });
});
