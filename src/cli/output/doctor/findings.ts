/**
 * Renders one diagnostic outcome for the terminal.
 *
 * A pure function over an outcome and a `Layout`: value in, lines out. No streams, no environment reads, no
 * decisions about ordering or grouping — the caller decides what to show and in what order; this file decides
 * what a single outcome looks like.
 *
 * Five rules it enforces on every outcome:
 *
 *   1. The status word is always printed. A reader piping to a file, a CI transcript or a colour-blind reviewer
 *      must be able to tell a failure from a warning without seeing colour.
 *
 *   2. A command is never wrapped. It is printed on its own line so it can be copied without selecting
 *      neighbouring text.
 *
 *   3. Output is bounded. A pathological finding — a hundred evidence keys, a five-thousand-character
 *      explanation — cannot flood a terminal; it is truncated with a pointer to `--format json`, which never
 *      truncates.
 *
 *   4. Nothing is invented. Every line printed comes from the outcome; the renderer adds labels and indentation,
 *      never claims.
 *
 *   5. Nothing is stringified blindly. `String(value)` on an `unknown` yields "[object Object]", so every branch
 *      below narrows to a primitive first.
 *
 * ## The model this renders, and the two translations it needs
 *
 * The catalogue speaks in lowercase outcomes (`passed`, `warned`, `failed`, `skipped`) over a three-level
 * severity, while the presentation layer has its own closed vocabularies. Both mappings are written out
 * explicitly below rather than cast away, because a cast here would silently render an outcome the table has no
 * row for.
 *
 * Note what does not exist in the model: there is no `error` status. A check that crashed is a defect in this
 * program, not a condition of a project, and it is handled where it happens — so the layout keeps its `ERROR` row
 * reserved rather than this renderer inventing a use for it.
 *
 * ## Where the types come from
 *
 * `cli/` may depend on `core/application` and `core/domain`; it may not import `diagnostics/**`. Everything used
 * here comes from `core/application/checks`, which is where the catalogue declares the shape a report is.
 */
import {
  CheckStatus,
  type CheckOutcome,
  type CheckSeverity,
} from "../../../core/application/checks.js";

import {
  COLUMNS,
  STATUS_PRESENTATION,
  padEnd,
  visibleWidth,
  type Layout,
  type PresentationStatus,
  type Tone,
} from "./layout.js";

/** Guard rails: enough for any real outcome, small enough to stay readable. */
const MAX_DETAIL_LINES = 24;
const MAX_EVIDENCE_ENTRIES = 6;
const MAX_EVIDENCE_VALUE_LENGTH = 80;
const MAX_EVIDENCE_ARRAY_ITEMS = 5;

// ---------------------------------------------------------------------------
// Model → presentation
// ---------------------------------------------------------------------------

/**
 * The model's four outcomes, in the presentation vocabulary.
 *
 * A `Record` over the union rather than a `switch`, so a fifth status fails to compile here instead of quietly
 * rendering as whatever the default happened to be. Written as computed keys on `CheckStatus` so the two cannot
 * drift by spelling.
 */
const PRESENTATION_STATUS: Readonly<Record<CheckStatus, PresentationStatus>> =
  Object.freeze({
    [CheckStatus.Passed]: "PASS",
    [CheckStatus.Warned]: "WARN",
    [CheckStatus.Failed]: "FAIL",
    [CheckStatus.Skipped]: "SKIP",
  });

/**
 * Tone per severity.
 *
 * Keyed by the lowercased value rather than by the union, because the catalogue's severity is a three-level
 * *impact* scale while the layout's palette is a five-level one — they are different vocabularies that happen to
 * share some words. An unmapped value renders plain rather than raising: a report must never fail to print
 * because one of its findings used a weight we had not met.
 */
const TONE_BY_SEVERITY: Readonly<Record<string, Tone>> = Object.freeze({
  error: "danger",
  warning: "warning",
  information: "muted",
  info: "muted",
});

/** The severity as its own word, uppercased for the column. Truthful: no mapping is invented. */
function severityLabel(severity: CheckSeverity): string {
  return severity.toUpperCase();
}

// ---------------------------------------------------------------------------
// The renderer
// ---------------------------------------------------------------------------

/**
 * Renders one outcome.
 *
 * Shape:
 *
 *   FAIL  WARNING      runtime.node-version  Node.js v18.19.0 is outside…
 *         QAT-H001 · Node.js 18.19.0 is older than the lowest version QAT supports.
 *         Evidence: detected=18.19.0, expected=>=20.11.0 <21
 *         Fix: install a supported Node.js release
 *         Run: nvm install 20 && nvm use 20
 *
 * Severity is omitted for `passed` and `skipped`: it describes how bad a problem is, and neither outcome is
 * reporting one. Per-outcome timing is deliberately absent too — the model does not carry it, and the summary
 * reports the run's total.
 */
export function renderOutcome(
  outcome: CheckOutcome,
  layout: Layout,
): readonly string[] {
  const presentation = PRESENTATION_STATUS[outcome.status];
  const statusEntry = STATUS_PRESENTATION[presentation];

  const symbol = layout.symbol(presentation);
  const statusLabel = layout.paint(
    padEnd(statusEntry.label, COLUMNS.status),
    statusEntry.tone,
  );

  const showSeverity =
    outcome.status !== CheckStatus.Passed &&
    outcome.status !== CheckStatus.Skipped;
  const severityCell = showSeverity
    ? padEnd(
        fit(severityLabel(outcome.severity), COLUMNS.severity),
        COLUMNS.severity,
      )
    : " ".repeat(COLUMNS.severity);
  const severityPaint =
    TONE_BY_SEVERITY[outcome.severity.toLowerCase()] ?? "plain";
  const severityCellLabel = showSeverity
    ? layout.paint(severityCell, severityPaint)
    : severityCell;

  // `fit` truncates: a dotted check identifier is up to twice the column's width, and `padEnd` alone would push
  // the message right rather than shortening the name.
  const idCell = padEnd(fit(outcome.check, COLUMNS.id), COLUMNS.id);

  // The prefix and the indentation for continuation lines are derived from the same column arithmetic, so a
  // wrapped message always lines up under the message column — including in the narrow layout, where the severity
  // column is dropped and the offset changes.
  const prefixParts = layout.table
    ? [symbol, statusLabel, severityCellLabel, idCell]
    : [symbol, statusLabel, idCell];
  const prefix = prefixParts.join(" ".repeat(COLUMNS.gap));
  const continuationIndent = " ".repeat(visibleWidth(prefix));

  const lines: string[] = [];

  // ---- Header: the message on the first line, wrapped to the message column --
  const messageLines = layout.wrap(messageOf(outcome));
  lines.push(`${prefix}${messageLines[0] ?? ""}`);

  for (const continuation of messageLines.slice(1)) {
    lines.push(`${continuationIndent}${continuation}`);
  }

  // ---- Detail block ---------------------------------------------------------
  const details: string[] = [];

  // In a narrow terminal the severity column does not fit in the table, so the fact moves here rather than
  // disappearing. Narrow terminals lose columns, never facts.
  if (!layout.table && showSeverity) {
    details.push(`Severity: ${severityLabel(outcome.severity)}`);
  }

  if (outcome.status === CheckStatus.Skipped) {
    // The model gives a skipped outcome both a reason and a sentence, and the sentence is the actionable part:
    // "skipped" on its own is the least useful word in a report.
    details.push(
      ...layout.wrap(skipSentence(outcome.reason, outcome.explanation)),
    );
  }

  const finding =
    outcome.status === CheckStatus.Skipped ? undefined : outcome.finding;
  if (finding !== undefined) {
    const detail = detailOf(finding);

    if (typeof detail.code === "string" && detail.code !== "") {
      details.push(...layout.wrap(`Code: ${detail.code}`));
    }

    const explanation = asString(detail.explanation);
    if (explanation !== undefined) details.push(...layout.wrap(explanation));

    const evidenceLines = renderEvidence(asEvidence(detail.evidence), layout);
    if (evidenceLines !== undefined) details.push(...evidenceLines);

    const remediation = asRemediation(detail.remediation);
    if (remediation !== undefined)
      details.push(...renderRemediation(remediation, layout));
  }

  // ---- Emit, bounded --------------------------------------------------------
  const bounded = details.slice(0, MAX_DETAIL_LINES);

  for (const detail of bounded) {
    lines.push(`${layout.indent}${detail}`);
  }

  if (details.length > bounded.length) {
    lines.push(
      `${layout.indent}${layout.paint("… output truncated — use --format json for the full outcome", "muted")}`,
    );
  }

  return lines;
}

/**
 * The line a reader sees first.
 *
 * A finding's message when there is one — including on a pass, where it is an observation worth printing — and a
 * plain statement otherwise. "No problem found" rather than an empty line, because a row with no text reads as a
 * rendering failure.
 *
 * The absent case is real and is not narrowed away: `CheckPassed.finding` is optional, so a passing outcome with
 * nothing to report has no finding at all. `detailOf` returns an empty detail for it, and the fallback below is the
 * sentence that renders.
 */
function messageOf(outcome: CheckOutcome): string {
  if (outcome.status === CheckStatus.Skipped) return "Not run.";

  return asString(detailOf(outcome.finding).message) ?? "No problem found.";
}
/**
 * The sentence for a skipped outcome.
 *
 * The model carries the reason as a value and the explanation as prose, so this joins them rather than writing a
 * second set of sentences: the catalogue's wording is the wording, and a renderer that rephrased it would give one
 * condition two descriptions.
 */
function skipSentence(reason: string, explanation: string): string {
  return reason === "precondition-failed"
    ? `Skipped — ${explanation}`
    : `Not run (${reason}) — ${explanation}`;
}

// ---------------------------------------------------------------------------
// Reading the finding's optional detail
// ---------------------------------------------------------------------------

/**
 * The optional members of a finding this renderer knows how to print.
 *
 * Every member is optional, so both a finding that carries them and one that does not are assignable to this shape.
 * That is what lets the adapter stay usable while the finding's own type is still settling.
 */
interface FindingDetail {
  readonly message?: unknown;
  readonly code?: unknown;
  readonly explanation?: unknown;
  readonly remediation?: unknown;
  readonly evidence?: unknown;
}

/**
 * Reads the optional members of a finding, from any value at all.
 *
 * Takes `unknown`, not `CheckFinding`, and the difference matters twice:
 *
 *   • a *passed* outcome's finding is optional, so the caller hands over `CheckFinding | undefined` and a narrower
 *     parameter would push an assertion into every call site;
 *   • `CheckFinding` is generic over its code set, so if one member of `DoctorDiagnosticCode` fails to resolve, the
 *     whole type is opaque and every member read on it is unsafe. Accepting `unknown` here means that costs a
 *     missing line rather than a broken report.
 *
 * No assertion appears below, deliberately. Once `unknown` is narrowed to a non-null `object`, an interface whose
 * members are all optional accepts it as written — so `as FindingDetail` would be an annotation pretending to be a
 * conversion, and the compiler is right to reject it. The annotated local says what is meant: this value is being
 * *read as* a detail, not converted into one. If the assignment ever fails, the shape really has changed and the
 * error should say so rather than being silenced.
 */
function detailOf(finding: unknown): FindingDetail {
  if (typeof finding !== "object" || finding === null) return {};

  const detail: FindingDetail = finding;
  return detail;
}

/** A remediation, as this renderer prints it. Structural, so no import decides what it may contain. */
interface Remediation {
  readonly summary: string;
  readonly steps?: readonly string[];
  readonly command?: string;
  readonly documentation?: string;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/**
 * Narrows an unknown value to a remediation.
 *
 * Written as a predicate rather than a cast so a finding carrying some other shape is simply not printed, instead
 * of producing "undefined" lines in the middle of a report. The `summary` check is the whole test: a remediation
 * without one has nothing to say first, and every other member is optional by definition.
 */
function asRemediation(value: unknown): Remediation | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  if (
    !("summary" in value) ||
    typeof value.summary !== "string" ||
    value.summary.trim() === ""
  ) {
    return undefined;
  }

  return value as Remediation;
}

function asEvidence(
  value: unknown,
): Readonly<Record<string, unknown>> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return undefined;

  return value as Readonly<Record<string, unknown>>;
}

// ---------------------------------------------------------------------------
// Remediation
// ---------------------------------------------------------------------------

/**
 * Renders the fix instructions.
 *
 * Order matters: a one-line summary of *what to do*, the steps, the single command that does it, and where to read
 * more. The command is emitted verbatim and unpainted on its own line — wrapping or colouring it is how copy-paste
 * breaks, and copy-paste is the entire point of printing it.
 */
export function renderRemediation(
  remediation: Remediation,
  layout: Layout,
): readonly string[] {
  const lines: string[] = [];

  const [first, ...rest] = layout.wrap(`Fix: ${remediation.summary}`);
  lines.push(layout.paint(first ?? "Fix:", "info"));
  lines.push(...rest);

  for (const step of remediation.steps ?? []) {
    const [stepFirst, ...stepRest] = layout.wrap(step);
    if (stepFirst !== undefined) lines.push(`- ${stepFirst}`);
    for (const continuation of stepRest) lines.push(`  ${continuation}`);
  }

  if (remediation.command !== undefined && remediation.command.trim() !== "") {
    // Deliberately unwrapped: a command split across lines cannot be pasted.
    lines.push(`Run: ${remediation.command}`);
  }

  if (
    remediation.documentation !== undefined &&
    remediation.documentation.trim() !== ""
  ) {
    lines.push(`Docs: ${remediation.documentation}`);
  }

  return lines;
}

// ---------------------------------------------------------------------------
// Evidence
// ---------------------------------------------------------------------------

/**
 * Renders evidence as one compact block.
 *
 * Evidence has already been sanitised upstream — credential-shaped keys dropped, values redacted — so this
 * function only has to be *bounded* and *legible*: a short list of `key=value` pairs, arrays joined with commas,
 * anything unusual reduced to its type. It never prints an object's contents: nested objects in evidence are a
 * modelling mistake, not something to dump into a terminal.
 */
export function renderEvidence(
  evidence: Readonly<Record<string, unknown>> | undefined,
  layout: Layout,
): readonly string[] | undefined {
  if (evidence === undefined) return undefined;

  const entries = Object.entries(evidence).filter(
    ([, value]) => value !== null && value !== undefined,
  );
  if (entries.length === 0) return undefined;

  const rendered = entries
    .slice(0, MAX_EVIDENCE_ENTRIES)
    .map(([key, value]) => `${key}=${summariseValue(value)}`);

  const suffix =
    entries.length > MAX_EVIDENCE_ENTRIES
      ? ` (+${entries.length - MAX_EVIDENCE_ENTRIES} more)`
      : "";

  return layout.wrap(`Evidence: ${rendered.join(", ")}${suffix}`);
}

/**
 * Reduces any evidence value to a short, single-line string.
 *
 * Every branch narrows to a primitive before converting. `String(value)` on an `unknown` is the defect the
 * no-base-to-string rule exists to prevent: it silently produces "[object Object]", which tells a reader nothing
 * about the evidence they are looking at.
 */
function summariseValue(value: unknown): string {
  if (typeof value === "string") return truncate(value);
  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }
  if (value === null) return "null";
  if (Array.isArray(value)) return summariseArray(value);
  if (typeof value === "object") return "[object]";

  return typeof value;
}

/**
 * Renders an array of evidence values.
 *
 * Receives `readonly unknown[]` rather than the `any[]` that `Array.isArray` narrows to, so the element type is
 * `unknown` inside and no unsafe call can slip through the map.
 */
function summariseArray(items: readonly unknown[]): string {
  const shown = items.slice(0, MAX_EVIDENCE_ARRAY_ITEMS).map(summariseValue);
  const suffix =
    items.length > MAX_EVIDENCE_ARRAY_ITEMS
      ? `, +${items.length - MAX_EVIDENCE_ARRAY_ITEMS}`
      : "";

  return `[${shown.join(", ")}${suffix}]`;
}

// ---------------------------------------------------------------------------
// Text helpers
// ---------------------------------------------------------------------------

/** Truncates to a column width, because a dotted identifier is often wider than its column. */
function fit(text: string, width: number): string {
  return text.length <= width
    ? text
    : `${text.slice(0, Math.max(1, width - 1))}…`;
}

function truncate(text: string): string {
  return text.length <= MAX_EVIDENCE_VALUE_LENGTH
    ? text
    : `${text.slice(0, MAX_EVIDENCE_VALUE_LENGTH - 1)}…`;
}

// ---------------------------------------------------------------------------
// Duration
// ---------------------------------------------------------------------------

/**
 * Formats a duration for humans.
 *
 * Sub-second findings are the norm and are the ones people compare, so they keep millisecond precision; long ones
 * drop to a single decimal second. Integers throughout — a duration rendered as `0.30000000000000004s` erodes
 * trust in every other number on screen.
 *
 * The outcome model carries no per-check timing, so this lives here for the summary renderer, which does.
 */
export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "—";
  if (durationMs < 1_000) return `${Math.round(durationMs)}ms`;

  return `${(durationMs / 1_000).toFixed(1)}s`;
}
