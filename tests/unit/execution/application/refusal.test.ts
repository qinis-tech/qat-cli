/**
 * Unit tests for the refusal bridge.
 *
 * `recordAdapterRefusal` exists for one reason: a refusal is produced in the adapter layer and
 * consumed in the orchestration layer, so neither side can own the translation between them. These
 * tests therefore do two jobs — they prove the synthesised observation satisfies the recorder's own
 * shape, and they pin the guard that stops a refusal from claiming a failure code it has no right to.
 *
 * No process, no clock, no filesystem: the whole module is one call into the recorder with a value
 * built from literals.
 */
import { describe, expect, it } from "vitest";

import {
  blockingIssue,
  firstAttempt,
} from "../../../helpers/cypress-adapter.js";

import type { ExecutionOptions } from "~/core/domain/execution.js";
import { ResolvedSecrets } from "~/core/domain/secret-values.js";
import {
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  recordAdapterRefusal,
  type CypressExecutionRequest,
  type CypressRefusal,
  type ExecutionAttempt,
  type ExecutionAttemptOutcome,
  type ExecutionFailure,
  type ExecutionFailureCode,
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
 * A request the bridge can inherit identity from.
 *
 * The same placeholder the other Cypress suites use: the real shape comes from the request
 * pipeline, and this one supplies the fields the recorder reads. `specSelection` and `provenance`
 * are values nothing here looks at.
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

/** A structured failure, as the adapter would have built it from the catalogue. */
function failure(
  code: ExecutionFailureCode = "EXECUTABLE_NOT_FOUND",
  cause: ExecutionFailure["cause"] = {
    name: "ProcessExecutionError",
    code: "ENOENT",
  },
): ExecutionFailure {
  return {
    code,
    phase: "spawn",
    message: "The framework executable could not be located.",
    hint: "Install the project dependencies and confirm the framework cache is present.",
    retryable: false,
    cause,
  };
}

/**
 * A refusal carrying one blocking issue, as a caller would have received it.
 *
 * The issue comes from the shared helper rather than being written here. A hand-built literal is
 * how this fixture fell behind the contract once already: when `CypressAdapterIssue` gained a
 * required `hint`, the literal stopped compiling while the helper kept working, and the fix belongs
 * in the helper rather than in every fixture that remembered the shape at the time it was written.
 */
function refusal(overrides: Partial<CypressRefusal> = {}): CypressRefusal {
  return {
    kind: "refused",
    failure: failure(),
    frameworkVersion: "13.6.0",
    issues: [blockingIssue("cypress-binary-missing")],
    ...overrides,
  };
}

/** Records a refusal that must succeed; a refusal here is a fixture bug. */
function attemptOf(
  refusalValue: CypressRefusal = refusal(),
  requestValue: CypressExecutionRequest = request(),
): ExecutionAttempt {
  const outcome: ExecutionAttemptOutcome = recordAdapterRefusal(
    requestValue,
    refusalValue,
    firstAttempt(),
  );

  if (!outcome.ok) {
    throw new Error(
      `Expected a record; got ${outcome.issues.map((issue) => issue.code).join(", ")}`,
    );
  }
  return outcome.attempt;
}

/* -------------------------------------------------------------------------- */
/* A refusal becomes a record                                                  */
/* -------------------------------------------------------------------------- */

describe("a refusal recorded as an attempt", () => {
  it("produces a record rather than an error", () => {
    // The strongest single assertion in the file: it means the synthesised observation satisfied
    // the recorder's own invariants for a not-started attempt, so the two shapes agree.
    expect(recordAdapterRefusal(request(), refusal(), firstAttempt()).ok).toBe(
      true,
    );
  });

  it("says plainly that nothing ran", () => {
    const attempt = attemptOf();

    expect(attempt.process.started).toBe(false);
    expect(attempt.process.exitCode).toBeNull();
    expect(attempt.process.signal).toBeNull();
    expect(attempt.process.timedOut).toBe(false);
    expect(attempt.process.interruptRequested).toBe(false);
  });

  it("records no instants and no duration, rather than a fabricated zero", () => {
    const attempt = attemptOf();

    expect(attempt.lifecycle.startedAt).toBeNull();
    expect(attempt.lifecycle.completedAt).toBeNull();
    expect(attempt.lifecycle.durationMs).toBeNull();
  });

  it("inherits the request timestamp instead of reading a clock", () => {
    // A second clock read could place the refusal before the request that caused it.
    expect(attemptOf().lifecycle.requestedAt).toBe("2026-12-03T05:00:00.000Z");
  });

  it("inherits identity from the request", () => {
    const attempt = attemptOf();

    expect(attempt.executionId).toBe("run-20261203-0500");
    expect(attempt.projectRoot).toBe("/tmp/qat-project");
    expect(attempt.environment).toStrictEqual({
      id: "staging",
      baseUrl: "https://staging.example.test",
    });
    expect(attempt.browser).toStrictEqual({ name: "chrome", channel: null });
    expect(attempt.mode).toBe("headless");
  });

  it("still records which framework version was installed", () => {
    // It explains the refusal and is the first thing an investigation asks for.
    expect(attemptOf().framework).toStrictEqual({
      name: "cypress",
      version: "13.6.0",
    });
  });

  it("copes with a version that could not be read", () => {
    expect(
      attemptOf(refusal({ frameworkVersion: null })).framework.version,
    ).toBeNull();
  });

  it("states that no report was read", () => {
    expect(attemptOf().frameworkVerdict).toStrictEqual({
      outcome: "unknown",
      source: "none",
    });
  });

  it("opens no output stream, so there is nothing to reference", () => {
    const attempt = attemptOf();

    expect(attempt.output.standardOutput).toBeNull();
    expect(attempt.output.standardError).toBeNull();
  });

  it("carries the structured failure and its reduced cause", () => {
    const attempt = attemptOf();

    expect(attempt.failure).not.toBeNull();
    expect(attempt.failure?.code).toBe("EXECUTABLE_NOT_FOUND");
    expect(attempt.failure?.cause).toStrictEqual({
      name: "ProcessExecutionError",
      code: "ENOENT",
    });
  });

  it("carries a hint with the failure, because a stored code alone is not actionable", () => {
    const attempt = attemptOf();

    // The hint comes from the catalogue, so a row rendered months later has a remedy beside it
    // without anyone reconstructing one — and without a path or an argument being stored to make
    // the sentence concrete.
    expect(attempt.failure?.hint).not.toBeNull();
    expect(attempt.failure?.hint).not.toBe("");
  });

  it("carries the retry position it was given", () => {
    const outcome = recordAdapterRefusal(request(), refusal(), {
      attempt: 2,
      parentExecutionId: "run-20261203-0455",
    });

    if (!outcome.ok) throw new Error("expected a record");
    expect(outcome.attempt.lineage).toStrictEqual({
      attempt: 2,
      parentExecutionId: "run-20261203-0455",
    });
  });

  it("is frozen, so the failure cannot be edited after it is recorded", () => {
    expect(Object.isFrozen(attemptOf())).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Which failure codes a refusal may claim                                     */
/* -------------------------------------------------------------------------- */

describe("the pre-launch guard", () => {
  it.each([
    ["EXECUTION_NOT_STARTED"],
    ["EXECUTABLE_NOT_FOUND"],
    ["EXECUTABLE_NOT_EXECUTABLE"],
    ["SPAWN_DENIED"],
    ["PROCESS_SPAWN_FAILED"],
  ] as const)(
    "preserves %s, because it can honestly describe a run that never started",
    (code) => {
      expect(attemptOf(refusal({ failure: failure(code) })).failure?.code).toBe(
        code,
      );
    },
  );

  it("substitutes the generic code for one that implies the process existed", () => {
    // A deadline breach or a verdict conflict in a not-started record would contradict the record's
    // own facts the moment anything re-derived its status.
    const attempt = attemptOf(
      refusal({ failure: failure("DEADLINE_EXCEEDED") }),
    );

    expect(attempt.failure?.code).toBe("EXECUTION_NOT_STARTED");
  });

  it("keeps the cause even when the code is substituted", () => {
    // The code is the guess that was refused; the cause is evidence and survives untouched.
    const cause = { name: "ProcessExecutionError", code: "ETIMEDOUT" };
    const attempt = attemptOf(
      refusal({ failure: failure("DEADLINE_EXCEEDED", cause) }),
    );

    expect(attempt.failure?.cause).toStrictEqual(cause);
  });

  it("records a failure even when the adapter reported no cause", () => {
    const attempt = attemptOf(
      refusal({ failure: failure("EXECUTABLE_NOT_FOUND", null) }),
    );

    expect(attempt.failure).not.toBeNull();
    expect(attempt.failure?.cause).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* What the record must not contain                                            */
/* -------------------------------------------------------------------------- */

describe("what a refusal must not leak into the record", () => {
  it("does not copy the adapter's issue list into the attempt", () => {
    // The issues are guidance for the caller's output layer, which already holds the refusal.
    // Freezing them into history would store transient prose.
    expect(attemptOf()).not.toHaveProperty("issues");
  });

  it("carries no environment values, not even the project's secrets", () => {
    const serialised = JSON.stringify(attemptOf());

    expect(serialised).not.toContain("resolved-secret-value");
    expect(serialised).not.toContain("hello");
  });

  it("stores the catalogue's wording, not the refusal's", () => {
    // The recorder rebuilds the failure from the code, so the prose that reaches history is the
    // catalogue's constant — never the adapter's own sentence, which can embed a path or an
    // argument. That is also why rewording a failure needs no data migration: stored rows hold a
    // code, and the sentence is looked up when the row is read.
    const attempt = attemptOf(
      refusal({
        failure: {
          ...failure(),
          message: "spawn cypress ENOENT /home/someone/.cache/Cypress",
        },
      }),
    );

    expect(attempt.failure?.code).toBe("EXECUTABLE_NOT_FOUND");
    expect(attempt.failure?.message).not.toBe(
      "spawn cypress ENOENT /home/someone/.cache/Cypress",
    );
    expect(JSON.stringify(attempt)).not.toContain("/home/someone/.cache");
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("what recording a refusal promises beyond its output", () => {
  it("is deterministic", () => {
    const requestValue = request();

    expect(
      recordAdapterRefusal(requestValue, refusal(), firstAttempt()),
    ).toStrictEqual(
      recordAdapterRefusal(requestValue, refusal(), firstAttempt()),
    );
  });

  it("does not modify the refusal it was given", () => {
    const refusalValue = refusal();
    const snapshot = structuredClone(refusalValue);

    recordAdapterRefusal(request(), refusalValue, firstAttempt());

    expect(refusalValue).toStrictEqual(snapshot);
  });

  it("hands the recorder one attempt per call, with nothing shared between them", () => {
    // Two records from one refusal must not alias each other; a shared observation would let a later
    // edit to one attempt change the other.
    const first = attemptOf();
    const second = attemptOf();

    expect(first).toStrictEqual(second);
    expect(first).not.toBe(second);
  });
});
