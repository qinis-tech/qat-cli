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
 * Shim suffixes to try, in the order that produces a runnable command.
 *
 * On Windows npm writes three siblings: `cypress.cmd`, `cypress.ps1` and an
 * extension-less `cypress` that is a POSIX shell script. The extension-less entry is
 * tried last, because it exists but cannot be started by the platform — picking it
 * would trade a clear diagnostic for a confusing spawn failure later.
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

/**
 * Whether a stat result could be launched.
 *
 * Symlinks count: package managers routinely link the shim rather than copying it,
 * and on Windows a filesystem junction is not a distinct kind at all.
 */
function isLaunchableKind(info: CypressHostStat | null): boolean {
  return info !== null && (info.kind === "file" || info.kind === "symlink");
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
 * Resolves the executable for a candidate.
 *
 * A missing executable and an unexecutable one are reported separately: the first is
 * an installation problem with one remedy, the second a permission problem with
 * another. Collapsing them would send every user down the same wrong path.
 */
export async function resolveExecutable(
  host: CypressResolutionHost,
  candidate: CypressPackageCandidate,
): Promise<ExecutableResolution> {
  const variants =
    host.platform === "win32" ? WINDOWS_SHIM_VARIANTS : POSIX_SHIM_VARIANTS;
  let sawNonExecutable: string | null = null;

  for (const variant of variants) {
    const path = join(candidate.moduleDirectory, ".bin", `cypress${variant}`);
    const info = await host.stat(path);
    if (!isLaunchableKind(info) || info === null) continue;

    if (isRunnableOnPlatform(host, info)) {
      return Object.freeze({
        executable: Object.freeze({ path, kind: "shim", variant }),
        executableIsExecutable: true,
        diagnostics: Object.freeze([]),
      });
    }

    sawNonExecutable ??= path;
  }

  // Fallback: the entry point the package declares for itself, already parsed by discovery and
  // carried on the candidate. One file, one read — a second parse here would be a second place
  // that knows what a `bin` declaration looks like.
  if (candidate.binEntry !== null) {
    const path = join(candidate.packageRoot, candidate.binEntry);

    // A manifest is only as trustworthy as the tree it sits in. An entry point that
    // escapes its own package would let a tampered dependency name any file on the
    // host, so containment is checked before the path is considered usable at all.
    if (isPathInside(path, candidate.packageRoot, host.platform)) {
      const info = await host.stat(path);
      if (isLaunchableKind(info) && info !== null) {
        if (isRunnableOnPlatform(host, info)) {
          return Object.freeze({
            executable: Object.freeze({ path, kind: "bin-entry", variant: "" }),
            executableIsExecutable: true,
            diagnostics: Object.freeze([]),
          });
        }
        sawNonExecutable ??= path;
      }
    }
  }

  if (sawNonExecutable !== null) {
    return Object.freeze({
      executable: null,
      executableIsExecutable: false,
      diagnostics: Object.freeze([
        diagnostic(
          "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
          "The Cypress executable exists but this user cannot execute it.",
          "Restore the execute permission on the shim, or reinstall dependencies.",
          [sawNonExecutable],
        ),
      ]),
    });
  }

  return Object.freeze({
    executable: null,
    executableIsExecutable: false,
    diagnostics: Object.freeze([
      diagnostic(
        "CYPRESS_EXECUTABLE_MISSING",
        "The Cypress package is installed but no executable was found for it.",
        "Reinstall dependencies so the Cypress shim exists in the module directory.",
        [candidate.moduleDirectory, candidate.packageRoot],
      ),
    ]),
  });
}
