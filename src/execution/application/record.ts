/**
 * Assembly of a verified execution attempt.
 *
 * This is the only place where the different readings of a run are brought together:
 * process facts from the adapter, a verdict from the report reader, timing from the
 * measurement layer, and identity from the execution request. The order is fixed and
 * matters:
 *
 *   classify  → the status and the rule that decided it
 *   resolve   → the failure code the status implies
 *   assemble  → one value, with identity inherited from the request
 *   seal      → deep-frozen, so no later layer can edit history
 *   verify    → self-consistency checked before the record can be stored
 *
 * Two properties are worth stating because they are easy to lose later:
 *
 *   - Identity is inherited, never re-supplied. The execution id, project root,
 *     environment, browser, mode and request timestamp all come from the request, so an
 *     attempt cannot claim to describe a run that never happened.
 *   - The function is total and deterministic. It reads no clock, touches no filesystem
 *     and performs no I/O, so the same request and observation always produce the same
 *     record — which is what makes the contract testable without a spawned process.
 *
 * The verification step is not defensive theatre: a violation means the adapter produced
 * observations that cannot describe a real execution, so the record is refused here
 * rather than stored and trusted later.
 *
 * ## Two arguments, on purpose
 *
 * Lineage is part of the observation, not a third parameter. A run's retry position is
 * reported by whoever saw the process — exactly like the exit code it sits next to — and
 * accepting it twice would let the adapter and the caller disagree about which attempt a
 * record describes. Refusals therefore build their observation with
 * `createRefusedObservation` below rather than calling this function differently.
 *
 * ## Why the Cypress request, not the shared one
 *
 * Identity is inherited from the execution layer's own request rather than from the
 * framework-agnostic `ExecutionRequest` produced by `toCoreExecutionRequest`, because two
 * of the inherited facts — `requestedAt` and `resolvedEnvironment.baseUrl` — do not exist
 * on the shared shape. The shared request is a hand-off for consumers that only need to
 * know what to run; an attempt needs to know what was asked for.
 */
import { classifyExecution } from "../domain/classify.js";
import type { CypressExecutionRequest } from "../domain/contracts.js";
import {
  createFailure,
  resolveFailureCode,
  type ExecutionFailureCause,
  type ExecutionFailureCode,
} from "../domain/failure.js";
import {
  buildLifecycle,
  type ExecutionLifecycleInput,
} from "../domain/lifecycle.js";
import { sealContract } from "../domain/request.js";
import {
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  type ExecutionAttempt,
  type ExecutionAttemptOutcome,
  type ExecutionOutputReference,
  type FrameworkIdentity,
  type FrameworkVerdict,
} from "../domain/result.js";

import { verifyExecutionAttempt } from "./verify-result.js";

/* -------------------------------------------------------------------------- */
/* What the adapter reports                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Timing as measured by the process layer.
 *
 * The request timestamp is intentionally absent: it belongs to the request and is
 * inherited during assembly, so the request and the attempt can never name two different
 * instants for the same moment.
 */
export type ExecutionTiming = Omit<ExecutionLifecycleInput, "requestedAt">;

/**
 * Facts observed during a run — no judgement.
 *
 * Every field describes something that happened and could be seen from outside the tool.
 * Nothing here decides a status: classification derives that from these facts, which is
 * what keeps "the reporter said it passed" from becoming a stored truth.
 *
 * `reportedFailureCode` lets the layer that saw the failure name it precisely — a failed
 * output capture or an unreadable report cannot be inferred from process facts alone. It
 * is advisory: the status still decides whether a failure exists at all.
 *
 * This is the single observation shape in the codebase. The Cypress adapter port returns
 * it directly, so there is no second "process observation" type to keep in step.
 */
export interface ExecutionObservation {
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;

  /** Our own deadline fired. */
  readonly timedOut: boolean;
  /** A caller or operator asked for the run to stop. */
  readonly interruptRequested: boolean;

  readonly framework: FrameworkIdentity;
  readonly frameworkVerdict: FrameworkVerdict;
  readonly timing: ExecutionTiming;

  readonly standardOutput: ExecutionOutputReference | null;
  readonly standardError: ExecutionOutputReference | null;

  /** Reduced platform error, built with `toFailureCause`; never a raw message. */
  readonly cause: ExecutionFailureCause | null;
  /** A failure the adapter already identified, when it could. */
  readonly reportedFailureCode: ExecutionFailureCode | null;

  readonly lineage: {
    readonly attempt: number;
    /** The attempt this one retried, or `null` for a first attempt. */
    readonly parentExecutionId: string | null;
  };
}

/* -------------------------------------------------------------------------- */
/* Recording                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Assembles, classifies, verifies and seals one attempt.
 *
 * No try/catch on purpose: there is no I/O here, so anything thrown would be a defect in
 * this module or in its callers, and converting that into a record would hide it behind a
 * plausible-looking row.
 */
export function recordExecutionAttempt(
  request: CypressExecutionRequest,
  observation: ExecutionObservation,
): ExecutionAttemptOutcome {
  const classification = classifyExecution({
    started: observation.started,
    exitCode: observation.exitCode,
    signal: observation.signal,
    timedOut: observation.timedOut,
    interruptRequested: observation.interruptRequested,
    frameworkOutcome: observation.frameworkVerdict.outcome,
  });

  const failureCode = resolveFailureCode({
    status: classification.status,
    rule: classification.rule,
    reportedCode: observation.reportedFailureCode,
    cause: observation.cause,
  });

  const candidate: ExecutionAttempt = {
    contractVersion: EXECUTION_ATTEMPT_CONTRACT_VERSION,

    // Identity, inherited from the request. Nothing here is re-derived, so an attempt
    // cannot disagree with the request that produced it.
    executionId: request.executionId,
    projectRoot: request.projectRoot,
    environment: {
      id: request.environment,
      // The resolved target, when a profile was selected. The environment id alone is
      // what history stores; the target is here because a terminal report wants it.
      baseUrl: request.resolvedEnvironment?.baseUrl ?? null,
    },
    browser: request.browser,
    mode: request.mode,

    // Attempt lineage and framework identity come from the observation: only the adapter
    // knows how many times this run was retried and which binary actually ran.
    lineage: {
      attempt: observation.lineage.attempt,
      parentExecutionId: observation.lineage.parentExecutionId,
    },
    framework: {
      name: observation.framework.name,
      version: observation.framework.version,
    },

    // Timing: wall-clock labels from the adapter, request timestamp from the request.
    lifecycle: buildLifecycle({
      requestedAt: request.requestedAt,
      ...observation.timing,
    }),

    // Facts, recorded exactly as observed — never normalised into something tidier.
    process: {
      started: observation.started,
      exitCode: observation.exitCode,
      signal: observation.signal,
      timedOut: observation.timedOut,
      interruptRequested: observation.interruptRequested,
    },

    // Judgement, derived and self-explaining.
    frameworkVerdict: {
      outcome: observation.frameworkVerdict.outcome,
      source: observation.frameworkVerdict.source,
    },
    status: classification.status,
    classification,

    // References only. `sealContract` freezes these value objects in place, which is
    // harmless for the adapter — they are immutable by intent and cheap to share.
    output: {
      standardOutput: observation.standardOutput,
      standardError: observation.standardError,
    },
    failure:
      failureCode === null
        ? null
        : createFailure(failureCode, observation.cause),
  };

  // Sealing before verification means the verifier inspects exactly what a consumer
  // would receive; a nested object the verifier silently skipped could not exist.
  const attempt = sealContract(candidate);
  const issues = verifyExecutionAttempt(attempt);

  return issues.length === 0 ? { ok: true, attempt } : { ok: false, issues };
}

/* -------------------------------------------------------------------------- */
/* Refusals                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Failure codes that can honestly describe a run that never started.
 *
 * A layer may refine the generic reason — "the executable is missing" is far more useful
 * than a shrug — but it may not borrow a code that implies the process existed. Without
 * this guard a refusal could be recorded as a deadline breach or a capture fault, and the
 * row would contradict itself the moment anyone re-derived its status from its own facts.
 *
 * The members mirror the pre-launch half of the failure catalogue. An unlisted code falls
 * back to the generic member below, which is the safe direction to be wrong in.
 */
const PRE_LAUNCH_FAILURE_CODES: ReadonlySet<ExecutionFailureCode> =
  new Set<ExecutionFailureCode>([
    "EXECUTION_NOT_STARTED",
    "EXECUTABLE_NOT_FOUND",
    "EXECUTABLE_NOT_EXECUTABLE",
    "SPAWN_DENIED",
    "PROCESS_SPAWN_FAILED",
  ]);

/** Everything a refused attempt can honestly claim to know. */
export interface RefusedObservationInput {
  /** The installed framework version, when it could be read: it explains the refusal. */
  readonly frameworkVersion: string | null;
  /** Why the run never started, as precisely as the refusing layer can say. */
  readonly reportedFailureCode: ExecutionFailureCode;
  /** Reduced platform error, when there was one. */
  readonly cause: ExecutionFailureCause | null;
  readonly lineage: ExecutionObservation["lineage"];
}

/**
 * Builds the observation for a run that never started.
 *
 * It lives beside `ExecutionObservation` because it is the one shape that must satisfy
 * that type with every process fact absent. Keeping the two adjacent means a new required
 * field fails compilation here, in one file, rather than in whichever caller happened to
 * be edited last — which is the failure this factory was added to prevent.
 *
 * `started: false` is not a default a caller may override. A refusal means nothing was
 * launched, so the remaining facts are pinned to the values that must accompany it: no
 * instants, no exit code, no signal, no output references and no verdict.
 */
export function createRefusedObservation(
  input: RefusedObservationInput,
): ExecutionObservation {
  const failureCode = PRE_LAUNCH_FAILURE_CODES.has(input.reportedFailureCode)
    ? input.reportedFailureCode
    : "EXECUTION_NOT_STARTED";

  return {
    // Nothing was launched, and every process fact states it plainly.
    started: false,
    exitCode: null,
    signal: null,
    timedOut: false,
    interruptRequested: false,

    // The version is still recorded: it is the first thing anyone investigating the
    // refusal will ask for.
    framework: { name: "cypress", version: input.frameworkVersion },

    // No report exists, and claiming otherwise would imply a suite ran.
    frameworkVerdict: { outcome: "unknown", source: "none" },

    // Absent rather than zero: nothing was measured because nothing ran.
    timing: { startedAt: null, completedAt: null, durationMs: null },

    // No stream was opened, so there is nothing to reference.
    standardOutput: null,
    standardError: null,

    // The platform-level cause travels unchanged as `{ name, code }` only, so the failure
    // stays traceable without exposing platform text that can embed paths or arguments.
    cause: input.cause,
    reportedFailureCode: failureCode,

    lineage: {
      attempt: input.lineage.attempt,
      parentExecutionId: input.lineage.parentExecutionId,
    },
  };
}
