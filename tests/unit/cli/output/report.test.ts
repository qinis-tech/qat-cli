/**
 * The output adapter: two functions per thing, and the boundary between them.
 *
 * Every case here is about one of three things, and each is a rule the rest of the CLI depends on:
 *
 * 1. **The renderer is pure and the writer is dumb.** `renderResult` and `renderError` return a string, so a test asserts
 *    bytes with no stream, no timing and no spying. `reportResult` and `reportError` send that string somewhere — which is
 *    the only part the end-to-end suite needs a real process for.
 * 2. **Standard output carries the answer and nothing else.** Under a machine-readable format the human lines are absent,
 *    not filtered: a consumer must never have to skip past a line that does not parse.
 * 3. **The sanitiser applies to the terminal and not to the wire.** A control character in a line is neutralised, because
 *    that line goes to a terminal. The same character inside the document is left alone, because the document is parsed
 *    rather than displayed, and rewriting it would corrupt the answer to protect something that never sees it.
 *
 * The case that matters most is the one asserting that the document passes through **key for key**. It is the unit-level
 * guard for a defect that cost six end-to-end cases — a document that reached standard output with three of its four
 * fields, because the field was absent rather than wrong.
 *
 * ## Why a format rather than a boolean
 *
 * These cases used to pass `{ json: true }` and `{ json: false }`, and the pair is exactly how a presentation bug hides:
 * `false` means pretty, so a renderer that ignores its argument entirely passes every pretty case. The type is a format
 * now — one value, no polarity — and `DoctorFormat` is structurally assignable to it, so a command hands over what its own
 * resolver produced.
 */
import { describe, expect, it } from "vitest";

import {
  renderError,
  renderResult,
  reportError,
  reportResult,
  type CommandResult,
  type ReportPresentation,
} from "~/cli/output/report.js";
import type { RenderedError } from "~/core/errors/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const PRETTY: ReportPresentation = { format: "pretty" };
const JSON_OUT: ReportPresentation = { format: "json" };

/** A result with two labelled lines and a document carrying a verdict. */
function result(overrides: Partial<CommandResult> = {}): CommandResult {
  return {
    lines: ["project    demo", "result     ready"],
    document: { verdict: "ready" },
    ...overrides,
  };
}

/**
 * A rendered error.
 *
 * `code` is written as a literal because it is quoted verbatim in the header — if the type is a closed union of codes
 * rather than a string, replace this with a member of it and nothing else in the file changes.
 */
function renderedError(overrides: Partial<RenderedError> = {}): RenderedError {
  return {
    code: "QAT1001",
    message: 'Unknown output format "yaml".',
    details: [],
    ...overrides,
  };
}

/**
 * The stream port, taken from the writer's own parameter rather than restated.
 *
 * `NonNullable` because the parameter defaults to `PROCESS_STREAMS` and is therefore optional in the signature. Deriving
 * the type is what keeps this fake from drifting: a port that grows a member fails to compile here, at the fake, rather
 * than at the call that supplies it.
 */
type Streams = NonNullable<Parameters<typeof reportResult>[2]>;

function capture(): {
  readonly streams: Streams;
  readonly out: string[];
  readonly err: string[];
} {
  const out: string[] = [];
  const err: string[] = [];

  const streams: Streams = {
    out: { write: (text: string) => void out.push(text) },
    err: { write: (text: string) => void err.push(text) },
  };

  return { streams, out, err };
}

/* -------------------------------------------------------------------------- */
/* renderResult                                                               */
/* -------------------------------------------------------------------------- */

describe("renderResult", () => {
  it("writes each line and terminates the block with one newline", () => {
    // One trailing newline, not zero and not two: a shell prompt on the same line as the last row is the defect, and a
    // blank line after every command is the other one.
    expect(renderResult(result(), PRETTY)).toBe(
      "project    demo\nresult     ready\n",
    );
  });

  it("preserves the order it was given", () => {
    // The lines are already in the report's reading order — causes before consequences — and a renderer that sorted them
    // would be making a presentation decision the command owns.
    expect(
      renderResult(result({ lines: ["third", "first", "second"] }), PRETTY),
    ).toBe("third\nfirst\nsecond\n");
  });

  it("writes nothing at all when there are no lines", () => {
    // Not a newline, not a blank line. A command with nothing to say must not leave a mark on the stream, or `wc -l`
    // counts a row that was never printed.
    expect(renderResult(result({ lines: [] }), PRETTY)).toBe("");
  });

  it("writes the document alone under a machine-readable format", () => {
    const text = renderResult(result(), JSON_OUT);

    expect(text).toBe('{"verdict":"ready"}\n');
    // The human lines are absent, not filtered: if they were present-but-skipped, a consumer would still have to find
    // where the document starts.
    expect(text).not.toContain("project");
  });

  it("passes the document through key for key, in order", () => {
    // The guard. A document that reaches standard output with three of its four fields is the defect this asserts
    // against: the field was absent rather than wrong, so every field-by-field comparison downstream reported
    // `undefined` on both sides and read as a disagreement rather than as a missing key.
    const document = {
      verdict: "blocked",
      assessment: { gates: { execute: { readiness: "blocked" } } },
      report: { outcomes: [] },
      summary: { total: 0 },
    };

    const parsed: unknown = JSON.parse(
      renderResult({ lines: [], document }, JSON_OUT),
    );

    expect(parsed).toStrictEqual(document);
    expect(Object.keys(parsed as object)).toStrictEqual([
      "verdict",
      "assessment",
      "report",
      "summary",
    ]);
  });

  it("refuses to render a document that is not there", () => {
    // `JSON.stringify(undefined)` returns `undefined`, and a template around it writes the five characters `undefined` —
    // text that looks like a value, is not JSON, and fails downstream with a message about the letter `u`. The type says
    // the document is required, so this can only be a caller breaking the contract; the failure names it here instead of
    // corrupting a stream.
    expect(() =>
      renderResult({ lines: ["human text"], document: undefined }, JSON_OUT),
    ).toThrow(/no document/i);
  });

  it("neutralises a control character in a human line", () => {
    // The line goes to a terminal, where an escape sequence can clear the screen or move the cursor — and a reader would
    // believe the output came from this tool.
    const text = renderResult(
      result({ lines: ["before\u001B[31mafter"] }),
      PRETTY,
    );

    expect(text).toContain("before");
    expect(text).toContain("after");
    expect(text).not.toContain("\u001B");
  });

  it("does not rewrite the document's characters", () => {
    // Round-trip fidelity, which is stronger than "contains": whatever the sanitiser would do to this string in a
    // terminal, the parsed document must come back exactly as the command built it. JSON is a wire format; rewriting it
    // corrupts the answer to protect a terminal that never sees it.
    const document = { detail: "before\u001B[31mafter" };

    const parsed: unknown = JSON.parse(
      renderResult({ lines: [], document }, JSON_OUT),
    );

    expect(parsed).toStrictEqual(document);
  });

  it("serialises a document that is not an object", () => {
    // `unknown` is the declared type, so the renderer must not assume a shape. A command whose whole answer is an array
    // gets an array.
    expect(renderResult({ lines: [], document: [1, 2] }, JSON_OUT)).toBe(
      "[1,2]\n",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* renderError                                                                */
/* -------------------------------------------------------------------------- */

describe("renderError", () => {
  it("puts the code and the message on one line", () => {
    // The code is the one thing worth quoting in a bug report, so it leads.
    expect(renderError(renderedError(), PRETTY)).toBe(
      'error: QAT1001: Unknown output format "yaml".\n',
    );
  });

  it("indents every detail two spaces under the header", () => {
    // The same rule the finding block follows, so a multi-line error reads as one block rather than as three notices.
    const text = renderError(
      renderedError({ details: ["formats: pretty, json", 'supplied: "yaml"'] }),
      PRETTY,
    );

    expect(text).toBe(
      [
        'error: QAT1001: Unknown output format "yaml".',
        "  formats: pretty, json",
        '  supplied: "yaml"',
        "",
      ].join("\n"),
    );
  });

  it("separates the remediation with a blank line", () => {
    // Advice buried in a block of context is advice nobody reads.
    const text = renderError(
      renderedError({ remediation: "Use one of: pretty, json." }),
      PRETTY,
    );

    expect(text).toContain("\n\nUse one of: pretty, json.\n");
  });

  it("adds no trailing blank line when there is no remediation", () => {
    // `\n\n` at the end of an error is a blank line nobody asked for, and it is the kind that survives in a golden file.
    expect(renderError(renderedError(), PRETTY).endsWith(".\n")).toBe(true);
    expect(renderError(renderedError(), PRETTY)).not.toContain("\n\n");
  });

  it("sanitises the message, the details and the remediation alike", () => {
    // All three reach a terminal, so all three are neutralised. A sanitiser applied to the header alone would leave the
    // most likely carrier — a detail line quoting a file path from the project — untouched.
    const text = renderError(
      renderedError({
        message: "bad\u001B[0m value",
        details: ["path: /tmp/\u001B[31mx"],
        remediation: "Fix\u001B[1m it.",
      }),
      PRETTY,
    );

    expect(text).not.toContain("\u001B");
    expect(text).toContain("bad");
    expect(text).toContain("Fix");
  });

  it("serialises the whole error under a machine-readable format", () => {
    const error = renderedError({ details: ["one"], remediation: "Fix it." });

    const parsed: unknown = JSON.parse(renderError(error, JSON_OUT));

    // Wrapped rather than bare, so the document has a place to grow — an error envelope rather than an error body.
    expect(parsed).toStrictEqual({ error });
  });
});

/* -------------------------------------------------------------------------- */
/* The writers                                                                */
/* -------------------------------------------------------------------------- */

describe("reportResult", () => {
  it("writes the rendered text to standard output", () => {
    const { streams, out, err } = capture();

    reportResult(result(), PRETTY, streams);

    expect(out).toStrictEqual(["project    demo\nresult     ready\n"]);
    // Standard error stays silent: a successful command that also logs makes a pipeline's error output noise.
    expect(err).toStrictEqual([]);
  });

  it("writes nothing when the renderer produced nothing", () => {
    // The distinction the writer exists to honour: an empty string is not a blank line. Writing it would put a stray
    // newline on the stream for every command with no human output.
    const { streams, out } = capture();

    reportResult(result({ lines: [] }), PRETTY, streams);

    expect(out).toStrictEqual([]);
  });

  it("writes the document to standard output under a machine-readable format", () => {
    const { streams, out, err } = capture();

    reportResult(result(), JSON_OUT, streams);

    expect(out).toStrictEqual(['{"verdict":"ready"}\n']);
    expect(err).toStrictEqual([]);
  });

  it("returns nothing", () => {
    // A writer that returned the text would invite a caller to compose output by concatenating writers, which is how two
    // orders of magnitude of string copying and a lost newline happen.
    const { streams } = capture();

    expect(reportResult(result(), PRETTY, streams)).toBeUndefined();
  });
});

describe("reportError", () => {
  it("writes to standard error and never to standard output", () => {
    // The whole point of the split: `qat doctor --json | jq` must survive an error, and a redirect of standard output must
    // never contain a message.
    const { streams, out, err } = capture();

    reportError(renderedError(), PRETTY, streams);

    expect(err).toStrictEqual([
      'error: QAT1001: Unknown output format "yaml".\n',
    ]);
    expect(out).toStrictEqual([]);
  });

  it("writes even when the message is short", () => {
    // Unlike `reportResult`, there is no empty case worth special-casing: an error with no text would be a defect in the
    // error, and suppressing the blank line would hide it.
    const { streams, err } = capture();

    reportError(renderedError({ message: "" }), PRETTY, streams);

    expect(err).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                             */
/* -------------------------------------------------------------------------- */

describe("non-functional behaviour", () => {
  it("is deterministic", () => {
    // The output ends up in a golden file and in CI logs; two runs of one result must be byte-identical.
    const value = result();

    expect(renderResult(value, PRETTY)).toBe(renderResult(value, PRETTY));
    expect(renderResult(value, JSON_OUT)).toBe(renderResult(value, JSON_OUT));
  });

  it("does not modify the result it was given", () => {
    const value = result({ lines: ["one", "two"] });
    const before = structuredClone(value);

    renderResult(value, PRETTY);
    renderResult(value, JSON_OUT);

    // A renderer that sorted the lines in place or deleted a key while serialising would change the value the command is
    // about to read again to decide its exit status.
    expect(value).toStrictEqual(before);
  });

  it("terminates every non-empty output with exactly one newline", () => {
    for (const presentation of [PRETTY, JSON_OUT]) {
      const text = renderResult(result(), presentation);

      expect(text.endsWith("\n")).toBe(true);
      expect(text.endsWith("\n\n")).toBe(false);
    }
  });

  it("uses a synchronous port with no promise in sight", () => {
    // The writers are called from a command that has already awaited everything it needs. An asynchronous writer would
    // make the exit code race the flush, and the last line of a report would occasionally go missing.
    const { streams, out } = capture();

    reportResult(result(), PRETTY, streams);

    expect(out).toHaveLength(1);
  });
});
