/**
 * Locating the CLI entry point for a resolved package.
 *
 * The shim is what a user actually runs, so it is what this tool runs: the binary
 * link the package manager placed in the module directory. When that link has been
 * pruned, the package's own declared `bin` entry is the fallback — and it is only
 * trusted when it stays inside the package it came from.
 *
 * Nothing here executes anything. Finding a file is not running it; the two are kept
 * apart so a version check can never accidentally start a test run.
 *
 * Nothing here reads a manifest either. Discovery has already parsed the candidate's
 * manifest and carried the `bin` entry on the candidate, so the fallback costs one `stat`
 * rather than a second parse of a file that was open a moment ago. That is also why the
 * "manifest unreadable" branch does not exist here: a candidate only exists for a manifest
 * that was readable.
 */
import { join } from "node:path";

import type {
  CypressExecutable,
  CypressPackageCandidate,
  CypressResolutionDiagnostic,
} from "./contracts.js";
import {
  isPathInside,
  type CypressHostStat,
  type CypressResolutionHost,
} from "./host.js";

/**
 * A suffix the shim may carry.
 *
 * Taken from the contract rather than restated, so the set of variants the search can
 * produce and the set the result may report are the same set by construction. Restating
 * it here is how a fifth suffix ends up tried but not representable — or representable but
 * never tried.
 */
type ShimVariant = CypressExecutable["variant"];

/** The kind of thing that was found, as the contract names it. */
type ExecutableKind = CypressExecutable["kind"];

/**
 * Shim suffixes to try, in the order that produces a runnable command.
 *
 * On Windows npm writes three siblings: `cypress.cmd`, `cypress.ps1` and an
 * extension-less `cypress` that is a POSIX shell script. The extension-less entry is
 * tried last, because it exists but cannot be started by the platform — picking it
 * would trade a clear diagnostic for a confusing spawn failure later. `.ps1` precedes
 * it for the same reason in a milder form: it is a script for a shell that Windows
 * actually has, so it is the more useful thing to report.
 */
export const WINDOWS_SHIM_VARIANTS = [".cmd", ".exe", ".ps1", ""] as const;

/** On POSIX-like platforms the shim has no suffix at all. */
export const POSIX_SHIM_VARIANTS = [""] as const;

export interface ExecutableResolution {
  readonly executable: CypressExecutable | null;
  readonly executableIsExecutable: boolean;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
}

function diagnostic(
  code: CypressResolutionDiagnostic["code"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressResolutionDiagnostic {
  return Object.freeze({
    code,
    severity: "blocking",
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/** A successful resolution, in one place so the two searches cannot report different shapes. */
function resolved(executable: CypressExecutable): ExecutableResolution {
  return Object.freeze({
    executable,
    executableIsExecutable: true,
    diagnostics: Object.freeze([]),
  });
}

/** A refusal, in one place so the three messages differ only in their words. */
function unresolved(
  code: CypressResolutionDiagnostic["code"],
  message: string,
  hint: string,
  evidence: readonly string[],
): ExecutableResolution {
  return Object.freeze({
    executable: null,
    executableIsExecutable: false,
    diagnostics: Object.freeze([diagnostic(code, message, hint, evidence)]),
  });
}

/**
 * Whether a stat result could be launched.
 *
 * Symlinks count: package managers routinely link the shim rather than copying it,
 * and on Windows a filesystem junction is not a distinct kind at all.
 *
 * Declared as a type predicate, not a plain boolean, because every caller needs the
 * narrowed value as well as the answer — and a predicate is the only way to get both
 * without restating the null check that this function has already performed.
 */
function isLaunchableKind(
  info: CypressHostStat | null,
): info is CypressHostStat {
  if (info === null) return false;
  return info.kind === "file" || info.kind === "symlink";
}

/**
 * Whether the executable bit permits a launch.
 *
 * Windows has no such bit, so existence is the whole test there. On POSIX the bit is
 * real information and a missing one is a distinct, fixable problem.
 */
function isRunnableOnPlatform(
  host: CypressResolutionHost,
  info: CypressHostStat,
): boolean {
  return host.platform === "win32" || info.executable;
}

/**
 * The outcome of inspecting one candidate path.
 *
 * Three cases, not two: "absent" lets the caller keep looking, "unexecutable" is a fact
 * worth remembering but not worth stopping for, and "resolved" is the only one that ends
 * the search. Encoding them in a union means the caller cannot accidentally treat a
 * permission problem as a missing file.
 */
type PathAttempt =
  | { readonly status: "resolved"; readonly executable: CypressExecutable }
  | { readonly status: "unexecutable"; readonly path: string }
  | { readonly status: "absent" };

/**
 * Inspects one path and reports what it is.
 *
 * Extracted because the shim loop and the declared-entry fallback ask exactly the same
 * question of a path and differ only in where the path came from. Keeping the answer in
 * one function means a future rule — a size check, a kind whitelist — is added once.
 */
async function attemptExecutable(
  host: CypressResolutionHost,
  path: string,
  kind: ExecutableKind,
  variant: ShimVariant,
): Promise<PathAttempt> {
  const info = await host.stat(path);

  if (!isLaunchableKind(info)) return { status: "absent" };
  if (!isRunnableOnPlatform(host, info))
    return { status: "unexecutable", path };

  return {
    status: "resolved",
    executable: Object.freeze({ path, kind, variant }),
  };
}

/**
 * What a search produced.
 *
 * Failure carries the two facts worth remembering rather than a finished message, so the
 * caller can rank them: an entry that escaped its package outranks a file that exists but
 * cannot be executed, which outranks finding nothing at all.
 */
type SearchResult =
  | { readonly status: "found"; readonly executable: CypressExecutable }
  | {
      readonly status: "not-found";
      readonly unexecutable: string | null;
      readonly escapingEntry: string | null;
    };

/**
 * Looks for the platform shim in the module directory.
 *
 * The loop lives here rather than inline so that "try every suffix" is one idea with one
 * exit, and so that the caller never has to carry a loop counter and two flags through a
 * function that is really about ranking outcomes.
 */
async function searchShims(
  host: CypressResolutionHost,
  candidate: CypressPackageCandidate,
): Promise<SearchResult> {
  const variants: readonly ShimVariant[] =
    host.platform === "win32" ? WINDOWS_SHIM_VARIANTS : POSIX_SHIM_VARIANTS;

  let unexecutable: string | null = null;

  for (const variant of variants) {
    const path = join(candidate.moduleDirectory, ".bin", `cypress${variant}`);
    const attempt = await attemptExecutable(host, path, "shim", variant);

    if (attempt.status === "resolved") {
      return { status: "found", executable: attempt.executable };
    }

    if (attempt.status === "unexecutable") unexecutable ??= attempt.path;
  }

  return { status: "not-found", unexecutable, escapingEntry: null };
}

/**
 * Looks for the entry point the package declares for itself.
 *
 * A manifest is only as trustworthy as the tree it sits in. An entry that escapes its own
 * package would let a tampered dependency name any file on the host, so containment is
 * checked before the path is considered usable at all — and an escape is remembered as its
 * own fact rather than folded into "nothing found", because it is a different finding.
 */
async function searchDeclaredEntry(
  host: CypressResolutionHost,
  candidate: CypressPackageCandidate,
  unexecutableFromShims: string | null,
): Promise<SearchResult> {
  if (candidate.binEntry === null) {
    return {
      status: "not-found",
      unexecutable: unexecutableFromShims,
      escapingEntry: null,
    };
  }

  const path = join(candidate.packageRoot, candidate.binEntry);

  if (!isPathInside(path, candidate.packageRoot, host.platform)) {
    return {
      status: "not-found",
      unexecutable: unexecutableFromShims,
      escapingEntry: path,
    };
  }

  const attempt = await attemptExecutable(host, path, "bin-entry", "");

  if (attempt.status === "resolved") {
    return { status: "found", executable: attempt.executable };
  }

  return {
    status: "not-found",
    unexecutable:
      unexecutableFromShims ??
      (attempt.status === "unexecutable" ? attempt.path : null),
    escapingEntry: null,
  };
}

/**
 * Resolves the executable for a candidate.
 *
 * Three outcomes, ranked: a declared entry that leaves its package, a file that exists but
 * cannot be executed, and nothing at all. They are reported separately because each has a
 * different remedy — a suspect installation, a permission fix, a reinstall — and collapsing
 * them would send every user down the same wrong path.
 *
 * The ordering of the searches is the precedence: the shim is what a user runs, so it wins;
 * the declared entry is the fallback when the shim has been pruned.
 */
export async function resolveExecutable(
  host: CypressResolutionHost,
  candidate: CypressPackageCandidate,
): Promise<ExecutableResolution> {
  const shims = await searchShims(host, candidate);
  if (shims.status === "found") return resolved(shims.executable);

  const declared = await searchDeclaredEntry(
    host,
    candidate,
    shims.unexecutable,
  );
  if (declared.status === "found") return resolved(declared.executable);

  if (declared.escapingEntry !== null) {
    return unresolved(
      "CYPRESS_EXECUTABLE_MISSING",
      "The Cypress package declares an executable outside its own directory, so it cannot be used.",
      "Reinstall the package from a trusted registry; a declared path outside the package is never executed.",
      [
        declared.escapingEntry,
        candidate.packageRoot,
        candidate.moduleDirectory,
      ],
    );
  }

  if (declared.unexecutable !== null) {
    return unresolved(
      "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
      "The Cypress executable exists but this user cannot execute it.",
      "Restore the execute permission on the shim, or reinstall dependencies.",
      [declared.unexecutable],
    );
  }

  return unresolved(
    "CYPRESS_EXECUTABLE_MISSING",
    "The Cypress package is installed but no executable was found for it.",
    "Reinstall dependencies so the Cypress shim exists in the module directory.",
    [candidate.moduleDirectory, candidate.packageRoot],
  );
}
