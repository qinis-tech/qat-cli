/**
 * The shared diagnostic result contract.
 *
 * Every doctor check returns a `DoctorResult`; the runner aggregates them into a
 * `DoctorReport`. This file defines the shapes and the closed sets, and nothing
 * else — construction rules live in `factories.ts`, invariants are re-checked at
 * the boundary in `validate.ts`, aggregation lives in `summarise.ts`.
 *
 * The contract carries three INDEPENDENT axes, and keeping them independent is
 * the entire point of the model:
 *
 *   status   — what happened when the check looked      PASS/WARN/FAIL/SKIP/ERROR
 *   severity — how bad it is if nobody acts             CRITICAL…INFO
 *   blocking — whether it stops the current operation   true/false
 *
 * A MEDIUM-severity warning that does not block and a CRITICAL-severity failure
 * that does are both expressible, and neither can be inferred from the other.
 * Collapsing these into a single "level" is the mistake this contract exists to
 * prevent: it is how a CI job ends up exiting 0 while the terminal printed red.
 *
 * Shape changes are versioned by `DIAGNOSTIC_SCHEMA_VERSION`:
 *   • adding an optional field        → same major version, no consumer change
 *   • renaming/removing/re-typing     → new major version, ships with a migration note
 */

/* -------------------------------------------------------------------------- */
/* Closed sets                                                                */
/* -------------------------------------------------------------------------- */

/**
 * What happened when the check looked.
 *
 * The two easy-to-confuse members, stated explicitly because they are the pair
 * that quietly breaks diagnostic tools:
 *
 *   FAIL  the project has a problem we observed.
 *   ERROR the CHECK failed. Absence of a finding for an errored check is NOT
 *         evidence that the project is healthy, and must never be rendered as
 *         a pass or silently dropped.
 *
 * SKIP is likewise not a synonym for "fine": it means we did not look, and it
 * always carries a reason (see `SkipReason`).
 */
export type DiagnosticStatus = "PASS" | "WARN" | "FAIL" | "SKIP" | "ERROR";

/**
 * How bad the finding is if nobody acts.
 *
 * Deliberately not derivable from `DiagnosticStatus`, and deliberately not the
 * same thing as the terminal's Error/Warning/Information grouping: that grouping
 * is a presentation projection of this scale, not a second source of truth.
 */
export type DiagnosticSeverity =
  "CRITICAL" | "HIGH" | "MEDIUM" | "LOW" | "INFO";

/** The area of health a check inspects. Used for filtering and for grouping. */
export type DiagnosticCategory =
  | "runtime"
  | "dependencies"
  | "configuration"
  | "environment"
  | "filesystem"
  | "network"
  | "ci";

/**
 * Runtime mirrors of the closed sets, for exhaustive iteration (schema
 * generation, summary buckets, documentation tables) without repeating the
 * unions by hand.
 */
export const DIAGNOSTIC_STATUSES = Object.freeze([
  "PASS",
  "WARN",
  "FAIL",
  "SKIP",
  "ERROR",
] as const satisfies readonly DiagnosticStatus[]);

export const DIAGNOSTIC_SEVERITIES = Object.freeze([
  "CRITICAL",
  "HIGH",
  "MEDIUM",
  "LOW",
  "INFO",
] as const satisfies readonly DiagnosticSeverity[]);

export const DIAGNOSTIC_CATEGORIES = Object.freeze([
  "runtime",
  "dependencies",
  "configuration",
  "environment",
  "filesystem",
  "network",
  "ci",
] as const satisfies readonly DiagnosticCategory[]);

/**
 * Compile-time guards: adding a member to one of the unions above without adding
 * it to the matching tuple breaks the build here, rather than silently producing
 * a summary that never counts the new value.
 */
type Expect<T extends true> = T;

export type StatusCoverage = Expect<
  [Exclude<DiagnosticStatus, (typeof DIAGNOSTIC_STATUSES)[number]>] extends [
    never,
  ]
    ? true
    : false
>;
export type SeverityCoverage = Expect<
  [
    Exclude<DiagnosticSeverity, (typeof DIAGNOSTIC_SEVERITIES)[number]>,
  ] extends [never]
    ? true
    : false
>;
export type CategoryCoverage = Expect<
  [
    Exclude<DiagnosticCategory, (typeof DIAGNOSTIC_CATEGORIES)[number]>,
  ] extends [never]
    ? true
    : false
>;

/* -------------------------------------------------------------------------- */
/* Identity                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A check's stable identity.
 *
 * `checkId` is issued by the catalogue and is never renumbered: it appears in
 * documentation, in `qat explain` lookups, in issue reports and in persisted
 * history, so changing one silently breaks every link to it. A rule that needs
 * to report two distinct conditions uses two distinct IDs, never one ID twice.
 */
export interface CheckIdentity {
  /** Catalogue-issued, e.g. `DEP-002`, `DEP-002-CYPRESS`, `DIR-002`. */
  readonly checkId: CheckId;
  /** Human-readable name, stable enough to be used in documentation headings. */
  readonly checkName: string;
  readonly category: DiagnosticCategory;
}

/** Shape of a well-formed check identifier. Enforced on construction. */
export type CheckId = string;
export const CHECK_ID_PATTERN = /^[A-Z]{2,8}-\d{3}(-[A-Z]+)?$/;

/* -------------------------------------------------------------------------- */
/* Serialisable value types                                                   */
/* -------------------------------------------------------------------------- */

/** Values that survive `JSON.stringify` unchanged and unambiguously. */
export type JsonPrimitive = string | number | boolean | null;

/**
 * Any JSON-representable value.
 *
 * Evidence and metadata are restricted to JSON so that a result can be printed,
 * stored and diffed without a custom encoder — and so that a class instance,
 * a `Buffer` or a function cannot smuggle formatting or state into the output.
 */
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

/**
 * What the check observed: version strings, paths, boolean capability flags.
 *
 * Sanitised before it reaches a result (credential-looking keys dropped, all
 * string values redacted), because results are persisted, exported and pasted
 * into issue trackers.
 */
export type DiagnosticEvidence = Readonly<Record<string, JsonValue>>;

/**
 * Small, primitive, sanitised annotations for grouping and filtering —
 * e.g. `{ errorCode: 'QAT-DIAG-UNEXPECTED' }`.
 *
 * Primitives only, and bounded in size, so a result stays comparable and
 * storable; nested structure belongs in `evidence`.
 */
export type DiagnosticMetadata = Readonly<Record<string, JsonPrimitive>>;

/* -------------------------------------------------------------------------- */
/* Supporting models                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Why a check did not run.
 *
 * Required whenever `status` is `SKIP`. "Skipped" with no reason is
 * indistinguishable from "we never implemented this", and it is the status most
 * capable of hiding a real problem — so the reason is part of the type.
 */
export type SkipReason =
  /** A precondition another check was responsible for did not hold. */
  | { readonly kind: "prerequisite-failed"; readonly prerequisite: CheckId }
  /** The check does not apply to this project shape (e.g. no Cypress project). */
  | { readonly kind: "not-applicable"; readonly reason: string }
  /** The check ran but could not establish anything — never treated as a pass. */
  | { readonly kind: "unable-to-evaluate"; readonly reason: string }
  /** Excluded by a category or ID filter. */
  | { readonly kind: "filtered"; readonly by: string }
  /** Turned off by policy or configuration. */
  | { readonly kind: "disabled"; readonly by: string };

/**
 * What to do about a finding, structured rather than free text so that terminal
 * output, JSON and documentation all render the same guidance.
 *
 * `command` is a single suggested command and is never built by concatenating
 * user input; the process layer owns quoting and platform differences.
 */
export interface Remediation {
  /** One line: the action, in the imperative. */
  readonly summary: string;
  /** Ordered steps when a single command is not enough. */
  readonly steps?: readonly string[];
  /** A safe, copy-pasteable command, when one exists. */
  readonly command?: string;
  /** Stable link to the documentation that explains the fix in full. */
  readonly documentation?: string;
}

/* -------------------------------------------------------------------------- */
/* Result                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The complete, immutable outcome of one check.
 *
 * Invariants enforced at construction (see `factories.ts`) and re-verified at
 * the boundary (see `validate.ts`):
 *
 *   1. `checkId` matches `CHECK_ID_PATTERN`
 *   2. `status === 'SKIP'`  ⟺ `skip` is present
 *   3. `status === 'FAIL'`  ⟹ evidence OR explanation present — a failure may
 *      not omit the basis of its claim
 *   4. `status === 'ERROR'` ⟹ `metadata.errorCode` present, so defects group
 *   5. `status` in PASS/SKIP ⟹ `blocking` is false
 *   6. `durationMs` is a finite, non-negative integer
 *   7. `executedAt` is a valid ISO 8601 UTC instant
 *   8. `status`/`severity` are members of their closed sets
 */
export interface DoctorResult extends CheckIdentity {
  readonly status: DiagnosticStatus;
  readonly severity: DiagnosticSeverity;
  /** Does this finding stop the operation? Recorded, never re-derived later. */
  readonly blocking: boolean;

  /** One line, safe for a summary table. */
  readonly message: string;
  /** Fuller reasoning; required when status is FAIL or ERROR. */
  readonly explanation?: string;
  /** Required for FAIL unless `explanation` documents why no basis exists. */
  readonly evidence?: DiagnosticEvidence;
  /** Present when there is something to do about it. */
  readonly remediation?: Remediation;

  /** Present if and only if `status` is SKIP. */
  readonly skip?: SkipReason;

  /** Wall-clock cost of the check, used for the performance budget. */
  readonly durationMs: number;
  /** ISO 8601 UTC. */
  readonly executedAt: string;
  /** Version of this contract the result was produced under. */
  readonly schemaVersion: number;

  /** Small, sanitised, primitive annotations for grouping and filtering. */
  readonly metadata?: DiagnosticMetadata;
}

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Counts derived from the results by `summarise()` and by nothing else.
 *
 * The buckets are exhaustive records over the closed sets, so adding a status
 * is a compile error here rather than a silently uncounted finding.
 */
export interface DoctorSummary {
  readonly total: number;
  readonly byStatus: Readonly<Record<DiagnosticStatus, number>>;
  readonly bySeverity: Readonly<Record<DiagnosticSeverity, number>>;
  /** Number of results whose own `blocking` flag is true. */
  readonly blocking: number;
}

/**
 * The overall verdict for the run.
 *
 * `blocked` reflects the command's policy as well as the findings: strict mode
 * may promote warnings to blocked. That decision belongs to the report, not to
 * an individual result, so "blocking" keeps a single meaning everywhere.
 */
export type DoctorOutcome = "healthy" | "warnings" | "blocked";

/**
 * The aggregate result of a doctor run.
 *
 * Suitable for both terminal rendering and machine consumption: the terminal
 * formatter groups by the presentation projection of `severity`, while a JSON
 * consumer reads `status`, `severity` and `blocking` directly.
 */
export interface DoctorReport {
  readonly schemaVersion: number;
  /** Identifies this specific run, so findings can be traced back to it. */
  readonly sessionId: string;
  readonly qatVersion: string;
  /** ISO 8601 UTC. */
  readonly startedAt: string;
  /** ISO 8601 UTC. */
  readonly finishedAt: string;
  readonly durationMs: number;
  /** Ordered by category, then `checkId`, for stable diffs and snapshots. */
  readonly results: readonly DoctorResult[];
  readonly summary: DoctorSummary;
  readonly outcome: DoctorOutcome;
}

/**
 * Current contract version.
 *
 * Stored alongside persisted results and emitted in JSON, so that a report
 * written by an older QAT remains interpretable and a report written by a newer
 * one is rejected rather than partially understood.
 */
export const DIAGNOSTIC_SCHEMA_VERSION = 1;
