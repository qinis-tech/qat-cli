/**
 * The Cypress adapter package surface.
 *
 * One import site for the composition root, and a deliberate answer to "what may
 * the rest of the product see?" Everything below is a promise: it can be used
 * outside this folder, so moving or renaming it is a breaking change within the
 * codebase.
 *
 * ## What is deliberately not exported
 *
 * The port itself. `CypressAdapter`, `CypressInstallation`, `CypressInvocationPlan`,
 * `CypressRunInput` and their neighbours live in `application/ports.ts` and must be
 * imported from there. Re-exporting the contract through its implementation would
 * let a caller depend on "the Cypress adapter" where it should depend on "an
 * adapter", which is the one dependency direction this package exists to protect.
 *
 * `ExecutionObservation` is likewise absent: it belongs to the recorder, and the
 * adapter only fills it in.
 *
 * ## Why named exports rather than `export *`
 *
 * A wildcard re-export publishes whatever a module happens to add — a helper that
 * was meant to be private becomes public the moment somebody writes `export`
 * instead of `function`, with no review step anywhere. Naming each symbol keeps the
 * surface auditable and makes widening it a decision someone makes on purpose.
 *
 * The cost is that a genuinely new public symbol must be added here. That is the
 * intended friction: it is the same rule the rest of the codebase applies to
 * defaults and configuration fields.
 */

/* -------------------------------------------------------------------------- */
/* The factory                                                                */
/* -------------------------------------------------------------------------- */

/**
 * The only symbol production code needs. `interpret` and `plan` are pure;
 * `run` is the single I/O path, and it reaches a process only through the
 * injected invoker.
 */
export { createCypressAdapter } from "./adapter.js";
export type { CypressAdapterDependencies } from "./adapter.js";

/* -------------------------------------------------------------------------- */
/* Compatibility policy                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The support promise, exported because it is read by more than the adapter:
 * project health checks and the documentation contract test both need the same
 * declaration, and a second copy of a supported-version range is two opinions.
 */
export {
  CYPRESS_ADAPTER_COMPATIBILITY,
  describeCypressCompatibility,
  recommendedCypressRange,
} from "./compatibility.js";
export type { CypressAdapterCompatibility } from "./compatibility.js";

/* -------------------------------------------------------------------------- */
/* Interpretation                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Exported for tests and for the composition root's wiring, which supplies the
 * shared version engine's predicate. Neither is a Cypress flag: the predicate is a
 * dependency, not a detail of this package.
 */
export { interpretInstallation } from "./installation.js";
export type {
  InstallationInterpretationOptions,
  CypressVersionPredicate,
} from "./installation.js";

/* -------------------------------------------------------------------------- */
/* Planning                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Pure builders, exported so the argument vector, the child environment and the
 * safe plan summary can be asserted directly. A mistake in any of them is a run
 * that behaves differently from the plan an auditor saw, which deserves a test
 * rather than a comment.
 */
export {
  buildCypressArguments,
  buildCypressEnvironment,
  buildInvocationPlan,
  describeInvocationPlan,
  AMBIENT_PASSTHROUGH,
  MAX_ARGUMENT_BYTES,
} from "./invocation.js";
export type {
  CypressInvocationInput,
  CypressArgumentConstruction,
  CypressEnvironmentConstruction,
} from "./invocation.js";

/* -------------------------------------------------------------------------- */
/* Process seam                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Exported mainly for tests and for authors of a fake invoker: the request and
 * result shapes are what a double has to satisfy, and the translation functions
 * are total, so they can be exercised without a process. Production code reaches
 * this seam through `createCypressAdapter` and nothing else.
 */
export {
  invokeCypress,
  toProcessRequest,
  toOutputReference,
  toRunFacts,
} from "./process-adapter.js";
export type {
  CypressProcessInput,
  CypressProcessInvoker,
  CypressProcessRequest,
  CypressProcessResult,
  CypressRunFacts,
  CypressStreamCapture,
} from "./process-adapter.js";
