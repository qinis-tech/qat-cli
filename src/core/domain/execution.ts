/**
 * Execution contracts.
 *
 * The vocabulary every layer shares. Nothing here knows about Cypress, so a second
 * framework can produce the same shapes without the reporting layer noticing.
 *
 * Types and constants only: no behaviour, and no imports beyond the domain itself.
 */
import type { EvidenceReference } from "./evidence.js";
import type { EnvironmentId, ExecutionId, IsoTimestamp } from "./primitives.js";
import type { ResolvedSecrets } from "./secret-values.js";

// Identifier and timestamp aliases live in ./primitives.js, so that no domain module
// has to import another merely to name a value. Their documentation is there, and they
// are NOT re-exported from this file: `index.ts` exports ./primitives.js directly, and a
// second home for the same name is an ambiguity error at the barrel.

/**
 * How a run ended.
 *
 * `Errored` is deliberately distinct from `Failed`, and the distinction is load bearing:
 * a failed run means the tests executed and some disagreed with reality, while an errored
 * run means they never executed at all. They map to different exit codes, and conflating
 * them produces a signal nobody can trust.
 *
 * `Cancelled` is distinct again: the run was stopped on purpose, by a caller or an
 * operator. Reporting that as `errored` would send someone looking for a fault that does
 * not exist.
 */
export const ExecutionStatus = {
  Succeeded: "succeeded",
  Failed: "failed",
  Errored: "errored",
  Cancelled: "cancelled",
} as const;

export type ExecutionStatus =
  (typeof ExecutionStatus)[keyof typeof ExecutionStatus];

/**
 * Every status, in the order a report should present them.
 *
 * Ordered as a decision rather than as declaration order: suite verdicts first, then the
 * two outcomes in which no verdict exists, from the intentional one to the unexplained
 * one. That is the order a reader scans a run history in.
 *
 * Exported for the same reasons as `EXECUTION_MODES` below: guards, help text and
 * table-driven tests consume this list instead of restating its members, and a status
 * added to `ExecutionStatus` without being added here is caught by a test that compares
 * the two lengths.
 */
export const EXECUTION_STATUSES = [
  ExecutionStatus.Succeeded,
  ExecutionStatus.Failed,
  ExecutionStatus.Cancelled,
  ExecutionStatus.Errored,
] as const satisfies readonly ExecutionStatus[];

/** How a single test ended. */
export const TestStatus = {
  Passed: "passed",
  Failed: "failed",
  Pending: "pending",
  Skipped: "skipped",
} as const;

export type TestStatus = (typeof TestStatus)[keyof typeof TestStatus];

/**
 * Headless or interactive.
 *
 * A closed set rather than a boolean: interactive mode is a development affordance that
 * must never be reachable from CI, and naming the states makes that explicit at every
 * call site rather than implicit in a `false`.
 *
 * The framework's own spelling for interactive mode (`--headed`, a windowed browser) is
 * an adapter concern: this vocabulary names the intent, not the flag.
 */
export const ExecutionMode = {
  Headless: "headless",
  Interactive: "interactive",
} as const;

export type ExecutionMode = (typeof ExecutionMode)[keyof typeof ExecutionMode];

/**
 * Every mode, in the order help text should present them.
 *
 * Derived from the constant rather than from `Object.keys`, so the order is a decision
 * instead of an accident of declaration order. Validation and help text share this list;
 * a mode added to `ExecutionMode` without being added here is caught by a test that
 * compares both lengths.
 */
export const EXECUTION_MODES = [
  ExecutionMode.Headless,
  ExecutionMode.Interactive,
] as const satisfies readonly ExecutionMode[];

/**
 * What to run.
 *
 * A discriminated union rather than `{ suite?: string; spec?: string }`, so an exhaustive
 * `switch` catches a new selection kind at compile time instead of silently matching no
 * branch and running nothing.
 *
 * `specs` exists because a selection may name several specifications in one run – the
 * formats a command line can carry are not limited to one. It is a separate member rather
 * than `specPattern` widened to an array, so a consumer that only handles single
 * selections fails to compile instead of quietly running the first entry.
 */
export type SpecSelection =
  | { readonly kind: "all" }
  | { readonly kind: "suite"; readonly suite: string }
  | { readonly kind: "spec"; readonly specPattern: string }
  | { readonly kind: "specs"; readonly specPatterns: readonly string[] };

/**
 * Knobs that affect how a run executes, independent of what it executes.
 *
 * Nothing framework-specific appears here. Where a framework needs a flag, a configuration
 * file path or an approved argument list, that belongs to the adapter's own validated
 * input: pushing `--reporter` or a `cypress.config.ts` path into the shared vocabulary
 * would make every future adapter read a Cypress-shaped type.
 */
export interface ExecutionOptions {
  /** Wall-clock limit for the whole run, including adapter startup. */
  readonly timeoutMs: number;
  /** Retries per test before a failure is final. */
  readonly retries: number;
  /**
   * Capture screenshots and video.
   *
   * Off by default: artefacts are large, and on a failing run they may capture production
   * data. Opting in should be a visible decision rather than an inherited default.
   */
  readonly collectEvidence: boolean;
  /**
   * Report every failure rather than stopping at the first.
   *
   * Optional so an existing caller keeps compiling; absence means the execution layer
   * applies its documented default, which is to keep going and report everything found.
   */
  readonly failFast?: boolean;
  /**
   * How long to wait between asking the framework to stop and forcing it to stop.
   *
   * Part of the request rather than of the process adapter's constants, because "nine
   * hundred seconds, then ten seconds of grace" is one budget with two halves, and a
   * caller that shortens one usually wants to shorten both.
   */
  readonly terminationGraceMs?: number;
}

/* -------------------------------------------------------------------------- */
/* The environment a run targets                                               */
/* -------------------------------------------------------------------------- */

/**
 * Which level supplied the target a run addresses.
 *
 * Carried because "why is it talking to staging?" is the first question asked when a run
 * looks wrong, and the answer is not derivable after the fact: the profile value, an
 * exported variable and a flag all produce the same string.
 */
export const BaseUrlSource = {
  /** An explicit command-line override. */
  Flag: "flag",
  /** An approved environment variable. */
  Environment: "environment",
  /** The selected environment profile. */
  Configuration: "configuration",
  /** Nothing supplied one. */
  None: "none",
} as const;

export type BaseUrlSource = (typeof BaseUrlSource)[keyof typeof BaseUrlSource];

/**
 * What the selected environment resolves to: values, not identity.
 *
 * ## Why the name is not here
 *
 * `ExecutionRequest.environment` already carries it. A second field holding the same
 * string is two places to read one fact, and the failure mode is silent: a run recorded
 * under `staging` whose target came from `production` looks entirely ordinary in a report.
 * Identity is a primitive on the request; values are this object; neither repeats the
 * other.
 *
 * ## Why this is separate from `ExecutionRequest.environment` at all
 *
 * Because naming a run and resolving its target are different acts with different costs.
 * A caller can mint an execution id and log "starting run 4f2a against staging" before any
 * secret has been looked up — and must be able to, because resolution can fail. Folding
 * identity into the resolution would make a secret lookup a precondition for naming a run,
 * and the log line that would have explained the failure could not be written.
 */
export interface ResolvedExecutionEnvironment {
  /** The target this run addresses, after every approved source has been consulted. */
  readonly baseUrl?: string;
  /** Which level supplied `baseUrl`; `none` when nothing did. */
  readonly baseUrlSource: BaseUrlSource;
  /**
   * Non-sensitive variables, exactly as the profile wrote them.
   *
   * Passed through untouched. Nothing here infers that a value "looks like a path" and
   * rewrites it: a variable is opaque text handed to the framework, and a heuristic that
   * rewrote some of them would break the one it guessed wrong about, silently.
   */
  readonly variables: Readonly<Record<string, string>>;
  /**
   * Resolved secret values, in a container that redacts itself when serialised or
   * inspected.
   *
   * The framework adapter reads them; every other consumer receives `[redacted]`, which is
   * what makes it safe for this object to sit on a request that ends up in a log line.
   */
  readonly secrets: ResolvedSecrets;
}

/**
 * A request to execute tests.
 *
 * `executionId` is supplied by the caller rather than generated here, so the value that
 * appears in logs, result files and artefact paths is decided in exactly one place and
 * can be correlated before the run starts.
 */
export interface ExecutionRequest {
  readonly executionId: ExecutionId;
  /**
   * Which environment this run is recorded against.
   *
   * An identifier, not a resolution. It is what appears in storage, in artefact paths and
   * in every log line, and it is known before anything about the environment has been
   * resolved.
   */
  readonly environment: EnvironmentId;
  /**
   * What that environment resolves to, when a profile was selected.
   *
   * Omitted when the project declares no environments and none was required — a run
   * against the framework's own ambient configuration. Optional rather than nullable so a
   * caller that has nothing to add says nothing, and a consumer that needs a target treats
   * absence as a refusal rather than as an empty one.
   */
  readonly resolvedEnvironment?: ResolvedExecutionEnvironment;
  readonly specSelection: SpecSelection;
  readonly mode: ExecutionMode;
  readonly options: ExecutionOptions;
  /** Browser name where the framework supports choosing one. Omitted means the framework default. */
  readonly browser?: string;
  /** Cooperative cancellation. Optional, so a caller without one needs no ceremony. */
  readonly signal?: AbortSignal;
}

export interface TestFailure {
  readonly message: string;
  /**
   * First line of the framework stack only, where one exists.
   *
   * Deliberately not the full trace. Traces are large, they are already captured in
   * evidence, and embedding them makes every result file expensive to store and to read
   * for the one field anybody actually needs.
   */
  readonly detail?: string;
}

export interface TestResult {
  /** Path relative to the project root, so a result stays portable across machines. */
  readonly specPath: string;
  readonly title: string;
  /** Full title including describe blocks, used to disambiguate identical test names. */
  readonly fullTitle: string;
  readonly status: TestStatus;
  readonly durationMs: number;
  /** Attempts made, including the successful one. `1` means it passed first time. */
  readonly attempts: number;
  readonly failure?: TestFailure;
}

/**
 * Counts derived from `ExecutionResult.tests`.
 *
 * Invariant: `total === passed + failed + pending + skipped`. Stored rather than computed
 * on access because every consumer needs it, and recomputing invites each one to get it
 * slightly wrong in a different way.
 */
export interface ExecutionTotals {
  readonly total: number;
  readonly passed: number;
  readonly failed: number;
  readonly pending: number;
  readonly skipped: number;
}

/**
 * Why a run did not produce a trustworthy verdict.
 *
 * `code` is a plain string, not an application error code, so the domain depends on
 * nothing. Mapping an error onto this shape happens where the error is raised, not where
 * the result is defined.
 */
export interface ExecutionErrorInfo {
  readonly code: string;
  readonly message: string;
}

/**
 * Version of the result shape.
 *
 * Persisted results outlive the code that wrote them, so a reader must be able to
 * recognise a shape it does not understand. Bump this whenever a field changes meaning,
 * and read it before trusting anything else in the record.
 *
 * Adding `resolvedEnvironment` to the *request* did not bump this: a request is live code
 * and is never persisted, and a stored result still records the environment as an
 * identifier. A secret value belongs in a child process's environment, never in a result
 * file, so the result shape is unchanged by design rather than by omission.
 *
 * Note that this is not the only version in play. The execution layer's in-memory attempt
 * record and its history projection carry their own version, because they describe
 * different shapes with different lifetimes. A change to how an attempt is explained must
 * not force a migration of stored result files, and vice versa.
 */
export const EXECUTION_RESULT_SCHEMA_VERSION = 1;

/**
 * The record of one completed execution.
 *
 * This is the boundary between execution and everything downstream: reporting,
 * persistence and diagnostics consume this and nothing else. A consumer that needs to
 * import the execution layer to understand a result has found a gap in this type, not a
 * reason to add the import.
 */
export interface ExecutionResult {
  readonly schemaVersion: typeof EXECUTION_RESULT_SCHEMA_VERSION;
  readonly executionId: ExecutionId;
  readonly status: ExecutionStatus;
  /**
   * When the run started.
   *
   * Required, including for a run that never started. In that case both this and
   * `completedAt` record the instant the attempt was abandoned, `durationMs` is `0`, and
   * `error.code` explains that nothing ran. The alternative — nullable timestamps — would
   * make every duration aggregate, sort and window query handle a case that only occurs
   * when a run fails before it begins.
   */
  readonly startedAt: IsoTimestamp;
  /** When the caller stopped waiting. For a timed-out run this is the deadline, not the exit. */
  readonly completedAt: IsoTimestamp;
  /**
   * Measured on a monotonic clock, not derived from the two timestamps above.
   *
   * A wall clock can step when the host synchronises time or resumes from suspend, so
   * subtracting the timestamps can produce a negative or wildly wrong duration. `0` is a
   * real value, meaning the run was too short to measure — it is not a placeholder.
   */
  readonly durationMs: number;
  /**
   * The environment identifier, not its resolution.
   *
   * A stored record must be readable years later, by code whose profile schema has moved
   * on. The identifier survives that; a resolved target would not, and a resolved secret
   * must never be written down at all.
   */
  readonly environment: EnvironmentId;
  /** Absolute, resolved once at discovery so nothing downstream re-derives it. */
  readonly projectRoot: string;
  /**
   * Framework identifier, kept as a plain string rather than the `Framework` union.
   *
   * A stored result may be read by a future version whose union has gained or lost a
   * member. A closed union here would make an old record unreadable — or worse, make a
   * reader reject a record that is perfectly valid. Primitives in persisted data,
   * unions in live code.
   */
  readonly framework: string;
  /**
   * Framework version, or the sentinel `"unknown"` when it could not be read.
   *
   * Required and non-null so every stored record has a comparable value. The in-memory
   * attempt keeps `null` instead, because "we could not read it" and "it is version
   * unknown" are different facts and only the first is actionable at run time.
   */
  readonly frameworkVersion: string;
  readonly tests: readonly TestResult[];
  readonly totals: ExecutionTotals;
  readonly evidence: readonly EvidenceReference[];
  /**
   * Present exactly when no trustworthy verdict was obtained: `errored` or `cancelled`.
   *
   * Absent for `succeeded` and `failed`, whose outcome is the suite's own and whose detail
   * belongs in `tests`. A cancelled run carries one because "stopped before finishing" is
   * an execution outcome, not a test result, and a reader should not have to infer it from
   * the status alone to explain a report.
   */
  readonly error?: ExecutionErrorInfo;
}
