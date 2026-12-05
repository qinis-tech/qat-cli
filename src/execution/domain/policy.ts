/**
 * Execution policy data.
 *
 * The declarative half of the execution request contract: what is allowed, who
 * owns what, and how far a value may go. Rules that only need to *compare*
 * against this data live in `../application/validate.ts`; nothing here performs
 * work, so the file is trivial to read in review and impossible to get wrong by
 * accident.
 *
 * This module owns:
 *   • the approved Cypress argument surface and its value constraints
 *   • the flags reserved by a typed request field, and which field owns them
 *   • reserved environment-variable namespaces, and the names they exempt
 *   • numeric, cardinality and byte limits
 *   • membership guards for the shared vocabulary this layer validates
 *
 * It deliberately does not own: defaults (./defaults.ts), type shapes
 * (./contracts.ts), and shape regexes for identifiers and paths
 * (../application/validate.ts). A membership guard is not a shape: it answers
 * "is this one of the values the domain defines?", which is a fact about the
 * vocabulary rather than about the text.
 */
import {
  EXECUTION_MODES,
  type ExecutionMode,
} from "../../core/domain/execution.js";

import {
  APPROVED_CYPRESS_FLAGS,
  type ApprovedCypressFlag,
  type ExecutionOptionKey,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Approved Cypress arguments                                                  */
/* -------------------------------------------------------------------------- */

/**
 * What a given flag accepts.
 *
 * `valuePattern` is anchored and built from plain character classes — no nested
 * quantifiers and no lookarounds — so evaluating it is linear in the length of
 * the value. That keeps a hostile input from turning validation into a
 * denial-of-service surface.
 */
export interface ApprovedCypressArgumentPolicy {
  /** `true` when the flag must be followed by a value. */
  readonly requiresValue: boolean;
  /** Accepted shape of the value, or `null` when the flag takes no value. */
  readonly valuePattern: RegExp | null;
  /** Why this flag is allowed and exposed, kept next to the rule it explains. */
  readonly rationale: string;
}

/**
 * The complete set of Cypress flags the contract accepts as structured input.
 *
 * Only flags that are *not* already described by a typed request field appear
 * here. Adding an entry is a deliberate act: it needs a rationale, a value
 * pattern and a test, because every accepted flag widens the surface the tool
 * promises to support.
 */
export const APPROVED_CYPRESS_ARGUMENTS: Readonly<
  Record<ApprovedCypressFlag, ApprovedCypressArgumentPolicy>
> = Object.freeze({
  "--group": Object.freeze({
    requiresValue: true,
    valuePattern: /^[A-Za-z0-9 ._-]{1,64}$/,
    rationale: "Display label for a run in dashboards; bounded free text.",
  }),
  "--tag": Object.freeze({
    requiresValue: true,
    valuePattern: /^[A-Za-z0-9 _.,-]{1,255}$/,
    rationale: "Comma-separated tags used by dashboards and generated reports.",
  }),
  "--ci-build-id": Object.freeze({
    requiresValue: true,
    valuePattern: /^[A-Za-z0-9._:-]{1,128}$/,
    rationale: "Correlates a run with a continuous-integration build.",
  }),
  "--parallel": Object.freeze({
    requiresValue: false,
    valuePattern: null,
    rationale:
      "Switch only; it never takes a value, so a following token is an error.",
  }),
});

/* -------------------------------------------------------------------------- */
/* Reserved Cypress arguments                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Flags owned by a typed request field.
 *
 * These are refused *by name* rather than ignored, so a dangerous silent override
 * becomes an actionable message: the user is told which option to use instead.
 * `--key` is included because a credential must travel as a declared environment
 * secret, never as a command-line argument that ends up in shell history.
 */
export const RESERVED_CYPRESS_FLAGS = [
  "--browser",
  "--config",
  "--config-file",
  "--env",
  "--headed",
  "--headless",
  "--spec",
  "--key",
  "--record",
  "--reporter",
  "--reporter-options",
] as const;

export type ReservedCypressFlag = (typeof RESERVED_CYPRESS_FLAGS)[number];

/**
 * The option that owns each reserved flag.
 *
 * Typed as an `ExecutionOptionKey`, so the mapping cannot drift from the
 * provenance list: renaming or removing an option breaks this table at compile
 * time instead of leaving a stale hint in a message. That is precisely what
 * happened when `settings` became `options` and `specifications` became
 * `specSelection` — the flags below had to be re-pointed rather than left
 * pointing at names that no longer exist.
 *
 * This table is also what the argument builder reads when it refuses a reserved
 * flag, which is why the values are field names rather than prose: one message
 * template serves every row, and the hint always names a field that exists.
 *
 * `--record` and the reporter flags point at `options` because that is where a
 * recording decision would live once the request can express one. Until then the
 * builder never emits them, so the entry is documentation of ownership rather
 * than of behaviour.
 */
export const RESERVED_FLAG_OWNERS: Readonly<
  Record<ReservedCypressFlag, ExecutionOptionKey>
> = Object.freeze({
  "--browser": "browser",
  "--config": "options",
  "--config-file": "cypressConfigFile",
  "--env": "environment",
  "--headed": "mode",
  "--headless": "mode",
  "--spec": "specSelection",
  "--key": "resolvedEnvironment",
  "--record": "options",
  "--reporter": "options",
  "--reporter-options": "options",
});

/* -------------------------------------------------------------------------- */
/* Reserved environment namespaces                                             */
/* -------------------------------------------------------------------------- */

/**
 * Variable prefixes the contract refuses.
 *
 * Cypress promotes `CYPRESS_*` variables into configuration. Accepting one would
 * let a single environment entry silently redefine the very fields this contract
 * owns, so the namespace stays closed and configuration goes through typed
 * options instead.
 */
export const RESERVED_ENVIRONMENT_VARIABLE_PREFIXES = ["CYPRESS_"] as const;

/**
 * Names inside a reserved namespace that are nevertheless accepted.
 *
 * A closed namespace needs exactly one documented door, because the framework
 * itself reads a credential from the environment: the record key. It must arrive
 * this way — `--key` is reserved precisely so a credential never reaches a
 * process argument list or a shell history file.
 *
 * Adding a name here is a policy decision with a reason, not a convenience: each
 * entry is a variable the caller may set that the framework will interpret.
 */
export const PERMITTED_RESERVED_VARIABLES = ["CYPRESS_RECORD_KEY"] as const;

export type PermittedReservedVariable =
  (typeof PERMITTED_RESERVED_VARIABLES)[number];

/* -------------------------------------------------------------------------- */
/* Limits                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Numeric, cardinality and byte bounds.
 *
 * Every limit is explicit so "reasonable" is a testable statement rather than a
 * reviewer's opinion, and so validation reads its numbers from one home instead
 * of restating them at each call site.
 */
export const EXECUTION_LIMITS = Object.freeze({
  /** Upper bound on selected specifications in one run. */
  maxSpecifications: 200,
  /** Upper bound on structured Cypress flags in one run. */
  maxArguments: 16,
  /** Upper bound on variables handed to the child process. */
  maxEnvironmentVariables: 128,
  /**
   * Ceiling on the rendered command line, in bytes.
   *
   * Windows caps a process command line near thirty-two kilobytes and POSIX near
   * two megabytes; the lower figure keeps one plan portable across platforms, and
   * checking it here means an over-long invocation is refused with a size in the
   * message instead of failing inside a spawn call with an errno nobody can act
   * on.
   */
  maxArgumentBytes: 30_000,
  /** Longest accepted spec selector or configuration file path. */
  maxPathLength: 260,
  /** Longest accepted browser name, channel or environment name. */
  maxTokenLength: 32,
  /** Longest accepted environment variable name. */
  maxEnvironmentVariableNameLength: 128,
  /** Shortest and longest accepted run id, in characters. */
  minRunIdLength: 8,
  maxRunIdLength: 64,
  /** Execution budget, in milliseconds. */
  minTimeoutMs: 1_000,
  maxTimeoutMs: 3_600_000,
  /** Window between the polite stop request and the forceful one. */
  maxTerminationGraceMs: 60_000,
  /** Retry ceiling; beyond this a failing spec is a bug, not flakiness. */
  maxRetries: 10,
});

/* -------------------------------------------------------------------------- */
/* Guards                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * True when `value` is a mode the domain defines.
 *
 * Two callers need exactly this answer: request validation, which must reject a
 * mode that arrived from configuration or a command line, and attempt
 * verification, which must reject a mode read back from a stored row.
 *
 * Parameter typed `unknown` rather than `string`, unlike the flag guards below.
 * Those inspect text a caller has just typed; this one also inspects record data
 * whose static type is a promise rather than a fact — a row can hold anything if
 * it was written by an older build or edited by hand. Narrowing from `unknown`
 * lets one guard serve both without the caller asserting the type it is about to
 * disprove.
 *
 * Kept here rather than in `core/domain` because that module is deliberately
 * types-and-constants only, and rather than duplicated per caller because a guard
 * duplicated in two files is a guard that eventually accepts two different sets.
 */
export function isExecutionMode(value: unknown): value is ExecutionMode {
  return (
    typeof value === "string" &&
    (EXECUTION_MODES as readonly string[]).includes(value)
  );
}

/** True when `flag` is in the approved allow-list. */
export function isApprovedCypressFlag(
  flag: string,
): flag is ApprovedCypressFlag {
  return (APPROVED_CYPRESS_FLAGS as readonly string[]).includes(flag);
}

/** True when `flag` is owned by a typed request field. */
export function isReservedCypressFlag(
  flag: string,
): flag is ReservedCypressFlag {
  return (RESERVED_CYPRESS_FLAGS as readonly string[]).includes(flag);
}

/**
 * True when `token` looks like a flag rather than a value.
 *
 * Argument pairing uses this to decide whether a flag received its value: on
 * `['--tag', '--parallel']` the tag has no value, so the pair is refused instead
 * of consuming a second flag as data.
 */
export function isFlagToken(token: string): boolean {
  return token.startsWith("--");
}

/**
 * True when a variable name falls in a reserved namespace.
 *
 * The namespace is closed except for the documented permitted names, so
 * `CYPRESS_RECORD_KEY` is accepted while `CYPRESS_baseUrl` — which would silently
 * redefine a field this contract owns — is not. Checking the exemption first
 * keeps the guard a single question for its caller: "may this name be supplied?"
 */
export function isReservedEnvironmentVariableName(name: string): boolean {
  const permitted: readonly string[] = PERMITTED_RESERVED_VARIABLES;
  if (permitted.includes(name)) return false;

  return RESERVED_ENVIRONMENT_VARIABLE_PREFIXES.some((prefix) =>
    name.startsWith(prefix),
  );
}

/**
 * The permitted variable a name corresponds to, or `null`.
 *
 * Callers that need to explain *why* a reserved name was accepted — or to record
 * in metadata that a credential was supplied — should not re-implement the
 * comparison above. Keeping the lookup here means the exemption list has exactly
 * one reader per question.
 */
export function permittedReservedVariableFor(
  name: string,
): PermittedReservedVariable | null {
  const permitted: readonly string[] = PERMITTED_RESERVED_VARIABLES;
  return permitted.includes(name) ? (name as PermittedReservedVariable) : null;
}
