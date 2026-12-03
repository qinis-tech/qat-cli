/**
 * The verdict: one word, derived, never assigned.
 *
 * The file's whole reason for existing is the defect it was written from — a report that said `ready` while a blocking
 * finding sat underneath it and the process exited 2. So the cases in its suite are organised around one question: does
 * the word agree with the thing it was derived from?
 *
 * ## What this file no longer does
 *
 * It used to classify outcomes. It counted blocking failures, advisories and gaps, in a second implementation of rules
 * the execute gate already applied — and the two differed: this file treated only an `error`-severity failure as blocking,
 * while the gate treated every failed outcome that way. Two implementations of one rule disagree eventually, and the guard
 * below turned that disagreement into an internal error on four of thirteen end-to-end cases.
 *
 * Classification now lives in `buildGates`, which is the only place that has seen both bodies of evidence: the project's
 * shape (findings, forwarded and raised together) and the checks' outcomes. This file converts that one answer into one
 * word, and guards that nobody assigns it instead.
 *
 * The three questions the old derivation asked have not moved far — they are the gate's `blocks`, `advises` and
 * `didNotEstablish`, in the same order.
 */
import { OperationReadiness } from "../../core/application/validation.js";

/**
 * The verdict of a completed diagnostic run.
 *
 * Three words, and each one is a promise:
 *   `ready`               nothing blocks, and nothing was left unestablished
 *   `ready-with-warnings` something deserves attention, but a run would start
 *   `blocked`             the project cannot run as configured
 */
export type Verdict = "ready" | "ready-with-warnings" | "blocked";

export interface VerdictInput {
  /**
   * The execute gate's readiness — the one answer that already reconciled the project's shape with the outcomes.
   *
   * The outcome list is deliberately *not* an input. It is one of the two channels the gate judges, so deriving from it
   * would be deriving from half the evidence — and the half that is missing is precisely the half that carries a blocking
   * condition no check reports.
   */
  readonly readiness: OperationReadiness;
  /** Whether the caller asked for advice to be treated as blocking. */
  readonly strict: boolean;
}

/**
 * Decides the verdict.
 *
 * `blocked` is not negotiable: there is no `--lax` that makes a project runnable, so a blocked gate is `blocked` under
 * `--strict` or not.
 *
 * `--strict` reclassifies the *run*, not the finding. A run whose gate is `ready-with-warnings` becomes `blocked` because
 * the caller asked for advice to fail the build — which is what strict means, and the only thing it means. It does not
 * promote a gap: a check that could not run is not a warning, and failing CI over a missing collector would refuse a
 * project for a QAT defect.
 *
 * Pure: no clock, no I/O, no mutation. The same readiness and the same strictness always produce the same word, which is
 * what makes this testable as a table rather than as a scenario.
 */
export function deriveVerdict({ readiness, strict }: VerdictInput): Verdict {
  if (readiness === OperationReadiness.Blocked) return "blocked";

  if (readiness === OperationReadiness.ReadyWithWarnings) {
    return strict ? "blocked" : "ready-with-warnings";
  }

  return "ready";
}

/**
 * Raised when a caller has recorded a verdict that the gate contradicts.
 *
 * A programmer error, not a user condition: it means something assigned a verdict instead of deriving one. It carries a
 * code so the top-level handler can report it as an internal fault rather than as a project problem.
 */
export class VerdictDivergedError extends Error {
  readonly code = "QAT-DIAG-VERDICT-DIVERGED";

  constructor(recorded: Verdict, expected: Verdict) {
    super(
      `Recorded verdict "${recorded}" does not match the verdict implied by the ` +
        `execute gate ("${expected}"). The verdict must be derived, never assigned.`,
    );
    this.name = "VerdictDivergedError";
  }
}

/**
 * Guards the invariant the whole command rests on: the published word and the gate describe the same run.
 *
 * Still worth its place — it catches a caller that assigns a verdict rather than deriving one, which is the defect this
 * file was written in response to. What it no longer does is invent a rival answer from half the evidence and then
 * complain that the other half disagrees.
 *
 * Deliberately throws. A divergence is unrecoverable, and continuing would emit output nobody should trust.
 */
export function assertVerdictConsistent(input: {
  readonly verdict: Verdict;
  readonly readiness: OperationReadiness;
  readonly strict: boolean;
}): void {
  const expected = deriveVerdict({
    readiness: input.readiness,
    strict: input.strict,
  });

  if (input.verdict !== expected) {
    throw new VerdictDivergedError(input.verdict, expected);
  }
}
