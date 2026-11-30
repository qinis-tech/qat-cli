/**
 * Deterministic serialisation for diagnostic results and reports.
 *
 * Two runs against an unchanged project must produce byte-identical JSON. That
 * is not a nicety: snapshot tests are worthless without it, diffing two reports
 * to see what regressed is guesswork without it, and storing a report per run
 * becomes noise instead of history.
 *
 * Three rules make it deterministic, and all three are visible below:
 *
 *   1. EXPLICIT PROJECTION — every field is written out in a fixed order. No
 *      spreads, so the output cannot inherit insertion order from whoever built
 *      the object, and a stray property cannot ride along into a published
 *      document.
 *
 *   2. CONTRACTED ORDERING — results are emitted by category, then checkId, so
 *      concurrently running checks cannot make the output depend on which
 *      promise settled first.
 *
 *   3. THE POST ROOM RUNS AGAIN — evidence, metadata and free text are
 *      re-sanitised on the way out. Results that came from disk, a queue or a
 *      hand-edited file never passed through the factories, and this is the last
 *      exit before publication.
 *
 * The projection is built by assigning into a `Record<string, JsonValue>` rather
 * than by spreading, which is what keeps property order the author's choice
 * instead of the caller's. Assignments into that record use bracket notation
 * because the project enables `noPropertyAccessFromIndexSignature`; do not
 * "tidy" them back to dot access — it does not compile.
 *
 * This module produces bytes; it never writes them. Where a report lands —
 * stdout, an evidence directory, a database column — is the caller's decision,
 * and keeping that decision out of here is what lets the doctor stay read-only.
 */

import type {
  DoctorReport,
  DoctorResult,
  DoctorSummary,
  JsonValue,
  Remediation,
  SkipReason,
} from "./contracts.js";
import { redactText, sanitiseEvidence, sanitiseMetadata } from "./sanitise.js";
import { orderResults, summarise } from "./summarise.js";

/* -------------------------------------------------------------------------- */
/* Options                                                                    */
/* -------------------------------------------------------------------------- */

export interface SerialiseOptions {
  /**
   * Pretty-print for files and human review; compact for stdout, pipes and
   * single-line log records.
   */
  readonly pretty?: boolean;
}

/** Two spaces: the diff-friendliest width, and what our fixtures and docs use. */
const INDENT = 2;

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/** A report as plain JSON data, in a stable field and result order. */
export function toSerialisableReport(
  report: DoctorReport,
): Readonly<Record<string, JsonValue>> {
  return Object.freeze({
    schemaVersion: report.schemaVersion,
    sessionId: report.sessionId,
    qatVersion: report.qatVersion,
    startedAt: report.startedAt,
    finishedAt: report.finishedAt,
    durationMs: report.durationMs,
    results: Object.freeze(
      orderResults(report.results).map(toSerialisableResult),
    ),
    summary: toSerialisableSummary(report.summary),
    outcome: report.outcome,
  });
}

/** A single result as plain JSON data. */
export function toSerialisableResult(
  result: DoctorResult,
): Readonly<Record<string, JsonValue>> {
  const output: Record<string, JsonValue> = {
    // Identity first: someone scanning a JSON file should see what the finding is
    // about before how bad it is.
    checkId: result.checkId,
    checkName: redactText(result.checkName),
    category: result.category,

    status: result.status,
    severity: result.severity,
    blocking: result.blocking,

    message: redactText(result.message),
  };

  // Optional fields are OMITTED, never emitted as null. `"evidence": null` would
  // assert "there was no evidence", which is a different claim from "the field is
  // absent" — and the difference matters to a consumer deciding whether a failure
  // showed its working.
  if (result.explanation !== undefined)
    output["explanation"] = redactText(result.explanation);
  if (result.evidence !== undefined)
    output["evidence"] = sanitiseEvidence(result.evidence);
  if (result.remediation !== undefined) {
    output["remediation"] = toSerialisableRemediation(result.remediation);
  }
  if (result.skip !== undefined)
    output["skip"] = toSerialisableSkip(result.skip);

  output["durationMs"] = result.durationMs;
  output["executedAt"] = result.executedAt;
  output["schemaVersion"] = result.schemaVersion;

  if (result.metadata !== undefined)
    output["metadata"] = sanitiseMetadata(result.metadata);

  return Object.freeze(output);
}

/**
 * The summary, with buckets written in the contract's order rather than whatever
 * order the object happens to hold.
 *
 * The buckets are spelled out literally so that adding a status is a compile
 * error here rather than a silently missing bucket in every published report.
 */
export function toSerialisableSummary(
  summary: DoctorSummary,
): Readonly<Record<string, JsonValue>> {
  return Object.freeze({
    total: summary.total,
    byStatus: Object.freeze({
      PASS: summary.byStatus.PASS,
      WARN: summary.byStatus.WARN,
      FAIL: summary.byStatus.FAIL,
      SKIP: summary.byStatus.SKIP,
      ERROR: summary.byStatus.ERROR,
    }),
    bySeverity: Object.freeze({
      CRITICAL: summary.bySeverity.CRITICAL,
      HIGH: summary.bySeverity.HIGH,
      MEDIUM: summary.bySeverity.MEDIUM,
      LOW: summary.bySeverity.LOW,
      INFO: summary.bySeverity.INFO,
    }),
    blocking: summary.blocking,
  });
}

/**
 * Serialises a report to a JSON string.
 *
 * `pretty` appends a trailing newline so a written file behaves like a text file
 * — otherwise every diff reports "\ No newline at end of file" and reviewers learn
 * to ignore a warning that is actually useful elsewhere.
 */
export function serialise(
  report: DoctorReport,
  options: SerialiseOptions = {},
): string {
  const body = JSON.stringify(
    toSerialisableReport(report),
    null,
    options.pretty === true ? INDENT : undefined,
  );

  return options.pretty === true ? `${body}\n` : body;
}

/**
 * UTF-8 size of a serialised document.
 *
 * Exposed so a caller can refuse to print an absurd payload rather than
 * discovering it later in a log aggregator. Uses `TextEncoder` rather than
 * `Buffer` so this module stays platform-neutral: the result model is data, and
 * nothing in it should assume Node is the only consumer.
 */
export function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/* -------------------------------------------------------------------------- */
/* Nested models                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Skip reasons are projected per `kind`.
 *
 * Flattening the union by hand keeps the output tidy — `{"kind":"disabled","by":"…"}`
 * instead of three nulls and one value — and keeps the published shape honest: a
 * consumer can branch on `kind` and find only the fields that belong to it.
 */
function toSerialisableSkip(
  skip: SkipReason,
): Readonly<Record<string, JsonValue>> {
  switch (skip.kind) {
    case "prerequisite-failed":
      return Object.freeze({
        kind: skip.kind,
        prerequisite: skip.prerequisite,
      });
    case "not-applicable":
    case "unable-to-evaluate":
      return Object.freeze({
        kind: skip.kind,
        reason: redactText(skip.reason),
      });
    case "filtered":
    case "disabled":
      return Object.freeze({ kind: skip.kind, by: redactText(skip.by) });
  }
}

function toSerialisableRemediation(
  remediation: Remediation,
): Readonly<Record<string, JsonValue>> {
  // Bracket assignments for the same reason as in `toSerialisableResult`: the
  // target is an index signature, and dot access on one does not compile here.
  const output: Record<string, JsonValue> = {
    summary: redactText(remediation.summary),
  };

  if (remediation.steps !== undefined) {
    output["steps"] = Object.freeze(remediation.steps.map(redactText));
  }
  if (remediation.command !== undefined) {
    output["command"] = redactText(remediation.command);
  }
  if (remediation.documentation !== undefined) {
    // Documentation links are ours, but they can carry a query string; the
    // redactor is cheap and this is the exit.
    output["documentation"] = redactText(remediation.documentation);
  }

  return Object.freeze(output);
}

/* -------------------------------------------------------------------------- */
/* Report assembly                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Normalises a report before publication: results ordered, summary recomputed.
 *
 * Used where a report is assembled from findings gathered over time. The summary is
 * recalculated rather than trusted, so a caller cannot publish a document whose
 * counts disagree with its own results — the failure mode that makes a stored
 * report quietly useless.
 *
 * This lives here rather than in `summarise.ts` because it is about *emitting*, not
 * about counting; the counting itself remains the single call to `summarise`.
 */
export function normaliseReport(report: DoctorReport): DoctorReport {
  return Object.freeze({
    ...report,
    results: orderResults(report.results),
    summary: summarise(report.results),
  });
}
