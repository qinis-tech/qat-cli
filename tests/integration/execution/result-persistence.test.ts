/**
 * Recording → projecting → storing → reading back.
 *
 * This is the wire-format test for execution history. It exercises the real recorder, the
 * real summary projection and the real verifier, and it deliberately opens **no database**:
 * the row shape is the contract, so the format is proven by round-tripping it through JSON
 * and decoding it with the domain's own guards. A test that needed SQLite to run would be
 * testing the driver as well, and would fail for reasons that say nothing about the contract.
 *
 * Four properties are asserted for every outcome the tool can produce:
 *
 *   1. **The status survives.** All four statuses are stored as the domain spells them, and
 *      every routing decision a report makes is still possible after the round trip.
 *   2. **The history row is complete.** A fixed key set, so a field that became `undefined`
 *      — which JSON silently drops — is a failure rather than a missing column.
 *   3. **Nothing private crosses.** No failure prose, no base URL, no output location and no
 *      captured content: the row carries counts, identifiers and timings.
 *   4. **The row is reproducible.** Recording the same observation twice produces byte-equal
 *      JSON, which is what makes history diffable and de-duplicable.
 */
import { describe, expect, it, vi } from "vitest";

import { ExecutionStatus } from "~/core/domain/execution.js";
import {
  recordExecutionAttempt,
  type ExecutionObservation,
} from "~/execution/application/record.js";
import { verifyExecutionAttempt } from "~/execution/application/verify-result.js";
import { CLASSIFICATION_RULES } from "~/execution/domain/classify.js";
import type { CypressExecutionRequest } from "~/execution/domain/contracts.js";
import {
  EXECUTION_FAILURE_CATALOGUE,
  EXECUTION_FAILURE_CODES,
  type ExecutionFailureCode,
} from "~/execution/domain/failure.js";
import {
  toExecutionSummary,
  type ExecutionAttempt,
  type ExecutionSummary,
} from "~/execution/domain/result.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const REQUESTED_AT = "2026-12-03T05:00:00.000Z";
const STARTED_AT = "2026-12-03T05:00:01.000Z";
const COMPLETED_AT = "2026-12-03T05:02:00.000Z";

/** A value that must never appear in a stored row. */
const BASE_URL = "https://staging.internal.example.test";
const STDOUT_PATH = "/tmp/qat-run/4f2a9c1e5d/stdout.log";

/**
 * Every field a history row carries.
 *
 * Update this deliberately when the summary gains a field: the failure is the prompt to
 * decide whether the new value *may* be stored, which is the question this file exists to
 * answer. Eighteen keys, and `output` is one of them — the row keeps how much output there
 * was, never where it is or what it said.
 */
const EXPECTED_ROW_KEYS: readonly string[] = [
  "attempt",
  "browser",
  "classificationRule",
  "completedAt",
  "contractVersion",
  "durationMs",
  "environment",
  "executionId",
  "exitCode",
  "failureCode",
  "framework",
  "mode",
  "output",
  "parentExecutionId",
  "projectRoot",
  "signal",
  "startedAt",
  "status",
].sort();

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
    resolvedEnvironment: { baseUrl: BASE_URL },
    browser: { name: "chrome", channel: "canary" },
    mode: "headless",
    ...overrides,
  };

  // Only the fields the recorder reads; each is asserted in the inheritance test of
  // `record.test.ts`, which is where the request/attempt boundary belongs.
  return fields as unknown as CypressExecutionRequest;
}

const UNKNOWN_VERDICT: ExecutionObservation["frameworkVerdict"] = {
  outcome: "unknown",
  source: "none",
};

const FAILED_VERDICT: ExecutionObservation["frameworkVerdict"] = {
  outcome: "failed",
  source: "report",
};

const NO_TIMING: ExecutionObservation["timing"] = {
  startedAt: null,
  completedAt: null,
  durationMs: null,
};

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
    standardOutput: {
      stream: "stdout",
      capture: "file",
      bytes: 4_096,
      digest: "a".repeat(64),
      location: STDOUT_PATH,
      truncated: true,
    },
    standardError: null,
    cause: null,
    reportedFailureCode: null,
    lineage: { attempt: 1, parentExecutionId: null },
    ...overrides,
  };
}

function record(
  overrides: Partial<ExecutionObservation> = {},
): ExecutionAttempt {
  const outcome = recordExecutionAttempt(request(), observation(overrides));

  if (!outcome.ok) {
    throw new Error(`expected a record, got ${JSON.stringify(outcome.issues)}`);
  }

  return outcome.attempt;
}

/**
 * Decodes a stored row, the way the persistence layer's reader will.
 *
 * Stands in for the schema: it parses the text, then re-establishes every routing field
 * from the domain's own vocabularies. Anything that survives this can be rendered in a
 * report; anything that does not is a format defect, not a reader defect.
 */
function readRow(json: string): ExecutionSummary {
  const parsed: unknown = JSON.parse(json);
  if (typeof parsed !== "object" || parsed === null)
    throw new Error("a row must be an object");

  const row = parsed as ExecutionSummary;

  if (!Object.values(ExecutionStatus).includes(row.status)) {
    throw new Error(`unknown status in row: ${String(row.status)}`);
  }
  if (
    !(CLASSIFICATION_RULES as readonly string[]).includes(
      row.classificationRule,
    )
  ) {
    throw new Error(
      `unknown classification rule in row: ${String(row.classificationRule)}`,
    );
  }
  if (
    row.failureCode !== null &&
    !(EXECUTION_FAILURE_CODES as readonly string[]).includes(row.failureCode)
  ) {
    throw new Error(`unknown failure code in row: ${String(row.failureCode)}`);
  }

  return row;
}

/* -------------------------------------------------------------------------- */
/* Every outcome the tool can produce                                          */
/* -------------------------------------------------------------------------- */

interface RowCase {
  readonly name: string;
  readonly observation: Partial<ExecutionObservation>;
  readonly status: ExecutionStatus;
  readonly rule: string;
  readonly failureCode: ExecutionFailureCode | null;
  readonly signal: string | null;
}

const ROWS: readonly RowCase[] = [
  {
    name: "a clean run",
    observation: {},
    status: ExecutionStatus.Succeeded,
    rule: "clean-exit",
    failureCode: null,
    signal: null,
  },
  {
    name: "a failing suite",
    observation: { exitCode: 1, frameworkVerdict: FAILED_VERDICT },
    status: ExecutionStatus.Failed,
    rule: "framework-reported-failure",
    failureCode: null,
    signal: null,
  },
  {
    name: "an exhausted deadline",
    observation: {
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      frameworkVerdict: UNKNOWN_VERDICT,
    },
    status: ExecutionStatus.Errored,
    rule: "deadline-exceeded",
    failureCode: "DEADLINE_EXCEEDED",
    signal: "SIGKILL",
  },
  {
    name: "a crash",
    observation: {
      exitCode: null,
      signal: "SIGSEGV",
      frameworkVerdict: UNKNOWN_VERDICT,
    },
    status: ExecutionStatus.Errored,
    rule: "terminated-by-signal",
    failureCode: "PROCESS_TERMINATED_BY_SIGNAL",
    signal: "SIGSEGV",
  },
  {
    name: "a verdict that contradicts the exit code",
    observation: { exitCode: 0, frameworkVerdict: FAILED_VERDICT },
    status: ExecutionStatus.Errored,
    rule: "verdict-conflict",
    failureCode: "EXIT_CODE_VERDICT_CONFLICT",
    signal: null,
  },
  {
    name: "a refused spawn",
    observation: {
      started: false,
      exitCode: null,
      frameworkVerdict: UNKNOWN_VERDICT,
      timing: NO_TIMING,
      standardOutput: null,
      cause: { name: "Error", code: "ENOENT" },
    },
    status: ExecutionStatus.Errored,
    rule: "never-started",
    failureCode: "EXECUTABLE_NOT_FOUND",
    signal: null,
  },
  {
    name: "an interrupted run",
    observation: {
      exitCode: null,
      interruptRequested: true,
      frameworkVerdict: UNKNOWN_VERDICT,
    },
    status: ExecutionStatus.Cancelled,
    rule: "interrupt-requested",
    failureCode: "INTERRUPTED_BY_CALLER",
    signal: null,
  },
];

/* -------------------------------------------------------------------------- */
/* Round trip                                                                  */
/* -------------------------------------------------------------------------- */

describe("a stored row round-trips", () => {
  it.each<RowCase>(ROWS)(
    "$name",
    ({ observation: facts, status, rule, failureCode, signal }) => {
      const attempt = record(facts);

      // The attempt itself is coherent before it is summarised: the projection must never be
      // the only thing that fails, or the defect would be invisible until someone opened a
      // report.
      expect(verifyExecutionAttempt(attempt)).toStrictEqual([]);

      const summary = toExecutionSummary(attempt);
      const json = JSON.stringify(summary);
      const row = readRow(json);

      expect(row).toStrictEqual(summary);
      expect(row.status).toBe(status);
      expect(row.classificationRule).toBe(rule);
      expect(row.failureCode).toBe(failureCode);
      expect(row.signal).toBe(signal);
      expect(row.executionId).toBe("4f2a9c1e5d");
      expect(row.environment).toBe("staging");
      expect(row.browser).toBe("chrome:canary");
      expect(row.framework).toStrictEqual({
        name: "cypress",
        version: "14.2.0",
      });
    },
  );

  it("covers every status the domain defines", () => {
    const stored = new Set(ROWS.map((row) => row.status));

    expect([...stored].sort()).toStrictEqual(
      [...Object.values(ExecutionStatus)].sort(),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The shape of the row                                                        */
/* -------------------------------------------------------------------------- */

describe("the row has a fixed shape", () => {
  it("carries exactly the documented keys", () => {
    const summary = toExecutionSummary(record());
    const row = readRow(JSON.stringify(summary));

    // Two comparisons, because two different defects are possible. `JSON.stringify` drops
    // `undefined`, so a field that stopped being populated would vanish silently — that is
    // caught by comparing the decoded row with the value that was handed to the serialiser.
    // A rename or an unplanned addition is caught by comparing against the documented list.
    expect(Object.keys(row).sort()).toStrictEqual(Object.keys(summary).sort());
    expect(Object.keys(row).sort()).toStrictEqual([...EXPECTED_ROW_KEYS]);
  });

  it("keeps the output block to counts and a flag", () => {
    const row = readRow(JSON.stringify(toExecutionSummary(record())));

    expect(Object.keys(row.output).sort()).toStrictEqual([
      "standardErrorBytes",
      "standardOutputBytes",
      "truncated",
    ]);
    expect(row.output.standardOutputBytes).toBe(4_096);
    expect(row.output.standardErrorBytes).toBeNull();
    expect(row.output.truncated).toBe(true);
  });

  it("preserves the timing facts reporting depends on", () => {
    const started = readRow(
      JSON.stringify(
        toExecutionSummary(
          record({ exitCode: 1, frameworkVerdict: FAILED_VERDICT }),
        ),
      ),
    );
    const neverStarted = readRow(
      JSON.stringify(
        toExecutionSummary(
          record({
            started: false,
            exitCode: null,
            frameworkVerdict: UNKNOWN_VERDICT,
            timing: NO_TIMING,
            standardOutput: null,
          }),
        ),
      ),
    );

    expect(started.startedAt).toBe(STARTED_AT);
    expect(started.completedAt).toBe(COMPLETED_AT);
    expect(started.durationMs).toBe(119_000);

    // A run that never started keeps its absent duration absent, so an aggregate cannot
    // count it as an instantaneous success.
    expect(neverStarted.startedAt).toBeNull();
    expect(neverStarted.completedAt).toBeNull();
    expect(neverStarted.durationMs).toBeNull();
  });

  it("records lineage so a retry chain survives storage", () => {
    const row = readRow(
      JSON.stringify(
        toExecutionSummary(
          record({ lineage: { attempt: 2, parentExecutionId: "9c1e4f2a8b" } }),
        ),
      ),
    );

    expect(row.attempt).toBe(2);
    expect(row.parentExecutionId).toBe("9c1e4f2a8b");
  });
});

/* -------------------------------------------------------------------------- */
/* What must not cross                                                         */
/* -------------------------------------------------------------------------- */

describe("nothing private crosses into a row", () => {
  const allRows = (): readonly string[] =>
    ROWS.map((row) =>
      JSON.stringify(toExecutionSummary(record(row.observation))),
    );

  it("carries no failure prose", () => {
    // Every failure is stored as a code. The wording lives in the catalogue, so improving a
    // message is a code change rather than a data migration — and a stored row can be
    // pasted into a ticket without a redaction pass.
    const catalogueText = Object.values(EXECUTION_FAILURE_CATALOGUE).flatMap(
      (definition) => [definition.message, definition.hint],
    );

    for (const json of allRows()) {
      for (const text of catalogueText) {
        expect(json).not.toContain(text);
      }
    }
  });

  it("carries no resolved base URL", () => {
    // Only the environment identifier is stored: a stored target would not survive a changed
    // profile schema, and a target with credentials must never be written down at all.
    for (const json of allRows()) {
      expect(json).not.toContain(BASE_URL);
      expect(json).not.toContain("staging.internal.example.test");
    }
  });

  it("carries no output location, digest or content", () => {
    // The row keeps how much output there was, not where it is or what it said.
    for (const json of allRows()) {
      expect(json).not.toContain(STDOUT_PATH);
      expect(json).not.toContain("a".repeat(64));
    }
  });

  it("stays small enough to store per run", () => {
    // A row that grew with the size of the output would be a row nobody keeps. The bound is
    // deliberately loose; it catches content creeping in, not a field being added.
    for (const json of allRows()) {
      expect(json.length).toBeLessThan(1_000);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Reproducibility                                                             */
/* -------------------------------------------------------------------------- */

describe("reproducibility", () => {
  it("produces byte-equal JSON for the same observation", () => {
    // History is only diffable and de-duplicable if the same run describes itself the same
    // way twice. This is also what a retry inherits: one record per attempt, identical
    // identity rules, so the two rows differ only where the run did.
    const first = JSON.stringify(
      toExecutionSummary(
        record({ exitCode: 1, frameworkVerdict: FAILED_VERDICT }),
      ),
    );
    const second = JSON.stringify(
      toExecutionSummary(
        record({ exitCode: 1, frameworkVerdict: FAILED_VERDICT }),
      ),
    );

    expect(first).toBe(second);
  });

  it("produces a fresh value each time it is projected", () => {
    // The projection is not memoised and does not hand back the attempt's own objects, so a
    // caller may hold one row while another is produced.
    const attempt = record();

    expect(toExecutionSummary(attempt)).not.toBe(toExecutionSummary(attempt));
  });

  it("reads no ambient clock", () => {
    // Recording and projecting take every value as an argument. A clock read anywhere in
    // this path would make a stored row depend on when it was stored.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("the persistence path must not read the system clock");
    });

    try {
      for (const row of ROWS) {
        expect(() =>
          JSON.stringify(toExecutionSummary(record(row.observation))),
        ).not.toThrow();
      }
    } finally {
      spy.mockRestore();
    }
  });
});
