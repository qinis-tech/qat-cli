/**
 * The check runner.
 *
 * Executes exactly one planned check and turns its verdict into a `CheckOutcome`
 * — the catalogue's own outcome type, not a parallel one. Two obligations live
 * here so they cannot be forgotten at a call site:
 *
 *  1. ISOLATE — a throw becomes a reported outcome instead of an exception. One
 *     broken check must never terminate unrelated ones, and a crashed check must
 *     never read as a clean one: an unanswered question is not a yes.
 *
 *  2. OBSERVE — every check is timed against its category bound and a slow one is
 *     logged. It is not *enforced*, and that is deliberate: `evaluate` is
 *     synchronous and pure, so nothing can interrupt it. A `Promise.race` would
 *     only stop waiting while the work carried on unobserved, and logging
 *     "cancelled" would be a lie about resources. The protection a user actually
 *     feels — refusing to start the next check — is the run budget, applied by
 *     the orchestrator.
 *
 * ## Two numbers, because two questions
 *
 * A check has a *category* bound, which describes the check, and an *effective*
 * bound, which is that bound clamped by whatever remains of the run budget, and
 * describes the schedule. `slow` is computed against the first, never the second:
 * a check that took 900 ms when 50 ms of budget remained is not a slow check, it
 * is a late one, and conflating the two publishes a scheduling fact as a
 * performance claim.
 *
 * ## A crash is reported, and it is reported as a defect
 *
 * The catalogue's `CheckSkipReason` asks *whose problem* a skip is and offers two
 * answers, neither of which is "QAT's own code failed". Until core grows a third
 * member, a crash keeps `InputUnavailable` — `countIncomplete` already treats any
 * skip as a gap, so the verdict is unaffected — but it carries an error code in
 * the structured log and in its explanation, so it is searchable and attributable
 * rather than an English sentence somebody has to read carefully.
 *
 * ## Why there is no result validation here
 *
 * A check returns a *verdict*; this layer builds the outcome. The contract is
 * enforced at construction, so the illegal state is never created and there is
 * nothing to audit afterwards.
 *
 * ## Why the outcome carries no duration
 *
 * `CheckOutcome` has no duration field, and adding one would fork the model every
 * consumer reads. Timings go to the structured log, which is where performance
 * questions are answered; the report answers "what is wrong with this project".
 *
 * ## Why nothing here is asynchronous
 *
 * A check is a pure function of gathered evidence. There is no I/O to await, so
 * there is no promise — and no abort signal, because there is nothing that could
 * observe one.
 */

import type {
  CheckCategory,
  CheckId,
  CheckOutcome,
} from "../../core/application/checks.js";
import { CheckSkipReason, CheckStatus } from "../../core/application/checks.js";
import type { CheckFacts } from "../checks/contracts.js";

import type {
  DiagnosticCheck,
  PlannedCheck,
  TimeoutPolicy,
} from "./contracts.js";
import { MAX_CHECK_TIMEOUT_MS } from "./policy.js";

/** A planned entry the planner decided should execute. */
export type RunnablePlannedCheck = PlannedCheck & { readonly action: "run" };

/**
 * Monotonic clock.
 *
 * Injected rather than read directly so durations become assertable without
 * sleeping, and so a wall-clock adjustment mid-run cannot produce a negative
 * elapsed time.
 */
export interface CheckClockPort {
  /** Milliseconds from an arbitrary origin. Strictly non-decreasing. */
  readonly now: () => number;
}

/**
 * Structured logging for check execution.
 *
 * Identifiers, categories, statuses and durations only. The runner never passes a
 * message, a finding, a fact or a configuration value: those can hold secrets,
 * and redaction belongs to the logger implementation — which cannot redact what it
 * never receives.
 *
 * `errorCode` is the one addition a crash needs. A stable code is safe to log, it
 * groups recurrences of the same defect, and it is the handle a bug report can
 * quote. The message and the stack stay out: the first may carry project values,
 * the second carries paths and internals.
 */
export interface CheckLoggerPort {
  readonly checkStarted: (event: {
    readonly checkId: CheckId;
    readonly category: CheckCategory;
  }) => void;

  readonly checkFinished: (event: {
    readonly checkId: CheckId;
    readonly category: CheckCategory;
    readonly status: CheckStatus;
    readonly durationMs: number;
    /** True when the check exceeded its *category* bound. */
    readonly slow: boolean;
    /** Present only when the check threw. */
    readonly errorCode?: string;
  }) => void;
}

/**
 * Executes one check and returns its outcome.
 *
 * Exactly one outcome per check, because `CheckVerdict` is one verdict. The
 * catalogue settled that when it chose one identifier per *question*: a check with
 * several things to say says them in one finding.
 *
 * The log event is emitted exactly once, from a single point after the outcome
 * exists. Two call sites (one in `try`, one in `catch`) could emit twice if the
 * logger itself threw, and a duplicated event is worse than a missing one: it
 * makes a single defect look like a pattern.
 */
export function runCheck(input: {
  readonly planned: RunnablePlannedCheck;
  readonly facts: CheckFacts;
  readonly clock: CheckClockPort;
  readonly logger: CheckLoggerPort;
  readonly policy: TimeoutPolicy;
  /** Time left in the overall run budget. Omitted means "unbounded by the run". */
  readonly remainingMs?: number;
}): CheckOutcome {
  const { check } = input.planned;
  const bounds = resolveBounds(check, input.policy, input.remainingMs);

  if (bounds.effectiveMs <= 0) {
    // The run's budget is spent. Reporting the check as skipped is honest: we did
    // not look, and the sentence says why. Starting it would produce a result
    // nobody budgeted for.
    return skipped(
      check,
      CheckSkipReason.InputUnavailable,
      "The run budget was exhausted before this check could start.",
    );
  }

  const startedAt = input.clock.now();
  input.logger.checkStarted({ checkId: check.id, category: check.category });

  const execution = executeCheck(check, input.facts);
  const durationMs = elapsed(input.clock, startedAt);
  const outcome = execution.outcome;

  input.logger.checkFinished({
    checkId: check.id,
    category: check.category,
    status: outcome.status,
    durationMs,
    slow: durationMs > bounds.categoryMs,
    ...(execution.errorCode === undefined
      ? {}
      : { errorCode: execution.errorCode }),
  });

  return outcome;
}

/**
 * Runs the check and never lets it throw.
 *
 * Separated from `runCheck` so the try/catch owns exactly one job — turning a
 * throw into an outcome — and so the logging path has no branch in it.
 */
function executeCheck(
  check: DiagnosticCheck,
  facts: CheckFacts,
): { readonly outcome: CheckOutcome; readonly errorCode?: string } {
  try {
    return { outcome: toOutcome(check, check.evaluate(facts)) };
  } catch (error) {
    // A defect in this layer, not a condition of the project: the catalogue's own
    // guards — `present()`, `requireFact()` — throw here when a check reads
    // evidence it never declared.
    //
    // Reported rather than propagated, because a run that stops at the first
    // imperfect check tells the reader nothing about the other nine. Reported as
    // `skipped` rather than `passed`, because the question was never answered;
    // and not as `failed`, because the project has done nothing wrong.
    const errorCode = errorCodeOf(error);

    return {
      outcome: skipped(
        check,
        CheckSkipReason.InputUnavailable,
        `QAT encountered an internal error (${errorCode}) while running this check, so the question was not answered. This is a defect in QAT, not in your project.`,
      ),
      errorCode,
    };
  }
}

/**
 * Converts a plan-level skip into an outcome.
 *
 * The planner already decided this check will not run. It still appears in the
 * report: a report that silently omits what it did not do cannot be audited, and
 * "we didn't look" is exactly the fact a reader needs.
 */
export function skipFromPlan(input: {
  readonly planned: PlannedCheck;
}): CheckOutcome {
  const { check, skip } = input.planned;

  return skipped(
    check,
    CheckSkipReason.InputUnavailable,
    explainPlanSkip(skip),
  );
}

/**
 * `CheckSkipReason` asks *whose problem* a skip is, and offers two answers.
 *
 * Neither a category filter nor evidence nobody gathered is a project problem,
 * so both land on `InputUnavailable` — "a fact about the caller" — with the
 * specific cause in the sentence. A third enum member for the caller's own filter
 * would make every consumer handle a case that says nothing about the project.
 */
function explainPlanSkip(skip: PlannedCheck["skip"]): string {
  if (skip === undefined) return "The check was not scheduled.";

  switch (skip.kind) {
    case "filtered":
      return `Not selected by the ${skip.by} filter.`;
    case "disabled":
      return `Disabled by ${skip.by}.`;
    default:
      return `The ${skip.group} evidence this check reads was not gathered.`;
  }
}

/* -------------------------------------------------------------------------- */
/* Bounds                                                                     */
/* -------------------------------------------------------------------------- */

/** The two bounds a check is judged by, kept distinct so neither lies about the other. */
export interface CheckBounds {
  /** The check's category bound: a statement about the check. Drives `slow`. */
  readonly categoryMs: number;
  /** That bound clamped by the remaining budget: a statement about the schedule. */
  readonly effectiveMs: number;
}

/**
 * Resolves both bounds.
 *
 * Precedence is short because the model is short: the category, then the global
 * default. A check cannot declare its own bound — `CheckDefinition` has no such
 * field — so there is no third case to get wrong.
 *
 * The ceiling and the remaining budget are applied to the effective bound only.
 * Applying them to the category bound is what made a check that ran late in a
 * starved run report itself as slow.
 */
export function resolveBounds(
  check: DiagnosticCheck,
  policy: TimeoutPolicy,
  remainingMs?: number,
): CheckBounds {
  const categoryMs = Math.min(
    policy.categoryTimeoutMs[check.category] ?? policy.defaultTimeoutMs,
    MAX_CHECK_TIMEOUT_MS,
  );

  return {
    categoryMs,
    effectiveMs:
      remainingMs === undefined
        ? categoryMs
        : Math.min(categoryMs, remainingMs),
  };
}

/* -------------------------------------------------------------------------- */
/* Verdict → outcome                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Maps a `CheckVerdict` onto the catalogue's `CheckOutcome` union.
 *
 * No severity translation, and that is worth stating: `CheckSeverity` *is*
 * `CheckSeverity` — one type, one definition. An earlier draft of this file
 * invented a mapping between two names for it, which is precisely how two names
 * for one concept start disagreeing.
 *
 * `failed` is only reachable for an `error`-severity check. The catalogue test
 * holds every entry to that rule, so this mapping does not enforce it and must not
 * silently correct it: a defensive downgrade here would hide a catalogue defect
 * behind plausible-looking output.
 *
 * The finding travels untouched. Its code, text and remedy belong to the layer
 * that produced it, and paraphrasing any of them here would drift from the check
 * within one release.
 */
function toOutcome(
  check: DiagnosticCheck,
  verdict: ReturnType<DiagnosticCheck["evaluate"]>,
): CheckOutcome {
  if (verdict.verdict === "pass") {
    return {
      check: check.id,
      category: check.category,
      severity: check.severity,
      status: CheckStatus.Passed,
    };
  }

  return {
    check: check.id,
    category: check.category,
    severity: check.severity,
    status:
      verdict.verdict === "fail" ? CheckStatus.Failed : CheckStatus.Warned,
    finding: verdict.finding,
  };
}

/**
 * Builds a skip outcome.
 *
 * `explanation` is mandatory in the type and mandatory in practice: "skipped" on
 * its own is the least useful word in a report, and a skip with no sentence reads
 * as an omission rather than a decision.
 */
function skipped(
  check: DiagnosticCheck,
  reason: CheckSkipReason,
  explanation: string,
): CheckOutcome {
  return {
    check: check.id,
    category: check.category,
    severity: check.severity,
    status: CheckStatus.Skipped,
    reason,
    explanation,
  };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/** Monotonic elapsed time. Never wall-clock: a clock change must not yield −1 ms. */
function elapsed(clock: CheckClockPort, startedAt: number): number {
  return Math.max(0, clock.now() - startedAt);
}

/**
 * A stable code for a thrown value, without importing the error hierarchy.
 *
 * Duck-typed on purpose: the runner should not depend on the concrete error class
 * to log a string, and `unknown` catches are the one place a structural read is
 * honest about how little we know. A thrown string, a rejected non-Error and an
 * `ApplicationError` all produce something quotable, and none of them produces a
 * message — which is the part that could carry a project value.
 */
function errorCodeOf(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code !== ""
    ? code
    : "QAT-DIAG-CHECK-CRASHED";
}
