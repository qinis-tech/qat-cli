/**
 * The runner is the narrowest boundary in the engine: one check in, one outcome out, with everything that can go wrong at that
 * seam contained. These tests pin the four things it owns.
 *
 * 1. **Mapping** — a verdict becomes an outcome, and a finding is carried through untouched.
 * 2. **Isolation** — a check that throws becomes a reported outcome, never an exception and never a clean result.
 * 3. **Observation** — the clock and the logger see the run, in the right order, with the bound applied to the *duration
 *    comparison* rather than to the check.
 * 4. **Bounds** — two numbers, resolved once: the category bound (a statement about the check) and the effective bound (a
 *    statement about the schedule), clamped by the ceiling and by what remains of the run.
 *
 * Everything is injected: a clock whose readings the test advances, a logger that records, and a check that is a two-line
 * function. No timers, no sleeping, and no real catalogue — which is what makes a suite about *timeouts* run in microseconds.
 */
import { describe, expect, it } from "vitest";

import { CheckSkipReason, CheckStatus } from "~/core/application/checks.js";
import type {
  CheckDefinition,
  CheckFacts,
  CheckVerdict,
} from "~/diagnostics/checks/contracts.js";
import type {
  PlannedCheck,
  PlannedSkipReason,
  TimeoutPolicy,
} from "~/diagnostics/engine/contracts.js";
import { MAX_CHECK_TIMEOUT_MS } from "~/diagnostics/engine/policy.js";
import type {
  CheckClockPort,
  CheckLoggerPort,
  RunnablePlannedCheck,
} from "~/diagnostics/engine/runner.js";
import {
  resolveBounds,
  runCheck,
  skipFromPlan,
} from "~/diagnostics/engine/runner.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** A check whose verdict the test supplies, so each case states only its own subject. */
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

/** A policy with one category bound and one category left to the default. */
const policy: TimeoutPolicy = {
  defaultTimeoutMs: 5_000,
  categoryTimeoutMs: { runtime: 1_000, "cypress-installation": 2_000 },
  runBudgetMs: 10_000,
};

const facts: CheckFacts = {};

/** A clock the test advances explicitly, so a duration is a literal rather than a hope. */
function movableClock(
  start = 0,
): CheckClockPort & { advance: (milliseconds: number) => void } {
  let reading = start;

  return {
    now: () => reading,
    advance: (milliseconds) => {
      reading += milliseconds;
    },
  };
}

type StartedEvent = Parameters<CheckLoggerPort["checkStarted"]>[0];
type FinishedEvent = Parameters<CheckLoggerPort["checkFinished"]>[0];

/**
 * A logger that records both events, kept in two lists so an assertion about ordering does not have to filter a mixed one.
 */
function recordingLogger(): {
  readonly logger: CheckLoggerPort;
  readonly started: readonly StartedEvent[];
  readonly finished: readonly FinishedEvent[];
} {
  const started: StartedEvent[] = [];
  const finished: FinishedEvent[] = [];

  return {
    logger: {
      checkStarted: (event) => started.push({ ...event }),
      checkFinished: (event) => finished.push({ ...event }),
    },
    started,
    finished,
  };
}

/** The only element of a list, failing with a message that names what was expected. */
function only<T>(items: readonly T[], what: string): T {
  const [item] = items;

  if (items.length !== 1 || item === undefined)
    throw new Error(`Expected exactly one ${what}, got ${items.length}.`);

  return item;
}

function runnable(
  definition: CheckDefinition,
  position = 0,
): RunnablePlannedCheck {
  return { check: definition, action: "run", position };
}

function plannedSkip(
  definition: CheckDefinition,
  skip: PlannedSkipReason,
  position = 0,
): PlannedCheck {
  return { check: definition, action: "skip", skip, position };
}

/* -------------------------------------------------------------------------- */
/* Verdict mapping                                                            */
/* -------------------------------------------------------------------------- */

describe("runCheck", () => {
  describe("mapping a verdict", () => {
    it("turns a pass into a passed outcome, carrying the check's declared severity", () => {
      const { logger } = recordingLogger();
      const outcome = runCheck({
        planned: runnable(check({ verdict: "pass" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(outcome).toStrictEqual({
        check: "runtime.node-version",
        category: "runtime",
        severity: "error",
        status: CheckStatus.Passed,
      });
    });

    it("carries no finding on a pass, because a pass has nothing to explain", () => {
      const { logger } = recordingLogger();
      const outcome = runCheck({
        planned: runnable(check({ verdict: "pass" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect("finding" in outcome).toBe(false);
    });

    it("turns a warn into a warned outcome and carries the finding untouched", () => {
      const finding = {
        code: "QAT-H015",
        severity: "warning",
        explanation: "The version is newer than tested.",
      } as const;
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(
          check(
            { verdict: "warn", finding },
            { id: "cypress.installed", category: "cypress-installation" },
          ),
        ),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(outcome).toMatchObject({
        status: CheckStatus.Warned,
        category: "cypress-installation",
        severity: "error",
      });
      // Identity, not equality: the runner must not copy or reword a finding, or the report would drift from the check that
      // produced it within one release.
      if (outcome.status !== CheckStatus.Warned)
        throw new Error("Expected a warned outcome.");
      expect(outcome.finding).toBe(finding);
    });

    it("turns a fail into a failed outcome", () => {
      const finding = {
        code: "QAT-H018",
        severity: "error",
        explanation: "There is no configuration.",
      } as const;
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(check({ verdict: "fail", finding })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(outcome).toMatchObject({ status: CheckStatus.Failed });
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Isolation                                                                */
  /* ------------------------------------------------------------------------ */

  describe("isolation", () => {
    /**
     * A check whose `evaluate` throws the given value.
     *
     * Built from the fixture and then overridden, rather than by passing a throwing function as `verdict`: the fixture's
     * parameter is `CheckVerdict | (() => CheckVerdict)`, and routing a throw through that union made the test's intent —
     * "the check throws" — depend on which branch of a fixture's conditional ran.
     */
    function throwing(thrown: unknown): CheckDefinition {
      return {
        ...check({ verdict: "pass" }),
        evaluate: () => {
          throw thrown;
        },
      };
    }

    it("reports a throwing check as skipped rather than propagating", () => {
      const { logger } = recordingLogger();

      // Deliberately not wrapped in an `expect(...).toThrow` assertion: if `runCheck` propagated, this line fails the test
      // with the throw itself, which says more than an assertion about a wrapper would.
      const outcome = runCheck({
        planned: runnable(throwing(new Error("boom"))),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      // Not `failed`: the project has done nothing wrong. Not `passed`: the question was never answered. `skipped` with a
      // cause is the only honest status, and it keeps the rest of the run alive.
      expect(outcome).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.InputUnavailable,
      });
    });

    it("says plainly that a thrown check is a defect in QAT", () => {
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(throwing(new Error("boom"))),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      if (outcome.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");

      // The wording matters: a reader must not go looking for a problem in their project when the problem is ours.
      expect(outcome.explanation).toMatch(/defect in QAT/);
      expect(outcome.explanation).toMatch(/not in your project/);
    });

    it("names a stable error code in the explanation, so a crash is searchable", () => {
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(throwing(new Error("boom"))),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      if (outcome.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");

      // The code is the handle a bug report quotes; the message and stack stay out of it, because the first may carry a
      // project value and the second carries absolute paths.
      expect(outcome.explanation).toMatch(/QAT-DIAG-CHECK-CRASHED/);
    });

    it("carries a thrown ApplicationError's own code rather than the generic one", () => {
      const { logger } = recordingLogger();
      const coded = Object.assign(new Error("configuration refused"), {
        code: "QAT-CONFIG-001",
      });

      const outcome = runCheck({
        planned: runnable(throwing(coded)),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      if (outcome.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      expect(outcome.explanation).toMatch(/QAT-CONFIG-001/);
    });

    it("contains a thrown value that is not an Error, because a check can throw anything", () => {
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(throwing({ code: "EBOOM" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      // An object rather than a string: it is what a hostile or third-party throw actually looks like, and it exercises
      // the same path — the runner must not depend on `instanceof Error` to decide whether it may continue.
      expect(outcome.status).toBe(CheckStatus.Skipped);
    });

    it("recovers the code from a non-Error throw that carries one", () => {
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(throwing({ code: "EBOOM" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      if (outcome.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      expect(outcome.explanation).toMatch(/EBOOM/);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Budget                                                                   */
  /* ------------------------------------------------------------------------ */

  describe("the run budget", () => {
    it("skips without running when no budget remains", () => {
      const { logger, started } = recordingLogger();
      let evaluated = false;

      const outcome = runCheck({
        planned: runnable(
          check(() => {
            evaluated = true;
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock: movableClock(),
        logger,
        policy,
        remainingMs: 0,
      });

      expect(outcome).toMatchObject({
        status: CheckStatus.Skipped,
        reason: CheckSkipReason.InputUnavailable,
      });
      if (outcome.status !== CheckStatus.Skipped)
        throw new Error("Expected a skipped outcome.");
      expect(outcome.explanation).toMatch(/run budget/);
      // The two facts that make this a skip rather than a failure: the check never ran, and nothing was logged as though it had.
      expect(evaluated).toBe(false);
      expect(started).toHaveLength(0);
    });

    it("runs a check when a positive slice remains, however small", () => {
      const { logger } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(check({ verdict: "pass" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
        remainingMs: 1,
      });

      // "Small but non-zero" is still a decision to start; the bound is what keeps it from running long.
      expect(outcome.status).toBe(CheckStatus.Passed);
    });
  });

  /* ------------------------------------------------------------------------ */
  /* Observation                                                              */
  /* ------------------------------------------------------------------------ */

  describe("observation", () => {
    it("logs a start and a finish, exactly once each", () => {
      const { logger, started, finished } = recordingLogger();

      runCheck({
        planned: runnable(check({ verdict: "pass" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(started).toHaveLength(1);
      expect(finished).toHaveLength(1);
    });

    it("logs the start before the check runs, so a hanging check leaves a trail", () => {
      const { logger, started } = recordingLogger();
      const order: string[] = [];

      runCheck({
        planned: runnable(
          check(() => {
            order.push(`evaluate:${started.length}`);
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      // One start event already recorded when `evaluate` runs. Reversed, the trail would name the check only after it
      // returned — which is precisely the case a hang never reaches.
      expect(order).toStrictEqual(["evaluate:1"]);
    });

    it("reports the duration the clock measured, not one it guessed", () => {
      const clock = movableClock();
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(
          check(() => {
            clock.advance(37);
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock,
        logger,
        policy,
      });

      expect(only(finished, "finished event").durationMs).toBe(37);
    });

    it("marks a check slow when it exceeds its category bound", () => {
      const clock = movableClock();
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(
          check(() => {
            clock.advance(1_001);
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock,
        logger,
        policy,
      });

      // `runtime` is bounded at 1 000 in the policy above, so a millisecond past it is slow — and still a pass, because
      // the bound is measured, not enforced.
      expect(only(finished, "finished event").slow).toBe(true);
    });

    it("marks a check on its bound as not slow, because the comparison is inclusive on the usable side", () => {
      const clock = movableClock();
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(
          check(() => {
            clock.advance(1_000);
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock,
        logger,
        policy,
      });

      expect(only(finished, "finished event").slow).toBe(false);
    });

    it("does not call a check slow merely because the run was nearly out of budget", () => {
      // The regression this suite exists to keep closed. `slow` is measured against the check's *category* bound, never
      // against the clamped remainder: a 300 ms check with 50 ms of run budget left is a late check, not a slow one, and
      // the earlier implementation published the scheduling fact as a performance claim.
      const clock = movableClock();
      const { logger, finished } = recordingLogger();

      const outcome = runCheck({
        planned: runnable(
          check(() => {
            clock.advance(300);
            return { verdict: "pass" };
          }),
        ),
        facts,
        clock,
        logger,
        policy,
        remainingMs: 50,
      });

      const finish = only(finished, "finished event");
      expect(finish.durationMs).toBe(300);
      expect(finish.slow).toBe(false);
      expect(outcome.status).toBe(CheckStatus.Passed);
    });

    it("records the outcome's status on the finish event, so a log can be grouped without the report", () => {
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(
          check({
            verdict: "warn",
            finding: {
              code: "QAT-H015",
              severity: "warning",
              explanation: "x",
            },
          }),
        ),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(only(finished, "finished event").status).toBe(CheckStatus.Warned);
    });

    it("logs a finish for a check that threw, so a defect is visible in the log as well as the report", () => {
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(
          check(() => {
            throw new Error("boom");
          }),
        ),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      const finish = only(finished, "finished event");
      expect(finish.status).toBe(CheckStatus.Skipped);
      // The one field that makes a crash traceable: a status alone says a question went unanswered, not that QAT's own code
      // failed to answer it.
      expect(finish.errorCode).toBe("QAT-DIAG-CHECK-CRASHED");
    });

    it("records no error code for a check that answered", () => {
      const { logger, finished } = recordingLogger();

      runCheck({
        planned: runnable(check({ verdict: "pass" })),
        facts,
        clock: movableClock(),
        logger,
        policy,
      });

      expect(only(finished, "finished event")).not.toHaveProperty("errorCode");
    });
  });
});

/* -------------------------------------------------------------------------- */
/* skipFromPlan                                                              */
/* -------------------------------------------------------------------------- */

describe("skipFromPlan", () => {
  const definition = check({ verdict: "pass" });

  it("always reports a skip with a reason and the check's own severity", () => {
    const outcome = skipFromPlan({
      planned: plannedSkip(definition, { kind: "filtered", by: "category" }),
    });

    expect(outcome).toMatchObject({
      check: "runtime.node-version",
      category: "runtime",
      severity: "error",
      status: CheckStatus.Skipped,
      reason: CheckSkipReason.InputUnavailable,
    });
  });

  it("names the filter for a check that was out of scope", () => {
    const outcome = skipFromPlan({
      planned: plannedSkip(definition, { kind: "filtered", by: "category" }),
    });

    if (outcome.status !== CheckStatus.Skipped)
      throw new Error("Expected a skipped outcome.");
    expect(outcome.explanation).toBe("Not selected by the category filter.");
  });

  it("names what disabled a check", () => {
    const outcome = skipFromPlan({
      planned: plannedSkip(definition, {
        kind: "disabled",
        by: "configuration",
      }),
    });

    if (outcome.status !== CheckStatus.Skipped)
      throw new Error("Expected a skipped outcome.");
    expect(outcome.explanation).toBe("Disabled by configuration.");
  });

  it("names the evidence group nobody gathered", () => {
    const outcome = skipFromPlan({
      planned: plannedSkip(definition, {
        kind: "evidence-not-gathered",
        group: "cypress",
      }),
    });

    if (outcome.status !== CheckStatus.Skipped)
      throw new Error("Expected a skipped outcome.");
    expect(outcome.explanation).toBe(
      "The cypress evidence this check reads was not gathered.",
    );
  });

  it("says an unscheduled check was not scheduled, rather than printing nothing", () => {
    const outcome = skipFromPlan({
      planned: { check: definition, action: "skip", position: 0 },
    });

    if (outcome.status !== CheckStatus.Skipped)
      throw new Error("Expected a skipped outcome.");
    expect(outcome.explanation).toBe("The check was not scheduled.");
  });

  it("carries no duration, because the outcome union has no field for one", () => {
    // Recorded here rather than in the type's documentation: timings belong to the structured log, where the runner puts
    // them, and a duration smuggled into an explanation would be a second, untypechecked channel.
    const outcome = skipFromPlan({
      planned: plannedSkip(definition, { kind: "filtered", by: "category" }),
    });

    expect("durationMs" in outcome).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* resolveBounds                                                             */
/* -------------------------------------------------------------------------- */

describe("resolveBounds", () => {
  it("uses the category's own bound for both numbers when the run is unconstrained", () => {
    expect(
      resolveBounds(
        check(
          { verdict: "pass" },
          { id: "cypress.installed", category: "cypress-installation" },
        ),
        policy,
      ),
    ).toStrictEqual({ categoryMs: 2_000, effectiveMs: 2_000 });
  });

  it("falls back to the default for a category the policy does not name", () => {
    // A partial record is legal in the policy, so this path is reachable: an override may set one category and leave the
    // rest.
    expect(
      resolveBounds(
        check(
          { verdict: "pass" },
          { id: "project.recognised", category: "project-structure" },
        ),
        policy,
      ),
    ).toStrictEqual({ categoryMs: 5_000, effectiveMs: 5_000 });
  });

  it("clamps the category bound to the policy ceiling, even if a hand-built policy names more", () => {
    const generous: TimeoutPolicy = {
      ...policy,
      categoryTimeoutMs: { runtime: MAX_CHECK_TIMEOUT_MS * 2 },
    };

    expect(resolveBounds(check({ verdict: "pass" }), generous)).toStrictEqual({
      categoryMs: MAX_CHECK_TIMEOUT_MS,
      effectiveMs: MAX_CHECK_TIMEOUT_MS,
    });
  });

  it("is bounded by the run's remaining time when that is smaller", () => {
    expect(
      resolveBounds(check({ verdict: "pass" }), policy, 250),
    ).toStrictEqual({
      categoryMs: 1_000,
      effectiveMs: 250,
    });
  });

  it("keeps the category bound intact when the remainder clamps it", () => {
    // The two numbers answer different questions, and this is the case that proves they are not the same number: the
    // check still has a 1 000 ms category bound, and only 50 ms of run left to use it.
    expect(resolveBounds(check({ verdict: "pass" }), policy, 50)).toStrictEqual(
      {
        categoryMs: 1_000,
        effectiveMs: 50,
      },
    );
  });

  it("is not raised by a remainder larger than the check's own bound", () => {
    expect(
      resolveBounds(check({ verdict: "pass" }), policy, 9_000),
    ).toStrictEqual({
      categoryMs: 1_000,
      effectiveMs: 1_000,
    });
  });

  it("reports a non-positive effective bound when nothing remains, which the caller reads as 'do not start'", () => {
    expect(
      resolveBounds(check({ verdict: "pass" }), policy, 0).effectiveMs,
    ).toBe(0);
    expect(
      resolveBounds(check({ verdict: "pass" }), policy, -5).effectiveMs,
    ).toBe(-5);
  });

  it("is pure: the same inputs give the same bounds, so a printed policy explains a run", () => {
    const definition = check({ verdict: "pass" });

    expect(resolveBounds(definition, policy, 500)).toStrictEqual(
      resolveBounds(definition, policy, 500),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Identity and evidence                                                     */
/* -------------------------------------------------------------------------- */

describe("identity", () => {
  it("carries the category the check declared, not one derived from its identifier", () => {
    // The two are separate axes: `cypress.installed` is grouped under `cypress-installation` for a reader, and the runner
    // must not try to infer that from the string.
    const { logger } = recordingLogger();

    const outcome = runCheck({
      planned: runnable(
        check(
          { verdict: "pass" },
          { id: "cypress.installed", category: "cypress-installation" },
        ),
      ),
      facts,
      clock: movableClock(),
      logger,
      policy,
    });

    expect(outcome.category).toBe("cypress-installation");
  });

  it("passes the facts through to the check unchanged", () => {
    const supplied: CheckFacts = { cypress: { results: [] } };
    const { logger } = recordingLogger();

    let received: CheckFacts | undefined;

    // Built inline rather than through the fixture, because this test is about the argument the runner hands over — the
    // fixture exists to vary *verdicts*, and bending it to capture arguments needed a cast that then silently changed what
    // `evaluate` returned.
    const spying: CheckDefinition = {
      ...check({ verdict: "pass" }),
      evaluate: (given) => {
        received = given;
        return { verdict: "pass" };
      },
    };

    runCheck({
      planned: runnable(spying),
      facts: supplied,
      clock: movableClock(),
      logger,
      policy,
    });

    // Identity again: a copied fact set would let two checks read two different filesystems, which is the disagreement the
    // whole gather-once design exists to prevent.
    expect(received).toBe(supplied);
  });
});
