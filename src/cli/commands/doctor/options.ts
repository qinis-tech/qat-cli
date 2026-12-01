/**
 * Option parsing and validation for `qat doctor`.
 *
 * Responsibilities, in one place and nowhere else:
 *   • turn the raw Commander output into a fully-resolved `DoctorOptions`;
 *   • reject every value the command does not accept, with a message that names the alternatives;
 *   • report *all* bad options at once instead of one per run.
 *
 * Three rules this module follows deliberately:
 *
 *   1. Pure. No filesystem, no process, no console. That is what makes every option rule testable in microseconds and
 *      keeps the handler free of validation branches.
 *
 *   2. No I/O questions. Whether a directory exists is the project resolver's job, because existence is a filesystem
 *      fact and this module only judges *shape*. Mixing the two would make "is this input legal?" untestable without a
 *      disk.
 *
 *   3. Closed vocabulary, taken from the contract. An unknown value is an error, never a silently ignored one — running
 *      a different diagnostic set from the one requested is how someone concludes QAT found nothing wrong.
 *
 * Usage errors are aggregated into a single `DoctorOptionError`. The CLI bootstrap maps that error to the usage exit
 * category (exit codes are derived from error category, never written inline), so nothing here needs to know a number.
 */
import {
  DEFAULT_DOCTOR_CATEGORIES,
  DEFAULT_DOCTOR_FORMAT,
  DOCTOR_CATEGORIES,
  DOCTOR_FORMATS,
  isDoctorCategory,
  isDoctorFormat,
  type DoctorCategory,
  type DoctorFormat,
  type DoctorOptions,
} from "./contract.js";

// ---------------------------------------------------------------------------
// Raw input — exactly what the argument parser hands over
// ---------------------------------------------------------------------------

/**
 * The shape of parsed `argv` before validation.
 *
 * Every field is optional and loosely typed on purpose: this is the boundary with a parser that knows only about strings
 * and arrays. Everything after this point works with `DoctorOptions`, where the same fields are all resolved.
 */
export interface RawDoctorOptions {
  /** Variadic and repeatable, so the parser may hand over a string or an array. */
  readonly category?: string | readonly string[];
  readonly format?: string;
  readonly env?: string;
  /** Boolean for a flag, but strings arrive from programmatic callers and tests. */
  readonly strict?: boolean | string;
  readonly directory?: string;
}

// ---------------------------------------------------------------------------
// Issues and the aggregate error
// ---------------------------------------------------------------------------

/**
 * One rejected option value.
 *
 * Carries the option name and the offending value separately from the sentence so the renderer can align a list of
 * problems without re-parsing our prose. `hint` is present whenever there is a set of valid answers to name.
 */
export interface DoctorOptionIssue {
  readonly option: string;
  readonly value: string;
  readonly message: string;
  readonly hint?: string;
}

/**
 * Raised when one or more options are unusable.
 *
 * All issues travel together: a user who mistyped two flags should not have to run the command twice to discover the
 * second one. The `code` is the marker the CLI bootstrap uses to select the usage exit category — the message is for
 * humans, the code is for the process.
 */
export class DoctorOptionError extends Error {
  readonly code = "QAT-CLI-USAGE";
  readonly issues: readonly DoctorOptionIssue[];

  constructor(issues: readonly DoctorOptionIssue[]) {
    super(issues.map((issue) => issue.message).join("; "));
    this.name = "DoctorOptionError";
    this.issues = issues;
    Object.freeze(this);
  }
}

/** Validation outcome, so tests can assert without `try`/`catch`. */
export type DoctorOptionsResult =
  | { readonly ok: true; readonly options: DoctorOptions }
  | { readonly ok: false; readonly issues: readonly DoctorOptionIssue[] };

// ---------------------------------------------------------------------------
// Small shared helpers
// ---------------------------------------------------------------------------

/** A value that is present but empty is invalid — never "absent". */
function isBlank(value: string): boolean {
  return value.trim() === "";
}

/** Bounded input: a 4 KB option value in an error message helps nobody. */
const MAX_ENVIRONMENT_NAME_LENGTH = 64;
const MAX_DIRECTORY_LENGTH = 4096;

/** How many rejected values a single message will quote before summarising the rest. */
const MAX_UNRECOGNISED_QUOTED = 3;

/**
 * Quotes a rejected value in a message, bounded.
 *
 * A user pasting a hundred junk values should get one readable line, not a wall. The count is kept so the reader knows
 * nothing was silently dropped.
 */
function quoteRejected(values: readonly string[]): string {
  const shown = values.slice(0, MAX_UNRECOGNISED_QUOTED).join(", ");

  return values.length <= MAX_UNRECOGNISED_QUOTED
    ? shown
    : `${shown}, and ${values.length - MAX_UNRECOGNISED_QUOTED} more`;
}

// ---------------------------------------------------------------------------
// Per-option readers — each returns a value or an issue, never both
// ---------------------------------------------------------------------------

type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issue: DoctorOptionIssue };

/**
 * Normalises what the parser handed over into a list of raw tokens.
 *
 * `Array.isArray` is deliberately avoided. It is declared `arg is any[]`, so narrowing `string | readonly string[]`
 * through it yields `any[]` and erases the element type — every downstream `split`, `trim` and `join` then reads `any`,
 * which the unsafe-any rules correctly refuse. `typeof` narrows the same union precisely, and the remaining branch is
 * already `readonly string[]`.
 */
function asTokenList(value: string | readonly string[]): readonly string[] {
  return typeof value === "string" ? [value] : value;
}

function readCategories(
  raw: RawDoctorOptions["category"],
): Read<readonly DoctorCategory[]> {
  // Absent or empty means "all categories": `qat doctor` promises a full check, so the default is the widest set rather
  // than an empty one.
  if (raw === undefined) return { ok: true, value: DEFAULT_DOCTOR_CATEGORIES };

  const tokens = asTokenList(raw)
    // Comma-separated lists are a common habit; accepting them costs one split and prevents a whole class of "why
    // didn't that work?" moments.
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

  if (tokens.length === 0)
    return { ok: true, value: DEFAULT_DOCTOR_CATEGORIES };

  // Named `unrecognised` rather than `unknown`: `unknown` is a type keyword, and a local of that name reads like a
  // type-level construct at a glance.
  //
  // Deduplicated before it is reported. The same wrong value typed twice is one problem, and a message that repeats it
  // — "unknown categories: output-permissions, output-permissions" — reads like a rendering fault rather than a typo.
  const unrecognised = [
    ...new Set(tokens.filter((token) => !isDoctorCategory(token))),
  ];

  if (unrecognised.length > 0) {
    const quoted = quoteRejected(unrecognised);

    return {
      ok: false,
      issue: {
        option: "category",
        value: unrecognised.join(", "),
        // Spelled out rather than assembled from a stem plus a suffix: the previous expression produced "categorys",
        // which is how a message about a typo becomes a typo itself.
        message:
          unrecognised.length === 1
            ? `Unknown category: ${quoted}.`
            : `Unknown categories: ${quoted}.`,
        hint: `Valid categories: ${DOCTOR_CATEGORIES.join(", ")}`,
      },
    };
  }

  // The guard that rejected the unusable tokens is also the guard that proves the rest: filtering with the type
  // predicate yields `DoctorCategory[]` with no assertion, so no cast can drift away from the check that justified it.
  const selected = new Set(tokens.filter(isDoctorCategory));

  // Canonical order, taken from the contract's own array rather than from a separate sort helper. Two reasons: the
  // contract's order *is* the definition of canonical, and a helper that re-derived it would be a second place ordering
  // is decided — which is the class of duplication this file keeps removing. Filtering also makes a repeated flag and a
  // reordered flag set produce byte-identical reports.
  return {
    ok: true,
    value: DOCTOR_CATEGORIES.filter((category) => selected.has(category)),
  };
}

function readFormat(raw: RawDoctorOptions["format"]): Read<DoctorFormat> {
  if (raw === undefined) return { ok: true, value: DEFAULT_DOCTOR_FORMAT };

  const value = raw.trim();

  // Present but blank is a mistake, not a request for the default. Falling back here would print human output to
  // someone who asked for JSON.
  if (isBlank(value)) {
    return {
      ok: false,
      issue: {
        option: "format",
        value: '""',
        message: "The format option was given an empty value.",
        hint: `Valid formats: ${DOCTOR_FORMATS.join(", ")}`,
      },
    };
  }

  // Case-sensitive on purpose: accepting "JSON" would mean the help text and the accepted values no longer agree, and
  // shell scripts would drift towards whichever spelling happened to work first.
  if (!isDoctorFormat(value)) {
    return {
      ok: false,
      issue: {
        option: "format",
        value,
        message: `Unknown output format "${value}".`,
        hint: `Valid formats: ${DOCTOR_FORMATS.join(", ")}`,
      },
    };
  }

  return { ok: true, value };
}

function readEnvironment(
  raw: RawDoctorOptions["env"],
): Read<string | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };

  const value = raw.trim();

  if (isBlank(value)) {
    return {
      ok: false,
      issue: {
        option: "env",
        value: '""',
        message: "The environment name was given an empty value.",
        hint: "Pass a profile name declared in your QAT configuration, or omit the option.",
      },
    };
  }

  if (value.length > MAX_ENVIRONMENT_NAME_LENGTH) {
    return {
      ok: false,
      issue: {
        option: "env",
        // Bounded in the message as well as in the check: the rejected value is the user's, and quoting all of it would
        // put a kilobyte of nothing into a one-line diagnostic.
        value: `${value.slice(0, 32)}…`,
        message: `The environment name is longer than ${MAX_ENVIRONMENT_NAME_LENGTH} characters.`,
      },
    };
  }

  return { ok: true, value };
}

function readStrict(raw: RawDoctorOptions["strict"]): Read<boolean> {
  if (raw === undefined) return { ok: true, value: false };
  if (raw === true || raw === "true" || raw === "1")
    return { ok: true, value: true };
  if (raw === false || raw === "false" || raw === "0")
    return { ok: true, value: false };

  // A flag that only means "on" should never arrive with a value that could be read two ways; refusing it is friendlier
  // than guessing. Every boolean and the two documented spellings have returned above, so `raw` is a string here — no
  // conversion, and nothing that could stringify an object into "[object Object]".
  return {
    ok: false,
    issue: {
      option: "strict",
      value: raw,
      message: '"--strict" does not take a value.',
      hint: "Use --strict to enable it, or omit it.",
    },
  };
}

function readDirectory(
  raw: RawDoctorOptions["directory"],
): Read<string | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };

  const value = raw.trim();

  if (value === "") {
    return {
      ok: false,
      issue: {
        option: "directory",
        value: '""',
        message: "The project directory was given an empty value.",
        hint: "Omit the argument to use the current directory.",
      },
    };
  }

  if (value.length > MAX_DIRECTORY_LENGTH) {
    return {
      ok: false,
      issue: {
        option: "directory",
        value: `${value.slice(0, 32)}…`,
        message: "The project directory path is unreasonably long.",
      },
    };
  }

  // A NUL byte cannot survive a path syscall; catching it here keeps the error about the input rather than about a
  // confusing filesystem failure later.
  if (value.includes("\0")) {
    return {
      ok: false,
      issue: {
        option: "directory",
        value,
        message: "The project directory contains a null byte.",
      },
    };
  }

  // Note what is deliberately absent: no existence check. Whether the path is a readable directory is a filesystem
  // question answered by the project resolver, which also owns the containment and symlink rules.
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Validates raw options and returns either a complete `DoctorOptions` or every problem found.
 *
 * Prefer this in tests and in any caller that wants to render the issues itself.
 */
export function validateDoctorOptions(
  raw: RawDoctorOptions,
): DoctorOptionsResult {
  const categories = readCategories(raw.category);
  const format = readFormat(raw.format);
  const environment = readEnvironment(raw.env);
  const strict = readStrict(raw.strict);
  const directory = readDirectory(raw.directory);

  const issues: DoctorOptionIssue[] = [
    categories,
    format,
    environment,
    strict,
    directory,
  ]
    .filter((read): read is { ok: false; issue: DoctorOptionIssue } => !read.ok)
    .map((read) => read.issue);

  if (issues.length > 0) return { ok: false, issues };

  // Re-narrow after the guard above; TypeScript cannot see that a filtered union implies `ok: true` for the survivors,
  // and this is the idiomatic way to say so without a cast.
  if (
    !categories.ok ||
    !format.ok ||
    !environment.ok ||
    !strict.ok ||
    !directory.ok
  ) {
    return { ok: false, issues };
  }

  const options: DoctorOptions = Object.freeze({
    categories: categories.value,
    format: format.value,
    strict: strict.value,
    // Optional properties are added conditionally so the object never carries an explicit `undefined`: absent means
    // absent, which the handler can rely on under `exactOptionalPropertyTypes`.
    ...(environment.value === undefined
      ? {}
      : { environment: environment.value }),
    ...(directory.value === undefined ? {} : { directory: directory.value }),
  });

  return { ok: true, options };
}

/**
 * Validates raw options and throws a single aggregate `DoctorOptionError` when anything is unusable.
 *
 * This is the entry point the command handler calls: validation happens before any work begins, so a typo costs the user
 * no waiting time at all.
 */
export function parseDoctorOptions(raw: RawDoctorOptions): DoctorOptions {
  const result = validateDoctorOptions(raw);

  if (!result.ok) throw new DoctorOptionError(result.issues);

  return result.options;
}
