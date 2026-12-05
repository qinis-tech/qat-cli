/**
 * Execution module surface.
 *
 * One rule governs this file: **what may cross the module boundary**. Everything a
 * sibling module is allowed to rely on is named here; everything else stays inside
 * `src/execution` and can be reshaped without touching a single caller.
 *
 * The boundary carries:
 *   • the means to *build* a request (input shapes plus two entry points),
 *   • the means to *record* an attempt (the observation input, the entry point, and the
 *     read-model types an attempt is made of),
 *   • the means to *run* a framework (the adapter port, the bridge that records a refusal,
 *     and the factory plus compatibility policy that make an implementation available),
 *   • the means to *read* a request and an attempt (the sealed values, their refusals,
 *     their provenance),
 *   • the projections that may leave the process (metadata, history summary, log lines),
 *   • the reference data other layers legitimately quote (defaults, limits, approved and
 *     reserved flags, the reserved-namespace exemption, the documented status table), so
 *     help text, documentation and tests never restate a value.
 *
 * It deliberately does not carry **mechanisms**: the classifier, the lifecycle builder,
 * the failure resolver, the argument builder and both sealing helpers stay inside. The
 * exclusions below are the interesting part of this file, because each one names the
 * second implementation that would appear if it were exported.
 *
 * Every entry point crosses for the same concrete reason: the composition root lives
 * outside this module, so dependency assembly has to be able to call them without reaching
 * into `./application`, and the run orchestrator has to be able to hold a port without
 * reaching into `./adapters`.
 */

/* -------------------------------------------------------------------------- */
/* Building a request                                                          */
/* -------------------------------------------------------------------------- */

export type {
  /** Time port; injected so `requestedAt` is deterministic under test. */
  Clock,
  /** Project-level configuration reduced to the slice execution consumes. */
  ExecutionConfigurationValues,
  /** The selected environment, already reduced to one profile by its own layer. */
  ExecutionEnvironmentInput,
  /** Loose input assembled by the CLI, configuration and environment layers. */
  ExecutionRequestInput,
  ExecutionRequestDependencies,
  /** Options exactly as the user expressed them; nothing trusted. */
  ExecutionUserOptions,
} from "./application/index.js";

export {
  /** The only supported way to describe a run; returns a value, never throws. */
  buildExecutionRequest,
  /** Binds a clock once, so callers do not thread the port through every layer. */
  createExecutionRequestBuilder,
} from "./application/index.js";

/* Not exported: `ExecutionRequestCandidate`, `ExecutionResolution`,
 * `ResolvedExecutionOptions` and the individual `validate*` rules. They are the intermediate
 * states between resolution and construction; handing them out invites a caller to seal an
 * unvalidated candidate, which is the one failure this pipeline exists to make impossible.
 *
 * Also not exported: the `CYPRESS_ARGUMENT_DIAGNOSTIC_CODES` catalogue and its per-rule
 * checks. They live inside the adapter's argument sub-module, are asserted by that module's
 * own tests, and reach a caller only as `CypressAdapterIssue` entries on a plan outcome. */

/* -------------------------------------------------------------------------- */
/* Recording an attempt                                                        */
/* -------------------------------------------------------------------------- */

export type {
  /**
   * Facts the process layer observed, with no judgement in them.
   *
   * The only shape a caller ever *fills in* on this side of the boundary. It carries no
   * status and no failure code, because those are derived — which is what keeps "the
   * reporter said it passed" from becoming a stored truth.
   */
  ExecutionObservation,
  /** Timing as measured by the process layer, without the request timestamp. */
  ExecutionTiming,
} from "./application/index.js";

export {
  /** Assembles, classifies, verifies and seals one attempt; never throws. */
  recordExecutionAttempt,
} from "./application/index.js";

/* Once an attempt exists, a reader has to be able to name its parts. These are read-model
 * types, not construction tools: nothing here lets a caller assemble, classify or seal an
 * attempt of its own. */
export type {
  BrowserIdentity,
  ClassificationBasis,
  ClassificationRuleId,
  ExecutionAttempt,
  ExecutionAttemptIssue,
  ExecutionAttemptIssueCode,
  /** A refusal is a value, not an exception. */
  ExecutionAttemptOutcome,
  ExecutionClassification,
  ExecutionFailure,
  ExecutionFailureCode,
  ExecutionFailurePhase,
  ExecutionLifecycle,
  ExecutionLineage,
  ExecutionOutputReference,
  ExecutionOutputReferences,
  ExecutionProcessFacts,
  ExecutionSummary,
  FrameworkIdentity,
  FrameworkName,
  FrameworkOutcome,
  FrameworkVerdict,
  FrameworkVerdictSource,
  OutputStream,
} from "./domain/index.js";

/* Not exported: `classifyExecution`, `CLASSIFICATION_RULE_TABLE`, `buildLifecycle`,
 * `createFailure`, `resolveFailureCode`, `toFailureCause`, `toExecutionErrorInfo`,
 * `isFramework*` and `isDurationSource`.
 *
 * Each of them is a *decision* rather than a shape. A caller that classifies on its own
 * has built a second precedence table; one that creates a failure has built a second
 * failure vocabulary; one that picks a duration source has built a second clock policy.
 * The attempt already carries every decision, so a reader never needs the machinery that
 * made it — and persistence maps `error` from the attempt rather than re-deriving it. */

/* -------------------------------------------------------------------------- */
/* Running a framework: the port                                               */
/* -------------------------------------------------------------------------- */

/**
 * The adapter contract crosses because it is consumed from outside this module on both
 * sides: the composition root wires an implementation, the run orchestrator holds one,
 * the CLI renders a refusal's issues, and the project layer produces the evidence an
 * adapter interprets.
 *
 * Exported exactly once, here — through `./application`. The adapter package deliberately
 * does not re-export it, so a caller cannot accidentally depend on "the Cypress adapter"
 * where it should depend on "an adapter".
 */
export type {
  /** The port itself. Three operations: interpret, plan, run. */
  CypressAdapter,
  /** A refusal, and the issues that explain it. */
  CypressRefusal,
  /** Observed facts or a structured refusal; `run` never rejects. */
  CypressRunOutcome,
  /** Everything `run` is given, including the lineage the recorder needs. */
  CypressRunInput,
  /** How captured output is retained: size and digest, never content. */
  CypressCaptureOptions,
  /** One reason the adapter will not launch, or a caveat worth recording. */
  CypressAdapterIssue,
  CypressAdapterIssueCode,
  CypressAdapterIssueSeverity,
  /** What the adapter is willing to launch, given evidence it did not gather. */
  CypressInstallation,
  /** Evidence the project layer gathered; passive, so discovery stays in one place. */
  CypressInstallationEvidence,
  /** What planning needs beyond the request: ambient environment, spec patterns. */
  CypressPlanOptions,
  /** A prepared launch. Treat as sensitive: it holds resolved secret material. */
  CypressInvocationPlan,
  /** Planning produces a launchable plan or explains why it cannot. */
  CypressPlanOutcome,
} from "./application/index.js";

export {
  /**
   * Turns an adapter refusal into a not-started attempt.
   *
   * Crosses because refusals are produced in the adapter layer and consumed in the
   * orchestration layer, so neither side can own the bridge between them. The invariant it
   * leans on is the adapter's: a refusal means nothing was launched.
   */
  recordAdapterRefusal,
} from "./application/index.js";

/* Not exported: `blockingCypressIssues`, `advisoryCypressIssues`,
 * `isCypressInstallationUsable`, `failureCodeForAdapterIssue` and the runtime list
 * `CYPRESS_ADAPTER_ISSUE_CODES`.
 *
 * The first three are predicates, and a caller that re-implements "may this run proceed"
 * or "which issues are worth recording" has built a second rule that will drift from the
 * planner's. The last two are policies: one maps adapter reasons onto the shared failure
 * vocabulary, the other exists so a test can prove every code is reachable. A caller that
 * needed either would be assembling a launch or translating a failure — and both belong to
 * a layer that already does so. */

/* -------------------------------------------------------------------------- */
/* Running a framework: the implementation                                     */
/* -------------------------------------------------------------------------- */

export {
  /** Assembles the adapter once; `interpret` and `plan` pure, `run` the only I/O. */
  createCypressAdapter,
  /** The support promise, quoted by health checks and documentation alike. */
  CYPRESS_ADAPTER_COMPATIBILITY,
  describeCypressCompatibility,
  recommendedCypressRange,
} from "./adapters/cypress/index.js";

export type {
  CypressAdapterDependencies,
  CypressAdapterCompatibility,
  /** The shared version engine's range check, injected at the composition root. */
  CypressVersionPredicate,
  /** The approved process utility, adapted to the seam's invoker shape. */
  CypressProcessInvoker,
  CypressProcessRequest,
  CypressProcessResult,
  CypressStreamCapture,
} from "./adapters/cypress/index.js";

/* Not exported: everything inside `./adapters/cypress/arguments` — the vector builder,
 * `buildCypressArguments`, `buildCypressEnvironment`, `buildInvocationPlan`,
 * `describeInvocationPlan`, `invokeCypress`, `toProcessRequest`, `toOutputReference`,
 * `toRunFacts`, `AMBIENT_PASSTHROUGH`, and the mapping table, value grammars and conflict
 * rules that produced them.
 *
 * The argument sub-module is the clearest case in the whole file for why this boundary
 * exists. A caller that could quote the mapping table would build argv of its own; a
 * caller that could quote `AMBIENT_PASSTHROUGH` would build a second environment
 * allow-list; a caller that could call the grammars would validate an argument vector a
 * second time, against a second opinion. Those three disagreements are exactly what the
 * adapter exists to prevent, and they would each begin as a one-line convenience import.
 *
 * The command-line ceiling is no longer among the exclusions. It was briefly an adapter
 * constant, and it is now reference data — `EXECUTION_LIMITS.maxArgumentBytes` — because a
 * limit is a fact that help text and documentation may quote, while a builder is a
 * mechanism. Anything inside the argument module that a caller genuinely needs follows the
 * same route: if it is a fact, it moves into `domain` and is exported below; if it is a
 * step, it stays here.
 *
 * Tests reach all of it through the adapter package's own barrel, which is the only import
 * path that is allowed to name an implementation. */

/* -------------------------------------------------------------------------- */
/* Reading a request                                                           */
/* -------------------------------------------------------------------------- */

export type {
  ApprovedCypressFlag,
  BrowserSelection,
  CypressArgument,
  /** The validated, fully resolved Cypress request. Not `ExecutionRequest`. */
  CypressExecutionRequest,
  ExecutionRequestContractVersion,
  ExecutionRequestIssue,
  ExecutionRequestIssueCode,
  /** A refusal is a value, not an exception. */
  ExecutionRequestOutcome,
  ExecutionRequestProvenance,
  OptionSource,
} from "./domain/index.js";

/* `ExecutionMode`, `ExecutionStatus`, `ExecutionOptions`, `SpecSelection`,
 * `ResolvedExecutionEnvironment`, `ExecutionErrorInfo`, `ExecutionId`, `IsoTimestamp` and
 * `EnvironmentId` are deliberately absent: they belong to `core/domain` and are imported
 * from there by every layer, so the tool keeps one definition rather than a copy per
 * module. */

/* -------------------------------------------------------------------------- */
/* Projections                                                                 */
/* -------------------------------------------------------------------------- */

export type {
  /** Redaction-safe request projection: names, flags and timings — no values. */
  ExecutionMetadata,
  /** The documented shape of one status, for docs and help text generation. */
  ExecutionStatusShape,
} from "./domain/index.js";

export {
  /** Projects a request: names, flags, timings. Safe to persist or paste. */
  toExecutionMetadata,
  /** Single safe log line for a request, from validated tokens and counts only. */
  describeExecutionRequest,
  /** Projects an attempt for a run history row. Safe to persist or paste. */
  toExecutionSummary,
  /** Single safe log line for an attempt, from the status and counts only. */
  describeExecutionAttempt,
  /** Human text for a status, so the CLI does not invent its own wording. */
  describeExecutionStatus,
} from "./domain/index.js";

/* Not exported: `sealExecutionRequest`, `sealContract` and `toCoreExecutionRequest`.
 * Sealing belongs to the layer that just finished validating, and the hand-off to the
 * framework-agnostic `ExecutionRequest` is this module's own business — the run
 * orchestrator that arrives with the process layer consumes it internally.
 *
 * The rule is worth stating plainly because it is the one most easily eroded: a helper
 * exported "in case someone needs it" ends up needing an exclusion note of its own, and
 * the note is the apology for a boundary that was never really drawn. Lifting either of
 * these into the barrel is a one-line change the day a genuine outside caller appears. */

/* -------------------------------------------------------------------------- */
/* Reference data                                                              */
/* -------------------------------------------------------------------------- */

export {
  APPROVED_CYPRESS_ARGUMENTS,
  APPROVED_CYPRESS_FLAGS,
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  EXECUTION_DEFAULTS,
  EXECUTION_FAILURE_CATALOGUE,
  EXECUTION_LIMITS,
  EXECUTION_OPTION_KEYS,
  EXECUTION_OPTIONS_WITHOUT_DEFAULT,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  EXECUTION_STATUS_SHAPES,
  RESERVED_CYPRESS_FLAGS,
  RESERVED_ENVIRONMENT_VARIABLE_PREFIXES,
  RESERVED_FLAG_OWNERS,
} from "./domain/index.js";

export type {
  ApprovedCypressArgumentPolicy,
  ExecutionDefaults,
  ReservedCypressFlag,
} from "./domain/index.js";

/* Why these and not the guards beside them: a table is a fact, a guard is a policy. Help
 * text, documentation and tests quote the tables so a number or a message has exactly one
 * home; the guards would let a caller build a second, weaker check next to the one the
 * pipeline already applies. Persistence reading a stored code back should validate it in
 * its own row schema, where the row shape is known. */

/* -------------------------------------------------------------------------- */
/* Reserved for later slices of the module                                     */
/* -------------------------------------------------------------------------- */

/**
 * `./process` and `./metadata` are not exported. They arrive when argv materialisation and
 * run persistence are implemented, and each will be added here explicitly — so "is this
 * allowed to cross the module boundary?" always has exactly one place to answer it.
 *
 * One decision is recorded here in advance, because it will be tempting to skip:
 * downstream reporting and persistence are specified to consume the framework-agnostic
 * `core/domain` `ExecutionResult`, not `ExecutionAttempt`. If a consumer one day needs a
 * field that only the attempt carries, that is evidence the core result has a gap to
 * close — not permission to widen this boundary. The summary projection is the supported
 * way to hand attempt-shaped data to a history table until that decision is taken
 * deliberately.
 */
