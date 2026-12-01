/**
 * Messages about a command, as distinct from its result.
 *
 * ## Every message goes to standard error
 *
 * Standard output carries what the command was asked to produce; standard error carries everything about producing
 * it. A success message is commentary on the work, not the work — so it goes to the second stream, and a pipeline
 * redirecting the first sees only the answer.
 *
 * ## No colour, no symbols, no box drawing
 *
 * A tick character is mojibake in a Windows console using a legacy code page, and colour needs detection, a
 * `--no-color` flag and an environment-variable convention before it can be trusted. Neither is worth the machinery
 * for output a person reads once. (The diagnostic report renders its own decorated output to standard output; that is
 * a result, and it is the only place decoration is allowed.)
 *
 * ## The failure message lives here too
 *
 * `reportError` is the one message with a code and a second form: prose for a person, a document for a machine. It
 * belongs in this file rather than beside the result writer because it is commentary about a run that failed, and it
 * shares the properties above — standard error, no decoration, and the same filter applied to its text.
 *
 * ## Usage errors need no special path
 *
 * A validator that rejects several option values at once raises one error carrying all of them. The bootstrap maps
 * that to a `RenderedError` — the summary as `message`, each rejected value as a `details` line, the valid
 * alternatives as `remediation` — so a multi-issue usage error renders here with no command-specific code. Anything
 * that would need a bespoke shape belongs in the bootstrap, not in this module.
 */
import type { RenderedError } from "../../core/errors/index.js";

import { PROCESS_STREAMS, type OutputStreams } from "./streams.js";

export const MessageKind = {
  /** The command did what was asked. */
  Success: "success",
  /** Something worth knowing that is not a problem. */
  Note: "note",
  /** Something unexpected that did not stop the command. */
  Warning: "warning",
  /** A line describing what is happening now. */
  Progress: "progress",
} as const;

export type MessageKind = (typeof MessageKind)[keyof typeof MessageKind];

/**
 * The prefix for each kind. `undefined` means the line stands on its own.
 *
 * Progress is unprefixed because a progress line is usually already a sentence about the work, and a label in front of
 * every one of them is noise.
 */
const LABEL: Readonly<Record<MessageKind, string | undefined>> = {
  [MessageKind.Success]: "success",
  [MessageKind.Note]: "note",
  [MessageKind.Warning]: "warning",
  [MessageKind.Progress]: undefined,
};

/**
 * Longest text this module will write for one message or one detail.
 *
 * A detail line is often a subprocess's standard error, and a runaway subprocess can emit megabytes on a single line.
 * The cap exists so a failing command cannot bury its own diagnosis under its own output. Generous enough that no
 * genuine message is affected; marked clearly when it bites, because a silently shortened message is worse than a long
 * one.
 */
const MAX_TEXT_LENGTH = 8_192;

// Deliberately matching control characters, in order to remove them. A message that carries a terminal escape sequence
// can move the cursor, clear the screen or forge output that a user believes came from this tool — and the text usually
// arrives from a subprocess or a file rather than from a person.
// eslint-disable-next-line no-control-regex -- matching control characters to strip them
const ANSI_ESCAPE = /\u001B\[[0-9;?]*[ -/]*[@-~]/g;

// Tab and newline are excluded: they are how a multi-line message is written.
// Carriage return is *included*, unlike tab and newline. A bare CR returns the cursor to the start of the line, so
// "success: done\rerror: failed" displays as a line beginning "error" with the rest overwritten — the classic way to
// forge a terminal line. CRLF is normalised to LF first so genuine Windows line endings are unaffected.
// eslint-disable-next-line no-control-regex -- matching control characters to remove them
const OTHER_CONTROL = /[\u0000-\u0008\u000B-\u001F\u007F]/g;

/**
 * Removes anything that could act on a terminal rather than appear in it.
 *
 * Newlines and tabs survive: they are how a multi-line message is written. Everything else in the control range is
 * removed, which also protects a log file being read in a terminal later.
 *
 * Applied to every string this module writes, including an error's message, its details and its remediation. Those are
 * the *most* likely to carry foreign output — a detail is often a line from a child process's standard error, and a
 * message names a path a user supplied. Filtering only the friendly messages would be filtering the wrong end.
 */
export function sanitiseForTerminal(text: string): string {
  return text
    .replace(/\r\n/g, "\n")
    .replace(ANSI_ESCAPE, "")
    .replace(OTHER_CONTROL, "");
}

/**
 * Applies the length cap and says so when it applies.
 *
 * Truncation happens after sanitisation, so the marker itself cannot be removed and the count refers to characters a
 * person would actually see.
 */
function bound(text: string): string {
  if (text.length <= MAX_TEXT_LENGTH) return text;

  return `${text.slice(0, MAX_TEXT_LENGTH)}… [truncated ${text.length - MAX_TEXT_LENGTH} characters]`;
}

/** Sanitise, then bound. The single pipeline every string in this file goes through. */
function prepare(text: string): string {
  return bound(sanitiseForTerminal(text));
}

/** The line a message would produce, without its trailing newline. */
export function renderMessage(kind: MessageKind, text: string): string {
  const body = prepare(text);
  const label = LABEL[kind];

  return label === undefined ? body : `${label}: ${body}`;
}

/**
 * Writes one message.
 *
 * Always to standard error. Nothing in this module writes to standard output, which is the property that keeps a
 * machine-readable result free of commentary.
 */
export function writeMessage(
  kind: MessageKind,
  text: string,
  streams: OutputStreams = PROCESS_STREAMS,
): void {
  streams.err.write(`${renderMessage(kind, text)}\n`);
}

/**
 * Writes a failure.
 *
 * Standard error in both modes, because a failure has no result: putting it on standard output would make a consumer
 * reading results treat an explanation as one.
 *
 * ## The document form
 *
 * `--json` emits one document rather than a sentence, so a machine can read the failure without parsing prose. Its
 * fields are filtered the same way the prose is, and for a slightly different reason: a document is parsed and then
 * *printed* — by `jq`, by a log viewer, by somebody pasting it into a comment — so the escape sequence that
 * `JSON.stringify` turns into harmless `\u001b` text becomes live again the moment it is rendered. Filtering at the
 * source is the only place that covers every later reader.
 *
 * The cost, stated plainly: a consumer that genuinely needed the original bytes of a message cannot get them. Nothing
 * in this project does, and a control character in an error message is almost always an injection attempt or a
 * subprocess artefact rather than information.
 *
 * Field order is written explicitly rather than spread from the error object, so the emitted document is byte-stable
 * and snapshot tests compare meaning rather than key insertion history.
 */
export function reportError(
  error: RenderedError,
  options: { readonly json: boolean },
  streams: OutputStreams = PROCESS_STREAMS,
): void {
  if (options.json) {
    const document = {
      error: {
        code: error.code,
        message: prepare(error.message),
        details: error.details.map(prepare),
        ...(error.remediation === undefined
          ? {}
          : { remediation: prepare(error.remediation) }),
      },
    };

    streams.err.write(`${JSON.stringify(document)}\n`);
    return;
  }

  // The code comes before the message, on the same line, because it is the part a reader greps for and the part
  // they quote in a bug report. A multi-line message keeps its own lines: `error CODE: first line` then the rest.
  const [firstLine, ...messageRest] = prepare(error.message).split("\n");

  streams.err.write(`error ${error.code}: ${firstLine ?? ""}\n`);

  for (const line of messageRest) {
    streams.err.write(`${line}\n`);
  }

  for (const detail of error.details) {
    // Indented, because a detail belongs to the line above it rather than standing on its own.
    for (const line of prepare(detail).split("\n")) {
      streams.err.write(`  ${line}\n`);
    }
  }

  if (error.remediation !== undefined) {
    // A blank line, because the remediation is advice and advice buried in a block of context is advice nobody reads.
    streams.err.write(`\n${prepare(error.remediation)}\n`);
  }
}
