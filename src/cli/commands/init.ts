/**
 * `qat init`.
 *
 * Creates a project's QAT configuration, or explains why it did not. The command's whole job is to decide *who* is asked
 * the question and *how* the answer is presented; every decision about whether the directory is a suitable project, what
 * the file should contain and whether anything is already there belongs to the service behind the port.
 *
 * ## It writes one file, and only that file
 *
 * The framework's own configuration is never read for editing, never rewritten and never moved. No directory is created:
 * a project that has been initialised but never run contains exactly one more file than it did before, and nothing else.
 * A command that scaffolded a tree of empty output folders would look helpful and would be the first thing anyone
 * deleted.
 *
 * ## It is create-only, and "already there" is two different conditions
 *
 * Nothing is ever repaired, merged into, or replaced. What happens when a `qat.config.json` is already present depends on
 * which of two things it is, and conflating them is how this section once came to contradict the status table below:
 *
 *   • **a readable configuration at the expected path** — the postcondition a caller cares about already holds, so the
 *     command reports what it found and succeeds. A provisioning script that runs `qat init` twice must not fail on the
 *     second run.
 *   • **anything else at that path** — unreadable, malformed, or a directory sitting on the name — is something in the way
 *     that only a person can resolve, so the command reports what it found and fails. A script that continued past it
 *     would be operating on a file it did not understand.
 *
 * ## The positional is part of the contract, and declaring it is what makes it real
 *
 * The handler reads `values['directory']`, and that read is necessary but not sufficient: a command that does not
 * *declare* the argument never receives one, because the parser rejects the extra word before the handler is called. The
 * symptom is not a wrong directory — it is `too many arguments for 'init'`, on every invocation that names one, alongside
 * an example in this very file that could not run.
 *
 * Both halves have to exist, and they are asserted in different places: the declaration by
 * `tests/unit/cli/commands/init/resolution.test.ts`, and the behaviour by `tests/e2e/init.test.ts`.
 *
 * ## It does not throw for a project condition
 *
 * A directory with no Cypress configuration, one in a format nothing reads, a configuration where the framework does not
 * load it: all of those are conditions worth describing, and an exception describes none of them. This is the same
 * division `qat doctor` makes, and for the same reason.
 *
 * The one failure that still arrives as an error is a directory that does not exist. That is a defect in the argument
 * rather than a property of a project, and it is raised by the shared resolver before this handler does anything.
 *
 * ## Where the presentation lives
 *
 * In `../output/initialisation.js`, as a pure function over the result. A command that built its own strings would
 * eventually disagree with the report beside it about a label or a blank line, and the disagreement would be invisible
 * until somebody compared two outputs.
 *
 * ## Why this command resolves a format and `doctor` does not
 *
 * `doctor` has `--format`, so the precedence between it and the program-wide `--json` switch is a three-way decision and
 * lives in that command's `options.ts`. `init` has no format option: the switch is its only input, so the two cases are
 * `--json` or nothing and the translation is one expression here. Both commands hand `reportResult` the *format*, never a
 * boolean — a boolean is a polarity that every layer has to agree on, and this file was the second place that stopped
 * agreeing.
 */
import { InitialisationOutcome } from "../../core/application/initialisation.js";
import { ExitCode } from "../../core/errors/index.js";
import type { CommandDefinition } from "../contracts.js";
import { initialisationLines } from "../output/initialisation.js";
import { reportResult } from "../output/report.js";

/**
 * The status each outcome earns.
 *
 * Declared as a frozen `Record` over the outcome union so that adding an outcome without deciding its status is a compile
 * error rather than a runtime `undefined` handed to the process. One mapping, from one field: everything that decided *why*
 * a result came out this way is already on the result.
 *
 * `already-initialised` earns success. The postcondition a caller cares about — this project has a QAT configuration — is
 * true, and a provisioning script that runs `qat init` twice must not fail on the second run. The status answers "is the
 * project configured", not "did this particular call do the work".
 *
 * `existing-configuration` earns failure even though the project may be perfectly healthy: something is in the way that
 * only a person can resolve, and a script that continued past it would be operating on a file it did not understand. The
 * difference between the two outcomes is the difference between *a file QAT can read* and *something at that path*, and
 * it is the only reason they are separate outcomes at all.
 *
 * `project-not-usable` shares the invalid-input status because both cases end the same way for a caller: the command did
 * not do what was asked, and no amount of re-running it will help. The distinction that matters to the reader is in the
 * codes the service returned, which the rendered message carries.
 */
const STATUS: Readonly<Record<InitialisationOutcome, ExitCode>> = Object.freeze(
  {
    [InitialisationOutcome.Created]: ExitCode.Success,
    [InitialisationOutcome.AlreadyInitialised]: ExitCode.Success,
    [InitialisationOutcome.ExistingConfiguration]: ExitCode.InvalidInput,
    [InitialisationOutcome.ProjectNotUsable]: ExitCode.InvalidInput,
  },
);

export const initCommand: CommandDefinition = {
  name: "init",
  summary: "Create a QAT configuration for this project",
  description: [
    "Writes qat.config.json at the project root so the project can be inspected and run. The file contains only the two settings that have no default — the configuration version and the framework — because everything else is documented and filled in when a command needs it.",
    "Requires a directory QAT recognises as a Cypress project. Never modifies the framework's own configuration, never creates an output directory, and never replaces a qat.config.json that is already present — a readable one is reported and left alone, and anything else at that path is refused.",
  ].join("\n\n"),
  /**
   * Declared, because the handler's `values['directory']` can only be populated by an argument the parser knows about.
   *
   * Optional rather than required: the overwhelmingly common invocation is `qat init` from inside the project, and
   * demanding a path would turn the ordinary case into a ceremony. The two are the same directory when no path is named,
   * which is what the resolver below decides.
   */
  arguments: [
    {
      name: "directory",
      description:
        "project to initialise; overrides --cwd, and defaults to the working directory",
      required: false,
    },
  ],
  examples: ["qat init", "qat init ./packages/api", "qat init --json"],
  async run({ application, arguments: values, options }) {
    // Resolved before anything is inspected, and by the shared resolver rather than here. A command that worked out its
    // own precedence would eventually work it out slightly differently from its neighbours, and an invalid directory
    // would reach the service before anyone noticed — turning a bad argument into a misleading statement about a
    // project.
    //
    // No parse step to bypass, unlike `doctor`: this command has no options of its own beyond the program switch, so the
    // resolver *is* the validator and there is no second place for a directory to be read.
    const { directory } = await application.discovery.resolveWorkingDirectory({
      argument: values["directory"],
      option: options.cwd,
    });

    // One call. The service judges the project, checks the path, generates, validates and creates; this handler learns
    // only which of the four outcomes occurred. Passing the program switch down would hand presentation to a layer that
    // has no business forming a sentence for a terminal.
    const result = await application.initialisation.initialise(directory);

    reportResult(
      {
        // The rendered lines are the human answer and are omitted entirely under `json`, which is what keeps a redirected
        // stdout parseable.
        lines: initialisationLines(result),
        // The document is the result itself, wrapped rather than bare, so a later field can be added without changing the
        // shape a consumer parses today — and so an unknown outcome cannot be represented.
        document: { initialisation: result },
      },
      // The format, not a boolean. `init` has no `--format`, so the program switch is the only thing that can name one;
      // the other case is the default the renderer prints as lines. `reportResult` branches on this once and owns the
      // choice of stream.
      { format: options.json === true ? "json" : "pretty" },
    );

    // The report is the message: a refusal has already printed its codes, its files and its remedies, and the status says
    // the command failed without saying anything twice.
    return STATUS[result.outcome];
  },
};
