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
 * That is why each pipeline exposes exactly its entry point: `buildExecutionRequest`
 * describes a run, `recordExecutionAttempt` records one, and `recordAdapterRefusal`
 * records a run that never started. The individual validation rules, the precedence
 * resolver, the argument pairing function, `verifyExecutionAttempt` and the candidate
 * shapes stay out. They are internals of a single stage, and promoting them would freeze
 * a private decomposition into the tool's public surface — the tax that makes a later
 * refactor look like a breaking change. The verifier in particular has exactly one
 * legitimate external caller: the contract test, which reaches it through its module file
 * like every other granular rule.
 *
 * The layer carries no vocabulary of its own beyond its *inputs*: the sealed request is
 * `CypressExecutionRequest` from the domain layer, the attempt is `ExecutionAttempt`, and
 * the mode, option, selection and environment shapes all come from `core/domain`.
 * Nothing here is re-exported from those places, because a second home for a name is the
 * home that drifts.
 *
 * Note the shape of the pipelines, which is deliberate:
 *
 *   describe:  input → resolve → validate → seal          (build.ts)
 *   record:    observation → classify → verify → seal     (record.ts)
 *   refuse:    refusal → synthesised observation → record (refusal.ts)
 *
 * The third is not a fourth pipeline: it is a bridge into the second, and it exists so
 * the classifier never has to learn about refusals. A run that never started is still an
 * outcome, and history is not allowed to have holes.
 *
 * `ExecutionObservation` is exported because it is the *input* to the second pipeline —
 * the process adapter, in another layer entirely, has to be able to name the shape it
 * fills in. `ExecutionRequestCandidate` is not exported, because it is the intermediate
 * form of the first pipeline and nothing outside it should ever hold one.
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

export type {
  /**
   * Facts the process adapter observed, with no judgement in them.
   *
   * Exported because the adapter lives in a different layer and must name this shape
   * when it calls the recorder. It contains no classification, no status and no failure
   * code: those are derived, which is what keeps "the reporter said it passed" from
   * becoming a stored truth.
   */
  ExecutionObservation,
  /**
   * Timing as measured by the process layer, without the request timestamp.
   *
   * That field is inherited from the request during assembly, so the request and the
   * attempt can never name two different instants for the same moment.
   */
  ExecutionTiming,
} from "./record.js";

/* -------------------------------------------------------------------------- */
/* The adapter port                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The contract an adapter implements, and the shapes its callers must name.
 *
 * This is the one place the rule above bends, and for a structural reason rather than a
 * convenient one: unlike a validation rule, these types are *consumed from outside this
 * layer*. The composition root has to wire an implementation, the orchestrator has to
 * call `run`, and the CLI has to render a refusal's issues. None of those can do their
 * job without naming the port.
 *
 * The two predicates that live beside these types — `isCypressInstallationUsable` and
 * `failureCodeForAdapterIssue` — are deliberately **not** exported here. They are rules
 * applied by the adapter implementation, which imports its contract file directly, and
 * a rule is not a shape a caller names.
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
  /** What planning needs beyond the request: the ambient environment, spec patterns. */
  CypressPlanOptions,
  /** A prepared launch. Treat as sensitive: it holds resolved secret material. */
  CypressInvocationPlan,
  /** Planning produces a launchable plan or explains why it cannot. */
  CypressPlanOutcome,
} from "./ports.js";

/* -------------------------------------------------------------------------- */
/* Describing a run                                                            */
/* -------------------------------------------------------------------------- */

export {
  /** The only supported way to describe a run; returns a value, never throws. */
  buildExecutionRequest,
  /** Binds a clock once, so callers do not thread the port through every layer. */
  createExecutionRequestBuilder,
} from "./build.js";

/* -------------------------------------------------------------------------- */
/* Recording what happened                                                     */
/* -------------------------------------------------------------------------- */

export {
  /** Assembles, classifies, verifies and seals one attempt; never throws. */
  recordExecutionAttempt,
} from "./record.js";

/* -------------------------------------------------------------------------- */
/* Recording a run that never happened                                         */
/* -------------------------------------------------------------------------- */

export {
  /**
   * Turns an adapter refusal into a not-started attempt.
   *
   * Exported because refusals are produced by the adapter layer and consumed by the
   * orchestration layer, so neither side can own the bridge between them. The invariant
   * it leans on is the adapter's: a refusal means nothing was launched.
   */
  recordAdapterRefusal,
} from "./refusal.js";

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
