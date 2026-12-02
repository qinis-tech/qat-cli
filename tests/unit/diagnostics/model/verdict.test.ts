/**
 * The verdict: one word, derived, never assigned.
 *
 * The file's whole reason for existing is the defect it was written from — a report that said `ready` while a blocking
 * finding sat underneath it and the process exited 2. So the cases below are organised around three questions, in the
 * order the implementation asks them:
 *
 *   1. does anything block?
 *   2. is there advice to give?
 *   3. did we learn what we set out to learn?
 *
 * The third is the one that is easy to get wrong, and the one with the least obvious rule: a skip caused by a failed
 * prerequisite is a *consequence* already visible in the report, while a skip caused by missing evidence is an *absence*
 * nothing else records. Only the absence caps the verdict. Encoding that distinction here is the point of the gap tests
 * below, because it is the distinction a future reader will most want to "simplify" away.
 *
 * Fixtures are literals, not factories with clocks and catalogues: the verdict is a pure function of outcomes and a flag,
 * and a test that needs a filesystem to state "this run is blocked" is testing the wrong thing.
 */
import { describe, expect, it } from "vitest";

import {
  CheckSkipReason,
  CheckStatus,
  type CheckFinding,
  type CheckOutcome,
} from "~/core/application/checks.js";
import {
  assertVerdictConsistent,
  countIncomplete,
  deriveVerdict,
  VerdictDivergedError,
} from "~/diagnostics/models/verdict.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** A minimal finding. Annotated rather than asserted, so a new required field fails here rather than downstream. */
function finding(overrides: Partial<CheckFinding> = {}): CheckFinding {
  const base: CheckFinding = {
    code: "QAT-H018",
    severity: "error",
    explanation: "A condition was observed.",
  };

  return { ...base, ...overrides };
}

const passed = (
  check: CheckOutcome["check"] = "runtime.node-version",
): CheckOutcome => ({
  check,
  category: "runtime",
  severity: "error",
  status: CheckStatus.Passed,
});

const warned = (
  check: CheckOutcome["check"] = "cypress.installed",
): CheckOutcome => ({
  check,
  category: "cypress-installation",
  severity: "warning",
  status: CheckStatus.Warned,
  finding: finding({ code: "QAT-H015", severity: "warning" }),
});

const failed = (
  check: CheckOutcome["check"] = "cypress.configuration-located",
): CheckOutcome => ({
  check,
  category: "cypress-configuration",
  severity: "error",
  status: CheckStatus.Failed,
  finding: finding(),
});

/**
 * A skip whose cause is already an outcome in the same report.
 *
 * This is the ordinary cascade: the check that failed is the fact, and this is what it prevented. It must not cap the
 * verdict, and the "does not treat a consequence as an absence" case below is what says so.
 */
const skippedForPrerequisite = (
  check: CheckOutcome["check"] = "cypress.version-supported",
): CheckOutcome => ({
  check,
  category: "cypress-installation",
  severity: "error",
  status: CheckStatus.Skipped,
  reason: CheckSkipReason.PreconditionFailed,
  explanation: "Skipped because cypress.installed did not produce a verdict.",
});

/**
 * A skip with nothing behind it.
 *
 * Nobody gathered the evidence this check reads, so the question was never asked — and, unlike the cascade above, there
 * is no other outcome a reader can consult to discover that. Worded after the real message, because a fixture whose prose
 * drifts from production teaches the wrong thing.
 */
const unevaluable = (
  check: CheckOutcome["check"] = "environment.package-manager",
): CheckOutcome => ({
  check,
  category: "package-manager",
  severity: "warning",
  status: CheckStatus.Skipped,
  reason: CheckSkipReason.InputUnavailable,
  explanation:
    "The package-manager evidence this check reads was not gathered.",
});

const relaxed = { strict: false };
const strict = { strict: true };

/* -------------------------------------------------------------------------- */
/* countIncomplete                                                            */
/* -------------------------------------------------------------------------- */

describe("countIncomplete", () => {
  it("counts a skip nobody else in the report explains", () => {
    expect(countIncomplete([passed(), unevaluable()])).toBe(1);
  });

  it("does not count a skip caused by a failed prerequisite", () => {
    // The rule that keeps the verdict honest in both directions. Counting this would cap every run containing a cascade
    // at "not fully evaluated" — which is every run with a failure, so the cap would be permanent and meaningless.
    expect(countIncomplete([skippedForPrerequisite()])).toBe(0);
  });

  it("counts only gaps, when gaps and cascades are mixed", () => {
    expect(
      countIncomplete([
        failed(),
        skippedForPrerequisite(),
        skippedForPrerequisite("qat.configuration-valid"),
        unevaluable(),
      ]),
    ).toBe(1);
  });

  it("never counts an outcome that produced a verdict", () => {
    expect(countIncomplete([passed(), warned(), failed()])).toBe(0);
  });

  it("is zero for an empty run", () => {
    expect(countIncomplete([])).toBe(0);
  });

  it("does not depend on the order it is given", () => {
    const outcomes = [
      unevaluable(),
      skippedForPrerequisite(),
      unevaluable("qat.configuration-loadable"),
    ];

    expect(countIncomplete(outcomes)).toBe(
      countIncomplete([...outcomes].reverse()),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* deriveVerdict                                                              */
/* -------------------------------------------------------------------------- */

describe("deriveVerdict", () => {
  it("is ready when everything that applied passed", () => {
    expect(
      deriveVerdict({
        outcomes: [passed(), passed("project.recognised")],
        ...relaxed,
      }),
    ).toBe("ready");
  });

  it("is ready for an empty run", () => {
    // Nothing to find is not the same as nothing found; the caller decides whether an empty run is meaningful, and the
    // verdict does not invent a caveat it cannot substantiate.
    expect(deriveVerdict({ outcomes: [], ...strict })).toBe("ready");
  });

  it("is blocked by a single failure, in either mode", () => {
    expect(deriveVerdict({ outcomes: [passed(), failed()], ...relaxed })).toBe(
      "blocked",
    );
    expect(deriveVerdict({ outcomes: [failed()], ...strict })).toBe("blocked");
  });

  it("is ready-with-warnings for a warning in the default mode, and blocked under strict", () => {
    // The same outcomes, two words. Strictness reclassifies the *run*, not the finding — which is why it is an argument
    // here and appears nowhere in an outcome.
    const outcomes = [passed(), warned()];

    expect(deriveVerdict({ outcomes, ...relaxed })).toBe("ready-with-warnings");
    expect(deriveVerdict({ outcomes, ...strict })).toBe("blocked");
  });

  it("is ready-with-warnings for a gap, even with no warnings at all", () => {
    // The defect in one assertion: three checks passed, a dozen could not be evaluated, no warning was raised. The old
    // rule called that `ready`, and the words on screen said "healthy".
    expect(
      deriveVerdict({
        outcomes: [passed(), passed("project.recognised"), unevaluable()],
        ...relaxed,
      }),
    ).toBe("ready-with-warnings");
  });

  it("does not promote a gap to blocked under strict", () => {
    // `--strict` is documented as "treat warnings as blocking". A check that could not run is an absence, not a warning,
    // and failing CI for a defect in the caller's assembly is the opposite of useful. The verdict caps; the exit status
    // follows the verdict.
    expect(
      deriveVerdict({ outcomes: [passed(), unevaluable()], ...strict }),
    ).toBe("ready-with-warnings");
  });

  it("stays at ready-with-warnings when warnings and gaps are both present", () => {
    // Two reasons to advise, one word. The verdict is not a counter, and a longer list of complaints is not a louder one.
    expect(
      deriveVerdict({ outcomes: [warned(), unevaluable()], ...relaxed }),
    ).toBe("ready-with-warnings");
  });

  it("is blocked rather than advised when a failure sits among warnings and gaps", () => {
    expect(
      deriveVerdict({
        outcomes: [failed(), warned(), unevaluable()],
        ...relaxed,
      }),
    ).toBe("blocked");
  });

  it("does not treat a cascade as a gap", () => {
    // A failure and everything it prevented. The failure is the answer; the skips are the footnote.
    expect(
      deriveVerdict({
        outcomes: [
          failed(),
          skippedForPrerequisite(),
          skippedForPrerequisite("cypress.version-supported"),
        ],
        ...relaxed,
      }),
    ).toBe("blocked");

    // And a run whose only skip is a cascade but whose cause is a warning: the warning is what caps it, not the cascade.
    expect(
      deriveVerdict({
        outcomes: [warned(), skippedForPrerequisite()],
        ...relaxed,
      }),
    ).toBe("ready-with-warnings");
  });

  it("does not depend on the order it is given", () => {
    const outcomes = [passed(), warned(), unevaluable(), failed()];

    expect(deriveVerdict({ outcomes, ...relaxed })).toBe(
      deriveVerdict({ outcomes: [...outcomes].reverse(), ...relaxed }),
    );
  });

  it("counts duplicates as separate outcomes but reaches the same word", () => {
    expect(deriveVerdict({ outcomes: [failed(), failed()], ...relaxed })).toBe(
      "blocked",
    );
    expect(
      deriveVerdict({ outcomes: [unevaluable(), unevaluable()], ...relaxed }),
    ).toBe("ready-with-warnings");
  });
});

/* -------------------------------------------------------------------------- */
/* assertVerdictConsistent                                                    */
/* -------------------------------------------------------------------------- */

describe("assertVerdictConsistent", () => {
  it("returns silently when the recorded verdict matches the outcomes", () => {
    const outcomes = [passed(), failed()];

    expect(() =>
      assertVerdictConsistent({ verdict: "blocked", outcomes, ...relaxed }),
    ).not.toThrow();
  });

  it("throws when a blocked run has been recorded as ready", () => {
    // The original defect, reproduced as a test: a structural assessment produced `ready` while a health check had
    // failed. Continuing would print a reassuring word over a red status.
    const outcomes = [passed(), failed()];

    expect(() =>
      assertVerdictConsistent({ verdict: "ready", outcomes, ...relaxed }),
    ).toThrow(VerdictDivergedError);
  });

  it("throws when a healthy run has been recorded as blocked", () => {
    expect(() =>
      assertVerdictConsistent({
        verdict: "blocked",
        outcomes: [passed()],
        ...relaxed,
      }),
    ).toThrow(VerdictDivergedError);
  });

  it("throws when a gap-capped run has been recorded as ready", () => {
    // The quieter version of the same defect: no failure anywhere, so nothing looks wrong, and the only thing standing
    // between the user and "healthy" is this assertion.
    expect(() =>
      assertVerdictConsistent({
        verdict: "ready",
        outcomes: [passed(), unevaluable()],
        ...relaxed,
      }),
    ).toThrow(VerdictDivergedError);
  });

  it("accepts a strict-promoted blocked verdict when it is checked with the same strictness", () => {
    // Consistency is judged against the same run configuration the verdict was derived from. Checking a strict verdict
    // with `strict: false` would report a divergence that does not exist — and a guard that cries wolf is a guard people
    // disable.
    const outcomes = [passed(), warned()];

    expect(() =>
      assertVerdictConsistent({ verdict: "blocked", outcomes, ...strict }),
    ).not.toThrow();
  });

  it("carries a code a caller can branch on, and names both words", () => {
    const error = captureError(() =>
      assertVerdictConsistent({
        verdict: "ready",
        outcomes: [failed()],
        ...relaxed,
      }),
    );

    expect(error).toBeInstanceOf(VerdictDivergedError);
    expect(error.code).toBe("QAT-DIAG-VERDICT-DIVERGED");
    expect(error.message).toContain("ready");
    expect(error.message).toContain("blocked");
  });
});

/* -------------------------------------------------------------------------- */
/* Purity                                                                     */
/* -------------------------------------------------------------------------- */

describe("purity", () => {
  it("does not mutate or re-order its input", () => {
    const outcomes = Object.freeze([warned(), passed()]);
    const before = [...outcomes];

    deriveVerdict({ outcomes, ...relaxed });
    countIncomplete(outcomes);

    expect(outcomes).toStrictEqual(before);
  });

  it("returns the same word for the same input, repeatedly", () => {
    const input = { outcomes: [passed(), unevaluable(), warned()], ...relaxed };

    expect(deriveVerdict(input)).toBe(deriveVerdict(input));
  });

  it("scales linearly enough not to matter", () => {
    // A guard against an accidental O(n²) — a `.filter().length` inside a `.some()` would pass every behavioural test
    // above and still be wrong. The bound is loose enough that only a real complexity regression trips it.
    const many = Array.from({ length: 10_000 }, () => passed());

    const started = performance.now();
    const verdict = deriveVerdict({ outcomes: many, ...relaxed });
    const elapsed = performance.now() - started;

    expect(verdict).toBe("ready");
    expect(elapsed).toBeLessThan(250);
  });
});

/**
 * Runs a callback that is expected to throw, and returns the error with its type narrowed.
 *
 * Written here rather than imported, because the assertion helper a suite uses should be the one it can read: the two
 * lines below are the whole contract, and reaching across the tree for a shared `captureError` would hide which assertion
 * is actually being made.
 */
function captureError(run: () => void): VerdictDivergedError {
  try {
    run();
  } catch (error) {
    if (error instanceof VerdictDivergedError) return error;
    throw error;
  }

  throw new Error(
    "Expected the call to throw VerdictDivergedError, but it returned.",
  );
}
