/**
 * Public surface of the Cypress execution domain.
 *
 * Named re-exports on purpose — no `export *` — so the module's contract is
 * reviewable in one screen and an internal helper cannot become de-facto public by
 * being added to a file. If something is missing here, it is not part of the
 * domain's promise.
 *
 * Import order mirrors the reading order of the design:
 *   contracts → policy → defaults → request
 *
 * Vocabulary that belongs to the shared domain is *not* re-exported here:
 * `ExecutionMode`, `ExecutionOptions`, `SpecSelection`, `ResolvedExecutionEnvironment`,
 * `BaseUrlSource`, `ExecutionId`, `IsoTimestamp` and `EnvironmentId` all live in
 * `core/domain`. Re-exporting them would give every name two homes, and the second
 * home is always the one that drifts.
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
  sealExecutionRequest,
  toCoreExecutionRequest,
  toExecutionMetadata,
} from "./request.js";

/**
 * `sealExecutionRequest` is exported for the layer above — the request builder —
 * and for tests that assert immutability. It is module-internal by contract: only
 * the builder may seal, because sealing a candidate that skipped validation would
 * produce a frozen request that is wrong rather than an error that is useful.
 *
 * The outer barrel (`src/execution/index.ts`) drops it, along with the policy
 * guards, so nothing outside `src/execution` can freeze a request of its own.
 */
