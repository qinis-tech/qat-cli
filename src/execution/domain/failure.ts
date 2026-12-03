/**
 * The execution failure catalogue.
 *
 * A failure is structured, not textual: a code identifies it, a phase locates it, a
 * hint makes it actionable, and `retryable` says whether repeating the attempt could
 * plausibly help. Prose is generated from this table, which means no user input and no
 * platform text is ever interpolated into a stored record.
 *
 * That last point is the security reason this module exists. Operating-system error
 * messages routinely embed the absolute path of the executable and sometimes the
 * argument vector — and arguments are exactly where credentials travel. A record that
 * stored one of those messages would leak secrets into history, reports and tickets.
 * So a platform error is reduced to a class name and an errno, and everything a human
 * needs to read comes from the catalogue instead.
 *
 * ## Which statuses carry a failure
 *
 * The domain's `ExecutionStatus` has four members, and the rule differs for each:
 *
 *   succeeded  → never. The tests ran and agreed with reality.
 *   failed     → never. The tests ran and some disagreed; those details live in the
 *                suite's own results, not in an execution failure.
 *   cancelled  → always. Something stopped the run before it finished.
 *   errored    → always. No trustworthy verdict was obtained.
 *
 * That mapping is what lets a reader answer "did the tool break, or did the code?"
 * from the status alone, without reading a message.
 *
 * No I/O, no clock, no imports from the process, persistence or reporting modules.
 */
import {
  ExecutionStatus,
  type ExecutionErrorInfo,
} from "../../core/domain/execution.js";

import type { ClassificationRuleId } from "./classify.js";

/* -------------------------------------------------------------------------- */
/* Phases                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Where in the run the failure happened.
 *
 * The phase tells a maintainer which layer to look at first: `spawn` before the
 * process existed, `run` while it was alive, `teardown` after it ended,
 * `classification` while interpreting what happened.
 */
export const EXECUTION_FAILURE_PHASES = [
  "preflight",
  "spawn",
  "run",
  "teardown",
  "classification",
] as const;

export type ExecutionFailurePhase = (typeof EXECUTION_FAILURE_PHASES)[number];

export function isExecutionFailurePhase(
  value: unknown,
): value is ExecutionFailurePhase {
  return (
    typeof value === "string" &&
    (EXECUTION_FAILURE_PHASES as readonly string[]).includes(value)
  );
}

/* -------------------------------------------------------------------------- */
/* Codes                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Every way an execution, rather than a suite, can fail.
 *
 * Closed on purpose. Adding a code is a compile-time reminder to define its phase,
 * message, hint and retryability below — and, with an exhaustively typed catalogue,
 * the build fails until that is done.
 */
export const EXECUTION_FAILURE_CODES = [
  "EXECUTION_NOT_STARTED",
  "EXECUTABLE_NOT_FOUND",
  "EXECUTABLE_NOT_EXECUTABLE",
  "SPAWN_DENIED",
  "PROCESS_SPAWN_FAILED",
  "PROCESS_EXIT_WITHOUT_CODE",
  "PROCESS_TERMINATED_BY_SIGNAL",
  "DEADLINE_EXCEEDED",
  "INTERRUPTED_BY_CALLER",
  "OUTPUT_CAPTURE_FAILED",
  "REPORT_UNREADABLE",
  "EXIT_CODE_VERDICT_CONFLICT",
  "FRAMEWORK_STARTUP_FAILED",
  "UNKNOWN",
] as const;

export type ExecutionFailureCode = (typeof EXECUTION_FAILURE_CODES)[number];

export function isExecutionFailureCode(
  value: unknown,
): value is ExecutionFailureCode {
  return (
    typeof value === "string" &&
    (EXECUTION_FAILURE_CODES as readonly string[]).includes(value)
  );
}

/* -------------------------------------------------------------------------- */
/* Cause                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * A platform error, reduced.
 *
 * Only the class name and errno survive. Both are sanitised and bounded: a name that
 * is not a plain identifier falls back to `Error`, and a code that is not an upper-case
 * errno becomes `null`. Anything else — a message, a stack, a syscall description —
 * is discarded rather than truncated, because truncation still leaks a prefix of a
 * path or a token.
 */
export interface ExecutionFailureCause {
  readonly name: string;
  readonly code: string | null;
}

const USABLE_ERROR_NAME = /^[A-Za-z][A-Za-z0-9._]{0,63}$/;
const USABLE_ERROR_CODE = /^[A-Z0-9_]{1,32}$/;

/**
 * Maps a thrown value to a safe cause.
 *
 * Accepts `unknown` because throwers are untyped in practice. Returns `null` for
 * anything that is not an object, so a thrown string or number cannot smuggle its own
 * text into a record.
 */
export function toFailureCause(error: unknown): ExecutionFailureCause | null {
  if (typeof error !== "object" || error === null) {
    return null;
  }

  const name = (error as { name?: unknown }).name;
  const code = (error as { code?: unknown }).code;

  return Object.freeze({
    name:
      typeof name === "string" && USABLE_ERROR_NAME.test(name) ? name : "Error",
    code:
      typeof code === "string" && USABLE_ERROR_CODE.test(code) ? code : null,
  });
}

/* -------------------------------------------------------------------------- */
/* Failure                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One structured failure.
 *
 * `hint` is always present when the code is known, because a failure that tells a
 * maintainer nothing is only marginally better than a bare error. `message` and `hint`
 * are constants from the catalogue; `cause` carries the reduced platform detail.
 */
export interface ExecutionFailure {
  readonly code: ExecutionFailureCode;
  readonly phase: ExecutionFailurePhase;
  readonly message: string;
  readonly hint: string | null;
  readonly retryable: boolean;
  readonly cause: ExecutionFailureCause | null;
}

interface FailureDefinition {
  readonly phase: ExecutionFailurePhase;
  readonly message: string;
  readonly hint: string;
  readonly retryable: boolean;
}

/**
 * The catalogue.
 *
 * Typed as a full `Record`, so a code without a definition is a compile error rather
 * than a missing runtime string. `retryable` means "repeating this attempt could
 * plausibly succeed without changing anything": transient conditions are `true`,
 * configuration and installation problems are `false`, because retrying them only
 * wastes a CI slot.
 */
export const EXECUTION_FAILURE_CATALOGUE: Readonly<
  Record<ExecutionFailureCode, FailureDefinition>
> = Object.freeze({
  EXECUTION_NOT_STARTED: {
    phase: "preflight",
    message: "The run never started, so no framework process was launched.",
    hint: "Run the project checks before starting a run.",
    retryable: false,
  },
  EXECUTABLE_NOT_FOUND: {
    phase: "spawn",
    message: "The framework executable could not be located.",
    hint: "Install the project dependencies and confirm the framework cache is present.",
    retryable: false,
  },
  EXECUTABLE_NOT_EXECUTABLE: {
    phase: "spawn",
    message: "The framework executable exists but cannot be executed.",
    hint: "Check the permissions on the resolved executable path.",
    retryable: false,
  },
  SPAWN_DENIED: {
    phase: "spawn",
    message: "The operating system denied launching the framework process.",
    hint: "Check sandbox, policy and antivirus restrictions on the executable.",
    retryable: false,
  },
  PROCESS_SPAWN_FAILED: {
    phase: "spawn",
    message: "The framework process could not be launched.",
    hint: "Verify the resolved executable and its permissions, then re-run.",
    retryable: false,
  },
  PROCESS_EXIT_WITHOUT_CODE: {
    phase: "run",
    message: "The process ended without reporting an exit code.",
    hint: "Re-run with diagnostic logging to capture how the process ended.",
    retryable: true,
  },
  PROCESS_TERMINATED_BY_SIGNAL: {
    phase: "run",
    message: "The process was terminated by a signal.",
    hint: "Check host memory and system logs for the cause of the termination.",
    retryable: true,
  },
  DEADLINE_EXCEEDED: {
    phase: "run",
    message: "The run exceeded its execution timeout and was stopped.",
    hint: "Raise the execution timeout or split the specification selection across runs.",
    retryable: true,
  },
  INTERRUPTED_BY_CALLER: {
    phase: "run",
    message: "The run was interrupted before it finished.",
    hint: "Re-run once the interruption has been resolved.",
    retryable: true,
  },
  OUTPUT_CAPTURE_FAILED: {
    phase: "teardown",
    message: "The process ran but its output could not be captured.",
    hint: "Check free disk space and permissions on the output directory.",
    retryable: true,
  },
  REPORT_UNREADABLE: {
    phase: "classification",
    message: "The framework ran but produced no readable report.",
    hint: "Keep the captured output and re-run with reporting enabled.",
    retryable: true,
  },
  EXIT_CODE_VERDICT_CONFLICT: {
    phase: "classification",
    message:
      "The exit code and the framework report disagree about the outcome.",
    hint: "Keep both the report and the captured output for investigation.",
    retryable: false,
  },
  FRAMEWORK_STARTUP_FAILED: {
    phase: "run",
    message: "The framework started but failed during startup.",
    hint: "Run the project checks to validate the framework configuration.",
    retryable: false,
  },
  UNKNOWN: {
    phase: "run",
    message: "The execution ended for a reason that has not been classified.",
    hint: "Keep the captured output and report the occurrence.",
    // Retryable because an unexplained end is more often transient than not; the
    // attempt is cheap and the record already explains that nothing is known.
    retryable: true,
  },
});

/* -------------------------------------------------------------------------- */
/* Construction                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Builds a catalogue-backed failure.
 *
 * The only way a failure text is ever produced, which is what keeps prose out of
 * callers and out of storage.
 */
export function createFailure(
  code: ExecutionFailureCode,
  cause: ExecutionFailureCause | null = null,
): ExecutionFailure {
  const definition = EXECUTION_FAILURE_CATALOGUE[code];

  return Object.freeze({
    code,
    phase: definition.phase,
    message: definition.message,
    hint: definition.hint,
    retryable: definition.retryable,
    cause,
  });
}

/**
 * Projects a failure into the persisted error field.
 *
 * `ExecutionResult.error` carries exactly a code and a message, which is deliberate:
 * `phase`, `hint` and `retryable` are guidance for the person at the terminal, not
 * facts about a run that happened years ago. Keeping them out of storage means their
 * wording can improve without a data migration.
 */
export function toExecutionErrorInfo(
  failure: ExecutionFailure,
): ExecutionErrorInfo {
  return { code: failure.code, message: failure.message };
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

/** Maps an errno to the most specific code it justifies, or `null` when it does not. */
function codeFromCause(
  cause: ExecutionFailureCause | null,
): ExecutionFailureCode | null {
  // Deliberately minimal: only errnos with an unambiguous meaning are mapped, because
  // a wrong specific code is worse than an honest `UNKNOWN`.
  switch (cause?.code) {
    case "ENOENT":
      return "EXECUTABLE_NOT_FOUND";
    case "EACCES":
    case "EPERM":
      return "EXECUTABLE_NOT_EXECUTABLE";
    default:
      return null;
  }
}

/**
 * Maps a classification rule to the code that rule implies, or `null`.
 *
 * Only rules that name a specific fault appear here. `never-started` deliberately does
 * not: the errno is more precise than a generic "never started", so the cause wins when
 * there is one.
 */
function codeFromRule(rule: ClassificationRuleId): ExecutionFailureCode | null {
  switch (rule) {
    case "deadline-exceeded":
      return "DEADLINE_EXCEEDED";
    case "verdict-conflict":
      return "EXIT_CODE_VERDICT_CONFLICT";
    case "terminated-by-signal":
      return "PROCESS_TERMINATED_BY_SIGNAL";
    case "missing-exit-code":
      return "PROCESS_EXIT_WITHOUT_CODE";
    default:
      // `never-started`, the interrupt rules and `unclassified-non-zero-exit` yield
      // nothing here: either the status or the errno already says more.
      return null;
  }
}

export interface FailureResolutionInput {
  /** The domain's status, as derived by `classifyExecution`. */
  readonly status: ExecutionStatus;
  /** The rule that produced that status; refines an `errored` outcome. */
  readonly rule: ClassificationRuleId;
  /** A code the process adapter already identified, if it could. */
  readonly reportedCode: ExecutionFailureCode | null;
  readonly cause: ExecutionFailureCause | null;
}

/**
 * Decides which failure code a record should carry.
 *
 * Precedence, from strongest to weakest evidence:
 *
 *   1. The status decides *whether* a failure exists at all. `succeeded` and `failed`
 *      are framework verdicts — a failing suite is a successful execution — so they
 *      carry no execution-layer failure.
 *   2. A code reported by the adapter wins next, because only that layer saw the
 *      context: a capture that failed or a report that would not parse cannot be
 *      inferred from process facts.
 *   3. Then the classification rule, which names the fault the status alone hides.
 *   4. Then the errno, then a generic code, then `UNKNOWN`.
 *
 * Total: every input yields either a code or `null`, and nothing is thrown. A status
 * this build does not recognise resolves to `UNKNOWN` rather than silently reporting
 * "no failure", so an inconsistent record stays visible downstream.
 */
export function resolveFailureCode(
  input: FailureResolutionInput,
): ExecutionFailureCode | null {
  const { status, rule, reportedCode, cause } = input;

  switch (status) {
    case ExecutionStatus.Succeeded:
    case ExecutionStatus.Failed:
      // A failing suite is a successful execution: its details belong to the suite's
      // own results, not to an execution failure.
      return null;

    case ExecutionStatus.Cancelled:
      return reportedCode ?? "INTERRUPTED_BY_CALLER";

    case ExecutionStatus.Errored: {
      const specific =
        reportedCode ?? codeFromRule(rule) ?? codeFromCause(cause);
      if (specific !== null) {
        return specific;
      }

      // Nothing specific survived: a run that never started still has an accurate
      // generic code, while anything else is genuinely unexplained.
      return rule === "never-started" ? "EXECUTION_NOT_STARTED" : "UNKNOWN";
    }

    default:
      // Unreachable for a current status, kept so a future member cannot resolve to
      // "no failure" merely because this switch predates it.
      return "UNKNOWN";
  }
}

/**
 * One-line description for logs and CLI output.
 *
 * Contains the code, the phase and the catalogue message: all constants, so it is safe
 * at any log level.
 */
export function describeFailure(failure: ExecutionFailure): string {
  return `${failure.code} (${failure.phase}): ${failure.message}`;
}
