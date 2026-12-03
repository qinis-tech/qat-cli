/**
 * The execution request builder.
 *
 * The only public way a run may be described. Four stages, in this order and only
 * this order:
 *
 *     time  →  resolve  →  validate  →  seal
 *
 * Nothing is spawned, read or written here. A refused request has cost the caller a
 * few microseconds, which is the entire point: bad input dies before a process
 * exists, not inside one.
 *
 * A refusal is returned as a value, never thrown. The caller decides how to present
 * it, and the tests can assert on codes instead of on exception messages.
 *
 * There is no branding stage. This domain has no branded primitives, so the last
 * stage is a straight object construction followed by a deep freeze; the only two
 * places the compiler has to be told something validation already proved are marked
 * as such below.
 */
import type { ExecutionMode } from "../../core/domain/execution.js";
import type {
  ApprovedCypressFlag,
  CypressArgument,
  CypressExecutionRequest,
  ExecutionRequestIssue,
  ExecutionRequestOutcome,
} from "../domain/contracts.js";
import { EXECUTION_REQUEST_CONTRACT_VERSION } from "../domain/contracts.js";
import { sealExecutionRequest } from "../domain/request.js";

import type {
  Clock,
  CypressArgumentCandidate,
  ExecutionRequestCandidate,
  ExecutionRequestDependencies,
  ExecutionRequestInput,
} from "./contracts.js";
import { resolveExecutionCandidate } from "./resolve.js";
import { validateExecutionCandidate } from "./validate.js";

/* -------------------------------------------------------------------------- */
/* Stage 1 — time                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Reads the injected clock and normalises it to the contract's timestamp format.
 *
 * The clock is a port rather than a call to `Date.now()` so that `requestedAt` is
 * reproducible in tests and so this pipeline owns no ambient state. A clock that
 * returns something unusable is reported like any other invalid input instead of
 * producing a request with a nonsense timestamp.
 */
function toRequestedAt(clock: Clock): string | null {
  const now = clock.now();
  return now instanceof Date && !Number.isNaN(now.getTime())
    ? now.toISOString()
    : null;
}

/* -------------------------------------------------------------------------- */
/* Stage 4 — narrowing and construction                                        */
/* -------------------------------------------------------------------------- */

/**
 * Restores the two narrowed types the candidate deliberately widened.
 *
 * Both casts are the compiler being told a fact validation has already established:
 * `mode` was checked against the shared `EXECUTION_MODES`, and every argument's flag
 * was checked against the approved allow-list. Neither could be expressed as a type
 * guard here without inventing an unreachable failure branch that would either throw
 * or silently substitute a default — both worse than one honest assertion in a
 * function whose only precondition is "the schema said yes".
 *
 * Every other field needs no conversion: `ExecutionId`, `IsoTimestamp` and
 * `EnvironmentId` are plain aliases, and the browser, selection and options shapes
 * are already the ones the contract declares.
 */
function toCypressArgument(
  argument: CypressArgumentCandidate,
): CypressArgument {
  return Object.freeze({
    flag: argument.flag as ApprovedCypressFlag,
    value: argument.value,
    source: argument.source,
  });
}

/**
 * Converts a validated candidate into the request shape.
 *
 * Total by precondition: every value below has already been checked by the schema.
 * This function contains no checks of its own — re-validating here would create a
 * second, weaker schema that could drift from the first.
 *
 * Deep-frozen immediately afterwards by `sealExecutionRequest`, which is why the
 * nested copies below need no freezing of their own. `resolvedEnvironment` is passed
 * through by reference rather than copied: it is an upstream resolution, and copying
 * it would let this module accidentally diverge from what the environment layer
 * actually resolved.
 */
function toExecutionRequest(
  candidate: ExecutionRequestCandidate,
): CypressExecutionRequest {
  return {
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: candidate.executionId,
    requestedAt: candidate.requestedAt,
    projectRoot: candidate.projectRoot,
    environment: candidate.environment,
    resolvedEnvironment: candidate.resolvedEnvironment,
    mode: candidate.mode as ExecutionMode,
    browser: { ...candidate.browser },
    specSelection: candidate.specSelection,
    options: { ...candidate.options },
    cypressConfigFile: candidate.cypressConfigFile,
    arguments: candidate.arguments.map((argument) =>
      toCypressArgument(argument),
    ),
    provenance: { ...candidate.provenance },
  };
}

/* -------------------------------------------------------------------------- */
/* The pipeline                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Builds a sealed execution request, or explains precisely why it cannot.
 *
 * Resolution issues are reported before validation issues because a malformed flag
 * list is the more likely cause of a bad request, and because the order is part of
 * the contract: the same input always produces the same sequence of codes.
 *
 * The returned issues are safe to print — codes, paths and field names only, never a
 * user-supplied value — so a rejection can be logged at any level without a
 * redaction pass.
 */
export function buildExecutionRequest(
  input: ExecutionRequestInput,
  dependencies: ExecutionRequestDependencies,
): ExecutionRequestOutcome {
  const requestedAt = toRequestedAt(dependencies.clock);

  if (requestedAt === null) {
    const issues: readonly ExecutionRequestIssue[] = [
      {
        code: "requested-at-invalid",
        path: "requestedAt",
        message: "The supplied clock did not return a valid instant.",
      },
    ];

    return { ok: false, issues: Object.freeze(issues) };
  }

  const { candidate, issues: resolutionIssues } = resolveExecutionCandidate(
    input,
    requestedAt,
  );
  const validationIssues = validateExecutionCandidate(candidate);

  if (resolutionIssues.length > 0 || validationIssues.length > 0) {
    return {
      ok: false,
      issues: Object.freeze([...resolutionIssues, ...validationIssues]),
    };
  }

  return {
    ok: true,
    request: sealExecutionRequest(toExecutionRequest(candidate)),
  };
}

/* -------------------------------------------------------------------------- */
/* Wiring helper                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Binds a clock once and returns a clock-free builder.
 *
 * Composition and tests both want the same thing: a function they can call without
 * threading a port through every layer. Binding here — rather than giving the
 * builder a default clock — keeps `new Date()` out of the pipeline entirely, so the
 * "no ambient time" guarantee is structural rather than a convention.
 */
export function createExecutionRequestBuilder(
  clock: Clock,
): (input: ExecutionRequestInput) => ExecutionRequestOutcome {
  return (input) => buildExecutionRequest(input, { clock });
}
