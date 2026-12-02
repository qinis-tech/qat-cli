/**
 * The verdict: one word, derived, never assigned.
 *
 * The file's whole reason for existing is the defect it was written from — a report that said `ready` while a blocking
 * finding sat underneath it and the process exited 2. So the cases in its suite are organised around three questions, in
 * the order this implementation asks them:
 *
 *   1. does anything block?
 *   2. is there advice to give?
 *   3. did we learn what we set out to learn?
 *
 * The third is the one that is easy to get wrong, and the one with the least obvious rule: a skip caused by a failed
 * prerequisite is a *consequence* already visible in the report, while a skip caused by missing evidence is an *absence*
 * nothing else records. Only the absence caps the verdict.
 */
import {
  CheckSkipReason,
  CheckStatus,
  type CheckOutcome,
} from "../../core/application/checks.js";

/**
 * The verdict of a completed diagnostic run.
 *
 * Three words, and each one is a promise:
 *   `ready`               nothing blocks, and nothing was left unestablished
 *   `ready-with-warnings` something deserves attention, but a run would start
 *   `blocked`             the project cannot run as configured
 */
export type Verdict = "ready" | "ready-with-warnings" | "blocked";

/**
 * Whether an outcome is a failure that stops a run.
 *
 * `failed` at `error` severity — and nothing else. Status alone is not enough: a `failed` finding at `warning` severity
 * is advice, which is why the two axes are separate. There is no "error" status to test for; a check that throws is
 * recorded as `skipped` with a cause, and therefore counts as a gap rather than as a blocker.
 */
function isBlockingFailure(outcome: CheckOutcome): boolean {
  return outcome.status === CheckStatus.Failed && outcome.severity === "error";
}

/**
 * Whether an outcome is worth a warning to the reader.
 *
 * Two shapes qualify: a `warned` finding, and a `failed` finding whose severity stops short of `error`. Both mean "look
 * at this", neither means "you cannot run".
 */
function isAdvisory(outcome: CheckOutcome): boolean {
  return (
    outcome.status === CheckStatus.Warned ||
    (outcome.status === CheckStatus.Failed && outcome.severity !== "error")
  );
}

/**
 * Whether a skip means "nobody gathered what this check needed".
 *
 * One of the two skip reasons, named rather than described by a list of tolerated others. `input-unavailable` is a fact
 * about the **caller**: no evidence was collected, so the question was never asked, and the cause appears nowhere else in
 * the report — which makes it the one gap a reader cannot deduce from the rest of the list.
 *
 * `precondition-failed` is a fact about the **project**, and its cause is already an outcome. Counting it here as well
 * would report one condition twice — the same collapse `isBlocked()` refuses when it declines to count a skipped
 * consequence as a second failure.
 *
 * Read through the discriminated union, not through a cast. `outcome.status === CheckStatus.Skipped` narrows to
 * `CheckSkipped`, whose field is `reason`; an earlier revision read `skipReason` through an intersection type, which
 * compiled, type-checked, and silently counted nothing at all.
 */
function isGap(outcome: CheckOutcome): boolean {
  return (
    outcome.status === CheckStatus.Skipped &&
    outcome.reason === CheckSkipReason.InputUnavailable
  );
}

/**
 * How many outcomes failed to establish what they set out to establish.
 *
 * Exported because the terminal summary and the assembly guard both need the same number: one definition, several
 * renderings. A summary and a verdict disagreeing about "incomplete" would be the same class of defect as the one this
 * module exists to prevent.
 */
export function countIncomplete(outcomes: readonly CheckOutcome[]): number {
  return outcomes.filter(isGap).length;
}

export interface VerdictInput {
  /** Every outcome the run produced, including the skipped ones. */
  readonly outcomes: readonly CheckOutcome[];
  /** Whether the caller asked for warnings to be treated as blocking. */
  readonly strict: boolean;
}

/**
 * Decides the verdict.
 *
 * The order of the three questions is the policy:
 *
 *   1. Did anything block?  A failure at `error` severity is always `blocked`, under `--strict` or not, however many
 *                           warnings surround it.
 *   2. Is there advice?     Any warning makes the run `ready-with-warnings`, or `blocked` when the caller asked for
 *                           strictness — `--strict` reclassifies the run, not the finding.
 *   3. Did we learn enough? If not, the best this run can honestly claim is `ready-with-warnings`, even with no findings
 *                           at all. Silence is not evidence of health.
 *
 * Note what `--strict` does *not* do: it does not promote a gap to `blocked`. Strictness is documented as "treat warnings
 * as blocking", and a check that could not run is not a warning. Making it block would fail CI runs for a missing
 * collector, which is a QAT defect to fix rather than a project to refuse.
 *
 * Pure: no clock, no I/O, no mutation. The same outcomes and the same strictness always produce the same word, which is
 * what makes this testable as a table rather than as a scenario.
 */
export function deriveVerdict({ outcomes, strict }: VerdictInput): Verdict {
  if (outcomes.some(isBlockingFailure)) {
    return "blocked";
  }

  if (outcomes.some(isAdvisory)) {
    return strict ? "blocked" : "ready-with-warnings";
  }

  return countIncomplete(outcomes) > 0 ? "ready-with-warnings" : "ready";
}

/**
 * Raised when a caller has recorded a verdict that its own outcomes contradict.
 *
 * A programmer error, not a user condition: it means two parts of the product have started computing the verdict
 * independently. It carries a code so the top-level handler can report it as an internal fault rather than as a project
 * problem.
 */
export class VerdictDivergedError extends Error {
  readonly code = "QAT-DIAG-VERDICT-DIVERGED";

  constructor(recorded: Verdict, expected: Verdict) {
    super(
      `Recorded verdict "${recorded}" does not match the verdict implied by the ` +
        `diagnostic outcomes ("${expected}"). The verdict must be derived, never assigned.`,
    );
    this.name = "VerdictDivergedError";
  }
}

/**
 * Guards the invariant the whole command rests on: the verdict word, the finding list and the exit status all describe
 * the same run.
 *
 * Called where the report is assembled, so a future caller cannot reintroduce a second opinion. The defect this file was
 * written in response to was exactly that: a structural assessment saying `ready` while a blocking finding said otherwise
 * and the process exited 2.
 *
 * Deliberately throws. A divergence is unrecoverable, and continuing would emit output nobody should trust.
 */
export function assertVerdictConsistent(input: {
  readonly verdict: Verdict;
  readonly outcomes: readonly CheckOutcome[];
  readonly strict: boolean;
}): void {
  const expected = deriveVerdict({
    outcomes: input.outcomes,
    strict: input.strict,
  });

  if (input.verdict !== expected) {
    throw new VerdictDivergedError(input.verdict, expected);
  }
}
