/**
 * Planning is the one pure step before anything runs, so these tests are mostly about *decisions*: what will run, what will
 * not and why, in what order, and when the catalogue itself is contradictory.
 *
 * Four properties are load-bearing and appear repeatedly below:
 *
 * - **Order is declaration order**, not a computed sort. The catalogue is curated — dependencies before configuration, causes
 *   before consequences — and a planner that re-sorted would silently discard that intent.
 * - **Skips are reported, never dropped.** A filtered check and a check whose evidence nobody gathered both appear in the
 *   plan with their reason, because a report that omits what it did not do cannot be audited.
 * - **A contradictory catalogue is returned as data.** It is the one situation where the doctor must diagnose itself, and it
 *   must do so before executing half a run.
 * - **Required evidence is what the run will *read*, not what the catalogue declares.** Only entries marked `run` contribute,
 *   which is what lets a filtered invocation start on an assembly that has no collector for the categories it excluded.
 *
 * Identifiers are the catalogue's own dotted slugs, matching `CheckId` — a union, not a string, so a fixture cannot invent one.
 * Evidence is supplied as literals, which is the whole reason `planExecution` takes facts rather than ports.
 *
 * Every entry is read through `entryAt`. `noUncheckedIndexedAccess` makes `plan.checks[0]` a `PlannedCheck | undefined`, and
 * the tempting `?.` would turn a missing entry into a silently passing assertion — which is precisely what a test must not
 * do.
 */
import { describe, expect, it } from "vitest";

import type {
  CheckDefinition,
  CheckFacts,
  CheckVerdict,
  FactGroup,
} from "~/diagnostics/checks/contracts.js";
import type {
  ExecutionPlan,
  PlanDefect,
  PlannedCheck,
} from "~/diagnostics/engine/contracts.js";
import { planExecution } from "~/diagnostics/engine/plan.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** A minimal well-formed check: one identifier, one category, one scenario of its own. */
function check(
  overrides: Partial<CheckDefinition> & Pick<CheckDefinition, "id">,
): CheckDefinition {
  return {
    category: "runtime",
    title: "A check",
    purpose: "One sentence a reader can disagree with.",
    procedure: "One sentence in the present tense.",
    requires: [],
    severity: "error",
    scenarios: [`${overrides.id}: default scenario`],
    evaluate: (): CheckVerdict => ({ verdict: "pass" }),
    ...overrides,
  };
}

/**
 * Facts carrying only the groups a test names.
 *
 * `cypress` is the cheapest group to fabricate — `{ results: [] }` is a complete, valid value with no required fields — which
 * keeps each test about the planner rather than about the shape of the evidence.
 */
function facts(...groups: readonly FactGroup[]): CheckFacts {
  return groups.reduce<CheckFacts>((accumulated, group) => {
    switch (group) {
      case "cypress":
        return { ...accumulated, cypress: { results: [] } };
      case "runtime":
        return {
          ...accumulated,
          runtime: {
            required: {
              range: ">=20.11.0",
              origin: "package.json#engines.node",
            },
          },
        };
      default:
        throw new Error(
          `This suite fabricates no value for the "${group}" group.`,
        );
    }
  }, {});
}

/**
 * The two fabricable groups, gathered.
 *
 * Module scope rather than inside one `describe`: two of them use it — the required-evidence cases and the immutability ones —
 * and a constant declared in one block is not visible in the next, which is a compile error rather than a subtle failure.
 */
const RUNNABLE: CheckFacts = facts("runtime", "cypress");

/** The plan, failing loudly when the catalogue was rejected instead. */
function planned(input: {
  readonly checks: readonly CheckDefinition[];
  readonly categories?: readonly CheckDefinition["category"][];
  readonly facts?: CheckFacts;
}): ExecutionPlan {
  const result = planExecution({
    checks: input.checks,
    categories: input.categories ?? [],
    facts: input.facts ?? {},
  });

  if (!result.ok)
    throw new Error(
      `Expected a plan, but the catalogue was rejected: ${result.defect.kind}.`,
    );

  return result.plan;
}

/** The defect, failing loudly when a plan was produced instead. */
function defectFrom(input: {
  readonly checks: readonly CheckDefinition[];
  readonly facts?: CheckFacts;
}): PlanDefect {
  const result = planExecution({
    checks: input.checks,
    categories: [],
    facts: input.facts ?? {},
  });

  if (result.ok)
    throw new Error(
      "Expected the catalogue to be rejected, but a plan was produced.",
    );

  return result.defect;
}

/**
 * The entry at a position.
 *
 * Exists because `plan.checks[0]` is `PlannedCheck | undefined` under `noUncheckedIndexedAccess`, and because the two tempting
 * alternatives are both worse: `?.` silently turns a missing entry into a passing assertion, and `!` turns it into a runtime
 * TypeError from inside the expectation. This fails with a sentence that says which plan was short.
 */
function entryAt(plan: ExecutionPlan, position: number): PlannedCheck {
  const entry = plan.checks[position];

  if (entry === undefined)
    throw new Error(
      `The plan has no entry at position ${position}; it has ${plan.checks.length}.`,
    );

  return entry;
}

/* -------------------------------------------------------------------------- */
/* Order and position                                                         */
/* -------------------------------------------------------------------------- */

describe("planExecution", () => {
  describe("order", () => {
    it("keeps declaration order rather than sorting by identifier", () => {
      // Chosen so alphabetical order would differ: the catalogue's order is curated, and a sort would discard it.
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({ id: "cypress.installed", category: "cypress-installation" }),
          check({ id: "project.recognised", category: "project-structure" }),
        ],
      });

      expect(plan.checks.map((entry) => entry.check.id)).toStrictEqual([
        "runtime.node-version",
        "cypress.installed",
        "project.recognised",
      ]);
    });

    it("numbers every entry, including the ones that will not run", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({ id: "cypress.installed", category: "cypress-installation" }),
        ],
        categories: ["runtime"],
      });

      // Position describes the plan, not the execution: a reader can find any check in the report by the number it carries.
      expect(plan.checks.map((entry) => entry.position)).toStrictEqual([0, 1]);
    });

    it("plans nothing for an empty catalogue", () => {
      // Both members, written out. An empty plan still owes a caller a requirement list — `[]` is a statement ("this run
      // reads no evidence"), and omitting the field would make an empty catalogue and an unbuilt plan the same shape.
      expect(planned({ checks: [] })).toStrictEqual({
        checks: [],
        requiredEvidence: [],
      });
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Category filtering                                                       */
  /* ------------------------------------------------------------------------ */

  describe("category filtering", () => {
    it("treats an empty selection as no filter", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({
            id: "output.reports-writable",
            category: "output-permissions",
          }),
        ],
        categories: [],
      });

      expect(plan.checks.map((entry) => entry.action)).toStrictEqual([
        "run",
        "run",
      ]);
    });

    it("marks a check outside the selection as filtered, naming the filter", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({
            id: "output.reports-writable",
            category: "output-permissions",
          }),
        ],
        categories: ["runtime"],
      });

      expect(entryAt(plan, 1)).toMatchObject({
        action: "skip",
        skip: { kind: "filtered", by: "category" },
      });
    });

    it("carries no skip reason for a check that will run", () => {
      const entry = entryAt(
        planned({ checks: [check({ id: "runtime.node-version" })] }),
        0,
      );

      // Absent, not `undefined`: `exactOptionalPropertyTypes` distinguishes the two, and a present-but-undefined reason
      // would make "will run" and "skipped for no stated reason" the same shape.
      expect(entry.action).toBe("run");
      expect("skip" in entry).toBe(false);
    });

    it("keeps a check whose category is one of several selected", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({ id: "cypress.installed", category: "cypress-installation" }),
        ],
        categories: ["cypress-installation", "runtime"],
      });

      expect(plan.checks.every((entry) => entry.action === "run")).toBe(true);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Evidence                                                                 */
  /* ------------------------------------------------------------------------ */

  describe("evidence", () => {
    it("runs a check whose declared evidence is present", () => {
      const plan = planned({
        checks: [check({ id: "cypress.installed", requires: ["cypress"] })],
        facts: facts("cypress"),
      });

      expect(entryAt(plan, 0).action).toBe("run");
    });

    it("skips a check whose declared evidence was not gathered, naming the group by its label", () => {
      const plan = planned({
        checks: [check({ id: "cypress.installed", requires: ["cypress"] })],
        facts: facts(),
      });

      // The label, not the property name: a skip message reads "cypress evidence was not gathered", and `cypress` happens to
      // be both — `package-manager` and `packageManager` are where the two spellings diverge.
      expect(entryAt(plan, 0)).toMatchObject({
        action: "skip",
        skip: { kind: "evidence-not-gathered", group: "cypress" },
      });
    });

    it("names the first missing group when several are required", () => {
      const plan = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["runtime", "cypress"] }),
        ],
        facts: facts("cypress"),
      });

      // `requires` order, not alphabetical: the catalogue author's order is the order that explains the check.
      expect(entryAt(plan, 0).skip).toStrictEqual({
        kind: "evidence-not-gathered",
        group: "runtime",
      });
    });

    it("runs a check that declares no evidence at all, whatever was gathered", () => {
      const plan = planned({
        checks: [check({ id: "project.recognised" })],
        facts: facts(),
      });

      expect(entryAt(plan, 0).action).toBe("run");
    });

    it("treats a present-but-empty group as present, because only absence means 'nobody looked'", () => {
      // `{ results: [] }` is a gathered group that found nothing — the Cypress checks say something useful about that case.
      // Treating empty as absent would turn "there is no installation" into a skip.
      const plan = planned({
        checks: [check({ id: "cypress.installed", requires: ["cypress"] })],
        facts: { cypress: { results: [] } },
      });

      expect(entryAt(plan, 0).action).toBe("run");
    });

    it("reports filtering in preference to missing evidence, because filtering is why it is absent", () => {
      const plan = planned({
        checks: [
          check({
            id: "cypress.installed",
            category: "cypress-installation",
            requires: ["cypress"],
          }),
        ],
        categories: ["runtime"],
        facts: facts(),
      });

      // Offering the wrong reason is worse than offering none: the evidence is missing because the check was out of scope,
      // not because nobody gathered it.
      expect(entryAt(plan, 0).skip).toStrictEqual({
        kind: "filtered",
        by: "category",
      });
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Required evidence                                                        */
  /* ------------------------------------------------------------------------ */

  describe("required evidence", () => {
    it("is empty when nothing will run", () => {
      // The filtered case, stated alone first: an empty list is the truthful answer for a run that reads nothing, and it is
      // what lets a filtered invocation start on an assembly with no collector for the excluded categories.
      expect(
        planned({ checks: [], facts: RUNNABLE }).requiredEvidence,
      ).toStrictEqual([]);
    });

    it("lists the groups a running check reads", () => {
      const plan = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["runtime", "cypress"] }),
        ],
        facts: RUNNABLE,
      });

      expect([...plan.requiredEvidence].sort()).toStrictEqual([
        "cypress",
        "runtime",
      ]);
    });

    it("omits the groups of a filtered check", () => {
      const plan = planned({
        checks: [
          check({
            id: "cypress.installed",
            category: "cypress-installation",
            requires: ["cypress"],
          }),
        ],
        categories: ["runtime"],
        facts: RUNNABLE,
      });

      // The check will not execute, so its evidence need not exist — and demanding a collector for it would refuse a run
      // that is perfectly capable of answering every question it was asked.
      expect(plan.requiredEvidence).toStrictEqual([]);
    });

    it("omits the groups of a check already skipped for missing evidence", () => {
      const plan = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["runtime", "cypress"] }),
        ],
        facts: facts("runtime"),
      });

      // The subtle half. This check requires `cypress`, and `cypress` is exactly what is absent. Listing it would turn the
      // one honest skip in the plan into a startup failure about a collector that is working correctly.
      expect(plan.requiredEvidence).toStrictEqual([]);
    });

    it("names a group once, however many checks read it", () => {
      const plan = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["cypress"] }),
          check({
            id: "cypress.version-supported",
            category: "cypress-installation",
            requires: ["cypress"],
          }),
        ],
        facts: RUNNABLE,
      });

      // One collector serves both. Two entries would suggest two fixes.
      expect(plan.requiredEvidence).toStrictEqual(["cypress"]);
    });

    it("orders the groups canonically, not by the order the checks declare them", () => {
      // Same check, same evidence present, two declaration orders. The requirement list must not depend on how the author
      // wrote the `requires` array, or two plans for identical work would differ and a snapshot of either would be
      // meaningless.
      //
      // The identifier is a real `CheckId`: `id` is a closed union, so a fixture cannot invent one, and an invented one
      // fails to compile rather than naming a check the catalogue has never heard of.
      const oneWay = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["runtime", "cypress"] }),
        ],
        facts: RUNNABLE,
      });
      const theOther = planned({
        checks: [
          check({ id: "cypress.installed", requires: ["cypress", "runtime"] }),
        ],
        facts: RUNNABLE,
      });

      expect(theOther.requiredEvidence).toStrictEqual(oneWay.requiredEvidence);
    });

    it("is empty when the only checks that run read nothing", () => {
      const plan = planned({
        checks: [check({ id: "project.recognised" })],
        facts: RUNNABLE,
      });

      expect(plan.requiredEvidence).toStrictEqual([]);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Contradictory catalogue                                                  */
  /* ------------------------------------------------------------------------ */

  describe("contradictory catalogue", () => {
    it("accepts a precondition declared before its dependent", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({
            id: "cypress.runtime-supported",
            precondition: "runtime.node-version",
          }),
        ],
      });

      expect(plan.checks.map((entry) => entry.check.id)).toStrictEqual([
        "runtime.node-version",
        "cypress.runtime-supported",
      ]);
    });

    it("rejects a precondition that is not registered", () => {
      expect(
        defectFrom({
          checks: [
            check({
              id: "cypress.runtime-supported",
              precondition: "runtime.node-version",
            }),
          ],
        }),
      ).toStrictEqual({
        kind: "precondition-unknown",
        checkId: "cypress.runtime-supported",
        precondition: "runtime.node-version",
      });
    });

    it("rejects a precondition declared after the check that waits on it", () => {
      expect(
        defectFrom({
          checks: [
            check({
              id: "cypress.runtime-supported",
              precondition: "runtime.node-version",
            }),
            check({ id: "runtime.node-version" }),
          ],
        }),
      ).toStrictEqual({
        kind: "precondition-out-of-order",
        checkId: "cypress.runtime-supported",
        precondition: "runtime.node-version",
      });
    });

    it("rejects a check that names itself as its own precondition", () => {
      // The degenerate case of the same mistake, and the reason the comparison is `>=` rather than `>`: a self-reference is
      // not merely out of order, it is unorderable.
      expect(
        defectFrom({
          checks: [
            check({
              id: "runtime.node-version",
              precondition: "runtime.node-version",
            }),
          ],
        }),
      ).toStrictEqual({
        kind: "precondition-out-of-order",
        checkId: "runtime.node-version",
        precondition: "runtime.node-version",
      });
    });

    it("reports the first offender in declaration order, so the message does not move between runs", () => {
      const defect = defectFrom({
        checks: [
          check({
            id: "runtime.node-version",
            precondition: "project.recognised",
          }),
          check({
            id: "cypress.installed",
            precondition: "output.reports-writable",
          }),
        ],
      });

      expect(defect.checkId).toBe("runtime.node-version");
    });

    it("returns the defect as data rather than throwing", () => {
      // The distinction that matters: an invalid plan is reportable, so the doctor can say "QAT's catalogue is broken"
      // instead of a user meeting a stack trace. `planExecution` never throws for a well-formed argument.
      expect(() =>
        planExecution({
          checks: [
            check({
              id: "runtime.node-version",
              precondition: "cypress.installed",
            }),
          ],
          categories: [],
          facts: {},
        }),
      ).not.toThrow();
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Immutability and determinism                                             */
  /* ------------------------------------------------------------------------ */

  describe("immutability", () => {
    it("freezes the plan and its entry list", () => {
      const plan = planned({ checks: [check({ id: "runtime.node-version" })] });

      expect(Object.isFrozen(plan)).toBe(true);
      expect(Object.isFrozen(plan.checks)).toBe(true);
    });

    it("freezes each entry, and the reason on the ones that carry one", () => {
      const plan = planned({
        checks: [
          check({ id: "runtime.node-version" }),
          check({ id: "cypress.installed", category: "cypress-installation" }),
        ],
        categories: ["runtime"],
      });
      const skipped = entryAt(plan, 1);

      // Freezing only the array leaves the obvious mutation available: `plan.checks[1].action = "run"` on a check the user
      // filtered out — and the plan's validation would then describe a run that never happened.
      expect(Object.isFrozen(skipped)).toBe(true);
      expect(Object.isFrozen(skipped.skip)).toBe(true);
    });

    it("freezes the required-evidence list", () => {
      const plan = planned({
        checks: [check({ id: "cypress.installed", requires: ["cypress"] })],
        facts: RUNNABLE,
      });

      expect(Object.isFrozen(plan.requiredEvidence)).toBe(true);
    });

    it("leaves the caller's array alone", () => {
      const checks = [check({ id: "runtime.node-version" })];
      planned({ checks });

      expect(checks).toHaveLength(1);
    });

    it("carries the check objects themselves, not copies", () => {
      const original = check({ id: "runtime.node-version" });
      const entry = entryAt(planned({ checks: [original] }), 0);

      // Identity, not equality: a copied check would let the plan and the registry diverge about what a check is, and the
      // runner would execute a definition whose `evaluate` nobody had reviewed.
      expect(entry.check).toBe(original);
    });

    it("produces an identical plan for identical input", () => {
      const checks = [
        check({ id: "runtime.node-version" }),
        check({ id: "cypress.installed", category: "cypress-installation" }),
      ];
      const categories = ["runtime"] as const;

      expect(planned({ checks, categories })).toStrictEqual(
        planned({ checks, categories }),
      );
    });
  });
});
