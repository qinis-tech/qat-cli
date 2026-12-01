/**
 * `qat doctor`.
 *
 * The tool's whole user-facing answer to "what can you see about this project". It is registered because its
 * capability exists — detection, diagnosis, validation and the health catalogue between them answer the question —
 * and registering it with a stub handler would have put a command in `--help` that does nothing.
 *
 * ## It reports; it does not repair
 *
 * Nothing here writes, installs, or modifies a configuration file, and nothing here executes the framework — not even
 * to ask it a question. A command that silently changed the project would be a different command with a different
 * name, and the change would happen on the machine where nobody expected it.
 *
 * It does not create the output directories either. Those appear when a run first has something to write into them, so
 * a project that has been inspected but never run contains exactly one file: its configuration. The one write in the
 * whole dependency graph is the output probe, and it deletes its own file and reports it if it cannot.
 *
 * ## It coordinates; it does not detect, and it does not decide
 *
 * Two calls: resolve which directory, then ask the doctor service for the whole answer. There is no threshold, no
 * filename, no check order and no aggregation rule in this file, and — by the same rule — no import of the diagnostics
 * implementation either. A command handler lives on the application's surface; the catalogue, the engine and the
 * summary are wired in `src/app/composition.ts` and reached through the port.
 *
 * ## Why one call rather than three
 *
 * Assessing, gathering evidence, running the catalogue and aggregating are one workflow with a fixed order: the
 * assessment *is* evidence, and gathering it twice would be two readings of one tree that can disagree. Publishing the
 * steps as separate port members would invite a caller to perform some of them, which is how a report and a verdict
 * end up describing different projects.
 *
 * The directory resolution stays outside, and stays first: an invalid argument is a defect in the input rather than a
 * condition of a project, and it must be refused before any project is read.
 *
 * ## Where the two command options come from
 *
 * `--category` and `--strict` belong to this command and not to the program: a category filter selects checks, and
 * strictness is a property of a run that produces findings. Both are declared in the option table below and arrive in
 * `commandOptions`, which is why `GlobalOptions` — correctly — has no member for either. Reading them off the globals
 * is the mistake that silently disables the flag while `--help` continues to advertise it.
 *
 * ## It does not throw for a project condition
 *
 * A directory with no configuration, two competing configurations, a configuration in a format nothing reads, a
 * dependency that was never installed, a profile whose variables are unset: all of them are conditions worth
 * describing, and an exception describes none of them. So the service answers with a run — the assessment, the
 * report, the counts and a blocking verdict — and this command prints it and returns a status.
 *
 * A skipped check is printed too. It is the status most capable of hiding a real problem, which is why it always
 * carries a sentence naming what stopped it.
 *
 * The one failure that still arrives as an error is a directory that does not exist. That is a defect in the argument,
 * not a property of a project, and it is raised by the shared resolver before this handler does anything.
 *
 * ## Why the exit status needs both sources
 *
 * Two different things can refuse a run, and they are not the same question. The assessment answers "is this directory
 * usable at all"; the catalogue answers "are the conditions a run depends on actually met". Either can block, so the
 * status is the union of the two rather than a rule invented here.
 *
 * `blocking` arrives already decided, strict mode included, because whether a warning is unacceptable is a property
 * of the *run* — the service is told, rather than guessing from a global.
 *
 * The blocking code is the one the tool already has. A dedicated diagnostic exit code would be better — a failing
 * health check is not invalid input — and it is a one-line change here once the error model grows one.
 *
 * ## Cancellation
 *
 * The signal is passed straight through, untouched. This handler does not watch it, because it has nothing to stop
 * mid-way: the service checks the signal between checks, finishes the one in flight, and answers with a report that
 * says what it established. Aborting the *printing* of that report would throw away the only useful part of an
 * interrupted run.
 *
 * ## Output mode, and which flag wins
 *
 * `--format` belongs to this command; `--json` belongs to the program. Both end up in the same place, so the
 * precedence is stated once, here: an explicit `--format` wins, and `--json` supplies the format only when no
 * `--format` was given. The reverse order would make `qat doctor --format pretty --json` silently ignore the more
 * specific request, which is the kind of surprise that costs an afternoon.
 */
import { CheckCategory } from "../../core/application/checks.js";
import {
  ErrorCode,
  ExitCode,
  InvalidArgumentError,
} from "../../core/errors/index.js";
import type { CommandDefinition } from "../contracts.js";
import {
  doctorReportLines,
  exitCodeFor,
  reportLines,
} from "../output/diagnostics.js";
import { reportResult } from "../output/report.js";

/** The formats this command declares. Closed on purpose: an unknown value is bad input, not a fallback. */
const DOCTOR_FORMATS = ["pretty", "json"] as const;
type DoctorFormat = (typeof DOCTOR_FORMATS)[number];

export const doctorCommand: CommandDefinition = {
  name: "doctor",
  summary: "Report what QAT can see about this project",
  description: [
    "Inspects the project in the given directory and reports what was found: the package identity, whether the framework is declared and where its installation came from, the configuration QAT would use and where it would write, and every health check that applies.",
    "Each condition is printed with the code it is known by, the file it concerns, and what to do about it. A check that could not run says which condition stopped it. Exits non-zero when a blocking condition is found, having printed it; warnings do not affect the exit status unless --strict is given.",
  ].join("\n\n"),
  arguments: [
    {
      name: "directory",
      description:
        "directory to inspect; overrides --cwd, and defaults to the working directory",
      required: false,
    },
  ],
  // Declared here rather than as global flags: only this command has categories, a run-level notion of strictness and
  // output formats. On the program they would be flags every other command either honours or quietly ignores.
  options: [
    {
      flags: "-c, --category <name...>",
      description: "limit checks to the categories the engine declares",
      repeatable: true,
    },
    {
      flags: "--strict",
      description: "treat warnings as blocking (recommended in CI)",
    },
    {
      flags: "-f, --format <format>",
      description: `${DOCTOR_FORMATS.join(" or ")}; overrides --json`,
    },
  ],
  examples: [
    "qat doctor",
    "qat doctor ./packages/api",
    "qat doctor --category cypress-installation",
    "qat doctor --format json",
    "qat doctor --strict --json",
  ],
  async run({
    application,
    arguments: values,
    options,
    commandOptions,
    signal,
  }) {
    // 1. Validate the command's own options first. A mistyped flag must fail instantly rather than after a diagnostic
    //    run the user then has to repeat — and an unknown category must never reach a service that would have to
    //    invent an answer for it.
    const mode = outputModeOf(commandOptions["format"], options.json);
    const categories = categoriesOf(commandOptions["category"]);
    const strict = readFlag(commandOptions["strict"]);

    // 2. Resolved after validation, and by the shared resolver rather than here. A command that worked out its own
    //    precedence would eventually work it out slightly differently from its neighbours, and an invalid directory
    //    would reach the service before anyone noticed — turning a bad argument into a misleading report.
    const { directory } = await application.discovery.resolveWorkingDirectory({
      argument: values["directory"],
      option: options.cwd,
    });

    // 3. One call. Whether an assessment is produced, how evidence is gathered, in what order checks run and how the
    //    counts are derived are all decided behind this port; a handler that knew the order could get it wrong.
    //
    //    The signal is forwarded as-is. The service stops at a check boundary rather than discarding its work, so an
    //    interrupted run still answers with everything it managed to observe.
    const run = await application.doctor.run({
      root: directory,
      categories,
      strict,
      signal,
    });

    // 4. Render once. Results go to standard output; anything human-facing went to standard error along the way, so a
    //    `--format json` consumer receives one document and nothing else.
    reportResult(
      {
        lines: [
          // The project description first: it answers "what did you find", which is read before "what is wrong".
          ...reportLines(run.assessment, run.assessment.configuration),
          // Then the catalogue, in declaration order — causes before consequences.
          ...doctorReportLines(run.report, run.summary),
        ],
        // Wrapped rather than bare, so a later field can be added without changing the shape a consumer parses today.
        // The assessment and the report are forwarded as themselves rather than as presentations of themselves: a
        // consumer reads the same contract this command read, so a field added to either appears without the document
        // changing — which is how the resolved paths and every outcome reach `--json` with no code here.
        document: {
          assessment: run.assessment,
          report: run.report,
          summary: run.summary,
        },
      },
      { json: mode.json },
    );

    // 5. The report is the message. A blocked project has been described above, and the exit status says the command
    //    failed without saying anything twice. Two independent refusals are combined rather than translated: an
    //    unusable directory and an unmet health condition are different questions that happen to share a status.
    return run.blocking ? ExitCode.InvalidInput : exitCodeFor(run.assessment);
  },
};

// ---------------------------------------------------------------------------
// Option narrowing
// ---------------------------------------------------------------------------

/**
 * Decides the output mode from the command's own flag and the program's global one.
 *
 * Separated from the handler so the precedence is a testable rule rather than a condition buried in a long method: an
 * explicit format wins, and `--json` applies only when nothing more specific was asked for.
 *
 * An unrecognised format is a defect in the argument. It is refused rather than coerced, because silently printing
 * human-readable output to somebody who asked for JSON breaks every consumer downstream of the command.
 */
function outputModeOf(
  format: unknown,
  globalJson: boolean,
): { readonly json: boolean } {
  if (format === undefined) return { json: globalJson };

  if (typeof format !== "string" || !isDoctorFormat(format)) {
    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `Unknown output format ${describeValue(format)}.`,
      {
        context: {
          supplied: describeValue(format),
          formats: DOCTOR_FORMATS.join(", "),
        },
        remediation: `Use one of: ${DOCTOR_FORMATS.join(", ")}.`,
      },
    );
  }

  return { json: format === "json" };
}

function isDoctorFormat(value: string): value is DoctorFormat {
  return (DOCTOR_FORMATS as readonly string[]).includes(value);
}

/**
 * Reads a boolean flag.
 *
 * Absent means "off". Anything else must be one of the spellings a flag can legitimately arrive as — `true` from the
 * parser, or a string from a programmatic caller — because a flag whose value nobody can interpret is a typo, not a
 * preference. Refusing it keeps `--strict` from meaning something nobody asked for.
 */
function readFlag(value: unknown): boolean {
  if (value === undefined) return false;
  if (value === true || value === "true" || value === "1") return true;
  if (value === false || value === "false" || value === "0") return false;

  throw new InvalidArgumentError(
    ErrorCode.invalidArgument,
    '"--strict" does not take a value.',
    {
      context: { supplied: describeValue(value) },
      remediation: "Use --strict to enable it, or omit it.",
    },
  );
}

// ---------------------------------------------------------------------------
// Category selection
// ---------------------------------------------------------------------------

/**
 * Validates the requested categories against the closed set the catalogue declares.
 *
 * The set comes from `CheckCategory` — the same constant the catalogue and the report use — rather than from a list
 * restated here or imported from the engine. A category therefore cannot exist in one place and not the other.
 *
 * An unknown value is a defect in the argument rather than a condition of a project, and is raised the way the rest of
 * the CLI raises bad input: a structured error carrying the offending value and the alternatives, so the renderer can
 * print both without this function formatting anything. An empty selection means "no filter", which is what a user
 * typing `qat doctor` expects.
 *
 * The result is returned in declaration order rather than in the order the flags happened to be typed. The catalogue
 * decides what a report looks like; a shell history should not be able to reorder it, and a report that reordered
 * itself would break every golden test that compares two runs.
 */
function categoriesOf(selection: unknown): readonly CheckCategory[] {
  const requested = toStringList(selection);
  if (requested.length === 0) return [];

  const known = Object.values(CheckCategory);
  const knownNames = new Set<string>(known);
  const isCategory = (value: string): value is CheckCategory =>
    knownNames.has(value);

  const unrecognised = requested.filter((value) => !isCategory(value));

  if (unrecognised.length > 0) {
    const available = [...known].sort().join(", ");

    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `Unknown ${unrecognised.length > 1 ? "categories" : "category"}: ${unrecognised.join(", ")}.`,
      {
        context: { supplied: unrecognised.join(", "), categories: available },
        remediation: `Use one or more of: ${available}.`,
      },
    );
  }

  // Filtering with the predicate is what produces `CheckCategory[]` without a cast, so the type of the result cannot
  // drift from the check that justified it. The `Set` makes a repeated flag free, and the final `filter` over `known`
  // restores declaration order.
  const selected = new Set(requested.filter(isCategory));

  return known.filter((category) => selected.has(category));
}

/**
 * Normalises a repeatable option into a list of raw values.
 *
 * `typeof` rather than `Array.isArray`, deliberately: `Array.isArray` narrows to `any[]` and erases the element type,
 * which is what let `any` into the error messages and into the `Set` in earlier revisions. Comma-separated values are
 * split because that is the habit people bring to a repeatable flag, and accepting it costs one `flatMap`.
 */
function toStringList(value: unknown): readonly string[] {
  if (typeof value === "string") return splitAndTrim([value]);
  if (!Array.isArray(value)) return [];

  const entries = value.filter(
    (entry): entry is string => typeof entry === "string",
  );

  return splitAndTrim(entries);
}

function splitAndTrim(entries: readonly string[]): readonly string[] {
  return entries
    .flatMap((entry) => entry.split(","))
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

/**
 * Describes a rejected value for a message, without stringifying it blindly.
 *
 * `String(value)` on an `unknown` yields "[object Object]", which names neither the typo nor the type — the exact
 * defect the no-base-to-string rule exists to prevent. Strings are quoted and bounded, primitives are shown as
 * themselves, and structures are described by shape.
 */
function describeValue(value: unknown): string {
  const MAX = 60;

  if (typeof value === "string") {
    const text = value.length > MAX ? `${value.slice(0, MAX)}…` : value;
    return JSON.stringify(text);
  }

  if (
    typeof value === "number" ||
    typeof value === "boolean" ||
    typeof value === "bigint"
  ) {
    return String(value);
  }

  if (value === null) return "null";
  if (Array.isArray(value)) return `an array of ${value.length}`;
  if (typeof value === "object") return "an object";
  if (typeof value === "function") return "a function";

  return typeof value;
}
