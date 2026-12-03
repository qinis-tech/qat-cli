/**
 * The execution attempt record.
 *
 * ## Why this is not `ExecutionResult`
 *
 * `core/domain/execution.ts` already defines `ExecutionResult`: the framework-agnostic,
 * persisted record that carries `tests`, `totals` and `evidence`. That shape exists to
 * be read back years later and knows nothing about processes, exit codes or deadlines.
 *
 * This file describes the layer below it — one attempt as the execution layer saw it.
 * It answers four questions and keeps the answers apart, because merging them is what
 * makes run history untrustworthy:
 *
 *   1. What was attempted?      identity, inherited from the execution request
 *   2. What actually happened?  process facts: started, exit code, signal
 *   3. How should it be read?   derived status plus the rule that decided it
 *   4. Why, if it went wrong?   one structured failure, or none
 *
 * The attempt feeds two consumers: the CLI, which renders it immediately, and the
 * history projection at the bottom of this file, which stores it without prose or
 * content. Shaping it into a `core` `ExecutionResult` needs the parsed report, and that
 * mapping belongs where the report is read.
 *
 * Two boundaries are deliberate and load-bearing:
 *
 *   - No captured output. Output is referenced by size, digest, location and a
 *     truncation flag, so an attempt stays small enough to store and safe enough to
 *     paste into a ticket.
 *   - No secret values. Nothing sensitive is carried here because nothing sensitive
 *     enters at the request boundary; the projection at the bottom keeps it that way.
 *
 * Types and pure projections only: no I/O, no clock, no imports from the
 * configuration, project, process or persistence modules.
 */
import type {
  ExecutionMode,
  ExecutionStatus,
} from "../../core/domain/execution.js";
import type {
  EnvironmentId,
  ExecutionId,
} from "../../core/domain/primitives.js";

import type { ExecutionClassification } from "./classify.js";
import type { ExecutionFailure } from "./failure.js";
import type { ExecutionLifecycle } from "./lifecycle.js";

/**
 * Shape version of the attempt record and its history projection.
 *
 * Distinct from `EXECUTION_RESULT_SCHEMA_VERSION` in core, which versions the
 * framework-agnostic result file. Two shapes, two lifetimes, two versions: a change to
 * how this layer explains an attempt must not force a migration of stored result files,
 * and vice versa.
 */
export const EXECUTION_ATTEMPT_CONTRACT_VERSION = 1 as const;

export type ExecutionAttemptContractVersion =
  typeof EXECUTION_ATTEMPT_CONTRACT_VERSION;

/* -------------------------------------------------------------------------- */
/* Framework identity and verdict                                              */
/* -------------------------------------------------------------------------- */

/**
 * Frameworks this build can interpret.
 *
 * A closed union with one member today. Adding a framework is then a compile-time
 * prompt to revisit classification, reporting and history rendering, rather than a
 * silent string that flows into storage untranslated.
 *
 * Note that the *persisted* `ExecutionResult` keeps the framework as a plain string on
 * purpose: a stored record may be read by a future build whose union has changed, and a
 * closed union there would make an old record unreadable. Primitives in persisted data,
 * unions in live code.
 */
export const FRAMEWORK_NAMES = ["cypress"] as const;

export type FrameworkName = (typeof FRAMEWORK_NAMES)[number];

export function isFrameworkName(value: unknown): value is FrameworkName {
  return (
    typeof value === "string" &&
    (FRAMEWORK_NAMES as readonly string[]).includes(value)
  );
}

/**
 * Which framework ran, and at what version.
 *
 * `version` is `null` when the framework is present but its version could not be read.
 * That gap is honest and distinguishable from "unknown framework", which is what the
 * name field is for.
 */
export interface FrameworkIdentity {
  readonly name: FrameworkName;
  readonly version: string | null;
}

/**
 * What the framework itself said about the suite.
 *
 * `unknown` means "no readable verdict". It is not a soft failure: the classifier treats
 * it as silence and falls back to process facts, which is why it has to be an explicit
 * member rather than an omitted field.
 */
export const FRAMEWORK_OUTCOMES = ["passed", "failed", "unknown"] as const;

export type FrameworkOutcome = (typeof FRAMEWORK_OUTCOMES)[number];

export function isFrameworkOutcome(value: unknown): value is FrameworkOutcome {
  return (
    typeof value === "string" &&
    (FRAMEWORK_OUTCOMES as readonly string[]).includes(value)
  );
}

/** Where a verdict came from, so a stored verdict can be audited without its report. */
export const FRAMEWORK_VERDICT_SOURCES = [
  "report",
  "reporter-event",
  "none",
] as const;

export type FrameworkVerdictSource = (typeof FRAMEWORK_VERDICT_SOURCES)[number];

export function isFrameworkVerdictSource(
  value: unknown,
): value is FrameworkVerdictSource {
  return (
    typeof value === "string" &&
    (FRAMEWORK_VERDICT_SOURCES as readonly string[]).includes(value)
  );
}

export interface FrameworkVerdict {
  readonly outcome: FrameworkOutcome;
  /** `none` states plainly that nothing was read, rather than leaving it to inference. */
  readonly source: FrameworkVerdictSource;
}

/* -------------------------------------------------------------------------- */
/* Process facts                                                               */
/* -------------------------------------------------------------------------- */

/**
 * What the operating system reported, recorded exactly as observed.
 *
 * `exitCode` and `signal` are mutually exclusive: a child reaped after a signal has no
 * exit code, while a child that handled the signal and exited has one. Both can be
 * absent — a process that never started, or one whose exit was never observed — and that
 * absence is information, not a gap to fill with a default.
 *
 * `timedOut` and `interruptRequested` are recorded alongside because they change how the
 * record must be read even when an exit code exists: a run stopped by its own deadline is
 * a timeout, whatever the child managed to exit with.
 */
export interface ExecutionProcessFacts {
  readonly started: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly interruptRequested: boolean;
}

/* -------------------------------------------------------------------------- */
/* Output references                                                           */
/* -------------------------------------------------------------------------- */

export type OutputStream = "stdout" | "stderr";

/**
 * A reference to captured output — never the content itself.
 *
 * `digest` is a lower-case SHA-256 of the captured bytes: enough to prove two runs
 * produced identical output, or that a file still matches its record, without storing
 * what was captured. `location` is set only when the capture went to a file, and
 * `truncated` says whether the record describes the whole stream.
 */
export interface ExecutionOutputReference {
  readonly stream: OutputStream;
  readonly capture: "captured" | "file" | "discarded";
  readonly bytes: number;
  readonly digest: string | null;
  readonly location: string | null;
  readonly truncated: boolean;
}

/**
 * Both streams, each optional.
 *
 * A stream is `null` when it was never captured at all; it is a reference with
 * `capture: "discarded"` when it flowed but was deliberately not kept. Those are
 * different facts, so they get different representations.
 */
export interface ExecutionOutputReferences {
  readonly standardOutput: ExecutionOutputReference | null;
  readonly standardError: ExecutionOutputReference | null;
}

/* -------------------------------------------------------------------------- */
/* Lineage                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Where this attempt sits in a retry chain.
 *
 * Every attempt carries its own execution id, so uniqueness and history stop competing:
 * `parentExecutionId` links an attempt to the one it retried, and an attempt is never its
 * own predecessor.
 */
export interface ExecutionLineage {
  readonly attempt: number;
  readonly parentExecutionId: ExecutionId | null;
}

/* -------------------------------------------------------------------------- */
/* The record                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * A browser, as this layer records it.
 *
 * `channel` selects a branded build ("canary", "stable") and is `null` rather than
 * omitted so the shape stays stable. Declared structurally rather than imported, so this
 * module does not depend on the request contract merely to name two strings — and the
 * request's own browser object already satisfies it.
 */
export interface BrowserIdentity {
  readonly name: string;
  readonly channel: string | null;
}

/**
 * The sealed attempt record.
 *
 * Every field is `readonly` and the value is deep-frozen by `recordExecutionAttempt`, so
 * a later layer cannot adjust a status or a duration on its way to storage. A change
 * means producing a new record, which keeps history honest.
 *
 * Identity is inherited from the execution request rather than re-supplied, which is
 * what prevents a record from claiming a different project, environment, browser or mode
 * than the attempt actually used.
 */
export interface ExecutionAttempt {
  readonly contractVersion: ExecutionAttemptContractVersion;
  readonly executionId: ExecutionId;
  readonly lineage: ExecutionLineage;
  readonly framework: FrameworkIdentity;
  readonly projectRoot: string;
  /** Environment id plus the target it resolved to, when one was resolved. */
  readonly environment: {
    readonly id: EnvironmentId;
    readonly baseUrl: string | null;
  };
  readonly browser: BrowserIdentity;
  readonly mode: ExecutionMode;
  readonly lifecycle: ExecutionLifecycle;
  readonly process: ExecutionProcessFacts;
  readonly frameworkVerdict: FrameworkVerdict;
  readonly status: ExecutionStatus;
  readonly classification: ExecutionClassification;
  readonly output: ExecutionOutputReferences;
  /**
   * Present exactly when the status is `errored` or `cancelled`. A failing suite is a
   * successful execution, so `failed` carries no failure of its own: the failing tests
   * live in the framework report.
   */
  readonly failure: ExecutionFailure | null;
}

/* -------------------------------------------------------------------------- */
/* Projections                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The history projection.
 *
 * Flattened, message-free and content-free: exactly what a run history needs to filter,
 * sort and summarise. Failure prose stays out so a wording change does not require a data
 * migration, and so a stored row can be shared without a redaction pass. The environment
 * is stored by identifier only — the resolved target stays with the attempt, not with
 * every row that describes it.
 */
export interface ExecutionSummary {
  readonly contractVersion: number;
  readonly executionId: string;
  readonly parentExecutionId: string | null;
  readonly attempt: number;
  readonly framework: {
    readonly name: string;
    readonly version: string | null;
  };
  readonly projectRoot: string;
  readonly environment: string;
  readonly mode: string;
  readonly browser: string;
  readonly status: ExecutionStatus;
  readonly classificationRule: string;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly startedAt: string | null;
  readonly completedAt: string | null;
  readonly durationMs: number | null;
  readonly failureCode: string | null;
  readonly output: {
    readonly standardOutputBytes: number | null;
    readonly standardErrorBytes: number | null;
    readonly truncated: boolean;
  };
}

/** `name` or `name:channel`, used by both projections so the spelling cannot drift. */
function formatBrowser(browser: BrowserIdentity): string {
  return browser.channel === null
    ? browser.name
    : `${browser.name}:${browser.channel}`;
}

/** How the process ended, stated as a fact and never inferred. */
function describeProcessEnding(process: ExecutionProcessFacts): string {
  if (process.signal !== null) return `signal ${process.signal}`;
  if (process.exitCode === null) return "no exit code";
  return `exit ${process.exitCode}`;
}

/** Compact duration for humans: 850ms, 42s, 2m05s. */
function formatMilliseconds(milliseconds: number): string {
  if (milliseconds < 1_000) return `${milliseconds}ms`;

  const totalSeconds = Math.round(milliseconds / 1_000);
  if (totalSeconds < 60) return `${totalSeconds}s`;

  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/**
 * Projects an attempt for storage or tabular display.
 *
 * Every value here is already validated or already safe — a status, a number, an
 * identifier — so nothing is copied from captured output.
 */
export function toExecutionSummary(
  attempt: ExecutionAttempt,
): ExecutionSummary {
  return {
    contractVersion: attempt.contractVersion,
    executionId: attempt.executionId,
    parentExecutionId: attempt.lineage.parentExecutionId,
    attempt: attempt.lineage.attempt,
    framework: {
      name: attempt.framework.name,
      version: attempt.framework.version,
    },
    projectRoot: attempt.projectRoot,
    environment: attempt.environment.id,
    mode: attempt.mode,
    browser: formatBrowser(attempt.browser),
    status: attempt.status,
    classificationRule: attempt.classification.rule,
    exitCode: attempt.process.exitCode,
    signal: attempt.process.signal,
    startedAt: attempt.lifecycle.startedAt,
    completedAt: attempt.lifecycle.completedAt,
    durationMs: attempt.lifecycle.durationMs,
    failureCode: attempt.failure === null ? null : attempt.failure.code,
    output: {
      standardOutputBytes: attempt.output.standardOutput?.bytes ?? null,
      standardErrorBytes: attempt.output.standardError?.bytes ?? null,
      truncated:
        (attempt.output.standardOutput?.truncated ?? false) ||
        (attempt.output.standardError?.truncated ?? false),
    },
  };
}

/**
 * A one-line, safe description for logs.
 *
 * Assembled from the status, the browser, the environment, how the process ended and a
 * duration — never from output text and never from a report excerpt, so it can be
 * emitted at any log level without a redaction pass.
 *
 * Example:
 * `run 4f2a9c1e · errored · headless · chrome:canary · staging · signal SIGKILL · 15m00s`
 */
export function describeExecutionAttempt(attempt: ExecutionAttempt): string {
  const duration =
    attempt.lifecycle.durationMs === null
      ? "duration unknown"
      : formatMilliseconds(attempt.lifecycle.durationMs);

  return [
    `run ${attempt.executionId}`,
    attempt.status,
    attempt.mode,
    formatBrowser(attempt.browser),
    attempt.environment.id,
    describeProcessEnding(attempt.process),
    duration,
  ].join(" · ");
}

/* -------------------------------------------------------------------------- */
/* Outcomes and issues                                                         */
/* -------------------------------------------------------------------------- */

export type ExecutionAttemptOutcome =
  | { readonly ok: true; readonly attempt: ExecutionAttempt }
  | { readonly ok: false; readonly issues: readonly ExecutionAttemptIssue[] };

/**
 * Every reason an assembled attempt can be refused.
 *
 * These identify defects in the layer that supplied the observation, not problems with
 * the user's input, which is why a violation is refused instead of stored: an incoherent
 * row poisons reporting long after the run has been forgotten.
 */
export type ExecutionAttemptIssueCode =
  | "execution-id-invalid"
  | "parent-execution-self-reference"
  | "lineage-attempt-invalid"
  | "lineage-parent-missing"
  | "lineage-parent-unexpected"
  | "framework-name-invalid"
  | "framework-version-invalid"
  | "framework-verdict-invalid"
  | "project-root-invalid"
  | "environment-id-invalid"
  | "environment-base-url-has-credentials"
  | "mode-invalid"
  | "timestamp-invalid"
  | "timestamp-order"
  | "duration-negative"
  | "duration-missing"
  | "duration-unexpected"
  | "exit-code-not-integer"
  | "exit-code-out-of-range"
  | "exit-code-and-signal"
  | "signal-invalid"
  | "status-shape-mismatch"
  | "classification-mismatch"
  | "failure-presence-mismatch"
  | "output-reference-invalid"
  | "contract-version-unsupported";

/**
 * A single refusal.
 *
 * `path` uses dotted and indexed notation ("lineage.parentExecutionId", "output.digest")
 * so the message points at the exact field that is inconsistent. Messages are built from
 * constants and field names only — never from a stored value.
 */
export interface ExecutionAttemptIssue {
  readonly code: ExecutionAttemptIssueCode;
  readonly path: string;
  readonly message: string;
}
