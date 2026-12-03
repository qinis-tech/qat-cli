/**
 * Public surface of the execution application layer.
 *
 * Same doctrine as `../domain/index.ts`, applied one level in:
 *
 *   • **the barrel is the cross-module API** — what the composition root, the CLI and
 *     the tests outside this module may rely on;
 *   • **the module file is the unit-test seam** — granular rules are imported directly
 *     by the test that exercises them.
 *
 * That is why `buildExecutionRequest` is here while the nine validation rules, the
 * argument pairing function and the candidate shapes are not. They are internals of a
 * single stage, and promoting them would freeze a private decomposition into the tool's
 * public surface — the tax that makes a later refactor look like a breaking change.
 *
 * The layer carries no vocabulary of its own beyond its *inputs*: the sealed request is
 * `CypressExecutionRequest` from the domain layer, and the mode, option, selection and
 * environment shapes all come from `core/domain`. Nothing here is re-exported from those
 * places, because a second home for a name is the home that drifts.
 */

/* -------------------------------------------------------------------------- */
/* Shapes a caller must be able to name                                        */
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
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* The pipeline                                                                */
/* -------------------------------------------------------------------------- */

export {
  /** The only supported way to describe a run; returns a value, never throws. */
  buildExecutionRequest,
  /** Binds a clock once, so callers do not thread the port through every layer. */
  createExecutionRequestBuilder,
} from "./build.js";

/* -------------------------------------------------------------------------- */
/* Compile-time guarantee, named so it is not deleted as an unused alias       */
/* -------------------------------------------------------------------------- */

export type {
  /**
   * Fails to compile when the candidate stops mirroring the sealed request.
   *
   * Appears in no signature: its only job is to make "a new request field without a
   * validation rule" a build error. Naming it here records that intent next to the
   * layer it protects, so a future cleanup does not remove it as dead code.
   */
  CandidateShapeCoverage,
} from "./contracts.js";
