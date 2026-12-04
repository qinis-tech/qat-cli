/**
 * Finding candidate Cypress packages.
 *
 * Two jobs, both deliberately boring: read what the project *asked for* (its
 * declared range), and find what is actually *on disk* (every reachable package).
 * Keeping them separate is what lets a later stage distinguish "the lockfile drifted"
 * from "nothing is installed" — two problems with entirely different fixes.
 *
 * One rule governs this whole file: a version is only ever read from a manifest.
 * Nothing here executes a package to ask how old it is. That keeps discovery free of
 * side effects and safe to run against a project somebody else wrote.
 */
import { join, sep } from "node:path";

import type { CypressResolutionContext } from "./context.js";
import type {
  CypressLayout,
  CypressPackageCandidate,
  CypressResolutionDiagnostic,
} from "./contracts.js";
import { isPathInside, type CypressResolutionHost } from "./host.js";

/**
 * Fields a project may legitimately declare Cypress in, in priority order.
 *
 * Order matters: a project that lists Cypress in both `dependencies` and
 * `peerDependencies` is asking for the runtime dependency to be installed, so the
 * first match wins and the field is recorded for the diagnostic.
 */
export const DECLARATION_FIELDS = [
  "dependencies",
  "devDependencies",
  "optionalDependencies",
  "peerDependencies",
] as const;

/** Semantic version, with the pre-release and build suffixes Cypress actually uses. */
const SEMANTIC_VERSION =
  /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

/** Markers that identify a plug-and-play dependency layout. */
const PLUG_AND_PLAY_MARKERS = [".pnp.cjs", ".pnp.js"] as const;

export interface DeclaredRange {
  readonly range: string;
  readonly field: string;
}

/**
 * Reads one property from an unknown JSON value.
 *
 * Parsed JSON is `unknown` by construction, and an object-shaped value is the only
 * interesting case. Centralising the guard and the indexed read here means every
 * caller below works with plain values and none of them repeats a cast.
 */
function readProperty(source: unknown, key: string): unknown {
  if (typeof source !== "object" || source === null) return undefined;
  return (source as Record<string, unknown>)[key];
}

/** Reads a non-empty string property, or `null` when it is absent or another type. */
function readStringProperty(source: unknown, key: string): string | null {
  const value = readProperty(source, key);
  return typeof value === "string" && value.length > 0 ? value : null;
}

/**
 * Reads the range the project declares for Cypress.
 *
 * Returns `null` when nothing is declared, which is information rather than an
 * error: an installed-but-undeclared package is a valid, if unreproducible, state
 * and gets its own diagnostic.
 */
export function readDeclaredRange(manifest: unknown): DeclaredRange | null {
  for (const field of DECLARATION_FIELDS) {
    const range = readStringProperty(readProperty(manifest, field), "cypress");
    if (range !== null) return { range, field };
  }
  return null;
}

/**
 * Reads the installed version from a package manifest.
 *
 * Returns `null` for anything that is not a semantic version. Accepting a loose
 * string here would push the ambiguity into every later comparison, where it would
 * be far harder to explain.
 */
export function readInstalledVersion(manifest: unknown): string | null {
  const version = readStringProperty(manifest, "version");
  return version !== null && SEMANTIC_VERSION.test(version) ? version : null;
}

export interface CandidateDiscovery {
  readonly candidates: readonly CypressPackageCandidate[];
  readonly layout: CypressLayout;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
}

export interface CandidateDiscoveryInput {
  readonly host: CypressResolutionHost;
  readonly context: CypressResolutionContext;
  readonly declaredRange: DeclaredRange | null;
  readonly satisfiesRange: (version: string, range: string) => boolean;
}

function diagnostic(
  code: CypressResolutionDiagnostic["code"],
  severity: CypressResolutionDiagnostic["severity"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressResolutionDiagnostic {
  return Object.freeze({
    code,
    severity,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/** True when a resolved path passes through a pnpm store directory. */
function isInsidePnpmStore(path: string): boolean {
  return path.split(sep).includes(".pnpm");
}

/**
 * Detects a plug-and-play layout.
 *
 * Only consulted when nothing was found on disk, because the marker files are the
 * only way to tell "dependencies are not installed" apart from "dependencies are
 * installed in a layout that has no files to inspect".
 */
async function hasPlugAndPlayMarker(
  host: CypressResolutionHost,
  projectRoot: string,
): Promise<string | null> {
  for (const marker of PLUG_AND_PLAY_MARKERS) {
    const path = join(projectRoot, marker);
    const info = await host.stat(path);
    if (info !== null && info.kind === "file") return path;
  }
  return null;
}

/**
 * The executable path a manifest declares, or `null`.
 *
 * `bin` may be a string (one command, named after the package) or a map of command names. Cypress publishes a map,
 * but supporting both costs nothing and avoids failing on a repackaged copy.
 */
function readBinEntry(manifest: unknown): string | null {
  if (typeof manifest !== "object" || manifest === null) return null;

  const bin = (manifest as Record<string, unknown>)["bin"];
  if (typeof bin === "string" && bin.length > 0) return bin;

  if (typeof bin === "object" && bin !== null) {
    const entry = (bin as Record<string, unknown>)["cypress"];
    if (typeof entry === "string" && entry.length > 0) return entry;
  }

  return null;
}

/**
 * Discovers every candidate reachable inside the approved boundary.
 *
 * Candidates are returned nearest first. Containment is judged on the real path,
 * after symlinks are followed: package managers symlink legitimately, and a hostile
 * tree does not, so the only trustworthy question is where the bytes really live.
 */
export async function discoverCandidates(
  input: CandidateDiscoveryInput,
): Promise<CandidateDiscovery> {
  const { host, context, declaredRange, satisfiesRange } = input;

  const candidates: CypressPackageCandidate[] = [];
  const diagnostics: CypressResolutionDiagnostic[] = [];
  const seenPackageRoots = new Set<string>();
  let sawPnpmStore = false;

  for (const moduleDirectory of context.moduleDirectories) {
    const packageRoot = join(moduleDirectory.path, "cypress");
    const manifestPath = join(packageRoot, "package.json");
    const read = await host.readJson(manifestPath);

    // Absent here means "try the next module directory", which is the normal path
    // through a monorepo rather than a problem worth reporting.
    if (read.status === "missing") continue;

    if (read.status === "unreadable") {
      diagnostics.push(
        diagnostic(
          "CYPRESS_PACKAGE_UNREADABLE",
          "blocking",
          "A Cypress package was found but its manifest could not be read.",
          "Reinstall dependencies so the package manifest is intact.",
          [manifestPath],
        ),
      );
      continue;
    }

    const resolvedRoot = (await host.realPath(packageRoot)) ?? packageRoot;

    if (!isPathInside(resolvedRoot, context.workspaceRoot, host.platform)) {
      diagnostics.push(
        diagnostic(
          "CYPRESS_OUTSIDE_WORKSPACE",
          "blocking",
          "A Cypress package resolves outside the workspace and will not be used.",
          "Reinstall dependencies inside the workspace instead of linking the package from outside it.",
          [packageRoot, resolvedRoot, context.workspaceRoot],
        ),
      );
      continue;
    }

    // Two module directories can resolve to the same physical package through
    // symlinks. Counting it twice would manufacture an ambiguity that does not exist.
    if (seenPackageRoots.has(resolvedRoot)) continue;
    seenPackageRoots.add(resolvedRoot);

    if (isInsidePnpmStore(resolvedRoot)) sawPnpmStore = true;

    const version = readInstalledVersion(read.value);
    if (version === null) {
      diagnostics.push(
        diagnostic(
          "CYPRESS_VERSION_UNREADABLE",
          "blocking",
          "The installed Cypress package does not report a usable version.",
          "Reinstall dependencies so the package manifest reports a semantic version.",
          [manifestPath],
        ),
      );
    }

    candidates.push(
      Object.freeze({
        packageRoot: resolvedRoot,
        manifestPath,
        version,
        source: moduleDirectory.source,
        moduleDirectory: moduleDirectory.path,
        satisfiesDeclaredRange:
          version !== null && declaredRange !== null
            ? satisfiesRange(version, declaredRange.range)
            : null,
        binEntry: readBinEntry(read.value),
      }),
    );
  }

  if (candidates.length > 0) {
    return Object.freeze({
      candidates: Object.freeze(candidates),
      layout: sawPnpmStore ? "pnpm" : "node_modules",
      diagnostics: Object.freeze(diagnostics),
    });
  }

  // Nothing found. If the project uses a layout with no files to inspect, say so —
  // reporting "not installed" would be a false statement about a working project.
  const marker = await hasPlugAndPlayMarker(host, context.projectRoot);
  if (marker !== null) {
    diagnostics.push(
      diagnostic(
        "CYPRESS_UNSUPPORTED_LAYOUT",
        "blocking",
        "This project uses a plug-and-play dependency layout, which cannot be resolved on disk.",
        "Install dependencies with a node-modules linker so the Cypress package is physically present.",
        [marker],
      ),
    );
    return Object.freeze({
      candidates: Object.freeze([]),
      layout: "yarn-pnp",
      diagnostics: Object.freeze(diagnostics),
    });
  }

  return Object.freeze({
    candidates: Object.freeze([]),
    layout: "none",
    diagnostics: Object.freeze(diagnostics),
  });
}
