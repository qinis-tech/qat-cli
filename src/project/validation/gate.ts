/**
 * The gate.
 *
 * The one place a command is refused. Kept apart from the assessment because deciding is a pure operation on
 * data while refusing is an effect: a test can assert every verdict without an exception, and the single throw
 * lives where a command can see it.
 *
 * ## The reason may come from either body of evidence
 *
 * Since the assessment judges the project's shape *and* what the checks learned, a gate can be blocked with no
 * blocking finding at all — an unsupported interpreter, an unreadable runtime, a missing Cypress installation.
 * A refusal that could only quote validation's own findings would then say "a blocking condition" and stop,
 * which is the least useful sentence a tool can produce at the moment somebody is trying to run their tests.
 *
 * So this module names the first blocking condition from whichever source produced it, and falls back to a
 * sentence that says which source to go and read. It never invents a cause.
 */
import {
  CheckStatus,
  type CheckConcluded,
  type CheckOutcome,
} from "../../core/application/checks.js";
import {
  OperationReadiness,
  type AnyDiagnosticFinding,
  type QatOperation,
  type ProjectAssessment,
} from "../../core/application/validation.js";
import { ErrorCode, InvalidProjectError } from "../../core/errors/index.js";

/**
 * What a caller may bring along to make a refusal specific.
 *
 * Optional, and it stays optional: a caller that has not run the checks is asking about the project's shape
 * only, and must still receive a correct — if blunter — message.
 *
 * The parameter exists rather than a field on `ProjectAssessment` because the assessment is a core contract
 * and widening it is a separate decision. When it does carry the run's outcomes, delete this parameter; the
 * body below needs no other change.
 */
export interface GateEvidence {
  /** The outcomes the doctor produced for this project, when it has been run. */
  readonly outcomes?: readonly CheckOutcome[];
}

/**
 * Refuses an operation the assessment says cannot proceed.
 *
 * Throws when the gate's readiness is `Blocked`, and returns silently otherwise — including for
 * `ReadyWithWarnings`, which is advice rather than a refusal. `inspect` can never throw, because inspection is
 * never blocked; that asymmetry is the reason the operation set exists rather than a single "may I use this
 * project" question.
 *
 * The message states the first blocking condition rather than counting them: a reader fixes one thing at a
 * time, and the full list is in the context and in the assessment.
 *
 * @throws {InvalidProjectError} `QAT2005` when the operation is blocked.
 */
export function assertReadyFor(
  assessment: ProjectAssessment,
  operation: QatOperation,
  evidence: GateEvidence = {},
): void {
  const gate = assessment.gates[operation];

  if (gate.readiness !== OperationReadiness.Blocked) return;

  const root = assessment.diagnosis.identity.root;

  // Two sources, in the order a reader fixes them: a project that cannot be parsed is a more fundamental
  // problem than a runtime that needs upgrading, and the assessment already ordered validation's findings by
  // severity for the same reason.
  const finding = firstBlockingFinding(gate.blocking);
  const outcome = firstFailedOutcome(evidence.outcomes);

  const explanation =
    finding?.explanation ??
    outcome?.finding.explanation ??
    "a health check failed and no detail was carried into this command. Run `qat doctor` to see it.";

  const remediation =
    finding?.remediation ??
    outcome?.finding.remediation ??
    "Run `qat doctor` to see everything that was found.";

  const codes = [
    ...gate.blocking.map((blocking) => blocking.code),
    ...(evidence.outcomes === undefined ? [] : failedCodes(evidence.outcomes)),
  ];

  throw new InvalidProjectError(
    ErrorCode.projectInvalid,
    `The project at ${root} cannot be used for ${operation}: ${explanation}`,
    {
      context: {
        root,
        operation,
        // Only present when there is something to say. An empty string in a context field reads as a code
        // called "", which is worse than an absent field.
        ...(codes.length === 0 ? {} : { blocking: codes.join(", ") }),
      },
      remediation,
    },
  );
}

/**
 * The first blocking finding, if there is one.
 *
 * `gate.blocking` is already filtered to `error` severity by the assessment, so this is a read rather than a
 * second decision — the gate exists precisely so that nothing downstream re-judges severity.
 */
function firstBlockingFinding(
  blocking: readonly AnyDiagnosticFinding[],
): AnyDiagnosticFinding | undefined {
  return blocking[0];
}

/**
 * The first failed check outcome, if there is one.
 *
 * Narrowed rather than cast: `CheckConcluded` is the only variant that carries a `finding`, and a filter
 * predicate is what makes that true for every caller instead of only for the ones that check first.
 */
function firstFailedOutcome(
  outcomes: readonly CheckOutcome[] | undefined,
): CheckConcluded | undefined {
  return outcomes?.find(
    (outcome): outcome is CheckConcluded =>
      outcome.status === CheckStatus.Failed,
  );
}

/** Every failed outcome's diagnostic code, in declaration order. Used for the context field only. */
function failedCodes(outcomes: readonly CheckOutcome[]): readonly string[] {
  return outcomes
    .filter(
      (outcome): outcome is CheckConcluded =>
        outcome.status === CheckStatus.Failed,
    )
    .map((outcome) => outcome.finding.code);
}
