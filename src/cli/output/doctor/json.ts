/**
 * Machine-readable output for `qat doctor`.
 *
 * This module exists because `--format json` is a published contract, not a convenience: it is what CI jobs,
 * dashboards and future tooling parse. So it has exactly one job — turn a completed report into one stable JSON
 * document — and four constraints that follow from that:
 *
 *   1. One producer. The projection below is the definition of the document. The report model carries no
 *      serialiser on purpose: it describes an outcome, not a wire format, and putting the wire format there
 *      would make `core/application` responsible for a consumer contract. That makes this file the single
 *      definition, which is why it is asserted by a schema test rather than trusted.
 *
 *   2. One document, nothing else. No banner, no progress line, no trailing commentary. Anything printed
 *      alongside JSON breaks every consumer, including `| jq`. Human-facing text goes to stderr through the
 *      output port, never here.
 *
 *   3. Deterministic bytes. The projection is written as an ordered literal and `JSON.stringify` preserves
 *      insertion order for string keys, so two runs against an unchanged project diff cleanly and snapshot tests
 *      mean something.
 *
 *   4. No colour, ever — not even when stdout is a terminal and the user asked for pretty elsewhere. Machine
 *      output is not decorated.
 *
 * It does not write to stdout: the handler owns that, so the command can be tested by inspecting a string rather
 * than by capturing a stream.
 */
import {
  CheckStatus,
  type CheckOutcome,
  type DoctorReport,
} from "../../../core/application/checks.js";

/**
 * The version of the document this module emits.
 *
 * A published contract without a version is a contract that can only ever change by breaking someone. Declared
 * here because this file is where the contract is defined; increment it when a consumer would have to change,
 * and add fields additively everywhere else.
 */
export const DOCTOR_REPORT_SCHEMA_VERSION = 1;

/**
 * Two-space indentation.
 *
 * A deliberate trade-off: compact JSON is smaller, but these documents are read inside CI logs and attached to
 * bug reports as often as they are parsed. Two spaces keep them reviewable, and the size difference is irrelevant
 * for a report of a few dozen outcomes.
 */
const INDENT = 2;

/** Any SGR sequence in machine output is a defect; this makes it detectable. */
// eslint-disable-next-line no-control-regex -- matching the escape character in order to reject it
const ANSI_PATTERN = /\u001B\[[0-9;]*m/;

/**
 * Renders the report as a JSON document.
 *
 * Returns a string ending in exactly one newline, so the result is well-formed for shells and editors that expect
 * a terminated line. The handler tolerates a missing newline, so this contract can change without breaking the
 * caller.
 */
export function renderJson(report: DoctorReport): string {
  const document = {
    schemaVersion: DOCTOR_REPORT_SCHEMA_VERSION,
    outcomes: report.outcomes.map(projectOutcome),
  };

  const text = serialise(document);

  // Cheap invariant with a high payoff: if a future field is ever decorated, this fails loudly in tests instead
  // of producing a document that some consumers accept and others choke on.
  if (ANSI_PATTERN.test(text)) {
    throw new Error(
      "Doctor report contained terminal escape sequences; machine output must be plain text.",
    );
  }

  return `${text}\n`;
}

/**
 * Serialises the projection, keeping the two ways it can fail apart.
 *
 * `JSON.stringify` throwing and `JSON.stringify` returning nothing are different defects with different messages,
 * and one shared `try` would report both as whichever branch was written first. The original error travels as
 * `cause` rather than only as its message: the wrapped sentence says what *this* layer could not do, and the cause
 * says what actually went wrong — a cycle, a BigInt, a getter that threw.
 */
function serialise(value: unknown): string {
  try {
    return stringifyOrThrow(value);
  } catch (error) {
    throw new Error(
      `Doctor report could not be serialised: ${error instanceof Error ? error.message : "unknown error"}`,
      { cause: error },
    );
  }
}

/**
 * The one call that can throw, in its own function so the wrapper above has something to catch.
 *
 * `value` is `unknown` rather than the document type on purpose: that keeps `JSON.stringify`'s `string | undefined`
 * return type visible, so the emptiness check below is a real condition rather than one the compiler knows is
 * dead. A document that serialised to nothing would otherwise print the word "undefined" and break every parser
 * downstream.
 */
function stringifyOrThrow(value: unknown): string {
  const text = JSON.stringify(value, null, INDENT);

  if (typeof text !== "string")
    throw new Error("Doctor report serialised to no value.");

  return text;
}

/**
 * Projects one outcome into the document's shape.
 *
 * Written key by key rather than by spreading the outcome, and that is the whole reason this function exists.
 * A spread would publish every field the model happens to gain, including ones that were never meant to leave the
 * process — and it would silently change the contract with no diff in this file. Listing the fields makes each
 * addition a decision somebody made.
 *
 * The finding travels as itself. It has already been through the redaction layer upstream, and a machine consumer
 * parsing this document is exactly the audience that needs its evidence and its remedy in full.
 */
function projectOutcome(outcome: CheckOutcome): SerialisedOutcome {
  const base = {
    check: outcome.check,
    category: outcome.category,
    status: outcome.status,
    severity: outcome.severity,
  };

  if (outcome.status === CheckStatus.Skipped) {
    return {
      ...base,
      reason: outcome.reason,
      explanation: outcome.explanation,
    };
  }

  return {
    ...base,
    // `finding` is optional only on a pass: a concluded outcome always has one. The absence is meaningful, so it
    // is published as an explicit `null` rather than omitted — a consumer can tell "nothing to report" from
    // "this document is from an older producer".
    finding: outcome.finding ?? null,
  };
}

/** One outcome, as it appears in the document. */
interface SerialisedOutcome {
  readonly check: string;
  readonly category: string;
  readonly status: string;
  readonly severity: string;
  readonly reason?: string;
  readonly explanation?: string;
  readonly finding?: unknown;
}
