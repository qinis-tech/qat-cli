/**
 * Sealing, projection and the hand-off to the shared domain.
 *
 * Deliberately boring: freeze, copy, summarise. All judgement lives in
 * `../application/validate.ts`, so this file cannot disagree with the schema — it
 * only assumes the schema already said yes.
 *
 * There is no branding layer here, on purpose. This domain has no branded
 * primitives: identifiers and timestamps are plain aliases from
 * `core/domain/primitives.ts`, and units are carried by field names
 * (`timeoutMs`, `terminationGraceMs`). Reintroducing nominal types in one module
 * would give the tool a second dialect for the same facts, and every future reader
 * would have to learn both.
 *
 * Three ideas hold the module together:
 *   • **Sealing** — a request is deep-frozen the moment it is built, so a retry or
 *     a middleware cannot mutate the value another layer is still reading.
 *   • **Projection** — `ExecutionMetadata` is the only derivative of a request that
 *     may leave the process, and it carries names, flags and timings, never values.
 *   • **Hand-off** — `toCoreExecutionRequest` yields the framework-agnostic
 *     `ExecutionRequest`, which is the only shape downstream layers understand.
 */
import { BaseUrlSource } from "../../core/domain/execution.js";
import type {
  ExecutionRequest,
  SpecSelection,
} from "../../core/domain/execution.js";

import type {
  CypressExecutionRequest,
  ExecutionMetadata,
} from "./contracts.js";
import { EXECUTION_REQUEST_CONTRACT_VERSION } from "./contracts.js";
import { EXECUTION_DEFAULTS } from "./defaults.js";

/* -------------------------------------------------------------------------- */
/* Sealing                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Recursively seals a plain object graph.
 *
 * Skips primitives and already-frozen nodes, so sealing a value that shares a
 * frozen nested object is cheap and idempotent. `Object.freeze` is shallow, which
 * is why this exists at all: a frozen request whose selection object is still
 * mutable is only frozen in appearance.
 *
 * Exported because every contract in this layer needs the same semantics: the
 * request, and the attempt record assembled by `../application/record.ts`. Two
 * copies of a recursive walk would eventually disagree about arrays, cycles or
 * primitive wrappers, and the disagreement would be invisible until something
 * mutated a value that was supposed to be history.
 *
 * Self-freezing containers are left untouched rather than descended into. That is
 * what keeps `ResolvedSecrets` intact: it freezes itself in its constructor, keeps
 * its values in a private field, and must never be walked by generic code looking
 * for properties to freeze.
 */
export function sealContract<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) {
    return value;
  }

  for (const nested of Object.values(value as Record<string, unknown>)) {
    sealContract(nested);
  }

  return Object.freeze(value);
}

/**
 * Seals a fully validated request.
 *
 * After this call the value is immutable in two ways: `readonly` at compile time
 * and frozen at runtime. Changing a run consequently means building a new request,
 * which keeps every stored `ExecutionMetadata` an accurate record of the attempt
 * it describes.
 *
 * Kept as a named function even though it now delegates, because the call site
 * reads better as "seal this request" than "seal this object" — and because a
 * request may one day need sealing rules of its own.
 */
export function sealExecutionRequest(
  request: CypressExecutionRequest,
): CypressExecutionRequest {
  return sealContract(request);
}

/* -------------------------------------------------------------------------- */
/* Projection                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Projects a request into its redaction-safe metadata.
 *
 * Rule of thumb for anyone extending this function: if a field can be *shown* to a
 * third party, it may cross; if it can only be *used*, it stays behind. Variable
 * values therefore disappear while their names, the secret count and the base URL
 * source remain. `baseUrl` survives only because validation refuses URLs that
 * carry credentials.
 *
 * The secret *names* are included because `ResolvedSecrets.names()` is explicitly
 * the part a diagnostic is allowed to mention. The container itself never crosses:
 * handing it to a persistence layer is how a value reaches a row by way of a
 * serializer nobody reviewed.
 */
export function toExecutionMetadata(
  request: CypressExecutionRequest,
): ExecutionMetadata {
  const resolved = request.resolvedEnvironment;

  return sealContract({
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: request.executionId,
    requestedAt: request.requestedAt,
    projectRoot: request.projectRoot,
    environment: {
      id: request.environment,
      baseUrl: resolved?.baseUrl ?? null,
      baseUrlSource: resolved?.baseUrlSource ?? BaseUrlSource.None,
    },
    mode: request.mode,
    browser: {
      name: request.browser.name,
      channel: request.browser.channel,
    },
    specSelection: request.specSelection,
    cypressConfigFile: request.cypressConfigFile,
    arguments: request.arguments.map((argument) => ({
      flag: argument.flag,
      value: argument.value,
    })),
    options: {
      timeoutMs: request.options.timeoutMs,
      retries: request.options.retries,
      collectEvidence: request.options.collectEvidence,
      /*
       * Read from the defaults table rather than restated as a literal. Resolution
       * fills these two in, so the fallback is defensive — but a second `10_000` in
       * this file is exactly the duplicate that drifts the day the default changes.
       */
      failFast: request.options.failFast ?? EXECUTION_DEFAULTS.options.failFast,
      terminationGraceMs:
        request.options.terminationGraceMs ??
        EXECUTION_DEFAULTS.options.terminationGraceMs,
    },
    secrets: {
      count: resolved?.secrets.size ?? 0,
      names: resolved?.secrets.names() ?? [],
    },
    provenance: { ...request.provenance },
  });
}

/* -------------------------------------------------------------------------- */
/* Hand-off to the shared domain                                               */
/* -------------------------------------------------------------------------- */

/**
 * Projects a Cypress request onto the framework-agnostic `ExecutionRequest`.
 *
 * This is the seam where the tool stops knowing about Cypress. Two deliberate
 * omissions:
 *
 *   • `resolvedEnvironment` is spread conditionally, because the shared type marks
 *     it optional — omitting it says "no profile was selected", which is a fact,
 *     whereas `undefined` in a field that is always present says nothing.
 *   • `browserChannel` does not survive. The shared type models a browser as one
 *     string and has no channel; a channel is Cypress's spelling of "which build of
 *     Chrome". The adapter reads it from the Cypress request directly, and keeping
 *     the shared vocabulary smaller is worth more than one field's fidelity in a
 *     record that does not store the browser anyway.
 *
 * `signal` is attached here rather than sealed into the request: cancellation
 * happens at run time, and a description of a run must not own a live handle.
 */
export function toCoreExecutionRequest(
  request: CypressExecutionRequest,
  signal?: AbortSignal,
): ExecutionRequest {
  return {
    executionId: request.executionId,
    environment: request.environment,
    ...(request.resolvedEnvironment === null
      ? {}
      : { resolvedEnvironment: request.resolvedEnvironment }),
    specSelection: request.specSelection,
    mode: request.mode,
    options: request.options,
    browser: request.browser.name,
    ...(signal === undefined ? {} : { signal }),
  };
}

/* -------------------------------------------------------------------------- */
/* Logging                                                                     */
/* -------------------------------------------------------------------------- */

/** Rounds a millisecond budget to something a human reads without counting zeros. */
function describeBudget(milliseconds: number): string {
  const seconds = Math.round(milliseconds / 1_000);
  return seconds < 60 ? `${seconds}s` : `${Math.round(seconds / 60)}m`;
}

/**
 * Describes a selection without listing its patterns.
 *
 * Exhaustive over `SpecSelection` with no default branch, so a new selection kind
 * fails to compile here — the payoff the union was chosen for. Only the shape and
 * the count are rendered: the patterns themselves are fine to log, but a summary
 * stays one line.
 */
function describeSelection(selection: SpecSelection): string {
  switch (selection.kind) {
    case "all":
      return "all specifications";
    case "suite":
      return `suite ${selection.suite}`;
    case "spec":
      return "1 specification";
    case "specs":
      return `${selection.specPatterns.length} specifications`;
  }
}

/**
 * A single-line summary for diagnostic logs.
 *
 * Built from validated tokens and counts only — no variable values, no free text —
 * so it is safe to emit at any log level without a redaction pass, and stable
 * enough that two runs of the same request produce the same line modulo the id.
 */
export function describeExecutionRequest(
  request: CypressExecutionRequest,
): string {
  const resolved = request.resolvedEnvironment;
  const browser =
    request.browser.channel === null
      ? request.browser.name
      : `${request.browser.name}:${request.browser.channel}`;

  return [
    `run ${request.executionId}`,
    `environment ${request.environment}`,
    request.mode,
    browser,
    describeSelection(request.specSelection),
    `${Object.keys(resolved?.variables ?? {}).length} variable(s), ${resolved?.secrets.size ?? 0} secret(s)`,
    `${describeBudget(request.options.timeoutMs)} budget`,
  ].join(" · ");
}
