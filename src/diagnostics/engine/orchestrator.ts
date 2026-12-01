/**
 * The diagnostic orchestrator.
 *
 * Walks an execution plan and returns the report. Everything it could also have
 * done has a better home, and that narrowness is the design:
 *
 *   deciding what runs       → plan.ts    (pure: filters, validates ordering, marks skips)
 *   executing one check      → runner.ts  (observes, isolates, maps verdicts to outcomes)
 *   counting and exit codes  → core/application/checks.ts (`isBlocked`, `failedChecks`)
 *   rendering a report       → nowhere here
 *
 * What is left is exactly what requires having outcomes in hand: the precondition
 * cascade and budget accounting across checks.
 *
 * ## Synchronous, because nothing here waits
 *
 * A check is a pure function of evidence someone else gathered, so the whole walk
 * is synchronous. Declaring it `async` to "leave room" for a future await would be
 * a promise the code does not keep — and a caller awaiting it would be waiting for
 * something that was already finished. Callers call it and read the report.
 *
 * ## Why a broken catalogue throws instead of reporting
 *
 * `CheckOutcome.check` is a `CheckId` — a closed union of literal identifiers. A
 * plan defect is a fact about *QAT's catalogue*, and no identifier exists for "the
 * engine". Fabricating one does not compile; borrowing a real check's id would
 * blame a user's project for our bug, which is the one thing a diagnostic must
 * never do.
 *
 * So it throws, exactly as `present()` and `requireFact()` do for the same class of
 * mistake — loud in both directions. The catalogue test holds the invariant that
 * makes this unreachable: if it fires, the build is broken, not the project.
 */

import type {
  CheckCategory,
  CheckId,
  CheckOutcome,
  DoctorReport,
} from "../../core/application/checks.js";
import { CheckSkipReason, CheckStatus } from "../../core/application/checks.js";
import type { CheckFacts } from "../checks/contracts.js";

import type {
  DiagnosticCheck,
  PlannedCheck,
  TimeoutPolicy,
} from "./contracts.js";
import { planExecution } from "./plan.js";
import {
  runCheck,
  skipFromPlan,
  type CheckClockPort,
  type CheckLoggerPort,
  type RunnablePlannedCheck,
} from "./runner.js";

/**
 * Everything required to perform one diagnostic run.
 *
 * Declared here rather than in the shared contracts module because this file is
 * where each field is actually used, and because the two ports belong to the runner
 * — it is their only producer. A shared declaration of a port that only one module
 * writes and one module reads is a declaration that drifts.
 *
 * Note what is absent: no session id, no QAT version, no strict flag, no output
 * stream. `DoctorReport` is `{ outcomes }` and nothing else; session identity
 * belongs to whatever persists a run, and strictness is a command decision applied
 * through `isBlocked()` at the call site.
 */
export interface RunDiagnosticsOptions {
  /** The registered checks. Category filtering happens in the planner, not here. */
  readonly checks: readonly DiagnosticCheck[];

  /** Evidence gathered once, before the catalogue ran. */
  readonly facts: CheckFacts;

  /** Requested check categories. An empty list means "no category filter". */
  readonly categories: readonly CheckCategory[];

  readonly clock: CheckClockPort;
  readonly logger: CheckLoggerPort;
  readonly policy: TimeoutPolicy;
}

/**
 * Thrown when the catalogue contradicts itself: a precondition that is not
 * registered, or one declared after the check that waits on it.
 *
 * Carries the offending pair rather than only a rendered sentence, so a test can
 * assert on the ids and a developer can fix both halves in one edit.
 */
export class DiagnosticCatalogueError extends Error {
  constructor(
    readonly defect: {
      readonly kind: string;
      readonly checkId: CheckId;
      readonly precondition: CheckId;
    },
  ) {
    super(
      defect.kind === "precondition-unknown"
        ? `${defect.checkId} declares ${defect.precondition} as its precondition, but no such check is registered.`
        : `${defect.checkId} declares ${defect.precondition} as its precondition, but declares it afterwards.`,
    );

    this.name = "DiagnosticCatalogueError";
  }
}

/**
 * Runs the diagnostic engine.
 *
 * Returns a report for every *execution* problem — a check that throws, a budget
 * that runs out, a precondition that was never concluded. The only thing that
 * escapes is a defect in QAT's own catalogue, which no user action could have
 * caused or could fix.
 */
export function runDiagnostics(options: RunDiagnosticsOptions): DoctorReport {
  const planning = planExecution({
    checks: options.checks,
    categories: options.categories,
    facts: options.facts,
  });

  if (!planning.ok) {
    throw new DiagnosticCatalogueError(planning.defect);
  }

  const startedAt = options.clock.now();
  const outcomes: CheckOutcome[] = [];

  /**
   * Whether each already-concluded check produced a verdict.
   *
   * Kept beside the outcomes rather than re-derived from them: the lookup is O(1),
   * and scanning the outcome list once per check would make a ten-check run
   * quadratic for no benefit at all.
   */
  const verdicts = new Map<CheckId, CheckVerdict>();

  for (const planned of planning.plan.checks) {
    if (!isRunnable(planned)) {
      // The planner already decided this check will not run — wrong category, or
      // evidence nobody gathered. It still appears in the report: a report that
      // silently omits what it did not do cannot be audited, and "we didn't look"
      // is precisely the fact a reader needs.
      outcomes.push(skipFromPlan({ planned }));
      verdicts.set(planned.check.id, { satisfied: false });
      continue;
    }

    const blocker = unsatisfiedPrecondition(planned.check, verdicts);

    if (blocker !== undefined) {
      // A precondition that produced no verdict is not a verdict we may give.
      // Reporting a consequence as a second problem hides the cause, and the
      // reader ends up fixing the wrong thing.
      outcomes.push(preconditionSkip(planned.check, blocker));
      verdicts.set(planned.check.id, { satisfied: false });
      continue;
    }

    const outcome = runCheck({
      planned,
      facts: options.facts,
      clock: options.clock,
      logger: options.logger,
      policy: options.policy,
      // The runner owns the budget decision: it is the only place that can act on
      // it, and duplicating the arithmetic here would eventually disagree with it.
      remainingMs: remainingBudget(options, startedAt),
    });

    outcomes.push(outcome);
    verdicts.set(planned.check.id, verdictOf(outcome));
  }

  // The report's contents are frozen, not the array handed in: a consumer that
  // sorted `outcomes` in place would destroy the declaration order the report
  // depends on — which is the order a reader fixes things in.
  return Object.freeze({ outcomes: Object.freeze([...outcomes]) });
}

/* -------------------------------------------------------------------------- */
/* Narrowing                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Narrows a planned entry to one that will run.
 *
 * A type predicate rather than a `continue` after an equality test: `PlannedCheck`
 * is one interface with a union *field*, not a discriminated union, so TypeScript
 * narrows the field and not the object. Declaring the predicate here keeps the
 * narrowing in one place instead of a cast at every call site.
 */
function isRunnable(planned: PlannedCheck): planned is RunnablePlannedCheck {
  return planned.action === "run";
}

/* -------------------------------------------------------------------------- */
/* Preconditions                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Whether a check produced a verdict the rest of the run can rely on.
 *
 * A "verdict" means the check ran and answered — `passed` or `warned`. A `failed`
 * check is *not* satisfied, and that is the case that matters: a check that could
 * not locate a configuration must not let a validity check proceed to invent a
 * verdict about a file that was never found. `skipped` is likewise unsatisfied,
 * for the same reason — nothing was observed.
 */
interface CheckVerdict {
  readonly satisfied: boolean;
}

function verdictOf(outcome: CheckOutcome): CheckVerdict {
  return {
    satisfied:
      outcome.status === CheckStatus.Passed ||
      outcome.status === CheckStatus.Warned,
  };
}

/**
 * The declared precondition, when it did not produce a verdict.
 *
 * `CheckDefinition` allows one precondition rather than a set, and declaration
 * order guarantees it has already been concluded — so this is a map lookup, not a
 * graph walk.
 */
function unsatisfiedPrecondition(
  check: DiagnosticCheck,
  verdicts: ReadonlyMap<CheckId, CheckVerdict>,
): CheckId | undefined {
  const { precondition } = check;

  if (precondition === undefined) return undefined;

  return verdicts.get(precondition)?.satisfied === true
    ? undefined
    : precondition;
}

/**
 * Builds the skip outcome for a dependent check.
 *
 * Naming the precondition is the entire value of this outcome: it tells the reader
 * which single upstream problem to fix first, and it tells anyone reading a stored
 * report that QAT never observed the thing this check was supposed to judge.
 *
 * `precondition-failed` rather than `input-unavailable`, because this is a fact
 * about the *project* — the question is unanswerable until something else is fixed
 * — which is exactly the distinction the two skip reasons encode.
 */
function preconditionSkip(
  check: DiagnosticCheck,
  precondition: CheckId,
): CheckOutcome {
  return {
    check: check.id,
    category: check.category,
    severity: check.severity,
    status: CheckStatus.Skipped,
    reason: CheckSkipReason.PreconditionFailed,
    explanation: `Skipped because ${precondition} did not produce a verdict.`,
  };
}

/* -------------------------------------------------------------------------- */
/* Budget                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Time left for the next check.
 *
 * Measured on the injected monotonic clock and clamped at zero. A negative
 * remainder and an exhausted budget are different facts, and only one of them is
 * possible; letting −12 leak through would have the runner compare a bound against
 * a negative number and report a skip with a nonsensical cause.
 */
function remainingBudget(
  options: RunDiagnosticsOptions,
  startedAt: number,
): number {
  return Math.max(
    0,
    options.policy.runBudgetMs - (options.clock.now() - startedAt),
  );
}
