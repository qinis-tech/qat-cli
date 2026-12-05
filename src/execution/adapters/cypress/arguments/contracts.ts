/**
 * Argument construction contract.
 *
 * The unit of output is a *token*, not a string. Each token knows what it is for,
 * where it came from and whether it may ever be shown. That single decision lets the
 * same value spawn a process, explain a run in a log line and drive a test assertion
 * without any of those three jobs weakening the others.
 *
 * This module is deliberately free of imports and of runtime behaviour: it is the
 * vocabulary the builder, the inspector, the mapping table and the documentation all
 * share. Keeping it dependency-free means it can be consumed by any of them without
 * creating a cycle.
 */

/* -------------------------------------------------------------------------- */
/* Roles and origins                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Why a token exists.
 *
 * Roles drive emission order, inspection output and masking, so they are an
 * enumerable constant rather than a bare union: the mapping table and the tests both
 * need to walk them, and a value added here must be handled everywhere.
 */
export const CYPRESS_ARGUMENT_ROLES = [
  "command",
  "mode",
  "browser",
  "specifications",
  "configuration-file",
  "configuration-override",
  "recording",
  "approved-extra",
] as const;

export type CypressArgumentRole = (typeof CYPRESS_ARGUMENT_ROLES)[number];

/**
 * Where a token's value came from.
 *
 * `constant` is produced by this tool, `request-field` is derived from a typed
 * option of the execution request, and `approved-extra` is the only path a
 * caller-supplied flag can take. Provenance is recorded so an audit can answer
 * "who asked for this?" without re-reading the request.
 */
export type CypressArgumentOrigin =
  "constant" | "request-field" | "approved-extra";

/**
 * Whether the token may be shown.
 *
 * Nothing generated today is sensitive, which is the point: the mechanism exists
 * before it is needed, so a future credential-bearing flag cannot leak simply by
 * being forgotten in a redaction list.
 */
export type CypressArgumentSensitivity = "public" | "sensitive";

/* -------------------------------------------------------------------------- */
/* Tokens                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * One element of the argument vector.
 *
 * `token` is exactly what the process receives — never a fragment, never a command
 * string. Values are separate segments from their flags, which is what makes a
 * joined `--flag=value` form structurally impossible.
 */
export interface CypressArgumentSegment {
  /** The literal argument-vector element. */
  readonly token: string;
  readonly role: CypressArgumentRole;
  readonly origin: CypressArgumentOrigin;
  readonly sensitivity: CypressArgumentSensitivity;
  /** The flag this segment belongs to (`--spec`), or `null` for the command token. */
  readonly flag: string | null;
}

/* -------------------------------------------------------------------------- */
/* Diagnostics                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Every reason an argument vector can be refused or flagged.
 *
 * Each code has a distinct remedy. Two codes that would lead a reader to the same
 * fix are one code too many, and one code covering several causes gives no fix at
 * all. The list is enumerable so documentation and tests can assert completeness.
 */
export const CYPRESS_ARGUMENT_DIAGNOSTIC_CODES = [
  // Approved extras
  "CYPRESS_ARGUMENT_UNSUPPORTED",
  "CYPRESS_ARGUMENT_RESERVED",
  "CYPRESS_ARGUMENT_DUPLICATE",
  "CYPRESS_ARGUMENT_VALUE_MISSING",
  "CYPRESS_ARGUMENT_VALUE_UNEXPECTED",
  "CYPRESS_ARGUMENT_VALUE_INVALID",
  "CYPRESS_ARGUMENT_COUNT_EXCEEDED",
  // Vector size
  "CYPRESS_ARGUMENTS_TOO_LARGE",
  // Specifications
  "CYPRESS_SPECIFICATION_INVALID",
  "CYPRESS_SPECIFICATION_DUPLICATE",
  "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
  // Browser selection
  "CYPRESS_BROWSER_NAME_INVALID",
  "CYPRESS_BROWSER_CHANNEL_UNSUPPORTED",
  "CYPRESS_BROWSER_PATH_UNSUPPORTED",
  // Configuration
  "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
  "CYPRESS_CONFIGURATION_FILE_INVALID",
  // Recording and its real framework conflicts
  "CYPRESS_PARALLEL_WITHOUT_RECORD",
  "CYPRESS_RECORD_KEY_MISSING",
  "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
] as const;

export type CypressArgumentDiagnosticCode =
  (typeof CYPRESS_ARGUMENT_DIAGNOSTIC_CODES)[number];

/**
 * How serious a diagnostic is.
 *
 * `blocking` means the run would not express what was asked for, so it must not
 * start. `warning` means the framework would accept the invocation but ignore the
 * intent — worth saying, not worth refusing.
 */
export type CypressArgumentSeverity = "blocking" | "warning";

/**
 * A single finding.
 *
 * `path` uses the request's own vocabulary (`settings.retries`,
 * `specifications[2]`) so a message can point at the option to change rather than at
 * the flag it produced. `evidence` holds safe facts only — flag names, counts,
 * supported values — never a secret and never a whole command line.
 */
export interface CypressArgumentDiagnostic {
  readonly code: CypressArgumentDiagnosticCode;
  readonly severity: CypressArgumentSeverity;
  readonly path: string;
  readonly message: string;
  readonly hint: string;
  readonly evidence: readonly string[];
}

/* -------------------------------------------------------------------------- */
/* Results                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The built invocation.
 *
 * `byteLength` is measured on the vector itself, because the operating-system limit
 * applies to the process command line, not to any one token. Measuring here means an
 * over-long invocation is refused with a size in the message instead of failing
 * later inside a spawn call.
 */
export interface CypressArgumentVector {
  readonly segments: readonly CypressArgumentSegment[];
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
  readonly byteLength: number;
}

/**
 * The builder's result.
 *
 * A refusal is a value, not an exception: warnings alone never prevent a vector from
 * being produced, so `ok: true` may still carry diagnostics. Callers decide how to
 * present either outcome.
 */
export type CypressArgumentBuildOutcome =
  | { readonly ok: true; readonly vector: CypressArgumentVector }
  | {
      readonly ok: false;
      readonly diagnostics: readonly CypressArgumentDiagnostic[];
    };

/* -------------------------------------------------------------------------- */
/* Guards                                                                     */
/* -------------------------------------------------------------------------- */

/** True when at least one diagnostic prevents the invocation from starting. */
export function hasBlockingDiagnostic(
  diagnostics: readonly CypressArgumentDiagnostic[],
): boolean {
  return diagnostics.some((diagnostic) => diagnostic.severity === "blocking");
}

/** The blocking subset, in the order the rules produced it. */
export function blockingDiagnostics(
  diagnostics: readonly CypressArgumentDiagnostic[],
): readonly CypressArgumentDiagnostic[] {
  return diagnostics.filter((diagnostic) => diagnostic.severity === "blocking");
}

/** True when `value` is a role this build understands. */
export function isCypressArgumentRole(
  value: unknown,
): value is CypressArgumentRole {
  return (
    typeof value === "string" &&
    (CYPRESS_ARGUMENT_ROLES as readonly string[]).includes(value)
  );
}
