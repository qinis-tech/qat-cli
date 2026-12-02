/**
 * Counting for a diagnostic report.
 *
 * One producer of the counts. Everything downstream — terminal summary, JSON export, stored history — reads these
 * numbers rather than counting for itself, which is what makes "the totals match the findings" a property of the code
 * instead of something every formatter has to remember.
 *
 * Imports come straight from `core/application/checks.ts`, not through `./contracts.js`: that module is a migration
 * bridge, and a file that will be deleted should not be in the import path of one that will not.
 *
 * ## Counting happens once, over the finished list
 *
 * No incremental counter to forget a branch or double-count a retry. The fold is total — every outcome lands in exactly
 * one status bucket, one severity bucket and one category bucket — so `sum(byStatus) === total` holds by construction
 * rather than by review.
 *
 * The gap count is accumulated in that *same* pass rather than by a second traversal. The two are then equal by
 * construction, and `incomplete ≤ byStatus.skipped` cannot drift: a second walk would be a correctness dependency on a
 * helper that could later be optimised into disagreeing.
 *
 * ## Buckets are literals, never generated
 *
 * Each bucket is written out rather than built by iterating the closed set. A generated bucket is the one thing that
 * lets a summary silently stop counting a newly added status; a literal one makes that a compile error in every place
 * that must count it — which is exactly the moment somebody should decide what the new status means for a report.
 *
 * ## What this module deliberately does not do
 *
 * **It does not decide whether the run is blocked.** `isBlocked()` answers that from the outcome statuses, and a second
 * implementation here — even one that agreed today — is a second place to change when the rule changes. `blocksRun()`
 * below *adds* strict mode to `isBlocked()`; it never re-derives blocking.
 *
 * **It does not order the outcomes.** The report arrives in the catalogue's declaration order, and that order is part
 * of the contract: it puts "the configuration is missing" above "the configuration is invalid" so the reader works down
 * the list. Sorting by category would produce an order that is stable and wrong — consequences above causes.
 */

import {
  CheckSkipReason,
  CheckStatus,
  type CheckCategory,
  type CheckOutcome,
  type CheckSeverity,
  type DoctorReport,
} from "../../core/application/checks.js";
import { isBlocked } from "../../core/application/checks.js";

/**
 * Counts over a completed run.
 *
 * `blocking` is a rendering convenience ("2 blocking findings") derived from the same `failed` bucket the caller already
 * has; it exists so a sentence needs no second lookup, not as an independent source of truth.
 *
 * `incomplete` is not a bucket — the outcomes counted here are already in `byStatus.skipped`. It is the distinction
 * between "twelve skipped" and "twelve skipped, and we learned nothing from any of them", which is the difference
 * between a clean run and one that never asked.
 */
export interface CheckSummary {
  readonly total: number;
  readonly byStatus: Readonly<Record<CheckStatus, number>>;
  readonly bySeverity: Readonly<Record<CheckSeverity, number>>;
  readonly byCategory: Readonly<Record<CheckCategory, number>>;
  readonly blocking: number;
  readonly incomplete: number;
}

/**
 * Whether a skip means "nobody gathered what this check needed".
 *
 * Named by the value it counts, not by a list of tolerated others. `input-unavailable` is a fact about the **caller**:
 * no evidence was collected, the question was never asked, and the cause appears nowhere else in the report — which
 * makes it the one gap a reader cannot deduce from the rest of the list.
 *
 * `precondition-failed` is a fact about the **project**, and its cause is already an outcome. Counting it here as well
 * would report one condition twice, the same collapse `isBlocked()` refuses when it declines to count a skipped
 * consequence as a second failure.
 *
 * Read through the discriminated union rather than through a cast: `status === CheckStatus.Skipped` narrows to
 * `CheckSkipped`, whose field is `reason`. An earlier revision read `skipReason` through an intersection type — it
 * compiled, type-checked, and counted nothing at all, which is why two cases failed and a third passed vacuously.
 *
 * Duplicated deliberately for now: `verdict.ts` holds the same predicate because it must not import this module (that
 * would be a cycle), and `core/application/checks.ts` does not export one yet. When it does — `isIncomplete(outcome)` —
 * all three call sites collapse onto it and both copies go.
 */
function didNotEstablish(outcome: CheckOutcome): boolean {
  return (
    outcome.status === CheckStatus.Skipped &&
    outcome.reason === CheckSkipReason.InputUnavailable
  );
}

/**
 * How many outcomes failed to establish what they set out to establish.
 *
 * Exported because `summarise()` derives `CheckSummary.incomplete` from it and a test asserts the two agree — one
 * definition, two consumers. Anything that needs the number before a summary exists calls this rather than counting
 * skips itself.
 */
export function countIncomplete(outcomes: readonly CheckOutcome[]): number {
  let incomplete = 0;

  for (const outcome of outcomes) {
    if (didNotEstablish(outcome)) incomplete += 1;
  }

  return incomplete;
}

/**
 * A summary with every bucket present and zeroed.
 *
 * A fully filtered run still owes its renderer a summary of the right shape rather than `undefined`, and no formatter
 * should have to special-case emptiness.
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
    incomplete: 0,
  });
}

/**
 * Derives the counts from a completed run.
 *
 * One pass, no early exits, no mutation of the input. The accumulators are local and mutable and frozen on the way out:
 * building an immutable object incrementally would allocate once per outcome for no gain.
 *
 * `blocking` counts `failed` outcomes rather than reading a per-outcome flag, because `CheckOutcome` has no such flag.
 * Whether a failure blocks is settled by the check's declared severity, and the catalogue test guarantees that only an
 * `error`-severity check can produce `failed` at all — so `failed` and "blocks" are the same set, and the summary says
 * so once.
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

  let incomplete = 0;

  for (const outcome of outcomes) {
    byStatus[outcome.status] += 1;
    bySeverity[outcome.severity] += 1;
    byCategory[outcome.category] += 1;

    // Same pass, same predicate as `countIncomplete`. The two being equal is not asserted after the fact — it is true
    // because there is one traversal.
    if (didNotEstablish(outcome)) incomplete += 1;
  }

  return Object.freeze({
    total: outcomes.length,
    byStatus: Object.freeze(byStatus),
    bySeverity: Object.freeze(bySeverity),
    byCategory: Object.freeze(byCategory),
    blocking: byStatus[CheckStatus.Failed],
    incomplete,
  });
}

/**
 * Whether this run should stop the caller.
 *
 * `isBlocked()` answers the ordinary question: did any check fail. Strict mode is the additional, per-command opinion
 * that warnings are also unacceptable — a property of the *run*, not of a finding, which is why it is a parameter here
 * and appears nowhere in an outcome.
 *
 * Written as "isBlocked, or strict and something warned" rather than as a fresh scan, so the product has exactly one
 * definition of blocking and this function can only ever add to it.
 *
 * Note what strictness does *not* cover: a gap. `--strict` is documented as "treat warnings as blocking", and a check
 * that could not run is not a warning. Gaps cap the verdict at `ready-with-warnings` and never fail a run, because a
 * missing evidence collector is a defect in QAT rather than a reason to refuse somebody's project.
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
