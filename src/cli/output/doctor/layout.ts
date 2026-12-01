/**
 * Presentation policy for `qat doctor`.
 *
 * This module answers three questions once, so the renderers never answer them differently:
 *
 *   • how wide is anything, and what does a narrow terminal lose?
 *   • what does a status look like, and what does a severity look like?
 *   • when is colour allowed at all?
 *
 * Three rules it enforces on behalf of every renderer:
 *
 *   1. Decoration never carries information. The status word is always printed; colour and symbols are additional,
 *      never the only channel. Piped logs, CI transcripts and colour-blind readers all need the word.
 *
 *   2. Wrap first, then paint. Measuring a string that contains ANSI escapes is how layouts end up ragged; here,
 *      text is wrapped while plain and colour is applied to whole lines afterwards.
 *
 *   3. Narrow terminals lose columns, never facts. Below a threshold the severity column moves onto the detail
 *      line instead of disappearing.
 *
 * Pure module: no streams, no `process`, no timers — and no imports at all.
 *
 * ## One authority for the colour decision
 *
 * `resolveColourPreference` below is called by the stream layer, which is the only part of the program that knows
 * whether stdout is a terminal and what the environment says. `createLayout` receives the *answer* and applies it.
 * A second re-derivation inside `createLayout` would need a second copy of the environment to be worth anything, and
 * two copies of that decision is how an escape sequence ends up in a pipe somebody is parsing.
 */

// ---------------------------------------------------------------------------
// Tones and capability
// ---------------------------------------------------------------------------

/**
 * A semantic tone rather than a colour name.
 *
 * Renderers say "this is a danger line"; the layout decides what that means on this terminal — and nothing at all
 * when colour is off. That is what keeps a renderer correct in a pipe without a single conditional about terminals.
 */
export type Tone =
  "danger" | "warning" | "success" | "info" | "muted" | "plain";

/** SGR sequences. Kept private: callers use tones, never escape codes. */
const SGR: Readonly<Record<Exclude<Tone, "plain">, string>> = Object.freeze({
  danger: "\u001B[31m",
  warning: "\u001B[33m",
  success: "\u001B[32m",
  info: "\u001B[36m",
  muted: "\u001B[2m",
});

const RESET = "\u001B[0m";

/** Matches SGR sequences, for width measurement and assertion in tests. */
// eslint-disable-next-line no-control-regex -- matching the escape character in order to strip it
const ANSI_PATTERN = /\u001B\[[0-9;]*m/g;

/**
 * Decides whether colour may be used.
 *
 * Precedence is fixed and documented because getting it wrong is invisible until someone's log parser chokes:
 *   1. an explicit `--no-color` always wins;
 *   2. `NO_COLOR` (any non-empty value) disables it — a widely honoured convention;
 *   3. `FORCE_COLOR` enables it even off a TTY, for tools that capture output;
 *   4. otherwise colour requires a real terminal.
 *
 * The default when nothing is known is "no colour": the safe answer, because escape codes in a pipe are a defect and
 * missing colour in a terminal is a preference.
 */
export function resolveColourPreference(input: {
  readonly isTTY: boolean;
  readonly noColourFlag?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}): boolean {
  const env = input.env ?? {};

  if (input.noColourFlag === true) return false;
  if ((env["NO_COLOR"] ?? "") !== "") return false;
  if ((env["FORCE_COLOR"] ?? "") !== "" && env["FORCE_COLOR"] !== "0")
    return true;
  if (env["TERM"] === "dumb") return false;

  return input.isTTY;
}

// ---------------------------------------------------------------------------
// Presentation tables
// ---------------------------------------------------------------------------

/**
 * The presentation statuses, in the order outcomes are grouped for a human.
 *
 * A presentation vocabulary, not the catalogue's: the model's outcomes are `passed`, `warned`, `failed` and
 * `skipped`, and `findings.ts` maps them onto these keys. `ERROR` is reserved rather than produced — the catalogue
 * has no such outcome, because a check that crashes is a defect in this program and is handled where it happens.
 * Keeping the row means the day a fifth status arrives, it has somewhere to render.
 */
export const STATUS_PRESENTATION = Object.freeze({
  FAIL: {
    label: "FAIL",
    symbol: "✖",
    asciiSymbol: "x",
    tone: "danger",
    order: 0,
  },
  ERROR: {
    label: "ERROR",
    symbol: "✖",
    asciiSymbol: "x",
    tone: "danger",
    order: 1,
  },
  WARN: {
    label: "WARN",
    symbol: "⚠",
    asciiSymbol: "!",
    tone: "warning",
    order: 2,
  },
  PASS: {
    label: "PASS",
    symbol: "✔",
    asciiSymbol: "+",
    tone: "success",
    order: 3,
  },
  SKIP: {
    label: "SKIP",
    symbol: "–",
    asciiSymbol: "-",
    tone: "muted",
    order: 4,
  },
} as const satisfies Record<string, unknown>);

export type PresentationStatus = keyof typeof STATUS_PRESENTATION;

/**
 * The tone scale, ordered by urgency.
 *
 * A palette and an ordering, not the catalogue's severity vocabulary — the model's `CheckSeverity` is a three-level
 * impact scale, and `findings.ts` maps it onto a tone directly. `tone` here is deliberately quieter than the status
 * tone: severity colours a label, it does not shout over the outcome it belongs to. A red MEDIUM beside a red FAIL
 * would suggest they are equally urgent.
 */
export const SEVERITY_PRESENTATION = Object.freeze({
  CRITICAL: { order: 0, tone: "danger" },
  HIGH: { order: 1, tone: "danger" },
  MEDIUM: { order: 2, tone: "warning" },
  LOW: { order: 3, tone: "warning" },
  INFO: { order: 4, tone: "muted" },
} as const satisfies Record<string, unknown>);

export type PresentationSeverity = keyof typeof SEVERITY_PRESENTATION;

// ---------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------

/** Below this, the table layout degrades to stacked detail lines. */
const MIN_TABLE_WIDTH = 60;
/** Above this, lines get harder to read; long-form prose is not what this is. */
const MAX_CONTENT_WIDTH = 120;
/** Assumed width when the terminal does not report one. */
const FALLBACK_WIDTH = 100;
/** Never render narrower than this, whatever the terminal claims. */
const MIN_CONTENT_WIDTH = 40;

const INDENT = "      "; // detail lines sit under the message column
const SYMBOL_WIDTH = 1;
const GAP = 2;
const STATUS_WIDTH = 5; // "ERROR"
/**
 * Eleven, for "INFORMATION".
 *
 * Sized from the catalogue's severity vocabulary rather than from a tidier set of shorter words. `padEnd` never
 * truncates, so a column this one character short does not shorten the label — it pushes the identifier and the
 * message one character right on exactly the rows that matter most.
 */
const SEVERITY_WIDTH = 11;
/**
 * Twenty-six, and even that is not enough for the longest check identifier.
 *
 * Catalogue identifiers are dotted slugs, and `qat.environment-variables-present` is thirty-three characters. A
 * column cannot be sized for the longest one without leaving a canyon on every other row, so the renderer truncates
 * to this width and prints the full identifier on a detail line — see `findings.ts`. What the column must not do is
 * shrink to a width where two identifiers sharing a prefix become indistinguishable.
 */
const ID_WIDTH = 26;

export interface LayoutOptions {
  /** Already resolved by `resolveColourPreference`; the single authority for the decision. */
  readonly colour: boolean;
  /** Terminal columns, or `undefined` when unknown. */
  readonly width?: number;
  /** False when the output encoding cannot represent box-drawing or ticks. */
  readonly unicode?: boolean;
}

/**
 * The resolved presentation settings, plus the small helpers every renderer needs.
 *
 * Passed explicitly rather than read from globals, so a snapshot test can pin a 40-column ASCII layout and a
 * 120-column Unicode one side by side.
 */
export interface Layout {
  readonly colour: boolean;
  readonly width: number;
  readonly unicode: boolean;
  /** False when the terminal is too narrow for the full table. */
  readonly table: boolean;
  /** Width available to the message column, after the fixed columns. */
  readonly messageWidth: number;
  readonly indent: string;
  readonly symbol: (status: PresentationStatus) => string;
  readonly statusTone: (status: PresentationStatus) => Tone;
  readonly severityTone: (severity: PresentationSeverity) => Tone;
  /** Wraps plain text to the message column; never called on painted strings. */
  readonly wrap: (text: string) => readonly string[];
  /** Applies a tone, or returns the text untouched when colour is off. */
  readonly paint: (text: string, tone: Tone) => string;
}

export function createLayout(options: LayoutOptions): Layout {
  const width = clamp(options.width ?? FALLBACK_WIDTH);

  // The decision was made once, upstream, with knowledge this module deliberately does not have. Applying it is
  // this module's whole interest in colour: no second read of `NO_COLOR`, no second read of `isTTY`, and therefore
  // no way for the two to disagree.
  const colour = options.colour;
  const unicode = options.unicode ?? true;
  const table = width >= MIN_TABLE_WIDTH;

  const fixedColumns =
    SYMBOL_WIDTH +
    GAP +
    STATUS_WIDTH +
    GAP +
    (table ? SEVERITY_WIDTH + GAP : 0) +
    ID_WIDTH +
    GAP;

  const messageWidth = Math.max(24, width - fixedColumns);

  const symbol = (status: PresentationStatus): string => {
    const entry = STATUS_PRESENTATION[status];
    return unicode ? entry.symbol : entry.asciiSymbol;
  };

  /**
   * The annotated local is load-bearing, not stylistic.
   *
   * `Object.freeze(literal)` infers the literal on its own: the freeze wrapper breaks the flow of the contextual
   * type, so every arrow inside the call — `statusTone`, `severityTone`, `wrap`, `paint` — would get parameters
   * with no type to inherit and fall to implicit `any`, taking the table lookups and `SGR[tone]` with them. Naming
   * the type here, before the freeze, gives each arrow its parameter types and makes the four callbacks checked
   * against `Layout` rather than merely hoped to match it.
   */
  const layout: Layout = {
    colour,
    width,
    unicode,
    table,
    messageWidth,
    indent: INDENT,
    symbol,
    statusTone: (status) => STATUS_PRESENTATION[status].tone,
    severityTone: (severity) => SEVERITY_PRESENTATION[severity].tone,
    wrap: (text) => wrapText(text, messageWidth),
    paint: (text, tone) =>
      colour && tone !== "plain" ? `${SGR[tone]}${text}${RESET}` : text,
  };

  return Object.freeze(layout);
}

// ---------------------------------------------------------------------------
// Text helpers — pure, ANSI-unaware by construction
// ---------------------------------------------------------------------------

/**
 * Sticks a width to a readable range.
 *
 * `40` is a floor rather than a preference: below it nothing readable survives this layout, and a terminal that
 * misreports its width should not produce three-character columns. `120` is a ceiling for the opposite reason —
 * prose stops being readable long before the window does.
 */
function clamp(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return FALLBACK_WIDTH;

  return Math.min(
    Math.max(Math.round(value), MIN_CONTENT_WIDTH),
    MAX_CONTENT_WIDTH,
  );
}

/**
 * Word-wraps plain text to `width`.
 *
 * Honours explicit newlines (remediation steps arrive pre-split), collapses repeated spaces, and — importantly —
 * breaks tokens longer than the column rather than letting them overflow. Paths and lockfile names in evidence are
 * routinely longer than a narrow terminal, and an overflowing line is worse than an ugly break.
 */
export function wrapText(text: string, width: number): readonly string[] {
  const limit = Math.max(1, Math.floor(width));
  const lines: string[] = [];

  for (const paragraph of text.split("\n")) {
    const words = paragraph
      .trim()
      .split(/\s+/)
      .filter((word) => word !== "");

    if (words.length === 0) {
      lines.push("");
      continue;
    }

    let current = "";

    for (const word of words) {
      if (word.length > limit) {
        if (current !== "") lines.push(current);
        for (let index = 0; index < word.length; index += limit) {
          lines.push(word.slice(index, index + limit));
        }
        current = "";
        continue;
      }

      if (current === "") {
        current = word;
      } else if (current.length + 1 + word.length <= limit) {
        current = `${current} ${word}`;
      } else {
        lines.push(current);
        current = word;
      }
    }

    if (current !== "") lines.push(current);
  }

  return lines;
}

/** Removes SGR sequences. Used by tests and by any width-sensitive assertion. */
export function stripAnsi(text: string): string {
  return text.replace(ANSI_PATTERN, "");
}

/** Visible length, ignoring colour. The only correct way to measure output. */
export function visibleWidth(text: string): number {
  return stripAnsi(text).length;
}

/** Right-pads to a fixed column width, measuring visible characters only. */
export function padEnd(text: string, width: number): string {
  const padding = width - visibleWidth(text);

  return padding > 0 ? `${text}${" ".repeat(padding)}` : text;
}

/**
 * Shortens text to a column width, with a visible marker.
 *
 * Separate from `padEnd` on purpose: padding and truncating are different promises, and a single helper that did
 * both would silently discard a label somebody needed to read. Used for identifiers, whose longest members cannot
 * be given a column without wasting the width of every other row.
 */
export function fit(text: string, width: number): string {
  if (visibleWidth(text) <= width) return text;

  return `${text.slice(0, Math.max(1, width - 1))}…`;
}

// ---------------------------------------------------------------------------
// Column geometry, exported so renderers and tests share one definition
// ---------------------------------------------------------------------------

/** Column widths used by the status table, in visible characters. */
export const COLUMNS = Object.freeze({
  symbol: SYMBOL_WIDTH,
  status: STATUS_WIDTH,
  severity: SEVERITY_WIDTH,
  id: ID_WIDTH,
  gap: GAP,
});
