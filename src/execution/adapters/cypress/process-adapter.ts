/**
 * The single process seam.
 *
 * Everything Cypress-related that touches an operating-system process lives here and
 * nowhere else. Spawning, waiting, capturing and terminating belong to the approved process
 * utility; this module's whole job is to translate between that utility's vocabulary and
 * the execution contract's vocabulary.
 *
 * What it deliberately does not do:
 *
 *   - **No status.** It reports facts — started, exit code, signal, timing, output
 *     references — and stops. Classification is derived from those facts elsewhere, which
 *     is what stops two layers from disagreeing about the same run.
 *   - **No output content.** Captures are reduced to size, digest and location, so an
 *     attempt stays small enough to store and safe enough to share.
 *   - **No formatting, no logging, no retries.** A message about the run belongs to the
 *     layer that renders it; a retry belongs to the layer that owns lineage.
 *   - **No `node:child_process`.** The invoker is injected, so this file cannot start a
 *     process even by accident, and a static check can prove it.
 *
 * Dependency direction: `src/core` (primitives) and `src/execution/{domain,application}`
 * types only. Nothing in the CLI, configuration, reporting or persistence layers is
 * reachable from here — the seam would stop being a seam.
 */
import type { IsoTimestamp } from "../../../core/domain/primitives.js";
import { sha256Hex } from "../../../shared/utils/digest.js";
import type {
  CypressCaptureOptions,
  CypressInvocationPlan,
} from "../../application/ports.js";
import type { ExecutionTiming } from "../../application/record.js";
import type {
  ExecutionFailureCause,
  ExecutionFailureCode,
} from "../../domain/failure.js";
import type { ExecutionOutputReference } from "../../domain/result.js";

/* -------------------------------------------------------------------------- */
/* What the seam asks for                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The request handed to the approved process utility.
 *
 * Structurally the utility's own invocation shape: a command, an argv array, a working
 * directory, a complete environment, a budget with its escalation window, a cancellation
 * signal and the capture policy. No shell string is ever built, so there is no quoting
 * question and no injection surface.
 *
 * The environment is the *whole* environment the child receives — not a patch to be merged
 * with the parent's. That is deliberate: merging would reintroduce everything
 * `buildCypressEnvironment` worked to exclude.
 */
export interface CypressProcessRequest {
  readonly command: string;
  readonly arguments: readonly string[];
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly timeoutMs: number;
  readonly terminationGraceMs: number;
  readonly cancellation: AbortSignal;
  readonly capture: "memory" | "file";
  /** Absolute; supplied by the planner when `capture` is `file`. */
  readonly outputDirectory: string | null;
}

/**
 * One captured stream, as the utility reports it.
 *
 * `text` is `null` when the capture went to a file, and `location` is `null` when it did
 * not. `digest` may be supplied by the utility — a writer that hashes while streaming
 * already knows it — and is left `null` otherwise rather than being computed here by
 * reading the file back.
 */
export interface CypressStreamCapture {
  readonly bytes: number;
  readonly text: string | null;
  readonly location: string | null;
  readonly truncated: boolean;
  readonly digest: string | null;
}

/**
 * The measured result of a launch, independent of any framework.
 *
 * `exitCode` and `signal` are mutually exclusive in practice: a child reaped after a signal
 * has no exit code, and one that handled the signal and exited has one. Both may be absent,
 * and that absence is information — it is how a spawn failure is told apart from a suite
 * that failed.
 *
 * `durationMs` is measured on a monotonic clock by the utility; the timestamps come from the
 * wall clock. They are carried separately because a duration must survive a clock
 * adjustment that a timestamp cannot.
 */
export interface CypressProcessResult {
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly interrupted: boolean;
  readonly startedAt: IsoTimestamp | null;
  readonly completedAt: IsoTimestamp | null;
  readonly durationMs: number | null;
  readonly standardOutput: CypressStreamCapture;
  readonly standardError: CypressStreamCapture;
  /** Reduced platform error: a class name and an errno, never a message. */
  readonly error: {
    readonly name: string;
    readonly code: string | null;
  } | null;
}

/**
 * The injected invoker.
 *
 * A function rather than an object, so the utility can be satisfied with
 * `(request) => runner.run(request)` whatever shape its runner exposes. This is the one line
 * that changes if the approved utility's vocabulary differs; nothing else in the file knows
 * the utility exists.
 */
export type CypressProcessInvoker = (
  request: CypressProcessRequest,
) => Promise<CypressProcessResult>;

/* -------------------------------------------------------------------------- */
/* Translation in                                                             */
/* -------------------------------------------------------------------------- */

/** Everything this seam is given, in one object so a field can be added without churn. */
export interface CypressProcessInput {
  readonly plan: CypressInvocationPlan;
  readonly capture: CypressCaptureOptions;
  readonly cancellation: AbortSignal;
}

/**
 * Translates a plan into the utility's request.
 *
 * A pure field mapping with no decisions of its own, which is why it is exported and tested
 * directly: a mistake here is a run that behaves differently from the plan an auditor saw,
 * and that is worth an assertion rather than a comment.
 */
export function toProcessRequest(
  input: CypressProcessInput,
): CypressProcessRequest {
  const { plan, capture, cancellation } = input;

  return {
    command: plan.command,
    arguments: plan.arguments,
    workingDirectory: plan.workingDirectory,
    environment: plan.environment,
    timeoutMs: plan.timeout.overallMs,
    terminationGraceMs: plan.timeout.terminationGraceMs,
    cancellation,
    capture: capture.mode,
    outputDirectory: capture.outputDirectory,
  };
}

/* -------------------------------------------------------------------------- */
/* Translation out                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Reduces one captured stream to a reference.
 *
 * Three outcomes, three representations, because they are three different facts: written to
 * a file, held in memory long enough to be hashed, or deliberately not kept. A captured
 * stream that was truncated says so, since a reference that silently described half a stream
 * would make a digest comparison meaningless.
 *
 * The digest is taken over the captured bytes. When the utility could not keep the text, no
 * digest is invented: reading the file back here would turn a cheap translation into file
 * I/O, and a fabricated digest is worse than an absent one.
 */
export function toOutputReference(
  stream: "stdout" | "stderr",
  captured: CypressStreamCapture,
): ExecutionOutputReference {
  const kept = captured.text !== null;

  return Object.freeze({
    stream,
    capture:
      captured.location !== null ? "file" : kept ? "captured" : "discarded",
    bytes: captured.bytes,
    digest:
      captured.digest ??
      (captured.text === null ? null : sha256Hex(captured.text)),
    location: captured.location,
    truncated: captured.truncated,
  });
}

/**
 * A failure code the process seam can justify from what it saw, or `null`.
 *
 * Only codes that process facts cannot express are reported. A timeout, an interrupt, a
 * signal death and a missing exit code all remain visible in the facts themselves, so the
 * attempt layer derives those — reporting them here as well would put the same judgement in
 * two places and let the two drift.
 *
 * What *is* reported: a launch that never happened. `ENOENT` and permission errnos are the
 * difference between "you forgot to install it" and "something went wrong", and that
 * distinction is only available here.
 */
function reportedFailureCode(
  result: CypressProcessResult,
): ExecutionFailureCode | null {
  const code = result.error?.code ?? null;

  if (code === "ENOENT") return "EXECUTABLE_NOT_FOUND";
  if (code === "EACCES" || code === "EPERM") return "EXECUTABLE_NOT_EXECUTABLE";
  if (code === "EAGAIN") return "SPAWN_DENIED";
  if (!result.started && result.error !== null) return "PROCESS_SPAWN_FAILED";

  return null;
}

/* -------------------------------------------------------------------------- */
/* What the attempt layer consumes                                           */
/* -------------------------------------------------------------------------- */

/**
 * The observation facts this seam is responsible for.
 *
 * Deliberately narrower than `ExecutionObservation`: framework identity, the framework
 * verdict and retry lineage are supplied by the adapter around this module, so the process
 * seam cannot invent them and cannot be blamed for them.
 */
export type CypressRunFacts = Pick<
  ExecutionObservationFields,
  | "started"
  | "exitCode"
  | "signal"
  | "timedOut"
  | "interruptRequested"
  | "timing"
  | "standardOutput"
  | "standardError"
  | "cause"
  | "reportedFailureCode"
>;

/**
 * The subset of the observation this module fills in, named structurally so the two types
 * cannot drift: if the observation grows a fact that belongs to the process, the omission
 * shows up as a missing key here rather than as a `null` nobody noticed.
 */
interface ExecutionObservationFields {
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly interruptRequested: boolean;
  readonly timing: ExecutionTiming;
  readonly standardOutput: ExecutionOutputReference | null;
  readonly standardError: ExecutionOutputReference | null;
  readonly cause: ExecutionFailureCause | null;
  readonly reportedFailureCode: ExecutionFailureCode | null;
}

/**
 * Maps a measured result onto the facts the attempt layer needs.
 *
 * Pure, total, and free of judgement: every field is copied from the measurement or reduced
 * by a rule stated above. No clock is read and no file is touched, so the whole mapping is
 * reachable from a literal fixture.
 */
export function toRunFacts(result: CypressProcessResult): CypressRunFacts {
  return {
    started: result.started,
    exitCode: result.exitCode,
    signal: result.signal,
    timedOut: result.timedOut,
    interruptRequested: result.interrupted,
    timing: {
      startedAt: result.startedAt,
      completedAt: result.completedAt,
      durationMs: result.durationMs,
    },
    standardOutput: toOutputReference("stdout", result.standardOutput),
    standardError: toOutputReference("stderr", result.standardError),
    cause:
      result.error === null
        ? null
        : { name: result.error.name, code: result.error.code },
    reportedFailureCode: reportedFailureCode(result),
  };
}

/* -------------------------------------------------------------------------- */
/* Invocation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Starts the process through the injected invoker and reduces what came back.
 *
 * Intentionally not wrapped in a `try`: the approved utility is total by construction, so a
 * thrown value would be a defect in the seam rather than an execution outcome, and turning
 * it into a plausible-looking record would bury it. The caller owns that decision — it is
 * the only layer that can honestly say whether anything was launched.
 */
export async function invokeCypress(
  invoke: CypressProcessInvoker,
  input: CypressProcessInput,
): Promise<CypressRunFacts> {
  const result = await invoke(toProcessRequest(input));
  return toRunFacts(result);
}
