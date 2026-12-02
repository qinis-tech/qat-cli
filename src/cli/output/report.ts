/**
 * The command's result, and its failures.
 *
 * ## Two functions per thing, not one
 *
 * Each output has a renderer that returns a string and a writer that sends it somewhere. The renderer is what tests assert
 * on: no spying, no stream, no timing. The writer is a one-line adapter that the end-to-end suite covers by running the
 * real binary.
 *
 * ## Standard output carries the answer, and nothing else
 *
 * A result goes to standard output — as lines for a person, or as one document under `--json`. Messages, warnings, progress
 * and errors go to standard error. The two never mix, which is what makes `qat doctor --json | jq` work and what makes a
 * redirect of standard output contain the answer rather than the answer plus commentary.
 *
 * ## Why the presentation is a format rather than a boolean
 *
 * It was `{ json: boolean }`, and that shape has a failure mode this file cannot defend against: `false` silently means
 * "pretty", so every caller and every layer between the resolver and this function has to agree on a polarity as well as
 * on a value. When they disagreed — a `json` that stayed `false` while an explicit `--format json` was in hand — the
 * command printed the human report and every `JSON.parse` downstream failed with a message about the letter `p`.
 *
 * A format is one value that travels unchanged: `options.ts` resolves it, the handler passes it, this function branches
 * on it. There is no polarity to invert and no default to reconstruct.
 */
import type { RenderedError } from "../../core/errors/index.js";

import { sanitiseForTerminal } from "./messages.js";
import { PROCESS_STREAMS, type OutputStreams } from "./streams.js";

/**
 * How a result is presented.
 *
 * `DoctorFormat` is structurally this union, so a command passes the value its own resolver produced and nothing above
 * this layer re-decides anything.
 */
export type OutputFormat = "pretty" | "json";

export interface ReportPresentation {
  readonly format: OutputFormat;
}

export interface CommandResult {
  /** Human-readable lines, written to standard output unless the format is `json`. */
  readonly lines: readonly string[];
  /**
   * The machine-readable form.
   *
   * Required, not optional: every command has one, even if it is a summary object. Making it optional is how a command ends
   * up with no `--json` support and nobody noticing until someone pipes it.
   *
   * Typed `unknown` because the shapes differ per command and this layer must not know any of them — but note what that
   * costs: a member whose value is `undefined` is **dropped** by `JSON.stringify`, so a document missing a field looks
   * identical to a document that never had one. The key-set assertion in the command's own unit test is what distinguishes
   * those two.
   */
  readonly document: unknown;
}

/**
 * The text a result produces.
 *
 * Under `json` the human lines are not written at all — not filtered, not prefixed, absent. A consumer that receives a
 * document should never have to skip past a line that does not parse.
 *
 * The document is deliberately *not* passed through `sanitiseForTerminal`, while the human lines are. JSON is a wire format:
 * a consumer parses it and renders it itself, so rewriting characters in it would corrupt the answer to protect a terminal
 * that never sees it. The human lines go straight to a terminal, which is exactly where a stray control character has to be
 * neutralised.
 */
export function renderResult(
  result: CommandResult,
  presentation: ReportPresentation,
): string {
  if (presentation.format === "json") {
    const serialised = JSON.stringify(result.document);

    // `JSON.stringify(undefined)` returns `undefined`, and the template below would then write the five characters
    // `undefined` followed by a newline — text that looks like a value, is not JSON, and fails downstream with a message
    // about the letter `u`. The type says the document is required, so this can only be a contract violation by the
    // caller; naming it here turns a corrupt stream into a bug with a sentence.
    //
    // `null` was the alternative and it is worse: a consumer receives a document that parses and means nothing, and the
    // command's absence of output becomes indistinguishable from a command whose output was empty.
    if (serialised === undefined) {
      throw new Error(
        "A command produced no document, but a machine-readable format was requested.",
      );
    }

    return `${serialised}\n`;
  }

  if (result.lines.length === 0) return "";

  return `${result.lines.map((line) => sanitiseForTerminal(line)).join("\n")}\n`;
}

/**
 * The text a failure produces.
 *
 * The code comes first because it is the one thing worth quoting in a bug report. The remediation is separated by a blank
 * line because it is advice, and advice buried in a block of context is advice nobody reads.
 *
 * Detail lines are indented two spaces under the header — the same rule the finding block follows — so a three-line error
 * reads as one block rather than as three separate notices. The indent belongs inside the template literal: `lines.push`
 * takes whole lines, and a caller that supplied `"root: /tmp/example"` has no idea it is being hung under a header.
 *
 * The same sanitising rule applies as in `renderResult`: the human form is scrubbed because it is written to a terminal, the
 * JSON form is not because it is parsed rather than displayed.
 */
export function renderError(
  error: RenderedError,
  presentation: ReportPresentation,
): string {
  if (presentation.format === "json") {
    return `${JSON.stringify({ error })}\n`;
  }

  const lines = [`error: ${error.code}: ${sanitiseForTerminal(error.message)}`];

  for (const detail of error.details) {
    lines.push(`  ${sanitiseForTerminal(detail)}`);
  }

  if (error.remediation !== undefined) {
    lines.push("", sanitiseForTerminal(error.remediation));
  }

  return `${lines.join("\n")}\n`;
}

export function reportResult(
  result: CommandResult,
  presentation: ReportPresentation,
  streams: OutputStreams = PROCESS_STREAMS,
): void {
  const text = renderResult(result, presentation);

  // Nothing to write is not a reason to write a blank line.
  if (text.length > 0) streams.out.write(text);
}

export function reportError(
  error: RenderedError,
  presentation: ReportPresentation,
  streams: OutputStreams = PROCESS_STREAMS,
): void {
  streams.err.write(renderError(error, presentation));
}
