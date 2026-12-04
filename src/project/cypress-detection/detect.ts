/**
 * The detection engine.
 *
 * Reads what the project declares, what is actually installed, which configuration files exist and how the
 * directory is laid out, then classifies the directory with the evidence attached.
 *
 * Installation is not decided here. It is asked of the one resolver that owns "which Cypress belongs to this
 * project", so detection and every other consumer give the same answer for the same tree. Declaration and the
 * manifest itself stay with package discovery, because "the project asked for Cypress", "the project says what
 * it is called" and "Cypress is installed" are three different facts with three different remedies.
 *
 * ## Where the workspace boundary comes from
 *
 * Installation resolution needs a boundary: a hoisted copy lives outside the project by construction, and the
 * resolver will not walk past a boundary nobody named. Three sources supply it, in this order — an injected host,
 * then the caller's option, then the tree itself. The third is what makes `qat doctor /repo/packages/app` work
 * without a flag: the repository root says in its own manifest that the directory is a member.
 *
 * Order matters. An injected host comes first because a test that supplies one has already decided where the
 * machine ends; inferring on top of it would make the fixture's boundary a suggestion rather than a fact.
 *
 * ## What it will not do
 *
 * - **It does not modify anything.** Every operation is a read; there is no write path in this module or in the
 *   modules it delegates to.
 * - **It does not run Cypress.** The installed package is identified by reading its manifest, never by executing
 *   it. A project whose Cypress is not installed is still *detected*, because identifying a project and being
 *   able to run it are different questions.
 * - **It does not judge compatibility.** A version outside the supported window is recorded, not refused; that
 *   verdict belongs to the compatibility check, which owns the wording and the remediation.
 * - **It does not throw for an unfavourable verdict.** Absence, ambiguity and an unusable format are answers. It
 *   throws only when input cannot be read — a manifest that does not parse — because that is a broken file rather
 *   than a missing one.
 */
import { DEFAULT_MAX_PARENT_DEPTH } from "../contracts.js";
import {
  createNodeCypressResolutionHost,
  deriveWorkspaceBoundary,
  resolveCypressInstallation,
  type CypressCompatibilityPolicy,
} from "../cypress-resolution/index.js";
import { discoverPackages } from "../package-discovery/index.js";

import { findConfigurations } from "./configuration.js";
import { DetectionVerdict } from "./contracts.js";
import type {
  CypressDetection,
  DetectionInstallation,
  DetectionOptions,
  DetectionPackageEvidence,
} from "./contracts.js";
import { readLayout } from "./layout.js";

/** The framework's npm package name. Separate from its identifier so the two can diverge later. */
const CYPRESS_PACKAGE = "cypress";

/**
 * A policy that accepts anything.
 *
 * Whether a version is supported is a different fact, judged by the compatibility check with its own evidence.
 * Asking resolution to judge it here as well would produce two messages for one problem, and detection would start
 * refusing projects it exists to describe.
 */
const PERMISSIVE_COMPATIBILITY: CypressCompatibilityPolicy = Object.freeze({
  minimum: "0.0.0",
  maximumExclusive: "9999.0.0",
  isSupported: () => true,
});

/** Declared-range drift is judged by the dependency check, not by detection. */
const ACCEPT_ANY_RANGE = (): boolean => true;

/**
 * The boundary to resolve inside.
 *
 * The order is the policy, and each step exists because the one before it cannot answer:
 *
 *  1. **An injected host.** A test that supplies one has already decided where the machine ends; deriving a
 *     boundary on top of it would make the fixture's answer a suggestion.
 *  2. **The caller's option.** A command that knows the repository layout names it, which is cheaper and more
 *     precise than any inference.
 *  3. **The tree.** The nearest ancestor whose own manifest declares this project as a member — or the project
 *     root when nothing does. Only a declaration counts: an ancestor with a `node_modules` and no `workspaces`
 *     field is not this project's workspace, and treating it as one is exactly the silent substitution the
 *     resolver refuses to make.
 */
async function boundaryFor(
  root: string,
  options: DetectionOptions,
): Promise<string> {
  if (options.host !== undefined) return options.host.workspaceRoot;
  if (options.workspaceRoot !== undefined) return options.workspaceRoot;

  // The probe host reads manifests only, so the boundary it carries is irrelevant to what it is asked. It is
  // built around the project root because that is the only boundary known before the answer exists — using the
  // derived value here would be circular.
  return deriveWorkspaceBoundary(root, createNodeCypressResolutionHost(root));
}

export async function detectCypress(
  root: string,
  options: DetectionOptions = {},
): Promise<CypressDetection> {
  const maxDepth = options.maxDepth ?? DEFAULT_MAX_PARENT_DEPTH;
  const workspaceRoot = await boundaryFor(root, options);
  const host = options.host ?? createNodeCypressResolutionHost(workspaceRoot);

  // Four independent readings of the same tree, so they run together. None depends on another's answer: the
  // declaration lookup reads manifests, resolution walks module directories, the configuration scan checks
  // filenames, and the layout scan checks directory names. Doing them in series would quadruple the wall-clock
  // cost for no ordering benefit.
  const [declared, resolution, configurations, layout] = await Promise.all([
    discoverPackages(root, { packageName: CYPRESS_PACKAGE, maxDepth }),
    resolveCypressInstallation(root, {
      host,
      compatibility: PERMISSIVE_COMPATIBILITY,
      satisfiesRange: ACCEPT_ANY_RANGE,
    }),
    findConfigurations(root),
    readLayout(root),
  ]);

  // Declaration and manifest are kept; the *installation* answer from package discovery is dropped, because two
  // answers to one question is how "the doctor says installed, the run says missing" happens — and the resolver's
  // answer is the one every other consumer reads.
  //
  // Both properties are optional, so an absent manifest or an undeclared dependency still produces a valid value:
  // a project with no manifest is a state detection reports, not one it refuses.
  const packages: DetectionPackageEvidence = {
    ...(declared.declaration === undefined
      ? {}
      : { declaration: declared.declaration }),
    ...(declared.manifest === undefined ? {} : { manifest: declared.manifest }),
  };

  const installation: DetectionInstallation = {
    found: resolution.selected !== null,
    packageDirectory: resolution.selected?.packageRoot ?? null,
    version: resolution.selected?.version ?? null,
    source: resolution.selected?.source ?? null,
    // Recorded rather than judged: several reachable copies is worth knowing about here, and explaining it is the
    // resolver's job, in the diagnostic that already names every path.
    candidateCount: resolution.candidates.length,
  };

  const evidence = {
    root,
    configurations: configurations.supported,
    unsupportedConfigurations: configurations.unsupported,
    packages,
    installation,
    layout,
  };

  // Ambiguity first: two usable configurations is a different mistake from none, and it is the one that gets
  // worse if it is ignored.
  if (configurations.supported.length > 1) {
    return { ...evidence, verdict: DetectionVerdict.Ambiguous };
  }

  const [configuration] = configurations.supported;

  if (configuration !== undefined) {
    // A legacy configuration alongside a supported one is a project part-way through a migration, not a failure.
    // It stays in the evidence so a caller can mention it.
    return { ...evidence, verdict: DetectionVerdict.Detected, configuration };
  }

  if (configurations.unsupported.length > 0) {
    return { ...evidence, verdict: DetectionVerdict.Unsupported };
  }

  // Cypress is evidenced, just not by a configuration file: a declared dependency, an installed package, or the
  // conventional directory. Any of the three is enough to say the reader is in a Cypress project with something
  // missing, which is a different message from "this is not a Cypress project".
  //
  // `installation.found` rather than a version check: a package whose version could not be read is still installed,
  // and treating it as absent would turn a readable-directory problem into a "install Cypress" instruction.
  const evidenced =
    packages.declaration !== undefined ||
    installation.found ||
    layout.hasCypressDirectory;

  return {
    ...evidence,
    verdict: evidenced ? DetectionVerdict.Incomplete : DetectionVerdict.Absent,
  };
}
