/**
 * The `qat doctor` command body.
 *
 * Reading order is the whole design:
 *
 *   validate options → resolve the project directory → run the diagnostics
 *   → render once → return one exit code
 *
 * What this file owns: that order, and nothing else.
 *
 * ## The layered rule it obeys, and the version before it did not
 *
 * A command may depend on `core/application` and `core/domain`; it may not reach into `diagnostics/**`, because that is
 * an implementation and the wiring belongs in `src/app/composition.ts`. So the report arrives on the application's own
 * port — already typed, which is why nothing here needs to name it — the work comes from the `doctor` member of the
 * application, and the rendering comes from the output layer that already exists for this command.
 *
 * What it must never grow: an opinion about what a finding means (the report model owns that), formatting logic (the
 * renderers are pure functions over the report), `console.*` (everything goes through the output port, so tests assert
 * bytes), or I/O of its own.
 *
 * ## Where the two command options come from
 *
 * `--category` and `--strict` belong to this command, not to the program: strictness is a property of a run that produces
 * findings, and a category filter selects checks. They are declared in `contract.ts` and arrive in `commandOptions`,
 * which is why `GlobalOptions` — correctly — has no member for either.
 *
 * ## One validator, not two
 *
 * Every option value is validated exactly once, in `options.ts`. This file narrows `commandOptions` from `unknown` to the
 * shapes that module accepts and nothing more — an earlier revision carried its own `selectCategories`, which meant the
 * category rule existed in two places and could be corrected in one of them.
 *
 * ## The status is not decided here either
 *
 * The final line delegates to `exitCodeForDoctorRun`, which owns the one rule worth testing in isolation: a blocked run
 * exits non-zero, an internal defect is never rebadged, and neither is ever `TestsFailed`. A ternary here would be the
 * same rule, untested and invisible.
 *
 * ## It catches nothing
 *
 * A usage error and an application error both propagate to the CLI bootstrap, the single place that maps an error
 * category to an exit code and renders it. A command that adjudicates its own errors is a command whose exit behaviour
 * drifts from every other command's.
 */
import {
  ErrorCode,
  type ExitCode,
  InvalidArgumentError,
} from "../../../core/errors/index.js";
import type { CommandContext } from "../../contracts.js";
import {
  doctorReportLines,
  exitCodeFor,
  reportLines,
} from "../../output/diagnostics.js";
import { reportResult } from "../../output/report.js";

import { exitCodeForDoctorRun } from "./exit-code.js";
import { parseDoctorOptions } from "./options.js";

// ---------------------------------------------------------------------------
// The handler
// ---------------------------------------------------------------------------

/**
 * Runs the doctor command and returns the process exit code.
 *
 * Returns rather than exits: an exit code is data until the process boundary, which keeps this callable from a test and
 * from any future automation that wants to inspect the outcome before deciding anything.
 */
export async function runDoctorCommand(
  context: CommandContext,
): Promise<ExitCode> {
  const {
    application,
    arguments: values,
    options,
    commandOptions,
    signal,
  } = context;

  // Hoisted before the object literal below, and that is not tidiness. Under `exactOptionalPropertyTypes`,
  // `...(x === undefined ? {} : { env: x })` produces an optional property without `undefined` in it only when `x` is a
  // narrowed *const*. Computed inline, each call is a fresh expression with nothing to narrow, and the object fails to
  // assign.
  const directory = values["directory"];
  const environment = readString(commandOptions["env"]);
  const explicitFormat = readString(commandOptions["format"]);
  const strict = readFlag(commandOptions["strict"]);
  const category = toStringList(commandOptions["category"]);

  // The explicit format is read before parsing so the precedence against the global `--json` switch is visible in one
  // expression rather than inferred from a default.
  const json =
    explicitFormat === undefined
      ? options.json === true
      : explicitFormat === "json";

  // 1. Validate before any work. A mistyped flag must fail instantly rather than after a diagnostic run the user then has
  //    to repeat. `category` is always supplied — an empty list means "no filter", which is how the parser reads it — so
  //    the one exhaustive validation path covers the repeatable flag as well.
  const parsed = parseDoctorOptions({
    category,
    ...(explicitFormat === undefined ? {} : { format: explicitFormat }),
    ...(environment === undefined ? {} : { env: environment }),
    ...(strict === undefined ? {} : { strict }),
    ...(directory === undefined ? {} : { directory }),
  });

  // 2. Resolve the intended project directory, through the shared resolver so the precedence is not re-implemented here.
  //    An explicit positional path wins over `--cwd` and is never silently replaced by the working directory — running
  //    against a different project than the one named is the worst possible failure mode for a health check.
  const resolved = await application.discovery.resolveWorkingDirectory({
    argument: directory,
    option: options.cwd,
  });

  // 3. One call. Planning, isolation, timeouts, prerequisite skips and aggregation are the engine's; the signal is
  //    forwarded as given, so an interrupted run still answers with what it established. It is passed unconditionally
  //    because `CommandContext.signal` is always present — the program creates one controller per action — so there is no
  //    absent case to branch on.
  const run = await application.doctor.run({
    root: resolved.directory,
    categories: parsed.categories,
    strict: parsed.strict,
    signal,
  });

  // 4. Render once, through exactly one format. Nothing is written before this point, which is what makes
  //    `qat doctor --format json` safe to pipe: the document is the only thing on that stream.
  reportResult(
    {
      lines: [
        ...reportLines(run.assessment, run.assessment.configuration),
        ...doctorReportLines(run.report, run.summary),
      ],
      // Wrapped rather than bare, so a field can be added to the document without changing the shape a consumer parses
      // today. The assessment and the report travel as themselves — no assertion needed, because the port already
      // declares exactly these types.
      document: {
        assessment: run.assessment,
        report: run.report,
        summary: run.summary,
      },
    },
    { json },
  );

  // 5. One status, from the module that owns the rule. A blocked project has been described above, and the exit status
  //    says the command failed without saying anything twice.
  return exitCodeForDoctorRun({
    blocking: run.blocking,
    assessmentCode: exitCodeFor(run.assessment),
  });
}

// ---------------------------------------------------------------------------
// Narrowing
//
// These convert `commandOptions` — typed `unknown` by the parser — into the shapes `options.ts` accepts. They do not
// decide whether a value is *valid*: `--strict` spelled `"maybe"` reaches `readStrict` and is refused there, in the one
// place that knows the accepted spellings. The only exception is `readFlag`, which cannot pass an unrepresentable value
// through its own return type, so it refuses with the same message the parser would produce.
// ---------------------------------------------------------------------------

/**
 * Reads a string-valued command option.
 *
 * Every option this command declares takes a value, so a string is the only thing the parser can produce; the guard
 * exists because the type says otherwise. An absent or non-string value is passed through as `undefined`, which the
 * parser reads as "not supplied".
 */
function readString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

/**
 * Reads a boolean flag.
 *
 * Absent means "off". Anything else must be one of the spellings a flag can legitimately arrive as — `true` from the
 * parser, or a string from a programmatic caller — because a flag whose value nobody can interpret is a typo, not a
 * preference.
 */
function readFlag(value: unknown): boolean | undefined {
  if (value === undefined) return undefined;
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

/**
 * Describes a rejected value for a message, without stringifying it blindly.
 *
 * `String(value)` on anything structured yields "[object Object]", which is the one thing a diagnostic must not print: it
 * names neither the typo nor the type. So strings are quoted and bounded, primitives are shown as themselves, and
 * structures are described by shape.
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

  return typeof value; // symbol
}

/**
 * Normalises a repeatable option into a list of raw values.
 *
 * `typeof` rather than `Array.isArray` for the leading check: the union here is `string | unknown[] | undefined`, and
 * `Array.isArray` narrows the true branch to `any[]`, erasing the element type — the trap that produced the unsafe-`any`
 * errors this file has already been through once.
 *
 * Comma-separated values are split because that is the habit people bring to a repeatable flag, and accepting it costs
 * one `flatMap` rather than one confused user. Unknown categories survive this function untouched; refusing them is
 * `parseDoctorOptions`' job, and it can name the valid set because it owns it.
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
 * The definition the registry registers.
 *
 * The body lives above and the metadata lives in `contract.ts`, so the two cannot drift: re-exporting here is the whole
 * of the wiring, and `commands/doctor.ts` re-exports this value unchanged.
 */
export { doctorCommand } from "./contract.js";
