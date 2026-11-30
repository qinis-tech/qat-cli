/**
 * Running the catalogue.
 *
 * Facts in, report out. No filesystem, no stream, and no clock of consequence —
 * which is what lets every scenario in the catalogue be verified from a literal,
 * including the skipped ones, which are the hardest to arrange against a real disk.
 *
 * ## This is an entry point, not an executor
 *
 * The execution model lives in `../engine`: the planner decides what runs and what
 * is skipped, the runner turns one verdict into one outcome, and the orchestrator
 * walks the plan. This file used to contain a second copy of all three.
 *
 * Two executors of one model do not stay equal. They had already drifted: the old
 * copy here turned an advisory check's `fail` into `warned`, while the runner
 * trusted the catalogue invariant and let it through as `failed` — a difference
 * that decides whether a CI job stops. Whichever rule is right, it must exist
 * once.
 *
 * | Was here                          | Now                                     |
 * | --------------------------------- | --------------------------------------- |
 * | iterate `CHECKS` in order         | `engine/plan.ts`                        |
 * | skip on a failed precondition     | `engine/orchestrator.ts`                |
 * | skip on evidence that was not gathered | `engine/plan.ts`                   |
 * | verdict → outcome mapping         | `engine/runner.ts`                      |
 * | throw when a precondition was never concluded | `DiagnosticCatalogueError` |
 *
 * ## Why the defaults are pure
 *
 * The engine wants a clock and a logger. Here they are a frozen clock at `0` and a
 * silent logger, so the walk is deterministic and free of I/O: with a clock that
 * never advances, no check is ever budget-skipped, the report depends on the facts
 * alone, and a test can assert an exact outcome list without controlling time.
 *
 * A caller that does want category filtering, timing or logging passes options.
 */

import type {
  CheckCategory,
  DoctorReport,
} from "../../core/application/checks.js";
import {
  DEFAULT_TIMEOUT_POLICY,
  runDiagnostics,
  type CheckClockPort,
  type CheckLoggerPort,
  type TimeoutPolicy,
} from "../engine/index.js";

import type { CheckFacts } from "./contracts.js";
import { CHECKS } from "./rules.js";

/**
 * A clock that never advances.
 *
 * Not a stub for convenience: it is what makes this entry point pure. The engine
 * only reads a clock to decide whether the run budget is spent, and a clock that
 * stands still means that question is always answered the same way — so a report
 * built from literals is byte-identical every run.
 */
const STILL_CLOCK: CheckClockPort = Object.freeze({ now: () => 0 });

/**
 * A logger that discards events.
 *
 * The default because this entry point's contract is "no stream". A caller that
 * wants traceability passes a real logger; a caller that does not should not have
 * to construct a sink to avoid one being chosen for them.
 */
const SILENT_LOGGER: CheckLoggerPort = Object.freeze({
  checkStarted: () => undefined,
  checkFinished: () => undefined,
});

export interface RunChecksOptions {
  /** Requested categories. An empty list means "no category filter". */
  readonly categories?: readonly CheckCategory[];
  readonly clock?: CheckClockPort;
  readonly logger?: CheckLoggerPort;
  readonly policy?: TimeoutPolicy;
}

/**
 * Runs every check the facts permit, in catalogue order.
 *
 * @param facts Whatever evidence the caller gathered. A group that is absent makes
 *   the checks requiring it skip, which is reported rather than hidden — an empty
 *   report would be indistinguishable from a healthy project.
 * @param options Filtering, timing and logging. Omitted means pure and silent,
 *   with no budget pressure.
 * @returns One outcome per check, in declaration order — which is the order a
 *   reader fixes things in.
 * @throws {DiagnosticCatalogueError} only when the catalogue contradicts itself.
 *   That is a defect in this layer rather than a condition of a project, so it must
 *   be loud in both directions: reporting it as a finding would put a programmer's
 *   mistake into a user's terminal, and skipping it would let a check run as though
 *   the gate it depends on had passed.
 */
export function runChecks(
  facts: CheckFacts,
  options: RunChecksOptions = {},
): DoctorReport {
  return runDiagnostics({
    checks: CHECKS,
    facts,
    categories: options.categories ?? [],
    clock: options.clock ?? STILL_CLOCK,
    logger: options.logger ?? SILENT_LOGGER,
    policy: options.policy ?? DEFAULT_TIMEOUT_POLICY,
  });
}
