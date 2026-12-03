/**
 * The composition root.
 *
 * The only place in the program that names an implementation. Everything else declares what it needs and receives it,
 * which is what makes a service testable without a database, a terminal or a clock — and what makes this file the single
 * place to look when the question is "where does this come from".
 *
 * The shape it returns is declared in `core/application/ports`, not here: a command handler receives a contract, and
 * depending on the assembly's own type would make the CLI depend on what builds it.
 *
 * ## Why this is not in `src/cli`
 *
 * It was, in the architecture as first written: `src/cli/index.ts` was both the entry point and the assembler. Those are
 * different jobs. The entry point parses arguments, installs signal handlers and sets an exit code — all of which happens
 * on import, so any test that wanted to check the wiring would have launched the CLI. Assembly has no such side effects
 * and can be called freely.
 *
 * ## What is deliberately not constructed
 *
 * The process helpers are modules of functions with no state. Wrapping them in objects so that something can be
 * "constructed" would add a layer that exists only to be injected, and every caller would then need the wrapper instead
 * of the function. They are imported where they are used — including by the gatherer that runs a bounded loader probe.
 *
 * The same is true of the filesystem helpers a *workflow* uses: detection, the path resolver and the configuration
 * inspector all call stateless functions directly, and none of them needs an assembly decision.
 *
 * What *is* adapted here is only what a port's shape requires. The port has thirteen members; nine need an adaptation and
 * four need none, and those nine fall into four kinds:
 *
 * | Port member | Implementation | Adaptation |
 * | --- | --- | --- |
 * | `resolveWorkingDirectory(candidates)` | `resolveWorkingDirectory(candidates, processDirectory?)` | Narrowed — the second argument is a test seam |
 * | `diagnose(root)` | `diagnoseProject(root, options?)` | Narrowed — the search depth is a test seam |
 * | `assess(root)` | `assessProject(root, options?)`, then the resolved configuration | Narrowed *and* composed, behind a memo |
 * | `discover(root)` | `discoverProject({ cwd: root })` | Reshaped — the function takes options |
 * | `configuration.resolve(root, loaded)` | `resolveConfiguration({ loaded, projectRoot })` | Reshaped, and the result translated into the port's own vocabulary |
 * | `configuration.inspect(root)` | `inspectConfiguration(root, deps)`, then `toPortInspection` | **Composed and translated** — one memoised read, six states re-expressed in core's vocabulary |
 * | `initialisation.initialise(root)` | `createInitialisationService({ assess, readConfiguration, createFile })` | Composed — three existing operations, assigned directly |
 * | `environment.probe(name)` | `probeVariablePresence(name, source?)` | Narrowed — the second argument is a test seam, bound once so every probe in a run answers about the same environment |
 * | `runtime.readNodeVersion()` | `createProcessRuntime()` | **None** — the factory *is* the implementation |
 * | `executables.locateExecutable(command)` | `createPathLocator()` | **None** — the factory's method carries the port's name |
 * | `files.inspect` / `resolveRealPath` / `readPrefix` / `canList` | `createFileInspector()` | **None** — the methods are named exactly as the port names them |
 * | `writeProbe.probe(directory)` | `createWriteProbe(ledger)` | **None** — the factory's method carries the port's name, and its one collaborator is the ledger this file also owns |
 * | `doctor.run(request)` | `assess` + `gatherDoctorFacts` + `runChecks` + `summarise` + `deriveVerdict` | **Composed** — a workflow of six steps, exposed as one call |
 *
 * The rule worth keeping: **narrow a test seam, reshape an argument, translate a vocabulary, or compose a workflow —
 * and know which of them you are doing.** A member that needed none of them is assigned directly rather than wrapped for
 * symmetry, because an adapter with no translation in it is a second name for the same thing.
 *
 * `writeProbe` is the first member to need a *stateful* collaborator it does not own alone: the ledger is per-application
 * because two applications in one process must not sweep each other's in-flight probes. It is also the only member whose
 * `dispose` matters, which is why the teardown below sweeps it before the log buffer goes.
 *
 * ## Why the health checks are not assembled here
 *
 * The catalogue is static data — a keyed table of definitions, each a pure function of the evidence it declared a need for
 * — so there is nothing for a factory to build and nothing to inject. What assembly supplies is the *evidence*: the
 * running interpreter, the range this build declares, the host's environment, the tool locator, the file inspector, the
 * write probe and the configuration inspection. Injecting a requirement into a check would make every definition a
 * closure over policy, and then the same catalogue entry would behave differently depending on who constructed it.
 *
 * What *is* assembled is the run around them, and it is assembled here rather than in the command because a command may
 * not import the diagnostics layer at all. The `doctor` member below is that assembly: assess, gather, run, aggregate,
 * decide. Publishing those six steps as six ports would invite a caller to perform three of them and print a report
 * that never happened — the same argument `InitialisationService` makes for keeping nine steps behind one method.
 *
 * ## Why the fact sources are a named constant
 *
 * The gatherer's input is annotated rather than written inline at the call. An object literal passed directly is checked
 * against the parameter's type, and when that type cannot be resolved — a missing member, a broken import one layer down
 * — the failure surfaces at the *call site* as "an error typed value", which says nothing about which field is wrong.
 * Named and annotated, the same mistake is reported on the line that made it.
 *
 * ## Where the supported Node.js range comes from
 *
 * From the package's own declaration, read once, and exposed as a value. Nowhere else. The manifest's `engines.node` is
 * the single authority: it is the field a package manager already enforces on install, it travels with the published
 * artefact, and it is the one place a release changes when the supported runtime changes.
 *
 * Four consequences, all decisions rather than omissions:
 *
 * - Read from **this installation**, never from the working directory — `qat doctor` runs inside a user's project, so
 *   `cwd/package.json` is a stranger's manifest.
 * - A **missing** declaration does not throw and does not acquire a default: the requirement is built with an empty range
 *   and the check reports it, so a broken installation produces a warning rather than a crash.
 * - Resolved **once per process** and frozen by its builder, so two findings cannot disagree about "supported".
 * - **Not** pushed into the checks: the range reaches them through `RuntimeFacts.required`, so the value a check compares
 *   against is the value the guidance table quotes back.
 *
 * ## Where the execution bounds are *not* composed, yet
 *
 * The engine bounds one check and one run using constants that live inside `src/diagnostics`. This file deliberately has
 * no seam for them, because the seam would be a **policy** override rather than an infrastructure one — the same
 * category as `nodeRequirement`, and the same review flag — and it is only worth adding once two things exist:
 * `runChecks` accepting a bounds argument, and the policy module exporting the shipped defaults so a contract test can
 * pin them. Adding the option before either exists would produce a setting that is accepted and ignored, which reads as
 * wired and is not.
 *
 * When they do exist, the shape is already decided: one option here, validated at this boundary (a run budget below the
 * per-check timeout describes a configuration in which no check can run at all), and passed through to the engine.
 *
 * ## Where time comes from
 *
 * A `Clock` with two readings, and the difference is the point: the wall clock is what a report prints, the monotonic
 * reading is what a duration or a budget is derived from. One clock rather than two sources keeps them consistent — a run
 * whose duration came from one machine and whose timestamp came from another would be a report that cannot be reproduced.
 *
 * The system implementation is four lines here rather than in `core/environment`, which is where it belongs and where it
 * should move as soon as that module exports a factory. Composition is the layer allowed to name an implementation, so
 * this is the least disruptive place for it to live in the meantime — and it is the only place it appears, which is what
 * makes the substitution below a single decision.
 *
 * ## Where the execution pipeline is composed, and why not yet
 *
 * The request builder and the attempt recorder both exist now, and neither appears in the construction sequence below.
 * The reason is no longer "the code is not written" — it is — but **where the member that would hand them over has to be
 * declared**.
 *
 * `Application` lives in `core/application/ports`, deliberately: a command depends on the contract, not on the thing that
 * built it. Core may not import the execution module, so a member typed with `ExecutionRequestInput` or
 * `ExecutionRequestOutcome` cannot be declared there without either moving execution vocabulary into core or duplicating
 * it — and duplication is the one thing most of this file's length argues against.
 *
 * An earlier note here said the wiring would be one line. The wiring is one line. The *type* is the work, and the note
 * skipped it.
 *
 * ## What will cross, and why it needs no new vocabulary
 *
 * The **run workflow**, not the builder. `ExecutionRequest` and `ExecutionResult` are already core types, so this member
 * is expressible in core today, with no import from `../execution` and no second shape:
 *
 *     readonly execution: {
 *       run(request: ExecutionRequest, signal?: AbortSignal): Promise<ExecutionResult>;
 *     };
 *
 * The builder and the recorder stay inside the orchestrator behind that member: it takes the core request, builds the
 * Cypress-shaped request with the clock below, invokes the framework, observes the process and records the attempt. Four
 * steps, one member, one place to look — the same argument the `doctor` member makes for keeping six steps behind one
 * call.
 *
 * That is also why no seam is added for any of the four. `options.clock` is already the substitution point: the builder
 * reads `now()` once per build for the `requestedAt` an assertion pins. The recorder reads no clock at all — its timing
 * arrives inside the observation — so a test that wants a different record supplies a different observation, which is an
 * argument rather than a seam. The orchestrator itself is a workflow, and a workflow seam would let a test replace the
 * very thing it is meant to exercise.
 *
 * ## The alternative, considered and rejected
 *
 * Widening `Application` in `src/app/contracts.ts` — an intersection with the builder's return type — would let the CLI
 * hold the builder today. It was rejected because it makes every command import the execution module's shapes in order
 * to render a line of output, which is exactly the coupling the doctor's assembly exists to avoid. If it is ever taken,
 * it belongs in one place and with one comment:
 *
 *     // src/app/contracts.ts
 *     export type Application = CoreApplication & {
 *       readonly executionRequests: ReturnType<typeof createExecutionRequestBuilder>;
 *     };
 *
 * The price is visible in that line: the CLI's contract now names the assembly's module, and `Application` is no longer
 * declared where the comment above says it is.
 *
 * ## Where environment evidence comes from
 *
 * One machine fact — whether a variable the project's selected profile references is usable — and it arrives as an enum,
 * never as a value. Three consequences:
 *
 * - **The port has no value accessor.** Not as a convention but as a property of the type, so a diagnostic built on it
 *   cannot print a credential however it is written. That is the whole reason a `probe` exists here rather than callers
 *   indexing `process.env` themselves.
 * - **It is bound to the assembly's own environment source**, once. `createApplication` already receives that source so a
 *   test can supply a fake; constructing the reader per call would let two probes in one run answer about two different
 *   environments, and binding it here means a test that fakes the environment gets a consistent reader for free.
 * - **No child process and no file.** `printenv` would be a hidden second execution inside a read-only diagnostic, and a
 *   `.env` reader would make the answer depend on a file the project can change while the run that follows uses only the
 *   process environment. Two sources, one truth, and the mismatch appears weeks later.
 *
 * What this file does **not** compose is the environment *verdict* — which profile applies, whether it exists, whether the
 * schema accepted it. That depends on a command's own selection (such as `--env`) and on whether the command needs an
 * environment at all, neither of which the assembly knows. It is gathered by the command-level workflow from the inputs
 * exposed here, exactly as the runtime facts are.
 *
 * ## Where tooling evidence comes from
 *
 * One machine fact — where, if anywhere, a command lives. Three consequences: **PATH only** (a project-local directory is
 * writable by any install, so resolving a tool there would run project-controlled code to learn its name); the **check is
 * composed elsewhere** (which command to look for depends on project evidence); and **"is this file executable" is the
 * locator's rule**, supplied as its own default beside the tests that prove it.
 *
 * ## Where filesystem evidence comes from
 *
 * Read-only by construction: no write member exists, so a diagnostic built on it cannot modify the project it is
 * diagnosing. The one writer — `initialisation` — is deliberately a separate port, because a single object offering both
 * would make "which of these can change my repository" a question a reader has to answer from memory.
 *
 * ## Where writability evidence comes from
 *
 * The *one* member that writes without a command having asked it to: proving that an output directory can be written to
 * means writing to it, because every cheap alternative (mode bits, `access(…, W_OK)`) is confidently wrong under ACLs, on
 * read-only mounts and when a quota is already exhausted.
 *
 * The capability is bounded on three sides. **By the port**: `WriteProbe` has one method, takes one directory and cannot
 * create anything but its own probe file. **By the implementation**: `O_CREAT | O_EXCL`, an owner-only mode, a fixed
 * payload, a deadline, and a verified removal. **By the ledger**: every path the implementation creates is registered the
 * instant the file exists, so an aborted run still leaves cleanup machinery in possession of it — which is the reason a
 * ledger is constructed here rather than inside the probe factory, and the reason `dispose` sweeps it.
 *
 * Three consequences worth stating as decisions:
 *
 * - **The ledger outlives the probe call.** Its `onLeftover` is wired to the assembly's logger, so a file that survives
 *   cleanup reaches the reader at `error` level with the path they have to delete. That is the only place in this file
 *   where a runtime failure is reported rather than returned, and it is deliberate: by the time a leftover exists, the
 *   call that produced it has already returned a value the caller may be long past reading.
 * - **One ledger per application.** A module-level singleton would let two applications in one process sweep each other's
 *   in-flight probes, which turns a diagnostic into a race.
 * - **The sweep runs before the logger flushes.** A sweep that fails logs an error, and that log entry is the one thing
 *   telling the user about a file they now own — flushing first would drop it. For the same reason the flush sits in its
 *   own `finally`: a sweep that *throws* must not take the message down with it.
 *
 * ## Where the configuration verdict comes from
 *
 * The doctor asks two questions about QAT's own configuration — can it be read, and does it conform to a schema we
 * support — and they must be answered about the same bytes. So the pipeline is composed **once**, behind a facade that
 * returns a six-state verdict instead of throwing:
 *
 * - **One read per project root per run.** The memo caches the *promise*, not the result, so two callers starting at once
 *   share one read rather than racing to produce two. A *rejected* read is evicted rather than cached, for the reason the
 *   assessment memo also states: a filesystem that refused once may answer on a retry, and a memo that remembers a failure
 *   turns one bad moment into a permanently broken application.
 * - **The loader's failure vocabulary is translated, not re-derived.** `loadConfiguration` already knows *why* it failed —
 *   empty, malformed with a location, oversized, absent — so the adapter converts that into a
 *   `ConfigurationLoadFailure`, and the facade classifies a reason instead of inferring one.
 * - **The bundle is projected once, and this is the subtle one.** Loading hands over the document *plus* the provenance
 *   that proves it was loaded: a source path and a marker. The version gate and the schema judge the **document** and
 *   refuse the bundle — a schema handed `{ source, document }` reports every required field as missing, and a gate handed
 *   one reads `undefined` and skips itself. Both failures are silent, both produce a plausible-looking report, and the
 *   only defence is that the projection is a declared dependency `documentOf`) rather than an assumption about the
 *   loader's shape. It is supplied here because this is the only layer that knows the loader.
 * - **The locator is one name at one place.** `CONFIG_FILE_NAME`, imported rather than restated.
 * - **The states are re-expressed at the seam.** The facade speaks the configuration module's vocabulary — errno-style
 *   access codes, structured issue paths; core must not depend on that module. `toPortInspection` is the one function
 *   allowed to know both, and it is the price of the dependency direction paid once.
 * - **Absence stays absence.** An uninitialised project is a supported state, so `assess` attaches nothing. What changes
 *   is that a file which exists and is broken is now *distinguishable* from that state — the difference between "not
 *   configured" and "configured incorrectly".
 *
 * ## Where the verdict comes from
 *
 * From the execute gate, and this is worth reading as a decision rather than a detail. The gate is the only value that has
 * already reconciled the project's shape with the checks' outcomes, so it is the only complete answer to "may this run".
 * The verdict used to be computed a second time from the outcome list alone — a second opinion about half the evidence,
 * implemented twice with different rules — and the two disagreed whenever a blocking condition existed in the assessment
 * and not in an outcome. The guard that compares them turned that disagreement into an internal fault on four of thirteen
 * end-to-end cases.
 *
 * Now: one computation, one word, and a guard that catches a caller assigning it rather than deriving it.
 *
 * ## One seam per port, never one per object
 *
 * `executables` is the only test seam for tooling, `files` the only one for inspection, `environment` the only one for
 * host variables, `writeProbe` the only one for writability and `clock` the only one for time. An option for the
 * implementation as well would let a caller swap the factory *without* swapping the port, which is a configuration with
 * no meaning: the port is what the workflow asks, and the implementation is what it happens to have.
 */
import { join } from "node:path";
import { performance } from "node:perf_hooks";

import {
  CONFIG_FILE_NAME,
  ConfigurationLoadFailure,
  inspectConfiguration,
  resolveConfiguration,
  SUPPORTED_CONFIG_VERSION,
  type ConfigInspection,
  type InaccessibleConfig,
  type PathIssue,
  type SchemaInvalidConfig,
} from "../config/index.js";
import {
  ConfigurationLoad,
  loadConfiguration,
} from "../config/loader/index.js";
import {
  validateConfiguration,
  type ConfigurationDiagnostic,
} from "../config/validation/index.js";
import type { CheckOutcome } from "../core/application/checks.js";
import type {
  ConfigurationAccessCode,
  ConfigurationFinding,
  ConfigurationInspection,
  ConfigurationResolver,
} from "../core/application/configuration.js";
import type {
  Application,
  Clock,
  DoctorService,
  EnvironmentReader,
  ExecutableLocator,
  FileInspector,
  ProjectDiscovery,
  RuntimeProbe,
  WriteProbe,
} from "../core/application/ports.js";
// `QatOperation` is a value, not a type: the gate is a record keyed by it, and reading a gate by a string literal would
// keep compiling through a rename.
import {
  QatOperation,
  type ProjectAssessment,
} from "../core/application/validation.js";
// The widened name, because there is now only one. The runtime-era alias in `core/compatibility` survives only so that
// call sites in flight keep compiling; using it here would keep a second vocabulary alive in the one file whose job is to
// name things once.
import {
  qatRuntimeRequirement,
  type VersionRequirement,
} from "../core/compatibility/index.js";
import {
  createProcessRuntime,
  probeVariablePresence,
  type EnvironmentSource,
} from "../core/environment/index.js";
import { ErrorCode, InvalidArgumentError } from "../core/errors/index.js";
import {
  createFileInspector,
  createProbeLedger,
  createWriteProbe,
  writeNewFile,
} from "../core/filesystem/index.js";
import {
  createLogger,
  isLogLevel,
  LOG_LEVELS,
  resolveLogLevel,
  type LogLevel,
} from "../core/logging/index.js";
import type { CheckFacts } from "../diagnostics/checks/contracts.js";
import { runChecks } from "../diagnostics/checks/run.js";
import type {
  CheckClockPort,
  CheckLoggerPort,
} from "../diagnostics/engine/index.js";
import {
  gatherDoctorFacts,
  type DoctorFactSources,
} from "../diagnostics/gather.js";
import { summarise } from "../diagnostics/models/summarise.js";
import {
  assertVerdictConsistent,
  deriveVerdict,
} from "../diagnostics/models/verdict.js";
import { createInitialisationService } from "../init/index.js";
import { InMemoryExecutionRepository } from "../persistence/index.js";
import {
  assessProject,
  diagnoseProject,
  discoverProject,
  resolveWorkingDirectory,
} from "../project/index.js";
import { createPathLocator } from "../project/package-manager/index.js";
import { readOwnManifest } from "../shared/utils/package-manifest.js";

import type { ApplicationOptions } from "./contracts.js";

/**
 * What the loader hands back.
 *
 * Derived from the resolver that consumes it, because two things must be the *same type* rather than merely similar: the
 * facade's document parameter and the resolver's parameter. This is the **bundle** — the document plus the provenance
 * that proves it was loaded — and it is deliberately not the same thing as the document inside it.
 */
type LoadedDocument = Parameters<typeof resolveConfiguration>[0]["loaded"];

/** The resolved-configuration payload, derived the same way. */
type ResolvedConfiguration = Extract<
  ReturnType<typeof resolveConfiguration>,
  { ok: true }
>["resolved"];

/** The configuration shape the application port publishes, taken from the contract itself. */
type PortConfiguration = Extract<
  ReturnType<ConfigurationResolver["resolve"]>,
  { ok: true }
>["configuration"];

/**
 * The facade's access vocabulary, taken from the state that carries it.
 *
 * Derived rather than imported because `ConfigAccessCode` is not part of the published surface, and a permanent name for
 * a shape exactly one adapter reads is a name that has to be maintained for no consumer.
 */
type ConfigAccessCode = InaccessibleConfig["code"];

/**
 * The facade's issue shape, taken from the state that carries it.
 *
 * Same reasoning: `SchemaInvalidConfig["issues"][number]` cannot describe a different shape from the one the inspection
 * actually carries, because it is read off the inspection's own type.
 */
type ConfigIssue = SchemaInvalidConfig["issues"][number];

/**
 * The system clock.
 *
 * Module-level and frozen because it holds nothing: two readings of counters the runtime maintains. It lives here rather
 * than in `core/environment` only because that module does not export a factory yet; the moment it does, this constant
 * becomes an import and `createApplication` does not change.
 *
 * `monotonicMs` uses `performance.now()` and never `Date.now()`. That is the whole point of the second reading: a
 * wall-clock adjustment mid-run would otherwise produce a negative duration, or a budget that expires early or never.
 */
const SYSTEM_CLOCK: Clock = Object.freeze({
  now: () => new Date(),
  monotonicMs: () => performance.now(),
});

/**
 * Assembles an application.
 *
 * Synchronous on purpose: nothing here is awaited. A repository that opens a database file will make this asynchronous,
 * and the only caller is the entry point — one line to change.
 *
 * @throws {InvalidArgumentError} when the log level is not one of the known levels.
 */
export function createApplication(
  options: ApplicationOptions = {},
): Application {
  /**
   * The host's variables, as a value.
   *
   * Named `environmentSource` rather than `environment` because the *port* on the returned application is called
   * `environment`, and two things with that name at two levels — one a map of strings, one an enum-returning reader — is
   * precisely the ambiguity that makes a reader check the wrong layer. This is also the value the rest of the assembly
   * uses, so a test that supplies a fake environment supplies it exactly once.
   */
  const environmentSource = options.environment ?? process.env;

  const logger = createLogger({
    level: resolveLevel(options.logLevel, environmentSource),
    component: "qat",
    ...(options.logDestination === undefined
      ? {}
      : { destination: options.logDestination }),
  });

  const repository = options.repository ?? new InMemoryExecutionRepository();

  /**
   * Time, behind its port.
   *
   * One substitution point, which is what makes a duration assertion possible without sleeping: a test that supplies a
   * clock controls both the durations a report prints and the point at which the engine decides it has seen enough.
   */
  const clock: Clock = options.clock ?? SYSTEM_CLOCK;

  /**
   * The supported runtime range, read once from the package's own declaration.
   *
   * Frozen by its builder, and refusing to substitute a default for a missing field: an unknown policy must stay unknown
   * so a check can report it. Overridable so a test can drive the whole boundary matrix without editing `package.json`.
   */
  const nodeRequirement: VersionRequirement =
    options.nodeRequirement ?? qatRuntimeRequirement(readOwnManifest());

  /**
   * The running interpreter, behind its port.
   *
   * One property read, no child process: a spawn would report whichever `node` happened to be first on `PATH`, which is
   * not necessarily the binary executing this code.
   */
  const runtime: RuntimeProbe = options.runtime ?? createProcessRuntime();

  /**
   * Judging a host variable, behind its port.
   *
   * Constructed once around `environmentSource`, because the factory closes over it: per-call construction would let two
   * probes in one run answer about two different environments.
   *
   * There is deliberately no option to replace this reader. `options.environment` is the seam, and a fake source already
   * produces a fully working reader over itself — so a second seam would exist only to fake a failure the implementation
   * cannot produce. Reading a plain record does not throw, which is why `probeVariablePresence` has three results while
   * the port above it has four: `unknown` belongs to a source that might not be consultable, and this one always is.
   */
  const environment: EnvironmentReader = {
    probe: (name) => probeVariablePresence(name, environmentSource),
  };

  /**
   * Where a tool lives, behind its port. Constructed once, because the factory closes over the PATH value, the platform
   * and its filesystem probe — per-call construction would let two lookups in one run answer differently.
   */
  const executables: ExecutableLocator =
    options.executables ?? createPathLocator();

  /** What is on disk, behind its read-only port. */
  const files: FileInspector = options.files ?? createFileInspector();

  /**
   * Every probe file this application creates, tracked from the moment it exists.
   *
   * Per-application rather than a module singleton, because two applications in one process must not sweep each other's
   * in-flight probes — a shared ledger turns a diagnostic into a race. The `onLeftover` callback is the one place in this
   * file where a runtime failure is *logged* rather than returned, and it is deliberate: by the time a leftover exists,
   * the call that produced it has already returned a value the caller may be long past reading, so returning the fact has
   * nowhere to go. Logging it at `error` level, with the path the user has to delete, is the only surface that reaches
   * them.
   *
   * The default filesystem (the `undefined` argument) is the real one. Writing `undefined` here rather than importing
   * `defaultFileSystem` keeps that name inside `core/filesystem`, where it belongs: this file composes implementations, it
   * does not re-export them.
   */
  const probeLedger = createProbeLedger(undefined, (leftover) => {
    logger.error("A write probe file could not be removed.", {
      path: leftover.path,
      reason: leftover.reason,
      ...(leftover.errno === undefined ? {} : { errno: leftover.errno }),
    });
  });

  /**
   * Proving that an output directory can be written to.
   *
   * Assigned directly rather than wrapped: `createWriteProbe`'s `probe` already takes a directory first and returns the
   * port's four outcomes, because the port was shaped to match it — the same "no adaptation needed" position `runtime`,
   * `executables` and `files` occupy, and the reason no adapter appears in the table above for this member.
   *
   * The implementation's optional second argument is a per-call timeout. It is deliberately invisible here: the deadline
   * is a policy constant, not a decision a caller should make per probe, and a workflow that could pass `Infinity` would be
   * a workflow that could hang a diagnostic.
   */
  const writeProbe: WriteProbe =
    options.writeProbe ?? createWriteProbe(probeLedger);

  /**
   * One inspection per project root, for the lifetime of this application.
   *
   * The *promise* is cached rather than the eventual value: two callers starting at once share the same in-flight read
   * instead of racing to produce two. Typed in the port's vocabulary, because that is what a consumer sees.
   *
   * A rejected read is evicted, exactly as the assessment memo below evicts one. Two caches of the same shape that fail
   * differently is how one of them quietly becomes permanent — this one used to remember its failure for the life of the
   * process, so a single transient `EACCES` made every later `qat doctor` report that the configuration was unreadable.
   */
  const inspections = new Map<string, Promise<ConfigurationInspection>>();

  const configuration: ConfigurationResolver = {
    resolve: (projectRoot, loaded) => {
      // No assertion here: core's structural `LoadedConfigurationDocument` is assignable to the resolver's branded type,
      // so the two vocabularies meet without a cast. What keeps that safe is not the compiler but the marker —
      // `resolveConfiguration` checks it at runtime, so a hand-built look-alike is refused there, inside the stage that
      // needs the guarantee. Re-branding such a value to "make it valid" would make this factory a second place able to
      // declare a document loaded, which is exactly what the marker prevents.
      const resolution = resolveConfiguration({ loaded, projectRoot });

      if (!resolution.ok) {
        return { ok: false, findings: resolution.issues.map(toFinding) };
      }

      return {
        ok: true,
        configuration: toPortConfiguration(resolution.resolved),
        findings: resolution.issues.map(toFinding),
      };
    },

    inspect: (projectRoot) => {
      const cached = inspections.get(projectRoot);
      if (cached !== undefined) return cached;

      const pending = inspectConfiguration<
        LoadedDocument,
        ResolvedConfiguration
      >(projectRoot, {
        /**
         * Discovery for QAT's configuration is one name at the project root, with no ascent into a parent directory and
         * no second candidate list. That contract is `CONFIG_FILE_NAME`, imported rather than restated, so a locator here
         * is a join rather than a search — and it is synchronous, because a join does no I/O.
         */
        locator: {
          locate: (root) => ({ path: join(root, CONFIG_FILE_NAME) }),
        },

        /**
         * Translated: the loader returns an outcome union, not an exception; the facade classifies instead. Each member
         * becomes a `ConfigurationLoadFailure` so the reason the loader already knew survives the crossing.
         *
         * `value` is the **bundle** — `{ source, document }` — because that is what the resolver downstream requires and
         * because the facade must not learn the loader's field names. `documentOf` below is how the gate and the schema
         * get at the document inside it.
         */
        loader: {
          load: async (path) => {
            const outcome = await loadConfiguration(path);

            switch (outcome.kind) {
              case ConfigurationLoad.Loaded:
                return { value: outcome.config };

              case ConfigurationLoad.NotFound:
                throw new ConfigurationLoadFailure("ENOENT");

              case ConfigurationLoad.Empty:
                throw new ConfigurationLoadFailure("EMPTY");

              case ConfigurationLoad.TooLarge:
                throw new ConfigurationLoadFailure("TOO_LARGE");

              case ConfigurationLoad.Malformed:
                throw new ConfigurationLoadFailure(
                  "MALFORMED",
                  outcome.location.line,
                  outcome.location.column,
                );

              case ConfigurationLoad.Invalid:
                // Not reachable in practice: the facade validates after loading. Handled explicitly rather than
                // defaulted so a loader that ever validates early fails visibly here instead of masquerading as a syntax
                // error.
                throw new ConfigurationLoadFailure("MALFORMED");
            }
          },
        },

        /**
         * The projection, and the one line this assembly exists to get right.
         *
         * The version gate reads `version` off whatever this returns, and the schema parses it. Both judge a *document*;
         * the loader hands over a bundle. Handing the bundle to either is silent — the gate finds no version and skips
         * itself, the schema reports every required field as missing — so the projection is a declared dependency rather
         * than a habit, and it is supplied here because this is the only layer that knows the loader's shape.
         */
        documentOf: (loaded) => loaded.document,

        /**
         * Translated again, in the other direction: validation publishes a discriminated verdict, the facade speaks
         * `ConfigIssue`.
         *
         * The union is read rather than assumed. `ConfigurationValidation` is
         * `{ valid: true; config } | { valid: false; diagnostics }`, so reaching for `diagnostics` unconditionally does
         * not merely risk an undefined — it reads a field that the successful branch does not have. An accepted document
         * produces no issues, and an empty list is this port's way of saying so.
         *
         * The parameter is the *projected document*, not the bundle: the project above already unwrapped it, and
         * unwrapping twice would be a second place that knows what a bundle looks like.
         *
         * `config` on the successful branch is deliberately dropped. It is the schema-defaulted document, and resolution
         * applies the same defaults to the same input; carrying it through would mean the facade owning a
         * validated-and-resolved document, which is a larger change than this adapter should make.
         */
        verifier: {
          verify: (document) => {
            const result = validateConfiguration(document);

            if (result.valid) return { issues: [] };

            return { issues: result.diagnostics.map(toIssue) };
          },
        },

        /**
         * Reshaped, and reused: the same call the `resolve` member above makes, so a caller that inspects and a caller
         * that resolves cannot arrive at different anchors for the same file. The parameter is the **bundle**, which is
         * what the resolver is branded to accept — hence the name, because calling it `document` read as a mistake next
         * to the projection two members above.
         */
        resolver: {
          resolve: (loaded) => {
            const resolution = resolveConfiguration({ loaded, projectRoot });

            if (!resolution.ok) {
              // A failure here is an internal inconsistency, not a user condition: the document already passed
              // validation, so failing now is a defect in this program. Throwing keeps it visible rather than reporting
              // it as a schema problem nobody can fix.
              throw new Error(
                "Configuration resolved after validation failed.",
              );
            }

            return resolution.resolved;
          },
        },

        // Wrapped, not replaced: the schema module owns the version, this array is the gate's vocabulary. A legacy version
        // joining the set is a change to this line's *contents*, not to any signature.
        supportedVersions: [SUPPORTED_CONFIG_VERSION],
      })
        .then(toPortInspection)
        .catch((error: unknown) => {
          // Evicted for the same reason the assessment memo below evicts: a filesystem that refused once may answer on a
          // retry, and a memo that remembers a failure turns one bad moment into a permanently broken application.
          inspections.delete(projectRoot);
          throw error;
        });

      inspections.set(projectRoot, pending);

      return pending;
    },
  };

  /**
   * Attach the project's resolved configuration to its assessment.
   *
   * It goes through `configuration.inspect` rather than the loader directly, so the assessment and the doctor describe
   * **the same read** of the same file. Only a usable configuration attaches anything: an uninitialised project is a
   * supported state, and a broken file is distinguishable in the inspection and reported by the doctor's own checks —
   * merging its findings into the assessment gate would change the exit status of every command, which deserves its own
   * decision.
   */
  async function withConfiguration(
    root: string,
    assessment: ProjectAssessment,
  ): Promise<ProjectAssessment> {
    const inspection = await configuration.inspect(root);

    // No cast: `toPortInspection` already put the payload in the port's vocabulary, so the valid branch hands back exactly
    // what an assessment carries.
    return inspection.state === "valid"
      ? { ...assessment, configuration: inspection.configuration }
      : assessment;
  }

  /**
   * One assessment per project root, for the lifetime of this application.
   *
   * Cached for the same reason the inspections are, and for one more: the doctor needs the assessment as *evidence*, and
   * the command surface exposes `assess` as well. Two calls would be two readings of one tree, and two readings can
   * disagree — the disagreement surfacing as a report and a verdict describing different projects.
   *
   * The promise is cached rather than the value, so two callers starting at once share one read instead of racing. A
   * *rejected* read is evicted rather than cached: a filesystem that refused once may answer on a retry, and a memo that
   * remembers a failure turns one bad moment into a permanently broken application.
   *
   * What this memo *cannot* serve is an assessment judged against a run's outcomes: the outcome set is not part of the key,
   * and adding it would make the memo a cache of one entry per check combination. That case is served by
   * `assessmentAgainst` below.
   */
  const assessments = new Map<string, Promise<ProjectAssessment>>();

  function assessmentFor(root: string): Promise<ProjectAssessment> {
    const cached = assessments.get(root);
    if (cached !== undefined) return cached;

    const pending = assessProject(root)
      .then((assessment) => withConfiguration(root, assessment))
      .catch((error: unknown) => {
        assessments.delete(root);
        throw error;
      });

    assessments.set(root, pending);

    return pending;
  }

  /**
   * The assessment with a run's outcomes folded into its gates.
   *
   * This is the function the verdict depends on, and its absence was visible from the outside: a project whose shape is
   * perfect but whose interpreter is unsupported reported `ready` — because the gate had only ever seen the shape — while
   * the exit status, derived from the outcomes, said otherwise. Two layers describing different runs.
   *
   * The parameter is the outcome list itself rather than a conditional type read off `assessProject`'s options. The
   * previous signature inferred it, which meant a change to that option changed this function's type silently, an
   * `undefined` was accepted as an outcome list, and the expression it was built from tested `CheckFacts extends never` —
   * a condition that is always false and mentions a type with nothing to do with the question. Naming the type costs one
   * import and makes the contract reviewable.
   *
   * `assessProject` accepts the outcomes and hands them to the gate builder, so the execute gate judges both bodies of
   * evidence. The configuration is re-attached afterwards, because `assessProject` knows nothing about it and a report that
   * lost its output block would be a regression in the same edge.
   *
   * **Known cost, named rather than hidden.** `assessProject` runs detection a second time, so a doctor run reads the tree
   * twice. That is one small project, once per invocation, and it is the price of not having a detection-cached assessment
   * facade yet. The fix is to have `assessmentFor` cache the `CypressDetection` and expose an `assessAgainst(detection,
   * outcomes)`, at which point this function becomes pure and the second read disappears. Doing it here instead would mean
   * rebuilding gates in the composition root, which is the one thing this file must never do.
   */
  function assessmentAgainst(
    root: string,
    outcomes: readonly CheckOutcome[],
  ): Promise<ProjectAssessment> {
    return assessProject(root, { outcomes }).then((assessment) =>
      withConfiguration(root, assessment),
    );
  }

  const discovery: ProjectDiscovery = {
    // Wrapped rather than assigned directly, so only the port's one-argument shape is exposed. The implementation also
    // accepts a process directory for tests; nothing outside a test has any business supplying one.
    resolveWorkingDirectory: (candidates) =>
      resolveWorkingDirectory(candidates),

    // The second parameter is the search depth, a test seam rather than something a command should tune — exposing it
    // would make a constant into a decision each command has to make.
    diagnose: (root) => diagnoseProject(root),

    // Bound beside `diagnose` because the two answer different questions, and a command that only wants a report should
    // not be charged for a verdict it will not read. Through the memo, so every caller describes one read of one tree.
    assess: (root) => assessmentFor(root),

    // The port takes a directory; the function takes options.
    discover: (root) => discoverProject({ cwd: root }),
  };

  /**
   * Creating a project's configuration.
   *
   * Three existing operations, handed over unchanged. None needs an adapter: each implementation's declared type is wider
   * than the workflow's — the optional second parameters are test seams — so the narrower type on the dependency is what
   * keeps them out of reach. `writeNewFile` is the create-only half of a module that also knows how to replace, and
   * `replaceFileWithBackup` demands a hash of the content it replaces, so it cannot be bound here at all: replacement is
   * not withheld from initialisation by discipline, it does not fit.
   *
   * `assess` is bound to `assessProject` rather than to `assessmentFor`. That is deliberate and it has a cost worth
   * naming: `qat init` does its own read of the tree, so the memo's claim that every caller shares one read holds for
   * `discovery.assess` and `doctor` only. A one-shot command paying for one read is cheaper than giving the initialisation
   * workflow a dependency on a cache it can never reuse.
   */
  const initialisation = createInitialisationService({
    assess: assessProject,
    readConfiguration: loadConfiguration,
    createFile: writeNewFile,
  });

  /**
   * The engine's clock, adapted once.
   *
   * Bound to the assembly's clock rather than to `performance` directly, which is what makes `options.clock` mean
   * something: a test that supplies a clock controls what the engine measures. The engine never sees a `Date` — durations
   * and budgets are derived from the monotonic reading alone.
   */
  const checkClock: CheckClockPort = { now: () => clock.monotonicMs() };

  /**
   * The engine's logger, adapted once. Two events, both at `debug`.
   *
   * A check starting and finishing is trace detail for whoever is diagnosing QAT, not news for whoever ran `qat doctor`.
   * The context carries identifiers, a status and a duration — never a finding, never a fact, because a fact can hold a
   * path and a finding can hold a remedy the logger has no business redacting.
   */
  const checkLogger: CheckLoggerPort = {
    checkStarted: (event) =>
      logger.debug("diagnostic check started", { ...event }),
    checkFinished: (event) =>
      logger.debug("diagnostic check finished", { ...event }),
  };

  /**
   * The sources the fact gatherer reads.
   *
   * Four members, not eight. `runtime`, `nodeRequirement` and `logger` are the three the gatherer itself uses; every other
   * group arrives as a collector, because each is a pipeline inside a module with its own vocabulary and a gatherer that
   * knew all six pipelines would be a second implementation of six modules.
   *
   * So the ports this function has built — `environment`, `executables`, `files`, `writeProbe`, `configuration` — are not
   * passed here. Each becomes one collector's closing argument when that collector is written, which is the only place the
   * port's meaning is known:
   *
   *     collectors: {
   *       output: (root) => collectOutputFacts(root, { configuration, files, writeProbe }),
   *       cypress: (root) => collectCypressFacts(root, { executables, files }),
   *     }
   *
   * Annotated rather than inlined at the call, so a member missing from this object — or a collector whose type drifted —
   * is reported here, on the line that supplies it, instead of one layer away as "an error typed value" at the call into
   * `runChecks`.
   *
   * **The empty `collectors` is the remaining wiring debt, and it is not cosmetic.** Until those entries exist, every check
   * whose `requires` names a group this gatherer cannot supply is planned as `evidence-not-gathered` — twelve skips on a
   * clean project, reported honestly and uselessly. The moment the first collector lands, add the coverage assertion beside
   * this object so an unwired key fails at startup rather than as a skip:
   *
   *     assertEvidenceCoverage(CHECKS, new Map(Object.entries(factSources.collectors)));
   */
  const factSources: DoctorFactSources = {
    runtime,
    nodeRequirement,
    logger,
    collectors: {},
  };

  /**
   * Running the health catalogue against a project.
   *
   * Six steps in a fixed order, which is why they are one member rather than six:
   *
   * 1. **Shape** — through the memo, so the evidence the catalogue reads is the same value the report prints.
   * 2. **Gather** — the only asynchronous part, and it happens once: every check then reads one set of values, so two
   *    checks cannot form different opinions about what is installed, what a file contains or whether a directory can be
   *    written.
   * 3. **Run** — pure. The catalogue's order, the skip rules and the bounds live behind `runChecks`, and so does the
   *    cancellation signal: the engine decides when a check has had enough time and when to stop, and a caller that
   *    passed its own timeouts would be a second policy.
   * 4. **Aggregate** — one producer of the counts, so a summary cannot drift from the outcomes it describes.
   * 5. **Assess again, against the outcomes** — the execute gate judges the project's shape *and* the checks' outcomes,
   *    which is the only place both are visible at once. A gate built before the checks ran can only judge the shape, and
   *    that gap is what once produced a report claiming `ready` over a failed check.
   * 6. **Decide, once** — the verdict is derived from that gate, with strictness applied there, and `blocking` *is* the
   *    verdict. It used to be a second reading — `blocksRun(report)`, which can only see the outcomes, so for a project
   *    blocked by an assessment finding it answered `false` while the verdict said `blocked`, and the exit-code
   *    cross-check turned that disagreement into an internal fault. One question, one answer.
   *
   * The gatherer receives the sources it needs rather than the assembled application: the application object does not
   * exist yet at this point in the function, and passing it would make the gatherer depend on a type whose only purpose is
   * to be handed around. Naming the machine facts and the resolver makes the dependency visible, which is the whole reason
   * this file is the place to look when the question is "where does this come from".
   */
  const doctor: DoctorService = {
    async run(request) {
      const shape = await assessmentFor(request.root);

      // Annotated for the same reason `factSources` is: if the gatherer's promise resolves to an unresolved type, the
      // failure is reported here rather than at the call into `runChecks`, which would say only that it received one.
      const facts: CheckFacts = await gatherDoctorFacts(
        factSources,
        request.root,
        shape,
      );

      const report = runChecks(facts, {
        categories: request.categories,
        clock: checkClock,
        logger: checkLogger,
        // Forwarded as given. Absent means "never aborted", not "unknown": the engine must not have to distinguish the
        // two, and a caller with no cancellation concept should not have to invent a controller to say so.
        ...(request.signal === undefined ? {} : { signal: request.signal }),
      });

      const summary = summarise(report.outcomes);

      // The assessment, from the same tree read *plus* what the checks learned. This is the line whose absence produced a
      // report claiming `ready` while the exit status said 2.
      const assessment = await assessmentAgainst(request.root, report.outcomes);

      // The verdict, from the gate that has already reconciled both bodies of evidence. `deriveVerdict` deliberately does
      // not read the outcome list: doing so was a second opinion about half the evidence, and it disagreed with the gate
      // precisely when a blocking condition existed in the assessment and not in an outcome.
      const readiness = assessment.gates[QatOperation.Execute].readiness;
      const verdict = deriveVerdict({ readiness, strict: request.strict });

      // The guard still earns its place — it catches a caller that assigns a verdict rather than deriving one. It no
      // longer invents a rival answer and then complains that the other half of the evidence disagrees.
      assertVerdictConsistent({ verdict, readiness, strict: request.strict });

      return {
        assessment,
        report,
        summary,
        verdict,
        // Not `blocksRun(report, …)`. There is one answer to "does this run stop the caller", and it is the verdict.
        blocking: verdict === "blocked",
      };
    },
  };

  let disposed = false;

  return {
    logger,
    repository,
    discovery,
    configuration,
    initialisation,
    doctor,

    // `execution` joins here when the run orchestration lands: one member in core's vocabulary, with the builder, the
    // framework invocation and the recorder behind it. Until then there is nothing to expose, and a member with no
    // caller is one more thing to keep compiling.

    // Compatibility and inspection evidence, exposed rather than combined: the probe answers "what is running", the
    // requirement answers "what is required", the reader answers "is this variable usable", the locator answers "where is
    // the tool", the inspector answers "what is actually on disk", and the write probe answers "can this directory be
    // written to". Whoever gathers facts pairs them into the shapes a check reads, because that pairing is a gathering
    // decision — this file supplies the inputs and takes no view on how a check shapes them.
    //
    // `environment` is a member of that list rather than something folded into `configuration`, for the reason the ports
    // file gives: the profile a project selects is a committed fact, and whether its references are present is the host's
    // answer. One question with two sources is paired by the gatherer, not by the assembly.
    //
    // `clock` is deliberately *not* exposed. A command that could read the clock would eventually format its output
    // around it — "finished in" lines, elapsed hints — and the report already carries every duration a reader needs.
    runtime,
    nodeRequirement,
    environment,
    executables,
    files,
    writeProbe,

    async dispose(): Promise<void> {
      if (disposed) return;
      disposed = true;

      // Reverse construction order. The logger goes last, so anything the repository would want to report on the way down
      // still has somewhere to go. `finally` rather than a bare sequence: a shutdown that throws from `close()` must still
      // flush, because the buffered line explaining *why* close failed is the one worth keeping.
      try {
        await repository.close();
      } finally {
        try {
          // Sweep the ledger before the flush. A sweep that could not remove a file reports it through `onLeftover`, which
          // writes to this logger at `error` — and that line is the only thing telling the user about a file they now own.
          await probeLedger.sweep();
        } finally {
          // A `finally` of its own, not a following statement. A sweep that *throws* would otherwise skip the flush and
          // drop the very message the ordering above exists to preserve — the ledger's whole purpose, lost to the failure
          // it was meant to report.
          inspections.clear();
          assessments.clear();
          logger.flush();
        }
      }
    },
  };
}

/* ------------------------------------------------------------------------- *
 * Boundary translation
 * ------------------------------------------------------------------------- */

/**
 * Re-expresses an inspection in core's vocabulary.
 *
 * The two sides deliberately use different words, and this is the only function allowed to know both:
 *
 * - **Access codes.** The configuration module reports the platform's errno names; core publishes reasons a reader can act
 *   on. `TOO_LARGE` and `UNKNOWN` both land on `io-error` — the first because "the file is bigger than the reader" is not
 *   a permission question, the second because we genuinely do not know, and inventing a cause would be worse.
 * - **Issue paths.** The schema library reports structured paths in the facade; core publishes the dotted form a command
 *   prints. Joining here keeps the structure available below and the string available above.
 * - **The resolved configuration.** The valid branch carries it already anchored, so a consumer never re-resolves.
 */
function toPortInspection(
  inspection: ConfigInspection<ResolvedConfiguration>,
): ConfigurationInspection {
  switch (inspection.state) {
    case "missing":
      return { state: "missing", searchedAt: inspection.searchedAt };

    case "inaccessible":
      return {
        state: "inaccessible",
        path: inspection.path,
        code: toAccessCode(inspection.code),
      };

    case "malformed":
      return {
        state: "malformed",
        path: inspection.path,
        ...(inspection.line === undefined ? {} : { line: inspection.line }),
        ...(inspection.column === undefined
          ? {}
          : { column: inspection.column }),
      };

    case "version-unsupported":
      return {
        state: "version-unsupported",
        path: inspection.path,
        declared: inspection.declared,
        supported: inspection.supported,
      };

    case "schema-invalid":
      return {
        state: "schema-invalid",
        path: inspection.path,
        version: inspection.version,
        issues: inspection.issues.map(toIssueFinding),
      };

    case "valid":
      return {
        state: "valid",
        path: inspection.path,
        version: inspection.version,
        configuration: toPortConfiguration(inspection.config),
      };
  }
}

/** Maps the platform's access vocabulary onto the reasons a reader can act on. */
function toAccessCode(code: ConfigAccessCode): ConfigurationAccessCode {
  switch (code) {
    case "EACCES":
    case "EPERM":
      return "permission-denied";
    case "EISDIR":
    case "ENOTDIR":
      return "not-a-file";
    case "ELOOP":
      return "link-loop";
    case "AMBIGUOUS":
      return "ambiguous";
    // TOO_LARGE and UNKNOWN: we know something went wrong and not which permission question it was, so the honest answer
    // is the general one.
    default:
      return "io-error";
  }
}

/**
 * One validation diagnostic, in the facade's issue shape.
 *
 * The route back from a dotted path to a path array, because the two stages genuinely disagree about the shape: the schema
 * library reports structure, the facade wants structure, and core wants a string. Splitting on the dot is the inverse of
 * the join in `toIssueFinding` — the two functions are a pair and should be read together.
 */
function toIssue(diagnostic: ConfigurationDiagnostic): ConfigIssue {
  return {
    code: diagnostic.code,
    message: diagnostic.message,
    path: diagnostic.path === "" ? [] : diagnostic.path.split("."),
  };
}

/**
 * One facade issue, in core's finding shape.
 *
 * No `remediation` is attached: the sentence the schema layer wrote is carried as-is, and inventing advice here would give
 * one problem two wordings.
 */
function toIssueFinding(issue: ConfigIssue): ConfigurationFinding {
  return {
    code: issue.code,
    path: issue.path.length === 0 ? "<root>" : issue.path.join("."),
    message: issue.message,
  };
}

/**
 * Translates the resolver's output into the port's vocabulary.
 *
 * Two renames and one omission: `cypressConfigFile` becomes `frameworkConfigFile` (core names the concept and never the
 * framework); `form` and `withinProjectRoot` are dropped, because they describe how the anchor was decided — a detail for
 * the resolver and its tests, not for a writer.
 *
 * Extracted rather than written twice because it has three callers: the resolver port, the inspection adapter and the
 * attach step. Three copies of a rename is three places for the next field to be forgotten.
 */
function toPortConfiguration(
  resolved: ResolvedConfiguration,
): PortConfiguration {
  const { paths } = resolved;

  return {
    reportsDirectory: paths.reportsDirectory,
    evidenceDirectory: paths.evidenceDirectory,
    ...(paths.cypressConfigFile === undefined
      ? {}
      : { frameworkConfigFile: paths.cypressConfigFile }),
    environment: resolved.defaultEnvironment,
  };
}

/**
 * Resolves the effective log level, refusing a bad flag rather than falling back.
 *
 * The shared resolver deliberately ignores an invalid value from either source, because the environment is not a place to
 * fail a run. A flag is different: it was typed for this invocation, and quietly using a different level is exactly the
 * kind of wrongness this project spends effort avoiding.
 */
function resolveLevel(
  flag: string | undefined,
  environment: EnvironmentSource,
): LogLevel {
  if (flag !== undefined && !isLogLevel(flag)) {
    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `Unknown log level ${flag}.`,
      {
        context: { supplied: flag, supported: LOG_LEVELS.join(", ") },
        remediation: `Use one of: ${LOG_LEVELS.join(", ")}.`,
      },
    );
  }

  return resolveLogLevel({ flag, environment: environment["QAT_LOG_LEVEL"] });
}

/**
 * Presents a resolver finding in the application's diagnostic vocabulary.
 *
 * The code is carried unchanged rather than prefixed: it is already a permanent identifier for the rule that refused the
 * value, and rewriting it would give the same rule two names depending on which layer reported it.
 */
function toFinding(issue: PathIssue): ConfigurationFinding {
  return {
    code: issue.code,
    path: issue.field,
    message: issue.message,
    ...(issue.hint === undefined ? {} : { remediation: issue.hint }),
  };
}
