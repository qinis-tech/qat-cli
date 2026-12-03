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
