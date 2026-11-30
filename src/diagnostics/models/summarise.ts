/**
 * Aggregation for the diagnostic report.
 *
 * One producer of the summary, one producer of the verdict, one comparator for
 * ordering. Everything downstream — terminal output, JSON, exit-code policy,
 * stored history — reads these results rather than counting for itself, which is
 * what makes "the totals match the findings" a property of the code instead of a
 * thing every formatter has to remember.
 *
 * Two ideas worth stating before the code:
 *
 *   • Counting happens once, at the end, over the frozen results. There is no
 *     increment-as-you-go counter to forget a branch or double-count a retry.
 *
 *   • `blocked` is a REPORT verdict, not a per-finding property. Strict mode may
 *     promote warnings to blocked; that decision belongs here, so that the word
 *     "blocking" keeps a single meaning everywhere else.
 *
 * Note what is deliberately NOT imported: `DIAGNOSTIC_STATUSES` and
 * `DIAGNOSTIC_SEVERITIES`. Iterating those tuples would produce buckets
 * dynamically, which is exactly what lets a summary silently stop counting a
 * newly added status. Every bucket below is a literal, so adding one to the union
 * breaks the build in each place that has to count it.
 */

import type {
  DiagnosticSeverity,
  DiagnosticStatus,
  DoctorOutcome,
  DoctorResult,
  DoctorSummary,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Summary                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A summary with every bucket present and zeroed.
 *
 * Written out literally rather than generated from the closed set so that adding
 * a status to `DiagnosticStatus` is a compile error here. That is the whole
 * point: a summary that silently stops counting a new status is exactly the bug
 * this model exists to prevent.
 */
export function emptySummary(): DoctorSummary {
  return Object.freeze({
    total: 0,
    byStatus: Object.freeze<Record<DiagnosticStatus, number>>({
      PASS: 0,
      WARN: 0,
      FAIL: 0,
      SKIP: 0,
      ERROR: 0,
    }),
    bySeverity: Object.freeze<Record<DiagnosticSeverity, number>>({
      CRITICAL: 0,
      HIGH: 0,
      MEDIUM: 0,
      LOW: 0,
      INFO: 0,
    }),
    blocking: 0,
  });
}

/**
 * Derives the summary from the results.
 *
 * Deliberately a pure fold with no early exits: every result contributes to
 * exactly one status bucket, exactly one severity bucket, and possibly one to the
 * blocking count, so `sum(byStatus) === total` holds by construction.
 *
 * The input is not mutated and not re-sorted; ordering is a separate concern
 * (`orderResults`) because a summary must be order-independent.
 */
export function summarise(results: readonly DoctorResult[]): DoctorSummary {
  // Local mutable accumulators, frozen on the way out: building an immutable
  // object incrementally would allocate once per result.
  const byStatus: Record<DiagnosticStatus, number> = {
    PASS: 0,
    WARN: 0,
    FAIL: 0,
    SKIP: 0,
    ERROR: 0,
  };
  const bySeverity: Record<DiagnosticSeverity, number> = {
    CRITICAL: 0,
    HIGH: 0,
    MEDIUM: 0,
    LOW: 0,
    INFO: 0,
  };
  let blocking = 0;

  for (const result of results) {
    byStatus[result.status] += 1;
    bySeverity[result.severity] += 1;

    // Read from the finding itself rather than deriving it from status/severity:
    // the flag was decided by the policy that produced the result, and re-deriving
    // it here would give us a second opinion that could disagree.
    if (result.blocking) blocking += 1;
  }

  return Object.freeze({
    total: results.length,
    byStatus: Object.freeze(byStatus),
    bySeverity: Object.freeze(bySeverity),
    blocking,
  });
}

/* -------------------------------------------------------------------------- */
/* Verdict                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The verdict for the whole run.
 *
 * Definitions, stated precisely because this is the value a CI job gates on:
 *
 *   blocked   something blocks — either a finding whose own flag is true, or a
 *             warning while strict mode is on.
 *   warnings  findings exist that do not block: warnings, and "advisory
 *             failures" (a FAIL with blocking:false — a real signal we choose not
 *             to stop for, e.g. a Cypress version newer than the tested maximum).
 *   healthy   nothing failed, warned or errored. Skips and passes are healthy.
 *
 * `strict` is a parameter rather than a global: the same project is legitimately
 * "warnings" on a laptop and "blocked" in CI, and making that explicit at the
 * call site is what stops a setting from being silently ignored in one path.
 */
export function outcomeOf(
  summary: DoctorSummary,
  options: { readonly strict: boolean },
): DoctorOutcome {
  if (summary.blocking > 0) return "blocked";
  if (options.strict && summary.byStatus.WARN > 0) return "blocked";

  const hasNonBlockingFindings =
    summary.byStatus.WARN > 0 ||
    summary.byStatus.FAIL > 0 ||
    summary.byStatus.ERROR > 0;

  return hasNonBlockingFindings ? "warnings" : "healthy";
}

/* -------------------------------------------------------------------------- */
/* Ordering                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The contracted result order: category, then checkId.
 *
 * Ordering is part of the contract, not a cosmetic choice. Snapshots, JSON diffs,
 * stored reports and the terminal summary are only comparable across runs if the
 * same set of findings always appears in the same order, and a check that runs
 * concurrently must not make the output depend on which promise settled first.
 *
 * The tie-break on checkId is stable, and duplicate IDs are rejected elsewhere, so
 * this comparator is a total order over a valid report.
 */
export function compareResults(a: DoctorResult, b: DoctorResult): number {
  if (a.category !== b.category) return a.category < b.category ? -1 : 1;
  if (a.checkId !== b.checkId) return a.checkId < b.checkId ? -1 : 1;

  return 0;
}

/** Returns a new, ordered array. The input array is never mutated. */
export function orderResults(
  results: readonly DoctorResult[],
): readonly DoctorResult[] {
  return Object.freeze([...results].sort(compareResults));
}
