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
 * That is not ceremony. A handler allowed to import the engine directly could run four of the nine steps a diagnostic
 * needs and print a report that never happened, and the import would look as innocent as this one did.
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
 */
import { CheckCategory } from "../../core/application/checks.js";
import { ExitCode } from "../../core/errors/index.js";
import type { CommandDefinition } from "../contracts.js";
import {
  doctorReportLines,
  exitCodeFor,
  reportLines,
} from "../output/diagnostics.js";
import { reportResult } from "../output/report.js";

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
  examples: [
    "qat doctor",
    "qat doctor ./packages/api",
    "qat doctor --category cypress-installation",
    "qat doctor --strict --json",
  ],
  async run({ application, arguments: values, options }) {
    // Resolved before anything is read, and by the shared resolver rather than here. A command that worked out its own
    // precedence would eventually work it out slightly differently from its neighbours, and an invalid directory would
    // reach the service before anyone noticed — turning a bad argument into a misleading report about a project.
    const { directory } = await application.discovery.resolveWorkingDirectory({
      argument: values["directory"],
      option: options.cwd,
    });

    // One call. Whether an assessment is produced, how evidence is gathered, in what order checks run and how the
    // counts are derived are all decided behind this port; a handler that knew the order could get it wrong.
    const run = await application.doctor.run({
      root: directory,
      categories: categoriesOf(options.category),
      strict: options.strict === true,
    });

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
      { json: options.json === true },
    );

    // The report is the message. A blocked project has been described above, and the exit status says the command
    // failed without saying anything twice. Two independent refusals are combined rather than translated: an unusable
    // directory and an unmet health condition are different questions that happen to share a status.
    return run.blocking ? ExitCode.InvalidInput : exitCodeFor(run.assessment);
  },
};

/**
 * Validates the requested categories against the closed set the contract declares.
 *
 * The set comes from `CheckCategory` — the same constant the catalogue and the report use — rather than from a list
 * restated here or imported from the engine. A category therefore cannot exist in one place and not the other.
 *
 * An unknown value is a defect in the argument rather than a condition of a project, and is raised the way the rest of
 * the CLI raises bad input. An empty selection means "no filter", which is what a user typing `qat doctor` expects.
 */
function categoriesOf(selection: unknown): readonly CheckCategory[] {
  if (selection === undefined) return [];

  const requested = Array.isArray(selection) ? selection : [selection];
  const known = new Set<string>(Object.values(CheckCategory));

  const categories = requested.map((value) => {
    if (!isCategory(value, known)) {
      throw new RangeError(
        `Unknown category "${String(value)}". Known categories: ${[...known].sort().join(", ")}.`,
      );
    }

    return value;
  });

  return [...new Set(categories)];
}

/** A type predicate rather than a cast, so the narrowing is proved by the membership test beside it. */
function isCategory(
  value: unknown,
  known: ReadonlySet<string>,
): value is CheckCategory {
  return typeof value === "string" && known.has(value);
}
