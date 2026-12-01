/**
 * Public surface of the diagnostic engine.
 *
 * Everything outside `src/diagnostics/engine/` imports from here and nowhere else.
 * Three rules make that boundary worth enforcing:
 *
 *  • Explicit, named exports only. `export *` would make this file's contents a
 *    side effect of whatever the implementation modules happen to export, so a
 *    helper added for one internal caller would silently become public API — and a
 *    name collision would be resolved by whichever module happened to be listed
 *    last, at load time, in production.
 *
 *  • Nothing here reaches into the checks, the CLI or presentation. The engine
 *    executes and aggregates; if a consumer could import a rule module through
 *    this barrel, the boundary that keeps the orchestrator ignorant of check
 *    internals would be decorative.
 *
 *  • Types are re-exported with `export type` so they vanish at compile time. The
 *    engine is loaded on every CLI invocation; pulling runtime code in for a name
 *    that only appears in a signature is a cost paid for nothing.
 *
 * The order below is the order a reader should meet the engine in: vocabulary,
 * then the set of checks, then what will run, then how one runs, then the numbers,
 * then the one function a caller actually needs.
 */

/* Contracts — the vocabulary every collaborator shares. */
export type {
  DiagnosticCheck,
  ExecutionPlan,
  PlanDefect,
  PlannedCheck,
  PlannedSkipReason,
  PlanResult,
  TimeoutPolicy,
} from "./contracts.js";

/* Registry — which checks exist, and the rules for joining that set. */
export { CheckRegistrationError, createRegistry } from "./registry.js";
export type { DiagnosticRegistry, RegistrationIssue } from "./registry.js";

/* Planning — what will run, in what order, and what is skipped before anything runs. */
export { planExecution } from "./plan.js";
export type { PlanExecutionInput } from "./plan.js";

/* Execution — one check, its outcome, and the conversion of a planned skip. */
export { resolveTimeout, runCheck, skipFromPlan } from "./runner.js";
export type {
  CheckClockPort,
  CheckLoggerPort,
  RunnablePlannedCheck,
} from "./runner.js";

/* Deadline — budget arithmetic only; measurement lives in the runner. */
export {
  MIN_USEFUL_SLICE_MS,
  createDeadline,
  unboundedDeadline,
} from "./deadline.js";
export type { Deadline } from "./deadline.js";

/* Policy — the numbers the engine enforces, validated at construction. */
export {
  DEFAULT_CATEGORY_TIMEOUT_MS,
  DEFAULT_CHECK_TIMEOUT_MS,
  DEFAULT_RUN_BUDGET_MS,
  DEFAULT_TIMEOUT_POLICY,
  MAX_CHECK_TIMEOUT_MS,
  createTimeoutPolicy,
} from "./policy.js";
export type { TimeoutPolicyOverrides } from "./policy.js";

/**
 * Orchestration — the entry point the application layer calls.
 *
 * Last, because everything above exists to make this one function correct,
 * bounded and testable.
 *
 * `runDiagnostics` is synchronous: a check is a pure function of evidence gathered
 * beforehand, so the whole walk completes before the call returns. A caller whose
 * command handler is already `async` simply does not await this.
 */
export { DiagnosticCatalogueError, runDiagnostics } from "./orchestrator.js";
export type { RunDiagnosticsOptions } from "./orchestrator.js";
