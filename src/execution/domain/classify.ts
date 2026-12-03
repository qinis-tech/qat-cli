/**
 * Status classification.
 *
 * A run's status is not something a layer asserts; it is derived from what was
 * observed. That is what makes "the dashboard says succeeded but the build is red"
 * structurally impossible instead of a recurring bug report.
 *
 * Precedence principle, in one sentence: facts about the run's *life* (did it start,
 * did our deadline fire, was it stopped) outrank any verdict, and any verdict
 * outranks a bare exit code.
 *
 * ## Rules versus statuses
 *
 * The domain's `ExecutionStatus` has four members; this table has ten rules. That is
 * deliberate. A status is what a user is told and what an exit code is derived from;
 * a rule is what a maintainer needs in order to know *why*. Several distinct faults
 * all report `errored`, and collapsing them at the source would throw away the only
 * cheap explanation available when a run goes wrong at 3am.
 *
 *   rule                        → status
 *   clean-exit                  → succeeded
 *   framework-reported-failure  → failed
 *   interrupt-requested         → cancelled
 *   interrupt-signal            → cancelled
 *   never-started               → errored
 *   deadline-exceeded           → errored
 *   terminated-by-signal        → errored
 *   missing-exit-code           → errored
 *   verdict-conflict            → errored
 *   unclassified-non-zero-exit  → errored
 *
 * The array order *is* the precedence — there is no second place where order is
 * decided — and the classification carries the id of the rule that produced it, so a
 * stored status can be explained without re-running anything.
 *
 * Pure and total: no I/O, no clock, no throwing.
 *
 * Immutability note: nothing here is frozen at runtime. The table is typed
 * `readonly`, so mutation is a compile error, and the classification is deep-frozen
 * once — with the record that contains it — at the persistence boundary. Freezing
 * here would be duplicate work on a path that runs per attempt.
 */
import { ExecutionStatus } from "../../core/domain/execution.js";

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Signals that request a graceful stop.
 *
 * `SIGSEGV` and friends are deliberately absent: a crash is not an interruption, and
 * mixing the two would report a crashing suite as "cancelled by the operator".
 */
export const INTERRUPT_SIGNALS = [
  "SIGINT",
  "SIGTERM",
  "SIGQUIT",
  "SIGHUP",
] as const;

/**
 * Every rule, in precedence order.
 *
 * This tuple is the authoritative ordering. The rule table below must contain the
 * same ids in the same order, and a test asserts it — so documentation, code and
 * behaviour cannot drift apart.
 */
export const CLASSIFICATION_RULES = [
  "never-started",
  "deadline-exceeded",
  "interrupt-requested",
  "interrupt-signal",
  "terminated-by-signal",
  "missing-exit-code",
  "verdict-conflict",
  "framework-reported-failure",
  "clean-exit",
  "unclassified-non-zero-exit",
] as const;

export type ClassificationRuleId = (typeof CLASSIFICATION_RULES)[number];

/** What the deciding rule was looking at; recorded so a status is self-explaining. */
export const CLASSIFICATION_BASES = [
  "lifecycle",
  "framework-report",
  "exit-code",
  "conflict",
  "incomplete",
] as const;

export type ClassificationBasis = (typeof CLASSIFICATION_BASES)[number];

/**
 * A derived status plus the reasoning behind it.
 *
 * `status` is the domain's own union, so this value can be handed straight to
 * `ExecutionResult.status` without a translation table anywhere else.
 */
export interface ExecutionClassification {
  readonly status: ExecutionStatus;
  readonly rule: ClassificationRuleId;
  readonly basis: ClassificationBasis;
}

/**
 * The only facts classification is allowed to read.
 *
 * Deliberately narrow: no status, no verdict text, no report contents. Anything not
 * listed here cannot influence the derived status, which is what keeps the decision
 * reproducible from a stored record.
 *
 * `frameworkOutcome` is a local literal union rather than an imported type: the
 * verdict shape belongs to the execution layer, which depends on this module, and a
 * type-only import back would form a cycle for no benefit.
 */
export interface ClassificationObservation {
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly interruptRequested: boolean;
  readonly frameworkOutcome: "passed" | "failed" | "unknown";
}

export function isClassificationRuleId(
  value: unknown,
): value is ClassificationRuleId {
  return (
    typeof value === "string" &&
    (CLASSIFICATION_RULES as readonly string[]).includes(value)
  );
}

export function isClassificationBasis(
  value: unknown,
): value is ClassificationBasis {
  return (
    typeof value === "string" &&
    (CLASSIFICATION_BASES as readonly string[]).includes(value)
  );
}

/* -------------------------------------------------------------------------- */
/* Predicates                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * True when a signal carried a request to stop.
 *
 * Written against the signal rather than against a status so it can be reused by both
 * the interruption rule and the crash rule without copying the list.
 */
function hasInterruptSignal(signal: string | null): boolean {
  return (
    signal !== null && (INTERRUPT_SIGNALS as readonly string[]).includes(signal)
  );
}

/**
 * True when a framework verdict and the exit code disagree.
 *
 * Only meaningful when both facts exist: an absent exit code is handled by its own,
 * earlier rule, because "no evidence" is not "contradictory evidence". A verdict of
 * `unknown` is silence, not disagreement, so it never conflicts.
 */
function contradictsExitCode(observation: ClassificationObservation): boolean {
  const { frameworkOutcome, exitCode } = observation;

  if (frameworkOutcome === "unknown" || exitCode === null) {
    return false;
  }

  return (frameworkOutcome === "passed") !== (exitCode === 0);
}

/* -------------------------------------------------------------------------- */
/* The rule table                                                              */
/* -------------------------------------------------------------------------- */

interface ClassificationRule {
  readonly id: ClassificationRuleId;
  readonly status: ExecutionStatus;
  readonly basis: ClassificationBasis;
  /** One sentence, used by documentation and by tests that pin the table. */
  readonly summary: string;
  readonly applies: (observation: ClassificationObservation) => boolean;
}

/**
 * The catch-all rule.
 *
 * Named rather than inlined because it is used twice: as the last entry of the table
 * and as the fallback that keeps `classifyExecution` total without a non-null
 * assertion.
 */
const UNCLASSIFIED_NON_ZERO_EXIT: ClassificationRule = {
  id: "unclassified-non-zero-exit",
  status: ExecutionStatus.Errored,
  basis: "exit-code",
  summary:
    "A non-zero exit with no readable verdict; treated as an infrastructure outcome.",
  // Catch-all: a test verdict is never inferred from a process code alone.
  applies: () => true,
};

/**
 * The ordered decision table.
 *
 * Every rule after the first may assume the run started, because the first rule has
 * already removed that case — the comment on each entry states the case it owns so no
 * rule silently overlaps another.
 *
 * Where several rules map to `errored`, that is the union doing its job: they share a
 * user-facing meaning ("the tests did not produce a verdict") while keeping distinct
 * explanations for the people who have to fix them.
 */
export const CLASSIFICATION_RULE_TABLE: readonly ClassificationRule[] = [
  {
    id: "never-started",
    status: ExecutionStatus.Errored,
    basis: "lifecycle",
    summary: "No framework process existed, so there is nothing to judge.",
    // Nothing ran, which is exactly the domain's definition of `errored`.
    applies: (observation) => !observation.started,
  },
  {
    id: "deadline-exceeded",
    status: ExecutionStatus.Errored,
    basis: "lifecycle",
    summary: "Our own deadline fired and the run was stopped.",
    // A timeout is an infrastructure outcome, not a cancellation: the caller asked for
    // a run, not for a stop. Reporting it as `cancelled` would let a suite that needs a
    // larger budget keep its verdict. If the domain ever adopts `timed-out`, this entry
    // and the interrupt entries below are the only ones that change.
    applies: (observation) => observation.timedOut,
  },
  {
    id: "interrupt-requested",
    status: ExecutionStatus.Cancelled,
    basis: "lifecycle",
    summary: "A caller or operator asked for the run to stop.",
    // Our own intent is stronger evidence than the signal it eventually produced.
    applies: (observation) => observation.interruptRequested,
  },
  {
    id: "interrupt-signal",
    status: ExecutionStatus.Cancelled,
    basis: "lifecycle",
    summary:
      "An interrupt signal was observed, with no request recorded by us.",
    // Someone outside the tool stopped it; still a deliberate stop, not a crash.
    applies: (observation) => hasInterruptSignal(observation.signal),
  },
  {
    id: "terminated-by-signal",
    status: ExecutionStatus.Errored,
    basis: "exit-code",
    summary:
      "A non-interrupt signal ended the process, for example a crash or the out-of-memory killer.",
    // Must precede the missing-exit-code rule: a killed child has no exit code, and
    // reporting that as "code missing" would hide the actual cause.
    applies: (observation) => observation.signal !== null,
  },
  {
    id: "missing-exit-code",
    status: ExecutionStatus.Errored,
    basis: "incomplete",
    summary:
      "The process ended without producing an exit code, so no verdict can be substantiated.",
    // Ahead of the verdict rules on purpose: a `failed` record must carry the exit code
    // that proves it, so an unobserved code is an infrastructure outcome instead.
    applies: (observation) => observation.exitCode === null,
  },
  {
    id: "verdict-conflict",
    status: ExecutionStatus.Errored,
    basis: "conflict",
    summary:
      "The exit code and the framework verdict disagree about the outcome.",
    // Both facts survive in the record; one is not chosen over the other.
    applies: (observation) => contradictsExitCode(observation),
  },
  {
    id: "framework-reported-failure",
    status: ExecutionStatus.Failed,
    basis: "framework-report",
    summary: "The suite ran and the framework judged it unsuccessful.",
    // The verdict leads here; the exit code agreeing with it was checked above.
    applies: (observation) => observation.frameworkOutcome === "failed",
  },
  {
    id: "clean-exit",
    status: ExecutionStatus.Succeeded,
    basis: "exit-code",
    summary:
      "The suite ran and exited cleanly, with no verdict contradicting it.",
    // A clean exit is the framework's own success signal, so silence is acceptable.
    applies: (observation) => observation.exitCode === 0,
  },
  UNCLASSIFIED_NON_ZERO_EXIT,
];

/** One sentence describing a rule, for documentation and diagnostic messages. */
export function describeClassificationRule(rule: ClassificationRuleId): string {
  const entry = CLASSIFICATION_RULE_TABLE.find(
    (candidate) => candidate.id === rule,
  );
  return entry === undefined
    ? "Unrecognised classification rule."
    : entry.summary;
}

/* -------------------------------------------------------------------------- */
/* Classification                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Derives the status and the rule that decided it.
 *
 * The return type is annotated rather than inferred so the status, rule and basis are
 * checked against their unions at the return site. The fallback is the table's own
 * catch-all, which keeps the function total without a non-null assertion.
 */
export function classifyExecution(
  observation: ClassificationObservation,
): ExecutionClassification {
  const rule =
    CLASSIFICATION_RULE_TABLE.find((candidate) =>
      candidate.applies(observation),
    ) ?? UNCLASSIFIED_NON_ZERO_EXIT;

  return { status: rule.status, rule: rule.id, basis: rule.basis };
}
