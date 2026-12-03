/**
 * Assembly of a verified execution attempt.
 *
 * The recorder is the one place where identity, facts and judgement meet, so the tests are
 * grouped by which of the three they are checking:
 *
 *   1. **Inheritance** — identity comes from the request and nothing else, so a record
 *      cannot describe a run that did not happen.
 *   2. **Facts** — process values are recorded exactly as observed, including the ones that
 *      look like tidiness problems (a clean exit code on a timed-out run).
 *   3. **Judgement** — the status, rule and failure are derived from the facts, never
 *      supplied.
 *   4. **Refusal** — an observation that could not have come from a real execution is
 *      refused here, before anything is stored.
 *
 * There is no clock to fake and no process to spawn: `recordExecutionAttempt` reads no
 * ambient state, which is what makes "the same request and observation produce the same
 * record" a testable claim rather than an aspiration.
 *
 * One fact worth stating once, because it shapes several fixtures: a child reports either
 * an exit code *or* a terminating signal, never both. An observation carrying both is not a
 * hard case — it is an observation the operating system cannot produce, and the verifier
 * refuses it. The timeout cases below are the two halves of that fact.
 */
import { describe, expect, it, vi } from "vitest";

import { ExecutionStatus } from "../../../../src/core/domain/execution.js";
import {
  recordExecutionAttempt,
  type ExecutionObservation,
} from "../../../../src/execution/application/record.js";
import type { CypressExecutionRequest } from "../../../../src/execution/domain/contracts.js";
import { EXECUTION_FAILURE_CATALOGUE } from "../../../../src/execution/domain/failure.js";
import {
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  type ExecutionAttempt,
  type ExecutionAttemptIssue,
} from "../../../../src/execution/domain/result.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const REQUESTED_AT = "2026-12-03T05:00:00.000Z";
const STARTED_AT = "2026-12-03T05:00:01.000Z";
const COMPLETED_AT = "2026-12-03T05:02:00.000Z";

/**
 * The fields `recordExecutionAttempt` reads from the request.
 *
 * Declared separately from `CypressExecutionRequest` because the recorder is the subject
 * here, not the request schema: this file pins which parts of the request the record
 * inherits, and a field added to the real request should not force this fixture to grow a
 * plausible-looking value for it. The cast is the seam between the two, and every field
 * below is asserted in the inheritance group.
 */
interface RequestFields {
  readonly executionId: string;
  readonly requestedAt: string;
  readonly projectRoot: string;
  readonly environment: string;
  readonly resolvedEnvironment: { readonly baseUrl?: string } | null;
  readonly browser: { readonly name: string; readonly channel: string | null };
  readonly mode: "headless" | "interactive";
}

function request(
  overrides: Partial<RequestFields> = {},
): CypressExecutionRequest {
  const fields: RequestFields = {
    executionId: "4f2a9c1e5d",
    requestedAt: REQUESTED_AT,
    projectRoot: "/projects/shop",
    environment: "staging",
    resolvedEnvironment: { baseUrl: "https://staging.example.test" },
    browser: { name: "chrome", channel: "canary" },
    mode: "headless",
    ...overrides,
  };

  return fields as unknown as CypressExecutionRequest;
}

/** A passing observation: the shape most overrides start from. */
function observation(
  overrides: Partial<ExecutionObservation> = {},
): ExecutionObservation {
  return {
    started: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    interruptRequested: false,
    framework: { name: "cypress", version: "14.2.0" },
    frameworkVerdict: { outcome: "passed", source: "report" },
    timing: {
      startedAt: STARTED_AT,
      completedAt: COMPLETED_AT,
      durationMs: 119_000,
    },
    standardOutput: null,
    standardError: null,
    cause: null,
    reportedFailureCode: null,
    lineage: { attempt: 1, parentExecutionId: null },
    ...overrides,
  };
}

const UNKNOWN_VERDICT: ExecutionObservation["frameworkVerdict"] = {
  outcome: "unknown",
  source: "none",
};

const FAILED_VERDICT: ExecutionObservation["frameworkVerdict"] = {
  outcome: "failed",
  source: "report",
};

/** No process and therefore no timing: the shape a never-started attempt must have. */
const NO_TIMING: ExecutionObservation["timing"] = {
  startedAt: null,
  completedAt: null,
  durationMs: null,
};

/** Records an observation that is expected to succeed, or fails loudly if it is refused. */
function recorded(
  overrides: Partial<ExecutionObservation> = {},
  from: CypressExecutionRequest = request(),
): ExecutionAttempt {
  const outcome = recordExecutionAttempt(from, observation(overrides));

  if (!outcome.ok) {
    throw new Error(`expected a record, got ${JSON.stringify(outcome.issues)}`);
  }

  return outcome.attempt;
}

/** Records an observation that is expected to be refused, and returns its issues. */
function refused(
  overrides: Partial<ExecutionObservation> = {},
  from: CypressExecutionRequest = request(),
): readonly ExecutionAttemptIssue[] {
  const outcome = recordExecutionAttempt(from, observation(overrides));

  if (outcome.ok) {
    throw new Error("expected the recorder to refuse this observation");
  }

  return outcome.issues;
}

/* -------------------------------------------------------------------------- */
/* Inheritance                                                                 */
/* -------------------------------------------------------------------------- */

describe("identity inheritance", () => {
  it("takes every identity fact from the request", () => {
    const attempt = recorded();

    expect(attempt.executionId).toBe("4f2a9c1e5d");
    expect(attempt.projectRoot).toBe("/projects/shop");
    expect(attempt.environment.id).toBe("staging");
    expect(attempt.environment.baseUrl).toBe("https://staging.example.test");
    expect(attempt.browser).toStrictEqual({
      name: "chrome",
      channel: "canary",
    });
    expect(attempt.mode).toBe("headless");
  });

  it("takes the request timestamp from the request, not from the observation's timing", () => {
    // The observation cannot even express a request timestamp; anything other than the
    // request's own value here would mean the two contracts could name different moments.
    const attempt = recorded();

    expect(attempt.lifecycle.requestedAt).toBe(REQUESTED_AT);
  });

  it("records a null target when no environment was resolved", () => {
    const attempt = recorded({}, request({ resolvedEnvironment: null }));

    expect(attempt.environment.id).toBe("staging");
    expect(attempt.environment.baseUrl).toBeNull();
  });

  it("records a null target when the resolution carries no base URL", () => {
    const attempt = recorded({}, request({ resolvedEnvironment: {} }));

    expect(attempt.environment.baseUrl).toBeNull();
  });

  it("cannot disagree with its request", () => {
    const first = recorded({}, request({ projectRoot: "/projects/shop" }));
    const second = recorded({}, request({ projectRoot: "/projects/blog" }));

    expect(first.projectRoot).toBe("/projects/shop");
    expect(second.projectRoot).toBe("/projects/blog");
  });

  it("carries the attempt contract version", () => {
    expect(recorded().contractVersion).toBe(EXECUTION_ATTEMPT_CONTRACT_VERSION);
  });
});

/* -------------------------------------------------------------------------- */
/* Facts                                                                       */
/* -------------------------------------------------------------------------- */

describe("process facts", () => {
  it("records the facts exactly as observed", () => {
    const attempt = recorded({ exitCode: 1 });

    expect(attempt.process).toStrictEqual({
      started: true,
      exitCode: 1,
      signal: null,
      timedOut: false,
      interruptRequested: false,
    });
  });

  it("keeps a clean exit code on a run that still timed out", () => {
    // A child that handled the deadline signal and exited cleanly: an exit code and no
    // signal, because the operating system reports exactly one of the two. Coercing the
    // code away would destroy the evidence that distinguishes this from a crash.
    const attempt = recorded({
      exitCode: 0,
      signal: null,
      timedOut: true,
      frameworkVerdict: UNKNOWN_VERDICT,
    });

    expect(attempt.status).toBe(ExecutionStatus.Errored);
    expect(attempt.classification.rule).toBe("deadline-exceeded");
    expect(attempt.process.exitCode).toBe(0);
    expect(attempt.process.signal).toBeNull();
  });

  it("keeps the termination signal when the deadline killed the child", () => {
    // The other half of the same fact: killed by the signal, so there is no exit code.
    const attempt = recorded({
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      frameworkVerdict: UNKNOWN_VERDICT,
    });

    expect(attempt.classification.rule).toBe("deadline-exceeded");
    expect(attempt.process.exitCode).toBeNull();
    expect(attempt.process.signal).toBe("SIGKILL");
  });

  it("records timing as measured, with its provenance", () => {
    const attempt = recorded();

    expect(attempt.lifecycle).toStrictEqual({
      requestedAt: REQUESTED_AT,
      startedAt: STARTED_AT,
      completedAt: COMPLETED_AT,
      durationMs: 119_000,
      durationSource: "monotonic",
    });
  });

  it("derives a duration when none was measured", () => {
    const attempt = recorded({
      timing: {
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
        durationMs: null,
      },
    });

    expect(attempt.lifecycle.durationMs).toBe(119_000);
    expect(attempt.lifecycle.durationSource).toBe("wall-clock");
  });

  it("passes output references through without interpreting them", () => {
    const attempt = recorded({
      standardOutput: {
        stream: "stdout",
        capture: "file",
        bytes: 2_048,
        digest: "a".repeat(64),
        location: "/tmp/qat-run/stdout.log",
        truncated: true,
      },
    });

    expect(attempt.output.standardOutput).toStrictEqual({
      stream: "stdout",
      capture: "file",
      bytes: 2_048,
      digest: "a".repeat(64),
      location: "/tmp/qat-run/stdout.log",
      truncated: true,
    });
    expect(attempt.output.standardError).toBeNull();
  });

  it("records the framework identity the adapter reported", () => {
    const attempt = recorded({ framework: { name: "cypress", version: null } });

    expect(attempt.framework).toStrictEqual({ name: "cypress", version: null });
  });
});

/* -------------------------------------------------------------------------- */
/* Judgement                                                                   */
/* -------------------------------------------------------------------------- */

describe("derived judgement", () => {
  it.each<{
    name: string;
    overrides: Partial<ExecutionObservation>;
    status: ExecutionStatus;
    rule: string;
  }>([
    {
      name: "a clean exit",
      overrides: {},
      status: ExecutionStatus.Succeeded,
      rule: "clean-exit",
    },
    {
      name: "a framework-reported failure",
      overrides: { exitCode: 1, frameworkVerdict: FAILED_VERDICT },
      status: ExecutionStatus.Failed,
      rule: "framework-reported-failure",
    },
    {
      name: "an exhausted deadline",
      overrides: {
        exitCode: null,
        signal: "SIGKILL",
        timedOut: true,
        frameworkVerdict: UNKNOWN_VERDICT,
      },
      status: ExecutionStatus.Errored,
      rule: "deadline-exceeded",
    },
    {
      name: "a caller interruption",
      overrides: {
        exitCode: null,
        interruptRequested: true,
        frameworkVerdict: UNKNOWN_VERDICT,
      },
      status: ExecutionStatus.Cancelled,
      rule: "interrupt-requested",
    },
    {
      name: "a refused spawn",
      overrides: {
        started: false,
        exitCode: null,
        frameworkVerdict: UNKNOWN_VERDICT,
        timing: NO_TIMING,
      },
      status: ExecutionStatus.Errored,
      rule: "never-started",
    },
  ])("derives $name as $status via $rule", ({ overrides, status, rule }) => {
    const attempt = recorded(overrides);

    expect(attempt.status).toBe(status);
    expect(attempt.classification.status).toBe(status);
    expect(attempt.classification.rule).toBe(rule);
    // The basis is what a maintainer reads second, after the rule.
    expect([
      "lifecycle",
      "framework-report",
      "exit-code",
      "conflict",
      "incomplete",
    ]).toContain(attempt.classification.basis);
  });

  it("carries no execution failure for either framework verdict", () => {
    expect(recorded().failure).toBeNull();
    expect(
      recorded({ exitCode: 1, frameworkVerdict: FAILED_VERDICT }).failure,
    ).toBeNull();
  });

  it.each<[string, Partial<ExecutionObservation>, string]>([
    [
      "a deadline",
      { exitCode: null, timedOut: true, frameworkVerdict: UNKNOWN_VERDICT },
      "DEADLINE_EXCEEDED",
    ],
    [
      "an interruption",
      {
        exitCode: null,
        interruptRequested: true,
        frameworkVerdict: UNKNOWN_VERDICT,
      },
      "INTERRUPTED_BY_CALLER",
    ],
    [
      "a refused spawn with no cause",
      {
        started: false,
        exitCode: null,
        frameworkVerdict: UNKNOWN_VERDICT,
        timing: NO_TIMING,
      },
      "EXECUTION_NOT_STARTED",
    ],
    [
      "a refused spawn that could not find the executable",
      {
        started: false,
        exitCode: null,
        frameworkVerdict: UNKNOWN_VERDICT,
        timing: NO_TIMING,
        cause: { name: "Error", code: "ENOENT" },
      },
      "EXECUTABLE_NOT_FOUND",
    ],
  ])("explains %s with its catalogue code", (_name, overrides, expected) => {
    const attempt = recorded(overrides);

    expect(attempt.failure?.code).toBe(expected);
    // Phase and retryability come from the catalogue, not from the caller.
    expect(attempt.failure?.phase).toBeTruthy();
    expect(typeof attempt.failure?.retryable).toBe("boolean");
  });

  it("prefers a failure the adapter identified to the one its rule implies", () => {
    // The report could not be read, so the exit code and the verdict cannot be compared —
    // the more specific, observed fact wins.
    const attempt = recorded({
      exitCode: 0,
      frameworkVerdict: FAILED_VERDICT,
      reportedFailureCode: "REPORT_UNREADABLE",
    });

    expect(attempt.classification.rule).toBe("verdict-conflict");
    expect(attempt.failure?.code).toBe("REPORT_UNREADABLE");
  });

  it("never derives a failure from a passing observation", () => {
    // A reported code is advisory: the status decides whether a failure exists at all.
    const attempt = recorded({ reportedFailureCode: "REPORT_UNREADABLE" });

    expect(attempt.status).toBe(ExecutionStatus.Succeeded);
    expect(attempt.failure).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Lineage                                                                     */
/* -------------------------------------------------------------------------- */

describe("lineage", () => {
  it("records a first attempt with no predecessor", () => {
    expect(recorded().lineage).toStrictEqual({
      attempt: 1,
      parentExecutionId: null,
    });
  });

  it("records a retry that names its predecessor", () => {
    const attempt = recorded({
      lineage: { attempt: 2, parentExecutionId: "9c1e4f2a8b" },
    });

    expect(attempt.lineage).toStrictEqual({
      attempt: 2,
      parentExecutionId: "9c1e4f2a8b",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Refusal                                                                     */
/* -------------------------------------------------------------------------- */

describe("refusal", () => {
  it("refuses an observation whose facts cannot describe a real execution", () => {
    // A run that never started, still carrying a start timestamp: the adapter produced an
    // incoherent observation, so the record is refused rather than stored.
    const issues = refused({
      started: false,
      exitCode: null,
      frameworkVerdict: UNKNOWN_VERDICT,
    });

    expect(issues.length).toBeGreaterThan(0);
    expect(issues.map((issue) => issue.code)).toContain(
      "status-shape-mismatch",
    );
  });

  it("refuses a started attempt with no start timestamp", () => {
    const issues = refused({
      timing: { startedAt: null, completedAt: COMPLETED_AT, durationMs: 1 },
    });

    expect(issues.map((issue) => issue.path)).toContain("lifecycle.startedAt");
  });

  it("refuses an attempt that names itself as its predecessor", () => {
    const issues = refused({
      lineage: { attempt: 2, parentExecutionId: "4f2a9c1e5d" },
    });

    expect(issues.map((issue) => issue.code)).toContain(
      "parent-execution-self-reference",
    );
  });

  it("returns no attempt at all when it refuses", () => {
    const outcome = recordExecutionAttempt(
      request(),
      observation({ started: false, frameworkVerdict: UNKNOWN_VERDICT }),
    );

    expect(outcome.ok).toBe(false);
    expect("attempt" in outcome).toBe(false);
  });

  it("refuses rather than throwing", () => {
    expect(() =>
      recordExecutionAttempt(
        request(),
        observation({ started: false, frameworkVerdict: UNKNOWN_VERDICT }),
      ),
    ).not.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* Sealing                                                                     */
/* -------------------------------------------------------------------------- */

describe("sealing", () => {
  it("freezes the record and every nested value", () => {
    const attempt = recorded({
      standardOutput: {
        stream: "stdout",
        capture: "captured",
        bytes: 10,
        digest: null,
        location: null,
        truncated: false,
      },
    });

    expect(Object.isFrozen(attempt)).toBe(true);
    expect(Object.isFrozen(attempt.process)).toBe(true);
    expect(Object.isFrozen(attempt.lifecycle)).toBe(true);
    expect(Object.isFrozen(attempt.classification)).toBe(true);
    expect(Object.isFrozen(attempt.lineage)).toBe(true);
    expect(Object.isFrozen(attempt.environment)).toBe(true);
    expect(Object.isFrozen(attempt.output)).toBe(true);
    expect(Object.isFrozen(attempt.output.standardOutput)).toBe(true);
    expect(Object.isFrozen(attempt.failure)).toBe(true);
  });

  it("refuses mutation of a recorded value", () => {
    const attempt = recorded();

    expect(() => {
      (attempt as { status: string }).status = "failed";
    }).toThrow();
    expect(() => {
      (attempt.process as { exitCode: number }).exitCode = 1;
    }).toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional", () => {
  it("is deterministic", () => {
    const first = recorded({ exitCode: 1, frameworkVerdict: FAILED_VERDICT });
    const second = recorded({ exitCode: 1, frameworkVerdict: FAILED_VERDICT });

    expect(first).toStrictEqual(second);
  });

  it("reads no ambient clock", () => {
    // Timing arrives inside the observation; a clock read here would make the record
    // impossible to reproduce from the values beside it, which is what the refusal cases
    // and the history rows both depend on.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("recording must not read the system clock");
    });

    try {
      expect(() => recorded()).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("carries catalogue prose and a reduced cause, and nothing else", () => {
    const attempt = recorded({
      started: false,
      exitCode: null,
      frameworkVerdict: UNKNOWN_VERDICT,
      timing: NO_TIMING,
      cause: { name: "Error", code: "ENOENT" },
    });

    const failure = attempt.failure;
    if (failure === null) throw new Error("expected a failure");

    // Prose is a constant, so a wording change is a code change and no interpolated value
    // can reach a stored field.
    expect(failure.message).toBe(
      EXECUTION_FAILURE_CATALOGUE.EXECUTABLE_NOT_FOUND.message,
    );
    expect(failure.hint).toBe(
      EXECUTION_FAILURE_CATALOGUE.EXECUTABLE_NOT_FOUND.hint,
    );

    // The errno is deliberately preserved — it is what tells a maintainer the binary was
    // missing rather than refused — but the platform's message, syscall and path are not,
    // which is why the cause has exactly two fields and no free text.
    expect(failure.cause).toStrictEqual({ name: "Error", code: "ENOENT" });
    expect(Object.keys(failure.cause ?? {}).sort()).toStrictEqual([
      "code",
      "name",
    ]);
  });

  it("stays within the performance budget", () => {
    const from = request();
    const facts = observation();

    const started = performance.now();
    for (let index = 0; index < 5_000; index += 1) {
      recordExecutionAttempt(from, facts);
    }
    const elapsed = performance.now() - started;

    // Generous: each iteration classifies, resolves a failure, seals a small graph and
    // verifies it. The bound catches an accidental quadratic walk, not a slow runner.
    expect(elapsed).toBeLessThan(2_000);
  });
});
