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
 * The format took three attempts, and the third is the one that removed the mechanism rather than fixing it:
 *
 *   1. read `json` from the raw string while validation ran on a copy          → an accepted spelling could disagree
 *   2. moved the decision here, with `readFormat` returning an absent format     → the program switch was lost in the move
 *   3. `--json` became an *input* to the parser, which now returns a total format → this file computes nothing
 *
 * The second attempt is the instructive one. A boolean was computed here from two values that the parser had already
 * reconciled, so when the reconciliation changed, this file's arithmetic silently kept producing `false` — and the
 * renderer, handed `{ json: false }`, wrote the human report while every consumer downstream tried to parse it. There is
 * no boolean left to be wrong: `parsed.format` is a value this file passes through untouched, and the renderer branches
 * on it once, in the one place that owns the choice of stream.
 *
 * ## Every validated option is used
 *
 * `--env` used to be read, validated and then dropped: it never reached `doctor.run`. An option that is accepted, checked
 * and discarded is worse than one that is not offered, because the report then describes an environment nobody selected
 * and the flag appears to have worked. It is forwarded below, and the port member it feeds is `environment`.
 *
 * The same rule reaches the positional argument, which used to be the one value this file passed *around* the parser
 * rather than through it: `directory` went into `parseDoctorOptions` for validation and then the raw value was handed to
 * the resolver. Whatever normalisation the parser performed was discarded, which is the `--env` defect wearing different
 * clothes. Step 2 now uses `parsed.directory`, and if the parser does not expose it that is a compile error rather than a
 * silent second reading.
 *
 * ## Narrowing refuses, it never drops
 *
 * The helpers at the bottom convert `commandOptions` — typed `unknown` — into the shapes `options.ts` accepts. They do not
 * decide whether a value is *valid*: `--strict` spelled `"maybe"` reaches `readStrict` and is refused there, in the one
 * place that knows the accepted spellings.
 *
 * What they must never do is discard a value they cannot represent. `readFlag` learned that first and refuses with a
 * `DoctorOptionError`; `readOptionString` now does the same, because a `--format` that arrived as a non-string used to
 * become `undefined` — and `undefined` reads downstream as "not supplied", so the run quietly produced the human report
 * the caller did not ask for. Both refusals raise the command's single usage error, so a caller can still branch on "I
 * typed something wrong" exactly once.
 *
 * ## The status is decided once, from two facts that answer different questions
 *
 * A blocked run exits non-zero, an internal defect is never rebadged, and neither is ever `TestsFailed`. That rule lives
 * in `exitCodeForDoctorRun`. It takes the verdict — what the report says about the project — together with `blocking` —
 * whether this process should fail, strict already applied by the layer that owns that opinion. Strictness is
 * deliberately not passed here: `blocksRun` already applied it, and a second application in the command is how one flag
 * comes to mean two things.
 *
 * The two are cross-checked rather than merged. A `blocked` verdict with `blocking: false` is two layers disagreeing
 * about whether the project may run, and it becomes an internal fault rather than a silent success.
 *
 * ## One error class per command
 *
 * Every usage mistake this command can produce is a `DoctorOptionError`, including the ones this file raises itself for a
 * value it cannot represent. That is not tidiness: the bootstrap selects the exit category from the error's type or code,
 * so two classes for one category of mistake is two exit statuses for one kind of failure — and a caller cannot branch on
 * "I typed something wrong" if the command reports it two ways.
 *
 * ## It catches nothing
 *
 * A usage error and an application error both propagate to the CLI bootstrap, the single place that maps an error
 * category to an exit code and renders it. A command that adjudicates its own errors is a command whose exit behaviour
 * drifts from every other command's.
 */
import { QatOperation } from "../../../core/application/validation.js";
import type { ExitCode } from "../../../core/errors/index.js";
import type { CommandContext } from "../../contracts.js";
import { doctorReportLines, reportLines } from "../../output/diagnostics.js";
import { reportResult } from "../../output/report.js";

import { exitCodeForDoctorRun } from "./exit-code.js";
import { DoctorOptionError, parseDoctorOptions } from "./options.js";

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
  //
  // The positional is read straight from the parser's own type rather than through a narrowing helper: the parser types
  // it `string | undefined`, so there is nothing to narrow and a helper here would only add a second place that could
  // disagree about what a directory argument may be.
  const directory = values["directory"];
  const environment = readOptionString("env", commandOptions["env"]);
  const explicitFormat = readOptionString("format", commandOptions["format"]);
  const strict = readFlag(commandOptions["strict"]);
  const category = toStringList(commandOptions["category"]);

  // 1. Validate before any work. A mistyped flag must fail instantly rather than after a diagnostic run the user then has
  //    to repeat. `category` is always supplied — an empty list means "no filter", which is how the parser reads it — so
  //    the one exhaustive validation path covers the repeatable flag as well.
  //
  //    `json` is forwarded rather than resolved here. Format can arrive two ways — `--format` belongs to this command,
  //    `--json` belongs to the program — and the parser is the only function that receives both, so it is the only one
  //    that can apply the precedence. `parsed.format` below is therefore total, and this file never asks whether a
  //    format was given.
  const parsed = parseDoctorOptions({
    category,
    json: options.json === true,
    ...(explicitFormat === undefined ? {} : { format: explicitFormat }),
    ...(environment === undefined ? {} : { env: environment }),
    ...(strict === undefined ? {} : { strict }),
    ...(directory === undefined ? {} : { directory }),
  });

  // 2. Resolve the intended project directory, through the shared resolver so the precedence is not re-implemented here.
  //    An explicit positional path wins over `--cwd` and is never silently replaced by the working directory — running
  //    against a different project than the one named is the worst possible failure mode for a health check.
  //
  //    `parsed.directory` and not `directory`: the parser is the only place a directory argument is validated or
  //    normalised, and handing the resolver the raw value would discard whatever it decided. If the parser does not
  //    expose the field, that is a compile error to fix in the parser — not a reason to read the value a second time.
  const resolved = await application.discovery.resolveWorkingDirectory({
    argument: parsed.directory,
    option: options.cwd,
  });

  // 3. One call. Planning, isolation, timeouts, prerequisite skips and aggregation are the engine's; the signal is
  //    forwarded as given, so an interrupted run still answers with what it established. It is passed unconditionally
  //    because `CommandContext.signal` is always present — the program creates one controller per action — so there is no
  //    absent case to branch on.
  //
  //    `environment` is forwarded rather than validated and dropped. A selected profile changes which environment checks
  //    have anything to say, so a report produced without it would describe a project nobody asked about. Note the name
  //    asymmetry: `env` is the flag's spelling in `argv`, `environment` is the field `DoctorOptions` exposes. The parser
  //    is the only place that translation happens, and the handler must use the field name it returns.
  const run = await application.doctor.run({
    root: resolved.directory,
    categories: parsed.categories,
    strict: parsed.strict,
    ...(parsed.environment === undefined
      ? {}
      : { environment: parsed.environment }),
    signal,
  });

  // 4. The verdict, read once from the gate that answers "may this be executed". The execute gate judges the project's
  //    shape and the run's outcomes together, so this is the same word the report prints and the same word a consumer
  //    reads out of the document. It is deliberately strict-free: `--strict` must move the status without moving a single
  //    character of the report.
  const verdict = run.assessment.gates[QatOperation.Execute].readiness;

  // 5. Render once, through exactly one format. Nothing is written before this point, which is what makes
  //    `qat doctor --format json` safe to pipe: the document is the only thing on that stream.
  //
  //    The format is passed through, not interpreted. `reportResult` branches on it once and owns the choice of stream;
  //    a boolean computed here sat between the resolver and the renderer with nothing to do but be wrong.
  reportResult(
    {
      lines: [
        ...reportLines(run.assessment, run.assessment.configuration),
        ...doctorReportLines(run.report, run.summary),
      ],
      // Wrapped rather than bare, so a field can be added to the document without changing the shape a consumer parses
      // today. `verdict` is first because it is the one field a consumer usually wants: without it, answering "did this
      // project pass" means knowing that the execute gate is where readiness lives, and every consumer would hard-code
      // that knowledge. The assessment and the report travel as themselves — no assertion needed, because the port
      // already declares exactly these types.
      document: {
        verdict,
        assessment: run.assessment,
        report: run.report,
        summary: run.summary,
      },
    },
    { format: parsed.format },
  );

  // 6. One status, from the module that owns the rule. `run.blocking` is the single strict-aware decision — computed
  //    where `blocksRun` lives, not re-derived from `parsed.strict` here — and `verdict` is what the report prints. They
  //    answer different questions, so both are passed and the module refuses to let them contradict each other. Passing
  //    `summary` and `strict` instead would make this file the second place where strictness is applied, and two places
  //    that both decide whether warnings block are two places that eventually disagree.
  return exitCodeForDoctorRun({
    verdict,
    blocking: run.blocking,
  });
}

// ---------------------------------------------------------------------------
// Narrowing
//
// These convert `commandOptions` — typed `unknown` by the parser — into the shapes `options.ts` accepts. They do not
// decide whether a value is *valid*: `--strict` spelled `"maybe"` reaches `readStrict` and is refused there, in the one
// place that knows the accepted spellings.
//
// What they do decide is that a value with no representation in the parser's input type is refused rather than dropped.
// A dropped value is indistinguishable downstream from an absent one, which is how `--format` arriving as a non-string
// used to produce the human report while the caller waited for a document.
// ---------------------------------------------------------------------------

/**
 * Reads a string-valued command option, refusing anything a string cannot represent.
 *
 * Absent stays absent. A string is returned untouched for the parser to validate. Anything else raises the command's
 * single usage error, naming the option — because the alternative, returning `undefined`, tells every consumer
 * downstream that the flag was never supplied.
 *
 * The name is a parameter so the message names the flag the user typed rather than the field this layer calls it.
 */
function readOptionString(option: string, value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "string") return value;

  throw new DoctorOptionError([
    {
      option,
      value: describeValue(value),
      message: `"--${option}" takes a value.`,
      hint: `Use --${option} <value>, or omit it.`,
    },
  ]);
}

/**
 * Reads a boolean flag, forwarding anything it cannot represent.
 *
 * Absent stays absent and a boolean stays boolean; a string is forwarded untouched so `readStrict` — the module that owns
 * the accepted spellings — is the one that judges it. Only a value with no representation at all in the parser's input
 * type is refused here, and it is refused as the same error the parser raises, because a second error class for the same
 * category of mistake is a second exit status for it.
 */
function readFlag(value: unknown): boolean | string | undefined {
  if (value === undefined) return undefined;
  if (typeof value === "boolean" || typeof value === "string") return value;

  throw new DoctorOptionError([
    {
      option: "strict",
      value: describeValue(value),
      message: '"--strict" does not take a value.',
      hint: "Use --strict to enable it, or omit it.",
    },
  ]);
}

/**
 * Describes a rejected value for a message, without stringifying it blindly.
 *
 * `String(value)` on anything structured yields "[object Object]", which is the one thing a diagnostic must not print: it
 * names neither the typo nor the type. So strings are quoted and bounded, primitives are shown as themselves, and
 * structures are described by shape.
 *
 * `JSON.stringify` on the string rather than bare interpolation, because it escapes newlines and quotes — a rejected
 * value carrying either would otherwise be able to break the line it is printed on.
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
 * `Array.isArray` narrows the true branch to `any[]`, erasing the element type — the trap that produced the unsafe `any`
 * errors this file has already been through once.
 *
 * Comma-separated values are split because that is the habit people bring to a repeatable flag, and accepting it costs
 * one `flatMap` rather than one confused user. Unknown categories survive this function untouched; refusing them is
 * `parseDoctorOptions`' job, and it can name the valid set because it owns it.
 *
 * A non-array, non-string value yields an empty list, which the parser reads as "no filter". That is deliberate and not
 * the silent-drop this file refuses elsewhere: the parser's *empty list* is a defined input meaning "all categories",
 * whereas a dropped `--format` silently changed the output format. The distinction is that one has a meaning and the
 * other had none.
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
