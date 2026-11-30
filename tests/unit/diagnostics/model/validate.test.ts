/**
 * Unit tests for boundary validation.
 *
 * Two things are being pinned, and they are deliberately different in kind:
 *
 *   1. **Shape** — a value that is not a result is rejected, with a path pointing at the offending
 *      field. These cases assert `ok`, the `path`, and that an issue exists; they do NOT assert the
 *      issue `code`, because those codes come from the validator library's own vocabulary and pinning
 *      them would turn a dependency upgrade into a hundred test failures that say nothing about this
 *      codebase.
 *
 *   2. **Meaning** — cross-field rules the schema cannot express: skip implies a reason, a failure shows
 *      its working, an error is groupable, totals match the results, the outcome matches both. These
 *      codes are ours, so they are asserted exactly.
 *
 * Fixtures are hand-built plain objects rather than factory output. That is the point of this module:
 * it receives JSON from a file, a queue or another version of QAT, and it must never trust what the
 * factories would have guaranteed.
 */

import { describe, expect, it } from "vitest";

import {
  DIAGNOSTIC_SCHEMA_VERSION,
  type DoctorResult,
  type DoctorSummary,
} from "~/diagnostics/models/contracts.js";
import { pass } from "~/diagnostics/models/factories.js";
import { outcomeOf, summarise } from "~/diagnostics/models/summarise.js";
import {
  MAX_ISSUES,
  validateReport,
  validateResult,
} from "~/diagnostics/models/validate.js";

/**
 * The shape every fixture is: a JSON object whose fields a case may break.
 *
 * Deliberately loose — the whole point is to hand the validator values TypeScript would not allow — but
 * loose enough to read, which is why the helpers below add back the little structure the cases need.
 */
type Json = Record<string, unknown>;

/** A minimal valid result. Overrides are applied last, so a case can break exactly one thing. */
function result(overrides: Json = {}): Json {
  return {
    checkId: "DEP-002",
    checkName: "Supported Node.js version",
    category: "runtime",
    status: "PASS",
    severity: "INFO",
    blocking: false,
    message: "Node.js 20.11.1 is inside the supported range.",
    durationMs: 2,
    executedAt: "2025-01-14T09:22:41.117Z",
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    ...overrides,
  };
}

/** A blocking failure, for the cases that need one. */
function failure(overrides: Json = {}): Json {
  return result({
    status: "FAIL",
    severity: "CRITICAL",
    blocking: true,
    message: "Node.js v18.19.0 is outside the supported range.",
    evidence: { detected: "v18.19.0" },
    ...overrides,
  });
}

/**
 * A report whose summary and outcome are computed from the results, so only the field a case breaks can
 * produce an issue.
 */
function report(results: readonly Json[], overrides: Json = {}): Json {
  const summary = summarise(results as unknown as readonly DoctorResult[]);

  return {
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    sessionId: "01J8Z4Q9K2",
    qatVersion: "0.4.0",
    startedAt: "2025-01-14T09:22:41.000Z",
    finishedAt: "2025-01-14T09:22:42.000Z",
    durationMs: 1_000,
    results,
    summary,
    outcome: outcomeOf(summary, { strict: false }),
    ...overrides,
  };
}

/**
 * Reads the summary back out of a fixture with its real type.
 *
 * A fixture is `Json`, so `value.summary` is `unknown`: bracket access is required by
 * `noPropertyAccessFromIndexSignature`, and `{ ...value.summary }` cannot be spread at all because an
 * `unknown` is not an object type. One typed accessor keeps both problems out of the cases, which are
 * about validation rather than about reading bags of keys.
 */
function summaryOf(value: Json): DoctorSummary {
  return value["summary"] as DoctorSummary;
}

/** Codes present for a given path, so a case can assert one rule without listing the rest. */
function codesAt(
  issues: readonly { path: string; code: string }[],
  path: string,
): readonly string[] {
  return issues
    .filter((issue) => issue.path === path)
    .map((issue) => issue.code);
}

describe("validateResult — values that are valid", () => {
  it("accepts a well-formed pass", () => {
    expect(validateResult(result())).toStrictEqual({ ok: true, issues: [] });
  });

  it("accepts a failure that carries evidence", () => {
    expect(validateResult(failure()).ok).toBe(true);
  });

  it("accepts a failure that carries an explanation instead", () => {
    const value = result({
      status: "FAIL",
      severity: "HIGH",
      blocking: true,
      explanation: "The manifest could not be read.",
    });

    expect(validateResult(value).ok).toBe(true);
  });

  it("accepts a skip that names its reason", () => {
    const value = result({
      status: "SKIP",
      skip: { kind: "prerequisite-failed", prerequisite: "DEP-003" },
    });

    expect(validateResult(value).ok).toBe(true);
  });

  it("accepts an error that carries a groupable code", () => {
    const value = result({
      status: "ERROR",
      severity: "HIGH",
      blocking: true,
      metadata: { errorCode: "QAT-DIAG-UNEXPECTED" },
    });

    expect(validateResult(value).ok).toBe(true);
  });

  it("accepts a result produced by the factories", () => {
    // The two modules must agree: anything `finalise` builds has to survive the boundary unchanged.
    const built = pass({
      checkId: "CFG-001",
      checkName: "QAT configuration exists",
      category: "configuration",
      severity: "INFO",
      message: "No configuration found; defaults apply.",
      durationMs: 1,
      evidence: { searchedAt: "." },
    });

    expect(validateResult(built).ok).toBe(true);
  });
});

describe("validateResult — shape", () => {
  it("rejects a missing required field, naming it", () => {
    const { checkId: _omitted, ...withoutId } = result();
    const outcome = validateResult(withoutId);

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "checkId")).toContain("required");
  });

  it("rejects a wrong type", () => {
    const outcome = validateResult(result({ blocking: "yes" }));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "blocking")).toContain("type");
  });

  it("rejects a value outside a closed set", () => {
    const outcome = validateResult(result({ status: "OK" }));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "status")).toContain("enum");
  });

  it("rejects an unknown field, because a typo must not pass silently", () => {
    const outcome = validateResult(result({ sevrity: "HIGH" }));

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]?.message).toMatch(/unrecognized_keys/);
  });

  it("rejects an identifier that is not catalogue-shaped", () => {
    const outcome = validateResult(result({ checkId: "dep2" }));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "checkId")).toContain("format");
  });

  it("rejects a timestamp that is not an instant", () => {
    const outcome = validateResult(result({ executedAt: "yesterday" }));

    expect(outcome.ok).toBe(false);
    expect(outcome.issues.some((issue) => issue.path === "executedAt")).toBe(
      true,
    );
  });

  it.each([
    ["a negative duration", -1],
    ["a fractional duration", 1.5],
    ["NaN", Number.NaN],
  ])("rejects %s", (_label, durationMs) => {
    const outcome = validateResult(result({ durationMs }));

    expect(outcome.ok).toBe(false);
    expect(outcome.issues.some((issue) => issue.path === "durationMs")).toBe(
      true,
    );
  });
});

describe("validateResult — meaning", () => {
  it("rejects a skip with no reason", () => {
    const outcome = validateResult(result({ status: "SKIP" }));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "skip")).toContain("required");
  });

  it("rejects a skip reason on a status that is not a skip", () => {
    const outcome = validateResult(
      result({ skip: { kind: "disabled", by: "policy" } }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "skip")).toContain("invariant");
  });

  it("rejects a failure with neither evidence nor an explanation", () => {
    const outcome = validateResult(
      result({ status: "FAIL", severity: "CRITICAL", blocking: true }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "evidence")).toContain("required");
  });

  it("rejects an error with no groupable code", () => {
    const outcome = validateResult(
      result({ status: "ERROR", severity: "HIGH", blocking: true }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "metadata.errorCode")).toContain("required");
  });

  it.each(["PASS", "SKIP"])("rejects a blocking %s", (status) => {
    const outcome = validateResult(
      result({
        status,
        blocking: true,
        ...(status === "SKIP"
          ? { skip: { kind: "not-applicable", reason: "no Cypress project" } }
          : {}),
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "blocking")).toContain("invariant");
  });

  it("rejects a non-blocking failure that says nothing about what to do", () => {
    const outcome = validateResult(
      result({
        status: "FAIL",
        severity: "MEDIUM",
        blocking: false,
        explanation: "Cypress 14.0.0 is newer than the tested maximum.",
      }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "remediation")).toContain("invariant");
  });

  it("accepts a non-blocking failure that does say what to do", () => {
    const outcome = validateResult(
      result({
        status: "FAIL",
        severity: "MEDIUM",
        blocking: false,
        explanation: "Cypress 14.0.0 is newer than the tested maximum.",
        remediation: { summary: "Continue, and review the results with care." },
      }),
    );

    expect(outcome.ok).toBe(true);
  });

  it("rejects a schema version this build cannot interpret", () => {
    const outcome = validateResult(
      result({ schemaVersion: DIAGNOSTIC_SCHEMA_VERSION + 1 }),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "schemaVersion")).toContain(
      "unsupported-version",
    );
  });

  it("rejects a schema version below the first release", () => {
    const outcome = validateResult(result({ schemaVersion: 0 }));

    expect(outcome.ok).toBe(false);
    expect(outcome.issues.some((issue) => issue.path === "schemaVersion")).toBe(
      true,
    );
  });
});

describe("validateResult — degenerate input", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 42],
    ["a string", "DEP-002"],
    ["an array", []],
    ["an empty object", {}],
  ])("rejects %s without throwing", (_label, value) => {
    const outcome = validateResult(value);

    expect(outcome.ok).toBe(false);
    expect(outcome.issues.length).toBeGreaterThan(0);
  });

  it("never throws, even when reading the value throws", () => {
    // A getter that throws during parsing must become a rejected value, not an exception escaping into
    // the command that asked for validation.
    const hostile = {
      get checkId(): string {
        throw new Error("hostile getter");
      },
    };

    expect(() => validateResult(hostile)).not.toThrow();

    const outcome = validateResult(hostile);

    expect(outcome.ok).toBe(false);
    expect(outcome.issues[0]?.code).toBe("internal");
  });
});

describe("validateReport — values that are valid", () => {
  it("accepts a report with a passing result", () => {
    expect(validateReport(report([result()])).ok).toBe(true);
  });

  it("accepts a blocked report", () => {
    expect(validateReport(report([failure()])).ok).toBe(true);
  });

  it("accepts a report with no results at all", () => {
    // A category filter that matched nothing is a legitimate, healthy run.
    expect(validateReport(report([])).ok).toBe(true);
  });

  it("accepts results in the contracted order", () => {
    const outcome = validateReport(
      report([
        result({ checkId: "CFG-001", category: "configuration" }),
        result({ checkId: "DEP-002", category: "runtime" }),
      ]),
    );

    expect(outcome.ok).toBe(true);
  });
});

describe("validateReport — aggregate integrity", () => {
  it("rejects two results claiming one identifier", () => {
    const outcome = validateReport(report([result(), result()]));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "results[1].checkId")).toContain(
      "duplicate-check-id",
    );
  });

  it("rejects results out of order", () => {
    const outcome = validateReport(
      report([
        result({ checkId: "DEP-002", category: "runtime" }),
        result({ checkId: "CFG-001", category: "configuration" }),
      ]),
    );

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "results[1]")).toContain("ordering");
  });

  it("rejects a total that disagrees with the results", () => {
    const value = report([result()]);
    const outcome = validateReport({
      ...value,
      summary: { ...summaryOf(value), total: 99 },
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "summary.total")).toContain(
      "summary-mismatch",
    );
  });

  it("rejects a status bucket that disagrees with the results", () => {
    const value = report([result()]);
    const summary = summaryOf(value);

    const outcome = validateReport({
      ...value,
      summary: { ...summary, byStatus: { ...summary.byStatus, WARN: 1 } },
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "summary.byStatus.WARN")).toContain(
      "summary-mismatch",
    );
  });

  it("rejects a severity bucket that disagrees with the results", () => {
    const value = report([result()]);
    const summary = summaryOf(value);

    const outcome = validateReport({
      ...value,
      summary: {
        ...summary,
        bySeverity: { ...summary.bySeverity, CRITICAL: 1 },
      },
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "summary.bySeverity.CRITICAL")).toContain(
      "summary-mismatch",
    );
  });

  it("rejects a blocking count that disagrees with the results", () => {
    const value = report([result()]);
    const outcome = validateReport({
      ...value,
      summary: { ...summaryOf(value), blocking: 3 },
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "summary.blocking")).toContain(
      "summary-mismatch",
    );
  });

  it("rejects a healthy outcome over a failure", () => {
    const outcome = validateReport({
      ...report([failure()]),
      outcome: "healthy",
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "outcome")).toContain("invariant");
  });

  it("rejects a healthy outcome over a warning", () => {
    const warning = result({
      status: "WARN",
      severity: "MEDIUM",
      message: "Two lockfiles.",
    });
    const outcome = validateReport({
      ...report([warning]),
      outcome: "healthy",
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "outcome")).toContain("invariant");
  });

  it("rejects a blocked outcome with nothing to justify it", () => {
    const outcome = validateReport({
      ...report([result()]),
      outcome: "blocked",
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "outcome")).toContain("invariant");
  });

  it("rejects a finish that precedes its start", () => {
    const outcome = validateReport({
      ...report([result()]),
      startedAt: "2025-01-14T09:22:42.000Z",
      finishedAt: "2025-01-14T09:22:41.000Z",
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "finishedAt")).toContain("invariant");
  });

  it("rejects a report written by a newer build", () => {
    const outcome = validateReport({
      ...report([result()]),
      schemaVersion: DIAGNOSTIC_SCHEMA_VERSION + 1,
    });

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "schemaVersion")).toContain(
      "unsupported-version",
    );
  });
});

describe("validateReport — a broken result inside a report", () => {
  it("reports the inner problem at a prefixed path", () => {
    const outcome = validateReport(report([result({ status: "SKIP" })]));

    expect(outcome.ok).toBe(false);
    expect(codesAt(outcome.issues, "results[0].skip")).toContain("required");
  });

  it("reports a structural problem in an inner result at a prefixed path", () => {
    const outcome = validateReport(report([result({ severity: "TERRIBLE" })]));

    expect(outcome.ok).toBe(false);
    expect(
      outcome.issues.some((issue) => issue.path === "results[0].severity"),
    ).toBe(true);
  });
});

describe("validate — output discipline", () => {
  it("orders issues by path, then by code, so two runs are comparable", () => {
    const outcome = validateResult(
      result({ status: "SKIP", blocking: true, executedAt: "yesterday" }),
    );

    const paths = outcome.issues.map((issue) => issue.path);
    const sorted = [...paths].sort((a, b) => a.localeCompare(b));

    expect(paths).toStrictEqual(sorted);
  });

  it("is deterministic for the same input", () => {
    const value = report([result({ status: "SKIP" }), failure()]);

    expect(validateReport(value)).toStrictEqual(validateReport(value));
  });

  it("does not mutate the value it validates", () => {
    const value = report([result()]);
    const before = JSON.stringify(value);

    validateReport(value);

    expect(JSON.stringify(value)).toBe(before);
  });

  it("caps the issue list rather than reporting hundreds", () => {
    // Sixty empty results each miss ten required fields, which is six hundred issues from one input.
    // The cap is what stops a corrupt file turning a terminal into a waterfall.
    const outcome = validateReport(
      report(Array.from({ length: 60 }, () => ({}))),
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.issues).toHaveLength(MAX_ISSUES + 1);
    expect(outcome.issues.at(-1)?.code).toBe("truncated");
  });

  it("freezes what it returns", () => {
    const outcome = validateResult(result({ status: "SKIP" }));

    expect(Object.isFrozen(outcome)).toBe(true);
    expect(Object.isFrozen(outcome.issues)).toBe(true);
  });
});
