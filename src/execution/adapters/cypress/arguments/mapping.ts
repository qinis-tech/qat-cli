/**
 * The argument mapping specification.
 *
 * One row per request option, naming the Cypress flag it produces, whether that flag
 * is generated, reserved on input, or unsupported, and why. This constant is the
 * code, the documentation table and the test fixture at the same time — the only
 * reliable way to stop a mapping from existing in three versions that quietly
 * disagree.
 *
 * The builder reads `CYPRESS_ARGUMENT_ORDER` from here; the documentation renders
 * these rows; the contract suite asserts that every emitted flag is documented. The
 * module imports nothing but a type, so it cannot create a cycle.
 */
import type { CypressArgumentRole } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Status                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Whether a flag is produced by this tool, withheld on input, or refused outright.
 *
 * `generated`   — emitted from a typed request field.
 * `reserved`    — owned by a typed field, so supplying it directly would create a
 *                 second source of truth for the same fact.
 * `unsupported` — deliberately not representable, with the reason stated.
 */
export const CYPRESS_ARGUMENT_STATUSES = [
  "generated",
  "reserved",
  "unsupported",
] as const;

export type CypressArgumentStatus = (typeof CYPRESS_ARGUMENT_STATUSES)[number];

/**
 * Marks a value that is passed out of band.
 *
 * Environment values travel in the child's environment block, never in the argument
 * vector, because an argument list is world-readable on the host while an environment
 * block is not. The pseudo-flag keeps that distinction visible in the table instead of
 * hiding it in prose.
 */
export const ENVIRONMENT_PSEUDO_FLAG = "(environment)";

/** One documented mapping. */
export interface CypressArgumentMapping {
  /** Dotted path of the request option, or the Cypress flag when no option exists. */
  readonly option: string;
  /** The Cypress flag, or `ENVIRONMENT_PSEUDO_FLAG` when the value is passed out of band. */
  readonly flag: string;
  readonly role: CypressArgumentRole;
  readonly status: CypressArgumentStatus;
  /** One sentence: the rule, or the reason the flag is withheld. */
  readonly note: string;
}

/** Terse row constructor so the table below reads as a table. */
function row(
  option: string,
  flag: string,
  role: CypressArgumentRole,
  status: CypressArgumentStatus,
  note: string,
): CypressArgumentMapping {
  return Object.freeze({ option, flag, role, status, note });
}

/* -------------------------------------------------------------------------- */
/* The table                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The mapping table.
 *
 * Grouped by concern. Two flags appear more than once on purpose — `--config` is
 * produced from two settings and withheld on input, and `--spec` is produced from the
 * specification selectors and withheld on input — because "generated" and "reserved"
 * are different statements about the same flag, and both are true.
 */
export const CYPRESS_ARGUMENT_MAPPINGS: readonly CypressArgumentMapping[] =
  Object.freeze([
    // Command
    row(
      "(command)",
      "run",
      "command",
      "generated",
      "Always first; this tool starts runs and never opens the interactive runner.",
    ),

    // Execution shape
    row(
      "browser",
      "--browser",
      "browser",
      "generated",
      "Emitted unconditionally as name or name:channel, so the run is explicit and auditable.",
    ),
    row(
      "mode",
      "--headed",
      "mode",
      "generated",
      "Emitted only for a headed run.",
    ),
    row(
      "(mode: headless)",
      "--headless",
      "mode",
      "reserved",
      "Never emitted: headless is the framework default, and emitting it invites a conflicting pair.",
    ),

    // Recording
    row(
      "recording",
      "--record",
      "recording",
      "generated",
      "Requires a record key in the child environment; the key itself never appears in the vector.",
    ),
    row(
      "record key",
      "--key",
      "recording",
      "reserved",
      "Withheld: a credential supplied as an argument would be visible in the process list.",
    ),

    // Configuration
    row(
      "cypressConfigFile",
      "--config-file",
      "configuration-file",
      "generated",
      "Passed as already resolved; the project manifest is never re-read here.",
    ),
    row(
      "options.retries",
      "--config",
      "configuration-override",
      "generated",
      "Emitted only when non-default, so the project configuration keeps authority otherwise.",
    ),
    row(
      "options.failFast",
      "--config",
      "configuration-override",
      "generated",
      "Merged into the single configuration token; keys are never repeated across tokens.",
    ),
    row(
      "configuration overrides on input",
      "--config",
      "configuration-override",
      "reserved",
      "Withheld: overrides are derived from typed options so they cannot contradict them.",
    ),

    // Specifications
    row(
      "specSelection",
      "--spec",
      "specifications",
      "generated",
      "One comma-joined token; a selector containing a comma is refused because it would split.",
    ),
    row(
      "raw specification flag",
      "--spec",
      "specifications",
      "reserved",
      "Withheld: the selector list has one owner, and it is the typed specification option.",
    ),

    // Approved extras
    row(
      "arguments",
      "--group",
      "approved-extra",
      "generated",
      "Approved display label; emitted after the typed options, in sorted order.",
    ),
    row(
      "arguments",
      "--tag",
      "approved-extra",
      "generated",
      "Approved tag list; advisory when recording is disabled.",
    ),
    row(
      "arguments",
      "--ci-build-id",
      "approved-extra",
      "generated",
      "Approved build correlation id; advisory when recording is disabled.",
    ),
    row(
      "arguments",
      "--parallel",
      "approved-extra",
      "generated",
      "Approved parallel switch; blocking when recording is disabled.",
    ),

    // Values passed out of band
    row(
      "resolvedEnvironment.variables",
      ENVIRONMENT_PSEUDO_FLAG,
      "approved-extra",
      "generated",
      "Passed in the child environment, never in the vector, because argument lists are world-readable.",
    ),
    row(
      "resolvedEnvironment.baseUrl",
      ENVIRONMENT_PSEUDO_FLAG,
      "approved-extra",
      "generated",
      "Passed as derived configuration in the child environment, for the same reason.",
    ),
    row(
      "per-test environment values",
      "--env",
      "approved-extra",
      "reserved",
      "Withheld: the request has no per-test environment surface yet, so nothing is invented here.",
    ),

    // Refused outright
    row(
      "browser executable path",
      "--browser",
      "browser",
      "unsupported",
      "Refused: a filesystem path is an unmodelled string; the browser grammar is a token.",
    ),
  ]);

/* -------------------------------------------------------------------------- */
/* Ordering                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The one order in which roles are emitted.
 *
 * A permutation of the role list, declared here because ordering is part of the
 * specification rather than an implementation detail: identical requests must produce
 * byte-identical vectors for fingerprints and assertions to mean anything. A test
 * asserts that every role appears exactly once.
 */
export const CYPRESS_ARGUMENT_ORDER: readonly CypressArgumentRole[] =
  Object.freeze([
    "command",
    "browser",
    "mode",
    "recording",
    "configuration-file",
    "configuration-override",
    "specifications",
    "approved-extra",
  ]);

/* -------------------------------------------------------------------------- */
/* Derived lists                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Alphabetical comparison with an explicit locale.
 *
 * Sorting these values feeds fingerprints and test assertions, so the order must not
 * depend on the host's locale: the bare default comparison is code-unit based, and a
 * bare `localeCompare` varies by locale. Pinning `'en'` makes the result identical on
 * every machine, which is the property that actually matters here.
 */
function alphabetically(left: string, right: string): number {
  return left.localeCompare(right, "en");
}

/**
 * Every distinct flag with the given status, sorted.
 *
 * Shared by the two public collectors so the filtering rule exists once — a flag is a
 * candidate only when it is a real flag and carries the requested status.
 */
function flagsWithStatus(status: CypressArgumentStatus): readonly string[] {
  const flags = new Set<string>();

  for (const mapping of CYPRESS_ARGUMENT_MAPPINGS) {
    if (mapping.status === status && mapping.flag.startsWith("--")) {
      flags.add(mapping.flag);
    }
  }

  return Object.freeze([...flags].sort(alphabetically));
}

/**
 * Every flag this build is documented to emit.
 *
 * Used by the contract suite to prove that no generated token is missing from the
 * table, and by the documentation generator so the printed list cannot drift from the
 * behaviour. Values passed out of band are excluded — they are not flags.
 */
export function generatedCypressFlags(): readonly string[] {
  return flagsWithStatus("generated");
}

/** A safe, printable list of the flags that are refused on input. */
export function reservedCypressFlags(): readonly string[] {
  return flagsWithStatus("reserved");
}

/** Rows for one status, in table order. Handy for rendering documentation sections. */
export function mappingsForStatus(
  status: CypressArgumentStatus,
): readonly CypressArgumentMapping[] {
  return CYPRESS_ARGUMENT_MAPPINGS.filter(
    (mapping) => mapping.status === status,
  );
}
