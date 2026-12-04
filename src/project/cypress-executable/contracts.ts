/**
 * Cypress executable resolution contract.
 *
 * The output of this module is a *launch plan*, not a path. A path is not enough to
 * start a process safely: the interpreter matters, the arguments that must precede
 * Cypress's own matter, and the directory the process runs in matters. Every one of
 * those has produced a real production bug somewhere, so they are modelled here
 * explicitly instead of being reconstructed by a caller from strings.
 *
 * Nothing in this file performs I/O. It is the shared vocabulary of the resolver,
 * the adapter that consumes it, and the tests that pin both.
 *
 * The only import is a representation primitive — a named absolute path — so this
 * contract still carries no capability and no dependency on the filesystem layer.
 */
import type { AbsolutePath } from "../../core/domain/primitives.js";

/**
 * How the Cypress CLI will be started.
 *
 * `node-entry` — the Node.js runtime that is already running this tool interprets
 * the package's declared JavaScript entry point. No shell, no execute bit, no
 * shebang lookup. This is the default on every platform.
 *
 * `shim-direct` — the platform shim is executed directly. Available on POSIX only,
 * and only when a policy explicitly permits it, because on Windows a shim is a batch
 * file and running a batch file means running a shell.
 *
 * The list is the single source of truth: the strategy table is typed against it, so
 * adding a strategy fails compilation everywhere it must be handled.
 */
export const LAUNCH_STRATEGIES = ["node-entry", "shim-direct"] as const;

export type CypressLaunchStrategy = (typeof LAUNCH_STRATEGIES)[number];

/**
 * Human-readable intent of each strategy, kept next to the union so documentation
 * and code cannot drift apart.
 */
export const LAUNCH_STRATEGY_DESCRIPTIONS: Readonly<
  Record<CypressLaunchStrategy, string>
> = Object.freeze({
  "node-entry":
    "The running Node.js runtime executes the package entry point; argument values are data, never shell syntax.",
  "shim-direct":
    "The platform shim is executed directly; permitted on POSIX hosts by explicit policy only.",
});

/**
 * Every reason executable resolution can refuse or warn.
 *
 * Codes are stable identifiers: tests assert them, the diagnostics catalogue maps
 * them to guidance, and support conversations quote them. Each entry exists because
 * it has a distinct remedy — two codes with the same fix would be one code.
 */
export const CYPRESS_EXECUTABLE_DIAGNOSTIC_CODES = [
  "CYPRESS_ENTRY_NOT_DECLARED",
  "CYPRESS_ENTRY_MISSING",
  "CYPRESS_ENTRY_NOT_A_FILE",
  "CYPRESS_ENTRY_UNREADABLE",
  "CYPRESS_ENTRY_EMPTY",
  "CYPRESS_ENTRY_NOT_JAVASCRIPT",
  "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
  "CYPRESS_SHIM_MISSING",
  "CYPRESS_SHIM_NOT_EXECUTABLE",
  "CYPRESS_SHIM_REQUIRES_SHELL",
  "CYPRESS_SHIM_EXECUTION_NOT_PERMITTED",
  "CYPRESS_NODE_RUNTIME_UNAVAILABLE",
  "CYPRESS_WORKING_DIRECTORY_MISSING",
  "CYPRESS_WORKING_DIRECTORY_NOT_A_DIRECTORY",
  "CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE",
  "CYPRESS_NO_LAUNCH_STRATEGY",
] as const;

export type CypressExecutableDiagnosticCode =
  (typeof CYPRESS_EXECUTABLE_DIAGNOSTIC_CODES)[number];

/**
 * A blocking diagnostic prevents a launch. A warning is recorded and ignored by the
 * resolver, but it still travels to the caller so the doctor can report it.
 */
export type CypressExecutableSeverity = "blocking" | "warning";

/**
 * A structured, actionable refusal or caution.
 *
 * `evidence` contains safe, human-readable facts — absolute paths, a platform name, a
 * strategy name — and never file contents or environment values, so a diagnostic can
 * be printed or attached to a report without a redaction pass.
 */
export interface CypressExecutableDiagnostic {
  readonly code: CypressExecutableDiagnosticCode;
  readonly severity: CypressExecutableSeverity;
  readonly message: string;
  readonly hint: string;
  readonly evidence: readonly string[];
}

/**
 * Launch policy.
 *
 * `globalFallback` is the literal type `'never'` on purpose. A future reviewer who
 * wants to substitute a globally installed Cypress has to change this type, and with
 * it every caller and the architecture record that explains why. That is a review,
 * not an `else` branch nobody notices.
 *
 * `allowShimExecution` gates the POSIX `shim-direct` strategy. Off by default: the
 * interpreter strategy is predictable, and a direct shim hands interpreter selection
 * back to whatever the shebang resolves to.
 */
export interface CypressLaunchPolicy {
  readonly globalFallback: "never";
  readonly allowShimExecution: boolean;
}

export const DEFAULT_LAUNCH_POLICY: CypressLaunchPolicy = Object.freeze({
  globalFallback: "never",
  allowShimExecution: false,
});

/**
 * What the entry validator concluded about a candidate entry point.
 *
 * `kind` is a judgement about content, not a promise of correctness: it means the
 * header looked like a JavaScript program. `shebang` is recorded so a caller can
 * explain *why* the interpreter strategy is used, even though the shebang itself is
 * never trusted to choose the interpreter.
 */
export interface CypressEntryValidation {
  readonly path: AbsolutePath;
  readonly sizeBytes: number;
  readonly kind: "javascript" | "unknown";
  readonly shebang: string | null;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/**
 * The Node.js runtime that will interpret the entry point.
 *
 * `source` distinguishes the running process from a runtime found on the search
 * path. The second is legitimate but worth a warning, because it means interpreter
 * selection depends on the caller's environment.
 */
export interface CypressNodeRuntime {
  readonly path: AbsolutePath;
  readonly version: string;
  readonly source: "running-process" | "path";
}

/**
 * The launch plan.
 *
 * `command` and `prefixArguments` are separate fields, never a combined string. This
 * shape makes "no shell" structural: there is no place to put a command line, so no
 * caller can accidentally create one.
 */
export interface CypressLauncher {
  readonly strategy: CypressLaunchStrategy;
  /** The process to start: the Node runtime, or the POSIX shim. */
  readonly command: AbsolutePath;
  /** Arguments that must precede Cypress's own: `[entryPath]` or `[]`. */
  readonly prefixArguments: readonly string[];
  readonly entryPath: AbsolutePath;
  /** The platform shim that was found, whether or not it is used. */
  readonly shimPath: AbsolutePath | null;
  /** `null` when the strategy does not go through a Node runtime. */
  readonly interpreter: CypressNodeRuntime | null;
  readonly workingDirectory: AbsolutePath;
  readonly platform: NodeJS.Platform;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/** The shim, classified by whether running it would need a shell. */
export interface CypressShimDescriptor {
  readonly path: AbsolutePath;
  readonly kind: "posix-script" | "windows-batch";
}

/**
 * The resolver's result.
 *
 * `resolved` is the only field a caller should branch on; the launcher, the entry
 * validation and the shim are kept for reporting and for the audit trail.
 */
export interface CypressExecutableResolution {
  readonly resolved: boolean;
  readonly launcher: CypressLauncher | null;
  readonly entryValidation: CypressEntryValidation | null;
  readonly shim: CypressShimDescriptor | null;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/** True when the launcher may be handed to the process utility as-is. */
export function isCypressLaunchable(
  resolution: CypressExecutableResolution,
): boolean {
  return (
    resolution.resolved &&
    resolution.launcher !== null &&
    !resolution.diagnostics.some((entry) => entry.severity === "blocking")
  );
}

/** Blocking diagnostics only, preserving the order in which they were produced. */
export function blockingCypressExecutableDiagnostics(
  resolution: CypressExecutableResolution,
): readonly CypressExecutableDiagnostic[] {
  return resolution.diagnostics.filter(
    (entry) => entry.severity === "blocking",
  );
}

/**
 * One-line, safe summary for logs and report footers.
 *
 * Built from the strategy, a path and counts — never from file contents — so it can
 * be emitted at any log level without a redaction step.
 */
export function describeCypressExecutableResolution(
  resolution: CypressExecutableResolution,
): string {
  if (resolution.launcher === null) {
    const blocking = blockingCypressExecutableDiagnostics(resolution).length;
    return `cypress launcher unresolved · ${blocking} blocking diagnostic(s)`;
  }

  const interpreter =
    resolution.launcher.interpreter === null
      ? "no interpreter"
      : `${resolution.launcher.interpreter.path} (${resolution.launcher.interpreter.source})`;

  return [
    resolution.launcher.strategy,
    resolution.launcher.command,
    interpreter,
    resolution.launcher.workingDirectory,
  ].join(" · ");
}
