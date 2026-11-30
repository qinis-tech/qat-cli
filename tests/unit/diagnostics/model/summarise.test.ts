/**
 * Unit tests for aggregation.
 *
 * Three things are being pinned, and each has a failure mode that reaches a user:
 *
 *   • the counts equal the results — otherwise a summary quietly disagrees with the findings it claims
 *     to describe, and every consumer downstream repeats the disagreement;
 *   • the verdict follows the documented rules, including strict mode — otherwise a CI job gates on a
 *     word that means something different from what the report says;
 *   • ordering is total and the input is never touched — otherwise two runs of one project produce
 *     incomparable output.
 *
 * Fixtures come from the factories rather than being hand-built, because a summary is only ever
 * produced over results that passed construction. Hand-writing results here would test counting
 * against shapes the product cannot actually emit.
 *
 * Identifiers are real ones — `DEP-002`, `CFG-001` — because the factory validates them, and a
 * synthetic id like `DEP-1000` is rejected rather than silently accepted. Their categories are derived
 * from the prefix for the same reason the catalogue does: an id and its category that can disagree is
 * a fixture that lies about what it is testing.
 */

import { describe, expect, it } from "vitest";

import type {
  DiagnosticCategory,
  DoctorResult,
} from "~/diagnostics/models/contracts.js";
import {
  errorFromThrown,
  fail,
  pass,
  skip,
  warn,
} from "~/diagnostics/models/factories.js";
import {
  compareResults,
  emptySummary,
  orderResults,
  outcomeOf,
  summarise,
} from "~/diagnostics/models/summarise.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** Mirrors the catalogue's prefixes, so a fixture's category cannot contradict its identifier. */
const CATEGORY_BY_PREFIX: Readonly<Record<string, DiagnosticCategory>> = {
  DEP: "dependencies",
  CFG: "configuration",
  ENV: "environment",
  DIR: "filesystem",
  URL: "network",
  CI: "ci",
};

function categoryOf(checkId: string): DiagnosticCategory {
  const prefix = checkId.slice(0, checkId.indexOf("-"));

  return CATEGORY_BY_PREFIX[prefix] ?? "runtime";
}

function identity(
  checkId: string,
  category: DiagnosticCategory = categoryOf(checkId),
) {
  return { checkId, checkName: "Supported Node.js version", category };
}

function passing(
  checkId = "DEP-002",
  category?: DiagnosticCategory,
): DoctorResult {
  return pass({
    ...identity(checkId, category),
    severity: "INFO",
    message: "Node.js is inside the supported range.",
    durationMs: 1,
  });
}

function warning(checkId = "DEP-007"): DoctorResult {
  return warn({
    ...identity(checkId),
    severity: "MEDIUM",
    message: "Two lockfiles were found.",
    durationMs: 2,
  });
}

function failure(checkId = "DEP-002"): DoctorResult {
  return fail({
    ...identity(checkId),
    severity: "CRITICAL",
    message: "Node.js is outside the supported range.",
    evidence: { detected: "v18.19.0" },
    durationMs: 3,
  });
}

/**
 * A FAIL that does not block — the "advisory failure" case the model exists to express.
 *
 * Included in most fixtures below because it is the one value that can break a naive aggregate: it is
 * a failure for the counts, and not a blocker for the verdict.
 */
function advisoryFailure(checkId = "DEP-004"): DoctorResult {
  return fail({
    ...identity(checkId),
    severity: "MEDIUM",
    blocking: false,
    message: "Cypress is newer than the highest tested release.",
    explanation: "Cypress 14.0.0 is newer than the highest tested release.",
    remediation: { summary: "Review the results with care." },
    durationMs: 4,
  });
}

function skipped(checkId = "CFG-004"): DoctorResult {
  return skip({
    ...identity(checkId),
    severity: "INFO",
    message: "Not run, because the configuration could not be located.",
    skip: { kind: "prerequisite-failed", prerequisite: "CFG-003" },
    durationMs: 0,
  });
}

function errored(checkId = "ENV-002"): DoctorResult {
  return errorFromThrown({
    ...identity(checkId),
    durationMs: 5,
    error: new Error("boom"),
  });
}

/* -------------------------------------------------------------------------- */
/* emptySummary                                                               */
/* -------------------------------------------------------------------------- */

describe("emptySummary", () => {
  it("zeroes every bucket", () => {
    const summary = emptySummary();

    expect(summary.total).toBe(0);
    expect(summary.blocking).toBe(0);
    expect(Object.values(summary.byStatus)).toStrictEqual([0, 0, 0, 0, 0]);
    expect(Object.values(summary.bySeverity)).toStrictEqual([0, 0, 0, 0, 0]);
  });

  it("agrees with summarising nothing, so there is one shape of empty", () => {
    expect(summarise([])).toStrictEqual(emptySummary());
  });

  it("is frozen, so a caller cannot accumulate into the shared instance", () => {
    expect(Object.isFrozen(emptySummary())).toBe(true);
    expect(Object.isFrozen(emptySummary().byStatus)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* summarise                                                                  */
/* -------------------------------------------------------------------------- */

describe("summarise", () => {
  it("counts each status exactly once", () => {
    const summary = summarise([
      passing(),
      warning(),
      failure(),
      skipped(),
      errored(),
    ]);

    expect(summary.byStatus).toStrictEqual({
      PASS: 1,
      WARN: 1,
      FAIL: 1,
      SKIP: 1,
      ERROR: 1,
    });
  });

  it("counts each severity exactly once", () => {
    const summary = summarise([
      passing(),
      warning(),
      failure(),
      skipped(),
      errored(),
    ]);

    // INFO twice: the pass and the skip. CRITICAL from the failure, HIGH from the error, MEDIUM from
    // the warning.
    expect(summary.bySeverity).toStrictEqual({
      CRITICAL: 1,
      HIGH: 1,
      MEDIUM: 1,
      LOW: 0,
      INFO: 2,
    });
  });

  it("counts a blocking flag, not a status", () => {
    // The distinction that matters: two findings are failures, and only one of them blocks. A summary
    // that derived blocking from status would report 2 here and would then disagree with the verdict.
    const summary = summarise([failure(), advisoryFailure()]);

    expect(summary.byStatus.FAIL).toBe(2);
    expect(summary.blocking).toBe(1);
  });

  it("keeps the totals internally consistent", () => {
    const results = [
      passing(),
      passing("CFG-001"),
      warning(),
      failure(),
      advisoryFailure(),
      skipped(),
      errored(),
    ];
    const summary = summarise(results);

    expect(summary.total).toBe(results.length);
    expect(Object.values(summary.byStatus).reduce((a, b) => a + b, 0)).toBe(
      results.length,
    );
    expect(Object.values(summary.bySeverity).reduce((a, b) => a + b, 0)).toBe(
      results.length,
    );
  });

  it("ignores the order it is given", () => {
    const results = [passing(), warning(), failure(), skipped(), errored()];

    expect(summarise([...results].reverse())).toStrictEqual(summarise(results));
  });

  it("does not mutate or re-order its input", () => {
    const results = Object.freeze([failure(), passing(), warning()]);
    const before = results.map((result) => result.checkId);

    summarise(results);

    expect(results.map((result) => result.checkId)).toStrictEqual(before);
  });

  it("freezes the summary it returns", () => {
    const summary = summarise([passing()]);

    expect(Object.isFrozen(summary)).toBe(true);
    expect(Object.isFrozen(summary.byStatus)).toBe(true);
    expect(Object.isFrozen(summary.bySeverity)).toBe(true);
  });

  it("scales linearly enough not to matter", () => {
    // A non-functional guard rather than a benchmark: 10 000 results is far beyond any real project,
    // and the bound is loose enough that only an accidental quadratic would trip it.
    //
    // Identifiers repeat across the sample. That is deliberate — `summarise` counts and does not police
    // uniqueness (the report validator does) — and it keeps every id inside the three-digit form the
    // factory requires.
    const ids = [
      "DEP-002",
      "DEP-003",
      "CFG-001",
      "ENV-002",
      "DIR-001",
    ] as const;
    const many = Array.from({ length: 10_000 }, (_unused, index) =>
      passing(ids[index % ids.length]),
    );

    const started = performance.now();
    const summary = summarise(many);
    const elapsed = performance.now() - started;

    expect(summary.total).toBe(10_000);
    expect(elapsed).toBeLessThan(100);
  });
});

/* -------------------------------------------------------------------------- */
/* outcomeOf                                                                  */
/* -------------------------------------------------------------------------- */

describe("outcomeOf", () => {
  const relaxed = { strict: false } as const;
  const strict = { strict: true } as const;

  it("is healthy when nothing failed, warned or errored", () => {
    expect(outcomeOf(summarise([passing(), skipped()]), relaxed)).toBe(
      "healthy",
    );
  });

  it("is healthy with no results at all", () => {
    expect(outcomeOf(summarise([]), relaxed)).toBe("healthy");
  });

  it("is blocked when any finding blocks", () => {
    expect(outcomeOf(summarise([passing(), failure()]), relaxed)).toBe(
      "blocked",
    );
  });

  it("is blocked when a check errored, because health is unknown", () => {
    expect(outcomeOf(summarise([errored()]), relaxed)).toBe("blocked");
  });

  it("is warnings for an advisory finding", () => {
    expect(outcomeOf(summarise([warning()]), relaxed)).toBe("warnings");
  });

  it("is warnings for an advisory failure, which does not block", () => {
    expect(outcomeOf(summarise([advisoryFailure()]), relaxed)).toBe("warnings");
  });

  it("promotes a warning to blocked under strict mode", () => {
    const summary = summarise([warning()]);

    expect(outcomeOf(summary, relaxed)).toBe("warnings");
    expect(outcomeOf(summary, strict)).toBe("blocked");
  });

  it("does not promote a pass or a skip under strict mode", () => {
    expect(outcomeOf(summarise([passing(), skipped()]), strict)).toBe(
      "healthy",
    );
  });

  it("stays blocked under strict mode when something already blocks", () => {
    expect(outcomeOf(summarise([warning(), failure()]), strict)).toBe(
      "blocked",
    );
  });

  it("describes the same finding differently in the two modes, which is why strict is a parameter", () => {
    // The point of the signature: one summary, two answers, neither of them wrong. A global setting
    // would make the report depend on ambient state instead of on what the caller asked for.
    const summary = summarise([warning()]);

    expect(outcomeOf(summary, { strict: false })).not.toBe(
      outcomeOf(summary, { strict: true }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* compareResults and orderResults                                            */
/* -------------------------------------------------------------------------- */

describe("compareResults", () => {
  it("orders by category even when the identifier says otherwise", () => {
    // Artificial prefixes, chosen so the two rules disagree: by identifier AAA sorts first, by category
    // `ci` sorts first. Category has to win, or the report order would change when a check is renamed.
    const byCategory = passing("ZZZ-001", "ci");
    const byIdentifier = passing("AAA-001", "runtime");

    expect(compareResults(byCategory, byIdentifier)).toBeLessThan(0);
    expect(compareResults(byIdentifier, byCategory)).toBeGreaterThan(0);
  });

  it("orders by identifier within one category", () => {
    const first = passing("DEP-002");
    const second = passing("DEP-007");

    expect(compareResults(first, second)).toBeLessThan(0);
    expect(compareResults(second, first)).toBeGreaterThan(0);
  });

  it("is zero for the same identity, so sorting does not invent an order", () => {
    expect(compareResults(passing("DEP-002"), passing("DEP-002"))).toBe(0);
  });

  it("is antisymmetric, so a sort is well defined", () => {
    const a = passing("CFG-001");
    const b = passing("DEP-002");

    expect(Math.sign(compareResults(a, b))).toBe(
      -Math.sign(compareResults(b, a)),
    );
  });
});

describe("orderResults", () => {
  it("sorts by category, then identifier", () => {
    // configuration (CFG-004, CFG-001), then dependencies (DEP-002, DEP-007) — the categories come from
    // the prefixes, so this expectation and the fixtures cannot drift apart.
    const ordered = orderResults([
      skipped("CFG-004"),
      passing("DEP-002"),
      warning("DEP-007"),
      passing("CFG-001"),
    ]);

    expect(ordered.map((result) => result.checkId)).toStrictEqual([
      "CFG-001",
      "CFG-004",
      "DEP-002",
      "DEP-007",
    ]);
  });

  it("returns a new array and leaves the input alone", () => {
    const input = Object.freeze([passing("DEP-007"), passing("DEP-002")]);

    const ordered = orderResults(input);

    expect(ordered).not.toBe(input);
    expect(input.map((result) => result.checkId)).toStrictEqual([
      "DEP-007",
      "DEP-002",
    ]);
  });

  it("freezes its result, so a caller cannot reorder a published report", () => {
    expect(Object.isFrozen(orderResults([passing()]))).toBe(true);
  });

  it("is idempotent", () => {
    const once = orderResults([
      warning("DEP-007"),
      passing("CFG-001"),
      failure("DEP-002"),
    ]);

    expect(orderResults(once)).toStrictEqual(once);
  });

  it("produces the same order for any permutation of one set", () => {
    const a = passing("DEP-002");
    const b = passing("CFG-001");
    const c = warning("DEP-007");

    expect(orderResults([a, b, c])).toStrictEqual(orderResults([c, b, a]));
    expect(orderResults([b, a, c])).toStrictEqual(orderResults([a, c, b]));
  });
});
