/**
 * Tests for the terminal rendering of one diagnostic outcome.
 *
 * The renderer and the layout are both pure, so the real `createLayout` is used rather than a fake: what is under test is
 * the *shape of the output for a given width*, and a fake layout would only prove the renderer talks to a fake. Two
 * widths are pinned — a normal one and a narrow one — so the documented promise that "narrow terminals lose columns,
 * never facts" is asserted rather than assumed.
 *
 * ## Two ways of reading the output, deliberately
 *
 * `text` returns the lines as a reader sees them, and `prose` returns the same content with the wrapping undone. Most
 * assertions use `prose`, because a sentence that fits the model does not appear contiguously in wrapped output — the
 * layout breaks on spaces, and `which\nwas not located` is still one sentence. Assertions that are genuinely about
 * *placement* — a command staying on one line, a row staying inside the width — read the raw lines instead. Using one
 * where the other belongs is how a test starts asserting the column width instead of the behaviour.
 *
 * ## Why the outcomes are built by a factory with one cast
 *
 * `CheckFinding` is the shared finding shape from another layer, and this renderer reads it *structurally* — that is
 * deliberate, and it is what lets a member be added there without breaking a renderer. A test therefore supplies a plain
 * object and crosses the boundary once, in `build`, instead of pretending to know the finding's full type.
 */
import { describe, expect, it } from "vitest";

import {
  formatDuration,
  renderEvidence,
  renderOutcome,
} from "~/cli/output/doctor/findings.js";
import {
  createLayout,
  stripAnsi,
  visibleWidth,
  type Layout,
} from "~/cli/output/doctor/layout.js";
import {
  CheckCategory,
  CheckId,
  CheckSkipReason,
  CheckStatus,
} from "~/core/application/checks.js";
import type { CheckOutcome } from "~/core/application/checks.js";
import { DiagnosticSeverity } from "~/core/application/diagnostics.js";

/**
 * The layouts every case is checked against.
 *
 * `COLOUR` differs from `WIDE` in exactly one respect — colour — and that is load-bearing: the colour test compares the
 * two renderings, so any other difference between them would make it a comparison of two layouts rather than a test of
 * what decoration may change.
 */
const WIDE: Layout = createLayout({ colour: false, width: 100 });
const NARROW: Layout = createLayout({ colour: false, width: 50 });
const COLOUR: Layout = createLayout({ colour: true, width: 100 });

/** A check and a category the catalogue really declares, so the columns are sized for real identifiers. */
const CHECK = CheckId.NodeVersion;
const CATEGORY = CheckCategory.Runtime;

/**
 * The severity word, read from the model rather than spelled here.
 *
 * If the catalogue renames a level, this follows and the assertions still mean "the severity the model calls error".
 */
const SEVERITY_WORD = DiagnosticSeverity.Error.toUpperCase();

/** Everything a finding might carry, as the renderer reads it. */
interface FindingParts {
  readonly message?: string;
  readonly code?: string;
  readonly explanation?: string;
  readonly evidence?: Record<string, unknown>;
  readonly remediation?: Record<string, unknown>;
}

/** Builds an outcome, crossing the finding's type boundary exactly once. */
function build(outcome: Record<string, unknown>): CheckOutcome {
  return outcome as unknown as CheckOutcome;
}

function passed(finding?: FindingParts): CheckOutcome {
  return build({
    check: CHECK,
    category: CATEGORY,
    severity: DiagnosticSeverity.Error,
    status: CheckStatus.Passed,
    ...(finding === undefined ? {} : { finding }),
  });
}

function concluded(
  status: typeof CheckStatus.Warned | typeof CheckStatus.Failed,
  finding: FindingParts,
): CheckOutcome {
  return build({
    check: CHECK,
    category: CATEGORY,
    severity: DiagnosticSeverity.Error,
    status,
    finding,
  });
}

function skipped(
  explanation: string,
  reason: string = CheckSkipReason.PreconditionFailed,
): CheckOutcome {
  return build({
    check: CheckId.QatConfigurationValid,
    category: CheckCategory.QatConfiguration,
    severity: DiagnosticSeverity.Error,
    status: CheckStatus.Skipped,
    reason,
    explanation,
  });
}

/** The rendered lines, as a reader sees them. */
function text(outcome: CheckOutcome, layout: Layout = WIDE): string {
  return renderOutcome(outcome, layout).join("\n");
}

/**
 * The rendered content with wrapping undone.
 *
 * Collapsing runs of whitespace lets an assertion state the sentence the model produced without also asserting where the
 * column happened to break it — which is a property of the terminal width, not of the renderer.
 */
function prose(outcome: CheckOutcome, layout: Layout = WIDE): string {
  return text(outcome, layout).replace(/\s+/gu, " ");
}

describe("renderOutcome", () => {
  describe("the status word", () => {
    it("prints FAIL for a failed outcome, in words rather than colour alone", () => {
      const rendered = text(
        concluded(CheckStatus.Failed, { message: "Node.js is unsupported." }),
      );

      expect(rendered).toContain("FAIL");
      // No escape sequences in a layout with colour off: a reader piping to a file must see the same words.
      expect(rendered).not.toContain("\u001B");
    });

    it("prints WARN for a warned outcome", () => {
      expect(
        text(concluded(CheckStatus.Warned, { message: "Two lockfiles." })),
      ).toContain("WARN");
    });

    it("prints PASS for a passing outcome", () => {
      expect(text(passed())).toContain("PASS");
    });

    it("prints SKIP for an outcome that did not run", () => {
      expect(
        text(skipped("It requires QAT configuration, which was not located.")),
      ).toContain("SKIP");
    });

    it("uses a plain ASCII symbol when the output cannot carry box drawing", () => {
      const ascii = createLayout({ colour: false, width: 100, unicode: false });

      expect(
        text(concluded(CheckStatus.Failed, { message: "Broken." }), ascii),
      ).toContain("x");
      expect(
        text(concluded(CheckStatus.Failed, { message: "Broken." }), ascii),
      ).not.toContain("✖");
    });

    it("keeps the visible text identical when colour is on", () => {
      // Colour is decoration: stripping it must leave exactly the monochrome rendering, character for character.
      const outcome = concluded(CheckStatus.Failed, {
        message: "Node.js is unsupported.",
      });

      expect(stripAnsi(text(outcome, COLOUR))).toBe(text(outcome));
      expect(text(outcome, COLOUR)).toContain("\u001B");
    });
  });

  describe("severity", () => {
    it("shows the severity on an outcome that is reporting a problem", () => {
      expect(
        text(concluded(CheckStatus.Failed, { message: "Broken." })),
      ).toContain(SEVERITY_WORD);
    });

    it("omits the severity on a pass, which is not reporting one", () => {
      expect(text(passed())).not.toContain(SEVERITY_WORD);
    });

    it("omits the severity on a skip, which is not reporting one", () => {
      expect(text(skipped("Not applicable."))).not.toContain(SEVERITY_WORD);
    });

    it("moves the severity onto a detail line rather than dropping it when the table does not fit", () => {
      expect(
        prose(concluded(CheckStatus.Failed, { message: "Broken." }), NARROW),
      ).toContain(`Severity: ${SEVERITY_WORD}`);
    });
  });

  describe("the message", () => {
    it("prints the finding's message on the header line", () => {
      expect(
        prose(
          concluded(CheckStatus.Failed, {
            message: "Node.js 18 is unsupported.",
          }),
        ),
      ).toContain("Node.js 18 is unsupported.");
    });

    it("prints an observation attached to a pass, rather than discarding it", () => {
      expect(
        prose(
          passed({
            message: "No configuration file; documented defaults apply.",
          }),
        ),
      ).toContain("No configuration file; documented defaults apply.");
    });

    it("says plainly when a pass had nothing to report, instead of leaving a blank row", () => {
      expect(text(passed())).toContain("No problem found.");
    });

    it("wraps a long message without losing any of it", () => {
      const message =
        "A message long enough that it has to be wrapped across more than one line of the column.";

      expect(
        prose(concluded(CheckStatus.Warned, { message }), NARROW),
      ).toContain(message);
    });
  });

  describe("the finding's detail", () => {
    it("prints the diagnostic code, so a reader can look it up", () => {
      expect(
        prose(
          concluded(CheckStatus.Failed, {
            message: "Broken.",
            code: "QAT-H001",
          }),
        ),
      ).toContain("Code: QAT-H001");
    });

    it("prints the explanation beneath the message", () => {
      expect(
        prose(
          concluded(CheckStatus.Failed, {
            message: "Broken.",
            explanation: "Measured 18.19.0 against the declared range.",
          }),
        ),
      ).toContain("Measured 18.19.0 against the declared range.");
    });

    it("prints nothing extra for a finding that carries no detail", () => {
      const rendered = text(
        concluded(CheckStatus.Failed, { message: "Broken." }),
      );

      expect(rendered).not.toContain("Code:");
      expect(rendered).not.toContain("Evidence:");
      expect(rendered).not.toContain("Fix:");
    });
  });

  describe("skip reasons", () => {
    it("states the reason and the explanation, not just the word 'skipped'", () => {
      expect(
        prose(skipped("It requires QAT configuration, which was not located.")),
      ).toContain(
        "Skipped — It requires QAT configuration, which was not located.",
      );
    });

    it("distinguishes a caller mistake from a project condition", () => {
      expect(
        prose(
          skipped(
            "No evidence was gathered for this check.",
            CheckSkipReason.InputUnavailable,
          ),
        ),
      ).toContain(
        "Not run (input-unavailable) — No evidence was gathered for this check.",
      );
    });
  });

  describe("remediation", () => {
    it("prints the summary, the steps and the command", () => {
      const rendered = prose(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          remediation: {
            summary: "Install a supported Node.js release.",
            steps: ["Install the current LTS.", "Re-run qat doctor."],
            command: "nvm install 20 && nvm use 20",
            documentation: "https://example.test/runtime",
          },
        }),
      );

      expect(rendered).toContain("Fix: Install a supported Node.js release.");
      expect(rendered).toContain("- Install the current LTS.");
      expect(rendered).toContain("Run: nvm install 20 && nvm use 20");
      expect(rendered).toContain("Docs: https://example.test/runtime");
    });

    it("prints the command on one line even in a narrow layout, because a split command cannot be pasted", () => {
      const command =
        "nvm install 20 && nvm use 20 && qat doctor --format json";

      // Raw lines, not prose: staying on one line is the property under test here.
      const rendered = text(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          remediation: { summary: "Fix it.", command },
        }),
        NARROW,
      );

      expect(rendered).toContain(`Run: ${command}`);
    });

    it("ignores a remediation that has nothing to say first", () => {
      // A remediation without a summary has no instruction; printing an empty "Fix:" would be worse than silence.
      const rendered = text(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          remediation: { summary: "   ", command: "x" },
        }),
      );

      expect(rendered).not.toContain("Fix:");
    });
  });

  describe("evidence", () => {
    it("renders key=value pairs, unbroken apart from the wrapping the column requires", () => {
      const rendered = prose(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          evidence: { detected: "18.19.0", expected: ">=20.11.0 <21" },
        }),
      );

      expect(rendered).toContain("Evidence:");
      expect(rendered).toContain("detected=18.19.0");
      // The value itself contains a space, so the column may break it; the pair survives in prose.
      expect(rendered).toContain("expected=>=20.11.0 <21");
    });

    it("describes an object by its type rather than dumping it", () => {
      expect(
        text(
          concluded(CheckStatus.Failed, {
            message: "Broken.",
            evidence: { detail: { nested: true } },
          }),
        ),
      ).toContain("detail=[object]");
    });

    it("summarises a long array with a count of what it omitted", () => {
      const rendered = prose(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          evidence: { lockfiles: ["a", "b", "c", "d", "e", "f", "g"] },
        }),
      );

      expect(rendered).toContain("lockfiles=[a, b, c, d, e, +2]");
    });

    it("bounds the number of keys it prints rather than flooding the terminal", () => {
      const evidence = Object.fromEntries(
        Array.from({ length: 9 }, (_, index) => [
          `key${index}`,
          `value${index}`,
        ]),
      );

      expect(
        prose(concluded(CheckStatus.Failed, { message: "Broken.", evidence })),
      ).toContain("more)");
    });
  });

  describe("bounded output", () => {
    it("truncates a pathological explanation and points at the machine-readable format", () => {
      const explanation = Array.from(
        { length: 60 },
        (_, index) => `line ${index} of a very long explanation.`,
      ).join(" ");

      const rendered = text(
        concluded(CheckStatus.Failed, { message: "Broken.", explanation }),
      );

      expect(rendered).toContain("output truncated");
      expect(rendered).toContain("--format json");
    });
  });

  describe("identifier column", () => {
    it("shortens a long identifier and keeps the row inside the width", () => {
      // `qat.environment-variables-present` is wider than the column, so it must be truncated rather than push the
      // message to the right.
      const outcome = build({
        check: CheckId.EnvironmentVariablesPresent,
        category: CheckCategory.EnvironmentProfiles,
        severity: DiagnosticSeverity.Warning,
        status: CheckStatus.Warned,
        finding: { message: "API_TOKEN is not set." },
      });

      const lines = renderOutcome(outcome, WIDE);

      expect(lines.join("\n")).toContain("…");
      // Every line is within the layout width, which is the property truncation exists to preserve.
      for (const line of lines)
        expect(visibleWidth(line)).toBeLessThanOrEqual(WIDE.width);
    });
  });

  describe("hostile input", () => {
    it("renders an outcome whose finding is not an object, rather than throwing mid-report", () => {
      const outcome = build({
        check: CHECK,
        category: CATEGORY,
        severity: DiagnosticSeverity.Error,
        status: CheckStatus.Failed,
        finding: "not an object",
      });

      expect(text(outcome)).toContain("No problem found.");
    });

    it("renders an outcome whose remediation is the wrong shape", () => {
      const rendered = text(
        concluded(CheckStatus.Failed, {
          message: "Broken.",
          remediation: { command: 42 },
        }),
      );

      expect(rendered).toContain("Broken.");
      expect(rendered).not.toContain("Run:");
    });
  });
});

describe("renderEvidence", () => {
  it("returns undefined for absent evidence", () => {
    expect(renderEvidence(undefined, WIDE)).toBeUndefined();
  });

  it("returns undefined for empty evidence, rather than an empty label", () => {
    expect(renderEvidence({}, WIDE)).toBeUndefined();
  });

  it("drops null and undefined values instead of printing them", () => {
    expect(
      renderEvidence(
        { kept: "yes", gone: undefined, nothing: null },
        WIDE,
      )?.join("\n"),
    ).toBe("Evidence: kept=yes");
  });

  it("renders numbers and booleans as themselves", () => {
    expect(renderEvidence({ count: 3, ok: false }, WIDE)?.join("\n")).toBe(
      "Evidence: count=3, ok=false",
    );
  });
});

describe("formatDuration", () => {
  it.each([
    [0, "0ms"],
    [1, "1ms"],
    [999, "999ms"],
    [1000, "1.0s"],
    [1500, "1.5s"],
    [12_345, "12.3s"],
  ] as const)("formats %dms as %s", (input, expected) => {
    expect(formatDuration(input)).toBe(expected);
  });

  it("renders an unusable reading as a dash rather than a negative or NaN duration", () => {
    expect(formatDuration(-1)).toBe("—");
    expect(formatDuration(Number.NaN)).toBe("—");
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe("—");
  });
});
