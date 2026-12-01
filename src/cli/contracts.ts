/**
 * What the CLI layer needs to know about the world.
 *
 * Deliberately narrow. The command layer knows the shape of the application it is handed and nothing about how it was
 * built, which is what lets a command be tested with a fake and keeps the assembly from leaking into every handler.
 *
 * It also holds the whole documentation surface of a command: its description, its arguments, its options and its
 * examples. Help is generated from these rather than written separately, so an argument a command accepts but does not
 * describe cannot be expressed.
 *
 * ## A command either reports or throws
 *
 * Two ways out of a handler, and they mean different things. A throw is a condition that stopped the command before it
 * could say anything — a directory that does not exist, a stream that failed. A returned status is a condition the
 * command *did* say something about, and decided was a failure of the run. Both are legitimate; neither is a result.
 *
 * ## Global means global
 *
 * `GlobalOptions` holds only what every command accepts. Options that belong to one command are declared on that
 * command's definition and arrive in `CommandContext.commandOptions`, already defaulted by the parser. Moving a
 * command's flag up here is how two commands acquire subtly different behaviour for the same word.
 */
import type { Application } from "../core/application/ports.js";
import type { ExitCode } from "../core/errors/index.js";

/** Options every command accepts, before any command-specific ones. */
export interface GlobalOptions {
  /** Directory to run as if started in. Absent means the process working directory. */
  readonly cwd?: string;
  /** Log level as typed. Validated where it is used, not here. */
  readonly logLevel?: string;

  /**
   * Machine-readable output.
   *
   * A program-wide *hint*, not an override. A command that declares its own `--format` keeps authority over its
   * output contract: an explicit format wins, and `--json` only supplies the format when none was named. The
   * resolution belongs to the command because only the command knows what its formats mean.
   */
  readonly json: boolean;

  /** Include developer diagnostics in error output. */
  readonly debug: boolean;
}

/**
 * What the entry point knows how to tell the assembly.
 *
 * Narrower than the assembly's own options on purpose: the CLI knows about a log level, and does not know that a log
 * destination or an injected repository exist. If it did, every one of those would become a flag by accident.
 *
 * `cwd` is deliberately absent. Where a command runs is decided by that command's project resolution — positional
 * directory, then `--cwd`, then the working directory — so passing it here as well would give the process two
 * opinions about the project root, and the one arriving second would silently win.
 */
export interface ApplicationOverrides {
  readonly logLevel?: string;
}

/**
 * A positional argument.
 *
 * The brackets are not part of `name`: the parser adds `<…>` for a required argument and `[…]` for an optional one, so
 * the required flag is stated in one place and cannot contradict what the user sees.
 */
export interface CommandArgument {
  /** Without brackets. Lowercase, hyphenated if it needs two words. */
  readonly name: string;
  /** One line, shown beside the argument in help. */
  readonly description: string;
  readonly required: boolean;
  /** Shown to the user and applied when the argument is omitted. Only meaningful when optional. */
  readonly defaultValue?: string;
}

/**
 * A command-specific option.
 *
 * Global options are declared once on the program and are not repeated here. An option that applies to every command
 * belongs in `GlobalOptions`, and declaring it per command is how two commands end up with subtly different behaviour
 * for the same flag.
 *
 * The property a handler reads is derived from `flags` by the parser (`--category` becomes `category`), so the flag
 * string is the single source of truth and is not restated as a separate key. Restating it would let a flag and its
 * key disagree, and only one of them is what the user types.
 */
export interface CommandOption {
  /**
   * Parser flag syntax, including the value placeholder where one is expected, e.g. `--suite <name>`, and variadic
   * syntax such as `--category <name...>` where the option may be repeated.
   */
  readonly flags: string;
  readonly description: string;
  /** The value a handler receives when the flag is omitted. Shown in help when present. */
  readonly defaultValue?: string;
  /**
   * Documentation only.
   *
   * Repetition is enabled by the variadic placeholder in `flags`, not by this field. It exists so a definition can
   * state an intent that help text and review can see, and so a handler author knows to expect an array.
   */
  readonly repeatable?: boolean;
}

export interface CommandContext {
  readonly application: Application;

  /** What the user typed globally, before the command name or after it. */
  readonly options: GlobalOptions;

  /**
   * Positional values by the name the definition gave them.
   *
   * An omitted optional argument is an absent key rather than an empty string, so a command can tell "not provided"
   * from "provided as nothing" — the same distinction the environment utilities make, for the same reason.
   */
  readonly arguments: Readonly<Record<string, string | undefined>>;

  /**
   * Command-specific options, already defaulted by the parser.
   *
   * Typed as `unknown` because that is what the parser produces. Narrowing happens in the command, once, by a
   * validator that rejects an unusable value with a usage error rather than coercing it — the difference between a
   * mistyped flag and a silently different run.
   */
  readonly commandOptions: Readonly<Record<string, unknown>>;

  /**
   * Cancellation for this invocation.
   *
   * Aborted when the user interrupts the process (Ctrl-C, SIGTERM). The contract is cooperative: a handler should stop
   * at its next safe boundary, finish what it can report, and return. It must not assume the process has ended —
   * nothing exits while a handler is still running, which is what allows partial results to be written rather than
   * lost.
   *
   * Always present. A handler that does nothing with it is correct; a handler that must not be interrupted simply
   * ignores it. Making it optional would force every consumer to test for its existence in exchange for nothing.
   */
  readonly signal: AbortSignal;
}

export interface CommandDefinition {
  /** The word the user types. Lowercase, no spaces. */
  readonly name: string;

  /** One line, shown in the command list. No trailing full stop, no line break. */
  readonly summary: string;

  /**
   * The longer form, shown in the command's own help.
   *
   * Prose, not a restatement of the summary, and not a list of arguments — those have their own fields and repeating
   * them here is how the two drift apart.
   */
  readonly description: string;

  /** Positional arguments, in the order the user supplies them. */
  readonly arguments?: readonly CommandArgument[];

  /** Command-specific options. Global ones are declared on the program. */
  readonly options?: readonly CommandOption[];

  /**
   * At least one, using the real syntax.
   *
   * Required rather than optional, because an example is the first thing a user looks for and the first thing an author
   * skips. The registry test asserts there is at least one and that it begins with the command it belongs to, since an
   * example that omits the command name teaches something that does not run.
   */
  readonly examples: readonly string[];

  /**
   * The handler. Receives everything it needs and returns a status or nothing.
   *
   * ## Why a status is not "a result"
   *
   * Output goes through the output layer, and that rule stands: a handler must not return a project, an assessment or
   * an execution record, because a caller that received one would be tempted to compute with it, and the command layer
   * would slowly grow the logic it exists to delegate.
   *
   * An exit status is a different kind of value. It is the command's verdict about *its own run*, and no other layer
   * wants it — the program applies it to the process and discards it. A command that reports a condition has failed
   * without having thrown, and returning is the only way to say so without printing the same thing twice.
   *
   * ## Why `void` and not `undefined`
   *
   * The union matters to every implementation that returns nothing: `Promise<void>` is assignable to
   * `Promise<ExitCode | void>` and is **not** assignable to `Promise<ExitCode | undefined>`. Tidying this to
   * `undefined` breaks handlers that have nothing to declare, which is the change most likely to be attempted by
   * somebody who has not met the distinction.
   *
   * @throws {ApplicationError} for a condition that stopped the command before it could report: an argument naming a
   *   directory that does not exist, a stream that failed, a service that could not be reached.
   */
  readonly run: (context: CommandContext) => Promise<ExitCode | void>;
}

export interface ProgramDependencies {
  /** Builds an application for one invocation. Injected so a test supplies a fake. */
  readonly createApplication: (overrides: ApplicationOverrides) => Application;
}
