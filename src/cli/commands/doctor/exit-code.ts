import { OperationReadiness } from "../../../core/application/validation.js";
import { ExitCode } from "../../../core/errors/index.js";

/**
 * The two facts a finished run produces, and they answer different questions.
 *
 * `verdict` is how the report describes the project — strict-free, because the terminal output and the
 * JSON document must read identically with and without `--strict`. Only the status moves.
 *
 * `blocking` is whether this process should fail — strict already applied, by the layer that owns that
 * opinion (`blocksRun`, which adds strictness to `isBlocked` and never re-derives it). Passing
 * `strict` here instead would give the product a second place where "warnings are unacceptable" is
 * written down.
 *
 * Keeping them apart is what lets this module notice when they contradict each other. Merging them
 * would have hidden the one defect worth catching.
 */
export interface DoctorRunStatusInput {
  /** How the report describes the run. Strict-free, so the document is stable under `--strict`. */
  readonly verdict: OperationReadiness;
  /** Whether the run stops the caller, strict mode already applied. */
  readonly blocking: boolean;
}

/**
 * The verdict values this build understands.
 *
 * A runtime check against a closed union, because the union is a compile-time promise and this is the
 * boundary where a promise becomes an exit status. A verdict arriving from persisted data, a future
 * release, or a mapper that returned `undefined` must land on `Internal` rather than fall through to
 * `Success` — a status of zero is the one wrong answer a failing program must never give.
 */
const KNOWN_VERDICTS: ReadonlySet<string> = new Set([
  OperationReadiness.Ready,
  OperationReadiness.ReadyWithWarnings,
  OperationReadiness.Blocked,
]);

/**
 * Decides the exit status of a completed diagnostic run.
 *
 * Three rules, each a decision that used to live inside the handler as a ternary nobody could test:
 *
 *   1. **Inconsistency is an internal defect.** A verdict of `blocked` with `blocking: false` means
 *      two layers disagree about whether the project may run, and there is no way to pick a winner
 *      from here. It becomes `Internal` — QAT's fault, reported as QAT's fault, never rebadged as a
 *      fact about the project. The reverse pairing is legitimate: under `--strict` a
 *      `ready-with-warnings` run blocks, which is exactly the flag doing its job.
 *   2. **A blocked run exits with the invalid-input code.** A project that cannot be used as it
 *      stands is what that category covers: the inputs — arguments, project, configuration — do not
 *      make sense.
 *   3. **Otherwise the run succeeded**, including `ready-with-warnings`. Advice is advice until the
 *      caller asks for strictness, and the caller has already been asked by the time `blocking` is
 *      computed.
 *
 * Pure, and total over the values it can receive. It emits only three codes — `Success`,
 * `InvalidInput`, `Internal` — so `TestsFailed` and a rebadged `Internal` are not expressible from
 * here rather than merely filtered out. That is the structural version of the guarantee the previous
 * revision enforced with a helper.
 */
export function exitCodeForDoctorRun(input: DoctorRunStatusInput): ExitCode {
  if (!KNOWN_VERDICTS.has(input.verdict)) return ExitCode.Internal;

  if (input.verdict === OperationReadiness.Blocked && !input.blocking) {
    return ExitCode.Internal;
  }

  return input.blocking ? ExitCode.InvalidInput : ExitCode.Success;
}
