/**
 * Counting, and the two decisions that follow from it.
 *
 * Written against `CheckOutcome`, not against the retired `DoctorResult`. Five consequences shape every case below:
 *
 * - **Four statuses**, not five. There is no `ERROR`: a check that throws is reported by the runner as `skipped` with a
 *   cause, because "the check broke" and "the project is unwell" are different sentences.
 * - **Three severities**, not five — the catalogue's own `error | warning | information`, which is the vocabulary the
 *   product specification names.
 * - **No per-finding `blocking` flag.** A `failed` outcome *is* the blocking condition; the catalogue test guarantees only
 *   an `error`-severity check can produce one. The old "advisory failure" fixture is therefore gone: that case is now a
 *   `warned` outcome on a `warning`-severity check, which is the same fact expressed once instead of twice.
 * - **No comparator.** The report is ordered by the catalogue's declaration order, which is the order a reader fixes things
 *   in. Sorting by category would produce an order that is stable and wrong.
 * - **A gap count, separate from the skip count.** A skip caused by a failed prerequisite is a consequence already
 *   reported by the outcome that failed; a skip caused by evidence nobody gathered is the one absence a reader cannot
 *   deduce from anywhere else. The second is counted. Counting the first as well would report one condition twice,
 *   which is the same collapse `isBlocked` refuses when it declines to count a skipped consequence as a failure.
 *
 * Outcomes are built here as literals rather than through a factory. That is the point of the union: a test can state one
 * case without a constructor, a clock, a catalogue or a filesystem.
 */
import { describe, expect, it } from "vitest";

import {
  CheckSkipReason,
  CheckStatus,
  type CheckFinding,
  type CheckOutcome,
  type DoctorReport,
} from "~/core/application/checks.js";
import {
  blocksRun,
  emptySummary,
  summarise,
} from "~/diagnostics/models/summarise.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A minimal finding.
 *
 * Annotated, not asserted. `consistent-type-assertions` forbids `{ … } as T`, and the annotation is also the stronger
 * check: it says the literal must *be* a valid finding rather than promising that it is. If `CheckFinding` ever grows a
 * required field, this line fails and says which — a cast would have hidden it until a renderer read `undefined`.
 *
 * The overrides are spread after the base, so each case states only the field it is about.
 */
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
 * A skip whose cause is already in the report.
 *
 * The prerequisite failed, so this check was never asked. This is a consequence, not an absence: the failure that
 * stopped it is its own outcome, and counting it again here would say one condition is two problems.
 */
const skipped = (
  check: CheckOutcome["check"] = "qat.environment-variables-present",
): CheckOutcome => ({
  check,
  // Category and subject are different axes: the identifier says "this is an environment question about a QAT-managed
  // profile", the category says which section of the report it belongs in. That is why the id carries a `qat.` prefix the
  // category does not.
  category: "environment-profiles",
  severity: "warning",
  status: CheckStatus.Skipped,
  reason: CheckSkipReason.PreconditionFailed,
  explanation: "Not run, because qat.environment-resolvable did not pass.",
});

/**
 * A skip whose cause is *not* in the report anywhere else.
 *
 * Nobody gathered the evidence this check reads, so the question was never asked — and unlike a failed prerequisite,
 * there is no other outcome a reader can look at to learn that. This is the gap the count exists for; it is worded after
 * the real message, because a fixture whose prose drifts from production is a fixture that teaches the wrong thing.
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

const report = (outcomes: readonly CheckOutcome[]): DoctorReport => ({
  outcomes,
});

/* -------------------------------------------------------------------------- */
/* emptySummary                                                               */
/* -------------------------------------------------------------------------- */

describe("emptySummary", () => {
  it("zeroes every bucket and names every member of each closed set", () => {
    const summary = emptySummary();

    expect(summary.total).toBe(0);
    expect(summary.blocking).toBe(0);
    expect(summary.incomplete).toBe(0);

    // Asserting the *key sets* rather than the values is what catches a bucket silently disappearing when one of the
    // unions grows — a summary that stops counting a new status is the failure this model exists to prevent.
    expect(Object.keys(summary.byStatus).sort()).toStrictEqual([
      "failed",
      "passed",
      "skipped",
      "warned",
    ]);
    expect(Object.keys(summary.bySeverity).sort()).toStrictEqual([
      "error",
      "information",
      "warning",
    ]);
    expect(Object.keys(summary.byCategory)).toHaveLength(8);
  });

  it("agrees with summarising nothing, so there is one shape of empty", () => {
    expect(summarise([])).toStrictEqual(emptySummary());
  });

  it("is frozen, so a caller cannot accumulate into the shared instance", () => {
    const summary = emptySummary();

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.byStatus)).toBe(true);
    expect(Object.isFrozen(summary.bySeverity)).toBe(true);
    expect(Object.isFrozen(summary.byCategory)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* summarise                                                                  */
/* -------------------------------------------------------------------------- */

describe("summarise", () => {
  it("counts each status exactly once", () => {
    const summary = summarise([
      passed(),
      passed("project.recognised"),
      warned(),
      failed(),
      skipped(),
    ]);

    expect(summary.byStatus).toStrictEqual({
      passed: 2,
      warned: 1,
      failed: 1,
      skipped: 1,
    });
  });

  it("counts by the severity the catalogue declared, including for outcomes that produced no finding", () => {
    // A `skipped` outcome still carries its check's declared severity, which is why the severity buckets sum to the total
    // even though one of these checks never looked.
    const summary = summarise([passed(), warned(), failed(), skipped()]);

    expect(summary.bySeverity).toStrictEqual({
      error: 2,
      warning: 2,
      information: 0,
    });
  });

  it("treats a failure as the blocking count, because the catalogue guarantees it is", () => {
    expect(summarise([passed(), skipped()]).blocking).toBe(0);
    expect(
      summarise([failed(), failed("qat.configuration-valid")]).blocking,
    ).toBe(2);
  });

  it("counts by category, so a report can say which area is unhealthy", () => {
    const summary = summarise([
      passed(),
      passed("project.recognised"),
      warned(),
    ]);

    expect(summary.byCategory.runtime).toBe(2);
    // Brackets here because the key is not a valid identifier; the rule that turned `["runtime"]` into dot notation does
    // not apply to a hyphenated name.
    expect(summary.byCategory["cypress-installation"]).toBe(1);
  });

  it("keeps the totals internally consistent", () => {
    const outcomes = [
      passed(),
      passed("project.recognised"),
      warned(),
      failed(),
      skipped(),
      unevaluable(),
    ];
    const summary = summarise(outcomes);

    expect(summary.total).toBe(outcomes.length);
    expect(
      Object.values(summary.byStatus).reduce((sum, count) => sum + count, 0),
    ).toBe(summary.total);
    expect(
      Object.values(summary.bySeverity).reduce((sum, count) => sum + count, 0),
    ).toBe(summary.total);
    expect(
      Object.values(summary.byCategory).reduce((sum, count) => sum + count, 0),
    ).toBe(summary.total);
  });

  it("ignores the order it is given", () => {
    const forward = summarise([passed(), warned(), failed()]);
    const backward = summarise([failed(), warned(), passed()]);

    expect(backward).toStrictEqual(forward);
  });

  it("does not mutate or re-order its input", () => {
    const outcomes = Object.freeze([warned(), passed()]);
    const before = [...outcomes];

    summarise(outcomes);

    expect(outcomes).toStrictEqual(before);
  });

  it("scales linearly enough not to matter", () => {
    // A guard against an accidental quadratic, not a benchmark: 10 000 outcomes is far beyond any real catalogue, and the
    // bound is loose enough that only a genuine complexity regression trips it.
    const many = Array.from({ length: 10_000 }, () => passed());

    const started = performance.now();
    const summary = summarise(many);
    const elapsed = performance.now() - started;

    expect(summary.total).toBe(10_000);
    expect(elapsed).toBeLessThan(250);
  });
});

/* -------------------------------------------------------------------------- */
/* The gap count                                                              */
/* -------------------------------------------------------------------------- */

describe("the gap count", () => {
  it("counts a skip that nobody else in the report explains", () => {
    // The distinction the whole number exists for: this skip has no counterpart outcome, so if the summary does not say
    // it, a reader concludes the check passed or did not apply.
    expect(summarise([passed(), unevaluable()]).incomplete).toBe(1);
  });

  it("does not count a skip whose cause is already an outcome", () => {
    // One failed check and the two checks it prevented. The failure is the fact; the two skips are its consequences.
    // Counting them would turn one condition into three findings — and would cap the verdict at "not established" for a
    // project whose actual problem is already stated and already blocks.
    const summary = summarise([
      failed(),
      skipped(),
      skipped("cypress.installed"),
    ]);

    expect(summary.byStatus.skipped).toBe(2);
    expect(summary.incomplete).toBe(0);
  });

  it("never exceeds the skipped bucket", () => {
    // A gap is a kind of skip, never a separate outcome. If this invariant breaks, `incomplete` has started counting
    // something that is not a skip, and every sentence built from it is describing a different number from `skipped`.
    const summary = summarise([
      passed(),
      warned(),
      failed(),
      skipped(),
      unevaluable(),
      unevaluable("qat.configuration-loadable"),
    ]);

    expect(summary.incomplete).toBe(2);
    expect(summary.incomplete).toBeLessThanOrEqual(summary.byStatus.skipped);
  });

  it("is zero when every check produced a verdict", () => {
    expect(summarise([passed(), warned(), failed()]).incomplete).toBe(0);
  });

  it("counts each gap once regardless of order", () => {
    const forward = summarise([
      unevaluable(),
      skipped(),
      unevaluable("qat.configuration-loadable"),
    ]);
    const backward = summarise([
      unevaluable("qat.configuration-loadable"),
      skipped(),
      unevaluable(),
    ]);

    expect(forward.incomplete).toBe(2);
    expect(backward.incomplete).toBe(forward.incomplete);
  });
});

/* -------------------------------------------------------------------------- */
/* blocksRun                                                                  */
/* -------------------------------------------------------------------------- */

describe("blocksRun", () => {
  // No `as const`: `blocksRun` accepts `{ readonly strict: boolean }`, and asserting a literal type on a value nobody
  // narrows is the unnecessary assertion the linter flags. A plain object widens `strict` to `boolean`, which is exactly
  // what the parameter asks for.
  const relaxed = { strict: false };
  const strict = { strict: true };

  it("does not block a run in which nothing failed", () => {
    expect(blocksRun(report([passed(), skipped()]), relaxed)).toBe(false);
  });

  it("blocks when any check failed, regardless of strictness", () => {
    expect(blocksRun(report([passed(), failed()]), relaxed)).toBe(true);
    expect(blocksRun(report([failed()]), strict)).toBe(true);
  });

  it("does not block on a warning in the default mode, and does under strict", () => {
    const warnedOnly = report([passed(), warned()]);

    // The same report, two answers. Strictness is a property of the *run* — CI may consider warnings unacceptable where a
    // laptop does not — which is why it is a parameter here and appears nowhere in an outcome.
    expect(blocksRun(warnedOnly, relaxed)).toBe(false);
    expect(blocksRun(warnedOnly, strict)).toBe(true);
  });

  it("never blocks on a skip, because the cause is already counted", () => {
    // A skip exists *because* something else did not pass, and that failure is in the same report. Counting the
    // consequence as well would report one condition twice.
    expect(
      blocksRun(report([skipped(), skipped("cypress.installed")]), strict),
    ).toBe(false);
  });

  it("does not block on a gap, because strictness covers warnings and a gap is not one", () => {
    // `--strict` is documented as "treat warnings as blocking". A check that could not run is an absence, not a warning:
    // failing the build for it would refuse a project over a defect in the caller's assembly, which is the opposite of
    // useful. A gap caps the verdict at ready-with-warnings and stops there.
    expect(blocksRun(report([passed(), unevaluable()]), strict)).toBe(false);
  });

  it("blocks nothing when the run produced no outcomes", () => {
    expect(blocksRun(report([]), strict)).toBe(false);
  });

  it("stays blocked under strict mode when something already blocks", () => {
    expect(blocksRun(report([warned(), failed()]), strict)).toBe(true);
  });
});
