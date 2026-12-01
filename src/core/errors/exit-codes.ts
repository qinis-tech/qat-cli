/**
 * Process exit codes: the CLI's contract with automation.
 *
 * This file is the single place where a failure becomes a number. Everything else in the
 * error model exists to make that number correct.
 *
 * ## The contract
 *
 *   0   success
 *   1   the tests ran and some failed
 *   2   the command or its inputs were wrong — arguments, project health, configuration
 *   3   the environment or infrastructure prevented the run
 *   4   an unexpected internal error
 *   130 interrupted by SIGINT (`128 + 2`); every other terminating signal follows the same rule
 *
 * ## Why 1 is reserved
 *
 * `1` means "your code is broken". Nothing else is allowed to mean that. A CI script
 * distinguishes "the change under test is faulty" from "the tool is faulty" solely by this
 * number, because a CI script cannot read a stack trace. Spending `1` on a configuration
 * typo — which is what most CLIs do — destroys the distinction permanently and silently:
 * the build goes red, the developer investigates their own code, and the actual problem is
 * a missing dependency.
 *
 * That is why `exitCodeForError` can never return `TestsFailed`. It is not a policy note;
 * a test asserts it.
 *
 * ## Why a failed health check did not get its own number
 *
 * A blocked `qat doctor` run is a statement that the project cannot be used as it stands,
 * which is precisely what category 2 already means: the inputs — arguments, project,
 * configuration — do not make sense. Adding a sixth value would be an additive change to
 * the contract rather than a breaking one, but it would buy nothing a pipeline can act on
 * and would cost every pipeline one more branch. What was missing was never a number; it
 * was a *name* for the mapping, so the doctor stops writing the decision inline. That is
 * `exitCodeForHealthCheck`.
 *
 * ## Changing these is a breaking change
 *
 * Renumbering, or assigning a new meaning to an existing value, breaks every pipeline that
 * branches on it. It requires a `BREAKING CHANGE` footer and a documented migration.
 */
import { ApplicationError } from "./application-error.js";
import { ErrorCategory } from "./codes.js";
import { InternalError } from "./errors.js";

export const ExitCode = Object.freeze({
  /** The command completed and everything it ran passed. */
  Success: 0,

  /** The tests executed and at least one failed. Not an error condition. */
  TestsFailed: 1,

  /** The command could not be understood, or its inputs did not make sense. */
  InvalidInput: 2,

  /** The machine could not support the run, or something on it failed. */
  Environment: 3,

  /** A defect in QAT. */
  Internal: 4,

  /**
   * Interrupted by SIGINT.
   *
   * `128 + SIGINT`, which is the shell convention and what a caller running several
   * commands in sequence already expects to see.
   *
   * Deliberately unreachable from `exitCodeForError`: interruption is a terminal state,
   * not a failure classification. No error category maps to it, because an interruption
   * is not an error the program decided on — it is a signal it did not choose.
   *
   * This constant names SIGINT specifically. Other terminating signals produce their own
   * `128 + signo` value through `exitCodeForSignal`, for the same reason: a caller that
   * distinguishes SIGINT from SIGTERM is entitled to keep doing so.
   */
  Interrupted: 130,
} as const);

export type ExitCode = (typeof ExitCode)[keyof typeof ExitCode];

/**
 * Every code this contract defines, for validating a value that arrived as a plain number.
 *
 * A handler returns an `ExitCode`, but the value crosses a process boundary as an integer
 * and — in a plugin, in a test double, in a future command written by somebody in a hurry —
 * it can be any number at all. `7` would be recorded against the process, raising an exit
 * status no documentation describes and no pipeline can interpret. The guard exists so that
 * a value outside the contract is reported rather than propagated.
 */
const DOCUMENTED_CODES: ReadonlySet<number> = new Set<number>(
  Object.values(ExitCode),
);

export function isExitCode(value: unknown): value is ExitCode {
  return typeof value === "number" && DOCUMENTED_CODES.has(value);
}

/**
 * Category → exit code.
 *
 * A `Record` over the category union rather than a `switch`. The difference matters when
 * a category is added: with a `Record`, the object fails to compile until the new member
 * is mapped, so the omission is impossible. With a `switch` carrying a `default`, the new
 * member would be silently absorbed and every instance of it would exit with whatever the
 * default happened to be.
 *
 * Not exported. Callers ask for the exit code of a specific error; exposing the table
 * invites a caller to consult it directly instead of going through the type guard.
 */
const CATEGORY_EXIT_CODE: Readonly<Record<ErrorCategory, ExitCode>> =
  Object.freeze({
    [ErrorCategory.UserInput]: ExitCode.InvalidInput,
    [ErrorCategory.Project]: ExitCode.InvalidInput,
    [ErrorCategory.Configuration]: ExitCode.InvalidInput,
    [ErrorCategory.Environment]: ExitCode.Environment,
    [ErrorCategory.Infrastructure]: ExitCode.Environment,
    [ErrorCategory.Execution]: ExitCode.Environment,
    [ErrorCategory.Storage]: ExitCode.Environment,
    [ErrorCategory.Reporting]: ExitCode.Environment,
    [ErrorCategory.Internal]: ExitCode.Internal,
  });

/**
 * The exit code for anything that was caught, known or not.
 *
 * Accepts `unknown` rather than `ApplicationError` on purpose. The value that reaches a
 * top-level catch is whatever was thrown, and requiring the caller to narrow first means
 * the one path that most needs to be correct is the one with a type assertion in it.
 *
 * An unrecognised value becomes `Internal` rather than propagating. An uncaught exception
 * must still produce a defined code, or the process exits with whatever Node chooses and
 * the caller reads it as something else entirely.
 */
export function exitCodeForError(error: unknown): ExitCode {
  return error instanceof ApplicationError
    ? CATEGORY_EXIT_CODE[error.category]
    : ExitCode.Internal;
}

/**
 * The exit code for a completed health check.
 *
 * The doctor does not fail by throwing: it prints a report and returns a status. That status
 * is this function's answer, and the point of naming it here is that the rule lives with the
 * contract it belongs to rather than as a ternary inside one command.
 *
 * A blocked run maps to `InvalidInput`, because that is the meaning category 2 already
 * carries — the project cannot be used as it stands. A run that produced findings but no
 * blocking one succeeds, having said everything it had to say.
 *
 * @param blocking Whether the run decided that something prevents the project from being used.
 */
export function exitCodeForHealthCheck(blocking: boolean): ExitCode {
  return blocking ? ExitCode.InvalidInput : ExitCode.Success;
}

/**
 * Signal numbers for the signals a CLI can reasonably be asked to handle.
 *
 * `128 + signo` is the shell convention, and the numbers are the POSIX ones. Kept as a table
 * rather than a single constant so a caller that sees 143 knows the process was terminated
 * politely, not that it crashed with an undocumented status.
 */
const SIGNAL_NUMBERS = Object.freeze({
  SIGHUP: 1,
  SIGINT: 2,
  SIGQUIT: 3,
  SIGTERM: 15,
} as const);

export type TerminatingSignal = keyof typeof SIGNAL_NUMBERS;

/**
 * The convention-correct exit status for a terminating signal.
 *
 * Returns a plain number rather than `ExitCode`, deliberately: these values are the shell's
 * convention, not enumerations this contract owns, and pretending otherwise would mean
 * adding a member per signal to a closed union that pipelines branch on. `SIGINT` yields
 * `130`, which is exactly `ExitCode.Interrupted`; `SIGTERM` yields `143`.
 */
export function exitCodeForSignal(signal: TerminatingSignal): number {
  return 128 + SIGNAL_NUMBERS[signal];
}

/**
 * Normalises anything caught into an application error, preserving the original.
 *
 * Two effects, both wanted: every failure has a code and a category by the time it is
 * logged, and the original is retained as `cause` rather than discarded. "Something went
 * wrong" with no cause is the failure mode this function exists to prevent.
 *
 * Wrapping is not double-wrapping: an existing `ApplicationError` passes through unchanged,
 * so a specific code is never replaced by `internalError`.
 *
 * Note that a non-application error escaping from a layer that should have handled it — a
 * raw schema validation error, say — becomes `Internal` rather than being reclassified.
 * That is correct. If a loader was supposed to validate and return a result, an escaping
 * exception means the loader broke its own contract, and that is a defect in QAT, not a
 * problem with the user's configuration.
 */
export function toApplicationError(error: unknown): ApplicationError {
  return error instanceof ApplicationError
    ? error
    : new InternalError({ cause: error });
}
