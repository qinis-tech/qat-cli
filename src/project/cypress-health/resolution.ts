/**
 * Project-local resolution of the Cypress package, as a health-check fact.
 *
 * This module establishes exactly one of the six Cypress facts — *is the declared
 * package actually installed, and where?* — and it does so by delegating to the one
 * resolver that owns that question. It no longer walks the filesystem itself: a second
 * implementation of "which Cypress belongs to this project" would eventually disagree
 * with the first, and the disagreement would surface as a doctor that reports healthy
 * while a run refuses to start.
 *
 * What remains here is genuinely local to the health layer:
 *
 *  • the mapping from a resolution to the health contract's `outcome`/`failure` shape;
 *  • `hoistedFrom`, the one detail the shared resolution does not carry, because it is
 *    report furniture rather than a resolution decision;
 *  • the self-resolution guard, which only this layer knows about: QAT's own
 *    installation is a safety boundary, not a project fact.
 *
 * Two properties are preserved from the previous implementation because they were
 * right: nothing is imported or executed (the manifest is read as data), and every
 * rejection is returned rather than thrown — "not installed" is an expected answer the
 * diagnostic exists to report.
 */
import path from "node:path";

import {
  createNodeCypressResolutionHost,
  isPathInside,
  MAX_ANCESTOR_DEPTH,
  resolveCypressInstallation,
  type CypressCompatibilityPolicy,
  type CypressResolution as InstallationResolution,
  type CypressResolutionDiagnosticCode,
  type CypressResolutionHost,
} from "../cypress-resolution/index.js";

import type {
  CypressResolution as HealthCypressResolution,
  CypressResolutionFailure,
} from "./contracts.js";

/**
 * A policy that accepts anything.
 *
 * Whether a version is *supported* is a different fact, judged by the compatibility
 * check with its own evidence and its own remediation text. Asking resolution to judge
 * it here as well would produce two messages for one problem, so this layer keeps the
 * question open on purpose.
 */
const PERMISSIVE_COMPATIBILITY: CypressCompatibilityPolicy = Object.freeze({
  minimum: "0.0.0",
  maximumExclusive: "9999.0.0",
  isSupported: () => true,
});

/** Declared-range drift is likewise judged by the dependency fact, not here. */
const ACCEPT_ANY_RANGE = (): boolean => true;

/* -------------------------------------------------------------------------- */
/* Public shapes                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The contract result, plus the one detail the contract cannot carry.
 *
 * `hoistedFrom` records the ancestor whose `node_modules` provided the package, or
 * `null` when it came from the project itself. It widens the contract structurally, so
 * it can be consumed as either: the port stays small while evidence stays informative.
 */
export interface CypressResolutionDetail extends HealthCypressResolution {
  readonly hoistedFrom: string | null;
}

export interface ResolveCypressPackageOptions {
  readonly projectRoot: string;
  /**
   * Outermost directory the search may inspect.
   *
   * Omitted means "the project itself", which is the strictest honest boundary. Passing
   * the workspace root is what enables hoisted installations to be recognised as
   * belonging to the project; the composition root owns that decision, because it is
   * the only place that knows what the workspace is.
   */
  readonly workspaceRoot?: string;
  /**
   * Absolute root of QAT's own installation.
   *
   * Supplied by the composition root, which already knows where QAT is installed for
   * version reporting. Resolution is anchored at the project and cannot normally reach
   * it, but a project nested inside QAT's own directory must never inherit QAT's
   * Cypress and call itself healthy.
   */
  readonly ownInstallationRoot?: string;
  /** Injected in tests; defaults to the real filesystem through the shared host. */
  readonly host?: CypressResolutionHost;
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Resolves the Cypress package belonging to one project.
 *
 * Order of judgement is fixed and matters:
 *   1. resolve inside the approved boundary, through the shared resolver;
 *   2. reject anything inside QAT's own installation — checked *before* the hoisting
 *      rule, because safety must win over convenience;
 *   3. classify where the package lives, so the report can say "hoisted" honestly;
 *   4. return the version as data.
 */
export async function resolveCypressPackage(
  options: ResolveCypressPackageOptions,
): Promise<CypressResolutionDetail> {
  const projectRoot = path.resolve(options.projectRoot);
  const workspaceRoot = path.resolve(options.workspaceRoot ?? projectRoot);

  const host = options.host ?? createNodeCypressResolutionHost(workspaceRoot);

  const resolution = await resolveCypressInstallation(projectRoot, {
    host,
    compatibility: PERMISSIVE_COMPATIBILITY,
    satisfiesRange: ACCEPT_ANY_RANGE,
  });

  // No candidate at all: translate the first blocking diagnostic that describes the
  // *package* fact. Diagnostics about the executable or the configuration belong to
  // other facts and are judged there, not restated here.
  //
  // The directory travels with the refusal. "Which installation is damaged" is the first
  // thing a reader needs and the last thing they can reconstruct from a failure name, and
  // the resolver recorded it as evidence when it refused the file.
  if (resolution.selected === null) {
    return notInstalled(
      failureForDiagnostics(resolution.diagnostics.map((entry) => entry.code)),
      unusablePackageDirectory(resolution),
    );
  }

  const packageDirectory = resolution.selected.packageRoot;

  if (
    await isWithinOwnInstallation(
      host,
      packageDirectory,
      options.ownInstallationRoot,
    )
  ) {
    return notInstalled("rejected-outside-project", packageDirectory);
  }

  const hoisting = locateHoistingLocation(
    packageDirectory,
    projectRoot,
    host.platform,
  );
  if (hoisting.origin === "outside") {
    return notInstalled("rejected-outside-project", packageDirectory);
  }

  // Annotated before freezing so every literal is contextually typed by the contract;
  // findings are shared with the report, the JSON export and the history store, so
  // immutability must not be optional.
  const resolved: CypressResolutionDetail = {
    outcome: "resolved",
    packageDirectory,
    // `null` rather than a guess: a readable package with no usable version is a real
    // state, and the compatibility check reports it as "version unknown" instead of
    // inventing one.
    version: resolution.selected.version,
    failure: null,
    hoistedFrom: hoisting.origin === "ancestor" ? hoisting.ancestor : null,
  };

  return Object.freeze(resolved);
}

/**
 * Chooses the health failure that best describes why no package was resolved.
 *
 * A single reason is returned because the contract carries one; the full diagnostic set
 * remains available on the resolution for anything that needs the detail.
 */
function failureForDiagnostics(
  codes: readonly CypressResolutionDiagnosticCode[],
): CypressResolutionFailure {
  const has = (code: CypressResolutionDiagnosticCode) => codes.includes(code);

  if (has("CYPRESS_OUTSIDE_WORKSPACE")) return "rejected-outside-project";
  if (has("CYPRESS_PACKAGE_UNREADABLE") || has("CYPRESS_VERSION_UNREADABLE")) {
    return "unreadable-package-manifest";
  }
  return "not-resolvable";
}

/**
 * The package directory a refusal is about, when the resolver recorded one.
 *
 * A candidate only exists for a manifest that parsed, so an unreadable installation has no
 * candidate to name. The diagnostic that refused it does carry the manifest path as
 * evidence, and the health contract promises the caller a directory they can remove — so it
 * is recovered from that evidence rather than re-derived.
 *
 * Reading it here, rather than re-probing the directory, keeps "what counts as an unreadable
 * manifest" in the resolver, where the parse happened. A refusal for any other reason names
 * nothing, because nothing about a directory explains it.
 */
function unusablePackageDirectory(
  resolution: InstallationResolution,
): string | null {
  for (const diagnostic of resolution.diagnostics) {
    if (diagnostic.code !== "CYPRESS_PACKAGE_UNREADABLE") continue;

    const manifestPath = diagnostic.evidence[0];
    if (manifestPath !== undefined) return path.dirname(manifestPath);
  }

  return null;
}

/* -------------------------------------------------------------------------- */
/* Containment                                                                 */
/* -------------------------------------------------------------------------- */

type HoistingLocation =
  | { readonly origin: "project" }
  | { readonly origin: "ancestor"; readonly ancestor: string }
  | { readonly origin: "outside" };

/**
 * Classifies where a resolved package lives, relative to the project.
 *
 * Walking ancestors is deliberate: resolution legitimately accepts a workspace-hoisted
 * copy, and the report should say so rather than implying the project has its own.
 * Anything not on that chain is not this project's Cypress.
 *
 * The depth bound is imported rather than redeclared, so the boundary this file explains
 * and the boundary the resolver enforces can never drift apart.
 */
function locateHoistingLocation(
  packageDirectory: string,
  projectRoot: string,
  platform: NodeJS.Platform,
): HoistingLocation {
  if (isWithin(packageDirectory, projectRoot, platform))
    return { origin: "project" };

  let current = projectRoot;

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const parent = path.dirname(current);

    // Reached a filesystem root without matching an ancestor: not part of this
    // project's workspace.
    if (parent === current) return { origin: "outside" };

    if (
      isWithin(packageDirectory, path.join(parent, "node_modules"), platform)
    ) {
      return { origin: "ancestor", ancestor: parent };
    }

    current = parent;
  }

  return { origin: "outside" };
}

/**
 * True when the package lives inside QAT's own installation.
 *
 * Compared on real paths: a symlink in the project's `node_modules` pointing back into
 * the tool's dependencies would otherwise read as project-local.
 */
async function isWithinOwnInstallation(
  host: CypressResolutionHost,
  packageDirectory: string,
  ownInstallationRoot: string | undefined,
): Promise<boolean> {
  if (ownInstallationRoot === undefined) return false;

  const realOwnRoot =
    (await host.realPath(ownInstallationRoot)) ?? ownInstallationRoot;
  const realPackage =
    (await host.realPath(packageDirectory)) ?? packageDirectory;

  return isWithin(realPackage, realOwnRoot, host.platform);
}

/**
 * True when `child` is `parent` or lives beneath it.
 *
 * Kept as an export because callers and tests outside this module already depend on it,
 * but no longer implemented here: it delegates to the shared containment check, so there
 * is one answer to "is this path inside that path" in the codebase.
 *
 * That shared check compares real, resolved paths and uses `path.relative` rather than
 * string prefixes, so `/app-evil` is not treated as living inside `/app`. The platform
 * is a parameter with a default so the Windows branch is testable on any runner.
 */
export function isWithin(
  child: string,
  parent: string,
  platform: NodeJS.Platform = process.platform,
): boolean {
  return isPathInside(child, parent, platform);
}

/* -------------------------------------------------------------------------- */
/* Factories                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Builds the port the collector and checks depend on.
 *
 * The factory exists so the composition root decides *once* what the workspace boundary
 * and QAT's own installation root are, rather than every call site re-deriving them —
 * the usual way two components end up with two definitions of the same safety boundary.
 */
export function createNodeCypressResolver(
  options: Omit<ResolveCypressPackageOptions, "projectRoot"> = {},
): {
  readonly resolve: (projectRoot: string) => Promise<CypressResolutionDetail>;
} {
  return Object.freeze({
    resolve: (projectRoot: string) =>
      resolveCypressPackage({ ...options, projectRoot }),
  });
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                     */
/* -------------------------------------------------------------------------- */

/** Builds the frozen "not installed" result, so evidence shape never varies. */
function notInstalled(
  failure: CypressResolutionFailure,
  packageDirectory: string | null = null,
): CypressResolutionDetail {
  const result: CypressResolutionDetail = {
    outcome: "not-installed",
    packageDirectory,
    version: null,
    failure,
    hoistedFrom: null,
  };

  return Object.freeze(result);
}
