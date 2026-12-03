/**
 * Cypress execution request contract.
 *
 * The single, fully resolved description of one Cypress run. Everything the
 * execution layer needs is present and typed here, so downstream code never has
 * to re-read configuration, inspect `process.env` or consult the clock again.
 *
 * This module is *shape only*: types, constants and one guard. No validation
 * rules, no defaults, no I/O — which is why it can be imported by the CLI, the
 * persistence layer and a test without dragging anything along.
 *
 *   • defaults      → ./defaults.ts
 *   • allowed flags → ./policy.ts
 *   • the schema    → ../application/validate.ts
 *
 * Vocabulary is borrowed, never re-declared: identifiers and timestamps come from
 * `core/domain/primitives.ts`, the mode and option shapes from
 * `core/domain/execution.ts`, and resolved secret material from
 * `core/domain/secret-values.ts`. Only what is genuinely Cypress-specific lives
 * here — the configuration file path and the approved argument surface.
 *
 * Values of these types only ever come into existence after validation has
 * accepted them; a "candidate" (every field present, still unvalidated) is
 * modelled separately in the application layer.
 */
import type {
  BaseUrlSource,
  ExecutionMode,
  ExecutionOptions,
  ResolvedExecutionEnvironment,
  SpecSelection,
} from "../../core/domain/execution.js";
import type {
  EnvironmentId,
  ExecutionId,
  IsoTimestamp,
} from "../../core/domain/primitives.js";

/* -------------------------------------------------------------------------- */
/* Contract version                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Shape version of the contract.
 *
 * Stored execution metadata and machine-readable output carry this number so a
 * future shape change can be read back without guessing which era a row belongs
 * to. Bump it only for breaking changes; additive fields keep the same version.
 */
export const EXECUTION_REQUEST_CONTRACT_VERSION = 1 as const;

export type ExecutionRequestContractVersion =
  typeof EXECUTION_REQUEST_CONTRACT_VERSION;

/* -------------------------------------------------------------------------- */
/* Provenance                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Where the winning value of an option came from.
 *
 * Recorded per option so any run can be explained afterwards ("headless because
 * nobody asked otherwise", "chrome because the command line said so").
 *
 * Note the deliberate difference from `BaseUrlSource`: that one names the level
 * that supplied the *target URL* (a flag, an exported variable, the profile).
 * This one names the layer that supplied an *option*. They answer different
 * questions, so they are different types rather than one overloaded one.
 */
export type OptionSource =
  "user" | "configuration" | "environment-profile" | "default";

/**
 * Every option that participates in precedence.
 *
 * A complete, closed list: provenance is a total map over it, so a newly added
 * option cannot be left without a recorded origin.
 */
export const EXECUTION_OPTION_KEYS = [
  "environment",
  "resolvedEnvironment",
  "mode",
  "browser",
  "specSelection",
  "cypressConfigFile",
  "arguments",
  "options",
] as const;

export type ExecutionOptionKey = (typeof EXECUTION_OPTION_KEYS)[number];

/**
 * The origin of every option in one request.
 *
 * Written as `Readonly<Record<…>>` rather than an inline mapped type, because the
 * project style prefers a record for a keyed object. `Readonly` is not decoration:
 * a bare `Record` would allow `provenance.mode = 'user'` after the request has
 * been sealed, which is exactly the mutation the frozen request exists to prevent.
 *
 * The property set is still total and exhaustive: `Record` over a union of
 * literals requires every member, so adding an option to `EXECUTION_OPTION_KEYS`
 * continues to break compilation until its origin is recorded.
 */
export type ExecutionRequestProvenance = Readonly<
  Record<ExecutionOptionKey, OptionSource>
>;

/* -------------------------------------------------------------------------- */
/* Cypress arguments                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Flags this contract accepts as structured input.
 *
 * Only flags that are *not* already described by a typed field appear here.
 * Everything else (`--spec`, `--browser`, `--env`, `--config`, `--record`,
 * `--reporter`, `--key`, …) is reserved and owned by the corresponding option, so
 * one fact can never have two sources. Rules for each flag live in ./policy.ts.
 */
export const APPROVED_CYPRESS_FLAGS = [
  "--group",
  "--tag",
  "--ci-build-id",
  "--parallel",
] as const;

export type ApprovedCypressFlag = (typeof APPROVED_CYPRESS_FLAGS)[number];

/**
 * One approved Cypress flag, already paired with its value.
 *
 * Structured rather than a raw string slice: the process layer receives an argv
 * array, so no shell, no quoting and no injection surface exists anywhere
 * downstream. `value` is `null` for switches such as `--parallel`.
 */
export interface CypressArgument {
  readonly flag: ApprovedCypressFlag;
  readonly value: string | null;
  readonly source: OptionSource;
}

/* -------------------------------------------------------------------------- */
/* Browser selection                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Browser selection.
 *
 * `channel` is `null` rather than omitted so the shape stays stable across
 * persistence and comparison. Mode is *not* part of this type: "is a window
 * shown" and "which browser runs" are independent questions, and coupling them
 * would produce a combinatorial set of stale combinations.
 *
 * The name is a plain string, matching `ExecutionRequest.browser` in the shared
 * domain. Which browsers exist is the adapter's knowledge, not the vocabulary's,
 * so a new browser must not require a domain type change.
 */
export interface BrowserSelection {
  readonly name: string;
  readonly channel: string | null;
}

/* -------------------------------------------------------------------------- */
/* The validated request                                                       */
/* -------------------------------------------------------------------------- */

/**
 * A validated, fully resolved Cypress execution request.
 *
 * Deliberately not called `ExecutionRequest`: that name belongs to the
 * framework-agnostic shape in `core/domain/execution.ts`, and two types sharing a
 * name across a module boundary is precisely the ambiguity the barrel comments in
 * this repository warn about. This one *becomes* that one at the seam — see
 * `toCoreExecutionRequest` in ./request.ts — once the signal and the adapter's
 * argv exist, which is why a live `AbortSignal` is absent here: cancellation is
 * attached at run time, not sealed into a description.
 *
 * Every field is `readonly` and instances are deep-frozen, so a later layer
 * cannot "just tweak" the timeout on its way to the spawn call; changing a run
 * means building a new request, which keeps provenance and stored metadata
 * honest.
 */
export interface CypressExecutionRequest {
  readonly contractVersion: ExecutionRequestContractVersion;

  /** Supplied by the caller so the id in logs, artefacts and rows is decided once. */
  readonly executionId: ExecutionId;

  /** ISO-8601 UTC instant at which the request was built. */
  readonly requestedAt: IsoTimestamp;

  /** Absolute, resolved once so nothing downstream re-derives it. */
  readonly projectRoot: string;

  /** Which environment this run is recorded against — an identifier, not a target. */
  readonly environment: EnvironmentId;

  /**
   * What that environment resolves to, or `null` when the project declares none.
   *
   * `null` rather than an optional field, because a validated request states every
   * fact explicitly; the projection to `ExecutionRequest` omits the property at
   * runtime, which is the only place an omission means anything.
   *
   * This is where the resolved variables and the redacting `ResolvedSecrets`
   * container live. They are carried, never re-modelled: a second container for
   * the same material is a second redaction policy, and the second one is always
   * the weaker.
   */
  readonly resolvedEnvironment: ResolvedExecutionEnvironment | null;

  readonly mode: ExecutionMode;

  readonly browser: BrowserSelection;

  /** What to run, as the shared domain expresses it. */
  readonly specSelection: SpecSelection;

  /** How to run: budget, retries, artefacts. */
  readonly options: ExecutionOptions;

  /** `null` means "let Cypress discover its own configuration file". */
  readonly cypressConfigFile: string | null;

  readonly arguments: readonly CypressArgument[];

  readonly provenance: ExecutionRequestProvenance;
}

/* -------------------------------------------------------------------------- */
/* Persistence and log projection                                              */
/* -------------------------------------------------------------------------- */

/**
 * The redaction-safe projection of a request.
 *
 * This is the only shape that may be logged, stored locally or embedded in a
 * report: names, flags, sources and timings — never variable values and never a
 * resolved secret. Being a separate type (rather than a `toJSON`) turns an
 * accidental `JSON.stringify(request)` in a log call into a compile-time problem
 * instead of a leak. Array ordering is preserved so two runs compare cleanly.
 *
 * Secret *names* are included because `ResolvedSecrets.names()` is explicitly the
 * part a diagnostic is allowed to mention; the container itself never crosses.
 */
export interface ExecutionMetadata {
  readonly contractVersion: ExecutionRequestContractVersion;
  readonly executionId: ExecutionId;
  readonly requestedAt: IsoTimestamp;
  readonly projectRoot: string;
  readonly environment: {
    readonly id: EnvironmentId;
    readonly baseUrl: string | null;
    readonly baseUrlSource: BaseUrlSource;
  };
  readonly mode: ExecutionMode;
  readonly browser: {
    readonly name: string;
    readonly channel: string | null;
  };
  readonly specSelection: SpecSelection;
  readonly cypressConfigFile: string | null;
  readonly arguments: readonly {
    readonly flag: string;
    readonly value: string | null;
  }[];
  /** Units appear in the names because serialised values lose their type. */
  readonly options: {
    readonly timeoutMs: number;
    readonly retries: number;
    readonly collectEvidence: boolean;
    readonly failFast: boolean;
    readonly terminationGraceMs: number;
  };
  /** Names only. Values never reach this type. */
  readonly secrets: {
    readonly count: number;
    readonly names: readonly string[];
  };
  readonly provenance: ExecutionRequestProvenance;
}

/* -------------------------------------------------------------------------- */
/* Refusals                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Every reason a request can be refused.
 *
 * Codes are stable identifiers consumed by tests, documentation and — later — the
 * CLI, which maps a code to guidance. The union is exhaustive by construction:
 * an `assertNever` switch fails the build when a code is added without being
 * handled.
 *
 * Two categories are absent by design. Variable *values* are never inspected
 * here, because the environment layer owns their resolution and a secret that
 * reached this file would already have leaked. And duplicate variables cannot
 * occur: `ResolvedExecutionEnvironment.variables` is a record, so a duplicate is
 * collapsed where the profile is read, not reported here.
 */
export type ExecutionRequestIssueCode =
  // identity
  | "execution-id-invalid"
  | "requested-at-invalid"
  | "project-root-not-absolute"
  | "project-root-unsafe"
  // environment selection
  | "environment-missing"
  | "environment-id-invalid"
  | "environment-base-url-invalid"
  | "environment-base-url-has-credentials"
  // mode and browser
  | "mode-invalid"
  | "browser-name-invalid"
  | "browser-channel-invalid"
  | "browser-channel-not-supported"
  // what to run
  | "specification-invalid"
  | "specification-count-exceeded"
  | "specification-duplicate"
  | "specification-selection-empty"
  | "specification-selection-unrecognised"
  // configuration file
  | "cypress-config-file-not-absolute"
  | "cypress-config-file-outside-project"
  | "cypress-config-file-extension"
  // approved arguments
  | "argument-not-a-flag"
  | "argument-inline-value"
  | "argument-unknown"
  | "argument-reserved"
  | "argument-value-missing"
  | "argument-value-unexpected"
  | "argument-value-invalid"
  | "argument-count-exceeded"
  | "argument-duplicate"
  // how to run
  | "timeout-out-of-range"
  | "termination-grace-out-of-range"
  | "termination-grace-exceeds-timeout"
  | "retries-out-of-range"
  | "option-invalid"
  // non-secret variables offered to the run
  | "environment-variable-name-invalid"
  | "environment-variable-duplicate"
  | "environment-variable-reserved"
  | "environment-variable-count-exceeded";

/**
 * A single refusal.
 *
 * `path` uses dotted/indexed notation (`browser.channel`, `arguments[2]`) so the
 * message can point at the exact input that was rejected. Messages are assembled
 * from constants and field names only — never from a user-supplied value — which
 * is what keeps a rejected secret out of a log line.
 */
export interface ExecutionRequestIssue {
  readonly code: ExecutionRequestIssueCode;
  readonly path: string;
  readonly message: string;
  readonly source?: OptionSource;
}

/**
 * The outcome of building a request.
 *
 * A refusal is a value, not an exception: the caller decides how to present it.
 * This mirrors the tool's diagnostic model, where an unsuccessful outcome is a
 * normal, expected result rather than a crash.
 */
export type ExecutionRequestOutcome =
  | { readonly ok: true; readonly request: CypressExecutionRequest }
  | { readonly ok: false; readonly issues: readonly ExecutionRequestIssue[] };

/**
 * Exhaustiveness guard for closed unions.
 *
 * A missing case becomes a compile error at the call site instead of a silent
 * fall-through that ships a new option code to users unhandled.
 */
export function assertNever(value: never): never {
  throw new Error(
    `Unhandled execution request variant: ${JSON.stringify(value)}`,
  );
}
