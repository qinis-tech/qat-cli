/**
 * Public surface of the Cypress execution domain.
 *
 * Named re-exports on purpose — no `export *` — so the module's contract is
 * reviewable in one screen and an internal helper cannot become de-facto public by
 * being added to a file. If something is missing here, it is not part of the
 * domain's promise.
 *
 * Import order mirrors the reading order of the design, and the dependency order of
 * the files themselves:
 *   contracts → policy → defaults → request → lifecycle → classify → failure → result
 *
 * `request` depends only on `contracts` and `defaults`. `failure` names a rule id, so
 * it reads `classify`. `result` reads all three, because an attempt is a status plus a
 * failure plus a timing. Keeping the order the same as the dependency graph means a
 * cycle cannot be introduced by moving one section up.
 *
 * Vocabulary that belongs to the shared domain is *not* re-exported here:
 * `ExecutionMode`, `ExecutionStatus`, `ExecutionOptions`, `SpecSelection`,
 * `ResolvedExecutionEnvironment`, `BaseUrlSource`, `ExecutionErrorInfo`, `ExecutionId`,
 * `IsoTimestamp` and `EnvironmentId` all live in `core/domain`. Re-exporting them would
 * give every name two homes, and the second home is always the one that drifts.
 */

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

export type {
  ApprovedCypressFlag,
  BrowserSelection,
  CypressArgument,
  /** The validated, fully resolved Cypress request. Not `ExecutionRequest`. */
  CypressExecutionRequest,
  ExecutionMetadata,
  ExecutionOptionKey,
  ExecutionRequestContractVersion,
  ExecutionRequestIssue,
  ExecutionRequestIssueCode,
  ExecutionRequestOutcome,
  ExecutionRequestProvenance,
  OptionSource,
} from "./contracts.js";

export {
  APPROVED_CYPRESS_FLAGS,
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  assertNever,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Allowed surface, reserved namespaces and limits                             */
/* -------------------------------------------------------------------------- */

export {
  APPROVED_CYPRESS_ARGUMENTS,
  EXECUTION_LIMITS,
  RESERVED_CYPRESS_FLAGS,
  RESERVED_ENVIRONMENT_VARIABLE_PREFIXES,
  RESERVED_FLAG_OWNERS,
  isApprovedCypressFlag,
  isFlagToken,
  isReservedCypressFlag,
  isReservedEnvironmentVariableName,
} from "./policy.js";

export type {
  ApprovedCypressArgumentPolicy,
  ReservedCypressFlag,
} from "./policy.js";

/* -------------------------------------------------------------------------- */
/* Defaults                                                                    */
/* -------------------------------------------------------------------------- */

export {
  EXECUTION_DEFAULTS,
  EXECUTION_OPTIONS_WITHOUT_DEFAULT,
} from "./defaults.js";

export type {
  DefaultedOptionKey,
  DefaultsCoverage,
  ExecutionDefaults,
} from "./defaults.js";

/* -------------------------------------------------------------------------- */
/* Sealing, projection and hand-off                                            */
/* -------------------------------------------------------------------------- */

export {
  describeExecutionRequest,
  sealContract,
  sealExecutionRequest,
  toCoreExecutionRequest,
  toExecutionMetadata,
} from "./request.js";

/**
 * Both sealing helpers are exported for the layer above — the request builder and the
 * attempt recorder — and for tests that assert immutability. They are module-internal
 * by contract: only a layer that has just finished validating may seal, because sealing
 * a candidate that skipped validation produces a frozen value that is wrong rather than
 * an error that is useful.
 *
 * The outer barrel (`src/execution/index.ts`) drops both, along with the policy guards,
 * so nothing outside `src/execution` can freeze a contract of its own.
 *
 * `sealContract` is the general form and exists so the attempt record reuses the exact
 * same recursive walk as the request: two implementations would eventually disagree
 * about arrays or about self-freezing containers such as `ResolvedSecrets`, and the
 * disagreement would be invisible until something mutated a value that was supposed to
 * be history.
 */

/* -------------------------------------------------------------------------- */
/* Lifecycle and timing                                                        */
/* -------------------------------------------------------------------------- */

export {
  DURATION_SOURCES,
  EXECUTION_STATUS_SHAPES,
  buildLifecycle,
  describeExecutionStatus,
  executionStatusShape,
  hasMeasuredDuration,
  isDurationSource,
} from "./lifecycle.js";

export type {
  DurationSource,
  ExecutionLifecycle,
  ExecutionLifecycleInput,
  ExecutionStatusShape,
} from "./lifecycle.js";

/* -------------------------------------------------------------------------- */
/* Classification                                                              */
/* -------------------------------------------------------------------------- */

export {
  CLASSIFICATION_BASES,
  CLASSIFICATION_RULES,
  CLASSIFICATION_RULE_TABLE,
  INTERRUPT_SIGNALS,
  classifyExecution,
  describeClassificationRule,
  isClassificationBasis,
  isClassificationRuleId,
} from "./classify.js";

export type {
  ClassificationBasis,
  ClassificationObservation,
  ClassificationRuleId,
  ExecutionClassification,
} from "./classify.js";

/**
 * `CLASSIFICATION_RULE_TABLE` is exported as documentation-as-data: contract tests pin
 * its order against `CLASSIFICATION_RULES`, and the architecture doc renders its
 * summaries. Its element type is intentionally anonymous, because no consumer needs to
 * name a rule — they read `id`, `status`, `basis` and `summary` structurally. Exporting
 * the interface would invite consumers to build rules of their own, which would put a
 * second precedence table in play.
 */

/* -------------------------------------------------------------------------- */
/* Failure                                                                     */
/* -------------------------------------------------------------------------- */

export {
  EXECUTION_FAILURE_CATALOGUE,
  EXECUTION_FAILURE_CODES,
  EXECUTION_FAILURE_PHASES,
  createFailure,
  describeFailure,
  isExecutionFailureCode,
  isExecutionFailurePhase,
  resolveFailureCode,
  toExecutionErrorInfo,
  toFailureCause,
} from "./failure.js";

export type {
  ExecutionFailure,
  ExecutionFailureCause,
  ExecutionFailureCode,
  ExecutionFailurePhase,
  FailureResolutionInput,
} from "./failure.js";

/* -------------------------------------------------------------------------- */
/* The attempt record                                                          */
/* -------------------------------------------------------------------------- */

export {
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  FRAMEWORK_NAMES,
  FRAMEWORK_OUTCOMES,
  FRAMEWORK_VERDICT_SOURCES,
  describeExecutionAttempt,
  isFrameworkName,
  isFrameworkOutcome,
  isFrameworkVerdictSource,
  toExecutionSummary,
} from "./result.js";

export type {
  BrowserIdentity,
  ExecutionAttempt,
  ExecutionAttemptContractVersion,
  ExecutionAttemptIssue,
  ExecutionAttemptIssueCode,
  ExecutionAttemptOutcome,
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
} from "./result.js";
