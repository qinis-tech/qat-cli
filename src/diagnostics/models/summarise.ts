/**
 * Counting for a diagnostic report.
 *
 * One producer of the counts. Everything downstream — terminal summary, JSON
 * export, stored history — reads these numbers rather than counting for itself,
 * which is what makes "the totals match the findings" a property of the code
 * instead of something every formatter has to remember.
 *
 * Imports come straight from `core/application/checks.ts`, not through
 * `./contracts.js`: that module is now a migration bridge, and a file that will be
 * deleted should not be in the import path of one that will not.
 *
 * ## Counting happens once, over the finished list
 *
 * No incremental counter to forget a branch or double-count a retry. The fold is
 * total — every outcome lands in exactly one status bucket, one severity bucket and
 * one category bucket — so `sum(byStatus) === total` holds by construction rather
 * than by review.
 *
 * ## Buckets are literals, never generated
 *
 * Each bucket is written out rather than built by iterating the closed set. A
 * generated bucket is the one thing that lets a summary silently stop counting a
 * newly added status; a literal one makes that a compile error in every place that
 * must count it — which is exactly the moment somebody should decide what the new
 * status means for a report.
 *
 * ## What this module deliberately does not do
 *
 * **It does not decide whether the run is blocked.** `isBlocked()` answers that
 * from the outcome statuses, and a second implementation here — even one that
 * agreed today — is a second place to change when the rule changes. `blocksRun()`
 * below *adds* strict mode to `isBlocked()`; it never re-derives blocking.
 *
 * **It does not order the outcomes.** The report arrives in the catalogue's
 * declaration order, and that order is part of the contract: it puts "the
 * configuration is missing" above "the configuration is invalid" so the reader
 * works down the list. Sorting by category would produce an order that is stable
 * and wrong — consequences above causes.
 */

import type {
  CheckCategory,
  CheckOutcome,
  CheckSeverity,
  DoctorReport,
} from "../../core/application/checks.js";
import { CheckStatus, isBlocked } from "../../core/application/checks.js";

/**
 * Counts over a completed run.
 *
 * `blocking` is a rendering convenience ("2 blocking findings") derived from the
 * same `failed` bucket the caller already has; it exists so a sentence needs no
 * second lookup, not as an independent source of truth.
 */
export interface CheckSummary {
  readonly total: number;
  readonly byStatus: Readonly<Record<CheckStatus, number>>;
  readonly bySeverity: Readonly<Record<CheckSeverity, number>>;
  readonly byCategory: Readonly<Record<CheckCategory, number>>;
  readonly blocking: number;
}

/**
 * A summary with every bucket present and zeroed.
 *
 * A fully filtered run still owes its renderer a summary of the right shape rather
 * than `undefined`, and no formatter should have to special-case emptiness.
 */
export function emptySummary(): CheckSummary {
  return Object.freeze({
    total: 0,
    byStatus: Object.freeze<Record<CheckStatus, number>>({
      [CheckStatus.Passed]: 0,
      [CheckStatus.Warned]: 0,
      [CheckStatus.Failed]: 0,
      [CheckStatus.Skipped]: 0,
    }),
    bySeverity: Object.freeze<Record<CheckSeverity, number>>({
      error: 0,
      warning: 0,
      information: 0,
    }),
    byCategory: Object.freeze<Record<CheckCategory, number>>({
      runtime: 0,
      "package-manager": 0,
      "project-structure": 0,
      "cypress-installation": 0,
      "cypress-configuration": 0,
      "qat-configuration": 0,
      "environment-profiles": 0,
      "output-permissions": 0,
    }),
    blocking: 0,
  });
}

/**
 * Derives the counts from a completed run.
 *
 * One pass, no early exits, no mutation of the input. The accumulators are local
 * and mutable and frozen on the way out: building an immutable object
 * incrementally would allocate once per outcome for no gain.
 *
 * `blocking` counts `failed` outcomes rather than reading a per-outcome flag,
 * because `CheckOutcome` has no such flag. Whether a failure blocks is settled by
 * the check's declared severity, and the catalogue test guarantees that only an
 * `error`-severity check can produce `failed` at all — so `failed` and "blocks"
 * are the same set, and the summary says so once.
 */
export function summarise(outcomes: readonly CheckOutcome[]): CheckSummary {
  const byStatus: Record<CheckStatus, number> = {
    [CheckStatus.Passed]: 0,
    [CheckStatus.Warned]: 0,
    [CheckStatus.Failed]: 0,
    [CheckStatus.Skipped]: 0,
  };

  const bySeverity: Record<CheckSeverity, number> = {
    error: 0,
    warning: 0,
    information: 0,
  };

  const byCategory: Record<CheckCategory, number> = {
    runtime: 0,
    "package-manager": 0,
    "project-structure": 0,
    "cypress-installation": 0,
    "cypress-configuration": 0,
    "qat-configuration": 0,
    "environment-profiles": 0,
    "output-permissions": 0,
  };

  for (const outcome of outcomes) {
    byStatus[outcome.status] += 1;
    bySeverity[outcome.severity] += 1;
    byCategory[outcome.category] += 1;
  }

  return Object.freeze({
    total: outcomes.length,
    byStatus: Object.freeze(byStatus),
    bySeverity: Object.freeze(bySeverity),
    byCategory: Object.freeze(byCategory),
    blocking: byStatus[CheckStatus.Failed],
  });
}

/**
 * Whether this run should stop the caller.
 *
 * `isBlocked()` answers the ordinary question: did any check fail. Strict mode is
 * the additional, per-command opinion that warnings are also unacceptable — a
 * property of the *run*, not of a finding, which is why it is a parameter here and
 * appears nowhere in an outcome.
 *
 * Written as "isBlocked, or strict and something warned" rather than as a fresh
 * scan, so the product has exactly one definition of blocking and this function
 * can only ever add to it.
 */
export function blocksRun(
  report: DoctorReport,
  options: { readonly strict: boolean },
): boolean {
  if (isBlocked(report)) return true;

  return (
    options.strict &&
    report.outcomes.some((outcome) => outcome.status === CheckStatus.Warned)
  );
}
