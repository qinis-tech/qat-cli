/**
 * Public surface of the `qat doctor` command.
 *
 * ## Re-exports, plus exactly one assembly step
 *
 * The convention next door — `src/cli/output/index.ts` — is that a barrel holds nothing to measure, so anything with
 * behaviour lives in a sibling where the coverage report can see it. That convention holds here with a single, stated
 * exception:
 *
 *     export const doctorCommand: CommandDefinition = { ...contract, run: runDoctorCommand };
 *
 * It is an object literal joining two things that must not know about each other. `contract.ts` is plain data that
 * `--help` and the golden tests compare without building an application, so it cannot carry a handler; `handler.ts` is the
 * behaviour under test, so it cannot carry the option table. Something has to say "these two are the same command", and this
 * file is the only place that knows both without knowing the application. The literal is one line; every decision it joins is
 * measured in its own suite.
 *
 * ## What crosses this boundary, and what does not
 *
 * The registry needs one thing: the definition. Tests need the pieces they drive directly. Everything else stays internal, and
 * staying internal is deliberate — a layout constant or a narrowing helper exported here becomes part of the CLI's surface
 * forever, to be depended on by files with no business knowing it exists.
 *
 * Nothing in this folder imports `diagnostics/**`, and this barrel is where that rule would be easiest to break by accident:
 * the report type arrives on the application port, and the renderers come from `output/`. If a future export here would need
 * the diagnostics layer, the answer is a port, not an import.
 *
 * ## Who names this folder
 *
 * `src/cli/commands/index.ts` imports `./doctor/index.js` — the folder, explicitly. There is no `commands/doctor.ts` beside it
 * any more: a file and a folder of the same name both resolve, the file wins, and that is how a registry spent several releases
 * importing a command whose replacements were never reached.
 */
import type { CommandDefinition } from "../../contracts.js";

import { doctorCommand as contract } from "./contract.js";
import { runDoctorCommand } from "./handler.js";

/**
 * The registered definition.
 *
 * Contract data plus a `run` that reads the application it is handed — no globals, no environment reads, no application
 * constructed at import time. That is what lets `commands/index.ts` stay a frozen list that `--help` and the golden tests
 * compare as plain data.
 *
 * The annotation is load-bearing rather than decorative: `CommandDefinition` is what makes a missing `run` a compile error at
 * this line instead of a command that appears in `--help` and does nothing when invoked.
 */
export const doctorCommand: CommandDefinition = {
  ...contract,
  run: runDoctorCommand,
};

/**
 * The command body, exported because it is the unit the handler tests drive: given a context and a fake application, it must
 * produce exactly one written result and one status. The definition above is what ships; this is what is measured.
 */
export { runDoctorCommand };

/**
 * Parsing, exported because the rules deserve direct tests and because a caller assembling options programmatically should be
 * held to the same validation as one typing them.
 *
 * `DoctorOptionError` carries *every* rejected value, so the bootstrap can render them all instead of making the user fix one
 * typo per run.
 */
export {
  DoctorOptionError,
  parseDoctorOptions,
  validateDoctorOptions,
} from "./options.js";

export type {
  DoctorOptionIssue,
  DoctorOptionsResult,
  RawDoctorOptions,
} from "./options.js";

/**
 * The two shapes the rest of the command talks in: the resolved options the handler consumes, and the closed vocabularies the
 * contract publishes.
 *
 * `DoctorCategory` is an alias of `CheckCategory` rather than a list of its own — one vocabulary, defined once in
 * `core/application/checks` — so a caller that has a `CheckCategory` has everything it needs.
 */
export type {
  DoctorCategory,
  DoctorFormat,
  DoctorOptions,
} from "./contract.js";

/**
 * Option and argument metadata, exported for the tests that assert the table and for any future help renderer that wants to
 * describe this command outside the program. `program.ts` itself does not need them: it reads `doctorCommand`, which already
 * carries them.
 */
export {
  DOCTOR_ARGUMENTS,
  DOCTOR_CATEGORIES,
  DOCTOR_EXAMPLES,
  DOCTOR_FORMATS,
  DOCTOR_OPTIONS,
  DOCTOR_USAGE,
} from "./contract.js";
