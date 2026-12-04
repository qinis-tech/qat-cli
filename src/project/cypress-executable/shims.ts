/**
 * Everything this tool knows about Cypress shims.
 *
 * A shim is the small launcher a package manager writes into `node_modules/.bin`. It is
 * not part of Cypress, it is not portable, and it comes in two incompatible flavours:
 *
 *   * POSIX writes a symlink — `.bin/cypress` → `../cypress/bin/cypress`, a Node script
 *     that relies on its shebang to find an interpreter;
 *   * Windows writes a batch file — `.cmd` (plus `.ps1` and an extensionless sh script) —
 *     because that is the only thing a Windows command shell can run.
 *
 * That difference is the entire reason this module exists as a separate file. A shim is
 * useful as *evidence* that an installation is complete, and it is a legitimate launch
 * target only on a POSIX host with an explicit policy, because running a Windows shim
 * means running a shell, and a shell turns argument values into syntax.
 *
 * Keeping the suffix knowledge here means no other module has to know that `.cmd` is
 * special, or that the extensionless variant exists on Windows at all.
 */
import { extname, join } from "node:path";

import type { AbsolutePath } from "../../core/domain/primitives.js";

import type { CypressShimDescriptor } from "./contracts.js";

/** The package manager's shim name for the Cypress CLI. */
export const SHIM_BASENAME = "cypress";

/**
 * Candidate suffixes, ordered by what a person on that platform would actually run.
 *
 * POSIX has one answer: the extensionless symlink. Windows has four artefacts, and the
 * batch file is listed first because it is the one a user would double-click or type —
 * and therefore the one worth naming in a diagnostic. Listing the extensionless sh script
 * first, as npm happens to create it, would make the tool report a POSIX-style launcher on
 * a platform that cannot run it.
 */
export const SHIM_VARIANTS: Readonly<
  Record<"win32" | "posix", readonly string[]>
> = Object.freeze({
  win32: [".cmd", ".exe", "", ".ps1"],
  posix: [""],
});

/**
 * Suffixes that can only be executed by a command shell.
 *
 * `.ps1` is included even though PowerShell is not the shell this tool would ever enable:
 * the classification drives *refusal*, and refusing a PowerShell script for the same reason
 * as a batch file is both true and easier to explain than a special case.
 */
export const SHELL_DEPENDENT_SUFFIXES = [".cmd", ".bat", ".ps1"] as const;

/**
 * Ordered candidate paths for the shim directory of a module directory.
 *
 * The module directory is passed in rather than derived, because in a workspace the
 * shim that matters is the one belonging to the package that was actually resolved —
 * not necessarily the one at the project root.
 */
export function shimCandidates(
  moduleDirectory: AbsolutePath,
  platform: NodeJS.Platform,
): readonly AbsolutePath[] {
  const variants =
    platform === "win32" ? SHIM_VARIANTS.win32 : SHIM_VARIANTS.posix;

  return Object.freeze(
    variants.map((variant) =>
      join(moduleDirectory, ".bin", `${SHIM_BASENAME}${variant}`),
    ),
  );
}

/**
 * True when running this file would require a command shell.
 *
 * Case-insensitive because Windows is, and because a path that arrives from a manifest or a
 * symlink target has no obligation to preserve the case npm used.
 */
export function requiresShell(path: string): boolean {
  const lower = path.toLowerCase();
  return SHELL_DEPENDENT_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/**
 * Classifies a shim for reporting and for launch decisions.
 *
 * The name `windows-batch` describes *what the file is*, not *where it is*: a `.bat` sitting
 * on a Linux checkout is still a batch script, and still something this tool will not run.
 * Tying the classification to the host operating system instead would let the same file be
 * judged differently depending on where the repository was cloned, which is exactly the kind
 * of environment-dependent behaviour that makes bugs unreproducible.
 */
export function classifyShim(
  path: AbsolutePath,
): CypressShimDescriptor["kind"] {
  return requiresShell(path) ? "windows-batch" : "posix-script";
}

/**
 * The matched suffix, for diagnostics.
 *
 * Returns the suffix itself rather than parsing a path apart at each call site, and says
 * `(no suffix)` explicitly instead of returning an empty string that reads as a bug.
 */
export function shimVariant(path: string): string {
  const suffix = extname(path);
  return suffix === "" ? "(no suffix)" : suffix;
}

/** Safe, one-line description for logs and report footers. */
export function describeShim(path: AbsolutePath): string {
  return `${path} (${shimVariant(path)})`;
}
