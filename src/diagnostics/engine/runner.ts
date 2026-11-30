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
    /** True when the check exceeded its category bound. */
    readonly slow: boolean;
  }) => void;
}

/**
 * Executes one check and returns its outcome.
 *
 * Exactly one outcome per check, because `CheckVerdict` is one verdict. The
 * catalogue settled that when it chose one identifier per *question*: a check with
 * several things to say says them in one finding.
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
  const boundMs = resolveTimeout(check, input.policy, input.remainingMs);

  if (boundMs <= 0) {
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

  try {
    const verdict = check.evaluate(input.facts);
    const durationMs = elapsed(input, startedAt);
    const outcome = toOutcome(check, verdict);

    input.logger.checkFinished({
      checkId: check.id,
      category: check.category,
      status: outcome.status,
      durationMs,
      slow: durationMs > boundMs,
    });

    return outcome;
  } catch {
    const durationMs = elapsed(input, startedAt);

    // A defect in this layer, not a condition of the project: the catalogue's own
    // guards — `present()`, `requireFact()` — throw here when a check reads
    // evidence it never declared.
    //
    // Reported rather than propagated, because a run that stops at the first
    // imperfect check tells the reader nothing about the other nine. Reported as
    // `skipped` rather than `passed`, because the question was never answered;
    // and not as `failed`, because the project has done nothing wrong.
    const outcome = skipped(
      check,
      CheckSkipReason.InputUnavailable,
      "QAT encountered an internal error while running this check, so the question was not answered. This is a defect in QAT, not in your project.",
    );

    input.logger.checkFinished({
      checkId: check.id,
      category: check.category,
      status: outcome.status,
      durationMs,
      slow: durationMs > boundMs,
    });

    return outcome;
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

  // `CheckSkipReason` asks *whose problem* a skip is, and offers two answers.
  // Neither a category filter nor evidence nobody gathered is a project problem,
  // so both land on `InputUnavailable` — "a fact about the caller" — with the
  // specific cause in the sentence. A third enum member for the caller's own
  // filter would make every consumer handle a case that says nothing about the
  // project.
  const explanation =
    skip === undefined
      ? "The check was not scheduled."
      : skip.kind === "filtered"
        ? `Not selected by the ${skip.by} filter.`
        : skip.kind === "disabled"
          ? `Disabled by ${skip.by}.`
          : `The ${skip.group} evidence this check reads was not gathered.`;

  return skipped(check, CheckSkipReason.InputUnavailable, explanation);
}

/* -------------------------------------------------------------------------- */
/* Bounds                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The bound this check is observed against.
 *
 * Precedence is short because the model is short: the category, then the global
 * default. A check cannot declare its own bound — `CheckDefinition` has no such
 * field — so there is no third case to get wrong.
 *
 * Clamped by the policy ceiling and by whatever remains of the run budget, so a
 * single over-eager check cannot consume a run it shares with nine others.
 */
export function resolveTimeout(
  check: DiagnosticCheck,
  policy: TimeoutPolicy,
  remainingMs?: number,
): number {
  const bound = Math.min(
    policy.categoryTimeoutMs[check.category] ?? policy.defaultTimeoutMs,
    MAX_CHECK_TIMEOUT_MS,
  );

  return remainingMs === undefined ? bound : Math.min(bound, remainingMs);
}

/* -------------------------------------------------------------------------- */
/* Verdict → outcome                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Maps a `CheckVerdict` onto the catalogue's `CheckOutcome` union.
 *
 * No severity translation, and that is worth stating: `CheckSeverity` *is*
 * `DiagnosticSeverity`. An earlier draft of this file invented a mapping between
 * them, which is precisely how two names for one concept start disagreeing.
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
function elapsed(
  input: { readonly clock: CheckClockPort },
  startedAt: number,
): number {
  return Math.max(0, input.clock.now() - startedAt);
}
