/**
 * The resolution boundary.
 *
 * Two policies live here, and both are deliberate:
 *
 *  1. The project root must sit inside the approved workspace root. If it does not,
 *     the caller handed us the wrong thing, and saying so is better than walking a
 *     tree that was never ours to inspect.
 *  2. The ancestor walk is bounded in depth and stops at the workspace root, so
 *     resolution can never reach a global prefix, a sibling checkout, or the calling
 *     tool's own dependencies.
 *
 * The result is a plain, ordered list of module directories to inspect. Nothing in
 * this file touches the filesystem: the list is a plan, and the plan is what makes
 * the walk explainable in a diagnostic ("stopped after 12 levels", "the project is
 * outside the workspace").
 */
import { dirname, join, sep } from "node:path";

import type { AbsolutePath, CypressCandidateSource } from "./contracts.js";
import { isPathInside } from "./host.js";

/**
 * How many ancestor levels may be inspected.
 *
 * Twelve is far deeper than any real checkout and far shallower than a pathological
 * tree. It exists so one resolution cannot become an unbounded filesystem tour when
 * a symlink loop or a synthetic directory chain is involved.
 */
export const MAX_ANCESTOR_DEPTH = 12;

/** One module directory to inspect, and why it is on the list. */
export interface CypressModuleDirectory {
  readonly path: AbsolutePath;
  readonly source: CypressCandidateSource;
}

export interface CypressResolutionContext {
  /** The project the run belongs to, with a trailing separator removed. */
  readonly projectRoot: AbsolutePath;
  /** The approved outer boundary, with a trailing separator removed. */
  readonly workspaceRoot: AbsolutePath;
  /** Module directories to inspect, nearest first. Empty when outside the boundary. */
  readonly moduleDirectories: readonly CypressModuleDirectory[];
  /** True when the depth limit stopped the walk before the workspace root was reached. */
  readonly bounded: boolean;
  /** True when the project root is not inside the workspace root at all. */
  readonly outsideWorkspace: boolean;
}

/**
 * Removes a trailing separator without ever damaging a filesystem root.
 *
 * `/work/` and `/work` must compare equal, but `/` must stay `/` and `C:\` must stay
 * `C:\` — trimming those would produce an empty path or a bare drive letter.
 */
function withoutTrailingSeparator(path: string): string {
  if (path.length <= 1 || !path.endsWith(sep)) return path;
  const trimmed = path.slice(0, -sep.length);
  return dirname(trimmed) === trimmed ? path : trimmed;
}

/**
 * Path equality for the platform.
 *
 * Case is folded on Windows because `C:\Work` and `c:\work` are one directory, and
 * treating them as two would make the walk miss the workspace root and then report a
 * boundary it never proved.
 */
function samePath(
  left: string,
  right: string,
  platform: NodeJS.Platform,
): boolean {
  return platform === "win32"
    ? left.toLowerCase() === right.toLowerCase()
    : left === right;
}

/**
 * Builds the ordered list of module directories to inspect.
 *
 * Order is nearest-first, matching the lookup order every Node developer already
 * expects, so the winner needs no explanation. The walk stops at the workspace root
 * rather than at the filesystem root, because anything above it belongs to somebody
 * else — including this tool.
 */
export function buildResolutionContext(
  projectRoot: AbsolutePath,
  workspaceRoot: AbsolutePath,
  platform: NodeJS.Platform = "linux",
): CypressResolutionContext {
  const project = withoutTrailingSeparator(projectRoot);
  const workspace = withoutTrailingSeparator(workspaceRoot);

  // Refuse to plan a walk we are not allowed to perform. The caller turns this into
  // a blocking diagnostic; returning an empty plan keeps the decision in one place.
  if (!isPathInside(project, workspace, platform)) {
    return Object.freeze({
      projectRoot: project,
      workspaceRoot: workspace,
      moduleDirectories: Object.freeze([]),
      bounded: false,
      outsideWorkspace: true,
    });
  }

  const moduleDirectories: CypressModuleDirectory[] = [];
  let bounded = false;
  let current: string = project;
  let depth = 0;

  while (true) {
    const atWorkspaceRoot = samePath(current, workspace, platform);
    const atProjectRoot = samePath(current, project, platform);

    moduleDirectories.push(
      Object.freeze({
        path: join(current, "node_modules"),
        // `direct` is tested first, and the order is load-bearing. In a single-package repository the
        // project root *is* the workspace root, so both predicates are true for the same directory —
        // and the honest answer there is "this is the project's own copy", not "this is a shared one".
        // Labelling it `workspace` would make every ordinary project look hoisted, which is what a
        // diagnostic about a ghost install keys on.
        source: atProjectRoot
          ? "direct"
          : atWorkspaceRoot
            ? "workspace"
            : "hoisted",
      }),
    );

    if (atWorkspaceRoot) break;

    const parent = dirname(current);

    // Defensive: reached a filesystem root without meeting the workspace root. Only
    // possible with case or encoding oddities, and stopping is the honest response.
    if (samePath(parent, current, platform)) {
      bounded = true;
      break;
    }

    // Defensive: never step outside the boundary, even if an above check is wrong.
    if (!isPathInside(parent, workspace, platform)) {
      bounded = true;
      break;
    }

    if (depth + 1 >= MAX_ANCESTOR_DEPTH) {
      bounded = true;
      break;
    }

    current = parent;
    depth += 1;
  }

  return Object.freeze({
    projectRoot: project,
    workspaceRoot: workspace,
    moduleDirectories: Object.freeze(moduleDirectories),
    bounded,
    outsideWorkspace: false,
  });
}

/**
 * A one-line summary for logs.
 *
 * Lists sources and counts rather than every path, so a verbose diagnostic stays
 * readable while still answering "how far did it look?".
 */
export function describeResolutionContext(
  context: CypressResolutionContext,
): string {
  if (context.outsideWorkspace) {
    return `project ${context.projectRoot} is outside workspace ${context.workspaceRoot}`;
  }

  const sources = context.moduleDirectories
    .map((directory) => directory.source)
    .join(" > ");
  const bound = context.bounded
    ? ` · stopped at ${MAX_ANCESTOR_DEPTH} levels`
    : "";
  return `${context.moduleDirectories.length} module director(ies): ${sources}${bound}`;
}
