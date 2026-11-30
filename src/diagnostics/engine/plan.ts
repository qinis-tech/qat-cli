/**
 * The execution planner.
 *
 * Turns the registered checks into an ordered work list, and answers three
 * questions the report must be able to explain — without executing anything:
 *
 *   what will run          (category selection)
 *   what will not, and why (filtered, or evidence never gathered)
 *   in what order          (the catalogue's own declaration order, validated)
 *
 * Pure by construction: no I/O, no clock, no execution. That is what makes the
 * execution model testable in milliseconds and what lets the orchestrator report
 * a skip even when nothing ran at all.
 *
 * ## Why this is not a graph algorithm any more
 *
 * `CheckDefinition` gives each check at most one ordering edge (`precondition`)
 * and states the invariant that the precondition is declared before its
 * dependent. Under that model declaration order is already a valid topological
 * order, so a sort would compute an answer and then discard the catalogue
 * author's intent to use it.
 *
 * Re-sorting would also be a product change nobody asked for. Catalogue order
 * is curated: dependencies first, then configuration, then environment, then
 * output. A topological sort sorts by *dependency*, not by *usefulness to a
 * reader*, and would happily move the environment checks above the installation
 * checks they depend on being sensible about.
 *
 * So the planner validates the invariant and returns a defect when it is
 * broken. If the model ever grows genuine multi-edge dependencies, Kahn's
 * algorithm comes back — with a tiebreak, because otherwise two runs against an
 * unchanged project produce differently ordered reports.
 *
 * ## What is deliberately absent
 *
 * No `applicable()` callback: applicability in this model is expressed as
 * *absence of evidence*. A check that cannot apply to this project declares a
 * fact group the gatherer will not have supplied, and the planner marks it
 * skipped with the label of the missing group. One mechanism, not two.
 *
 * No prerequisite cascade: whether a precondition was *satisfied* depends on
 * results, which do not exist yet. The orchestrator owns that.
 */

import type { CheckCategory, CheckId } from "../../core/application/checks.js";
import type { CheckFacts, FactGroup } from "../checks/contracts.js";
import { FACT_KEYS } from "../checks/contracts.js";

import type {
  DiagnosticCheck,
  ExecutionPlan,
  PlanDefect,
  PlannedCheck,
  PlanResult,
} from "./contracts.js";

/** The planner's input — the subset of a run it needs, and nothing more. */
export interface PlanExecutionInput {
  readonly checks: readonly DiagnosticCheck[];
  /** Requested check categories. An empty list means "no category filter". */
  readonly categories: readonly CheckCategory[];
  /** Evidence gathered for this run. Only its *presence* is inspected here. */
  readonly facts: CheckFacts;
}

/**
 * Builds the ordered plan.
 *
 * Two phases, cheapest first:
 *
 *   1. validate the catalogue's ordering invariant over *all* registered checks,
 *      before any filtering — a precondition declared after its dependent is a
 *      registration defect regardless of which categories the user selected;
 *   2. decide each check's fate in declaration order: filtered, skipped for
 *      missing evidence, or runnable.
 *
 * The result is returned as data. A contradicting catalogue is the one situation
 * where the diagnostic tool has to diagnose itself, so it is reported rather
 * than thrown — and reported before a single check runs.
 */
export function planExecution(input: PlanExecutionInput): PlanResult {
  const defect = findOrderingDefect(input.checks);
  if (defect !== undefined) return { ok: false, defect };

  const checks = input.checks.map((check, position) =>
    decide(check, input, position),
  );

  return { ok: true, plan: freezePlan(checks) };
}

/**
 * Freezes the plan and its entries.
 *
 * Handed to the orchestrator, logged, and asserted in snapshot tests. A plan that
 * could be mutated after it was validated is a plan whose validation proved
 * nothing.
 */
function freezePlan(checks: readonly PlannedCheck[]): ExecutionPlan {
  return Object.freeze({ checks: Object.freeze([...checks]) });
}

/* -------------------------------------------------------------------------- */
/* Step 1 — the ordering invariant                                            */
/* -------------------------------------------------------------------------- */

/**
 * Finds the first declaration that contradicts the catalogue's invariant.
 *
 * Two ways to get it wrong, and they need different fixes:
 *
 *   precondition-unknown   the named check does not exist — usually a typo, and
 *                          the planner cannot invent the missing half of a pair;
 *   precondition-out-of-order  the check exists but is declared later, so the
 *                          orchestrator would reach the dependent before the
 *                          verdict it needs. Also covers a self-reference, which
 *                          is the degenerate case of the same mistake.
 *
 * Returned for the *first* offender in declaration order, so the message is
 * stable across runs and a regression test can assert on it.
 */
function findOrderingDefect(
  checks: readonly DiagnosticCheck[],
): PlanDefect | undefined {
  const declaredAt = new Map<CheckId, number>(
    checks.map((check, index) => [check.id, index]),
  );

  for (const [index, check] of checks.entries()) {
    const { precondition } = check;
    if (precondition === undefined) continue;

    const prerequisiteIndex = declaredAt.get(precondition);

    if (prerequisiteIndex === undefined) {
      return { kind: "precondition-unknown", checkId: check.id, precondition };
    }

    // `>=` rather than `>`: a check that names itself is not merely out of
    // order, it is unorderable, and it should be caught here rather than hanging
    // a resolver that assumed progress.
    if (prerequisiteIndex >= index) {
      return {
        kind: "precondition-out-of-order",
        checkId: check.id,
        precondition,
      };
    }
  }

  return undefined;
}

/* -------------------------------------------------------------------------- */
/* Step 2 — selection and evidence                                            */
/* -------------------------------------------------------------------------- */

/**
 * Decides one check's fate.
 *
 * Category first, then evidence. The order matters: a check excluded by the
 * user's `--category` flag should not be reported as missing evidence, because
 * the missing evidence is not why it is absent — and a report that offers the
 * wrong reason is worse than one that offers none.
 *
 * `position` is the index in the *final plan*, which includes skipped entries.
 * Positions therefore describe the report's order, not the execution order, and
 * a reader can locate any check in the output by the number it carries.
 */
function decide(
  check: DiagnosticCheck,
  input: PlanExecutionInput,
  position: number,
): PlannedCheck {
  if (!isSelected(check.category, input.categories)) {
    return {
      check,
      action: "skip",
      skip: { kind: "filtered", by: "category" },
      position,
    };
  }

  const missing = firstMissingGroup(check, input.facts);

  if (missing !== undefined) {
    // The check's declared evidence was never gathered, so it cannot reach a
    // verdict. Skipping is honest; running it would either throw from `present()`
    // or invent a conclusion, and a report must do neither.
    return {
      check,
      action: "skip",
      skip: { kind: "evidence-not-gathered", group: missing },
      position,
    };
  }

  return { check, action: "run", position };
}

/** An empty category list is "no filter" — the documented default of a full run. */
function isSelected(
  category: CheckCategory,
  selection: readonly CheckCategory[],
): boolean {
  return selection.length === 0 || selection.includes(category);
}

/**
 * The first declared fact group that this run did not gather.
 *
 * Reported as the *label* rather than the property name, because the message
 * reads "package-manager evidence was not gathered" and a reader would not
 * recognise `packageManager`. `FACT_KEYS` is the single place the two spellings
 * are related.
 */
function firstMissingGroup(
  check: DiagnosticCheck,
  facts: CheckFacts,
): FactGroup | undefined {
  return check.requires.find((group) => facts[FACT_KEYS[group]] === undefined);
}
