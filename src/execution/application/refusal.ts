/**
 * Turning a refusal into an attempt record.
 *
 * A refused launch is still an execution outcome, so it must produce a full,
 * storable record with its own execution id — history has no holes, and a
 * dashboard never has to tell "no row" apart from "no tests".
 *
 * The observation is synthesised here instead of teaching the classifier about
 * refusals, so classification keeps deriving a status from process facts alone.
 * The classifier is shown the shape it always sees: nothing started.
 *
 * Dependency direction: this module assembles; it invokes no process, reads no
 * configuration and formats nothing. Its only decisions are which failure code is
 * honest and which facts are provably absent.
 *
 * Note on arguments: lineage is a parameter *here* because a refusal is produced
 * before the process seam is ever entered — the adapter never sees it, so nobody
 * else can report it. It is handed to `recordExecutionAttempt` inside the
 * observation, which is the only way that function accepts it, so the attempt and
 * the request can never disagree about which retry a record describes.
 */
import type { CypressExecutionRequest } from "../domain/contracts.js";
import type { ExecutionFailureCode } from "../domain/failure.js";
import type {
  ExecutionAttemptOutcome,
  ExecutionLineage,
} from "../domain/result.js";

import type { CypressRefusal } from "./ports.js";
import { recordExecutionAttempt, type ExecutionObservation } from "./record.js";

/**
 * Failure codes that can honestly describe a run that never started.
 *
 * An adapter may refine the generic reason — "the executable is missing" is far
 * more useful than a shrug — but it may not borrow a code that implies the process
 * existed. Without this guard a refusal could be recorded as a deadline breach or
 * a capture fault, and the row would contradict itself the moment anyone
 * re-derived its status from its own facts.
 *
 * The members mirror the pre-launch half of the failure catalogue. Adding a code
 * there does not silently widen this set: an unlisted code falls back to the
 * generic member below, which is the safe direction to be wrong in.
 */
const PRE_LAUNCH_FAILURE_CODES: ReadonlySet<ExecutionFailureCode> =
  new Set<ExecutionFailureCode>([
    "EXECUTION_NOT_STARTED",
    "EXECUTABLE_NOT_FOUND",
    "EXECUTABLE_NOT_EXECUTABLE",
    "SPAWN_DENIED",
    "PROCESS_SPAWN_FAILED",
  ]);

function isPreLaunchFailureCode(code: ExecutionFailureCode): boolean {
  return PRE_LAUNCH_FAILURE_CODES.has(code);
}

/**
 * Records a refusal as a not-started attempt.
 *
 * Invariant relied upon: the adapter contract guarantees that a refusal means
 * nothing was launched, which is exactly what the synthesised observation says —
 * no start or completion instant, no exit code, no signal, no output references,
 * and a duration that is absent rather than a fabricated zero.
 *
 * `requestedAt` is inherited from the request instead of read again, so the record
 * refers to the same instant at which the attempt was described. A second clock
 * read could place the refusal *before* the request that caused it.
 *
 * The refusal's own issue list is deliberately not copied into the record. It is
 * diagnostic guidance for the caller's output layer, which already holds the
 * refusal value; duplicating it here would freeze transient prose into history.
 */
export function recordAdapterRefusal(
  request: CypressExecutionRequest,
  refusal: CypressRefusal,
  lineage: ExecutionLineage,
): ExecutionAttemptOutcome {
  const failureCode = isPreLaunchFailureCode(refusal.failure.code)
    ? refusal.failure.code
    : "EXECUTION_NOT_STARTED";

  const observation: ExecutionObservation = {
    // Nothing was launched, and every process fact states it plainly.
    started: false,
    exitCode: null,
    signal: null,
    timedOut: false,
    interruptRequested: false,

    // The installed version is still recorded: it explains the refusal and is the
    // first thing anyone investigating it will ask for.
    framework: { name: "cypress", version: refusal.frameworkVersion },

    // No report exists, and claiming otherwise would imply a suite ran.
    frameworkVerdict: { outcome: "unknown", source: "none" },

    // Absent rather than zero: nothing was measured because nothing ran.
    timing: { startedAt: null, completedAt: null, durationMs: null },

    // No stream was opened, so there is nothing to reference.
    standardOutput: null,
    standardError: null,

    // The platform-level cause travels unchanged as `{ name, code }` only, so the
    // failure stays traceable without exposing platform text that can embed paths
    // or argument values.
    cause: refusal.failure.cause,

    // Refines the generic wording when the adapter knows the actual reason. The
    // status still decides whether a failure exists at all, so this stays advisory.
    reportedFailureCode: failureCode,

    // Reported here because nothing else saw the attempt: the process seam was
    // never entered, so the adapter had no opportunity to include it.
    lineage: {
      attempt: lineage.attempt,
      parentExecutionId: lineage.parentExecutionId,
    },
  };

  return recordExecutionAttempt(request, observation);
}
