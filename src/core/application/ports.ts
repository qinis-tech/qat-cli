/**
 * Ports: what the application needs from the outside world, expressed as types.
 *
 * Declared by the layer that consumes them, implemented by the layer that can supply them. The direction is the
 * point — the application never names an implementation, so any implementation can be replaced, including by a
 * fake in a test.
 *
 * Every member here is an interface. The application layer contains no logic in this file, and no implementation
 * may appear in it, or the dependency rule that justifies the whole arrangement collapses.
 *
 * Error contract, uniform across every port: a port **rejects** with an `ApplicationError` when a condition
 * prevents it from doing its job, and **resolves** otherwise. Returning `undefined` means "not found", which is not
 * an error. Nothing here throws a bare `string` or a framework-specific error object.
 *
 * The rule for *asynchrony* is that it follows from I/O, not from habit. A member is synchronous only when it
 * performs no I/O — in which case a promise would announce work that never happens, and every caller would begin
 * handling a failure that cannot occur. Six members qualify: `ConfigurationResolver.resolve` (a pure function of a
 * validated document and an absolute root), `RuntimeProbe.readNodeVersion` (a property read of a value already in
 * memory), `EnvironmentReader.probe` (a lookup in the in-memory map the runtime already maintains), `Clock.now` and
 * `Clock.monotonicMs` (property reads of counters the runtime maintains), and `IdGenerator.next`, which is a pure
 * call by definition. The first three are the ones that would otherwise be *tempted* into an async signature — each
 * looks as though it ought to touch the world — so their own documentation states the reasoning; the rest are
 * uncontroversial. Asynchrony is never dropped for convenience, and it is never added to make an interface look
 * uniform.
 *
 * Path convention: a **live request** carries absolute paths, resolved once at the composition boundary. **Stored
 * and returned data** carries paths relative to a declared root, so records stay portable. The asymmetry is
 * deliberate — absolute paths are convenient in flight and corrosive at rest. A *resolved configuration* is the one
 * value that is absolute on both sides of that line, because its whole purpose is to be a live request's output
 * location.
 *
 * ## Sibling modules
 *
 * A contract group large enough to have its own vocabulary lives in its own file in this directory and is imported
 * from here, rather than being inlined. Four do:
 *
 * - `./diagnostics.js` — a diagnosis has statuses, a code set and a finding shape.
 * - `./validation.js` — an assessment adds operations, readiness and a second code vocabulary.
 * - `./configuration.js` — a resolved configuration has paths, findings and two outcomes.
 * - `./initialisation.js` — creating a configuration has four outcomes, three of which are refusals.
 *
 * Inlining any of them would put four vocabularies in one namespace, and a reader checking "what can a finding
 * say" would find it a hundred lines below the interface that mentions it. The rule as this file grows is that a
 * group moves out when its *vocabulary* is independent, not when the file gets long.
 *
 * The machine-level ports below stay here for the opposite reason: each borrows nothing from another layer, not
 * even a domain type. Two of them define a small closed union of their own — `CommandOutcome` and
 * `EnvironmentPresence` — but a union declared here is this file's own vocabulary rather than a borrowed one, which
 * is what keeps a one-interface port from needing a sibling file to explain itself. The rule is about *where a name
 * comes from*, not about how many names there are.
 */

import type { VersionRequirement } from "../compatibility/index.js";
import type {
  ConfigurationInput,
  ConfigurationResult,
  EnvironmentId,
  EvidenceReference,
  EvidenceType,
  ExecutionId,
  ExecutionRequest,
  ExecutionResult,
  ExecutionStatus,
  ExecutionTotals,
  Framework,
  IsoTimestamp,
  ProjectInfo,
} from "../domain/index.js";

import type { CheckCategory, CheckSummary, DoctorReport } from "./checks.js";
import type { ConfigurationResolver } from "./configuration.js";
import type { ProjectDiagnosis } from "./diagnostics.js";
import type { InitialisationService } from "./initialisation.js";
import type { ProjectAssessment } from "./validation.js";

// ─────────────────────────────────────────────────────────────────────────────
// Discovery and configuration
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Where a project directory was taken from.
 *
 * Recorded because three inputs can produce the same failure and they have three different fixes: "not a
 * directory" without saying which one sends the reader looking in the wrong place.
 */
export const WorkingDirectorySource = {
  /** Named as a positional argument to the command. */
  Argument: "argument",
  /** Named by the global working-directory option. */
  Option: "option",
  /** Neither: the directory the process was started in. */
  Process: "process",
} as const;

export type WorkingDirectorySource =
  (typeof WorkingDirectorySource)[keyof typeof WorkingDirectorySource];

/** The two ways a command can be told which directory to work on. */
export interface WorkingDirectoryCandidates {
  readonly argument?: string | undefined;
  readonly option?: string | undefined;
}

export interface ResolvedWorkingDirectory {
  /** Absolute and normalised. Resolved once, passed to discovery, never re-derived downstream. */
  readonly directory: string;
  readonly source: WorkingDirectorySource;
}

/**
 * The project a command is working on, reached four ways.
 *
 * The members form a ladder of commitment, and reading them in this order is the intended use:
 *
 * | Member | Question | On a bad project |
 * | --- | --- | --- |
 * | `resolveWorkingDirectory` | Which directory? | Rejects — the input was wrong |
 * | `diagnose` | What is there, and what is wrong with it? | Never rejects; the problems are findings |
 * | `assess` | May I act on it, and for which operations? | Never rejects; the verdict is on the value |
 * | `discover` | Give me the project, or stop. | Rejects |
 *
 * The middle two exist because the outer two were not enough. A report cannot be built from a function that throws
 * on the condition it exists to describe, which is exactly when a report is most wanted; and a per-operation verdict
 * cannot be read from a function that answers for the project as a whole, because inspection and execution have
 * different answers.
 *
 * A command picks the lowest rung that answers its question. Anything that mutates the project should be reached
 * through `assess` and its gate rather than through `discover`, so the refusal names every condition that applies
 * rather than whichever check ran first.
 */
export interface ProjectDiscovery {
  /**
   * Decides which directory a command should look at, before any discovery happens.
   *
   * On this port rather than in the CLI because it answers a question about a project — which one are we on —
   * rather than about argument parsing. A command supplies the two values it knows about and receives one answer, so
   * no command re-implements the precedence.
   *
   * Checks existence and refuses anything that is not a directory, so an invalid input never reaches `diagnose`,
   * `assess` or `discover`.
   *
   * @throws {ApplicationError} when the chosen directory does not exist or is not a directory.
   */
  resolveWorkingDirectory(
    candidates: WorkingDirectoryCandidates,
  ): Promise<ResolvedWorkingDirectory>;

  /**
   * Reports what was found about the directory, including what is wrong with it, without throwing.
   *
   * Never raises for an unfavourable project. A missing configuration, an ambiguous one, an unusable format and an
   * unreadable manifest all come back as findings, because the caller asking this question is usually about to
   * display them.
   *
   * @param root Absolute path to the directory to inspect.
   * @throws {ApplicationError} only when something outside the project could not be read: a permission failure, an
   *   I/O error.
   */
  diagnose(root: string): Promise<ProjectDiagnosis>;

  /**
   * Decides whether the directory may be used for each operation.
   *
   * The same tree, the same evidence, a different question from `diagnose`: not *what did you find* but *may I act*.
   * Both arrive on one value, because the assessment embeds the diagnosis rather than summarising it — so the two
   * views cannot disagree about what was found.
   *
   * The verdict is read from the value, never from an exception. `isExecutable` and `readinessFor` are pure
   * functions over this result, and the per-operation detail — which findings block, which merely warn — is on the
   * gate. Deciding to refuse is the caller's job, which is what keeps a gating policy and a gating message in
   * different places.
   *
   * @param root Absolute path to the directory to inspect.
   * @throws {ApplicationError} only when something outside the project could not be read.
   */
  assess(root: string): Promise<ProjectAssessment>;

  /**
   * Establishes what the project is, once.
   *
   * The committed form: a project description, or the error that stopped it. Use `diagnose` to obtain the same
   * findings without an exception, and `assess` to obtain a per-operation verdict.
   *
   * @param root Absolute path to the directory to inspect.
   * @throws {ApplicationError} when the directory is not a project QAT can run: no project markers, no supported
   *   configuration, more than one configuration, a configuration in an unusable format, or no installed framework.
   */
  discover(root: string): Promise<ProjectInfo>;
}

export interface ConfigurationLoader {
  /**
   * Reads, validates and defaults the configuration.
   *
   * Returns a result rather than rejecting, because an invalid configuration is expected input, not an exceptional
   * condition. A caller reporting the problem needs every issue at once, not the first one to fail.
   */
  load(input: ConfigurationInput): Promise<ConfigurationResult>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Execution
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Boundary around one testing framework.
 *
 * Everything framework-specific lives behind this interface: process invocation, output parsing, version quirks,
 * option translation. Adding a second framework means adding an implementation, not editing this file or anything
 * that consumes it.
 */
export interface FrameworkAdapter {
  /** Which framework this adapter drives. Used to select it from discovery. */
  readonly framework: Framework;

  /**
   * Whether the framework can actually run here.
   *
   * Separate from discovery so that "the project declares Cypress" and "Cypress is installed and executable" stay
   * distinguishable. The first is a property of the project; the second is a property of the machine, and it is the
   * one that changes between a developer laptop and CI.
   *
   * A positive answer here is evidence that can be written back onto an assessment's `binaryAvailable`; the
   * validation layer reads an explicit `false` and never an absent answer, so a caller that has not asked this
   * question cannot accidentally block a run by omission.
   */
  available(project: ProjectInfo): Promise<boolean>;

  /**
   * Runs the request and returns a normalised result.
   *
   * Resolves for **both** outcomes: a run in which tests failed is a successful execution, and is reported through
   * `ExecutionResult.status` and `totals`. This is the distinction the whole error model rests on — a failing
   * assertion must never arrive here as a rejection.
   *
   * @throws {ApplicationError} only when the framework could not run at all.
   */
  execute(
    request: ExecutionRequest,
    project: ProjectInfo,
  ): Promise<ExecutionResult>;
}

/**
 * What the CLI is allowed to call.
 *
 * The application's public surface, and the reason `src/cli` needs no knowledge of adapters, repositories or
 * reports. Its input is what a command parsed; its output is the record that everything downstream consumes.
 */
export interface ExecutionService {
  /**
   * Resolves a request against the project, drives the adapter, records the result and returns it.
   *
   * @throws {ApplicationError} for any expected failure: discovery, configuration, framework unavailability,
   *   storage.
   */
  run(
    request: ExecutionRequest,
    project: ProjectInfo,
  ): Promise<ExecutionResult>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Evidence
// ─────────────────────────────────────────────────────────────────────────────

/**
 * An artefact the collector found on disk, before it was recorded.
 *
 * No `evidenceId` and no `createdAt`: both are assigned at recording time, so a caller cannot invent them and end up
 * with two references that disagree.
 */
export interface EvidenceCandidate {
  readonly type: EvidenceType;
  /** Path relative to the evidence directory. The collector knows the root; callers do not. */
  readonly relativePath: string;
  readonly mediaType?: string;
  readonly sizeBytes?: number;
}

/**
 * Recording artefacts for a run.
 *
 * Kept separate from `ExecutionRepository` so a run can be recorded without collecting evidence, and evidence can be
 * collected without persisting a result.
 */
export interface EvidenceStore {
  record(
    executionId: ExecutionId,
    candidates: readonly EvidenceCandidate[],
  ): Promise<readonly EvidenceReference[]>;
  list(executionId: ExecutionId): Promise<readonly EvidenceReference[]>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Storage
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Status of a *stored* execution.
 *
 * The domain's `ExecutionStatus` describes how a run ended, so it has no member for a run that has not. Storage needs
 * one: a row is created when a run starts and updated when it finishes, which is what makes "a run that began and
 * whose process died" discoverable afterwards. Adding `running` to the domain union would put a state into the result
 * schema that a result can never legitimately have.
 */
export type ExecutionRecordStatus = ExecutionStatus | "running";

/**
 * The metadata QAT retains about one execution.
 *
 * Metadata only. Test-level results live in the result document on disk and are never duplicated here: duplicating
 * them would create two copies of the same fact that can disagree, and the database exists to answer "which runs
 * happened" rather than "what did each test do".
 */
export interface ExecutionRecord {
  readonly executionId: ExecutionId;
  /** Absolute, and the key history is grouped by. */
  readonly projectRoot: string;
  readonly environment: EnvironmentId;
  readonly framework: string;
  readonly frameworkVersion: string;
  readonly status: ExecutionRecordStatus;
  readonly startedAt: IsoTimestamp;
  readonly completedAt?: IsoTimestamp;
  readonly durationMs?: number;
  readonly totals?: ExecutionTotals;
  /** Path to the result document, relative to the project root. Absent when none was written. */
  readonly resultPath?: string;
  /** How many artefacts were recorded. Not their paths: those live in the result document. */
  readonly evidenceCount: number;
}

/**
 * The only mutation permitted after creation.
 *
 * A stored execution is append-then-complete. Nothing else about it changes, which removes a whole category of
 * question — "which version of this record is the real one" — before it can be asked.
 */
export interface ExecutionCompletion {
  readonly status: ExecutionStatus;
  readonly completedAt: IsoTimestamp;
  readonly durationMs: number;
  readonly totals: ExecutionTotals;
  readonly resultPath?: string;
  readonly evidenceCount?: number;
}

/**
 * Query for a history listing.
 *
 * An object rather than positional arguments so filters can be added without changing every call site, which is the
 * cheapest kind of extensibility available.
 */
export interface ExecutionQuery {
  readonly limit: number;
  /** Restrict to one project. Omitted means every project in this database. */
  readonly projectRoot?: string;
  readonly environment?: EnvironmentId;
}

/** A row in an execution list. Deliberately smaller than a full record. */
export interface ExecutionSummary {
  readonly executionId: ExecutionId;
  readonly startedAt: IsoTimestamp;
  readonly status: ExecutionRecordStatus;
  readonly environment: EnvironmentId;
  readonly total: number;
  readonly failed: number;
}

/**
 * Persistence of execution metadata.
 *
 * The interface names no storage technology and must not. An implementation may be SQLite, an in-memory map or a
 * JSON file, and no caller may be able to tell — which is what keeps the application unaware that a database exists
 * and lets every test run without one.
 *
 * Every method is atomic: either the whole effect is applied or none of it is. A caller never sees a half-written
 * record.
 *
 * `findById` returns `undefined` for an unknown identifier. A missing record is an ordinary answer to an ordinary
 * question, not a failure. `complete` on an unknown identifier **is** a failure, because it means the store lost
 * something a caller had just written.
 */
export interface ExecutionRepository {
  /** @throws {ApplicationError} when a record with this identifier already exists. */
  create(record: ExecutionRecord): Promise<void>;

  /**
   * Records how a run ended.
   *
   * @throws {ApplicationError} when the record does not exist, or has already been completed — both indicate a
   *   second writer or a retry defect, and silently overwriting would hide it.
   */
  complete(
    executionId: ExecutionId,
    completion: ExecutionCompletion,
  ): Promise<void>;

  findById(executionId: ExecutionId): Promise<ExecutionRecord | undefined>;

  /** Newest first, ordered by `startedAt` then `executionId` so the order is total. */
  list(query: ExecutionQuery): Promise<readonly ExecutionSummary[]>;

  /**
   * Releases whatever the implementation holds.
   *
   * Part of the contract rather than an implementation detail, because a database connection is a resource and a
   * caller that never closes one leaks it. Called once by whoever constructed the implementation — the composition
   * root, and nobody else.
   *
   * Must be safe to call more than once: shutdown is reached from a signal handler and from a normal exit, and
   * neither can be relied on to be the only path.
   */
  close(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Reporting
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Output formats.
 *
 * Lives here rather than in the domain because a format is how a result is *presented*, not what a result *is*.
 * Adding a format is an application concern and must not force a domain change.
 */
export const ReportFormat = {
  Html: "html",
  Json: "json",
  JUnit: "junit",
} as const;

export type ReportFormat = (typeof ReportFormat)[keyof typeof ReportFormat];

export interface ReportRequest {
  /** A completed result. Reporting never reaches back into execution to fill a gap. */
  readonly execution: ExecutionResult;
  readonly format: ReportFormat;
  /**
   * Absolute output directory.
   *
   * Absolute because this is a live request, resolved once by the caller from the project root and the configured
   * output directory. Stored artefacts are relative; in-flight requests are absolute.
   */
  readonly outputDirectory: string;
}

export interface ReportArtifact {
  readonly format: ReportFormat;
  /** Path relative to `ReportRequest.outputDirectory`, so the artefact stays portable. */
  readonly relativePath: string;
  readonly sizeBytes: number;
}

/**
 * Generation of one report format.
 *
 * One generator per format, selected by `format`. A single generator switching on the format would accumulate every
 * format's concerns in one file and make adding a format a change to code that already works.
 */
export interface ReportGenerator {
  readonly format: ReportFormat;
  /** @throws {ApplicationError} when the report could not be written. */
  generate(request: ReportRequest): Promise<ReportArtifact>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Runtime environment
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Reading the identity of the runtime that is executing QAT.
 *
 * One question, one answer: which version is running us. Deliberately narrow — a probe that also reported platform,
 * architecture and executable path would force every implementation and every fake to supply four facts in order to
 * answer one, and would blur the only fact a compatibility decision depends on. If a second question is ever needed,
 * it belongs on a second port, not on a wider version of this one.
 *
 * The port exists at all because the application layer must not reach for `process`. Detection belongs to the machine
 * (`core/environment`), comparison belongs to `core/compatibility`, and the diagnostic that consumes the answer must
 * be constructible without either — which is what makes the whole supported/unsupported boundary matrix testable
 * with literals instead of real interpreters.
 *
 * ## Synchronous, on purpose
 *
 * The answer is already in memory: the running interpreter's version is a property read, with no file to open and no
 * process to wait for. A promise here would announce I/O that does not happen, and every caller would begin handling
 * a failure that cannot occur — the same argument that makes `ConfigurationResolver.resolve` synchronous. An
 * implementation that genuinely needed I/O would need a different port; "make it async in case" is how an interface
 * loses the ability to say what it does.
 *
 * ## Answer contract
 *
 * - **Returns** the version exactly as the host reports it (e.g. `20.11.1`), unparsed and unnormalised. Parsing and
 *   ordering are one decision made in one place; a probe that normalised would be a second opinion about what a
 *   version looks like, and the two would eventually disagree.
 * - **Returns `undefined`** when the host reports no version at all. That is "not found", not a failure. The caller
 *   turns it into an indeterminate compatibility result, which is reported — and never counted as a pass.
 * - **Throws** `ApplicationError` only when the probe cannot answer at all. A port that threw for an absent version
 *   would make an ordinary environmental condition look like a defect, and the diagnostic that exists to explain the
 *   environment would be the thing that crashes.
 *
 * `undefined` rather than an empty string because absence and malformation are different findings with different
 * messages: "no version was reported" describes the environment, while "reported something unreadable" describes a
 * value worth quoting back to the user.
 */
export interface RuntimeProbe {
  readNodeVersion(): string | undefined;
}

/**
 * Whether a variable in the host environment is usable — and never what it contains.
 *
 * The narrowest port in this file, and the narrowness is the security property. A `readVariable(name): string |
 * undefined` would be marginally easier to call and would put every credential QAT can see one `console.log` away
 * from a bug report. An enum with no value member makes that failure impossible to write rather than merely
 * discouraged, which is the difference between a code review and a guarantee.
 *
 * ## Three states, not two
 *
 * `Unset` and `Blank` are different facts and produce different messages. A deployment that sets `API_URL=` to
 * disable a feature is not one that never mentions it; and content of spaces fails authentication exactly like a
 * missing value while looking present to the common `source[name] !== undefined` check. Collapsing the two sends the
 * reader to fix the wrong thing, which is precisely the mistake this port exists to prevent.
 *
 * `Blank` therefore covers the empty string *and* whitespace-only content. This is a diagnostic judgement, not a
 * value transformation: a caller that needs the literal value must not use this port at all, because there is
 * nothing here to return.
 *
 * ## No `Unknown`
 *
 * This port either looks and finds a state, or the machine refuses to answer and it rejects. A "could not look"
 * member would invite callers to treat an unanswered question as an answer — the single most expensive habit a
 * diagnostic can acquire. The checks layer does carry a fourth state for that case, and it is added where the source
 * can genuinely be unavailable — at the composition boundary — rather than invented here.
 *
 * ## Synchronous, on purpose
 *
 * `process.env` is an in-memory map the runtime already maintains. A lookup opens no file, waits for no process and
 * reads no variable that is not already present. A promise here would announce I/O that does not happen and make
 * every caller handle a failure that cannot occur — the same argument that makes `RuntimeProbe.readNodeVersion`
 * synchronous, and the one most likely to be undone by someone who sees `process` and reaches for `async`.
 *
 * ## Answer contract
 *
 * - **Returns** `Set`, `Blank` or `Unset`. There is no `undefined` result: absence is a state, not a missing answer,
 *   and a port that returned both would force every caller to distinguish two spellings of the same fact.
 * - **Throws** only for a name that could never be a variable — empty, or containing `=` or a control character. That
 *   is a programming error in the caller rather than a condition of the environment, and it surfaces as the
 *   `TypeError` the environment module already raises. Never for absence, and never for junk *values*: a variable set
 *   to rubbish is `Set`, and judging the rubbish is the caller's business.
 *
 * ## What an implementation must not do
 *
 * - **Never read a child process.** `printenv`, `env` or a shell is a hidden second execution inside a read-only
 *   diagnostic, and it answers a different question than the one asked.
 * - **Never load a file.** A `.env` reader here would silently make the check's answer depend on a file the project
 *   can change, while the run that follows uses only the process environment. Two sources, one truth, and the
 *   mismatch appears weeks later.
 * - **Never log.** There is no value to log, and a port that started logging names would put the one thing it
 *   promises never to hold straight into a diagnostic log.
 */
export const EnvironmentPresence = {
  /** Set to something usable. */
  Set: "set",
  /** Set to empty or whitespace-only content. */
  Blank: "blank",
  /** Not set at all. */
  Unset: "unset",
} as const;

export type EnvironmentPresence =
  (typeof EnvironmentPresence)[keyof typeof EnvironmentPresence];

export interface EnvironmentReader {
  probe(name: string): EnvironmentPresence;
}

// ─────────────────────────────────────────────────────────────────────────────
// Machine tooling
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Outcome of running one command.
 *
 * Why an outcome value and not "resolve or throw": a non-zero exit status is the *most common* result of running a
 * tool and is information about the environment, not a defect in QAT. Modelling it as an exception would force every
 * caller into a `try` that immediately swallows it, and the distinction between "exited with a status" and "could
 * not start at all" would be lost in the process.
 *
 * `stderr` is captured alongside `stdout` on both the exited and timed-out cases, because the actionable line of a
 * failed tool almost always lands on stderr. A runner that dropped it would leave every caller unable to quote the
 * reason — and the alternative, re-running the command to see the message, is exactly the kind of hidden second
 * execution a read-only diagnostic must never contain.
 *
 * `durationMs` is reported by the runner rather than measured by the caller. Three separate health checks want to
 * record what a bounded probe cost, and a caller that timed itself would be reading the clock outside the `Clock`
 * port — in a layer that has been careful not to. It is also the more accurate number: the runner knows when the
 * process actually started, not when the caller asked for it.
 *
 * `failed` carries no `durationMs` because no process existed to time. That asymmetry is deliberate: a uniform field
 * would have to be invented as `0`, and a zero meaning "not measurable" is indistinguishable from a zero meaning
 * "instant".
 *
 * The shape mirrors what the process layer already produces, so binding one to the other is a structural match
 * rather than an adapter with a mapping table. Any tool-specific probe shape elsewhere — a framework's binary check,
 * a package-manager probe, a configuration loader — should be deleted in favour of this one, since this is the layer
 * that owns the machine-level vocabulary.
 */
export type CommandOutcome =
  | {
      readonly status: "exited";
      readonly exitCode: number;
      /** Captured output, already truncated by the runner to the requested budget. */
      readonly stdout: string;
      /** Captured error output, already truncated by the runner to the same budget. */
      readonly stderr: string;
      /** Wall-clock cost of the invocation, including process start-up. */
      readonly durationMs: number;
    }
  | {
      readonly status: "timed-out";
      readonly stdout: string;
      readonly stderr: string;
      /** Time actually spent before the runner killed the process — close to `timeoutMs`. */
      readonly durationMs: number;
    }
  | { readonly status: "failed"; readonly reason: string };

/**
 * The bounds a command runs under, and where it runs.
 *
 * A named type rather than an inline object, because two of these fields are a *contract* — a timeout and an output
 * cap are required, never optional — and a contract restated at every call site and in every fake is a contract that
 * drifts. Naming it also gives a future member one place to be added.
 *
 * This bounds **one child process**. The diagnostic engine's bounds are a different thing with a different lifetime
 * — see `ExecutionLimits` below — and the two are deliberately separate types so that a caller cannot pass a process
 * timeout where a run budget was expected.
 *
 * `env` holds overrides merged over the inherited environment, not a replacement for it. Two reasons it exists at
 * all:
 *
 * - a tool may legitimately read values the project depends on, so stripping the environment would change the very
 *   answer the check is trying to observe;
 * - colour control is a *capture* concern. `NO_COLOR` belongs to whoever reads the output, and asking every caller to
 *   post-process escape sequences — instead of not emitting them — is how the same sanitising code ends up in three
 *   modules.
 *
 * Implementations must never log it: an environment is where credentials live, and a runner that echoed its own
 * invocation would put them into a diagnostic log.
 */
export interface CommandLimits {
  readonly timeoutMs: number;
  readonly maxOutputBytes: number;
  /** Absolute when supplied; the process directory otherwise. */
  readonly cwd?: string;
  /** Overrides merged over the inherited environment. Never logged. */
  readonly env?: Readonly<Record<string, string | undefined>>;
}

/**
 * Runs an external command, shell-free and bounded.
 *
 * Two constraints are part of the contract rather than an implementation detail, because violating either turns a
 * read-only diagnostic into an execution surface:
 *
 * - **No shell.** Arguments are passed as an array, so a path containing `;` or `&` cannot become a command. An
 *   implementation must never enable a shell, which is why there is no option to ask for one.
 * - **Bounded.** A timeout and an output cap are required, not optional. An unresponsive binary must not be able to
 *   make a health check appear frozen.
 *
 * `cwd` exists because some tools resolve their own configuration from the working directory — a framework verified
 * for a project must be verified *in* that project. Absolute when supplied; the process directory otherwise. It
 * changes where a command looks, never what it may modify: nothing in this port writes.
 *
 * Asynchronous because it is I/O in the strongest sense: it waits for another process.
 */
export interface CommandRunner {
  run(
    command: string,
    args: readonly string[],
    limits: CommandLimits,
  ): Promise<CommandOutcome>;
}

/**
 * Finding an executable on the user's PATH.
 *
 * One question — "is this command available, and where" — and no vocabulary beyond `string`. Kept this narrow so the
 * project layer can compose it into a package-manager-shaped port while this file stays free of any project
 * vocabulary; the same reasoning that keeps `RuntimeProbe` down to a single member.
 *
 * ## Resolution rules the contract requires
 *
 * - **PATH only.** An implementation must never search a project-local binary directory such as `node_modules/.bin`:
 *   it is writable by any dependency install, so resolving a tool from there would run project-controlled code merely
 *   to learn its name.
 * - **Empty and relative PATH segments are refused.** An empty segment means "the current directory", the classic way
 *   an unrelated file gets executed because someone happened to be standing in the wrong folder.
 *
 * Returns `undefined` when the command is not found, which is an ordinary answer. It throws only when PATH itself
 * could not be inspected — a condition the caller cannot fix and should not report as "not installed".
 *
 * Asynchronous because it stats the filesystem.
 */
export interface ExecutableLocator {
  locateExecutable(command: string): Promise<string | undefined>;
}

/**
 * What is actually at a path, described without following it.
 *
 * Everything here is `lstat` semantics: whether something *is* a link is a fact a caller needs before deciding
 * whether following it is safe.
 */
export interface FileEntryInspection {
  readonly isFile: boolean;
  readonly isDirectory: boolean;
  /** True for the entry itself; following it is `resolveRealPath`'s job, and a separate decision. */
  readonly isSymbolicLink: boolean;
  /** Size in bytes. Absent when the entry is not a regular file. */
  readonly sizeBytes?: number;
}

/**
 * Inspecting the filesystem, read-only.
 *
 * One question — "what is actually at this path" — plus the follow-ups a health check genuinely needs: where a
 * symlink really leads, the first bytes of a file, and whether a directory can be enumerated at all.
 *
 * ## Why a port, and why it is here
 *
 * The configuration checks must judge a file the project controls: is it there, is it a file, can it be read, what
 * does it point at, is it text. All of that is I/O, so it cannot live in a check; and the application layer is
 * forbidden from importing `core/filesystem` for the same reason it may not import `core/logging` — that is an
 * implementation. Without this port the project layer grows its own three-method interface, which is precisely the
 * duplication the `CommandOutcome` doc calls out one section above.
 *
 * ## Read-only by construction
 *
 * There is no write member, and no option that would enable one. That is not a convention to be respected but a
 * property of the type: a diagnostic built on this port cannot modify the project it is diagnosing, whatever a future
 * contributor intends. A workflow that must write uses a different, narrower port that names the write — `WriteProbe`
 * below is the one the output checks use, and it is deliberately a separate interface rather than an optional member
 * here.
 *
 * ## Error contract, as it applies here
 *
 * - **Resolves** normally for a path that exists, whatever it is — file, directory, symlink.
 * - **Resolves `undefined`** for a path that does not exist, or whose symlink leads nowhere. Absence is an ordinary
 *   answer and the caller is expected to report it as one; throwing would make "no configuration file" look like a
 *   defect in QAT.
 * - **Rejects** with `ApplicationError` only when the path exists but cannot be inspected: permission denied, an I/O
 *   error, a link cycle. Those are distinct from absence because the caller's message is distinct — "not allowed to
 *   read this" is a different sentence from "there is nothing here".
 *
 * `readPrefix` returns `Uint8Array` rather than `Buffer` so no runtime-specific type reaches a caller: the application
 * layer has no business knowing which runtime supplied the bytes, and a fake can produce them from a string literal.
 */
export interface FileInspector {
  /**
   * Describes the entry at `path` without following a symlink.
   *
   * `lstat` semantics rather than `stat`: whether something *is* a link is a fact a caller needs before deciding
   * whether following it is safe.
   */
  inspect(path: string): Promise<FileEntryInspection | undefined>;

  /**
   * The path a symlink ultimately points at, normalised and absolute.
   *
   * Exposed rather than folded into `inspect` because the two are separate decisions with a security boundary between
   * them: describing a link and trusting its destination are not the same act, and a caller must be able to refuse
   * the second while still performing the first.
   */
  resolveRealPath(path: string): Promise<string>;

  /**
   * At most `maxBytes` from the start of the file.
   *
   * Bounded by the caller rather than by the file, because "how much am I willing to read" is a policy decision
   * belonging to the check, not to the machine. Returns fewer bytes at end of file; returns no bytes for an empty
   * file.
   */
  readPrefix(path: string, maxBytes: number): Promise<Uint8Array>;

  /**
   * Whether the directory's entries can be read.
   *
   * A stat cannot answer this. `inspect` succeeds on a directory whose mode is `0o333`, and an output location QAT can
   * create files in but cannot enumerate is not usable: the run writes a report and nothing can ever find it again.
   * Without this member the project layer grows its own one-method port for it, which is the duplication
   * `CommandOutcome`'s documentation warns about.
   *
   * Read-only, so it belongs on this interface rather than beside the write probe below — the boundary this file draws
   * is between reading and writing, not between files and directories.
   *
   * Resolves `false` for a path that cannot be listed for any reason, including one that is not a directory at all.
   * Callers that need to distinguish those two ask `inspect` first, which is where the distinction already lives.
   */
  canList(path: string): Promise<boolean>;
}

/**
 * The outcome of proving that a directory can be written to.
 *
 * A value rather than "resolve or throw", for the same reason as `CommandOutcome`: a directory that refuses a write is
 * the *most useful* thing a health check can discover, and modelling it as an exception would force every caller into
 * a `try` that immediately converts it back into data.
 *
 * The discriminant is named `outcome` rather than `status` so that binding this port to
 * `core/filesystem/write-probe.ts` is a structural match instead of an adapter with a mapping table — the same
 * argument `CommandOutcome` makes for mirroring the process layer's own shape.
 *
 * `left-behind` is a first-class member, not a failure path. If QAT created a file and could not remove it, that fact
 * has to reach a user with the exact path: silently leaking a file into somebody's repository is worse than any
 * message this port could produce.
 *
 * `attempts` is reported because a collision means the first name was already taken, which is itself a fact worth
 * surfacing — a directory where three random names are occupied is not behaving, and a caller cannot infer that from
 * the outcome alone.
 */
export type WriteProbeOutcome =
  | { readonly outcome: "writable"; readonly attempts: number }
  | {
      readonly outcome: "not-writable";
      /** The errno that refused the write: `EACCES`, `EROFS`, `ENOSPC`, `EDQUOT`, `ETIMEDOUT`. */
      readonly errno: string;
      readonly attempts: number;
    }
  | {
      readonly outcome: "left-behind";
      /** Absolute, because the user has to delete it. */
      readonly path: string;
      /** A closed vocabulary from the implementing module: an errno, or `unlink-not-effective`. */
      readonly reason: string;
    }
  | { readonly outcome: "name-collision"; readonly attempts: number };

/**
 * Proving that a directory can be written to, by writing to it once.
 *
 * ## Why a write port exists in a file that prizes read-only ports
 *
 * `FileInspector` states that it has no write member "not as a convention but as a property of the type". That remains
 * true of it. This port is the deliberate, separately named exception, and the distinction is the point: a check built
 * on `FileInspector` cannot modify anything, and a check that needs to prove writability has to ask for this
 * capability by name — which is visible in a diff in a way that a `writeFile` buried in an implementation would not
 * be.
 *
 * The capability is also far narrower than it sounds. It creates exactly one file, with a random name, never at a path
 * that already exists, containing nothing, and removes it before returning. It cannot produce a report, an evidence
 * file, a directory, or a file whose name the caller chose.
 *
 * ## Why inference was rejected
 *
 * Every cheap answer is confidently wrong on exactly the filesystems where the answer matters. Permission bits
 * describe a mode, not an outcome. `access(…, W_OK)` asks the kernel on behalf of the real uid, and reports "yes"
 * under ACLs that deny, on read-only mounts, and when a quota is already exceeded. The only honest test is a write,
 * which is why this port exists rather than a `canWrite` predicate hanging off `FileInspector`.
 *
 * ## Requirements an implementation must meet
 *
 * - **Exclusive creation.** `O_CREAT | O_EXCL` semantics (`wx`), so an existing file can never be truncated by a
 *   probe. A "does it exist?" pre-check is not a substitute — it races.
 * - **Random, recognisable name.** The name must be unpredictable and match the pattern the implementing module
 *   exports, so a leftover can be identified later and cannot collide.
 * - **Bounded.** A small fixed payload, an owner-only mode, and a deadline. An unresponsive network mount must not be
 *   able to make a health check appear frozen.
 * - **Removal verified.** Deleting the file and *checking* it is gone, not assuming the unlink took effect. A silently
 *   ignored unlink is precisely the failure that matters.
 * - **Leftovers reported, never swallowed.** A file that survives cleanup comes back as `left-behind`, with its path.
 * - **Never a directory.** Creating directories is execution's job. "Could this be created?" is answered by probing
 *   the nearest existing ancestor.
 *
 * ## What an implementation must not do
 *
 * - Never write more than the fixed payload, and never content supplied by a caller.
 * - Never `chmod`, `chown` or otherwise change permissions on anything.
 * - Never remove a path it did not create. A tracked path whose identity no longer matches is reported, not deleted.
 * - Never log the directory's contents or the process environment.
 *
 * ## Asynchronous, because it waits for a disk
 *
 * The one port in this file where the async signature is uncontroversial: it opens, writes, flushes and deletes, each
 * of which may block on a network filesystem for as long as the mount is unhappy.
 *
 * `undefined` is not an outcome here. "I could not establish writability" is represented by `not-writable` with
 * `ETIMEDOUT` rather than by absence, because a caller that received `undefined` would have to invent a severity for
 * it, and the checks layer already decides that from a named reason.
 */
export interface WriteProbe {
  /**
   * Attempts a single probe write in `directory`.
   *
   * @param directory Absolute path. A live request, resolved once at the composition boundary — path convention as
   *   stated at the top of this file.
   * @throws {ApplicationError} only when the probe could not be attempted at all: a deadline configured as zero or
   *   negative, an argument that is not an absolute path. A refusal by the filesystem is an outcome, not a throw.
   */
  probe(directory: string): Promise<WriteProbeOutcome>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Cross-cutting capabilities
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Context attached to a log entry.
 *
 * Values are `unknown` because the logger decides how to serialise and redact, and a port that pre-shaped them would
 * move that decision into every caller.
 */
export type LogContext = Readonly<Record<string, unknown>>;

/**
 * Structured logging.
 *
 * Six levels rather than four. `trace` exists for diagnosing the logger itself and should almost never be used in
 * application code; `fatal` exists because a process about to exit has no second chance to report why.
 *
 * A port rather than an import, because the application layer is forbidden from importing `core/logging` — that is an
 * implementation.
 */
export interface Logger {
  trace(message: string, context?: LogContext): void;
  debug(message: string, context?: LogContext): void;
  info(message: string, context?: LogContext): void;
  warn(message: string, context?: LogContext): void;
  error(message: string, context?: LogContext): void;
  fatal(message: string, context?: LogContext): void;
}

/**
 * Time, in the two forms a caller actually needs.
 *
 * One member was not enough, and the reason is a defect rather than tidiness: a `Date` is wall-clock, and wall-clock
 * can move backwards. A duration computed by subtracting two of them can come out negative, and a budget derived from
 * one can expire early or never — both of which end up in values that are stored, sorted and compared across runs.
 *
 * Splitting the two keeps each honest:
 *
 * - `now()` is an instant a human reads or a record stores. It is allowed to jump.
 * - `monotonicMs()` is a reading used only for subtraction. It never decreases, and no caller may treat its origin as
 *   a point in time.
 *
 * A fake supplies both, and they are independent: a test that wants an exact duration advances the monotonic reading
 * alone, and a test that wants an exact timestamp fixes the date alone. That separation is what lets a rendered report
 * be asserted byte for byte while still proving the timing behaviour.
 *
 * `now()` returns a `Date` rather than the domain's `IsoTimestamp` deliberately: this is a machine-level port, and the
 * file's own rule is that machine ports borrow no domain type. Formatting happens once, at the boundary that writes a
 * timestamp into a record, so there is exactly one place that decides what an ISO timestamp looks like.
 *
 * Both members are synchronous because both read a value the runtime already maintains.
 */
export interface Clock {
  /** Wall-clock instant, for anything a human reads or a record stores. */
  now(): Date;

  /**
   * Milliseconds from an arbitrary, unchanging origin. Non-decreasing.
   *
   * Implementations use a monotonic source — `performance.now()` or `process.hrtime.bigint()` — and never
   * `Date.now()`. That is the entire point of the member: it is the only reading a duration or a run budget may be
   * derived from.
   */
  monotonicMs(): number;
}

/**
 * Identifier generation.
 *
 * Same reasoning as `Clock`, plus one more: a deterministic generator makes result files diffable between runs, which
 * is what makes a golden-file test possible at all.
 */
export interface IdGenerator {
  next(): string;
}

// ─────────────────────────────────────────────────────────────────────────────
// The assembled application
// ─────────────────────────────────────────────────────────────────────────────

/**
 * What a command handler receives.
 *
 * A contract, not the assembled object. It lives here rather than beside the composition root so the CLI can depend on
 * what it is given without depending on what assembles it — which is the whole reason the assembly was separated from
 * the entry point.
 *
 * `logger` is the port, not the concrete logger service: a handler reports, it does not derive correlated children.
 * Anything that needs a run-scoped logger receives one as a parameter later.
 *
 * Six of these members are *evidence*, not services: `runtime`, `nodeRequirement`, `environment`, `executables`,
 * `files` and `writeProbe`. They are exposed because the health checks consume gathered facts rather than
 * dependencies, and the gatherer is a command-level workflow — so the halves of each question have to be reachable
 * from outside without any command resolving them for itself. None is a second source: all come from the assembly,
 * once.
 */
export interface Application {
  readonly logger: Logger;
  readonly repository: ExecutionRepository;
  readonly discovery: ProjectDiscovery;

  /**
   * Reads the running interpreter.
   *
   * Here rather than inside the discovery port because it answers a question about the *machine*, not about the
   * project: `discover`, `diagnose` and `assess` all describe a directory, and a runtime version describes the process
   * asking about it. Folding it in would make "what is this project" and "what am I running on" arrive as one answer
   * that a caller has to take apart.
   *
   * Returning the port rather than a version string is the same choice made elsewhere in this file: the gatherer
   * pairs this with `nodeRequirement`, and a bare string would lose the `undefined` case that means "no version was
   * reported".
   */
  readonly runtime: RuntimeProbe;

  /**
   * The Node.js range this build declares, read once from its own manifest.
   *
   * A value, not a resolver: a second read would be a second answer, and a report that quoted one range while
   * comparing against another would be wrong in the one place it must not be.
   *
   * `range` is carried **verbatim**, including when it is empty. An installation that declares nothing must be
   * reported as declaring nothing; correcting it here — with a default, or by omitting the member — would replace a
   * visible warning with a silent assumption.
   *
   * Deliberately not the type a check consumes. The range reaches a check through the runtime facts the gatherer
   * builds, so no checks-layer type appears in this file: a port may say what a caller can ask for, never how a
   * particular consumer shapes the answer.
   *
   * The type is `VersionRequirement`, which is wider than this member's name suggests and deliberately so: one shape
   * serves the runtime QAT requires, a framework's advisory bound and a package-manager pin, so the seam that carries
   * a declared range needs no second vocabulary when the third is added. The member keeps its own name because the
   * assembly reads exactly one such value today; a second would be a second member, not a wider type.
   */
  readonly nodeRequirement: VersionRequirement;

  /**
   * Judges whether a host environment variable is usable, without reading it.
   *
   * A machine fact like `runtime` and `executables`, exposed for the same reason: the environment profile check is a
   * command-level workflow that decides *which* variables to ask about from project evidence — the selected profile's
   * declared references — and then asks this port. Keeping that decision outside and the lookup here is what lets the
   * project layer own its vocabulary (profiles, references, approval rules) while this file stays free of it.
   *
   * Deliberately the primitive port rather than a profile-shaped one, and deliberately value-free. A wider interface
   * here would drag project vocabulary into `core`; a value accessor would let a diagnostic hold a credential it has
   * no use for. The whole reason the environment check can promise never to print a secret is that nothing in its
   * dependency graph can obtain one.
   *
   * The checks layer's port carries a fourth state, `unknown`, for a source that could not be consulted. That state is
   * added at the composition boundary — where the possibility genuinely exists — rather than here, so this port keeps
   * saying exactly what the machine can answer:
   *
   *     probe: (name) => { try { return reader.probe(name); } catch { return "unknown"; } }
   */
  readonly environment: EnvironmentReader;

  /**
   * Resolves a tool's location on PATH, for the checks that must reason about installed tooling.
   *
   * A machine fact, like `runtime` — not a project fact, so it does not belong on `discovery`. Exposed rather than
   * consumed internally because the package-manager check is a command-level workflow: it decides *which* command to
   * look for from project evidence, then asks this port. Keeping the decision outside and the resolution here is what
   * lets the project layer own its vocabulary (`PackageManagerName`, lockfiles, markers) while this file stays free of
   * it, and what makes the whole detection matrix testable with a fake locator instead of a real PATH.
   *
   * Deliberately the primitive port and not a package-manager-shaped one: a wider interface here would drag project
   * vocabulary into `core` and invert the dependency direction the rest of this file exists to protect.
   */
  readonly executables: ExecutableLocator;

  /**
   * Reads what is on disk, read-only, for the checks that must judge a file the project controls.
   *
   * A machine fact like `runtime` and `executables`, exposed for the same reason: the configuration checks are a
   * command-level workflow that decides *what* to inspect from project evidence, then asks this port. Keeping the
   * decision outside and the inspection here is what lets the project layer own its vocabulary — configuration
   * filenames, size budgets, symlink containment — while this file stays free of it.
   *
   * Deliberately the primitive port rather than a configuration-shaped one, and deliberately without a write member. A
   * wider interface here would drag project vocabulary into `core`; a write member would let a diagnostic modify the
   * project it is diagnosing.
   */
  readonly files: FileInspector;

  /**
   * Proves that an output directory can be written to, by writing to it once.
   *
   * Exposed for the same reason as `runtime`, `executables` and `files`: the output checks are a command-level
   * workflow that decides *which* directories to examine from project evidence — the configured report and evidence
   * locations — and then asks this port. Keeping the decision outside is what lets the project layer own its
   * vocabulary (targets, reasons, severities) while this file stays free of it.
   *
   * Deliberately the primitive port rather than a directory-shaped one, and deliberately separate from `files`.
   * Merging them would hand every read-only check a write capability it never asked for; keeping them apart means the
   * one place that writes is visible in a dependency list.
   *
   * This is the only member of the application that writes anything without being asked to by a command. It is
   * bounded to one empty, randomly named, self-deleting file, and `left-behind` exists so that even its own debris is
   * reported rather than assumed away.
   */
  readonly writeProbe: WriteProbe;

  /**
   * The configuration a project supplied, defaulted and anchored.
   *
   * Beside `discovery` rather than inside it, because the two answer different questions and fail in different ways.
   * Discovery reports what a project *is* and never rejects for an unfavourable project; resolution reports where that
   * project's output goes and returns findings, rather than throwing, for a path it refused.
   *
   * Deliberately not folded into `ConfigurationLoader`: that port answers "may I trust this file", and this one
   * answers "where does this file point". Merging them would force a caller that only wants to read a configuration to
   * acquire an opinion about the project root as well.
   *
   * One of the synchronous members in this file, for the reason given on the interface itself: resolution is a pure
   * function of a validated document and an absolute root, so a promise would advertise I/O that does not happen.
   */
  readonly configuration: ConfigurationResolver;

  /**
   * Creates a project's configuration.
   *
   * One operation, because there is one thing a caller can want. The nine steps a workflow needs — resolve, detect,
   * judge, check, generate, validate, write — are the implementation's business, and publishing them would let a
   * command run four of the nine and report a result that never happened.
   *
   * The only member of this interface that writes inside the project. It is create-only by contract: a refusal to
   * touch an existing file is not a policy a caller can opt out of, because the alternative is a command that can
   * destroy settings nobody asked it to change.
   *
   * Three outcomes are refusals and one is a creation, so the answer is a value rather than an exception — the same
   * rule as `diagnose`. The exception is a machine that could not answer: a permission failure, a full disk, a
   * filesystem that cannot create a file atomically.
   *
   * @throws {ApplicationError} only when the filesystem could not answer or refused to create the file.
   */
  readonly initialisation: InitialisationService;

  /**
   * Reports the project's health.
   *
   * Beside `discovery` rather than inside it: discovery describes a directory and never rejects for an unfavourable
   * project, while this runs the catalogue over gathered evidence and returns a verdict. Folding it in would make
   * `assess` a different question depending on who asked.
   */
  readonly doctor: DoctorService;

  /** Releases everything the application holds. Safe to call more than once. */
  dispose(): Promise<void>;
}

// ─────────────────────────────────────────────────────────────────────────────
// Diagnostics
// ─────────────────────────────────────────────────────────────────────────────

/**
 * The bounds a diagnostic run executes under.
 *
 * Distinct from `CommandLimits`, which bounds one child process. These bounds cover the *engine*: a per-check timeout,
 * per-category overrides for the checks that are slower by nature, and one wall-clock budget for the whole run.
 * Keeping them apart is what stops a caller handing a five-second process timeout to a run that legitimately needs ten
 * seconds.
 *
 * ## A value, not a policy module
 *
 * The shipped numbers live in the diagnostics policy module and are asserted there by a contract test. They are passed
 * in rather than read here for the reason that applies to every port in this file: the layer that consumes them must
 * not name the thing that supplies them. It also, usefully, makes the awkward branch cheap to test — a five-millisecond
 * budget with a check that never resolves exercises budget exhaustion in milliseconds instead of ten seconds.
 *
 * ## Field requirements are part of the contract
 *
 * All three are required. A default restated at every call site and in every fake is a default that eventually
 * disagrees with itself, and the disagreement lands in the one place it must not: how long a health check may take
 * before it is reported as unverified.
 *
 * `categoryTimeoutMs` is partial on purpose — a category that is not listed inherits `checkTimeoutMs`. Listing every
 * category to say "the default" would put the default in eight places.
 *
 * ## What exceeding a bound produces
 *
 * A skip, never silence. A check that overruns is reported as unable to evaluate within its bound, at the severity the
 * catalogue gives that reason; a run that exhausts its budget reports the checks it could not start the same way. A
 * report that quietly omitted what it ran out of time for would be indistinguishable from a clean one, which is the
 * failure this whole engine exists to prevent.
 *
 * Implementations must treat these as immutable for the duration of a run: a budget recomputed halfway through is not
 * a budget.
 */
export interface ExecutionLimits {
  /**
   * Millisecond bound applied to any check that does not declare one of its own.
   *
   * The floor under the whole catalogue: no single check may hold the run open for longer than this unless it says so
   * explicitly, which makes an accidental unbounded check a missing declaration rather than a hung terminal.
   */
  readonly checkTimeoutMs: number;

  /**
   * Per-category overrides.
   *
   * Categories differ by nature rather than by implementation: a filesystem stat and a subprocess probe do not deserve
   * the same ceiling, and averaging them produces a number that is too slow for one and too tight for the other.
   */
  readonly categoryTimeoutMs: Partial<Record<CheckCategory, number>>;

  /**
   * Wall-clock budget for the entire run.
   *
   * Shared, not per-check: checks run sequentially, so a per-check ceiling alone lets twenty slow checks add up to an
   * interminable command. Once the budget is gone the remaining checks are reported as not started, and the run still
   * returns a complete report — a diagnostic that gives up must say what it gave up on.
   *
   * Must be at least `checkTimeoutMs`, so that the budget can never make a single check unrunnable by construction. An
   * implementation that receives a smaller value should treat it as malformed rather than silently clamping it: a
   * configuration that cannot work should be visible.
   */
  readonly runBudgetMs: number;
}

export interface DoctorRunRequest {
  /** Absolute. Resolved once, at the composition boundary. */
  readonly root: string;
  /** Requested check categories. Empty means "no filter". */
  readonly categories: readonly CheckCategory[];
  /** Whether warnings are unacceptable for this run. */
  readonly strict: boolean;

  /**
   * Cancellation for this run.
   *
   * Cooperative by contract, and deliberately not a kill switch: the engine checks it between checks, finishes the one
   * in flight, and answers with everything it established. A run that discarded its findings on abort would throw away
   * the only useful part of an interrupted run — and an interruption is precisely when a reader most wants to know
   * what had been found so far.
   *
   * Optional, because the port is also reached by callers with no notion of cancellation — a test, an embedding, a
   * future non-interactive surface. Requiring one would force every such caller to construct an `AbortController`
   * purely to satisfy a signature, and a signal that can never be aborted is noise in a call site.
   *
   * Absent is not the same as ignored: an implementation must treat absence as "never aborted", not as "unknown
   * whether aborted".
   */
  readonly signal?: AbortSignal;
}

/**
 * The whole answer to one diagnostic run.
 *
 * The assessment travels with the report because it is both the evidence the catalogue read and the first thing a
 * reader sees; returning them separately would let a caller print one and act on the other.
 */
export interface DoctorRun {
  readonly assessment: ProjectAssessment;
  readonly report: DoctorReport;
  readonly summary: CheckSummary;
  /** True when the run should stop the caller, `strict` already applied. */
  readonly blocking: boolean;
}

/**
 * Runs the health catalogue against a project.
 *
 * One member, because the order of the steps is the implementation's business. The types it names are all
 * `core/application` vocabulary — `DoctorReport`, `CheckSummary`, `ProjectAssessment` — so this port adds no dependency
 * on the diagnostics layer to the interface every command depends on.
 *
 * ## It answers about a project; it does not fail about one
 *
 * A missing configuration, two competing ones, an uninstalled dependency, an unset variable: every one of those is a
 * condition the caller asked about, and comes back inside `report` and `blocking`. Rejecting for them would make the
 * diagnostic that exists to describe a broken project the one thing that cannot report on it.
 *
 * The boundary is mechanical, and it is the same line every port in this file draws: a rejection means *the machine
 * could not answer* — a directory that vanished mid-run, an unreadable descriptor, a store that refused a write.
 * Absence of a project fact is an answer; inability to look is a failure.
 *
 * ## `blocking` arrives decided
 *
 * Strict mode is a property of the run, so it is supplied in the request and applied before the value is returned. A
 * caller that re-derived it from `summary` would be a second implementation of the rule, and the two would disagree the
 * first time either changed. The caller's job is to print and to exit; not to recount.
 *
 * ## Bounds and cancellation come from different places
 *
 * The timeouts the engine applies come from assembly (`ExecutionLimits`), because they are a property of the build
 * rather than of a call. Cancellation comes from the request, because it is a property of *this* invocation. A caller
 * that wanted either to be an argument of `run` would be describing a process where two runs in one process could have
 * different budgets, which nothing needs and which the assembler could not express.
 */
export interface DoctorService {
  run(request: DoctorRunRequest): Promise<DoctorRun>;
}
