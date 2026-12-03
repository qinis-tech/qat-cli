/**
 * Options for assembling an application.
 *
 * The assembled shape lives in `core/application/ports`, so that a consumer depends on what it receives rather than on
 * the thing that built it.
 *
 * Almost every member here is a seam for something a test cannot otherwise control. That is the rule: an option exists
 * because the thing it replaces is a property of the *machine* — an environment, a stream, a repository file, a runtime,
 * a clock, a PATH, a declared range, a filesystem — and a test that exercised the real one would be testing the CI image
 * rather than the code.
 *
 * `logLevel` is the exception and is here for a different reason: it is an input a command parsed, passed to the factory
 * so validation happens once at the boundary rather than in every caller. It is not a seam and nothing is substituted by
 * passing it.
 *
 * Nothing here is a feature flag. No option changes behaviour a user can rely on, and none of them may be set by a caller
 * outside a test without raising the question of what the build actually supports. Two options override *policy* rather
 * than infrastructure — `nodeRequirement` and `limits` — and both carry the review flag that makes them the exception
 * rather than the pattern.
 *
 * ## Why there is no seam for the doctor
 *
 * The application's newest member — the one that runs the health catalogue — has no option here, and that is a decision
 * with a reason rather than an omission.
 *
 * A seam exists to replace a property of the machine. The doctor is not one: it is a *workflow* over six machine facts and
 * one resolver, every one of which already has a seam in this file. A test drives the whole catalogue by supplying a
 * runtime version, a declared range, a PATH, a filesystem, a write probe and an environment — the same six values the
 * gatherer turns into evidence — and then asserts on the report. Adding `doctor?: DoctorService` on top of that would let
 * a caller replace the *workflow* as well, and a test that replaced it would be asserting against its own fake rather than
 * against the catalogue, the skip rules, the ordering or the aggregation. It is the failure mode a mocking framework
 * invites: a green suite that proves nothing.
 *
 * The rule is the one stated above, applied strictly: an option exists because the thing it replaces is a property of the
 * machine. The doctor is a property of this program.
 *
 * What that costs is worth naming. A test cannot inject a report; it has to build facts and let the real catalogue run.
 * That is more work per test and it is the work that has value, because it exercises the thing that ships. And the one
 * case a workflow seam would make easy — "the engine throws" — is already covered where it happens, by the orchestrator's
 * own tests, which supply a check that throws rather than a service that pretends to.
 *
 * ## A doctor *call* still takes four things, and none of them is a seam
 *
 * Worth stating beside the section above, because the distinction is easy to miss and the next reviewer will ask about
 * it. `run({ root, categories, strict, signal })` accepts four arguments, and none belongs in this file:
 *
 * - `root` is resolved by the caller through the shared resolver before anything is read. A door around that resolver
 *   would let a test point straight at a directory and quietly bypass the precedence rule the resolver exists to state.
 * - `categories` is the user's filter, validated against the closed set by the command. It selects work; it does not
 *   replace any of it.
 * - `strict` is a property of the *run*, decided by the caller. Putting it here would make it a property of the process,
 *   and two calls in one process would then be unable to disagree about it.
 * - `signal` is cancellation, forwarded untouched. It changes when the workflow stops, never what it does.
 *
 * All four are observable in the report. A value that shows up in the answer was an input, not a seam.
 *
 * ## Why there is no seam for the execution request builder
 *
 * The second workflow — the one that resolves user options, project configuration and the selected environment into a
 * single validated, frozen execution request — has no option here, for exactly the reason the doctor has none.
 *
 * It is not a property of the machine. What it consumes is a clock and a set of already-resolved values: the configuration
 * projection and the environment resolution arrive as arguments, produced by the layers that own them. The builder reads
 * no filesystem, consults no PATH, opens no repository and inspects no environment — it applies defaults, validates a
 * shape and freezes the result. A test therefore drives the whole of it by supplying a clock and a few plain values, and
 * asserts against the real precedence order, the real rules and the real issue codes.
 *
 * Adding `executionRequests?: ExecutionRequestBuilder` would let a caller replace that schema, and a test that replaced it
 * would be asserting against its own fake rather than against the rules that ship — the same failure mode, one module
 * over. The awkward case a seam would make easy ("the clock returns nonsense", "the input cannot be satisfied") is
 * covered in the builder's own tests, which supply a broken clock and expect a refusal rather than a provider that
 * pretends to fail.
 *
 * ## The builder needs a clock, and that seam already exists
 *
 * Worth saying explicitly, because it is the one place a reviewer will reach for a new option and be wrong. `clock`
 * below carries **two** members: `now()` and `monotonicMs()`. The builder reads `now()` once per build, for the timestamp
 * that ends up in stored metadata and in artefact names; the diagnostics engine reads `monotonicMs()` for bounds and
 * durations. One port, one seam, two questions — and the port's own documentation already explains why they must not be
 * conflated: a duration derived from wall-clock time can come out negative, and a timestamp derived from a monotonic
 * origin is years away from the calendar.
 *
 * A second `wallClock` option was considered and rejected. Two seams for one machine fact would let a fake be internally
 * inconsistent — a frozen monotonic reading beside a live calendar — and every test would then have to remember which
 * one the code under test actually read. Supplying `clock` gives a test both values, deliberately and independently.
 *
 * ## Why `writeProbe` is the last seam in the file, and why it looks different
 *
 * The other seams replace a source of *facts*: a runtime version, a clock, a PATH, a filesystem, an environment. A caller
 * supplies a fake and the check downstream reads whatever it says. `writeProbe` is a source of *effects* — the only
 * member of the application that writes without a command having asked it to — and the seam has to be honest about that
 * in a way the others do not.
 *
 * Two consequences worth stating once, because both surprise a reviewer:
 *
 * - **A fake probe owns its own cleanup.** The assembler builds a ledger and sweeps it on `dispose`, but the ledger only
 *   tracks paths the *real* probe created. A test that supplies a fake and then asserts "the application left no files
 *   behind" is asserting against the fake's behaviour, not the assembly's — the same rule `repository` already follows,
 *   where a fake that ignores `close()` gets no cleanup from the assembler either. Consistency is not the same as
 *   coverage: if a test needs to prove the real probe cleans up, it must run the real probe.
 *
 * - **Supplying a probe does not disable the write path.** The check that reads the output facts will call whatever this
 *   member provides, and the verdict it produces flows through the same `QAT-H` codes and the same severity ladder.
 *   A fake that always reports `writable` is how the "unwritable" branch of the report is driven without a permissions
 *   dance on the CI filesystem, and a fake that reports `unverifiable` is how the "we could not establish this" row is
 *   tested without a disk that intermittently fails under load. Both are legitimate; neither is a feature.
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

export type { Application } from "../core/application/ports.js";

export interface ApplicationOptions {
  /** Log level as supplied on the command line, not yet validated. */
  readonly logLevel?: string;

  /**
   * Where environment variables are read from. Defaults to `process.env`.
   *
   * Replacing the *source* is the seam; the reader built over it is constructed once by the assembler, so every probe in
   * one run answers about the same environment. A fake source therefore yields a fully working reader, which is why
   * there is no separate option for the reader itself.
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
}
