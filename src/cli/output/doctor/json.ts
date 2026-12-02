/**
 * Machine-readable output for `qat doctor`.
 *
 * This module exists because `--format json` is a published contract, not a convenience: it is what CI jobs,
 * dashboards and future tooling parse. So it has exactly one job — turn a completed run into one stable JSON
 * document — and five constraints that follow from that:
 *
 *   1. One producer. `buildDoctorDocument` below is the definition of the document, and `renderJson` is the only
 *      thing that serialises it. The report model carries no serialiser on purpose: it describes an outcome, not a
 *      wire format, and putting the wire format there would make `core/application` responsible for a consumer
 *      contract. That makes this file the single definition, which is why it is asserted by a schema test rather
 *      than trusted.
 *
 *   2. One document, nothing else. No banner, no progress line, no trailing commentary. Anything printed alongside
 *      JSON breaks every consumer, including `| jq`. Human-facing text goes to stderr through the output port,
 *      never here.
 *
 *   3. Deterministic bytes. The projection is written as an ordered literal and `JSON.stringify` preserves
 *      insertion order for string keys, so two runs against an unchanged project diff cleanly and snapshot tests
 *      mean something.
 *
 *   4. No colour, ever — not even when stdout is a terminal and the user asked for pretty elsewhere. Machine
 *      output is not decorated.
 *
 *   5. Verdict first. The document answers "did this project pass" in one field, immediately after the schema
 *      version. Without it, every consumer has to know that readiness lives on the execute gate, and every
 *      consumer hard-codes that knowledge slightly differently.
 *
 * ## What is projected and what travels by reference
 *
 * Every field of the *envelope* — version, verdict, summary, each outcome, each finding — is written out key by
 * key. A spread would publish every field the model happens to gain, including ones never meant to leave the
 * process, and it would change the contract with no diff in this file. Listing them makes each addition a
 * decision somebody made.
 *
 * `assessment` is the one exception, and it is a deliberate one: it is a `core/application` contract with exactly
 * one definition, shared by every consumer that wants to read it, and re-projecting a nested tree of diagnosis,
 * requirements, gates and configuration would duplicate that contract in a second shape that would then have to be
 * kept in step. The obligation this creates is explicit: **any change to `ProjectAssessment` or `CheckSummary`
 * changes this document, and therefore bumps `DOCTOR_REPORT_SCHEMA_VERSION` in the same commit.**
 *
 * It does not write to stdout: the handler owns that, so the command can be tested by inspecting a string rather
 * than by capturing a stream.
 */
import {
  CheckStatus,
  type CheckFinding,
  type CheckOutcome,
  type CheckSummary,
  type DoctorReport,
} from "../../../core/application/checks.js";
import type {
  OperationReadiness,
  ProjectAssessment,
} from "../../../core/application/validation.js";

/**
 * The version of the document this module emits.
 *
 * A published contract without a version is a contract that can only ever change by breaking someone. Declared
 * here because this file is where the contract is defined; increment it when a consumer would have to change, and
 * add fields additively everywhere else.
 *
 * Adding a field is additive and keeps the version; changing what an existing field means, or changing the type of
 * one, does not.
 */
export const DOCTOR_REPORT_SCHEMA_VERSION = 1;

/**
 * Two-space indentation.
 *
 * A deliberate trade-off: compact JSON is smaller, but these documents are read inside CI logs and attached to bug
 * reports as often as they are parsed. Two spaces keep them reviewable, and the size difference is irrelevant for a
 * report of a few dozen outcomes.
 */
const INDENT = 2;

/** Any SGR sequence in machine output is a defect; this makes it detectable. */
// eslint-disable-next-line no-control-regex -- matching the escape character in order to reject it
const ANSI_PATTERN = /\u001B\[[0-9;]*m/;

/**
 * Everything the document publishes.
 *
 * Named rather than taken as four positional arguments, because a call site that mixes up `report` and
 * `assessment` would still type-check if their shapes happened to overlap, and the failure would be a document
 * nobody could read.
 */
export interface DoctorDocumentInput {
  /** How the report describes the run. Strict-free, so the document is identical under `--strict`. */
  readonly verdict: OperationReadiness;
  readonly assessment: ProjectAssessment;
  readonly report: DoctorReport;
  readonly summary: CheckSummary;
}

/**
 * The document, as plain data.
 *
 * Pure and ordered. Exported because a future consumer — a report writer, an evidence manifest — may want the
 * structure rather than the text, and because a schema test is easier to write against an object than against a
 * parse of a string.
 */
export function buildDoctorDocument(
  input: DoctorDocumentInput,
): DoctorDocument {
  return {
    schemaVersion: DOCTOR_REPORT_SCHEMA_VERSION,
    verdict: input.verdict,
    summary: projectSummary(input.summary),
    report: {
      outcomes: input.report.outcomes.map(projectOutcome),
    },
    // Travels by reference — see the module docblock for the obligation this creates.
    assessment: input.assessment,
  };
}

/**
 * Renders the document as JSON.
 *
 * Returns a string ending in exactly one newline, so the result is well-formed for shells and editors that expect a
 * terminated line. The handler tolerates a missing newline, so this contract can change without breaking the caller.
 */
export function renderJson(input: DoctorDocumentInput): string {
  const text = serialise(buildDoctorDocument(input));

  // Cheap invariant with a high payoff: if a future field is ever decorated, this fails loudly in tests instead of
  // producing a document that some consumers accept and others choke on.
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
 * `value` is `unknown` rather than the document type on purpose: that keeps `JSON.stringify`'s
 * `string | undefined` return type visible, so the emptiness check below is a real condition rather than one the
 * compiler knows is dead. A document that serialised to nothing would otherwise print the word "undefined" and
 * break every parser downstream.
 */
function stringifyOrThrow(value: unknown): string {
  const text = JSON.stringify(value, null, INDENT);

  if (typeof text !== "string")
    throw new Error("Doctor report serialised to no value.");

  return text;
}

/**
 * Projects the counts, field by field.
 *
 * Worth doing even though `CheckSummary` is a core contract: these are the numbers a dashboard totals and an alert
 * thresholds on, and naming them here means a new *bucket* is a deliberate addition to the published document
 * rather than something that appears because the summary type grew.
 */
function projectSummary(summary: CheckSummary): SerialisedSummary {
  return {
    total: summary.total,
    byStatus: {
      passed: summary.byStatus[CheckStatus.Passed],
      warned: summary.byStatus[CheckStatus.Warned],
      failed: summary.byStatus[CheckStatus.Failed],
      skipped: summary.byStatus[CheckStatus.Skipped],
    },
    bySeverity: {
      error: summary.bySeverity.error,
      warning: summary.bySeverity.warning,
      information: summary.bySeverity.information,
    },
    byCategory: summary.byCategory,
    blocking: summary.blocking,
  };
}

/**
 * Projects one outcome into the document's shape.
 *
 * Written key by key rather than by spreading the outcome, and that is the whole reason this function exists. A
 * spread would publish every field the model happens to gain, including ones that were never meant to leave the
 * process — and it would silently change the contract with no diff in this file.
 *
 * The two status families are kept apart rather than merged with optional fields, because a consumer should not
 * have to check `status` before trusting `reason`. A skipped outcome has a reason and no finding; a concluded one
 * has a finding and no reason. Publishing both members as optional would make both of them unreliable.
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
    // `finding` is optional only on a pass: a concluded outcome always has one. The absence is meaningful, so it is
    // published as an explicit `null` rather than omitted — a consumer can tell "nothing to report" from "this
    // document is from an older producer".
    finding:
      outcome.finding === undefined ? null : projectFinding(outcome.finding),
  };
}

/**
 * Projects one finding.
 *
 * Typed rather than `unknown`, which is the point: an outcome is projected field by field so the wire shape cannot
 * drift, and leaving its most-consumed member untyped undoes that for everything a consumer actually reads. The
 * optional members are emitted only when present, because `null` there would be indistinguishable from "absent",
 * and absent is what "no remedy was written" genuinely means.
 *
 * The values travel as they are. They have already been through the redaction layer upstream, and a machine
 * consumer parsing this document is exactly the audience that needs the evidence and the remedy in full.
 */
function projectFinding(finding: CheckFinding): SerialisedFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    explanation: finding.explanation,
    ...(finding.remediation === undefined
      ? {}
      : { remediation: finding.remediation }),
    ...(finding.path === undefined ? {} : { path: finding.path }),
  };
}

/** The document, as it appears on the wire. */
interface DoctorDocument {
  readonly schemaVersion: number;
  readonly verdict: string;
  readonly summary: SerialisedSummary;
  readonly report: { readonly outcomes: readonly SerialisedOutcome[] };
  readonly assessment: ProjectAssessment;
}

interface SerialisedSummary {
  readonly total: number;
  readonly byStatus: Readonly<
    Record<"passed" | "warned" | "failed" | "skipped", number>
  >;
  readonly bySeverity: Readonly<
    Record<"error" | "warning" | "information", number>
  >;
  readonly byCategory: Readonly<Record<string, number>>;
  readonly blocking: number;
}

/** One outcome, as it appears in the document. */
interface SerialisedOutcome {
  readonly check: string;
  readonly category: string;
  readonly status: string;
  readonly severity: string;
  readonly reason?: string;
  readonly explanation?: string;
  readonly finding?: SerialisedFinding | null;
}

/** One finding, as it appears in the document. */
interface SerialisedFinding {
  readonly code: string;
  readonly severity: string;
  readonly explanation: string;
  readonly remediation?: string;
  readonly path?: string;
}
