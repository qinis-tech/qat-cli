/**
 * The `qat doctor` command contract.
 *
 * This file is data: what the command is called, what it accepts and what it promises. It performs no I/O and has no side
 * effects, so the help renderer, the argument parser and the CLI tests can read it without pulling the application into scope.
 *
 * Two rules keep it that way:
 *
 *   1. Vocabulary lives here and nowhere else — except the category set, which is not this command's to invent. The output
 *      formats are defined once; the parser validates against those arrays and the help text is generated from the same source.
 *
 *   2. No behaviour. Validation of parsed values lives in `options.ts`, wiring in `handler.ts`, rendering in
 *      `src/cli/output/doctor`, and `run` is attached in `index.ts`. A definition carrying its own handler could no longer be
 *      compared as plain data, and `--help` is the one consumer that must never pay for an application.
 *
 * Exit behaviour, for reference (implemented by the handler, not here):
 *   • blocked report, or a warning under `--strict` → diagnostics exit code
 *   • warnings without `--strict`                   → success
 *   • healthy or all-skipped report                 → success
 *   • invalid option value                          → usage exit code
 * Numeric values come from the shared exit-code contract; none are duplicated here.
 *
 * ## Why the categories are imported rather than declared
 *
 * This file used to hold its own seven categories, and they were wrong in the worst available way: none of the eight the
 * catalogue declares, and seven plausible names it has never heard of. `--help` advertised a filter that selected nothing, and
 * every real category was refused as unknown.
 *
 * The rule the failure taught outlives the fix: a command may own its *formats*, because those are about how output is
 * presented, but it may not own its *categories*, because those name work the engine does. Deriving them means an added
 * category appears here unasked and cannot appear here alone.
 *
 * ## Why no option declares a `defaultValue`
 *
 * One did: `--format` carried `defaultValue: DEFAULT_DOCTOR_FORMAT`, on the reasonable-looking assumption that a default is
 * documentation. It is not — Commander *supplies* it, so `commandOptions["format"]` arrived as `"pretty"` on every invocation
 * including `qat doctor --json`, and the resolver, whose whole precedence rule is "the program switch applies only when no
 * format was named", never saw a named-nothing case to apply it to. The switch was advertised in `--help` and unreachable in
 * code.
 *
 * A default stated in the description is documentation. A default in `defaultValue` is a value, and a value supplied before
 * the user speaks cannot be distinguished from one they chose. Where the default is genuinely the resolver's decision, it is
 * applied in `options.ts` and stated here in prose.
 *
 * ## Why the option table uses the shared `CommandOption`
 *
 * It used to declare its own `DoctorOptionDeclaration`, with a `key` naming the `DoctorOptions` member each flag feeds. The
 * shared contract derives that key from `flags` instead, and the handler reads `commandOptions["category"]` — the flag-derived
 * name, not the member name. Two tables for one purpose is the same duplication as two category lists, one layer down.
 */
import { CheckCategory } from "../../../core/application/checks.js";
import type {
  CommandArgument,
  CommandDefinition,
  CommandOption,
} from "../../contracts.js";

// ---------------------------------------------------------------------------
// Vocabulary — the closed sets this command accepts
// ---------------------------------------------------------------------------

/**
 * The categories a user may request: the engine's set, read rather than restated.
 *
 * Order is the catalogue's declaration order, which is also report reading order — causes before consequences — so `--help`
 * lists them in a sequence a reader can follow rather than alphabetically.
 *
 * Frozen because it is read by help rendering, argument wiring and tests alike: a caller that could append to it would let a
 * category exist in one place and not another, which is the defect this declaration replaced.
 */
export const DOCTOR_CATEGORIES: readonly CheckCategory[] = Object.freeze(
  Object.values(CheckCategory),
);

/** The command's category type *is* the engine's. One name, one type, one set of members. */
export type DoctorCategory = CheckCategory;

/**
 * The output formats.
 *
 * `pretty` is for humans; `json` is a machine contract and must be the only thing written to standard output in that mode.
 * There is deliberately no third format — adding one without an approved requirement is the scope creep this command avoids.
 */
export const DOCTOR_FORMATS = ["pretty", "json"] as const;

export type DoctorFormat = (typeof DOCTOR_FORMATS)[number];

/**
 * Pretty output is the default.
 *
 * A constant because three things state it — the description below, the resolver in `options.ts`, and the tests — and none of
 * them may apply it. `options.ts` is the only place the value is *decided*, and it decides it from three inputs rather than
 * defaulting: an explicit `--format` wins, then the program-wide `--json`, then this.
 */
export const DEFAULT_DOCTOR_FORMAT: DoctorFormat = "pretty";

/**
 * Every category runs by default.
 *
 * `qat doctor` promises a full health check; requiring the user to opt in to checks would make the default answer "we didn't
 * look at that". Sharing the array with `DOCTOR_CATEGORIES` rather than copying it means the default can only ever be all of
 * them.
 */
export const DEFAULT_DOCTOR_CATEGORIES: readonly DoctorCategory[] =
  DOCTOR_CATEGORIES;

/**
 * Membership sets, built once from the arrays above.
 *
 * A `Set` rather than `array.includes` because the parser consults these per token, and building the set from the same array
 * is what keeps the guard and the list from being able to disagree.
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
 * Everything is resolved by the time this type exists. The two remaining optional members are optional *by policy* — a run may
 * legitimately name no environment and no directory — while `format` is total, because `options.ts` resolves it from the three
 * inputs that can produce one.
 *
 * `format` was optional for one revision, so that "the user asked for nothing" would survive into the command for the handler
 * to resolve. It did not survive: the handler reconstructed the precedence from a validated value and a global flag, and the
 * flag was lost in the reconstruction. A field that is always decided should be typed as always present, so a consumer with an
 * `undefined` branch is a compile error rather than a runtime surprise.
 *
 * Note what is *not* here: colour. It is a presentation preference consumed by the output port, not a decision a diagnostic run
 * takes, and putting it here would invite the handler to branch on it.
 */
export interface DoctorOptions {
  /** Categories to run. Never empty — an empty request falls back to all. */
  readonly categories: readonly DoctorCategory[];
  /**
   * The resolved output format.
   *
   * Total: `--format` if it was given, otherwise the program-wide `--json` switch, otherwise `DEFAULT_DOCTOR_FORMAT`. That
   * three-way decision has one home, and this field is its result.
   */
  readonly format: DoctorFormat;
  /** Treat warnings as blocking. The documented CI behaviour, opt-in. */
  readonly strict: boolean;
  /** Named environment profile, when explicitly selected. */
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

/**
 * The usage line, for the message renderer.
 *
 * Kept as a constant rather than a member of the definition: the shared `CommandDefinition` has no `usage` field, because the
 * help renderer derives it from the name, the arguments and the options — the same fields the user reads in the help text, so
 * the two cannot disagree.
 */
export const DOCTOR_USAGE = "qat doctor [directory] [options]";

// ---------------------------------------------------------------------------
// Option table — consumed by the registration layer to build the Commander command
// ---------------------------------------------------------------------------

/**
 * The approved option surface.
 *
 * Every entry has an approved requirement behind it — category filtering, machine-readable output, environment selection,
 * strict mode and colour control. No option is added without one, and no undocumented alias is created: an option that is not
 * in this table does not exist.
 *
 * The property each handler reads is derived from `flags`: `--category` arrives as `commandOptions["category"]`. That is why
 * `categories` and `format` do not need a `key` naming their `DoctorOptions` member — the handler bridges the two names once,
 * in `options.ts`, which is the only layer that knows both.
 *
 * No entry declares `defaultValue`, and that is a rule rather than an omission. See the module docblock: a supplied default is
 * indistinguishable from a chosen one, and the format's precedence is exactly the decision that difference carries.
 */
export const DOCTOR_OPTIONS: readonly CommandOption[] = [
  {
    flags: "-c, --category <name...>",
    description: `Limit checks to one or more categories (${DOCTOR_CATEGORIES.join(", ")})`,
    // Variadic syntax enables repetition; `repeatable` states the intent for help text and review.
    repeatable: true,
  },
  {
    flags: "-f, --format <format>",
    /*
     * The default is stated, not supplied.
     *
     * `defaultValue: DEFAULT_DOCTOR_FORMAT` would have Commander set the option on every invocation, so the parser could no
     * longer tell "the user asked for pretty" from "the user asked for nothing" — and `--json`, which applies only in the
     * second case, became unreachable. `qat doctor --json` printed the human report while `--help` advertised the switch.
     *
     * A reader of the help text loses nothing: the default is in the description, which is the one place it can be shown
     * without being applied.
     */
    description: `Output format: ${DOCTOR_FORMATS.join(" | ")} (default: ${DEFAULT_DOCTOR_FORMAT})`,
  },
  {
    flags: "-e, --env <name>",
    description: "Select a QAT environment profile",
  },
  {
    flags: "--strict",
    description: "Treat warnings as blocking (recommended in CI)",
  },
  {
    flags: "--no-color",
    description: "Disable colour (also honours NO_COLOR)",
  },
];

/**
 * Positional argument.
 *
 * The directory is positional rather than an option because that is the established convention for this CLI: an explicit path
 * is preferred over the working directory, and it must never be silently substituted for one.
 */
export const DOCTOR_ARGUMENTS: readonly CommandArgument[] = [
  {
    name: "directory",
    description: "Project directory (defaults to the current directory)",
    required: false,
  },
];

/**
 * Examples are the fastest form of documentation, so they must stay valid.
 *
 * Every category named here is one the catalogue declares. An example that teaches an invalid value is worse than no example,
 * and it is exactly how the invented vocabulary above survived review: `--category dependencies` looked right.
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
 * The doctor command's metadata, as a single value.
 *
 * Typed as `Omit<CommandDefinition, "run">` rather than `as const`: the annotation is what holds this file to the shared shape,
 * so a field the registry expects cannot go missing and a field it does not expect cannot appear. `as const` would have kept the
 * literal types and told us nothing.
 *
 * `run` is attached in `index.ts`, where the handler and the metadata meet.
 */
export const doctorCommand: Omit<CommandDefinition, "run"> = {
  name: DOCTOR_COMMAND_NAME,
  summary: DOCTOR_SUMMARY,
  description: DOCTOR_DESCRIPTION,
  arguments: DOCTOR_ARGUMENTS,
  options: DOCTOR_OPTIONS,
  examples: DOCTOR_EXAMPLES,
};

export type DoctorCommandContract = typeof doctorCommand;
