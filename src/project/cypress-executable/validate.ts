/**
 * Entry-point validation.
 *
 * The entry point is the first thing this tool hands to an interpreter, so it is checked
 * rather than trusted. Four failures are common enough in the field to be worth naming, and
 * each one has a different remedy:
 *
 *   * the file is not there at all            — an incomplete install
 *   * the file is there but unreadable        — a permissions or ownership problem
 *   * the file is empty or truncated          — an interrupted download or unpack
 *   * the file is not a JavaScript program    — a replaced, redirected or corrupt file
 *
 * Two design rules keep this module honest. First, it reports every reason it can establish
 * in a single pass, so one run explains the whole state of an installation instead of
 * revealing it one rebuild at a time. Second, it performs no repair and takes no decision
 * about launching: it produces a verdict and hands it back, which is what makes it testable
 * with a two-line fixture.
 *
 * The work is split into small steps — containment, target resolution, size, content — for a
 * reason beyond tidiness: a single function that both follows symlinks and sniffs headers
 * hides which check failed, and the reader has to hold five levels of nesting to find out.
 */
import type { AbsolutePath } from "../../core/domain/primitives.js";
import type {
  CypressHostStatKind,
  CypressResolutionHost,
} from "../cypress-resolution/host.js";
import { isPathInside } from "../cypress-resolution/host.js";

import type {
  CypressEntryValidation,
  CypressExecutableDiagnostic,
} from "./contracts.js";

/** Suffixes that identify a file as JavaScript without inspecting its content. */
export const JAVASCRIPT_SUFFIXES = [".js", ".cjs", ".mjs"] as const;

/**
 * Signals that appear in the first few hundred bytes of every real JavaScript CLI entry: a
 * Node shebang, a module system reference, or a strict-mode directive. Matching any one of
 * them is enough; requiring all of them would reject valid files.
 */
export const JAVASCRIPT_MARKERS = [
  "#!/usr/bin/env node",
  "#!/usr/bin/node",
  "require(",
  "module.exports",
  "import ",
  "use strict",
] as const;

/**
 * How much of the file is inspected.
 *
 * 512 bytes covers a shebang line, a copyright banner and the first imports — the region
 * where every genuine CLI entry announces itself. Reading the whole file would mean loading
 * a multi-megabyte bundle to answer a yes-or-no question.
 */
export const HEAD_BYTES = 512;

/**
 * Smallest plausible entry file.
 *
 * A real CLI entry is thousands of bytes. Anything under this is a placeholder or a
 * truncated write, and reporting it as empty is more useful than reporting it as "not
 * JavaScript", because the remedy is a reinstall rather than an investigation.
 */
export const MINIMUM_ENTRY_BYTES = 8;

/** The Unicode byte-order mark, as a code point. */
const BYTE_ORDER_MARK = 0xfeff;

/** Every diagnostic produced here blocks a launch: the entry is what gets interpreted. */
function blocking(
  code: CypressExecutableDiagnostic["code"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressExecutableDiagnostic {
  return { code, severity: "blocking", message, hint, evidence };
}

/** Drops the absent cases, so an accumulating step can be written as a list of "maybe". */
function compact(
  diagnostics: readonly (CypressExecutableDiagnostic | null)[],
): readonly CypressExecutableDiagnostic[] {
  return Object.freeze(
    diagnostics.filter(
      (entry): entry is CypressExecutableDiagnostic => entry !== null,
    ),
  );
}

/** A verdict of "not usable", carrying whatever facts were established before the refusal. */
function failure(
  path: AbsolutePath,
  sizeBytes: number,
  shebang: string | null,
  diagnostics: readonly CypressExecutableDiagnostic[],
): CypressEntryValidation {
  return Object.freeze({
    path,
    sizeBytes,
    kind: "unknown",
    shebang,
    diagnostics: Object.freeze([...diagnostics]),
  });
}

/** Regular files and links to them are both plausible entry points; directories are not. */
function isFileLike(kind: CypressHostStatKind): boolean {
  return kind === "file" || kind === "symlink";
}

/** Strips a byte-order mark, which would otherwise hide a shebang on the first line. */
function stripByteOrderMark(text: string): string {
  return text.codePointAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text;
}

/** Returns the shebang line when the file opens with one, otherwise `null`. */
function readShebang(head: string): string | null {
  if (!head.startsWith("#!")) return null;

  const end = head.indexOf("\n");
  return (end === -1 ? head : head.slice(0, end)).trim();
}

/**
 * The file that was actually inspected, after any link was followed.
 *
 * `size` belongs to this path, not to the declared one: for a symlink, the declared path's
 * size is the length of the target string, which is a fact about the link rather than about
 * the program.
 */
interface EntryTarget {
  readonly path: AbsolutePath;
  readonly size: number;
}

type TargetResolution =
  | { readonly ok: true; readonly target: EntryTarget }
  | { readonly ok: false; readonly diagnostic: CypressExecutableDiagnostic };

/**
 * Resolves the file to inspect, following one level of symbolic link.
 *
 * Containment is judged on the *target*, because a declared path inside the package says
 * nothing about where a link points. This mirrors the rule already used for package
 * resolution: the boundary is checked on the real path, once.
 */
async function resolveTarget(
  host: CypressResolutionHost,
  entryPath: AbsolutePath,
  packageRoot: AbsolutePath,
): Promise<TargetResolution> {
  const info = await host.stat(entryPath);

  if (info === null) {
    return {
      ok: false,
      diagnostic: blocking(
        "CYPRESS_ENTRY_MISSING",
        "The declared Cypress entry point does not exist.",
        "Reinstall Cypress from the project root; the package appears incomplete.",
        [entryPath],
      ),
    };
  }

  if (info.kind !== "symlink") {
    return isFileLike(info.kind)
      ? { ok: true, target: { path: entryPath, size: info.size } }
      : {
          ok: false,
          diagnostic: blocking(
            "CYPRESS_ENTRY_NOT_A_FILE",
            "The declared Cypress entry point is not a file.",
            "Reinstall Cypress; the package layout is not intact.",
            [entryPath, info.kind],
          ),
        };
  }

  const target = await host.realPath(entryPath);

  if (target === null) {
    return {
      ok: false,
      diagnostic: blocking(
        "CYPRESS_ENTRY_UNREADABLE",
        "The entry point is a symbolic link that cannot be followed.",
        "Reinstall Cypress; the link target is missing.",
        [entryPath],
      ),
    };
  }

  if (!isPathInside(target, packageRoot)) {
    return {
      ok: false,
      diagnostic: blocking(
        "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
        "The entry point is a symbolic link that resolves outside the installed package.",
        "Reinstall the package; a linked entry point from outside it will not be executed.",
        [entryPath, target, packageRoot],
      ),
    };
  }

  const targetInfo = await host.stat(target);

  if (targetInfo === null || !isFileLike(targetInfo.kind)) {
    return {
      ok: false,
      diagnostic: blocking(
        "CYPRESS_ENTRY_NOT_A_FILE",
        "The declared Cypress entry point does not resolve to a file.",
        "Reinstall Cypress; the package layout is not intact.",
        [entryPath, target],
      ),
    };
  }

  return { ok: true, target: { path: target, size: targetInfo.size } };
}

/**
 * Decides whether the inspected header looks like a JavaScript program.
 *
 * Deliberately generous — extension, shebang or marker is enough — because the cost of a
 * false positive is a refused run that a developer can explain, while the cost of a false
 * negative is executing something that was never a program. The decisive case is a NUL byte:
 * no text file contains one, so binary content is rejected regardless of any other signal.
 */
function looksLikeJavaScript(head: string, entryPath: string): boolean {
  if (head.includes("\u0000")) return false;

  if (
    JAVASCRIPT_SUFFIXES.some((suffix) =>
      entryPath.toLowerCase().endsWith(suffix),
    )
  ) {
    return true;
  }

  return JAVASCRIPT_MARKERS.some((marker) => head.includes(marker));
}

/**
 * Validates an entry point against the package it claims to belong to.
 *
 * Three structural checks can each end the evaluation, because nothing further can be learned
 * once one of them fails: a path outside the package, a path that is not a file, a link that
 * cannot be followed. The two remaining checks — size and content — are independent, so they
 * both run and both report, which is what turns "something is wrong with Cypress" into two
 * sentences a developer can act on.
 */
export async function validateEntry(
  host: CypressResolutionHost,
  entryPath: AbsolutePath,
  packageRoot: AbsolutePath,
): Promise<CypressEntryValidation> {
  // 1. The declared path must be inside the package before anything is read.
  if (!isPathInside(entryPath, packageRoot)) {
    return failure(entryPath, 0, null, [
      blocking(
        "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
        "The entry point resolves outside the installed package.",
        "Reinstall the package; do not link or copy an entry point from outside it.",
        [entryPath, packageRoot],
      ),
    ]);
  }

  // 2. Which file are we really inspecting?
  const resolved = await resolveTarget(host, entryPath, packageRoot);
  if (!resolved.ok) {
    return failure(entryPath, 0, null, [resolved.diagnostic]);
  }

  const { target } = resolved;

  // 3. Readability, before any judgement about content.
  const head = await host.readHead(target.path, HEAD_BYTES);
  if (head === null) {
    return failure(entryPath, target.size, null, [
      blocking(
        "CYPRESS_ENTRY_UNREADABLE",
        "The Cypress entry point could not be read.",
        "Check the file permissions and ownership of the installed package.",
        [entryPath],
      ),
    ]);
  }

  // 4. Size and content are independent faults, so both are gathered.
  const inspected = stripByteOrderMark(head);
  const shebang = readShebang(inspected);
  const isJavaScript = looksLikeJavaScript(inspected, entryPath);

  const sizeDiagnostic =
    target.size < MINIMUM_ENTRY_BYTES
      ? blocking(
          "CYPRESS_ENTRY_EMPTY",
          "The Cypress entry point is empty or truncated.",
          "Reinstall Cypress; the package download may have been interrupted.",
          [entryPath, `${target.size} bytes`],
        )
      : null;

  const contentDiagnostic = isJavaScript
    ? null
    : blocking(
        "CYPRESS_ENTRY_NOT_JAVASCRIPT",
        "The declared Cypress entry point does not look like a JavaScript program.",
        "Reinstall Cypress; a replaced entry point will not be executed.",
        [
          entryPath,
          inspected.includes("\u0000")
            ? "binary content"
            : `first ${HEAD_BYTES} bytes inspected`,
        ],
      );

  return Object.freeze({
    path: entryPath,
    sizeBytes: target.size,
    kind: isJavaScript ? "javascript" : "unknown",
    shebang,
    diagnostics: compact([sizeDiagnostic, contentDiagnostic]),
  });
}
