/**
 * Discovering the Cypress command-line entry point.
 *
 * One question, answered from evidence rather than from guessing: which file inside
 * the installed package is the program a launcher should interpret?
 *
 * The package manifest is the authority. It is what npm, yarn and pnpm themselves
 * read when they build a `.bin` shim, so reading it avoids three inferior options:
 * parsing a batch file's contents (fragile), guessing a conventional filename
 * (`bin/cypress`, `index.js`) and executing something to find out what to execute.
 *
 * This module only *finds*. It does not judge whether the file it found is intact or
 * runnable — that is the validator's job — and it does not decide which strategy will
 * launch it. Keeping those three concerns apart is what lets each one be tested with a
 * single fixture instead of a whole installation.
 */
import { isAbsolute, join } from "node:path";

import type { AbsolutePath } from "../../core/domain/primitives.js";
import type { CypressResolutionHost } from "../cypress-resolution/host.js";
import { isPathInside } from "../cypress-resolution/host.js";

import type { CypressExecutableDiagnostic } from "./contracts.js";
import { requiresShell, shimCandidates } from "./shims.js";

/**
 * How the entry point was identified.
 *
 * `shim-link` is the weakest of the three and is recorded as such: it means the
 * manifest was silent and the only evidence was a POSIX symlink from the module
 * directory into the package.
 */
export type CypressEntryDeclarationShape =
  "bin-string" | "bin-object" | "shim-link";

/**
 * What discovery found.
 *
 * Discovery is deliberately chatty about the shim even when the shim is not the
 * entry point: whether a shim exists and whether it is executable is what lets a
 * later stage explain a refusal instead of shrugging at one.
 */
export interface CypressEntryDiscovery {
  readonly entryPath: AbsolutePath | null;
  readonly declaredBy: CypressEntryDeclarationShape | null;
  readonly shimPath: AbsolutePath | null;
  /** True when running the shim would require a command shell (`.cmd`, `.bat`, `.ps1`). */
  readonly shimRequiresShell: boolean;
  readonly shimIsExecutable: boolean;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

export interface CypressEntryDiscoveryInput {
  readonly packageRoot: AbsolutePath;
  readonly manifestPath: AbsolutePath;
  /** The `node_modules` directory the package was found through; the shim lives there. */
  readonly moduleDirectory: AbsolutePath;
}

/** Every diagnostic produced here blocks a launch: without an entry point there is nothing to run. */
function blocking(
  code: CypressExecutableDiagnostic["code"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressExecutableDiagnostic {
  return { code, severity: "blocking", message, hint, evidence };
}

/**
 * Narrows an unknown value to a plain object of unknown values.
 *
 * The single place where a cast happens, and it happens only after the runtime check that
 * makes the cast true. Every field read afterwards goes through bracket access, which is
 * what a `Record` requires: a manifest is untrusted JSON, so a property that looks like it
 * exists in TypeScript still has to survive the possibility that it does not exist at
 * runtime. Bracket access keeps that honest at the call site instead of hiding it in a
 * type assertion.
 */
function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * Reads the `bin` declaration.
 *
 * Node allows two shapes: a single string, or a name-to-path map where `cypress` is the
 * key. Both are supported because both appear in the wild, and the shape is reported so a
 * diagnostic can say which one was read.
 *
 * A `bin` map with other keys but no `cypress` key returns `null` rather than falling back
 * to whichever entry happens to be first. Guessing here would mean launching a different
 * program and calling it Cypress.
 */
function readDeclaredBin(manifest: unknown): {
  readonly path: string;
  readonly shape: "bin-string" | "bin-object";
} | null {
  const record = asRecord(manifest);
  if (record === null) return null;

  const bin = record["bin"];

  // Shape one: `"bin": "./bin/cypress"`.
  if (typeof bin === "string" && bin.length > 0) {
    return { path: bin, shape: "bin-string" };
  }

  // Shape two: `"bin": { "cypress": "./bin/cypress" }`.
  const binObject = asRecord(bin);
  if (binObject === null) return null;

  const cypress = binObject["cypress"];
  return typeof cypress === "string" && cypress.length > 0
    ? { path: cypress, shape: "bin-object" }
    : null;
}

interface ShimFacts {
  readonly path: AbsolutePath;
  readonly requiresShell: boolean;
  readonly isExecutable: boolean;
}

/**
 * Finds the platform shim in the module directory.
 *
 * Variants are tried in a fixed order so the answer is the same on every machine; the order
 * itself lives in `shims.ts`, next to the knowledge of which suffixes need a shell. A shim is
 * reported even when it is not executable, because "present but not runnable" and "absent"
 * are different situations for whoever has to fix the installation.
 */
async function findShim(
  host: CypressResolutionHost,
  moduleDirectory: AbsolutePath,
): Promise<ShimFacts | null> {
  for (const candidate of shimCandidates(moduleDirectory, host.platform)) {
    const info = await host.stat(candidate);
    if (info === null || (info.kind !== "file" && info.kind !== "symlink"))
      continue;

    return {
      path: candidate,
      requiresShell: requiresShell(candidate),
      // Windows has no execute bit; presence is the only signal there is.
      isExecutable: host.platform === "win32" ? true : info.executable,
    };
  }

  return null;
}

/**
 * Resolves the entry point for a package that has already been identified.
 *
 * Three sources, in decreasing authority:
 *
 *  1. the manifest's `bin` declaration — authoritative, and what every package
 *     manager uses;
 *  2. the POSIX shim's real path — the same file, reached through the symlink the
 *     package manager created; used only when the manifest says nothing;
 *  3. nothing at all — reported, never guessed.
 *
 * A declaration that points outside the package directory is refused rather than
 * followed. That is not paranoia about package authors; it is the cheapest possible
 * defence against a tampered or half-replaced installation, and the check costs one
 * string comparison.
 */
export async function discoverEntry(
  host: CypressResolutionHost,
  input: CypressEntryDiscoveryInput,
): Promise<CypressEntryDiscovery> {
  const { packageRoot, manifestPath, moduleDirectory } = input;

  const shim = await findShim(host, moduleDirectory);
  const shimFacts = {
    shimPath: shim?.path ?? null,
    shimRequiresShell: shim?.requiresShell ?? false,
    shimIsExecutable: shim?.isExecutable ?? false,
  };

  const manifest = await host.readJson(manifestPath);

  // An unreadable manifest has already been reported by package resolution; saying it
  // twice would make one fault look like two problems. Discovery simply continues with
  // whatever the shim can tell us.
  const declared =
    manifest.status === "ok" ? readDeclaredBin(manifest.value) : null;

  if (declared !== null) {
    const entryPath = isAbsolute(declared.path)
      ? declared.path
      : join(packageRoot, declared.path);

    if (!isPathInside(entryPath, packageRoot)) {
      return Object.freeze({
        entryPath: null,
        declaredBy: null,
        ...shimFacts,
        diagnostics: Object.freeze([
          blocking(
            "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
            "The installed Cypress package declares an entry point outside its own directory.",
            "Reinstall the package from a trusted registry; this installation may have been tampered with.",
            [entryPath, packageRoot],
          ),
        ]),
      });
    }

    return Object.freeze({
      entryPath,
      declaredBy: declared.shape,
      ...shimFacts,
      diagnostics: Object.freeze([]),
    });
  }

  // Fallback: follow the POSIX symlink. A batch shim is never followed, because its
  // contents are shell script, not a path — and reading batch syntax to find a path is
  // the kind of parsing that breaks on quotation styles nobody expected.
  if (shim !== null && !shim.requiresShell) {
    const resolved = await host.realPath(shim.path);

    if (resolved !== null && isPathInside(resolved, packageRoot)) {
      return Object.freeze({
        entryPath: resolved,
        declaredBy: "shim-link",
        ...shimFacts,
        diagnostics: Object.freeze([]),
      });
    }
  }

  return Object.freeze({
    entryPath: null,
    declaredBy: null,
    ...shimFacts,
    diagnostics: Object.freeze([
      blocking(
        "CYPRESS_ENTRY_NOT_DECLARED",
        "The installed Cypress package does not declare a command-line entry point.",
        "Reinstall Cypress from the project root so the package is complete.",
        [manifestPath, ...shimCandidates(moduleDirectory, host.platform)],
      ),
    ]),
  });
}
