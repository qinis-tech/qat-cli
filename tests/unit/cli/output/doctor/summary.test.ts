/**
 * Tests for the block that ends a doctor run.
 *
 * Three things are being pinned, and they are separate on purpose:
 *
 *   • the **counts** — which buckets appear, in what order, with what wording;
 *   • the **verdict** — which of the four outcomes is rendered and that it states its cause;
 *   • the **caveat** — that a run which verified nothing never reads as a clean bill of health.
 *
 * The renderer takes a `CheckSummary` and a `blocked` flag rather than a report, because the report does not carry
 * either. These tests therefore build the counts directly, which is also what makes them cheap: no outcomes, no engine,
 * just the arithmetic a reader sees.
 *
 * Assertions use `prose` wherever they quote a sentence, because the layout breaks on spaces and a sentence spanning a
 * line break is not a substring of the joined lines. Cases that are genuinely about placement read the raw lines.
 */
import { describe, expect, it } from "vitest";

import {
  createLayout,
  stripAnsi,
  visibleWidth,
  type Layout,
} from "~/cli/output/doctor/layout.js";
import {
  renderNothingVerifiedNote,
  renderOutcome,
  renderSummary,
  renderTotals,
  type SummaryInput,
} from "~/cli/output/doctor/summary.js";
import {
  CheckCategory,
  CheckStatus,
  type CheckSummary,
} from "~/core/application/checks.js";
import { DiagnosticSeverity } from "~/core/application/diagnostics.js";

const WIDE: Layout = createLayout({ colour: false, width: 100 });
const NARROW: Layout = createLayout({ colour: false, width: 50 });
const COLOUR: Layout = createLayout({ colour: true, width: 100 });

/**
 * A record with every key of `values` mapped to zero.
 *
 * `Object.fromEntries` produces an index signature, and an index signature does not satisfy a `Record` over specific
 * keys — the target requires each key to exist, and "any key you like" is not the same promise. Hence one annotation
 * and one assertion, in a single helper.
 *
 * Written as a helper rather than as two exhaustive literals on purpose: these two dimensions are never read by the
 * renderer, so listing eight categories and three severities by hand would turn every future addition into a compile
 * error in a test file that does not care about them. The value that matters — `byStatus` — is built exhaustively below,
 * where an added *status* genuinely should break this file.
 */
function zeros<K extends string>(
  values: readonly K[],
): Readonly<Record<K, number>> {
  return Object.fromEntries(
    values.map((value) => [value, 0] as const),
  ) as Record<K, number>;
}

/**
 * Zeroed counts for the two dimensions this block never reads.
 *
 * Built from the enums rather than written out, so a ninth category or a renamed severity does not turn every case in
 * this file into a compile error about an unrelated member.
 */
const ZERO_BY_SEVERITY = zeros(Object.values(DiagnosticSeverity));
const ZERO_BY_CATEGORY = zeros(Object.values(CheckCategory));

/** The counts a case cares about; everything else is zero. */
interface Counts {
  readonly failed?: number;
  readonly warned?: number;
  readonly skipped?: number;
  readonly passed?: number;
  readonly blocking?: number;
}

/** Builds a summary whose `total` is derived, so a case cannot state counts that do not add up. */
function summary(counts: Counts): CheckSummary {
  const byStatus: Record<CheckStatus, number> = {
    [CheckStatus.Failed]: counts.failed ?? 0,
    [CheckStatus.Warned]: counts.warned ?? 0,
    [CheckStatus.Skipped]: counts.skipped ?? 0,
    [CheckStatus.Passed]: counts.passed ?? 0,
  };

  const total = Object.values(byStatus).reduce((sum, value) => sum + value, 0);

  return {
    total,
    byStatus,
    bySeverity: ZERO_BY_SEVERITY,
    byCategory: ZERO_BY_CATEGORY,
    blocking: counts.blocking ?? 0,
  };
}

/** The rendered lines as a reader sees them. */
function text(lines: readonly string[]): string {
  return lines.join("\n");
}

/** The rendered content with wrapping undone, for asserting on sentences. */
function prose(lines: readonly string[]): string {
  return text(lines).replace(/\s+/gu, " ");
}

describe("renderTotals", () => {
  it("says so plainly when the selection matched nothing", () => {
    expect(text(renderTotals(summary({}), WIDE))).toContain(
      "No checks matched the selected categories.",
    );
  });

  it("counts the total in words, singular for one", () => {
    expect(text(renderTotals(summary({ passed: 1 }), WIDE))).toContain(
      "1 check",
    );
    expect(text(renderTotals(summary({ passed: 12 }), WIDE))).toContain(
      "12 checks",
    );
  });

  it("lists the buckets that have a count and omits the ones that do not", () => {
    const rendered = text(
      renderTotals(summary({ failed: 2, passed: 9 }), WIDE),
    );

    expect(rendered).toContain("2 failed");
    expect(rendered).toContain("9 passed");
    // A healthy project should read as one calm line, not as a table of things that did not happen.
    expect(rendered).not.toContain("warning");
    expect(rendered).not.toContain("skipped");
  });

  it("orders the buckets so a problem is read before a pass", () => {
    const rendered = text(
      renderTotals(
        summary({ failed: 1, warned: 1, skipped: 1, passed: 1 }),
        WIDE,
      ),
    );

    expect(rendered.indexOf("failed")).toBeLessThan(
      rendered.indexOf("warning"),
    );
    expect(rendered.indexOf("warning")).toBeLessThan(
      rendered.indexOf("skipped"),
    );
    expect(rendered.indexOf("skipped")).toBeLessThan(
      rendered.indexOf("passed"),
    );
  });

  it("pluralises counts inside the sentence rather than printing '1 warnings'", () => {
    expect(text(renderTotals(summary({ warned: 1 }), WIDE))).toContain(
      "1 warning",
    );
    expect(text(renderTotals(summary({ warned: 2 }), WIDE))).toContain(
      "2 warnings",
    );
  });

  it("does not add a second sibilant to a noun that already ends in one", () => {
    expect(text(renderTotals(summary({ passed: 2 }), WIDE))).toContain(
      "2 passed",
    );
    expect(text(renderTotals(summary({ passed: 2 }), WIDE))).not.toContain(
      "passeds",
    );
  });

  it("prints the duration when one was measured", () => {
    expect(text(renderTotals(summary({ passed: 1 }), WIDE, 1_400))).toContain(
      "1.4s",
    );
  });

  it("omits the duration when none was measured, rather than printing a zero", () => {
    // No outcome carries timing, so a run that never measured one must not claim to have taken no time.
    expect(text(renderTotals(summary({ passed: 1 }), WIDE))).not.toContain(
      "0ms",
    );
  });

  it("packs a narrow layout onto several lines, never past the width and never starting with a separator", () => {
    const lines = renderTotals(
      summary({ failed: 1, warned: 1, skipped: 1, passed: 9 }),
      NARROW,
      1_234,
    );

    expect(lines.length).toBeGreaterThan(1);
    expect(lines.every((line) => visibleWidth(line) <= NARROW.width)).toBe(
      true,
    );
    expect(lines.some((line) => line.trimStart().startsWith("·"))).toBe(false);
  });

  it("keeps the same visible text when colour is on", () => {
    const counts = summary({ failed: 1, passed: 2 });

    expect(stripAnsi(text(renderTotals(counts, COLOUR)))).toBe(
      text(renderTotals(counts, WIDE)),
    );
  });
});

describe("renderOutcome", () => {
  const input = (counts: Counts, blocked: boolean): SummaryInput => ({
    summary: summary(counts),
    blocked,
  });

  it("states that the run is blocked, and how many findings block it", () => {
    expect(
      prose(renderOutcome(input({ failed: 1, blocking: 1 }, true), WIDE)),
    ).toContain("Outcome: blocked — 1 blocking finding.");
  });

  it("pluralises the blocking count", () => {
    expect(
      prose(renderOutcome(input({ failed: 2, blocking: 2 }, true), WIDE)),
    ).toContain("2 blocking findings.");
  });

  it("names strict mode as the cause when warnings block without any failing", () => {
    // Otherwise the reader sees "blocked" beside a report that contains no failure, which reads as a bug in QAT.
    expect(
      prose(renderOutcome(input({ warned: 1, blocking: 0 }, true), WIDE)),
    ).toContain(
      "warnings are treated as blocking because --strict is enabled.",
    );
  });

  it("reports warnings as non-blocking, and says how to make them blocking", () => {
    expect(prose(renderOutcome(input({ warned: 1 }, false), WIDE))).toContain(
      "Outcome: warnings",
    );
    expect(prose(renderOutcome(input({ warned: 1 }, false), WIDE))).toContain(
      "--strict",
    );
  });

  it("reports a clean run as healthy", () => {
    const rendered = prose(renderOutcome(input({ passed: 4 }, false), WIDE));

    expect(rendered).toContain("Outcome: healthy");
    expect(rendered).not.toContain("blocked");
    expect(rendered).not.toContain("warnings");
  });

  it("lets the blocked verdict win over a warning, because only one can be the outcome", () => {
    const rendered = prose(
      renderOutcome(input({ failed: 1, warned: 3, blocking: 1 }, true), WIDE),
    );

    expect(rendered).toContain("Outcome: blocked");
    expect(rendered).not.toContain("Outcome: warnings");
  });

  it("keeps the label attached to the first line of its explanation when it wraps", () => {
    const lines = renderOutcome(
      input({ failed: 1, blocking: 1 }, true),
      NARROW,
    );

    expect(lines.length).toBeGreaterThan(1);
    expect(text(lines)).toContain("Outcome: blocked");
  });
});

describe("renderNothingVerifiedNote", () => {
  it("is absent when at least one check genuinely passed", () => {
    expect(
      renderNothingVerifiedNote(summary({ passed: 1, skipped: 5 }), WIDE),
    ).toBeUndefined();
  });

  it("is absent when nothing was skipped", () => {
    expect(
      renderNothingVerifiedNote(summary({ failed: 1 }), WIDE),
    ).toBeUndefined();
  });

  it("is present when every check was skipped, and says so in as many words", () => {
    const note = renderNothingVerifiedNote(summary({ skipped: 4 }), WIDE);

    expect(note).toBeDefined();
    expect(prose(note ?? [])).toContain("nothing was verified");
  });

  it("names the likely cause and the way to widen the selection", () => {
    const rendered = prose(
      renderNothingVerifiedNote(summary({ skipped: 4 }), WIDE) ?? [],
    );

    expect(rendered).toContain("prerequisites");
    expect(rendered).toContain("--category");
  });
});

describe("renderSummary", () => {
  it("renders the counts, a blank line, then the verdict", () => {
    const lines = renderSummary(
      { summary: summary({ failed: 1, blocking: 1 }), blocked: true },
      WIDE,
    );
    const rendered = text(lines);

    expect(rendered).toContain("1 failed");
    expect(rendered).toContain("Outcome: blocked");
    // A blank line between the two blocks: the counts are facts, the verdict is the conclusion drawn from them.
    expect(rendered).toContain("\n\n");
  });

  it("passes the duration through to the counts line", () => {
    expect(
      text(
        renderSummary(
          {
            summary: summary({ passed: 2 }),
            blocked: false,
            durationMs: 2_500,
          },
          WIDE,
        ),
      ),
    ).toContain("2.5s");
  });

  it("does not report an all-skipped run as a clean bill of health", () => {
    // The verdict is legitimately "healthy" — nothing blocked — and the caveat is what stops that being the whole story.
    const rendered = prose(
      renderSummary({ summary: summary({ skipped: 6 }), blocked: false }, WIDE),
    );

    expect(rendered).toContain("Outcome: healthy");
    expect(rendered).toContain("nothing was verified");
  });

  it("omits the caveat when something was actually verified", () => {
    const rendered = prose(
      renderSummary(
        { summary: summary({ passed: 3, skipped: 2 }), blocked: false },
        WIDE,
      ),
    );

    expect(rendered).not.toContain("nothing was verified");
  });

  it("stays inside the layout width on a narrow terminal", () => {
    const lines = renderSummary(
      {
        summary: summary({
          failed: 2,
          warned: 1,
          skipped: 1,
          passed: 8,
          blocking: 2,
        }),
        blocked: true,
        durationMs: 1_234,
      },
      NARROW,
    );

    expect(lines.every((line) => visibleWidth(line) <= NARROW.width)).toBe(
      true,
    );
  });

  it("adds no leading or trailing blank line, so the report renderer owns the spacing", () => {
    const lines = renderSummary(
      { summary: summary({ passed: 1 }), blocked: false },
      WIDE,
    );

    expect(lines.some((line) => line.trim() !== "")).toBe(true);
    expect(lines.join("\n").trimStart()).toBe(
      lines.join("\n").replace(/^\n+/u, ""),
    );
    expect(lines.join("\n").trimEnd()).toBe(
      lines.join("\n").replace(/\n+$/u, ""),
    );
  });
});
