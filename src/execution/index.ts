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
 *   • the means to *read* a request and an attempt (the sealed values, their refusals,
 *     their provenance),
 *   • the projections that may leave the process (metadata, history summary, log lines),
 *   • the reference data other layers legitimately quote (defaults, limits, approved and
 *     reserved flags, the documented status table), so help text, documentation and tests
 *     never restate a value.
 *
 * It deliberately does not carry **mechanisms**: the classifier, the lifecycle builder,
 * the failure resolver and both sealing helpers stay inside. The exclusions below are the
 * interesting part of this file, because each one names the second implementation that
 * would appear if it were exported.
 *
 * Both entry points cross for the same concrete reason: the composition root lives
 * outside this module, so dependency assembly has to be able to call them without
 * reaching into `./application`.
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

/* Not exported: `ExecutionRequestCandidate`, `ExecutionResolution`, `ResolvedExecutionOptions`
 * and the individual `validate*` rules. They are the intermediate states between
 * resolution and construction; handing them out invites a caller to seal an unvalidated
 * candidate, which is the one failure this pipeline exists to make impossible. */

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
 * `./process`, `./adapters` and `./metadata` are not exported yet. They arrive when argv
 * materialisation, the Cypress invocation and run persistence are implemented, and each
 * will be added here explicitly — so "is this allowed to cross the module boundary?"
 * always has exactly one place to answer it.
 *
 * One decision is recorded here in advance, because it will be tempting to skip:
 * downstream reporting and persistence are specified to consume the framework-agnostic
 * `core/domain` `ExecutionResult`, not `ExecutionAttempt`. If a consumer one day needs a
 * field that only the attempt carries, that is evidence the core result has a gap to
 * close — not permission to widen this boundary. The summary projection is the supported
 * way to hand attempt-shaped data to a history table until that decision is taken
 * deliberately.
 */
