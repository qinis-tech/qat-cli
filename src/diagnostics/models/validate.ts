/**
 * Boundary validation for diagnostic results.
 *
 * Two very different jobs, deliberately kept apart:
 *
 *   factories.ts   constructs results. A violated invariant there is OUR bug,
 *                  so it throws at the construction site, with a stack pointing
 *                  at the rule that produced it.
 *
 *   validate.ts    inspects results that came from somewhere else — JSON on
 *                  disk, a queue, a stored report written by another QAT
 *                  version, a test double, a hand-edited fixture. Throwing here
 *                  would be wrong: untrusted input is a normal occurrence, and
 *                  the caller needs to *decide* what to do about it.
 *
 * So this module never throws. It returns a `ValidationResult`: a boolean plus a
 * deterministically ordered list of issues, each carrying a path into the value
 * so a human can find the problem and a machine can react to the code.
 *
 * Division of labour with `schema.ts`, so no rule is defined twice:
 *   • STRUCTURAL rules (types, enums, required fields, identifier pattern,
 *     integer durations) live in the Zod schema.
 *   • CROSS-FIELD rules (skip ⟺ SKIP, FAIL must show its working, ERROR must be
 *     groupable, PASS/SKIP must not block, summary must match results) live here,
 *     because they are about meaning rather than shape.
 *
 * ## Why the semantic checks are typed against the parsed shape
 *
 * `z.infer<…>` models an optional property as `T | undefined`; the contract models
 * it as absent-or-value, which `exactOptionalPropertyTypes` treats as a different
 * type. The two are the same value at runtime and different types at compile time,
 * so the checks below are written against what Zod actually hands over, and the
 * one place that needs the contract type says so out loud.
 */

import type { z } from "zod";

import {
  CHECK_ID_PATTERN,
  DIAGNOSTIC_SCHEMA_VERSION,
  DIAGNOSTIC_SEVERITIES,
  DIAGNOSTIC_STATUSES,
} from "./contracts.js";
import type { DoctorResult, DoctorSummary } from "./contracts.js";
import { doctorReportSchema, doctorResultSchema } from "./schema.js";
import type { doctorSummarySchema } from "./schema.js";
import { summarise } from "./summarise.js";

/* -------------------------------------------------------------------------- */
/* Shapes                                                                     */
/* -------------------------------------------------------------------------- */

/** What Zod hands back for a result: the contract, with `| undefined` on every optional field. */
type ParsedResult = z.infer<typeof doctorResultSchema>;
type ParsedReport = z.infer<typeof doctorReportSchema>;
type ParsedSummary = z.infer<typeof doctorSummarySchema>;

/**
 * The part of a validator issue this module reads.
 *
 * Structural on purpose. Depending on the validator's exported `ZodIssue` would
 * tie this file to a type the library has already deprecated, and would break the
 * moment an issue gains or loses a field we do not use. Two members are all that
 * a path-and-code report needs.
 *
 * `path` is `PropertyKey[]` because that is what the library produces; a symbol
 * key is possible and is formatted rather than dropped.
 */
interface ZodIssueLike {
  readonly code: string;
  readonly path: readonly PropertyKey[];
}

/* -------------------------------------------------------------------------- */
/* Result types                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Machine-readable reason a value was rejected.
 *
 * Closed on purpose: consumers (CI gates, migration tooling, `qat doctor
 * --validate`) branch on the code, so a typo must be a compile error rather than
 * a silently ignored string comparison.
 */
export type ValidationCode =
  | "required" // a mandatory field is absent
  | "type" // wrong TypeScript/JSON type
  | "enum" // value outside a closed set
  | "range" // numeric constraint violated
  | "format" // identifier pattern or timestamp shape
  | "invariant" // individually valid, mutually contradictory
  | "unsupported-version" // schemaVersion we cannot interpret
  | "duplicate-check-id" // two results claim the same stable identity
  | "summary-mismatch" // aggregate totals disagree with the results
  | "ordering" // results are not in the contracted order
  | "truncated" // the issue list hit its cap
  | "internal"; // validation itself failed — treat as "not valid"

/** One reason a value was rejected. Paths only; values are never echoed. */
export interface ValidationIssue {
  /** Location inside the value, e.g. `results[3].evidence.detected`. */
  readonly path: string;
  readonly code: ValidationCode;
  /** Our own wording, stable across dependency upgrades. */
  readonly message: string;
}

/**
 * Outcome of a validation attempt.
 *
 * `ok` is only true for an empty issue list, so callers cannot accidentally
 * check one and not the other.
 */
export interface ValidationResult {
  readonly ok: boolean;
  readonly issues: readonly ValidationIssue[];
}

/**
 * Cap on reported issues.
 *
 * A structurally broken report can produce thousands of validator issues, which
 * is neither readable nor cheap to serialise. The first hundred are enough to fix
 * the problem; the truncation itself is reported so nobody thinks the list is
 * complete.
 */
export const MAX_ISSUES = 100;

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** Validates a single result received from outside the model. */
export function validateResult(value: unknown): ValidationResult {
  try {
    const parsed = doctorResultSchema.safeParse(value);
    if (!parsed.success) return fromZod(parsed.error.issues, value);

    return finish(checkResultInvariants(parsed.data));
  } catch (error) {
    return internalFailure(error);
  }
}

/** Validates an aggregate report, including its summary and its results. */
export function validateReport(value: unknown): ValidationResult {
  try {
    const parsed = doctorReportSchema.safeParse(value);
    if (!parsed.success) return fromZod(parsed.error.issues, value);

    const report = parsed.data;

    return finish([
      ...checkSchemaVersion(report.schemaVersion, "schemaVersion"),
      ...checkTimestamps(report),
      ...checkUniqueCheckIds(report.results),
      ...checkOrdering(report.results),
      ...checkSummaryConsistency(report),
      ...checkOutcomeConsistency(report),
      // Results inside a report are validated with the same rules as standalone ones; a report that
      // contains an invalid finding is not a valid report. `inner` rather than `issue` so the local
      // name does not shadow the factory that builds issues.
      ...report.results.flatMap((inner, index) =>
        checkResultInvariants(inner).map((nested) => ({
          ...nested,
          path: `results[${index}].${nested.path}`,
        })),
      ),
    ]);
  } catch (error) {
    return internalFailure(error);
  }
}

/* -------------------------------------------------------------------------- */
/* Cross-field rules for a single result                                      */
/* -------------------------------------------------------------------------- */

/**
 * The semantic half of the contract (see the invariant table on `DoctorResult`).
 *
 * Everything here is expressible only by looking at several fields at once, which
 * is exactly what a per-field schema cannot do — and exactly the class of mistake
 * that makes a diagnostic tool lie: a SKIP with no reason, a FAIL with no basis,
 * an ERROR nobody can group.
 */
function checkResultInvariants(result: ParsedResult): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  // Identifier pattern is re-checked here as well as in the schema: results also arrive from storage,
  // where a manual UPDATE or an old bug may have written a value the schema never saw.
  if (!CHECK_ID_PATTERN.test(result.checkId)) {
    issues.push(
      issue(
        "checkId",
        "format",
        "checkId must look like DEP-002 or DEP-002-CYPRESS",
      ),
    );
  }

  issues.push(...checkSchemaVersion(result.schemaVersion, "schemaVersion"));
  issues.push(...checkTimestamp(result.executedAt, "executedAt"));

  // I2 — a skip always explains itself.
  const hasSkip = result.skip !== undefined;
  if (result.status === "SKIP" && !hasSkip) {
    issues.push(
      issue("skip", "required", "status SKIP requires a skip reason"),
    );
  }
  if (result.status !== "SKIP" && hasSkip) {
    issues.push(
      issue(
        "skip",
        "invariant",
        "skip reason is only allowed when status is SKIP",
      ),
    );
  }

  // I3 — a failure must show its working.
  if (
    result.status === "FAIL" &&
    result.evidence === undefined &&
    result.explanation === undefined
  ) {
    issues.push(
      issue(
        "evidence",
        "required",
        "a FAIL must carry evidence or an explanation of what was observed",
      ),
    );
  }

  // I4 — errors must be groupable, not anonymous. `metadata` is a record, so the key is read with
  // bracket notation; the project forbids property access on index signatures precisely so that a key
  // like this is visible as a string lookup rather than a typed field.
  if (
    result.status === "ERROR" &&
    typeof result.metadata?.["errorCode"] !== "string"
  ) {
    issues.push(
      issue(
        "metadata.errorCode",
        "required",
        "an ERROR must carry metadata.errorCode",
      ),
    );
  }

  // I5 — nothing that found no problem may block.
  if (
    (result.status === "PASS" || result.status === "SKIP") &&
    result.blocking
  ) {
    issues.push(
      issue(
        "blocking",
        "invariant",
        `status ${result.status} must not be blocking`,
      ),
    );
  }

  // A non-blocking FAIL is legitimate (an advisory finding), but it must say so rather than looking
  // like a mistake in the aggregate.
  if (
    result.status === "FAIL" &&
    !result.blocking &&
    result.remediation === undefined
  ) {
    issues.push(
      issue(
        "remediation",
        "invariant",
        "a non-blocking FAIL should explain how to proceed",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Report-level rules                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Stable identities are unique within a report.
 *
 * Two findings under one ID make JSON consumers, history and `qat explain`
 * ambiguous. A rule that needs to report two conditions uses two IDs — the
 * catalogue owns that decision, not the aggregator.
 */
function checkUniqueCheckIds(
  results: readonly ParsedResult[],
): ValidationIssue[] {
  const firstSeen = new Map<string, number>();

  return results.flatMap((result, index) => {
    const previous = firstSeen.get(result.checkId);

    if (previous === undefined) {
      firstSeen.set(result.checkId, index);
      return [];
    }

    return [
      issue(
        `results[${index}].checkId`,
        "duplicate-check-id",
        `checkId is already used by results[${previous}]; a rule that reports two conditions needs two IDs`,
      ),
    ];
  });
}

/**
 * Ordering is part of the contract, not cosmetics: snapshots, diffs and JSON
 * comparisons are only meaningful if the same run produces the same order.
 */
function checkOrdering(results: readonly ParsedResult[]): ValidationIssue[] {
  const misplaced = results.findIndex((result, index) => {
    // The first result has nothing to be out of order against. Optional and explicitly guarded, because
    // an unchecked index access would be typed `DoctorResult | undefined` under `noUncheckedIndexedAccess`
    // and would be a lie about what the guard below proves.
    const previous = index > 0 ? results[index - 1] : undefined;
    if (previous === undefined) return false;

    return (
      result.category < previous.category ||
      (result.category === previous.category &&
        result.checkId < previous.checkId)
    );
  });

  return misplaced === -1
    ? []
    : [
        issue(
          `results[${misplaced}]`,
          "ordering",
          "results must be ordered by category, then checkId",
        ),
      ];
}

/**
 * The summary is derived, so it must equal what `summarise` would produce now.
 *
 * This is the check that catches the classic reporting bug — a stored summary that
 * no longer matches the findings it describes, usually after a partial write or a
 * hand-edited report.
 */
function checkSummaryConsistency(report: ParsedReport): ValidationIssue[] {
  return compareSummary(summariseParsed(report.results), report.summary);
}

/**
 * Counting is the aggregation module's job, and it is typed against the contract.
 *
 * The widening is real but harmless, and worth stating rather than hiding: `summarise` reads exactly
 * three required fields — `status`, `severity` and `blocking` — none of which the two shapes disagree
 * about. Re-implementing the count here to avoid the cast would create the second arithmetic this
 * whole module exists to prevent.
 */
function summariseParsed(results: readonly ParsedResult[]): DoctorSummary {
  return summarise(results as unknown as readonly DoctorResult[]);
}

function compareSummary(
  expected: DoctorSummary,
  actual: ParsedSummary,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  if (actual.total !== expected.total) {
    issues.push(
      issue(
        "summary.total",
        "summary-mismatch",
        `expected ${expected.total}, found ${actual.total}`,
      ),
    );
  }

  if (actual.blocking !== expected.blocking) {
    issues.push(
      issue(
        "summary.blocking",
        "summary-mismatch",
        `expected ${expected.blocking}, found ${actual.blocking}`,
      ),
    );
  }

  // Iterate the closed sets rather than the object's keys, so the issue order is stable and a missing
  // bucket is reported instead of being skipped.
  for (const status of DIAGNOSTIC_STATUSES) {
    const found = actual.byStatus[status];

    if (found !== expected.byStatus[status]) {
      issues.push(
        issue(
          `summary.byStatus.${status}`,
          "summary-mismatch",
          `expected ${expected.byStatus[status]}, found ${found}`,
        ),
      );
    }
  }

  for (const severity of DIAGNOSTIC_SEVERITIES) {
    const found = actual.bySeverity[severity];

    if (found !== expected.bySeverity[severity]) {
      issues.push(
        issue(
          `summary.bySeverity.${severity}`,
          "summary-mismatch",
          `expected ${expected.bySeverity[severity]}, found ${found}`,
        ),
      );
    }
  }

  return issues;
}

/**
 * `outcome` must be consistent with the findings, allowing for strict mode.
 *
 * Strict mode may promote warnings to `blocked`, so a blocked run with no blocking
 * findings is legal when warnings exist. Everything else is a contradiction: a
 * report cannot be healthy while containing a failure, and it cannot be blocked
 * while containing nothing that justifies it.
 */
function checkOutcomeConsistency(report: ParsedReport): ValidationIssue[] {
  const { byStatus, blocking } = report.summary;
  const issues: ValidationIssue[] = [];
  const failures = byStatus.FAIL + byStatus.ERROR;

  if (report.outcome === "healthy" && failures > 0) {
    issues.push(
      issue(
        "outcome",
        "invariant",
        "outcome cannot be healthy while failures exist",
      ),
    );
  }

  if (report.outcome === "healthy" && byStatus.WARN > 0) {
    issues.push(
      issue(
        "outcome",
        "invariant",
        "outcome cannot be healthy while warnings exist",
      ),
    );
  }

  if (report.outcome === "warnings" && failures > 0) {
    issues.push(
      issue(
        "outcome",
        "invariant",
        "outcome cannot be warnings while failures exist",
      ),
    );
  }

  if (blocking > 0 && report.outcome !== "blocked") {
    issues.push(
      issue(
        "outcome",
        "invariant",
        "blocking findings require the blocked outcome",
      ),
    );
  }

  if (report.outcome === "blocked" && blocking === 0 && byStatus.WARN === 0) {
    issues.push(
      issue(
        "outcome",
        "invariant",
        "blocked requires a blocking finding or a warning under strict mode",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Shared field rules                                                         */
/* -------------------------------------------------------------------------- */

/**
 * A report written by a newer QAT is rejected rather than partially understood.
 * A report from an older one is accepted, because additive evolution is the
 * documented rule for this contract.
 */
function checkSchemaVersion(version: number, path: string): ValidationIssue[] {
  if (!Number.isInteger(version) || version < 1) {
    return [issue(path, "range", "schemaVersion must be a positive integer")];
  }

  return version > DIAGNOSTIC_SCHEMA_VERSION
    ? [
        issue(
          path,
          "unsupported-version",
          `schemaVersion ${version} is newer than this build supports (${DIAGNOSTIC_SCHEMA_VERSION})`,
        ),
      ]
    : [];
}

function checkTimestamp(value: string, path: string): ValidationIssue[] {
  return Number.isNaN(new Date(value).getTime())
    ? [issue(path, "format", "must be a valid ISO 8601 instant")]
    : [];
}

function checkTimestamps(report: ParsedReport): ValidationIssue[] {
  const started = new Date(report.startedAt).getTime();
  const finished = new Date(report.finishedAt).getTime();

  if (Number.isNaN(started) || Number.isNaN(finished)) return [];

  return finished < started
    ? [
        issue(
          "finishedAt",
          "invariant",
          "finishedAt must not precede startedAt",
        ),
      ]
    : [];
}

/* -------------------------------------------------------------------------- */
/* Plumbing                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Converts validator issues into our vocabulary.
 *
 * The reported message is our own short wording rather than the library's text, so validation output
 * stays stable when a dependency rewords its messages — and so a value can never be echoed back by
 * accident through a generic template.
 *
 * `input` is carried only so `codeForZod` can tell "absent" from "wrong type"; it is never formatted
 * into a message.
 */
function fromZod(
  issues: readonly ZodIssueLike[],
  input: unknown,
): ValidationResult {
  return finish(
    issues.map((zodIssue) =>
      issue(
        formatPath(zodIssue.path),
        codeForZod(zodIssue, input),
        describeZod(zodIssue),
      ),
    ),
  );
}

/**
 * Maps a validator issue onto this module's own vocabulary.
 *
 * A table rather than a `switch` over the issue union: the names differ between validator versions
 * (`invalid_enum_value` became `invalid_value`, `invalid_string` became `invalid_format`), and a
 * `switch` over the union refuses to compile when a case names a code the current version does not
 * have. A string-keyed table compiles against any version and degrades an unknown code to `invariant`
 * rather than breaking the build.
 */
const VALIDATOR_CODE_MAP: Readonly<Record<string, ValidationCode>> = {
  // A value outside a closed set.
  invalid_value: "enum",
  invalid_enum_value: "enum",
  invalid_literal: "enum",

  // A value that does not match a pattern or an expected string shape.
  invalid_format: "format",
  invalid_string: "format",

  // Numeric bounds.
  too_small: "range",
  too_big: "range",
  not_multiple_of: "range",

  // A strict object with a key nobody declared. Kept as `invariant`: the path is the actionable part,
  // and a consumer has no different fix for it than for any other shape conflict.
  unrecognized_keys: "invariant",
};

/**
 * Distinguishes "the field is not there" from "the field holds the wrong thing".
 *
 * Read from the input rather than from the issue, because the field that used to carry this answer has
 * been removed from the library's issue type. Walking the path is version-proof: if the key is absent —
 * or explicitly `undefined`, which JSON cannot tell apart from absent — the reader needs to supply a
 * value, not change one.
 */
function codeForZod(zodIssue: ZodIssueLike, input: unknown): ValidationCode {
  if (zodIssue.code === "invalid_type") {
    return isAbsentAt(input, zodIssue.path) ? "required" : "type";
  }

  return VALIDATOR_CODE_MAP[zodIssue.code] ?? "invariant";
}

/** True when walking `path` through `input` reaches a missing value. */
function isAbsentAt(input: unknown, path: readonly PropertyKey[]): boolean {
  let current: unknown = input;

  for (const segment of path) {
    if (current === null || typeof current !== "object") return false;

    const record = current as Record<PropertyKey, unknown>;
    const next = record[segment];

    if (next === undefined) return true;

    current = next;
  }

  return current === undefined;
}

function describeZod(zodIssue: ZodIssueLike): string {
  // Deliberately generic: the path already tells a human where to look, and embedding received values
  // here is how secrets leak into validation output. The code appears as an identifier, not as data.
  return `value at ${formatPath(zodIssue.path) || "<root>"} does not satisfy the ${zodIssue.code} rule`;
}

/**
 * Renders a path as `results[3].evidence.detected`.
 *
 * Accepts `PropertyKey` because that is what the validator produces; a symbol key becomes its
 * description rather than throwing on a template literal.
 */
function formatPath(path: readonly PropertyKey[]): string {
  return path.reduce<string>((acc, segment) => {
    if (typeof segment === "number") return `${acc}[${segment}]`;

    const key = String(segment);

    return acc === "" ? key : `${acc}.${key}`;
  }, "");
}

function issue(
  path: string,
  code: ValidationCode,
  message: string,
): ValidationIssue {
  return Object.freeze({ path, code, message });
}

/**
 * Finalises a validation attempt: cap the list, sort deterministically, and
 * derive `ok` from the list so the two can never disagree.
 */
function finish(issues: readonly ValidationIssue[]): ValidationResult {
  const sorted = [...issues].sort((a, b) =>
    a.path === b.path
      ? a.code.localeCompare(b.code)
      : a.path.localeCompare(b.path),
  );

  const capped =
    sorted.length <= MAX_ISSUES
      ? sorted
      : [
          ...sorted.slice(0, MAX_ISSUES),
          issue(
            "",
            "truncated",
            `${sorted.length - MAX_ISSUES} further issues were not reported`,
          ),
        ];

  return Object.freeze({
    ok: capped.length === 0,
    issues: Object.freeze(capped),
  });
}

/**
 * Validation must never throw, including when a hostile object throws from a
 * getter during parsing. Falling back to an `internal` issue keeps the contract
 * "returns a result" true in every case, and refuses the value rather than
 * pretending it is fine.
 */
function internalFailure(error: unknown): ValidationResult {
  return Object.freeze({
    ok: false,
    issues: Object.freeze([
      issue(
        "",
        "internal",
        `validation could not complete (${error instanceof Error ? error.name : "unknown error"}); the value was not accepted`,
      ),
    ]),
  });
}
