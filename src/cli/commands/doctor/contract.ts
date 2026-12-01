/**
 * The `qat doctor` command contract.
 *
 * This file is data: it declares what the command is called, what it accepts and what it promises. It performs no I/O
 * and has no side effects, so it can be read by the help renderer, the argument parser and the CLI tests without
 * pulling half the application into scope.
 *
 * Two rules keep it that way:
 *
 *   1. Vocabulary lives here and nowhere else — except the category set, which is not this command's to invent. See
 *      below. The output formats are defined once; the parser validates against these arrays and the help text is
 *      generated from the same source. A closed set written twice is a closed set that eventually disagrees with
 *      itself.
 *
 *   2. No behaviour. Validation of parsed values lives in `options.ts`, wiring lives in `handler.ts`, rendering lives in
 *      `src/cli/output/doctor`. If this file ever needs a function, it belongs somewhere else. The two predicates at
 *      the bottom are the exception that proves it: they are membership tests over the arrays above, with no other
 *      knowledge.
 *
 * Exit behaviour, for reference (implemented by the handler, not here):
 *   • blocked report, or a warning under `--strict` → diagnostics exit code
 *   • warnings without `--strict`                   → success
 *   • healthy or all-skipped report                 → success
 *   • invalid option value                          → usage exit code
 * Numeric values come from the shared exit-code contract; none are duplicated in this file.
 *
 * ## Why the categories are imported rather than declared
 *
 * This file used to hold its own seven categories, and they were wrong in the worst available way: none of the eight the
 * catalogue declares, and seven plausible names it has never heard of. `--help` therefore advertised a filter that
 * selected nothing, and every real category was refused as unknown — a defect a unit test found only because it
 * compared against `CheckCategory` instead of against the list in this file.
 *
 * The rule the failure taught is worth more than the fix: a command may own its *formats*, because those are about how
 * output is presented, but it may not own its *categories*, because those are a name for work the engine does. Deriving
 * them means an added category appears here unasked and cannot appear here alone.
 */
import { CheckCategory } from "../../../core/application/checks.js";

// ---------------------------------------------------------------------------
// Vocabulary — the closed sets this command accepts
// ---------------------------------------------------------------------------

/**
 * The categories a user may request: the engine's set, read rather than restated.
 *
 * Order is the catalogue's declaration order, which is also report reading order — causes before consequences — so
 * `--help` lists them in a sequence a reader can follow rather than alphabetically.
 *
 * Frozen because it is read by help rendering, argument wiring and tests alike: a caller that could append to it would
 * let a category exist in one place and not another, which is the defect this declaration replaced.
 */
export const DOCTOR_CATEGORIES: readonly CheckCategory[] = Object.freeze(
  Object.values(CheckCategory),
);

/** The command's category type *is* the engine's. One name, one type, one set of members. */
export type DoctorCategory = CheckCategory;

/**
 * The output formats.
 *
 * `pretty` is for humans; `json` is a machine contract and must be the only thing written to standard output in that
 * mode. There is deliberately no third format here — adding one without an approved requirement is exactly the scope
 * creep this command must avoid.
 */
export const DOCTOR_FORMATS = ["pretty", "json"] as const;

export type DoctorFormat = (typeof DOCTOR_FORMATS)[number];

/** Pretty output is the default: the common case is a human reading a terminal. */
export const DEFAULT_DOCTOR_FORMAT: DoctorFormat = "pretty";

/**
 * Every category runs by default.
 *
 * `qat doctor` promises a full health check; requiring the user to opt in to checks would make the default answer
 * "we didn't look at that". Sharing the array with `DOCTOR_CATEGORIES` rather than copying it means the default can only
 * ever be "all of them".
 */
export const DEFAULT_DOCTOR_CATEGORIES: readonly DoctorCategory[] =
  DOCTOR_CATEGORIES;

/**
 * Membership sets, built once from the arrays above.
 *
 * A `Set` rather than `array.includes` for two reasons: the parser consults these per token, and building the set from
 * the same array is what keeps the guard and the list from being able to disagree.
 */
const CATEGORY_MEMBERS: ReadonlySet<string> = new Set<string>(
  DOCTOR_CATEGORIES,
);
const FORMAT_MEMBERS: ReadonlySet<string> = new Set<string>(DOCTOR_FORMATS);

/** Narrowing guard so the parser, the help text and the tests share one definition of "valid". */
export function isDoctorCategory(value: string): value is DoctorCategory {
  return CATEGORY_MEMBERS.has(value);
}

/** Narrowing guard for the format option. */
export function isDoctorFormat(value: string): value is DoctorFormat {
  return FORMAT_MEMBERS.has(value);
}

// ---------------------------------------------------------------------------
// Parsed options — the shape the handler receives
// ---------------------------------------------------------------------------

/**
 * Fully validated input for a doctor run.
 *
 * Everything optional in `argv` is resolved by the time this type exists: the handler never re-applies a default,
 * because a default applied twice is a default that can drift from the one printed in `--help`.
 *
 * Note what is *not* here: colour. It is a presentation preference consumed by the output port, not a decision a
 * diagnostic run takes, and putting it here would invite the handler to branch on it.
 */
export interface DoctorOptions {
  /** Categories to run. Never empty — an empty request falls back to all. */
  readonly categories: readonly DoctorCategory[];
  readonly format: DoctorFormat;
  /** Treat warnings as blocking. The documented CI behaviour, opt-in. */
  readonly strict: boolean;
  /**
   * Named environment profile, when explicitly selected.
   *
   * Parsed and validated here, and forwarded by the handler the moment `DoctorRunRequest` carries an `environment`
   * field. Until it does, the `--env` option below is advertised without being acted on — a known gap with a named fix,
   * rather than a silent one: the alternative is a flag that exists in `--help` and nowhere in the request type, which
   * is the same defect one layer further from discovery.
   */
  readonly environment?: string;
  /** Raw positional directory. Resolved against the filesystem by the handler. */
  readonly directory?: string;
}

// ---------------------------------------------------------------------------
// Help text — single source for `--help` and for usage errors
// ---------------------------------------------------------------------------

export const DOCTOR_COMMAND_NAME = "doctor";

export const DOCTOR_SUMMARY = "Check this project's health without changing it";

export const DOCTOR_DESCRIPTION =
  "Runs the registered diagnostic checks against the selected project and reports " +
  "what is healthy, what needs attention and what could not be evaluated. " +
  "The command never modifies the project, never installs dependencies and never " +
  "executes tests.";

export const DOCTOR_USAGE = "qat doctor [directory] [options]";

// ---------------------------------------------------------------------------
// Option table — consumed by the registration layer to build the Commander command
// ---------------------------------------------------------------------------

/**
 * One declared option.
 *
 * Kept declarative so the parser, the help output and the tests enumerate the same list. `key` names the
 * `DoctorOptions` member the option feeds — except for presentation preferences, which are not members of that type at
 * all and are marked as such rather than being pointed at the nearest plausible field.
 */
export interface DoctorOptionDeclaration {
  /**
   * The member this option resolves into, or `"colour"` for a presentation preference.
   *
   * The distinction is load-bearing. A previous revision keyed `--no-color` on `directory`, which would have had the
   * registration layer write a boolean into the project path — and the type system would not have objected, because both
   * are `keyof DoctorOptions` if you squint at the table rather than at the meaning.
   */
  readonly key: keyof DoctorOptions | "colour";
  /** Commander-style flag string. `--no-color` is a boolean negation and takes no value. */
  readonly flags: string;
  readonly description: string;
  /** Placeholder shown in help, e.g. `<format>`. */
  readonly valueName?: string;
  /** Printed default, if the option has one. */
  readonly defaultValue?: string;
  /** True when the option may be repeated on the command line. */
  readonly repeatable?: boolean;
}

/**
 * The approved option surface.
 *
 * Every entry has an approved requirement behind it — category filtering, machine-readable output, environment
 * selection, strict mode and colour control. No option is added here without one, and no undocumented alias is created:
 * an option that is not in this table does not exist.
 */
export const DOCTOR_OPTIONS: readonly DoctorOptionDeclaration[] = [
  {
    key: "categories",
    flags: "-c, --category <name...>",
    description: `Limit checks to one or more categories (${DOCTOR_CATEGORIES.join(", ")})`,
    valueName: "<name...>",
    repeatable: true,
  },
  {
    key: "format",
    flags: "-f, --format <format>",
    description: `Output format: ${DOCTOR_FORMATS.join(" | ")}`,
    valueName: "<format>",
    defaultValue: DEFAULT_DOCTOR_FORMAT,
  },
  {
    key: "environment",
    flags: "-e, --env <name>",
    description: "Select a QAT environment profile",
    valueName: "<name>",
  },
  {
    key: "strict",
    flags: "--strict",
    description: "Treat warnings as blocking (recommended in CI)",
  },
  {
    // Presentation only: it configures the output port and never reaches `DoctorOptions`.
    key: "colour",
    flags: "--no-color",
    description: "Disable colour (also honours NO_COLOR)",
  },
];

/**
 * Positional argument.
 *
 * The directory is positional rather than an option because that is the established convention for this CLI: an
 * explicit path is preferred over the working directory, and it must never be silently substituted for one.
 */
export const DOCTOR_ARGUMENTS: readonly {
  readonly key: "directory";
  readonly name: string;
  readonly description: string;
  readonly required: boolean;
}[] = [
  {
    key: "directory",
    name: "directory",
    description: "Project directory (defaults to the current directory)",
    required: false,
  },
];

/**
 * Examples are the fastest form of documentation, so they must stay valid.
 *
 * Every category named here is one the catalogue declares. An example that teaches an invalid value is worse than no
 * example, and it is exactly how the invented vocabulary above survived review: `--category dependencies` looked right.
 */
export const DOCTOR_EXAMPLES: readonly string[] = [
  "qat doctor",
  "qat doctor ./packages/api",
  "qat doctor --category cypress-configuration",
  "qat doctor --format json --strict",
];

// ---------------------------------------------------------------------------
// The contract object
// ---------------------------------------------------------------------------

/**
 * The doctor command, as a single value.
 *
 * The registration layer takes this object and does two things: builds the Commander command from it, and exposes the
 * same data to the help renderer. Keeping it a value (rather than a series of `.command()` calls) is what lets the CLI
 * surface be asserted in a unit test without booting a process.
 *
 * It carries no `run`, because the handler needs the assembled application and this object must stay constructible
 * without one. `index.ts` is where the two meet.
 *
 * If `src/cli/contracts.ts` exports a shared generic contract type, annotate this with it — one line, no shape change,
 * and it keeps every command honest about declaring the same fields.
 */
export const doctorCommand = {
  name: DOCTOR_COMMAND_NAME,
  summary: DOCTOR_SUMMARY,
  description: DOCTOR_DESCRIPTION,
  usage: DOCTOR_USAGE,
  arguments: DOCTOR_ARGUMENTS,
  options: DOCTOR_OPTIONS,
  examples: DOCTOR_EXAMPLES,
} as const;

export type DoctorCommandContract = typeof doctorCommand;
