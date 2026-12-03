/**
 * Execution module surface.
 *
 * One rule governs this file: **what may cross the module boundary**. Everything a
 * sibling module is allowed to rely on is named here; everything else stays inside
 * `src/execution` and can be reshaped without touching a single caller.
 *
 * The boundary carries:
 *   • the means to *build* a request (input shapes plus two entry points),
 *   • the means to *read* a request (the sealed value, its refusals, its provenance),
 *   • the projections that may leave the process (metadata, log summary),
 *   • the reference data other layers legitimately quote (defaults, limits, approved
 *     and reserved flags), so help text, documentation and tests never restate a number.
 *
 * It deliberately does not carry mechanisms, and the exclusions are the interesting
 * part of this file — see the notes beneath each section.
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
 * and the nine `validate*` rules. They are the intermediate states between resolution and
 * construction; handing them out invites a caller to seal an unvalidated candidate, which
 * is the one failure this pipeline exists to make impossible. */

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

/* `ExecutionMode`, `ExecutionOptions`, `SpecSelection`, `ResolvedExecutionEnvironment`,
 * `ExecutionId`, `IsoTimestamp` and `EnvironmentId` are deliberately absent: they belong
 * to `core/domain` and are imported from there by every layer, so the tool keeps one
 * definition rather than a copy per module. */

/* -------------------------------------------------------------------------- */
/* Projections                                                                 */
/* -------------------------------------------------------------------------- */

export type { ExecutionMetadata } from "./domain/index.js";

export {
  /** Redaction-safe persistence projection: names, flags, timings — no values. */
  toExecutionMetadata,
  /** Single safe log line, built from validated tokens and counts only. */
  describeExecutionRequest,
} from "./domain/index.js";

/* Not exported: `sealExecutionRequest` and `toCoreExecutionRequest`. Sealing belongs to
 * the builder, and the hand-off to `ExecutionRequest` is this module's own business — the
 * run orchestrator that arrives with the process layer consumes it internally. Lifting
 * either into this barrel is a one-line change if a genuine outside caller appears; making
 * it available pre-emptively is how `brands` ended up needing an exclusion note of its own. */

/* -------------------------------------------------------------------------- */
/* Reference data                                                              */
/* -------------------------------------------------------------------------- */

export {
  APPROVED_CYPRESS_ARGUMENTS,
  APPROVED_CYPRESS_FLAGS,
  EXECUTION_DEFAULTS,
  EXECUTION_LIMITS,
  EXECUTION_OPTION_KEYS,
  EXECUTION_OPTIONS_WITHOUT_DEFAULT,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  RESERVED_CYPRESS_FLAGS,
  RESERVED_ENVIRONMENT_VARIABLE_PREFIXES,
  RESERVED_FLAG_OWNERS,
} from "./domain/index.js";

export type {
  ApprovedCypressArgumentPolicy,
  ExecutionDefaults,
  ReservedCypressFlag,
} from "./domain/index.js";

/* Not exported: the membership guards (`isApprovedCypressFlag`, `isReservedCypressFlag`,
 * `isFlagToken`, `isReservedEnvironmentVariableName`) and `assertNever`. They are invariants
 * of the contract, not API: a caller that starts asking "is this flag allowed?" outside the
 * pipeline is building a second, weaker policy next to the one the schema already applies. */

/* -------------------------------------------------------------------------- */
/* Reserved for later slices of the module                                     */
/* -------------------------------------------------------------------------- */

/**
 * `./process`, `./adapters` and `./metadata` are not exported yet. They arrive when argv
 * materialisation, the Cypress invocation and run persistence are implemented, and each
 * will be added here explicitly — so "is this allowed to cross the module boundary?" always
 * has exactly one place to answer it.
 */
