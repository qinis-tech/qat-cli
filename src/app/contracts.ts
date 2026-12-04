/**
 * Options for assembling an application.
 *
 * The assembled shape lives in `core/application/ports`, so that a consumer depends on
 * what it receives rather than on the thing that built it.
 *
 * ## The rule
 *
 * An option exists because the thing it replaces is a property of the *machine* — an
 * environment, a stream, a repository file, a runtime, a clock, a PATH, a declared range,
 * a filesystem — and a test that exercised the real one would be testing the CI image
 * rather than the code.
 *
 * Two options are exceptions for a different reason: `logLevel` and `workspaceRoot` are
 * *inputs a command parsed*, passed to the factory so that validation and boundary
 * resolution happen once at the edge rather than in every caller. They are not seams and
 * nothing is substituted by passing them; passing a wrong one produces a refusal from the
 * layer that owns the rule, not a substituted implementation.
 *
 * Nothing here is a feature flag. No option changes behaviour a user can rely on, and none
 * of them may be set by a caller outside a test without raising the question of what the
 * build actually supports. Three options override *policy* rather than infrastructure —
 * `nodeRequirement`, `limits` and `cypressCompatibility` — and each carries the review flag
 * that makes them the exception rather than the pattern.
 *
 * ## What the rule excludes: workflows
 *
 * Three members of the application are workflows composed over the seams below, and none of
 * them has an option here. The rule, applied strictly: an option exists because the thing
 * it replaces is a property of the machine. A workflow is a property of *this program*.
 *
 * A seam for a workflow would let a test replace the very thing it is meant to exercise,
 * and a test that replaced it would be asserting against its own fake rather than against
 * the rules that ship. It is the failure mode a mocking framework invites: a green suite
 * that proves nothing. The cost of doing without is real — a test cannot inject a report,
 * a request or a record; it has to build facts and let the real code run — and that is the
 * work that has value, because it exercises what ships.
 *
 * ### The doctor
 *
 * The workflow over six machine facts and one resolver, every one of which already has a
 * seam in this file. A test drives the whole catalogue by supplying a runtime version, a
 * declared range, a PATH, a filesystem, a write probe and an environment — the same six
 * values the gatherer turns into evidence — and then asserts on the report. Adding
 * `doctor?: DoctorService` on top would let a caller replace the workflow as well, so the
 * catalogue, the skip rules, the ordering and the aggregation would no longer be under
 * test. The one case a workflow seam would make easy — "the engine throws" — is already
 * covered where it happens, by the orchestrator's own tests, which supply a check that
 * throws rather than a service that pretends to.
 *
 * ### The execution request builder
 *
 * The workflow that resolves user options, project configuration and the selected
 * environment into one validated, frozen request. What it consumes is a clock and a set of
 * already-resolved values: the configuration projection and the environment resolution
 * arrive as arguments, from the layers that own them. It reads no filesystem, consults no
 * PATH, opens no repository and inspects no environment — it applies defaults, validates a
 * shape and freezes the result.
 *
 * A test therefore drives the whole of it by supplying a clock and a few plain values, and
 * asserts against the real precedence order, the real rules and the real issue codes.
 * Adding `executionRequests?: ExecutionRequestBuilder` would let a caller replace that
 * schema, and the awkward cases a seam would make easy — "the clock returns nonsense", "the
 * input cannot be satisfied" — are already covered in the builder's own tests, which supply
 * a broken clock and expect a refusal rather than a provider that pretends to fail.
 *
 * ### The attempt recorder
 *
 * The newest workflow, and the strongest case of the three for having no seam at all. It
 * turns an observation into a sealed record by classifying the status, resolving the failure
 * code, inheriting identity from the request and verifying its own output.
 *
 * It consumes nothing from the machine: not a clock, not a filesystem, not an environment.
 * Its timing arrives as an argument — the adapter measured it — and its identity arrives
 * from the request. That is what makes it *deterministic*: the same request and the same
 * observation produce the same record, byte for byte. A seam here would not make a test
 * easier; it would only make it possible to assert against a fake recorder instead of
 * against the classification table, the failure catalogue and the status shapes, which are
 * precisely the three things worth testing.
 *
 * The classification rules in particular must never be replaceable through assembly. A
 * substituted classifier would let a build store `succeeded` for a run that exited non-zero,
 * and the record would then be internally consistent and completely wrong — the exact
 * failure the derivation exists to prevent.
 *
 * ## A call still takes arguments, and none of them is a seam
 *
 * Worth stating separately, because the distinction is easy to miss and the next reviewer
 * will ask about it.
 *
 * `run({ root, categories, strict, signal })` on the doctor accepts four arguments, and none
 * belongs in this file:
 *
 * - `root` is resolved by the caller through the shared resolver before anything is read. A
 *   door around that resolver would let a test point straight at a directory and quietly
 *   bypass the precedence rule the resolver exists to state.
 * - `categories` is the user's filter, validated against the closed set by the command. It
 *   selects work; it does not replace any of it.
 * - `strict` is a property of the *run*, decided by the caller. Putting it here would make it
 *   a property of the process, and two calls in one process would then be unable to disagree
 *   about it.
 * - `signal` is cancellation, forwarded untouched. It changes when the workflow stops, never
 *   what it does.
 *
 * `record(request, observation)` on the recorder accepts two, for the same reason: the
 * request was produced by the builder, the observation was produced by the process layer, and
 * neither is a machine fact a test needs to fake. Everything the recorder decides is visible
 * in the record it returns.
 *
 * The rule underneath all of it: a value that shows up in the answer was an input, not a seam.
 */
import type { DestinationStream } from "pino";

import type {
  Clock,
  ExecutionLimits,
  ExecutionRepository,
  ExecutableLocator,
  FileInspector,
  RuntimeProbe,
  WriteProbe,
} from "../core/application/ports.js";
// The widened name. The runtime-era alias still exists in `core/compatibility` so that call sites in flight keep
// compiling, but the type this option carries is a statement about a version — whoever owns it — and the seam is named
// for what it overrides rather than for where the override first appeared.
import type { VersionRequirement } from "../core/compatibility/index.js";
import type { EnvironmentSource } from "../core/environment/index.js";
import type {
  CypressAdapterCompatibility,
  CypressProcessInvoker,
} from "../execution/index.js";

export type { Application } from "../core/application/ports.js";

export interface ApplicationOptions {
  /** Log level as supplied on the command line, not yet validated. */
  readonly logLevel?: string;

  /**
   * Outermost directory that dependency resolution may inspect.
   *
   * An input, like `logLevel`: the caller resolved the working directory and knows whether it is a workspace
   * root, a package inside one, or neither. Passed here rather than per call because a process resolves against
   * one boundary, and two boundaries in one process would let the same project produce two answers.
   *
   * Not a seam. There is nothing to substitute: a wrong value is a caller bug, and the resolver reports it as a
   * workspace-containment condition with the two paths in the evidence, which is more useful than a fake that
   * would have hidden it. Defaults to the resolved working directory when absent, which is the strictest honest
   * boundary — nothing outside the project can belong to it.
   */
  readonly workspaceRoot?: string;

  /**
   * Where environment variables are read from. Defaults to `process.env`.
   *
   * Replacing the *source* is the seam; the reader built over it is constructed once by the assembler, so every probe in
   * one run answers about the same environment. A fake source therefore yields a fully working reader, which is why
   * there is no separate option for the reader itself.
   *
   * The same reader supplies the one environment value resolution needs — `PATH`, so that a globally installed
   * Cypress can be named in a diagnostic as deliberately ignored. It reads that value from here rather than from
   * `process.env`, which is the reason the resolver needs no environment seam of its own.
   */
  readonly environment?: EnvironmentSource;

  /** Where log entries go. Defaults to standard error. */
  readonly logDestination?: DestinationStream;

  /** Replaces the wired repository. */
  readonly repository?: ExecutionRepository;

  /**
   * Replaces the wired runtime probe.
   *
   * Same purpose as `repository` above: assembly is the only place that names real things, so it is also the only place
   * that has to be told about fakes. Substituting the probe is how the supported/unsupported boundary matrix is driven
   * through the real check with a literal version, instead of by editing `process.versions` in a test or spawning a
   * second interpreter to observe one.
   *
   * The seam is narrow on purpose — it answers one question, so a fake is three lines — and it replaces the *source* of
   * the version, never the parsing or the comparison, which stay in one place no matter who supplies the string.
   */
  readonly runtime?: RuntimeProbe;

  /**
   * Replaces the clock. Defaults to the high-resolution timer the runtime provides.
   *
   * Time is a property of the machine, and it is the one every other seam quietly depends on: durations appear in the
   * report, in every structured log line and in the per-check metadata, and a suite that asserts any of them against a
   * real clock is asserting that the CI runner was not busy at that moment. Supplying a clock makes those numbers
   * deterministic, which is what turns "the run took about a second" into an assertion with a value in it.
   *
   * A second use, and the one that pays for the seam: a shared budget can be exhausted by advancing the clock rather than
   * by sleeping. The alternative is a test that waits ten seconds to prove the ten-second budget works — the kind of test
   * that gets marked slow, then skipped, then deleted.
   *
   * Be honest about the limit: a fake clock makes the *arithmetic* deterministic; it does not make timers fire early. The
   * hard bound on a hanging check still comes from the runtime's timer, so the case "the check never finishes" is driven
   * by a check that never resolves, and the fake clock only decides what durations the report then shows.
   *
   * Both members are genuinely used, and by different consumers: `monotonicMs()` for bounds and durations, `now()` for
   * the timestamp an execution request records and a stored record keeps. That is why one seam serves the diagnostics
   * engine and the execution request builder without either of them reading a clock of its own — and why there is no
   * second wall-clock option below. A test supplies one fake and controls both questions, which is the only arrangement
   * that cannot produce a report whose duration and whose timestamp disagree about when it ran.
   *
   * The attempt recorder reads neither member: its timing arrives inside the observation, already measured by the process
   * layer. One port, one seam, and a consumer that needs no part of it is the cheapest possible proof that the port is not
   * doing two jobs by accident.
   */
  readonly clock?: Clock;

  /**
   * Replaces PATH resolution, so a test does not depend on the machine it runs on.
   *
   * The narrowest seam of the set, because the port is one method with one argument: `locateExecutable(command)`. A fake
   * is a single `Map`, which is what makes the whole package-manager detection matrix — a tool present, absent, present
   * under another name, present only inside a project-local `node_modules` — testable without touching a disk or the
   * runner's PATH.
   *
   * What it replaces is *where a tool lives*, never *the rules for deciding*. PATH-only, no `node_modules/.bin`, no
   * empty or relative segment, and what counts as an executable file all remain inside the locator implementation, beside
   * the tests that prove them. Substituting this seam cannot loosen those rules; it can only change the machine they are
   * applied to.
   *
   * There is deliberately no companion option for the locator object behind the port. Replacing the implementation while
   * keeping a different port would describe a configuration that cannot occur, and every extra seam is a combination a
   * reviewer has to reason about for a case nobody has.
   *
   * The installation resolver's single PATH lookup — the one that names an ignored global Cypress — goes through this
   * seam too, adapted in assembly. That is why resolution needs no PATH option of its own.
   */
  readonly executables?: ExecutableLocator;

  /**
   * Replaces the range this build declares, instead of reading it from its own `package.json`.
   *
   * A wider seam than the others, and worth saying out loud: it overrides **policy**, not infrastructure. A test that
   * supplies a range is testing *how the checks react* to a declared requirement — never *what* the requirement is. The
   * real value is guarded by the contract test that reads the manifest and compares it with the CI matrix, so nothing
   * here can quietly redefine what QAT supports.
   *
   * `range` is passed through verbatim, including the empty string. Supplying `""` is a legitimate test: it is exactly
   * what a broken installation produces, and the expected outcome is an unreadable-policy warning rather than a pass.
   *
   * The type is `VersionRequirement` rather than anything runtime-shaped, and that is the widening doing its work: the
   * same shape carries the package-manager pin a project declares, so a future seam for that value needs no new type and
   * no second vocabulary. Nothing in this file constructs one — it is assembled once, from the manifest, and passed
   * through.
   *
   * Any caller outside a test that sets this is a review flag, not a feature: a build whose support range is decided by
   * whoever assembled it cannot make a support claim at all.
   */
  readonly nodeRequirement?: VersionRequirement;

  /**
   * Overrides what is on disk.
   *
   * The snapshot matrix — unreadable, oversize, a link escaping the project, a directory occupying a configuration path —
   * is a set of *states*, and a test should supply them as values rather than mangle a directory tree and hope it can
   * put it back. Same reasoning as `executables`: a real filesystem makes the suite a test of the machine.
   *
   * This is also the source the installation resolver reads through. Detection and resolution ask the same question of
   * the same tree, so they share one filesystem seam; a second would let a test describe two different projects in one
   * assertion.
   */
  readonly files?: FileInspector;

  /**
   * Replaces the execution bounds: per-check timeouts, per-category overrides and the shared run budget.
   *
   * The second policy seam, and held to the same standard as `nodeRequirement`. What it buys is the cheapest version of
   * a genuinely awkward case: "a check that exceeds its bound is reported as unverified and the run continues" is
   * testable in milliseconds with a five-millisecond bound and a check that never resolves, and untestable in any
   * pleasant way with the shipped five-second default. A test that has to wait five seconds per timeout case is a test
   * that gets marked slow, then skipped, then deleted — and the behaviour it guarded goes with it.
   *
   * The shipped values are the ones that matter, so they are not defended here but in a contract test that reads the
   * policy module and asserts the documented numbers. An override that contradicted them could only be written by the
   * same reviewer who could edit the policy directly, which is to say it cannot smuggle in a different support claim.
   *
   * Absent means the policy module's values. A caller outside a test that sets this is a review flag.
   *
   * Deliberately not the bound on a test run. This bounds the *diagnostics engine's* checks; a framework run's timeout is
   * a user-facing option validated against the execution policy, with a different lifetime — per invocation rather than
   * per build. Folding one into the other would let a single seam move two unrelated budgets at once.
   */
  readonly limits?: ExecutionLimits;

  /**
   * Replaces the write probe, so a test does not depend on the CI filesystem's permissions.
   *
   * Same shape as every other seam above, and the same rule: it substitutes a *source*, not a decision. Whether a
   * directory counts as writable, whether a probe that left a file behind is loud enough, whether the reason attached to
   * a `not-writable` outcome is one the guidance catalogue can render — all of that lives in the implementation, the
   * classifier and the guidance table. Substituting the port cannot change any of it; it can only change which filesystem
   * those rules are applied to.
   *
   * A fake is four objects, one per outcome, because that is the whole vocabulary:
   *
   *     { probe: async () => ({ outcome: "writable", attempts: 1 }) }
   *     { probe: async () => ({ outcome: "not-writable", errno: "EACCES", attempts: 1 }) }
   *     { probe: async () => ({ outcome: "not-writable", errno: "ETIMEDOUT", attempts: 1 }) }
   *     { probe: async () => ({ outcome: "left-behind", path: "/tmp/x", reason: "unlink-not-effective" }) }
   *
   * The third of those is worth highlighting: `ETIMEDOUT` is how "the probe never reached a conclusion" is reached, and
   * the classifier maps it to `unverified` — a warning, not a failure. That branch is otherwise only reachable by
   * constructing a filesystem that hangs for two seconds, which is a test nobody writes and a behaviour nobody tests. A
   * literal errno is the cheaper path to the same coverage, and it proves the same thing about the report.
   *
   * The fourth — `left-behind` — is the one outcome where supplying a fake is not merely convenient. The real probe's
   * cleanup runs through a ledger this assembler owns, so a fake's leftovers are its own business; a test that wants to
   * assert on what the assembly does with debris should let the real probe leave a file behind on a real temporary
   * directory, because that is the only configuration where the assembly's ledger is doing the tracking.
   *
   * There is deliberately no option for the ledger. It is not a seam — it is a collaborator the assembler owns and the
   * only thing that can make "we always clean up" true instead of aspirational. Replacing it would be replacing the
   * guarantee the probe exists to provide.
   */
  readonly writeProbe?: WriteProbe;

  /**
   * Replaces process execution: which process runs, and what the operating system reported.
   *
   * The seam the process layer was reserved for, in the narrowest shape that layer can take: one function that receives a
   * prepared launch and returns a measurement. Nothing here spawns anything itself — the real value is a single lambda
   * over the approved process utility, and it is the only line in the application that names that utility.
   *
   * What it replaces is the *source* of process facts: a started flag, an exit code, a signal, two captures, a reduced
   * errno. What it cannot replace is any decision about them. Whether a non-zero exit is a failure, whether a kill is a
   * timeout or an interrupt, whether a stream is referenced or discarded, whether the record is self-consistent — all of
   * that happens after the facts arrive, in the classifier, the failure catalogue and the verifier, and none of those is
   * reachable through assembly. A fake invoker changes the machine the rules are applied to, exactly as a fake write
   * probe does.
   *
   * It buys the matrix that is otherwise unobtainable without a Cypress installation and a cooperative host: a spawn
   * refused with `ENOENT`, a process killed by `SIGSEGV`, one killed by `SIGTERM` after the deadline, one that exited `0`
   * after handling that same signal, one that exited non-zero with no readable report, and one that produced no exit code
   * at all. Each is one literal object. The alternative is a suite that installs a framework, arranges for it to be killed
   * at the right moment, and asserts on what `ps` saw — which is to say, no suite.
   *
   * Deliberately not the approved process utility itself. The utility's shape is an implementation detail of how a
   * process is spawned; the adapter asks for a measurement, and adapting the utility to that request is assembly's job.
   * Naming the utility here would put a library's vocabulary into the application's option set and force every fake to
   * imitate one.
   */
  readonly cypressProcess?: CypressProcessInvoker;

  /**
   * Replaces the Cypress support policy the adapter declares.
   *
   * The third policy seam, held to the same standard as `nodeRequirement` and `limits`: it exists so a test can drive *how
   * the adapter reacts* to a declared range, never so a build can decide *what* it supports. The shipped declaration is
   * guarded by the contract test that compares it with the documented table, so an override that contradicted it could
   * only be written by the reviewer who could edit the declaration directly.
   *
   * A policy rather than a predicate, and that distinction is the whole point. The obvious alternative —
   * `isSupportedVersion?: (version: string) => boolean` — would be smaller and would be wrong: a substituted verdict lets
   * a build report an untested release as supported, which is the support-promise version of storing `succeeded` for a run
   * that exited non-zero. Supplying a *range* keeps the shared version engine in the loop, so what a test exercises is the
   * comparison that ships. Narrowing to `>=99.0.0 <100.0.0` reaches the unsupported branch; leaving it alone reaches the
   * supported one.
   *
   * It is also what makes the three upstream branches reachable, and they are three different findings with three
   * different pieces of guidance: a supported version with an executable present, a supported version whose executable is
   * missing, and an unsupported version with an executable present. Each is one literal away, and none of them requires
   * installing anything.
   *
   * This one policy is also bound into installation resolution, which needs to know whether the version it found is
   * inside the supported window. One support claim, two consumers — and therefore no fourth policy seam: a second window
   * would let a build resolve a version as supported and then refuse to drive it, with neither answer obviously wrong.
   *
   * Absent means the adapter's own declaration. A caller outside a test that sets this is a review flag.
   */
  readonly cypressCompatibility?: CypressAdapterCompatibility;
}

/**
 * ## Why installation resolution adds no option of its own
 *
 * The resolver that answers "which Cypress belongs to this project" has a port of its own — platform, a workspace
 * boundary, a manifest read, a path inspection, a symlink resolution and one PATH lookup. None of those six becomes an
 * option here, because every one of them is already a source this file owns:
 *
 * | What the resolver needs | Where it comes from |
 * | --- | --- |
 * | manifest read, path inspection, symlink resolution | the `files` seam, adapted in assembly |
 * | one PATH lookup, to name an ignored global installation | the `executables` seam, adapted in assembly |
 * | `PATH` for that lookup, captured once | the `environment` seam, through the reader built over it |
 * | platform | the runtime, never substituted — a fake platform describes a machine that does not exist |
 * | workspace boundary | the `workspaceRoot` input above, which is a value rather than a substitution |
 * | supported version window | the `cypressCompatibility` policy, bound through by assembly |
 *
 * The alternative — a `cypressResolutionHost?: CypressResolutionHost` option — was rejected for the reason the whole file
 * argues: two seams over one machine fact let a test describe a filesystem that detection and resolution disagree about,
 * and the disagreement would look like a product bug. The cost of adapting shapes in assembly is one small function with
 * no rules in it, which is the cheapest way to keep one definition of "what is on disk".
 *
 * `satisfiesRange` is likewise adapted, from the shared version engine, and for the same reason: a substituted range
 * comparison would let a test prove that the wrong version satisfies a declared range, which is a claim about the project
 * no test should be able to invent.
 *
 * ## Seams for the process layer
 *
 * Two seams replace machine facts the framework run depends on — `cypressProcess` and `cypressCompatibility` — and both
 * are held to the standard stated above. Each replaces a *source*, never a decision: a fake invoker changes which process
 * ran and what the operating system reported; a narrower range changes what the build is willing to drive, while the
 * comparison itself stays the shipped one. Each is declared in the same pass as the port it replaces, so "is this allowed
 * to be substituted?" keeps exactly one place to answer it.
 *
 * The recorder beside them still gets nothing, even though it sits in the same pipeline and would be the easiest thing in
 * the file to wrap. Two modules in one pipeline do not have to share a testability strategy — only the rule. What the
 * recorder decides is visible in the record it returns, so a seam there would only make it possible to assert against a
 * fake instead of against the classification table, the failure catalogue and the status shapes.
 *
 * ## What has not landed
 *
 * Run history: storing an attempt so a later invocation can read it. When it does, it will need exactly one seam — the
 * store the recorder's summary is written through — added in the same pass as that port. It will not bring a seam for the
 * mapping from an attempt to a row: the summary projection already exists, and it is the supported way to hand
 * attempt-shaped data to a table.
 *
 * The run orchestrator will get nothing either, for the reason that keeps the doctor, the request builder and the recorder
 * out of this file. It will be a workflow composed over three things that are already reachable — a builder with a clock,
 * an adapter with an invoker and a policy, a recorder with neither — and the questions worth asking about it are
 * precedence, refusal handling and lineage. All three are answered by driving the real code with values, not by replacing
 * the workflow that decides them. A substituted orchestrator would let a test assert that refusals are handled by
 * asserting that its own stub handled them.
 */
