/**
 * Public surface of the `qat doctor` command.
 *
 * Re-exports only — no functions, no constants, no construction. The convention next door applies here for the
 * same reason it applies to `src/cli/output/index.ts`: barrels are excluded from coverage on the grounds that a
 * barrel contains nothing to measure, so anything with behaviour lives in a sibling where the report can see it.
 * A helper placed here would be invisible to coverage and, being inside an import list, would also be the least
 * carefully reviewed code in the folder.
 *
 * | Sibling | Holds |
 * | --- | --- |
 * | `contract.ts` | The command as data: name, usage, arguments, option table, examples, and the closed vocabulary |
 * | `options.ts` | Raw parser output → validated values, aggregating every bad option into one usage error |
 * | `handler.ts` | The five-step run: validate → resolve directory → execute → render → status |
 *
 * ## What crosses this boundary, and what does not
 *
 * The registry needs one thing: the definition. Tests need the pieces they drive directly. Everything else is
 * internal, and staying internal is deliberate — a layout constant or a narrowing helper exported here becomes
 * part of the CLI's surface forever, to be depended on by files with no business knowing it exists.
 *
 * Nothing in this folder imports `diagnostics/**`, and this barrel is where that rule would be easiest to break
 * by accident: the report type arrives on the application port, and the renderers come from `output/`. If a
 * future export here would need the diagnostics layer, the answer is a port, not an import.
 *
 * The sibling file beside this folder is the only thing outside it that names a path in here:
 *
 *     // src/cli/commands/doctor.ts
 *     export { doctorCommand } from "./doctor/index.js";
 *
 * which keeps `commands/index.ts` a plain list of definitions and lets this folder be reorganised without
 * touching the registry.
 */

/**
 * The registered definition.
 *
 * Contract data plus a `run` that reads the application it is handed — no globals, no environment reads, no
 * application constructed at import time. That is what lets `commands/index.ts` stay a frozen list that `--help`
 * and the golden tests compare as plain data.
 */
export { doctorCommand } from "./contract.js";

/**
 * The command body, exported because it is the unit the handler tests drive: given a context and a fake
 * application, it must produce exactly one written result and one status. The definition above is what ships;
 * this is what is measured.
 */
export { runDoctorCommand } from "./handler.js";

/**
 * Parsing, exported because the rules deserve direct tests and because a caller assembling options
 * programmatically should be held to the same validation as one typing them.
 *
 * `DoctorOptionError` carries *every* rejected value, so the bootstrap can render them all instead of making the
 * user fix one typo per run.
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
 * The two shapes the rest of the command talks in: the resolved options the handler consumes, and the closed
 * vocabularies the contract publishes.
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
 * Option and argument metadata, exported for the tests that assert the table and for any future help renderer
 * that wants to describe this command outside the program. `program.ts` itself does not need them: it reads
 * `doctorCommand`, which already carries them.
 */
export {
  DOCTOR_ARGUMENTS,
  DOCTOR_CATEGORIES,
  DOCTOR_EXAMPLES,
  DOCTOR_FORMATS,
  DOCTOR_OPTIONS,
  DOCTOR_USAGE,
} from "./contract.js";
