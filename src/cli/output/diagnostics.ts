/**
 * Presenting an assessment.
 *
 * Pure functions over a value: an assessment in, lines or a status out. No stream, no clock, no
 * filesystem, which is what lets the report shape be tested without launching a CLI and lets the same
 * shape be reused by a future report generator that wants to print what a terminal prints.
 *
 * ## Why the presentation lives here and not in the command
 *
 * A command handler that builds its own strings will eventually disagree with its neighbour — a label
 * here, a blank line there — and the disagreement is invisible until someone compares two outputs. One
 * module means one answer to "what does QAT's report look like", and the command stays the six lines
 * that decide *when* to print.
 *
 * ## Why the output locations are in the report
 *
 * Defaults and anchoring are invisible in a configuration file: the reader wrote nothing, or wrote a
 * relative path, and the tool chose an absolute one. A report that does not say where reports and
 * evidence will land leaves the most consequential decision of the run undocumented — and the first
 * time it matters is the first time it is wrong.
 *
 * ## One renderer, three vocabularies
 *
 * The finding block, the label column and the padding are exported rather than private, because a
 * second reporter (the initialisation command) prints findings from a different vocabulary: a project
 * finding carries the detection and validation codes, a configuration finding carries the schema's.
 * Their code unions do not overlap and must not be merged — a schema code reaching a gate that can
 * never produce one would be a type that lies. Their *shape* is identical, and a block renderer needs
 * the shape. Without the export, the alternative is a copy of this function in the file next door,
 * which is exactly the drift this module exists to prevent.
 *
 * The doctor's outcomes are a third vocabulary again, and they are *not* squeezed into
 * `RenderableFinding`. An outcome is a check with a status — passed, warned, failed or skipped — and a
 * skipped outcome has no finding at all. Flattening that into four optional strings would lose the
 * distinction between "this check found nothing" and "this check never ran", which is the distinction
 * the whole catalogue is built on.
 *
 * ## Two indents, two jobs
 *
 * A summary row is a label and a value on one line, aligned into a column. A finding block is a header
 * with a body: the code stays flush so the codes form one scannable column, and everything describing
 * it hangs two spaces beneath. Both are asserted positionally in
 * `tests/unit/cli/diagnostics.test.ts`, because whitespace that nothing checks is whitespace that
 * drifts.
 *
 * ## Plain ASCII
 *
 * No em dash, no arrow, no bullet. They render correctly in a document and become mojibake in a console
 * using a legacy code page, and the reader who gets a broken character has no way to tell whether the
 * tool is broken. A colon and two spaces cost nothing.
 *
 * ## What this module does not decide
 *
 * Whether the project is usable, what the findings mean, and what any of them should say. It reads a
 * diagnosis, a gate, a resolved configuration and a check report, and lays them out. The only judgement
 * it makes is the exit status, and even that is a mapping from one field rather than a rule.
 */
import {
  CheckStatus,
  type CheckOutcome,
  type CheckSummary,
  type DoctorReport,
} from "../../core/application/checks.js";
import type {
  ResolvedEnvironment,
  ResolvedProjectConfiguration,
} from "../../core/application/configuration.js";
import {
  QatOperation,
  isExecutable,
  type ProjectAssessment,
} from "../../core/application/validation.js";
import { Framework } from "../../core/domain/index.js";
import { ExitCode } from "../../core/errors/index.js";

/**
 * Width of the label column: ten, plus one separator space added by `row`.
 *
 * Sized for the labels that dominate the report, not for the longest one. `compatibility` is thirteen characters and
 * therefore cannot fit; `padEnd` leaves it untouched and it takes its single separator space, so its value starts at
 * column 14 while every other value starts at 11.
 *
 * That one crooked row is deliberate, and `tests/unit/cli/diagnostics.test.ts` asserts the exact column of three values
 * so it cannot change silently. Widening the column to thirteen would align that row and push the other eight three
 * columns to the right — nine lines of extra whitespace in every report ever printed, to tidy a row nobody reads twice.
 *
 * Adding a longer label is therefore a decision rather than an accident: it costs exactly one misaligned row, and the
 * test says so.
 *
 * Exported for the second reporter, so both blocks put their values in the same column. A copy of `padEnd(10)` in
 * another module would agree today and disagree after the first edit.
 */
export const LABEL_WIDTH = 10;

/** One label/value row, in the shared column. */
export function row(label: string, value: string): string {
  return `${label.padEnd(LABEL_WIDTH)} ${value}`;
}

/**
 * The part of a finding a block renderer needs, and nothing else.
 *
 * Structural on purpose. `AnyDiagnosticFinding` and the initialisation module's finding type carry
 * different code vocabularies — one covers detection and validation, the other adds the schema's — and
 * their unions cannot be merged without a code being representable somewhere it can never come from.
 * What they do share is four fields and a severity, and that is the whole of a block's input.
 *
 * `code` and `severity` are `string` here rather than unions: the renderer prints them, so a narrower
 * type would force this file to know about codes it does not produce.
 */
export interface RenderableFinding {
  readonly code: string;
  readonly severity: string;
  /** One sentence, naming the field and never quoting a configured value. */
  readonly explanation: string;
  readonly path?: string;
  readonly remediation?: string;
}

/**
 * One block per condition, in the order the gate lists them.
 *
 * The code comes first because it is the thing a reader quotes in a bug report and the thing a script
 * greps for. The severity is beside it rather than as a separate heading, because a reader scanning for
 * the word `error` should find it without reading a sentence first.
 *
 * The detail lines are indented two spaces and the header is not. That keeps the left column a
 * scannable list of codes: a reader running an eye down the report sees `QAT-V001`, `QAT-D005`,
 * `QAT-D010` in one straight line, while the sentences that explain them hang beneath their code
 * instead of competing with it. With two conditions in one report the difference stops being cosmetic.
 *
 * `at:` and `fix:` align their values with each other, so the two detail lines read as one column
 * rather than as two stray sentences.
 *
 * Both are omitted when absent rather than printed empty: a line saying `at: (none)` is noise, and a
 * consumer parsing a report should be able to tell "no file" from "a file named (none)".
 */
export function findingBlock(finding: RenderableFinding): readonly string[] {
  return [
    `${finding.code} ${finding.severity}`,
    `  ${finding.explanation}`,
    ...(finding.path === undefined ? [] : [`  at:  ${finding.path}`]),
    ...(finding.remediation === undefined
      ? []
      : [`  fix: ${finding.remediation}`]),
  ];
}

/** Who the project is, what was found about the framework, and what that adds up to. */
function summary(assessment: ProjectAssessment): readonly string[] {
  const { identity, framework, detection, compatibility } =
    assessment.diagnosis;
  const installation = framework.installation;
  const declaration = framework.declaration;

  return [
    row("project", identity.name),
    row("root", identity.root),
    // The status, not the version: the project's own name is already on the `project` line, and its
    // version is on the `framework` line when it is installed. This answers the question the status
    // exists for — could the manifest be read at all.
    row("package", identity.packageMetadata),
    row(
      "framework",
      installation === undefined
        ? `${Framework.Cypress} (not installed)`
        : `${installation.framework} ${installation.version} (${installation.source} install)`,
    ),
    row(
      "declared",
      declaration === undefined
        ? "nowhere in this package"
        : `${declaration.section} (${declaration.range})`,
    ),
    row("config", framework.configuration ?? "(none)"),
    row("detection", detection),
    row("compatibility", compatibility),
    // Last, because it is the conclusion the lines above argue for — and the one line a script or a
    // reader looks for.
    row("result", assessment.gates[QatOperation.Execute].readiness),
  ];
}

/**
 * Which environment a run will use, and whether the tool chose it.
 *
 * The four cases are worded differently on purpose. "The only one declared" tells an operator that
 * declaring a second environment will stop this being automatic, and "none selected" tells them the run
 * has no target at all: that sentence is the one thing this report can say that saves a failure later,
 * so it says what to do as well as what is missing.
 */
function environmentText(environment: ResolvedEnvironment): string {
  switch (environment.origin) {
    case "configured":
      return `${environment.name} (from defaultEnvironment)`;
    case "declared":
      return `${environment.name} (the environment named "default")`;
    case "sole":
      return `${environment.name} (the only one declared)`;
    case "none":
      return "none selected; declare one, or set defaultEnvironment";
  }
}

/**
 * Where this run will write, and against which environment.
 *
 * Absolute paths only. The configured form is deliberately not repeated beside them: a line reading
 * `results/reports -> /work/proj/results/reports` is longer, harder to scan, and answers a question —
 * "what did I write?" — that the reader can answer by opening the file they just edited. What they
 * cannot answer alone is where the tool decided to land.
 *
 * These rows are label/value pairs, so they are not indented: the indent belongs to a finding's body,
 * not to a summary.
 */
export function configurationLines(
  configuration: ResolvedProjectConfiguration,
): readonly string[] {
  return [
    row("reports", configuration.reportsDirectory.absolute),
    row("evidence", configuration.evidenceDirectory.absolute),
    // Present only when the project or its configuration supplied one. The label is shortened to
    // `config` rather than `framework config` so it stays inside the column.
    ...(configuration.frameworkConfigFile === undefined
      ? []
      : [row("config", configuration.frameworkConfigFile.absolute)]),
    row("env", environmentText(configuration.environment)),
  ];
}

/**
 * The whole human-readable report.
 *
 * Summary, then where the run will write, then blocking conditions, then warnings. The configuration
 * block sits above the findings because it describes what will happen, not what is wrong with it; the
 * gate already orders blocking before warnings, and a reader who stops after the first finding block has
 * still read the reason the command failed.
 *
 * An empty list of findings adds nothing at all — not a heading, not a trailing blank line. A clean
 * report is the summary, one configuration block and no findings, which is what makes it recognisably
 * clean.
 *
 * The configuration argument is optional so a caller that has no resolved configuration — a run whose
 * configuration failed to load, and therefore has nowhere to write — produces exactly the report it
 * produced before. It is not a default: absence means "not known", and the report then says nothing
 * rather than inventing a location.
 */
export function reportLines(
  assessment: ProjectAssessment,
  configuration?: ResolvedProjectConfiguration,
): readonly string[] {
  const { blocking, warnings } = assessment.gates[QatOperation.Execute];

  return [
    ...summary(assessment),
    ...(configuration === undefined
      ? []
      : ["", ...configurationLines(configuration)]),
    ...(blocking.length === 0 ? [] : ["", ...blocking.flatMap(findingBlock)]),
    ...(warnings.length === 0 ? [] : ["", ...warnings.flatMap(findingBlock)]),
  ];
}

/**
 * The status the command returns.
 *
 * A blocked project is invalid input to this command — it named a directory that cannot be used — so it
 * exits the way every other bad input does. Warnings exit zero: a manifest with no name is worth reading
 * and not worth failing somebody's pipeline over, and a tool that fails on advice is a tool people pass
 * `|| true` to.
 *
 * One mapping, from one field. Everything that decided *why* the project is blocked has already been
 * recorded on the findings, so this function has nothing left to judge.
 */
export function exitCodeFor(assessment: ProjectAssessment): ExitCode {
  return isExecutable(assessment) ? ExitCode.Success : ExitCode.InvalidInput;
}

/* -------------------------------------------------------------------------- */
/* The catalogue's section                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The catalogue's section of the report.
 *
 * Only what a reader must act on is printed: passes are counted, not listed, because fifteen "passed"
 * lines bury the two that matter. Failures come first, then everything else that is not a pass, then the
 * counts — so a reader who stops after the first block has read the reason the command failed.
 *
 * The parameter is named `counts` rather than `summary` because this module already has a `summary`
 * function that renders the project description. Two things called `summary` in one file is the kind of
 * shadowing that compiles and then confuses the next reader for an afternoon.
 */
export function doctorReportLines(
  report: DoctorReport,
  counts: CheckSummary,
): readonly string[] {
  const notable = report.outcomes.filter(
    (outcome) => outcome.status !== CheckStatus.Passed,
  );
  const failing = notable.filter(
    (outcome) => outcome.status === CheckStatus.Failed,
  );
  const rest = notable.filter(
    (outcome) => outcome.status !== CheckStatus.Failed,
  );

  return [
    ...(failing.length === 0 ? [] : ["", ...failing.flatMap(outcomeBlock)]),
    ...(rest.length === 0 ? [] : ["", ...rest.flatMap(outcomeBlock)]),
    "",
    row("checks", tally(counts)),
  ];
}

/**
 * One check, laid out like a finding block.
 *
 * Four statuses, three shapes: a pass prints nothing, a skip prints its explanation because a skip with
 * no sentence is the least useful line in any report, and a warned or failed check prints the finding it
 * produced — code first, body indented, `at:` and `fix:` aligned under it.
 *
 * A skipped outcome has no `finding`, and that is not an inconvenience to be flattened away: it is the
 * difference between "this check looked and found nothing" and "this check never looked", which is the
 * distinction the catalogue exists to preserve.
 */
function outcomeBlock(outcome: CheckOutcome): readonly string[] {
  switch (outcome.status) {
    case CheckStatus.Passed:
      return [];

    case CheckStatus.Skipped:
      return [`${outcome.check} skipped`, `  ${outcome.explanation}`];

    default: {
      const { finding } = outcome;

      return [
        `${finding.code} ${outcome.status}`,
        `  ${finding.explanation}`,
        ...(finding.path === undefined ? [] : [`  at:  ${finding.path}`]),
        ...(finding.remediation === undefined
          ? []
          : [`  fix: ${finding.remediation}`]),
      ];
    }
  }
}

/** Plain ASCII, like the rest of this module: commas, not middots. */
function tally(counts: CheckSummary): string {
  return [
    `${counts.total} checks`,
    `${counts.byStatus[CheckStatus.Passed]} passed`,
    `${counts.byStatus[CheckStatus.Warned]} warned`,
    `${counts.byStatus[CheckStatus.Failed]} failed`,
    `${counts.byStatus[CheckStatus.Skipped]} skipped`,
  ].join(", ");
}
