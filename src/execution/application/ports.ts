/**
 * The Cypress adapter port.
 *
 * The entire contract between the execution application and a native Cypress
 * installation. A different framework, or a fake used in a test, satisfies the
 * same port without the application noticing.
 *
 * Three operations, each with one reason to change:
 *
 *   interpret — what counts as a launchable installation, given evidence the
 *               project layer already gathered (pure; no file access, no re-probe)
 *   plan      — what the process will be told: argument vector, child environment
 *               and an auditable fingerprint (pure; no I/O)
 *   run       — how the process is started and captured (the single I/O seam,
 *               delegated to the approved process utility)
 *
 * Deliberately absent, and the adapter may not reach for any of them: command-line
 * parsing, configuration discovery, environment-profile resolution, terminal
 * formatting, status classification, retry policy, history.
 *
 * Dependency direction: this module imports execution domain types and one
 * application type — `ExecutionObservation`, the single observation shape the
 * recorder consumes. Nothing in `core` or `execution/domain` may import it, and
 * nothing here may import the adapter implementation.
 *
 * Vocabulary is borrowed, never re-declared: identifiers and instants come from
 * `core/domain/primitives.ts`, process and output facts from the attempt record,
 * failure wording from `domain/failure.ts`, and the request itself from
 * `domain/contracts.ts`. Only genuinely Cypress-specific shapes live here.
 *
 * Paths are the one exception, and stay `string`. The `AbsolutePath` alias is owned by
 * the project resolution module, and importing it here would point a contract at a layer
 * that sits beneath it — the dependency would run the wrong way to save a type alias that
 * is itself just `string`. The meaning is carried in the field docs instead.
 */
import type { CypressExecutionRequest } from "../domain/contracts.js";
import { assertNever } from "../domain/contracts.js";
import type {
  ExecutionFailure,
  ExecutionFailureCode,
} from "../domain/failure.js";
import type { ExecutionLineage, FrameworkIdentity } from "../domain/result.js";

import type { ExecutionObservation } from "./record.js";

/* -------------------------------------------------------------------------- */
/* Installation                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Evidence the project layer already gathered about the project's installation.
 *
 * Passive on purpose: the adapter interprets these facts and never re-derives
 * them. Discovery therefore stays in the one place that already runs during
 * project checks, which is what stops "the doctor says Cypress is installed" and
 * "the run refuses to start" from ever telling different stories.
 */
export interface CypressInstallationEvidence {
  readonly declaredInProject: boolean;
  readonly packageManifestReadable: boolean;
  /** Version read from the installed package manifest, when readable. */
  readonly installedVersion: string | null;
  /** Executable path resolved by the project layer, absolute. */
  readonly executablePath: string | null;
  readonly executableIsExecutable: boolean;
}

/**
 * Stable identifiers for everything that can stop a Cypress run before it starts.
 *
 * Kebab-spelled to match the request and attempt issue catalogues, so a reader
 * moving between them is not asked to learn a second convention. Failure codes
 * are spelled differently on purpose: they are identity constants owned by the
 * failure catalogue, and the mapping below is the only bridge between the two.
 *
 * Kept as a runtime list as well as a union so a test can assert that every code is
 * reachable — a code that no test can produce is either dead or untested, and both are
 * worse than one fewer code.
 *
 * Two of the entries are deliberately coarse. Argument construction has its own
 * fine-grained catalogue — one code per rule, asserted by name in the argument module's
 * tests — and reproducing those codes here would either duplicate that catalogue or make
 * this contract import an adapter implementation folder, pointing the dependency the wrong
 * way. So the port carries the *class* of refusal and the caller keeps the diagnostic's
 * own message, path and hint, which is where the actionable detail lives anyway. An
 * audit that needs the individual reason reads the diagnostic stream, not this code.
 */
export const CYPRESS_ADAPTER_ISSUE_CODES = [
  "cypress-not-installed",
  "cypress-package-unreadable",
  "cypress-version-unreadable",
  "cypress-version-unsupported",
  "cypress-binary-missing",
  "cypress-binary-not-executable",
  "cypress-arguments-invalid",
  "cypress-arguments-too-large",
  "cypress-environment-incomplete",
  "cypress-process-unavailable",
] as const;

export type CypressAdapterIssueCode =
  (typeof CYPRESS_ADAPTER_ISSUE_CODES)[number];

/**
 * `blocking` prevents a launch; `advisory` is recorded and ignored.
 *
 * The distinction exists because "the installed version is unsupported" and "the
 * environment looks unusual" must not be handled with the same bluntness. The argument
 * module spells its non-blocking level `warning`, because it is written for a reader;
 * mapping that to `advisory` happens once, where the two vocabularies meet, so neither
 * side has to adopt the other's word.
 */
export type CypressAdapterIssueSeverity = "blocking" | "advisory";

/**
 * One reason the adapter will not launch, or a caveat worth recording.
 *
 * `path` uses the same dotted notation as the request issues
 * (`installation.executable`), so a reader is pointed at the exact subject of the
 * complaint. Messages are assembled from constants and field names only, which is
 * what makes an issue always safe to log.
 *
 * `hint` is not decoration. Every other diagnostic in this codebase carries one — the
 * resolution diagnostics and the failure catalogue both do — because a reader who is told
 * what is wrong but not what to do next will file a ticket instead of fixing it. The hint
 * is a constant string, so it is as safe to log as the message.
 */
export interface CypressAdapterIssue {
  readonly code: CypressAdapterIssueCode;
  readonly severity: CypressAdapterIssueSeverity;
  readonly path: string;
  readonly message: string;
  readonly hint: string;
}

/**
 * What the adapter is willing to launch.
 *
 * A descriptor, not a service: the executable, the version it belongs to, where
 * that knowledge came from, and everything that would prevent a run. `issues` is
 * always present, so a caller never has to tell "no issues" apart from "issues
 * unknown".
 */
export interface CypressInstallation {
  readonly framework: FrameworkIdentity;
  readonly detected: boolean;
  /** Absolute path to the CLI, when one was resolved. */
  readonly executable: string | null;
  readonly source: "project" | "unknown";
  readonly issues: readonly CypressAdapterIssue[];
}

/** Every blocking issue, in the order the adapter produced them. */
export function blockingCypressIssues(
  issues: readonly CypressAdapterIssue[],
): readonly CypressAdapterIssue[] {
  return issues.filter((issue) => issue.severity === "blocking");
}

/** Advisory issues, for callers that record caveats without refusing a run. */
export function advisoryCypressIssues(
  issues: readonly CypressAdapterIssue[],
): readonly CypressAdapterIssue[] {
  return issues.filter((issue) => issue.severity === "advisory");
}

/**
 * The only predicate a caller should use to decide whether a run may proceed.
 *
 * Keeping the rule in one function means "usable" cannot mean one thing in the
 * planner and something slightly different in the orchestrator.
 */
export function isCypressInstallationUsable(
  installation: CypressInstallation,
): boolean {
  return (
    installation.detected &&
    installation.executable !== null &&
    blockingCypressIssues(installation.issues).length === 0
  );
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Everything planning needs that the request does not already carry.
 *
 * Two things, for two different reasons.
 *
 * The ambient environment is passed in rather than read here so planning stays a
 * pure function of its arguments — the adapter is never the place where
 * `process.env` is consulted, which is what lets a test prove that ambient
 * credentials are not inherited.
 *
 * `specPatterns` is passed in because the request carries a framework-agnostic
 * *selection* and only the layer that owns that vocabulary can turn it into
 * Cypress patterns. Resolving it here would mean guessing at another module's
 * shape, and a wrong guess runs every spec instead of the chosen ones. It is the
 * authority for what runs: the argument builder is given these patterns rather than
 * re-deriving them, so there is exactly one source for the selection.
 *
 * There is no secrets callback: resolved secret material arrives inside
 * `request.resolvedEnvironment` as the redacting `ResolvedSecrets` container, and
 * `entriesForFramework()` is named for this, its single legitimate caller.
 */
export interface CypressPlanOptions {
  readonly ambientEnvironment: Readonly<Record<string, string | undefined>>;
  /** Specs to run, resolved from the request's selection by the layer that owns it. */
  readonly specPatterns: readonly string[];
}

/**
 * A prepared launch.
 *
 * Treat the whole object as sensitive: `environment` holds resolved secret
 * material. It exists only long enough to reach the process utility and must never
 * be logged, persisted or embedded in an error message. `fingerprint` is what
 * leaves the process instead.
 */
export interface CypressInvocationPlan {
  readonly framework: FrameworkIdentity;
  /** Absolute path to the executable; the request already resolved the project. */
  readonly command: string;
  readonly arguments: readonly string[];
  /** Absolute; the child's working directory, taken from the request's root. */
  readonly workingDirectory: string;
  readonly environment: Readonly<Record<string, string>>;
  readonly timeout: {
    readonly overallMs: number;
    readonly terminationGraceMs: number;
  };
  /**
   * Digest over command, arguments, working directory and variable *names* only.
   *
   * Values are excluded deliberately: the fingerprint must be printable, and two
   * runs that differ solely in a secret must be indistinguishable to an auditor.
   */
  readonly fingerprint: string;
  readonly issues: readonly CypressAdapterIssue[];
}

/** Planning either produces a launchable plan or explains why it cannot. */
export type CypressPlanOutcome =
  | { readonly ok: true; readonly plan: CypressInvocationPlan }
  | { readonly ok: false; readonly issues: readonly CypressAdapterIssue[] };

/* -------------------------------------------------------------------------- */
/* Running                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * How output is retained.
 *
 * `file` writes captures into the run's output directory and references them;
 * `memory` keeps only size and digest. Neither path copies captured text into the
 * attempt record, which is what keeps a row small enough to store and safe enough
 * to share.
 *
 * A union rather than `{ mode; outputDirectory: string | null }`, because the nullable
 * form makes two illegal states representable: a file capture with nowhere to write, and a
 * memory capture that names a directory it will never use. Both would need a check at the
 * point of use, and the first one would eventually be missing — the failure being a run
 * that dies mid-suite rather than one that refuses to start.
 */
export type CypressCaptureOptions =
  | { readonly mode: "memory" }
  | { readonly mode: "file"; readonly outputDirectory: string };

/**
 * Everything `run` needs.
 *
 * A single object argument, so a field is added later without disturbing call
 * sites or their ordering.
 *
 * Lineage is here because the attempt record requires it and the process seam
 * cannot supply it: retries are a property of the invocation, not of the spawned
 * process. Supplying it once, at this boundary, is what lets the recorder stay
 * two-argument and keeps number-of-attempts out of the process measurement.
 */
export interface CypressRunInput {
  readonly request: CypressExecutionRequest;
  readonly plan: CypressInvocationPlan;
  readonly capture: CypressCaptureOptions;
  /** Retry position, reported by the adapter so the recorder can stay two-argument. */
  readonly lineage: ExecutionLineage;
  readonly cancellation: AbortSignal;
}

/**
 * A refusal.
 *
 * The invariant that justifies the type: **a refusal means nothing was launched**.
 * Anything that happened after the spawn call must return as an observation,
 * because the process really existed and its facts are evidence that must not be
 * discarded.
 */
export interface CypressRefusal {
  readonly kind: "refused";
  readonly failure: ExecutionFailure;
  /** Recorded even when the run never started, so history knows what was installed. */
  readonly frameworkVersion: string | null;
  readonly issues: readonly CypressAdapterIssue[];
}

/**
 * The adapter's answer: one observation, or a structured refusal.
 *
 * `run` does not reject. Every outcome, including "we could not even try", is a
 * value the caller can render — which is what makes the port usable from a CLI
 * without exception plumbing at every call site.
 *
 * The observation is the recorder's own type rather than a second, adapter-shaped
 * one. A parallel shape would describe the same run twice, and the two copies
 * would drift the first time a fact was added to either.
 *
 * A launching adapter always reports the framework verdict as `unknown` with
 * source `none`, because reading a report is not part of starting a process. That
 * gap is filled by a report reader that decorates the observation later — no port
 * change, no second adapter, and no field here that pretends a verdict exists.
 */
export type CypressRunOutcome =
  | { readonly kind: "completed"; readonly observation: ExecutionObservation }
  | CypressRefusal;

/* -------------------------------------------------------------------------- */
/* The port                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The Cypress adapter.
 *
 * `interpret` and `plan` are synchronous and side-effect free, so they can be
 * exercised with fixture literals and no installation on the machine. `run` is
 * the only operation with side effects, and only through the approved process
 * utility — a boundary a static test enforces rather than a convention.
 */
export interface CypressAdapter {
  readonly name: "cypress";

  /** Pure: turns gathered evidence into a descriptor with blocking issues made explicit. */
  interpret(evidence: CypressInstallationEvidence): CypressInstallation;

  /** Pure: builds the argument vector, the child environment and the fingerprint. */
  plan(
    request: CypressExecutionRequest,
    installation: CypressInstallation,
    options: CypressPlanOptions,
  ): CypressPlanOutcome;

  /** The only I/O, and only through the approved process utility. */
  run(input: CypressRunInput): Promise<CypressRunOutcome>;
}

/* -------------------------------------------------------------------------- */
/* Contract helpers                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Maps an adapter issue to the failure vocabulary shared by every layer.
 *
 * This table is the single place an adapter-level reason becomes a failure code,
 * so if the catalogue's spelling ever changes, exactly one switch changes with it.
 * Exhaustive by construction: a new issue code is a compile error here until it is
 * given a failure code, which stops untranslatable reasons from reaching reports.
 *
 * The split is between "there is nothing to launch" and "launching was attempted and
 * refused". A missing or unusable executable is the former and has a specific code of its
 * own; an unsupported version, an argument vector refused by the builder or an incomplete
 * environment are refusals decided before any process exists, so they map to the code that
 * says exactly that rather than to `PROCESS_SPAWN_FAILED`, which would claim a spawn that
 * never happened.
 *
 * Both argument codes land on the same failure code, and that is intended: whether the
 * vector was unrepresentable or merely too long, the run never started and nothing was
 * written. The distinction survives in the issue's own code, message and path, which is
 * where a reader looks first.
 */
export function failureCodeForAdapterIssue(
  issue: CypressAdapterIssue,
): ExecutionFailureCode {
  switch (issue.code) {
    case "cypress-not-installed":
    case "cypress-binary-missing":
      return "EXECUTABLE_NOT_FOUND";

    case "cypress-binary-not-executable":
      return "EXECUTABLE_NOT_EXECUTABLE";

    case "cypress-package-unreadable":
    case "cypress-version-unreadable":
    case "cypress-version-unsupported":
    case "cypress-arguments-invalid":
    case "cypress-arguments-too-large":
    case "cypress-environment-incomplete":
      return "EXECUTION_NOT_STARTED";

    case "cypress-process-unavailable":
      return "SPAWN_DENIED";

    default:
      return assertNever(issue.code);
  }
}
