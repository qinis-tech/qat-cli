import { ExitCode } from "../../../core/errors/index.js";

/** The two facts a finished run produces that decide its status. */
export interface DoctorRunStatusInput {
  /** Whether the run should stop the caller, strict mode already applied. */
  readonly blocking: boolean;
  /** What the assessment gate alone would have produced. */
  readonly assessmentCode: ExitCode;
}

/**
 * Codes a diagnostic run can be *handed* but can never legitimately *produce*.
 *
 * `Internal`: QAT itself failed. It is the one code that outranks a blocked verdict, because rebadging it as "invalid
 * input" sends the reader to fix a project that was never at fault and hides a bug report.
 *
 * `TestsFailed`: a suite executed and something in it failed. A health check never executes anything, so an assessment
 * that reports it is a defect in this program rather than a fact about a project — and passing it through would tell a CI
 * job that the repository's tests failed when no test ran.
 */
function isUnrepresentable(code: ExitCode): boolean {
  return code === ExitCode.Internal || code === ExitCode.TestsFailed;
}

/**
 * Decides the exit status of a completed diagnostic run.
 *
 * Three rules, and each is a decision that used to live inside the handler as a ternary nobody could test:
 *
 *   1. an unrepresentable assessment code lands on `Internal`. `exitCodeFor` is typed `ExitCode`, so this branch is
 *      reachable in principle even though the current mapper never produces it — and "in principle" is how a code that
 *      must never be emitted gets emitted.
 *   2. a blocked run exits with the invalid-input code. A project that cannot be used as it stands is exactly what
 *      category 2 covers: the inputs — arguments, project, configuration — do not make sense.
 *   3. otherwise the assessment's code stands, unchanged. This layer explains the verdict; it does not reword the reason
 *      for it.
 *
 * Pure, total over `ExitCode`, and deliberately ignorant of *why* anything blocked: the report has already described
 * that, and the status exists only to say whether a caller should stop.
 */
export function exitCodeForDoctorRun(input: DoctorRunStatusInput): ExitCode {
  if (isUnrepresentable(input.assessmentCode)) return ExitCode.Internal;

  return input.blocking ? ExitCode.InvalidInput : input.assessmentCode;
}
