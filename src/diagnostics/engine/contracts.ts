/**
 * Execution contracts for the diagnostic engine.
 *
 * This file is the agreement between the three parts of a diagnostic run:
 *
 *   planner       decides *what* will run, from metadata alone
 *   runner        executes *one* check, maps its verdict, measures it
 *   orchestrator  sequences the plan and aggregates the report
 *
 * ## A check is already defined elsewhere, and is not redefined here
 *
 * `DiagnosticCheck` is an alias of `CheckDefinition`. There is exactly one check contract in the product, and it lives with the
 * catalogue: identity, category, evidence `requires`, an optional `precondition`, the declared severity, the scenarios that verify
 * it, and a synchronous `evaluate(facts)`.
 *
 * Re-declaring it here would let the engine and the catalogue drift about what a check *is* — the classic outcome being a check that
 * compiles against one shape and is executed as the other. The engine's job is to run checks, not to redefine them.
 *
 * ## Why there is no context object
 *
 * Checks receive evidence, not a world to inspect. Everything a check needs arrives in `CheckFacts`, gathered once, before the
 * catalogue runs. That is what makes `evaluate` synchronous and pure, and what makes every check testable with object literals
 * instead of mocks.
 *
 * The engine's own collaborators — clock, logger, policy — are therefore collaborators of the *engine*. Two of them are declared by
 * the module that consumes them rather than here: `CheckClockPort` and `CheckLoggerPort` live in `runner.ts`, because the runner is
 * their only producer, and a port declared in a shared file that exactly one module writes is a port that will eventually describe
 * something nobody implements. The run's inputs live in `orchestrator.ts` as `RunDiagnosticsOptions`, for the same reason.
 *
 * What stays here is the vocabulary the three modules genuinely share: what a planned check is, what a plan is, and how a plan can
 * fail.
 *
 * ## Why a timeout is measured rather than enforced
 *
 * A synchronous function cannot be pre-empted: JavaScript will not interrupt it, and wrapping it in `Promise.race` would merely stop
 * *waiting* while the work carried on unobserved. Pretending otherwise would report a resource as freed when it is not.
 *
 * So the engine does the two things it honestly can:
 *
 *   • it measures every check against its bound and reports an overrun;
 *   • it refuses to *schedule* a further check once the run budget is spent, which is the part that actually protects the user.
 *
 * The bound on anything genuinely interruptible — a network probe, a bounded loader invocation — belongs to the gatherer that
 * performs it, where a real timer and a real abort signal exist.
 *
 * Types only — no behaviour, no I/O, no imports from rules, CLI or presentation.
 */

import type { CheckCategory, CheckId } from "../../core/application/checks.js";
import type { CheckDefinition } from "../checks/contracts.js";

/* -------------------------------------------------------------------------- */
/* The check                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The engine's name for a check, aliased rather than redefined.
 *
 * Kept as a separate exported name so the engine's vocabulary reads naturally ("a registered diagnostic check") without implying a
 * second type. If the catalogue's contract ever grows a field the engine must honour, it grows in one place and both names follow.
 */
export type DiagnosticCheck = CheckDefinition;

/* -------------------------------------------------------------------------- */
/* Execution plan                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Reasons the planner can establish without running anything.
 *
 * `prerequisite-failed` and `unable-to-evaluate` are absent by design: both require an outcome, so the orchestrator and the runner
 * produce them. The plan only knows what it can see from metadata.
 *
 * A union, so it remains a `type` alias: an interface cannot express "one of three shapes", and splitting it into three single-field
 * interfaces would move the union to every use site without adding a single guarantee.
 */
export type PlannedSkipReason =
  | { readonly kind: "filtered"; readonly by: "category" }
  | { readonly kind: "disabled"; readonly by: string }
  | { readonly kind: "evidence-not-gathered"; readonly group: string };

/**
 * What the planner decided for one check.
 *
 * A planned skip is not an optimisation — it is a finding in waiting. A filtered check and a check whose evidence was never gathered
 * both appear in the plan so the report can say *why* they did not run. A report that silently omits what it did not do cannot be
 * audited, and "we didn't look" is precisely the fact a reader needs.
 */
export interface PlannedCheck {
  readonly check: DiagnosticCheck;
  readonly action: "run" | "skip";
  /** Present if and only if `action` is `skip`. */
  readonly skip?: PlannedSkipReason;
  /** Zero-based position in the final order; stable across identical inputs. */
  readonly position: number;
}

/** The ordered work list for one diagnostic run. */
export interface ExecutionPlan {
  readonly checks: readonly PlannedCheck[];
}

/**
 * Why the planner could not produce a plan.
 *
 * An interface rather than a bare object literal so a second defect kind can be added without changing the shape of `PlanResult`.
 * These are *registration* defects — a catalogue that contradicts itself — not conditions of a project, which is why they are
 * returned as data rather than thrown.
 */
export interface PlanDefect {
  readonly kind: "precondition-unknown" | "precondition-out-of-order";
  /** The check whose declaration is at fault. */
  readonly checkId: CheckId;
  /** The precondition that caused it, for a message a reader can act on. */
  readonly precondition: CheckId;
}

/**
 * Planner result.
 *
 * A contradicting catalogue is something the engine must *report* rather than mis-execute: it is the one situation where the
 * diagnostic tool has to diagnose itself, and it must do so without running half the catalogue first.
 */
export type PlanResult =
  | { readonly ok: true; readonly plan: ExecutionPlan }
  | { readonly ok: false; readonly defect: PlanDefect };

/* -------------------------------------------------------------------------- */
/* Execution bounds                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Timeout and budget policy.
 *
 * Values live in the policy module; the shape lives here so every collaborator — runner, orchestrator, tests, CLI options — agrees on
 * one vocabulary.
 *
 * Keys are `CheckCategory`, the catalogue's own category type, not a second enum. A policy keyed on anything else would silently
 * never match a check.
 */
export interface TimeoutPolicy {
  /**
   * The bound a check is measured against when its category declares none.
   *
   * There is no per-check override: `CheckDefinition` has no such field, and the category is the only knob the catalogue offers.
   */
  readonly defaultTimeoutMs: number;

  /** Per-category bounds, for checks whose cost profile differs materially. */
  readonly categoryTimeoutMs: Readonly<Partial<Record<CheckCategory, number>>>;

  /**
   * Wall-clock ceiling for the entire run.
   *
   * Because a synchronous check cannot be pre-empted, this budget governs *scheduling*: once it is spent, no further check is
   * started, and the rest are reported as skipped with a reason. That is the honest guarantee — the run stops growing, even though a
   * check already in flight must be allowed to return.
   */
  readonly runBudgetMs: number;
}
