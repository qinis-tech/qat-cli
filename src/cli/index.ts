#!/usr/bin/env node
/**
 * The process boundary.
 *
 * Resolves the version, builds the program, and turns whatever comes back into an exit code. It holds no
 * application logic and no command behaviour: everything it could have done lives in a command or in the
 * assembly.
 *
 * ## Exit codes
 *
 * Set by assignment, never by `process.exit()`. Calling exit truncates piped stdout, which loses the
 * message the user needs, and it is banned outside `src/core/process`. The code itself comes from
 * `exitCodeForError`, which derives it from the error's category — nothing here selects a number, so a
 * command that throws a different class of error cannot invent a different status for the same kind of
 * failure.
 *
 * ## Why Commander's errors are handled separately
 *
 * `exitOverride` makes the parser throw instead of exiting. A usage error (`--nope`) already carries a
 * good message that Commander has printed; wrapping it in this project's error rendering would print it
 * twice. So a `CommanderError` contributes an exit code and nothing else.
 *
 * ## Output
 *
 * This file writes nothing directly. Both failure paths go through the output module, so the format a
 * user sees for a damaged installation is the same format they see for a failed command — there is no
 * second, hand-written renderer here to keep in step.
 *
 * The format is a `format`, not a `json` boolean. At this layer the program-wide switch is the only input
 * — no command has run, so no `--format` exists to reconcile against it — and `reportError` branches on
 * the value once. A boolean would be a polarity for this file and the renderer to agree on, which is the
 * shape of defect that made `--json` a flag the help text advertised and the output ignored.
 */
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

import { CommanderError } from "commander";

import { createApplication } from "../app/index.js";
import {
  ExitCode,
  describeError,
  exitCodeForError,
} from "../core/errors/index.js";

import { COMMANDS } from "./commands/index.js";
import { reportError, type OutputFormat } from "./output/report.js";
import { createProgram, readGlobalOptions } from "./program.js";
import { resolveVersion } from "./version.js";

/**
 * The format a failure is rendered in.
 *
 * The program-wide switch is the only input available at this layer: the command either has not run yet, or
 * has failed before it could read a `--format` of its own. So the two cases are `--json` or nothing, and
 * that is the whole decision.
 *
 * Extracted rather than inlined twice, because the two call sites are three lines apart and a divergence
 * between them would mean a damaged installation reported in a different format from a failed command.
 */
function failureFormat(options: { readonly json?: boolean }): OutputFormat {
  return options.json === true ? "json" : "pretty";
}

async function main(): Promise<void> {
  // Resolved from this module's own directory rather than a fixed relative depth, so a change to the
  // output layout cannot silently point at a file that is not there. It runs before the program is built
  // because the version is program metadata.
  const { version } = await resolveVersion(
    dirname(fileURLToPath(import.meta.url)),
  );

  const program = createProgram(
    version,
    {
      createApplication: (overrides) => createApplication(overrides),
    },
    COMMANDS,
  );

  try {
    await program.parseAsync(process.argv);

    // Only defaulted, never forced. A command that has run tests is entitled to set `1`, and an
    // assignment here would silently overwrite it — which would make every failing run look like a
    // passing one.
    process.exitCode ??= ExitCode.Success;
  } catch (error) {
    if (error instanceof CommanderError) {
      // Help and version are not failures: the user asked for something and got it. Everything else the
      // parser rejects is a usage error, which the contract calls invalid input.
      process.exitCode =
        error.exitCode === 0 ? ExitCode.Success : ExitCode.InvalidInput;
      return;
    }

    const options = readGlobalOptions(program);

    reportError(describeError(error, { includeDiagnostics: options.debug }), {
      format: failureFormat(options),
    });

    process.exitCode = exitCodeForError(error);
  }
}

try {
  await main();
} catch (error) {
  // Reached before the program exists — a damaged installation, most likely, since nothing else can fail
  // this early. No options have been parsed, so `--json` cannot have been requested and the human form is
  // the only correct one. Written as a literal rather than through `failureFormat`, so that the absence of
  // options is visible at the call site rather than implied by a helper receiving `{}`.
  reportError(describeError(error), { format: "pretty" });

  process.exitCode = exitCodeForError(error);
}
