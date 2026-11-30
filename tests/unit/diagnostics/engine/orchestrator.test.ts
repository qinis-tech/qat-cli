/**
 * The orchestrator is where eight small decisions meet, so these tests are about the *composition* rather than any one rule: the
 * plan is walked, a failed precondition cascades, the budget is shared, and the result is a report rather than a rendering.
 *
 * Four properties are load-bearing:
 *
 * - **Totality.** One outcome per planned check, always — including the ones that did not run. A report that silently omits what
 *   it did not do cannot be audited.
 * - **A verdict means Passed or Warned.** Warned satisfies a precondition; Failed, Skipped and an absent outcome do not, because
 *   none of them is an observation.
 * - **One budget for the whole run.** A check that spends it does not get to spend it twice, and the checks after it are told the
 *   truth rather than being quietly starved.
 * - **A contradictory catalogue throws.** It is the one condition with no outcome to report: `CheckOutcome.check` is a closed union
 *   of catalogue identifiers, so there is no legal way to say "the catalogue itself is broken" in a report.
 *
 * Everything is injected — a clock the test advances, a silent logger, two-line checks — so a suite about budgets runs instantly
 * and cannot flake on a loaded machine.
 */
import { describe, expect, it } from "vitest";

import {
  CheckSkipReason,
  CheckStatus,
  type CheckCategory,
  type DoctorReport,
} from "~/core/application/checks.js";
import type {
  CheckDefinition,
  CheckFacts,
  CheckVerdict,
} from "~/diagnostics/checks/contracts.js";
import type { TimeoutPolicy } from "~/diagnostics/engine/contracts.js";
import {
  DiagnosticCatalogueError,
  runDiagnostics,
} from "~/diagnostics/engine/orchestrator.js";
import type {
  CheckClockPort,
  CheckLoggerPort,
} from "~/diagnostics/engine/runner.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** A check whose verdict the test supplies. */
function check(
  verdict: CheckVerdict | (() => CheckVerdict),
  overrides: Partial<CheckDefinition> & Pick<CheckDefinition, "id"> = {
    id: "runtime.node-version",
  },
): CheckDefinition {
  return {
    category: "runtime",
    title: "A check",
    purpose: "One sentence a reader can disagree with.",
    procedure: "One sentence in the present tense.",
    requires: [],
    severity: "error",
    scenarios: [`${overrides.id}: default scenario`],
    evaluate: () => (typeof verdict === "function" ? verdict() : verdict),
    ...overrides,
  };
}

const passing = (
  id: CheckDefinition["id"],
  overrides: Partial<CheckDefinition> = {},
): CheckDefinition => check({ verdict: "pass" }, { id, ...overrides });

const warning = (
  id: CheckDefinition["id"],
  overrides: Partial<CheckDefinition> = {},
): CheckDefinition =>
  check(
    {
      verdict: "warn",
      finding: {
        code: "QAT-H015",
        severity: "warning",
        explanation: "Newer than tested.",
      },
    },
    { id, severity: "warning", ...overrides },
  );

const failing = (
  id: CheckDefinition["id"],
  overrides: Partial<CheckDefinition> = {},
): CheckDefinition =>
  check(
    {
      verdict: "fail",
      finding: {
        code: "QAT-H018",
        severity: "error",
        explanation: "There is no configuration.",
      },
    },
    { id, ...overrides },
  );

const facts: CheckFacts = {};

/** A clock the runner reads; a check may advance it to spend budget. */
function movableClock(): CheckClockPort & {
  advance: (milliseconds: number) => void;
} {
  let reading = 0;

  return {
    now: () => reading,
    advance: (milliseconds) => {
      reading += milliseconds;
    },
  };
}

/** A logger that discards events: nothing here is about logging. */
const silentLogger: CheckLoggerPort = {
  checkStarted: () => undefined,
  checkFinished: () => undefined,
};

const policy: TimeoutPolicy = {
  defaultTimeoutMs: 5_000,
  categoryTimeoutMs: { runtime: 1_000 },
  runBudgetMs: 10_000,
};

/** Runs the engine with the fixtures' defaults, so each test states only what it varies. */
function run(overrides: {
  readonly checks: readonly CheckDefinition[];
  readonly facts?: CheckFacts;
  readonly categories?: readonly CheckCategory[];
  readonly clock?: CheckClockPort;
  readonly policy?: TimeoutPolicy;
}): DoctorReport {
  return runDiagnostics({
    checks: overrides.checks,
    facts: overrides.facts ?? facts,
    categories: overrides.categories ?? [],
    clock: overrides.clock ?? movableClock(),
    logger: silentLogger,
    policy: overrides.policy ?? policy,
  });
}

/* -------------------------------------------------------------------------- */
/* Totality and order                                                        */
/* -------------------------------------------------------------------------- */

describe("runDiagnostics", () => {
  describe("the report", () => {
    it("returns one outcome per planned check, in declaration order", () => {
      const report = run({
        checks: [
          passing("runtime.node-version"),
          passing("project.recognised"),
          passing("output.reports-writable"),
        ],
      });

      expect(report.outcomes.map((outcome) => outcome.check)).toStrictEqual([
        "runtime.node-version",
        "project.recognised",
        "output.reports-writable",
      ]);
    });

    it("reports an empty run as an empty report, because a filtered-out catalogue is a real state", () => {
      expect(run({ checks: [] })).toStrictEqual({ outcomes: [] });
    });

    it("is total: every check produces an outcome however the run went", () => {
      // One of each fate: passes, warns, fails, is filtered, needs evidence nobody gathered, and throws. Six checks, six outcomes.
      const report = run({
        checks: [
          passing("runtime.node-version"),
          warning("cypress.installed", { category: "cypress-installation" }),
          failing("cypress.configuration-located", {
            category: "cypress-configuration",
          }),
          passing("project.recognised", { category: "project-structure" }),
          check(
            { verdict: "pass" },
            { id: "qat.configuration-loadable", requires: ["configuration"] },
          ),
          check(
            () => {
              throw new Error("boom");
            },
            { id: "qat.configuration-valid", category: "qat-configuration" },
          ),
        ],
        categories: [
          "runtime",
          "cypress-installation",
          "cypress-configuration",
          "qat-configuration",
        ],
      });

      expect(report.outcomes).toHaveLength(6);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Plan-level skips                                                        */
  /* ------------------------------------------------------------------------ */

  describe("plan-level skips", () => {
    it("reports a filtered check as skipped rather than dropping it", () => {
      const report = run({
        checks: [
          passing("runtime.node-version"),
          passing("output.reports-writable", {
            category: "output-permissions",
          }),
        ],
        categories: ["runtime"],
      });

      expect(report.outcomes[1]).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.InputUnavailable,
      });
    });

    it("names the missing evidence group on the skipped outcome", () => {
      const report = run({
        checks: [
          check(
            { verdict: "pass" },
            { id: "cypress.installed", requires: ["cypress"] },
          ),
        ],
      });

      expect(report.outcomes[0]).toMatchObject({ status: CheckStatus.Skipped });
      const [outcome] = report.outcomes;
      if (outcome?.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      expect(outcome.explanation).toMatch(/cypress/);
    });

    it("does not run a filtered check, even though its verdict would have been a failure", () => {
      // The proof that filtering happens before execution: a failing check that never ran cannot have failed.
      const report = run({
        checks: [
          failing("output.evidence-writable", {
            category: "output-permissions",
          }),
        ],
        categories: ["runtime"],
      });

      expect(report.outcomes[0]?.status).toBe(CheckStatus.Skipped);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Preconditions                                                           */
  /* ------------------------------------------------------------------------ */

  describe("preconditions", () => {
    it("skips a dependent when its precondition failed, naming the gate", () => {
      const report = run({
        checks: [
          failing("cypress.configuration-located", {
            category: "cypress-configuration",
          }),
          passing("cypress.configuration-validatable", {
            precondition: "cypress.configuration-located",
          }),
        ],
      });

      expect(report.outcomes[1]).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.PreconditionFailed,
      });
      const dependent = report.outcomes[1];
      if (dependent?.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      // The gate is named because that is the only actionable thing about a skip: one upstream problem, one fix.
      expect(dependent.explanation).toMatch(/cypress\.configuration-located/);
    });

    it("runs a dependent when its precondition only warned, because a warning is still a verdict", () => {
      // The distinction the whole cascade rests on: `warned` means the check looked and said something, so the dependent has a
      // conclusion to build on. Treating it as unsatisfied would skip a check whose gate had answered.
      const report = run({
        checks: [
          warning("cypress.installed", { category: "cypress-installation" }),
          passing("cypress.version-supported", {
            precondition: "cypress.installed",
          }),
        ],
      });

      expect(report.outcomes[1]?.status).toBe(CheckStatus.Passed);
    });

    it("cascades a skip when the gate skipped for missing evidence", () => {
      const report = run({
        checks: [
          // The gate declares evidence nobody gathered, so it skips rather than passing.
          check(
            { verdict: "pass" },
            {
              id: "cypress.installed",
              category: "cypress-installation",
              requires: ["cypress"],
            },
          ),
          passing("cypress.version-supported", {
            category: "cypress-installation",
            precondition: "cypress.installed",
          }),
        ],
      });

      // A skip is not a verdict: the dependent has nothing to build on, so it cascades with the gate named. Two skips, one cause.
      expect(report.outcomes.map((outcome) => outcome.status)).toStrictEqual([
        CheckStatus.Skipped,
        CheckStatus.Skipped,
      ]);
    });

    it("cascades a skip when the gate was filtered out of the run", () => {
      const report = run({
        checks: [
          passing("cypress.installed", { category: "cypress-installation" }),
          passing("cypress.version-supported", {
            precondition: "cypress.installed",
            category: "runtime",
          }),
        ],
        categories: ["runtime"],
      });

      // The gate is absent because it was out of scope, which is exactly what "no verdict from the gate" means. Reporting the
      // consequence as a second failure would blame the project for the caller's filter.
      expect(report.outcomes[1]).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.PreconditionFailed,
      });
    });

    it("cascades transitively, so one broken gate does not produce a chain of failures", () => {
      const report = run({
        checks: [
          failing("runtime.node-version"),
          passing("cypress.runtime-supported", {
            precondition: "runtime.node-version",
          }),
          passing("cypress.installed", {
            category: "cypress-installation",
            precondition: "cypress.runtime-supported",
          }),
        ],
      });

      expect(report.outcomes.map((outcome) => outcome.status)).toStrictEqual([
        CheckStatus.Failed,
        CheckStatus.Skipped,
        CheckStatus.Skipped,
      ]);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Budget                                                                  */
  /* ------------------------------------------------------------------------ */

  describe("the run budget", () => {
    it("skips every check when the budget is zero, and runs none of them", () => {
      const clock = movableClock();
      let evaluated = 0;

      const counting = (id: CheckDefinition["id"]): CheckDefinition =>
        check(
          () => {
            evaluated += 1;
            return { verdict: "pass" };
          },
          { id },
        );

      const report = run({
        checks: [
          counting("runtime.node-version"),
          counting("project.recognised"),
        ],
        clock,
        policy: { ...policy, runBudgetMs: 0 },
      });

      expect(
        report.outcomes.every(
          (outcome) => outcome.status === CheckStatus.Skipped,
        ),
      ).toBe(true);
      expect(evaluated).toBe(0);
    });

    it("starves the checks after one that spends the budget, and says so", () => {
      const clock = movableClock();
      let secondRan = false;

      const spendthrift = check(
        () => {
          clock.advance(500);
          return { verdict: "pass" };
        },
        { id: "runtime.node-version" },
      );

      const next = check(
        () => {
          secondRan = true;
          return { verdict: "pass" };
        },
        { id: "project.recognised" },
      );

      const report = run({
        checks: [spendthrift, next],
        clock,
        policy: { ...policy, runBudgetMs: 100 },
      });

      expect(report.outcomes[0]?.status).toBe(CheckStatus.Passed);
      expect(report.outcomes[1]).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.InputUnavailable,
      });
      expect(secondRan).toBe(false);

      const starved = report.outcomes[1];
      if (starved?.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      // The sentence has to distinguish "we ran out of time" from "this check is slow", which is a different finding.
      expect(starved.explanation).toMatch(/run budget/);
    });

    it("shares one budget across the run rather than granting it per check", () => {
      const clock = movableClock();

      const spend = (id: CheckDefinition["id"]): CheckDefinition =>
        check(
          () => {
            clock.advance(40);
            return { verdict: "pass" };
          },
          { id },
        );

      // Three checks at 40 ms each against a 100 ms budget: the third notices that 20 is left and still runs, because a positive
      // slice is a decision to start.
      const report = run({
        checks: [
          spend("runtime.node-version"),
          spend("project.recognised"),
          spend("cypress.installed"),
        ],
        clock,
        policy: { ...policy, runBudgetMs: 100 },
      });

      expect(report.outcomes.map((outcome) => outcome.status)).toStrictEqual([
        CheckStatus.Passed,
        CheckStatus.Passed,
        CheckStatus.Passed,
      ]);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* A contradictory catalogue                                               */
  /* ------------------------------------------------------------------------ */

  describe("a contradictory catalogue", () => {
    it("throws rather than reporting, because a report has no way to say it", () => {
      expect(() =>
        run({
          checks: [
            passing("cypress.installed", {
              precondition: "runtime.node-version",
            }),
          ],
        }),
      ).toThrow(DiagnosticCatalogueError);
    });

    it("names both halves of the contradiction, so one edit fixes it", () => {
      let defect: DiagnosticCatalogueError["defect"] | undefined;

      try {
        run({
          checks: [
            passing("cypress.installed", {
              precondition: "runtime.node-version",
            }),
          ],
        });
      } catch (error) {
        if (!(error instanceof DiagnosticCatalogueError)) throw error;
        defect = error.defect;
      }

      expect(defect).toStrictEqual({
        kind: "precondition-unknown",
        checkId: "cypress.installed",
        precondition: "runtime.node-version",
      });
    });

    it("throws before running anything, so no check observes a half-built catalogue", () => {
      let evaluated = 0;

      const counting = check(
        () => {
          evaluated += 1;
          return { verdict: "pass" };
        },
        { id: "runtime.node-version" },
      );

      expect(() =>
        run({
          checks: [
            counting,
            // `qat.configuration-valid` is a catalogue identifier, so this compiles — and it is not registered here, which is the
            // contradiction. A made-up string would not compile, and a *declared* gate would not be a defect at all.
            passing("cypress.installed", {
              precondition: "qat.configuration-valid",
            }),
          ],
        }),
      ).toThrow(DiagnosticCatalogueError);

      // Planning happens before the walk, so not one check ran. That is the property worth pinning: a contradictory catalogue must
      // not produce a half-executed run whose report looks almost complete.
      expect(evaluated).toBe(0);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Isolation, immutability, determinism                                     */
  /* ------------------------------------------------------------------------ */

  describe("isolation", () => {
    it("keeps the other checks when one throws", () => {
      const report = run({
        checks: [
          passing("runtime.node-version"),
          check(
            () => {
              throw new Error("boom");
            },
            { id: "project.recognised" },
          ),
          passing("cypress.installed", { category: "cypress-installation" }),
        ],
      });

      expect(report.outcomes.map((outcome) => outcome.status)).toStrictEqual([
        CheckStatus.Passed,
        CheckStatus.Skipped,
        CheckStatus.Passed,
      ]);
    });
  });

  describe("immutability", () => {
    it("freezes the report and its outcome list", () => {
      const report = run({ checks: [passing("runtime.node-version")] });

      expect(Object.isFrozen(report)).toBe(true);
      expect(Object.isFrozen(report.outcomes)).toBe(true);
    });

    it("leaves the caller's check array alone", () => {
      const checks = [passing("runtime.node-version")];
      run({ checks });

      expect(checks).toHaveLength(1);
    });
  });

  describe("determinism", () => {
    it("produces an identical report for identical input", () => {
      const checks = [
        passing("runtime.node-version"),
        warning("cypress.installed", { category: "cypress-installation" }),
        failing("cypress.configuration-located", {
          category: "cypress-configuration",
        }),
      ];

      expect(run({ checks })).toStrictEqual(run({ checks }));
    });
  });
});
