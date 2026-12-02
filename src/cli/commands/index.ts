/**
 * Every command the CLI supports.
 *
 * A command is listed here when its capability exists, not when it is planned. `--help` reads this list, so the list is a
 * statement about what the tool can do rather than about what it intends to do — see ADR-0013.
 *
 * The list holds command *definitions*, not bound handlers. Name, summary, usage, options and examples all live beside each
 * command so `--help` and the golden tests can read them without building an application. Execution dependencies are
 * resolved when the command is invoked, which is what keeps this module free of import-time side effects and lets it be
 * compared as plain data.
 *
 * Adding a command: write the definition in its own folder, add the barrel to this array, and add a help test. Nothing else
 * changes.
 *
 * The array is alphabetical rather than ordered by importance. `--help` renders in this order, and a list that reorders itself
 * when a command is added is a diff in every golden test that compares it.
 *
 * `./doctor/index.js`, not `./doctor.js`: a file and a folder of the same name both resolve, the file wins, and that is how
 * this registry spent several releases importing a command whose replacements were never reached.
 */
import type { CommandDefinition } from "../contracts.js";

import { doctorCommand } from "./doctor/index.js";
import { initCommand } from "./init.js";

/**
 * Registered commands, alphabetical by name.
 *
 * Frozen because it is read by help rendering, argument wiring and tests alike: a caller that could append to it would let a
 * command exist in one place and not another.
 */
export const COMMANDS: readonly CommandDefinition[] = Object.freeze([
  // doctor  < init, so this ordering is stable when a command is added between them.
  doctorCommand,
  initCommand,
]);
