import { describe, expect, it } from "vitest";

import {
  MessageKind,
  renderMessage,
  writeMessage,
} from "~/cli/output/messages.js";
import {
  renderError,
  renderResult,
  reportError,
  reportResult,
  type ReportPresentation,
} from "~/cli/output/report.js";
import type { RenderedError } from "~/core/errors/index.js";

/**
 * Every assertion here is on the text a user would see, not on a call to a writer. The renderers
 * return strings precisely so that this is possible.
 *
 * The whitespace assertions are load-bearing rather than fussy: `errors` pins that a detail line is
 * indented under its header and `results` pins the label column, because both are what makes a report
 * scannable. Whitespace that nothing checks is whitespace that drifts.
 *
 * ## Why the cases name a format rather than a boolean
 *
 * `ReportPresentation` used to be `{ json: boolean }`, and every case here passed `true` or `false`. The
 * type was replaced because a boolean has to be agreed on by every layer between the resolver and this
 * renderer, and `false` silently means "pretty" — a polarity that is easy to invert and impossible to
 * notice until a pipe breaks. A format is one value with no polarity to get wrong.
 *
 * The two presentations are constants below so each case states which one it is about. Inlining the
 * literal fifteen times would make a copy-paste error indistinguishable from a deliberate choice.
 */

/** The two presentations, named so a case says which one it is about. */
const PRETTY: ReportPresentation = { format: "pretty" };
const JSON_OUT: ReportPresentation = { format: "json" };

interface Capture {
  readonly out: string[];
  readonly err: string[];
  readonly streams: {
    out: { write(text: string): void };
    err: { write(text: string): void };
  };
}

function capture(): Capture {
  const out: string[] = [];
  const err: string[] = [];

  return {
    out,
    err,
    streams: {
      out: {
        write: (text: string) => {
          out.push(text);
        },
      },
      err: {
        write: (text: string) => {
          err.push(text);
        },
      },
    },
  };
}

function renderedError(overrides: Partial<RenderedError> = {}): RenderedError {
  return {
    code: "QAT2001",
    message: "No project found.",
    details: ["root: /tmp/example"],
    ...overrides,
  };
}

describe("messages", () => {
  it("labels success, note and warning", () => {
    expect(renderMessage(MessageKind.Success, "Project initialised.")).toBe(
      "success: Project initialised.",
    );
    expect(renderMessage(MessageKind.Note, "Using qat.config.ts.")).toBe(
      "note: Using qat.config.ts.",
    );
    expect(renderMessage(MessageKind.Warning, "No specs matched.")).toBe(
      "warning: No specs matched.",
    );
  });

  it("leaves a progress line unprefixed", () => {
    // A progress line is already a sentence about the work; a label in front of every one is noise.
    expect(renderMessage(MessageKind.Progress, "Running checkout.cy.ts")).toBe(
      "Running checkout.cy.ts",
    );
  });

  it("writes every message to standard error", () => {
    const sink = capture();

    for (const kind of Object.values(MessageKind)) {
      writeMessage(kind, "text", sink.streams);
    }

    expect(sink.out).toStrictEqual([]);
    expect(sink.err).toHaveLength(Object.values(MessageKind).length);
  });

  it("strips terminal escape sequences", () => {
    // Text routinely arrives from a subprocess or a file. A sequence that clears the screen or moves the
    // cursor can make a user believe output came from this tool.
    expect(
      renderMessage(MessageKind.Note, "\u001B[2J\u001B[31mred\u001B[0m"),
    ).toBe("note: red");
  });

  it("strips control characters but keeps newlines and tabs", () => {
    expect(renderMessage(MessageKind.Note, "one\ntwo\tthree\u0007")).toBe(
      "note: one\ntwo\tthree",
    );
  });
});

describe("results", () => {
  it("renders lines for a person", () => {
    const text = renderResult(
      { lines: ["project    demo", "root       /tmp/demo"], document: {} },
      PRETTY,
    );

    expect(text).toBe("project    demo\nroot       /tmp/demo\n");
  });

  it("renders nothing when there are no lines", () => {
    // A command that produces no output should not produce a blank line.
    expect(renderResult({ lines: [], document: {} }, PRETTY)).toBe("");
  });

  it("renders the document alone under json", () => {
    const text = renderResult(
      { lines: ["human text"], document: { name: "demo" } },
      JSON_OUT,
    );

    expect(JSON.parse(text)).toStrictEqual({ name: "demo" });
    // The human lines are absent, not filtered or prefixed. A consumer never skips a line that does not
    // parse.
    expect(text).not.toContain("human text");
  });

  it("renders a single line of JSON, so a streaming consumer can read it", () => {
    const text = renderResult(
      { lines: [], document: { a: 1, b: 2 } },
      JSON_OUT,
    );

    expect(text.trimEnd().split("\n")).toHaveLength(1);
  });

  it("refuses to render a document that is not there", () => {
    // `JSON.stringify(undefined)` returns `undefined`, and a template around it would write the five
    // characters `undefined` — text that looks like a value, is not JSON, and fails downstream with a
    // message about the letter `u`. The type says the document is required, so this can only be a caller
    // breaking the contract; the failure names it.
    expect(() =>
      renderResult({ lines: ["human text"], document: undefined }, JSON_OUT),
    ).toThrow(/no document/i);
  });

  it("sanitises result lines as well as messages", () => {
    const text = renderResult(
      { lines: ["\u001B[31mred\u001B[0m"], document: {} },
      PRETTY,
    );

    expect(text).toBe("red\n");
  });

  it("writes results to standard output and never to standard error", () => {
    const sink = capture();

    reportResult({ lines: ["line"], document: {} }, PRETTY, sink.streams);

    expect(sink.out).toStrictEqual(["line\n"]);
    expect(sink.err).toStrictEqual([]);
  });

  it("writes nothing at all for an empty result", () => {
    const sink = capture();

    reportResult({ lines: [], document: {} }, PRETTY, sink.streams);

    expect(sink.out).toStrictEqual([]);
  });
});

describe("errors", () => {
  it("leads with the code, indents details and separates the remedy", () => {
    const text = renderError(
      renderedError({ remediation: "Run the command inside a project." }),
      PRETTY,
    );

    expect(text).toBe(
      "error: QAT2001: No project found.\n  root: /tmp/example\n\nRun the command inside a project.\n",
    );
  });

  it("indents every detail, so a multi-detail error reads as one block", () => {
    // One indented line proves the indent exists; two prove it is applied per line rather than to the
    // first, which is what a reader needs when an error carries several facts.
    const text = renderError(
      renderedError({
        details: ["root: /tmp/example", "manifest: package.json"],
      }),
      PRETTY,
    );

    expect(text).toBe(
      "error: QAT2001: No project found.\n  root: /tmp/example\n  manifest: package.json\n",
    );
  });

  it("omits the separator when there is no remedy", () => {
    // An empty instruction reads as one that was forgotten, which is worse than none.
    expect(renderError(renderedError(), PRETTY)).toBe(
      "error: QAT2001: No project found.\n  root: /tmp/example\n",
    );
  });

  it("renders the document alone under json", () => {
    const text = renderError(renderedError(), JSON_OUT);
    const document = JSON.parse(text) as { error?: { code?: string } };

    expect(document.error?.code).toBe("QAT2001");
    expect(text).not.toContain("error: ");
  });

  it("writes errors to standard error and never to standard output", () => {
    const sink = capture();

    reportError(renderedError(), PRETTY, sink.streams);

    expect(sink.err).toHaveLength(1);
    expect(sink.out).toStrictEqual([]);
  });

  it("sanitises the message, the details and the remedy", () => {
    const text = renderError(
      renderedError({
        message: "\u001B[2Jgone",
        details: ["\u0007detail"],
        remediation: "\u001B[0mremedy",
      }),
      PRETTY,
    );

    expect(text).not.toContain("\u001B");
    expect(text).not.toContain("\u0007");
    expect(text).toContain("error: QAT2001: gone");
  });
});

describe("output boundaries", () => {
  it("never writes a stack trace, whatever it is given", () => {
    // Asserts the shape of a stack frame rather than the substring "at ", which appears inside ordinary
    // words ("that", "category") and would fail on a clean message.
    const sink = capture();

    reportError(
      renderedError({ details: [], message: "boom" }),
      PRETTY,
      sink.streams,
    );

    const written = sink.err.join("");

    expect(written).not.toMatch(/\bat\s+\S+\s+\(?[^\s)]+:\d+:\d+\)?/);
    expect(written).not.toContain("output.test.ts");
  });

  it("produces no escape sequences in any mode", () => {
    const sink = capture();

    reportResult(
      { lines: ["\u001B[1mbold\u001B[0m"], document: {} },
      PRETTY,
      sink.streams,
    );

    expect(sink.out.join("")).not.toContain("\u001B");
  });
});
