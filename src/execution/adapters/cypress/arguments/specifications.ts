/**
 * Specification selectors.
 *
 * The accepted alphabet is deliberately narrow: letters, digits, dot, dash,
 * underscore, slash, `*`, `?`, `@`, `+`, and spaces that are not at either end. Two
 * exclusions carry most of the value:
 *
 *  - a comma cannot be represented at all, because the framework joins selectors with
 *    commas and splits them back on the same character. A path containing one would
 *    silently become two selectors, so it is refused rather than reinterpreted.
 *  - braces and brackets are refused, because their expansion makes a selector mean
 *    something different from what the reader sees, and unbounded pattern syntax is a
 *    denial-of-service surface inside the glob engine.
 *
 * Spaces inside a name are preserved exactly and never quoted: a selector is an
 * argument-vector element, so quoting would become part of the filename.
 */
import type { CypressArgumentDiagnostic } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Limits and grammar                                                         */
/* -------------------------------------------------------------------------- */

/** Upper bound on how many selectors one run may name. */
export const MAX_SELECTORS = 200;

/** Upper bound on a single selector, generous enough for deep but sane paths. */
export const MAX_SELECTOR_LENGTH = 260;

/** Everything a selector may contain; anything else is refused by omission. */
const ALLOWED = /^[A-Za-z0-9._\-/*?@+ ]+$/;

const DRIVE_LETTER = /^[A-Za-z]:/;
const CONTROL_CHARACTER = /[\t\n\r]/;

/* -------------------------------------------------------------------------- */
/* Problem catalogue                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Why a selector was refused.
 *
 * The diagnostic *code* stays stable (`CYPRESS_SPECIFICATION_INVALID`) so tests and
 * documentation can rely on it, while the message names the specific reason — one code
 * for the family, precise text for the reader.
 */
type SelectorProblem =
  | "empty"
  | "control-character"
  | "edge-whitespace"
  | "characters"
  | "too-long"
  | "absolute"
  | "drive-letter"
  | "leading-character"
  | "empty-segment"
  | "traversal"
  | "glob";

const SELECTOR_PROBLEMS: Readonly<
  Record<SelectorProblem, { message: string; hint: string }>
> = Object.freeze({
  empty: {
    message: "A specification selector cannot be empty.",
    hint: "Name a specification file, a directory or a glob.",
  },
  "control-character": {
    message: "A specification selector cannot contain tabs or line breaks.",
    hint: "Use a single-line relative path or glob.",
  },
  "edge-whitespace": {
    message: "A specification selector cannot begin or end with whitespace.",
    hint: "Remove the surrounding spaces; spaces inside a file name are fine.",
  },
  characters: {
    message:
      "A specification selector contains characters this tool does not accept.",
    hint: "Use letters, digits, dot, dash, underscore, slash, *, ?, @ and + only.",
  },
  "too-long": {
    message: `A specification selector cannot exceed ${MAX_SELECTOR_LENGTH} characters.`,
    hint: "Select a shorter path or a glob that covers the same files.",
  },
  absolute: {
    message: "A specification selector must be relative to the project root.",
    hint: "Remove the leading slash; selectors are resolved against the project.",
  },
  "drive-letter": {
    message: "A specification selector cannot be an absolute Windows path.",
    hint: "Use a project-relative path so the selection is portable.",
  },
  "leading-character": {
    message: "A specification selector cannot begin with a dot or a dash.",
    hint: "Start with the first directory name, for example cypress/e2e/….",
  },
  "empty-segment": {
    message: "A specification selector cannot contain an empty path segment.",
    hint: "Remove repeated or trailing slashes.",
  },
  traversal: {
    message: "A specification selector cannot traverse to a parent directory.",
    hint: "Select files inside the project root; parent segments are never resolved.",
  },
  glob: {
    message: "A double-star wildcard must be a whole path segment.",
    hint: "Use cypress/e2e/**/name.cy.ts rather than a partial wildcard segment.",
  },
});

/* -------------------------------------------------------------------------- */
/* Single selector                                                            */
/* -------------------------------------------------------------------------- */

function blocking(
  code: CypressArgumentDiagnostic["code"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressArgumentDiagnostic {
  return Object.freeze({
    code,
    severity: "blocking",
    path,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/**
 * Finds the first structural problem, in the order a reader would fix them.
 *
 * Ordered checks rather than a single composite condition, so the message names one
 * cause and the next run can reveal the next one if a selector really is wrong twice.
 */
function detectProblem(selector: string): SelectorProblem | null {
  if (selector.length === 0) return "empty";
  if (CONTROL_CHARACTER.test(selector)) return "control-character";
  if (selector !== selector.trim()) return "edge-whitespace";
  if (!ALLOWED.test(selector)) return "characters";
  if (selector.length > MAX_SELECTOR_LENGTH) return "too-long";
  if (selector.startsWith("/")) return "absolute";
  if (DRIVE_LETTER.test(selector)) return "drive-letter";
  if (selector.startsWith(".") || selector.startsWith("-"))
    return "leading-character";

  const segments = selector.split("/");
  if (segments.some((segment) => segment.length === 0)) return "empty-segment";
  if (segments.includes("..")) return "traversal";
  if (segments.some((segment) => segment.includes("**") && segment !== "**"))
    return "glob";

  return null;
}

/**
 * Validates one selector.
 *
 * The comma is checked first because it has its own code: it is not a malformed
 * character, it is an *ambiguity* — the framework would read it as a separator.
 */
export function validateSelector(
  selector: string,
  index = 0,
): readonly CypressArgumentDiagnostic[] {
  const path = `specifications[${index}]`;

  if (selector.includes(",")) {
    return Object.freeze([
      blocking(
        "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
        path,
        "A specification path cannot contain a comma, because the framework treats it as a separator.",
        "Rename the file, or select the specifications individually so the set is unambiguous.",
        [selector],
      ),
    ]);
  }

  const problem = detectProblem(selector);
  if (problem === null) return Object.freeze([]);

  const { message, hint } = SELECTOR_PROBLEMS[problem];
  return Object.freeze([
    blocking("CYPRESS_SPECIFICATION_INVALID", path, message, hint, [selector]),
  ]);
}

/* -------------------------------------------------------------------------- */
/* The selection                                                              */
/* -------------------------------------------------------------------------- */

export interface SpecificationValidation {
  /** The single comma-joined token, or `null` when nothing is selected or it was refused. */
  readonly value: string | null;
  /** How many selectors were supplied, valid or not — used for messages and summaries. */
  readonly count: number;
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
}

/**
 * Validates the selection and renders the framework's single-token form.
 *
 * An empty selection is normal and means "let the project decide": no token is
 * emitted, so the specification pattern in the project configuration stays in charge.
 * Duplicates are reported per selector and only for selectors that are otherwise
 * valid, so one line of the message is not spent on a problem that cannot be acted on
 * until the first is fixed.
 */
export function renderSpecifications(
  specifications: readonly string[],
): SpecificationValidation {
  const count = specifications.length;

  if (count > MAX_SELECTORS) {
    return {
      value: null,
      count,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_SPECIFICATION_INVALID",
          "specifications",
          `At most ${MAX_SELECTORS} specifications can be selected in one run.`,
          "Split the selection across several runs.",
          [`${count} selectors`],
        ),
      ]),
    };
  }

  const diagnostics: CypressArgumentDiagnostic[] = [];
  const seen = new Set<string>();

  for (const [index, selector] of specifications.entries()) {
    const problems = validateSelector(selector, index);

    if (problems.length > 0) {
      diagnostics.push(...problems);
      continue;
    }

    if (seen.has(selector)) {
      diagnostics.push(
        blocking(
          "CYPRESS_SPECIFICATION_DUPLICATE",
          `specifications[${index}]`,
          "The same specification was selected twice.",
          "Remove the duplicate selector.",
          [selector],
        ),
      );
      continue;
    }

    seen.add(selector);
  }

  if (diagnostics.length > 0) {
    return { value: null, count, diagnostics: Object.freeze(diagnostics) };
  }

  if (count === 0) {
    return { value: null, count, diagnostics: Object.freeze([]) };
  }

  // Joined with the framework's own separator, from already-validated parts.
  return {
    value: specifications.join(","),
    count,
    diagnostics: Object.freeze([]),
  };
}

/**
 * Wording for a selector count, shared by inspection and log summaries.
 *
 * Centralised so a run is described the same way in a dry-run listing and in a log
 * line, and so "none" reads as "the project default" rather than as zero of something.
 */
export function describeSelection(count: number): string {
  if (count === 0) return "project default specification pattern";
  return count === 1 ? "1 selector" : `${count} selectors`;
}
