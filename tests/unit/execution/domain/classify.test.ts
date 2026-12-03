/**
 * Status classification.
 *
 * The tests are grouped by the question each one answers, not by the function they call:
 *
 *   1. mapping      every rule reaches the status the precedence table promises
 *   2. precedence   where two facts disagree, which one wins
 *   3. negative     the conclusions that must never be drawn
 *   4. totality     every combination of facts produces a classification
 *   5. table        the rule table and the id list agree, so documentation cannot drift
 *   6. helpers      the guards and the rule description
 *
 * Nothing here fakes a process. Classification reads six values and returns a value,
 * which is exactly why the status is derived instead of asserted: the whole decision is
 * testable in microseconds, with no spawn, no clock and no filesystem.
 */
import { describe, expect, it } from "vitest";

import { ExecutionStatus } from "~/core/domain/execution.js";
import {
  CLASSIFICATION_BASES,
  CLASSIFICATION_RULES,
  CLASSIFICATION_RULE_TABLE,
  INTERRUPT_SIGNALS,
  classifyExecution,
  describeClassificationRule,
  isClassificationBasis,
  isClassificationRuleId,
  type ClassificationBasis,
  type ClassificationObservation,
  type ClassificationRuleId,
} from "~/execution/domain/classify.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The shape most overrides start from: a run that started, exited cleanly and was
 * judged successful. Each test changes only the facts its rule owns, which keeps the
 * reason a case passes visible in the case itself.
 */
const PASSING: ClassificationObservation = {
  started: true,
  exitCode: 0,
  signal: null,
  timedOut: false,
  interruptRequested: false,
  frameworkOutcome: "passed",
};

const observe = (
  overrides: Partial<ClassificationObservation> = {},
): ClassificationObservation => ({ ...PASSING, ...overrides });

interface ClassificationCase {
  readonly name: string;
  readonly observation: ClassificationObservation;
  readonly status: ExecutionStatus;
  readonly rule: ClassificationRuleId;
  readonly basis: ClassificationBasis;
}

/**
 * One observation per rule, in the order the table declares them.
 *
 * Every entry is a case a real run can produce, so this doubles as the worked example
 * set the architecture document quotes: `never-started` is a refused spawn,
 * `missing-exit-code` is a process whose exit was never observed, and so on.
 */
const RULE_CASES: readonly ClassificationCase[] = [
  {
    name: "a refused spawn never started",
    observation: observe({
      started: false,
      exitCode: null,
      frameworkOutcome: "unknown",
    }),
    status: ExecutionStatus.Errored,
    rule: "never-started",
    basis: "lifecycle",
  },
  {
    name: "the deadline fired",
    observation: observe({
      exitCode: null,
      signal: "SIGKILL",
      timedOut: true,
      frameworkOutcome: "unknown",
    }),
    status: ExecutionStatus.Errored,
    rule: "deadline-exceeded",
    basis: "lifecycle",
  },
  {
    name: "a caller asked the run to stop",
    observation: observe({
      exitCode: null,
      interruptRequested: true,
      frameworkOutcome: "unknown",
    }),
    status: ExecutionStatus.Cancelled,
    rule: "interrupt-requested",
    basis: "lifecycle",
  },
  {
    name: "an interrupt signal arrived with no request recorded",
    observation: observe({
      exitCode: null,
      signal: "SIGINT",
      frameworkOutcome: "unknown",
    }),
    status: ExecutionStatus.Cancelled,
    rule: "interrupt-signal",
    basis: "lifecycle",
  },
  {
    name: "the process was killed by a non-interrupt signal",
    observation: observe({
      exitCode: null,
      signal: "SIGSEGV",
      frameworkOutcome: "unknown",
    }),
    status: ExecutionStatus.Errored,
    rule: "terminated-by-signal",
    basis: "exit-code",
  },
  {
    name: "the process ended with no exit code and no signal",
    observation: observe({ exitCode: null, frameworkOutcome: "unknown" }),
    status: ExecutionStatus.Errored,
    rule: "missing-exit-code",
    basis: "incomplete",
  },
  {
    name: "the exit code and the verdict disagree",
    observation: observe({ exitCode: 0, frameworkOutcome: "failed" }),
    status: ExecutionStatus.Errored,
    rule: "verdict-conflict",
    basis: "conflict",
  },
  {
    name: "the framework judged the suite unsuccessful",
    observation: observe({ exitCode: 1, frameworkOutcome: "failed" }),
    status: ExecutionStatus.Failed,
    rule: "framework-reported-failure",
    basis: "framework-report",
  },
  {
    name: "the suite ran and exited cleanly",
    observation: observe(),
    status: ExecutionStatus.Succeeded,
    rule: "clean-exit",
    basis: "exit-code",
  },
  {
    name: "a non-zero exit with no readable verdict",
    observation: observe({ exitCode: 137, frameworkOutcome: "unknown" }),
    status: ExecutionStatus.Errored,
    rule: "unclassified-non-zero-exit",
    basis: "exit-code",
  },
];

/* -------------------------------------------------------------------------- */
/* Mapping                                                                     */
/* -------------------------------------------------------------------------- */

describe("rule to status mapping", () => {
  it.each<ClassificationCase>(RULE_CASES)(
    "$name",
    ({ observation, status, rule, basis }) => {
      expect(classifyExecution(observation)).toStrictEqual({
        status,
        rule,
        basis,
      });
    },
  );

  it("reaches every rule the table declares, so none is dead", (): void => {
    const reached = new Set(RULE_CASES.map((testCase) => testCase.rule));

    expect([...reached].sort()).toStrictEqual([...CLASSIFICATION_RULES].sort());
  });

  it("reaches every status the domain defines, so none is unrepresentable", () => {
    const reached = new Set(RULE_CASES.map((testCase) => testCase.status));

    // Read from the domain constant rather than a hand-written list, so a status added
    // upstream fails this assertion instead of being silently omitted.
    expect([...reached].sort()).toStrictEqual(
      [...Object.values(ExecutionStatus)].sort(),
    );
  });

  it("returns exactly a status, a rule and a basis", () => {
    // A guard against a field being added to the classification without a matching
    // change to the summary projection that stores it.
    expect(Object.keys(classifyExecution(observe())).sort()).toStrictEqual([
      "basis",
      "rule",
      "status",
    ]);
  });

  it("does not mutate the observation it was given", () => {
    const observation = observe({ exitCode: 1, frameworkOutcome: "failed" });
    const snapshot = { ...observation };

    classifyExecution(observation);

    expect(observation).toStrictEqual(snapshot);
  });
});

/* -------------------------------------------------------------------------- */
/* Precedence                                                                  */
/* -------------------------------------------------------------------------- */

describe("precedence", () => {
  it("reports a timeout even when the child exited cleanly", () => {
    // A child that handled the deadline signal and exited 0 is still a timeout: the
    // deadline explains the stop, and the exit code must not overrule it.
    expect(classifyExecution(observe({ timedOut: true }))).toMatchObject({
      status: ExecutionStatus.Errored,
      rule: "deadline-exceeded",
    });
  });

  it("reports a timeout even when the child was killed by a signal", () => {
    expect(
      classifyExecution(
        observe({ timedOut: true, exitCode: null, signal: "SIGKILL" }),
      ),
    ).toMatchObject({
      status: ExecutionStatus.Errored,
      rule: "deadline-exceeded",
    });
  });

  it("prefers the deadline to a recorded interrupt request", () => {
    expect(
      classifyExecution(
        observe({ timedOut: true, interruptRequested: true, exitCode: null }),
      ),
    ).toMatchObject({ rule: "deadline-exceeded" });
  });

  it("prefers a recorded interrupt request to the signal it produced", () => {
    // Our own intent is stronger evidence than the delivery mechanism.
    expect(
      classifyExecution(
        observe({
          exitCode: null,
          signal: "SIGTERM",
          interruptRequested: true,
        }),
      ),
    ).toMatchObject({
      status: ExecutionStatus.Cancelled,
      rule: "interrupt-requested",
    });
  });

  it("prefers an interrupt signal to a clean exit", () => {
    expect(
      classifyExecution(
        observe({ signal: "SIGTERM", interruptRequested: false }),
      ),
    ).toMatchObject({
      status: ExecutionStatus.Cancelled,
      rule: "interrupt-signal",
    });
  });

  it("prefers a crash signal to a missing exit code", () => {
    // Both facts are present; naming the signal is more useful than saying "no code".
    expect(
      classifyExecution(
        observe({
          exitCode: null,
          signal: "SIGABRT",
          frameworkOutcome: "unknown",
        }),
      ),
    ).toMatchObject({
      status: ExecutionStatus.Errored,
      rule: "terminated-by-signal",
    });
  });

  it("prefers a missing exit code to a failing verdict", () => {
    // A failed record must carry the exit code that proves it, so an unobserved code is
    // an infrastructure outcome rather than a test verdict.
    expect(
      classifyExecution(
        observe({ exitCode: null, frameworkOutcome: "failed" }),
      ),
    ).toMatchObject({
      status: ExecutionStatus.Errored,
      rule: "missing-exit-code",
    });
  });

  it("prefers never-started to every other fact recorded alongside it", () => {
    expect(
      classifyExecution({
        started: false,
        exitCode: 1,
        signal: "SIGTERM",
        timedOut: true,
        interruptRequested: true,
        frameworkOutcome: "failed",
      }),
    ).toMatchObject({ status: ExecutionStatus.Errored, rule: "never-started" });
  });

  it.each(INTERRUPT_SIGNALS)(
    "treats %s as a cancellation, not a crash",
    (signal) => {
      expect(
        classifyExecution(
          observe({ exitCode: null, signal, frameworkOutcome: "unknown" }),
        ),
      ).toMatchObject({
        status: ExecutionStatus.Cancelled,
        rule: "interrupt-signal",
      });
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Negative                                                                    */
/* -------------------------------------------------------------------------- */

describe("conclusions that must never be drawn", () => {
  it.each(["SIGSEGV", "SIGABRT", "SIGBUS", "SIGKILL"])(
    "never reports %s as a cancellation",
    (signal) => {
      const classification = classifyExecution(
        observe({ exitCode: null, signal, frameworkOutcome: "unknown" }),
      );

      expect(classification.status).not.toBe(ExecutionStatus.Cancelled);
      expect(classification.rule).not.toBe("interrupt-signal");
    },
  );

  it("never reports a failing verdict as succeeded", () => {
    const classification = classifyExecution(
      observe({ exitCode: 1, frameworkOutcome: "failed" }),
    );

    expect(classification.status).not.toBe(ExecutionStatus.Succeeded);
  });

  it("never reports an unknown verdict as failed", () => {
    // Silence is not a verdict; it is the reason the process facts decide.
    const classification = classifyExecution(
      observe({ exitCode: 137, frameworkOutcome: "unknown" }),
    );

    expect(classification.status).not.toBe(ExecutionStatus.Failed);
  });

  it("never reports an unobserved exit code as succeeded", () => {
    const classification = classifyExecution(
      observe({ exitCode: null, frameworkOutcome: "unknown" }),
    );

    expect(classification.status).not.toBe(ExecutionStatus.Succeeded);
  });

  it("never reports a cancelled run with a rule from any other group", () => {
    const cancelled: ClassificationObservation[] = [
      observe({
        exitCode: null,
        interruptRequested: true,
        frameworkOutcome: "unknown",
      }),
      observe({
        exitCode: null,
        signal: "SIGINT",
        frameworkOutcome: "unknown",
      }),
      observe({ exitCode: 130, signal: "SIGINT", frameworkOutcome: "unknown" }),
    ];

    for (const observation of cancelled) {
      const { status, rule } = classifyExecution(observation);
      expect(status).toBe(ExecutionStatus.Cancelled);
      expect(["interrupt-requested", "interrupt-signal"]).toContain(rule);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Totality                                                                    */
/* -------------------------------------------------------------------------- */

describe("totality", () => {
  /**
   * Every combination of the six facts, enumerated rather than sampled.
   *
   * 2 × 4 × 3 × 2 × 2 × 3 = 288 observations. Small enough to be exhaustive, which is
   * the point: a rule that throws, or a combination that falls through the table, would
   * be a defect nobody would think to write a case for.
   */
  const EXIT_CODES = [null, 0, 1, 137] as const;
  const SIGNALS = [null, "SIGINT", "SIGSEGV"] as const;
  const OUTCOMES = ["passed", "failed", "unknown"] as const;

  const allObservations = (): readonly ClassificationObservation[] => {
    const observations: ClassificationObservation[] = [];

    for (const started of [true, false]) {
      for (const exitCode of EXIT_CODES) {
        for (const signal of SIGNALS) {
          for (const timedOut of [false, true]) {
            for (const interruptRequested of [false, true]) {
              for (const frameworkOutcome of OUTCOMES) {
                observations.push({
                  started,
                  exitCode,
                  signal,
                  timedOut,
                  interruptRequested,
                  frameworkOutcome,
                });
              }
            }
          }
        }
      }
    }

    return observations;
  };

  it("classifies every combination without throwing", () => {
    const statuses = new Set<string>();
    const rules = new Set<string>();

    for (const observation of allObservations()) {
      const classification = classifyExecution(observation);
      statuses.add(classification.status);
      rules.add(classification.rule);
    }

    expect(allObservations()).toHaveLength(288);
    // Nothing in the cross product fell outside the vocabularies.
    expect([...statuses].sort()).toStrictEqual(
      [...Object.values(ExecutionStatus)].sort(),
    );
    expect([...rules].sort()).toStrictEqual([...CLASSIFICATION_RULES].sort());
  });

  it("is deterministic", () => {
    const observation = observe({ exitCode: 137, frameworkOutcome: "unknown" });

    expect(classifyExecution(observation)).toStrictEqual(
      classifyExecution(observation),
    );
  });

  it("stays within the performance budget", () => {
    // A generous bound on purpose: this catches an accidental quadratic walk of the rule
    // table, not a micro-regression on a busy CI runner.
    const observations = allObservations();

    const started = performance.now();
    for (let index = 0; index < 100_000; index += 1) {
      classifyExecution(observations[index % observations.length]!);
    }
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(1_000);
  });
});

/* -------------------------------------------------------------------------- */
/* Table integrity                                                             */
/* -------------------------------------------------------------------------- */

describe("rule table", () => {
  it("lists its rules in the documented order", () => {
    // The array order *is* the precedence. A test that pins it means a reordering is a
    // deliberate change with a failing assertion in front of it.
    expect(CLASSIFICATION_RULE_TABLE.map((rule) => rule.id)).toStrictEqual([
      ...CLASSIFICATION_RULES,
    ]);
  });

  it("declares each rule exactly once", () => {
    const ids = CLASSIFICATION_RULE_TABLE.map((rule) => rule.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it.each(CLASSIFICATION_RULE_TABLE.map((rule) => rule.id))(
    "gives %s a status, a basis and a summary",
    (id) => {
      const rule = CLASSIFICATION_RULE_TABLE.find(
        (candidate) => candidate.id === id,
      );

      expect(rule).toBeDefined();
      if (rule === undefined) return;

      expect(Object.values(ExecutionStatus)).toContain(rule.status);
      expect(CLASSIFICATION_BASES).toContain(rule.basis);
      expect(rule.summary.trim().length).toBeGreaterThan(0);
      // Descriptions are rendered into reports; a stray trailing space shows up there.
      expect(rule.summary).toBe(rule.summary.trim());
    },
  );

  it("ends with a catch-all that applies to anything", () => {
    const last = CLASSIFICATION_RULE_TABLE.at(-1);

    expect(last?.id).toBe("unclassified-non-zero-exit");
    expect(last?.applies(observe())).toBe(true);
    expect(
      last?.applies({
        started: false,
        exitCode: null,
        signal: null,
        timedOut: false,
        interruptRequested: false,
        frameworkOutcome: "unknown",
      }),
    ).toBe(true);
  });

  it("declares the bases the classification type can carry", () => {
    expect(Object.values(CLASSIFICATION_BASES)).toHaveLength(5);
  });
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

describe("guards and descriptions", () => {
  it.each([...CLASSIFICATION_RULES])("accepts the rule id %s", (id) => {
    expect(isClassificationRuleId(id)).toBe(true);
  });

  it.each([
    [""],
    ["NEVER-STARTED"],
    ["interrupt"],
    ["unknown"],
    [undefined],
    [7],
  ])("rejects %s as a rule id", (value) => {
    expect(isClassificationRuleId(value)).toBe(false);
  });

  it.each([...CLASSIFICATION_BASES])("accepts the basis %s", (basis) => {
    expect(isClassificationBasis(basis)).toBe(true);
  });

  it.each([[""], ["Lifecycle"], ["process"], [null], [42]])(
    "rejects %s as a basis",
    (value) => {
      expect(isClassificationBasis(value)).toBe(false);
    },
  );

  it("describes a known rule with its own summary", () => {
    const described = describeClassificationRule("clean-exit");
    const tableSummary = CLASSIFICATION_RULE_TABLE.find(
      (rule) => rule.id === "clean-exit",
    )?.summary;

    expect(described).toBe(tableSummary);
    expect(described.length).toBeGreaterThan(0);
  });

  it("falls back for a rule this build does not know", () => {
    // Reached when a stored record names a rule a future build removed; the message must
    // still be printable, and must not pretend to know the rule.
    expect(
      describeClassificationRule(
        "removed-in-a-later-build" as ClassificationRuleId,
      ),
    ).toBe("Unrecognised classification rule.");
  });
});
