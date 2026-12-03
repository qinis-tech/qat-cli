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
 *   1. Pure. No filesystem, no process, no console. That is what makes every option rule testable in microseconds and keeps
 *      the handler free of validation branches.
 *
 *   2. No I/O questions. Whether a directory exists is the project resolver's job, because existence is a filesystem fact and
 *      this module only judges *shape*. Mixing the two would make "is this input legal?" untestable without a disk.
 *
 *   3. Closed vocabulary, taken from the contract. An unknown value is an error, never a silently ignored one — running a
 *      different diagnostic set from the one requested is how someone concludes QAT found nothing wrong.
 *
 * ## Tokens are trimmed, paths are not
 *
 * The four enumeration-valued options are trimmed, because a stray space around `--format json` is a typing artefact and
 * nothing else. The project directory is **not** trimmed, because a leading or trailing space is part of a POSIX filename
 * and silently removing it resolves a different directory from the one the user named. `working-directory.ts` takes the
 * same position, and the two modules disagreeing about it would mean `qat doctor " ./x"` and `qat init " ./x"` describing
 * different directories — the exact class of defect the shared resolver exists to prevent.
 *
 * Blankness is still judged on the trimmed form, so a value of three spaces is refused here rather than at the filesystem.
 *
 * ## Where the format decision lives
 *
 * Here, and the reason it is here is that this function is the only one that receives **both** inputs at once: `--format`
 * belongs to this command and `--json` belongs to the program, and neither layer above sees the pair together.
 *
 * An earlier revision left an absent `--format` absent, on the argument that the handler could resolve it against the
 * program switch. It could not, in practice: the handler had to reconstruct the combination from a validated value and a
 * global flag, and the flag was silently lost — `qat doctor --json` printed human output while `--help` went on
 * advertising the switch, and `--format json` did the same because the fallthrough never reached the renderer as JSON.
 *
 * Reading the field and then not consulting it is a defect with no symptom until something else depends on it, which is
 * exactly what happened: `RawDoctorOptions.json` was declared, documented as consulted, and read by nothing.
 *
 * So precedence is resolved once, here, in the three cases it actually has:
 *
 *   explicit `--format`   wins over everything, because it is the more specific request
 *   program `--json`      applies only when no format was named
 *   neither               `DEFAULT_DOCTOR_FORMAT`, which is also what `--help` prints
 *
 * The *effective* default is therefore applied here rather than at render time. That is a reversal of the previous
 * revision and it costs the distinction between "nothing asked for" and "pretty" — which is information only the
 * renderer used, and which the renderer was not receiving anyway.
 *
 * Usage errors are aggregated into a single `DoctorOptionError`. The CLI bootstrap maps that error to the usage exit
 * category (exit codes are derived from error category, never written inline), so nothing here needs to know a number.
 */
import { ErrorCode, InvalidArgumentError } from "../../../core/errors/index.js";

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
 * and arrays. Everything after this point works with `DoctorOptions`, where every field is resolved — including `format`,
 * because this is the layer that can see it together with the program-wide switch.
 */
export interface RawDoctorOptions {
  /** Variadic and repeatable, so the parser may hand over a string or an array. */
  readonly category?: string | readonly string[];
  readonly format?: string;
  readonly env?: string;
  /** Boolean for a flag, but strings arrive from programmatic callers and tests. */
  readonly strict?: boolean | string;
  readonly directory?: string;
  /**
   * The program-wide `--json` switch.
   *
   * Read by `readFormat` when no explicit format was given. It is forwarded by the handler rather than consulted there,
   * because a handler that resolved it would be re-deciding a precedence this module exists to own.
   */
  readonly json?: boolean;
}

// ---------------------------------------------------------------------------
// Issues and the aggregate error
// ---------------------------------------------------------------------------

/**
 * One rejected option value.
 *
 * Carries the option name and the offending value separately from the sentence so a renderer can align a list of problems
 * without re-parsing our prose. `hint` is present whenever there is a set of valid answers to name.
 *
 * `value` is bounded by every reader that produces it. A context field ends up in a log, and a rejected value can be a
 * whole argument line.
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
 * second one.
 *
 * ## Why this extends `InvalidArgumentError` rather than `Error`
 *
 * Exit codes are derived from the error's category, not from its class and not from a per-code table. A bare `Error`
 * carrying `code = "QAT-CLI-USAGE"` was a code the mapping had never seen, so the bootstrap did the only safe thing it
 * can with an unknown failure and reported an internal defect: `qat doctor ""` exited `4` while `qat --nope` exited `2`,
 * for the same class of mistake. Two statuses for one kind of failure is the thing a caller cannot branch on.
 *
 * Inheriting the established error category means the usage exit status arrives without this module naming a number, and
 * the rendered message carries the same `QAT` code every other usage error does — so a script matching on `QAT1001`
 * keeps working whether the flag belongs to the program or to this command.
 *
 * `issues` stays, because the aggregate is the reason this class exists and a caller rendering its own list still needs
 * them. `code` is inherited; nothing here assigns one.
 */
export class DoctorOptionError extends InvalidArgumentError {
  readonly issues: readonly DoctorOptionIssue[];

  constructor(issues: readonly DoctorOptionIssue[]) {
    // An aggregate with nothing in it would be a usage error whose message is the empty string. The constructor is the
    // last place that can refuse one, and refusing here means a future caller cannot produce a silent failure.
    if (issues.length === 0) {
      throw new Error(
        "QAT-CLI-OPTIONS-INTERNAL: DoctorOptionError requires at least one issue.",
      );
    }

    super(
      ErrorCode.invalidArgument,
      issues.map((issue) => issue.message).join("; "),
      {
        // The option names, not the offending values: a context field ends up in a log, and a rejected value can be the
        // user's whole argument line. The message above already carries what is safe to show.
        context: { options: issues.map((issue) => issue.option).join(", ") },
        // The first actionable hint. Aggregating several into one sentence would produce a run-on that names neither
        // fix; a reader with two bad flags runs the command again anyway, and the message lists both problems.
        remediation:
          issues.find((issue) => issue.hint !== undefined)?.hint ??
          "Correct the option values and try again.",
      },
    );

    this.name = "DoctorOptionError";
    this.issues = issues;

    // Frozen after every property is assigned: the base class has already built `message` and `stack`, and a consumer
    // that mutated `issues` would change a diagnostic another consumer is about to render.
    Object.freeze(this);
  }
}

/** Validation outcome, so tests can assert without try/catch. */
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

/** How much of a rejected value the machine-readable `value` field carries. */
const MAX_QUOTED_LENGTH = 120;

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

/**
 * Bounds a value carried on an issue.
 *
 * The human message is already bounded by `quoteRejected`; this bounds the machine-readable field so it cannot become a
 * multi-kilobyte context entry through a different route.
 */
function boundedValue(values: readonly string[]): string {
  const joined = values.join(", ");

  return joined.length <= MAX_QUOTED_LENGTH
    ? joined
    : `${joined.slice(0, MAX_QUOTED_LENGTH)}…`;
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
    // Comma-separated lists are a common habit; accepting them costs one split and prevents a whole class of "why didn't
    // that work?" moments.
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");

  if (tokens.length === 0)
    return { ok: true, value: DEFAULT_DOCTOR_CATEGORIES };

  // Named `unrecognised` rather than `unknown`: `unknown` is a type keyword, and a local of that name reads like a
  // type-level construct at a glance.
  //
  // Deduplicated before it is reported. The same wrong value typed twice is one problem, and a message that repeats it —
  // "unknown categories: output-permissions, output-permissions" — reads like a rendering fault rather than a typo.
  const unrecognised = [
    ...new Set(tokens.filter((token) => !isDoctorCategory(token))),
  ];

  if (unrecognised.length > 0) {
    const quoted = quoteRejected(unrecognised);

    return {
      ok: false,
      issue: {
        option: "category",
        value: boundedValue(unrecognised),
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
  // is decided. Filtering also makes a repeated flag and a reordered flag set produce byte-identical reports.
  return {
    ok: true,
    value: DOCTOR_CATEGORIES.filter((category) => selected.has(category)),
  };
}

/**
 * Resolves the output format, applying the precedence in the one function that can see both inputs.
 *
 * The three cases, and why each is where it is:
 *
 *   supplied and valid    used as given — the more specific request wins over the program-wide switch
 *   absent, `--json` set  `"json"`, because the program switch is the only other thing that asked for a format
 *   absent, nothing set   `DEFAULT_DOCTOR_FORMAT`, which is what `--help` prints
 *
 * Everything *supplied* is judged strictly: blank is a mistake rather than a request for the default, an unrecognised
 * value is refused rather than coerced, and the comparison is case-sensitive so the help text and the accepted values
 * cannot drift.
 */
function readFormat(
  raw: RawDoctorOptions["format"],
  jsonSwitch: boolean,
): Read<DoctorFormat> {
  if (raw === undefined) {
    // The only place the two inputs meet. See the module docblock: leaving this undecided is what made `--json` a flag
    // the help text advertised and the command ignored.
    return { ok: true, value: jsonSwitch ? "json" : DEFAULT_DOCTOR_FORMAT };
  }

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
        value: boundedValue([value]),
        message: `The environment name is longer than ${MAX_ENVIRONMENT_NAME_LENGTH} characters.`,
      },
    };
  }

  return { ok: true, value };
}

/**
 * Reads `--strict`.
 *
 * The accepted spellings are the booleans plus the four string forms the parser and programmatic callers produce. The
 * rejection message names that set, because an earlier version told the reader `"--strict" does not take a value` while
 * the same function accepted `=false` — a sentence that was false about the code it was printed from.
 *
 * If the string forms are ever dropped, delete the four comparisons and keep this message: the flag would then genuinely
 * take no value, and the sentence would become true. Either choice is defensible; half of one is not.
 */
function readStrict(raw: RawDoctorOptions["strict"]): Read<boolean> {
  if (raw === undefined) return { ok: true, value: false };
  if (raw === true || raw === "true" || raw === "1")
    return { ok: true, value: true };
  if (raw === false || raw === "false" || raw === "0")
    return { ok: true, value: false };

  // Every boolean and every accepted spelling has returned above, so `raw` is a string here — no conversion, and
  // nothing that could stringify an object into "[object Object]".
  return {
    ok: false,
    issue: {
      option: "strict",
      value: raw,
      message: '"--strict" accepts only true or false.',
      hint: "Use --strict on its own to enable it, or --strict=false to disable it.",
    },
  };
}

function readDirectory(
  raw: RawDoctorOptions["directory"],
): Read<string | undefined> {
  if (raw === undefined) return { ok: true, value: undefined };

  // Trimmed, like every other value this parser accepts. A leading or trailing space around a path is a paste artefact
  // almost every time it appears, and leaving it in turns a copied command into "is not a directory" — a failure the user
  // can only fix by retyping. The one case trimming loses — a directory genuinely named with surrounding spaces — is
  // reachable by running the command from inside it, which is the only spelling that does not put the padding in the
  // argument. Trimming has a workaround; not trimming does not.
  const value = raw.trim();

  // Blankness is judged on the trimmed form, but the value itself is returned untouched — see the module docblock. A
  // leading or trailing space is part of a filename, and trimming here would resolve a different directory from the one
  // the user named, silently, before the resolver ever saw it.
  if (isBlank(value)) {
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
        value: boundedValue([value]),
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
        // The value is not echoed: printing a control character can move the cursor, and the reader needs the diagnosis
        // rather than the bytes.
        value: "<contains a null byte>",
        message: "The project directory contains a null byte.",
      },
    };
  }

  // Note what is deliberately absent: no existence check, and no trimming. Whether the path is a readable directory is a
  // filesystem question answered by the project resolver, which also owns the containment and symlink rules.
  return { ok: true, value };
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Takes the value out of a successful read.
 *
 * The sweep below returns when *any* reader failed, but TypeScript cannot carry that conclusion across five differently
 * typed results, so each has to be unwrapped individually. Unwrapping here throws rather than returning an empty issue
 * list: a `DoctorOptionError` with no issues prints an empty message, and a silent empty diagnostic is worse than a loud
 * internal fault. `DoctorOptionError` refuses to be constructed with nothing, so this is the only shape the failure can
 * take.
 */
function expect<T>(read: Read<T>): T {
  if (!read.ok) {
    throw new Error(
      "QAT-CLI-OPTIONS-INTERNAL: a reader failed after the issue sweep reported none.",
    );
  }

  return read.value;
}

/**
 * Validates raw options and returns either a complete `DoctorOptions` or every problem found.
 *
 * Prefer this in tests and in any caller that wants to render the issues itself.
 */
export function validateDoctorOptions(
  raw: RawDoctorOptions,
): DoctorOptionsResult {
  const categories = readCategories(raw.category);
  const format = readFormat(raw.format, raw.json === true);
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

  // Aggregated rather than first-error: a user with two bad flags should not have to run the command twice.
  if (issues.length > 0) return { ok: false, issues };

  const environmentValue = expect(environment);
  const directoryValue = expect(directory);

  const options: DoctorOptions = Object.freeze({
    categories: expect(categories),
    // Total now, because the precedence was resolved above. This is the field whose two-layer resolution silently
    // failed: an absent property here reached the renderer as "no opinion" and the program switch — the only thing that
    // had an opinion — never arrived.
    format: expect(format),
    strict: expect(strict),
    // The two selections are added conditionally so the object never carries an explicit `undefined`. Absent means
    // absent, which the handler relies on under `exactOptionalPropertyTypes`.
    ...(environmentValue === undefined
      ? {}
      : { environment: environmentValue }),
    ...(directoryValue === undefined ? {} : { directory: directoryValue }),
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
