/**
 * Renders the summary block at the end of a doctor run.
 *
 * A pure function over the completed counts and the run's verdict: totals, the outcome, and — where the numbers alone
 * would mislead — one honest sentence explaining what they mean.
 *
 * Two rules shape everything here:
 *
 *   1. The summary is a rendering of `CheckSummary`, never a recount. The counts are produced once, by the aggregation
 *      step, from the outcomes it was given; re-deriving them here would give the terminal a second opinion that can
 *      disagree with the JSON. That is also why this function takes the counts as an argument rather than the report: the
 *      report does not carry them, and inventing them would be exactly the second opinion the rule forbids.
 *
 *   2. The verdict is never a bare number, and it is never inferred. "blocked" without "because three findings block" is
 *      a status update, not a diagnosis. The verdict word comes in as an argument — the same word the JSON publishes —
 *      so the terminal and the machine document cannot disagree about the run. The counts then explain it.
 *
 * ## One name, one renderer
 *
 * This function used to be called `renderOutcome`, which collided with the function in `findings.ts` that renders one
 * catalogue `CheckOutcome`. They are different things — one renders a run's verdict, the other one check's result — and a
 * shared word for two concepts is how a caller ends up at the wrong one. The name now matches the barrel's.
 *
 * ## Every sentence here is checked against the counts that trigger it
 *
 * The caveat at the bottom of this file is the one that matters: it tells a reader their project was not examined. A
 * sentence that says "every check was skipped" must only ever print when every check was skipped, and the same standard
 * applies to "nothing is blocking" and to "healthy". Each is therefore derived from a condition that is exactly as strong
 * as the claim, not from a condition that merely correlates with it.
 */
import {
  CheckStatus,
  type CheckSummary,
} from "../../../core/application/checks.js";
import { OperationReadiness } from "../../../core/application/validation.js";

import { formatDuration } from "./findings.js";
import type { Layout, Tone } from "./layout.js";

/** Separator between summary segments; a middle dot reads better than a comma. */
const SEPARATOR = " · ";
const SEPARATOR_LENGTH = SEPARATOR.length;

/**
 * The command name, as a code span.
 *
 * A constant rather than an inline literal because it is printed inside a template literal, and the previous version
 * escaped the nested backticks by hand — `re-run \`qat doctor\`.` — which is one character away from an unbalanced
 * template and reads as punctuation soup in review. A value cannot be half-escaped.
 */
const DOCTOR_COMMAND = "`qat doctor`";

/**
 * Everything the summary needs, and nothing more.
 *
 * `verdict` is what the report says about the project, and it is deliberately strict-free: the terminal must read the
 * same under `--strict` as without it, because strictness moves the status and not the words.
 *
 * `blocked` is whether *this run* stops the caller — the same question `blocksRun` answers, strict already applied by the
 * caller. Passing it separately rather than deriving it is what keeps a policy flag out of a renderer: the caller knows
 * whether it asked for warnings to fail the build, and this file must not guess.
 *
 * `durationMs` is absent from the model on purpose (an outcome is not timed), so it is supplied by whoever measured the
 * run and merely printed.
 */
export interface SummaryInput {
  readonly summary: CheckSummary;
  readonly verdict: OperationReadiness;
  readonly blocked: boolean;
  readonly durationMs?: number;
}

/**
 * Display order and wording for the status buckets.
 *
 * Outcomes come first and passes last, because a summary is read to find out what is wrong.
 *
 * Each bucket owns its **whole segment**, including the counting rule, and that is the fix for two defects that used to
 * live here:
 *
 *   • the renderer printed `${count} ${plural(count, noun)}` while `plural` already printed the count, producing
 *     `2 2 passed`;
 *   • `failed`, `warned`, `skipped` and `passed` are past participles describing outcomes, so they never take a plural —
 *     `2 failed`, never `2 faileds`. The old rule tested for a trailing `s` and `passed` ends in `d`, so it produced
 *     `2 passeds`.
 *
 * `warning` *is* a noun and does pluralise, which is the sign that one rule could not serve all four: the rule belongs
 * to the segment, not to a helper shared across segments.
 *
 * There is no `error` bucket because the catalogue has no such outcome: a check that crashes is a defect in this program
 * and is reported where it happens, not counted here as a project problem.
 */
const BUCKETS: readonly {
  readonly status: CheckStatus;
  readonly tone: Tone;
  readonly label: (count: number) => string;
}[] = [
  {
    status: CheckStatus.Failed,
    tone: "danger",
    label: (count) => `${count} failed`,
  },
  {
    status: CheckStatus.Warned,
    tone: "warning",
    label: (count) => plural(count, "warning"),
  },
  {
    status: CheckStatus.Skipped,
    tone: "muted",
    label: (count) => `${count} skipped`,
  },
  {
    status: CheckStatus.Passed,
    tone: "success",
    label: (count) => `${count} passed`,
  },
];

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Renders the complete summary block for a finished run.
 *
 * Returns lines without leading or trailing blank lines; the report renderer owns the spacing around blocks, so this
 * function composes predictably.
 */
export function renderSummary(
  input: SummaryInput,
  layout: Layout,
): readonly string[] {
  const lines: string[] = [];

  lines.push(...renderTotals(input.summary, layout, input.durationMs));
  lines.push("");
  lines.push(...renderVerdict(input, layout));

  const caveat = renderNothingVerifiedNote(input.summary, layout);
  if (caveat !== undefined) lines.push(...caveat);

  return lines;
}

// ---------------------------------------------------------------------------
// Totals
// ---------------------------------------------------------------------------

/**
 * Renders the counts line: total, every non-zero bucket, and the wall-clock duration when one was measured.
 *
 * Zero buckets are omitted — a healthy project should read as one calm line, not as a table of things that did not
 * happen. Nothing is hidden by this: a bucket with a count is always shown, and the total is always shown.
 *
 * The skipped bucket counts every skip, whatever its cause — the verdict and, where it applies, the caveat below
 * distinguish "does not apply to this project" from "nobody gathered the evidence". Splitting that count here would need a
 * gap figure the summary does not yet carry; if `CheckSummary` gains one, it belongs on this line, beside the count it
 * refines rather than instead of it.
 */
export function renderTotals(
  summary: CheckSummary,
  layout: Layout,
  durationMs?: number,
): readonly string[] {
  if (summary.total === 0) {
    return [
      layout.paint("No checks matched the selected categories.", "warning"),
    ];
  }

  const total = plural(summary.total, "check");
  const segments: Segment[] = [{ plain: total, painted: total }];

  for (const bucket of BUCKETS) {
    const count = summary.byStatus[bucket.status];
    if (count === 0) continue;

    // The label is the whole segment: it decides both the number and the wording, so neither can be applied twice.
    const plain = bucket.label(count);
    segments.push({ plain, painted: layout.paint(plain, bucket.tone) });
  }

  if (durationMs !== undefined) {
    const duration = formatDuration(durationMs);
    segments.push({
      plain: duration,
      painted: layout.paint(duration, "muted"),
    });
  }

  return packSegments(segments, layout.width);
}

/**
 * One segment of a summary line, in both plain and painted form.
 *
 * The pair exists because widths must be measured on plain text — painting first and then measuring counts escape bytes
 * and produces ragged wrapping on exactly the lines that contain colour.
 */
interface Segment {
  readonly plain: string;
  readonly painted: string;
}

/** Greedy line packing that never leaves a separator at the start of a line. */
function packSegments(
  segments: readonly Segment[],
  width: number,
): readonly string[] {
  const lines: string[] = [];
  let plain = "";
  let painted = "";

  for (const segment of segments) {
    if (plain === "") {
      plain = segment.plain;
      painted = segment.painted;
      continue;
    }

    if (plain.length + SEPARATOR_LENGTH + segment.plain.length <= width) {
      plain += SEPARATOR + segment.plain;
      painted += SEPARATOR + segment.painted;
      continue;
    }

    lines.push(painted);
    plain = segment.plain;
    painted = segment.painted;
  }

  if (plain !== "") lines.push(painted);

  return lines;
}

// ---------------------------------------------------------------------------
// Verdict
// ---------------------------------------------------------------------------

/**
 * Renders the verdict and its cause.
 *
 * Five cases, and they read differently because they *are* different situations:
 *
 *   blocked by failures      something must be fixed before the project can run;
 *   blocked by --strict      nothing failed, but the caller asked for warnings to fail the build — saying so avoids the
 *                            "but it was only a warning" confusion;
 *   warnings, not strict     usable now, and how to make it strict if they want to;
 *   not fully evaluated      nothing is blocking and no warning was raised, yet the verdict is not `ready` — which can
 *                            only mean some checks could not establish anything;
 *   ready                    nothing to do.
 *
 * That fourth case is why the verdict arrives as an argument. It used to be inferred from the counts alone, and the
 * inference was wrong: a run with three passes and a dozen checks that could not be evaluated printed `healthy` while the
 * published verdict said `ready-with-warnings`. The counts cannot tell a check that did not apply from a check nobody
 * gathered evidence for; the verdict can.
 *
 * The strict case stays derived — `blocked` with no blocking finding and warnings present — because that combination has
 * exactly one explanation, and giving the renderer a policy flag to reach the same conclusion would put the decision in
 * two places.
 *
 * `verdict` is compared against `OperationReadiness.Ready` rather than the string `"ready"`: the enum is the vocabulary,
 * and a literal keeps compiling after a member is renamed while quietly taking the wrong branch.
 */
export function renderVerdict(
  input: SummaryInput,
  layout: Layout,
): readonly string[] {
  const { summary, verdict, blocked } = input;
  const warned = summary.byStatus[CheckStatus.Warned];

  if (blocked) {
    const reason =
      summary.blocking > 0
        ? `${plural(summary.blocking, "blocking finding")}. Fix the failures above, then re-run ${DOCTOR_COMMAND}.`
        : warned > 0
          ? "warnings are treated as blocking because --strict is enabled."
          : // Reachable only if the caller blocked a run with nothing to block on. Rather than invent a cause, say
            // what is true: the outcome and the findings disagree, which is a defect worth reporting.
            "the run was stopped, but nothing in the findings explains why.";

    return wrapWithLabel("✖ Outcome: blocked", "danger", reason, layout);
  }

  if (verdict === OperationReadiness.Ready) {
    return [layout.paint("✔ Outcome: healthy", "success")];
  }

  if (warned > 0) {
    return wrapWithLabel(
      "⚠ Outcome: warnings",
      "warning",
      "nothing is blocking. Re-run with --strict to fail on warnings in CI.",
      layout,
    );
  }

  return wrapWithLabel(
    "⚠ Outcome: not fully evaluated",
    "warning",
    "nothing is blocking, and no warning was raised, but some checks could not establish anything — so this is not a clean run. See the skipped checks above.",
    layout,
  );
}

/**
 * Renders a label followed by its explanation.
 *
 * The two are joined with an em dash rather than a space. `Outcome: blocked 1 blocking finding.` reads as one broken
 * clause: the verdict and its cause are two statements, and only a reader who already knows the model can tell where the
 * first ends. The continuation indent accounts for the three characters of the separator, so wrapped lines align under
 * the text rather than under the dash.
 */
function wrapWithLabel(
  label: string,
  tone: Tone,
  detail: string,
  layout: Layout,
): readonly string[] {
  const paintedLabel = layout.paint(label, tone);
  const wrapped = layout.wrap(detail);

  if (wrapped.length === 0) return [paintedLabel];

  const [first, ...rest] = wrapped;
  const indent = " ".repeat(label.length + 3);

  return [
    `${paintedLabel} — ${first ?? ""}`,
    ...rest.map((line) => `${indent}${line}`),
  ];
}

// ---------------------------------------------------------------------------
// The caveat that matters most
// ---------------------------------------------------------------------------

/**
 * Notes when a run that is not blocking still means "we verified nothing".
 *
 * A run where every check was skipped is technically not blocking, and reporting it as plainly healthy would be the most
 * damaging thing this command could do: it would tell someone their project is fine when in fact nobody looked. The
 * caveat states the fact and the likely cause in one sentence.
 *
 * Emitted only when the sentence it prints is literally true: **every** check in the run was skipped, i.e.
 * `skipped === total`. An earlier version tested `passed === 0 && skipped > 0`, which fired on a run that had warned — a
 * warning is a check that ran and found something, so that run verified quite a lot and the note called it nothing. Since
 * `total` is the sum of the four buckets, `skipped === total` is equivalent to all three other buckets being zero, and it
 * cannot be true of an empty run without the explicit guard below.
 *
 * This is also why the note is rendered from the counts rather than from the verdict: the verdict says whether the run can
 * proceed, and this says whether it established anything.
 */
export function renderNothingVerifiedNote(
  summary: CheckSummary,
  layout: Layout,
): readonly string[] | undefined {
  if (summary.total === 0) return undefined;
  if (summary.byStatus[CheckStatus.Skipped] < summary.total) return undefined;

  return [
    "",
    ...layout
      .wrap(
        "Note: nothing was verified — every check was skipped. Check the prerequisites listed above, or run without --category to widen the selection.",
      )
      .map((line) => layout.paint(line, "warning")),
  ];
}

// ---------------------------------------------------------------------------
// Wording
// ---------------------------------------------------------------------------

/**
 * Pluralises a count and a noun that pluralises.
 *
 * Only called with nouns that take a plural — `check`, `blocking finding` and `warning`. The buckets above deliberately
 * do not use it for the three participles, because `passed` and its siblings never pluralise; routing them through a
 * helper that appends an `s` is what produced `2 passeds`.
 *
 * The trailing `s` guard is a safety net rather than a rule: without it, a noun already ending in `s` would gain a
 * second one. It cannot tell a pluralisable word from a participle, which is precisely why the participles no longer come
 * through here.
 */
function plural(count: number, noun: string): string {
  if (count === 1) return `1 ${noun}`;

  return noun.endsWith("s") ? `${count} ${noun}` : `${count} ${noun}s`;
}
