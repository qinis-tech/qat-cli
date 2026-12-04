/**
 * Establishing the process working directory.
 *
 * Cypress resolves almost everything relative to the directory it is started in: the
 * configuration file, the plugins file, the support file, the default spec pattern, and
 * where screenshots and videos are written. Starting it anywhere other than the project
 * root is the quietest failure this tool can produce — the run succeeds, against the
 * wrong project, and the first sign of trouble is a report nobody trusts.
 *
 * So the working directory is not inherited from the caller and not left to the process
 * utility's default. It is established here, once, with the three checks that actually
 * go wrong in practice: the directory is missing, it is not a directory, or it is not
 * where the caller said it was.
 *
 * This module also records whether the path was reached through a symlink. That detail is
 * invisible until it is not: on macOS `/var` is a link to `/private/var`, so a temp
 * directory compared against a workspace root can look like two different trees while
 * being the same one.
 */
import type { AbsolutePath } from "../../core/domain/primitives.js";
import type { CypressResolutionHost } from "../cypress-resolution/host.js";
import { isPathInside } from "../cypress-resolution/host.js";

import type { CypressExecutableDiagnostic } from "./contracts.js";

/**
 * The working directory decision.
 *
 * `workingDirectory` is the path the caller asked for and the path the process will be
 * given; `resolvedPath` is where that path actually lives. Both are reported because a
 * diagnostic that shows only one of them cannot explain a symlinked workspace.
 */
export interface WorkingDirectoryResolution {
  readonly workingDirectory: AbsolutePath | null;
  readonly resolvedPath: AbsolutePath | null;
  /** True when following symlinks landed somewhere other than the declared path. */
  readonly changedBySymlink: boolean;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/** True when a working directory was established and nothing blocks the launch. */
export function isWorkingDirectoryUsable(
  resolution: WorkingDirectoryResolution,
): boolean {
  return (
    resolution.workingDirectory !== null &&
    !resolution.diagnostics.some((entry) => entry.severity === "blocking")
  );
}

/** Every diagnostic produced here blocks a launch: a process with an unusable cwd cannot start. */
function blocking(
  code: CypressExecutableDiagnostic["code"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressExecutableDiagnostic {
  return { code, severity: "blocking", message, hint, evidence };
}

/**
 * Resolves the working directory for a run.
 *
 * Checks are ordered by how much they can explain. Existence first, because "there is
 * nothing there" is a better message than any statement about a path that does not exist.
 * Directory-ness second, because a file can be inside the workspace while still being the
 * wrong thing to hand a process. Containment last, because it is the only check that needs
 * both the project root and the workspace root to be meaningful.
 *
 * The caller's `projectRoot` is not re-validated as absolute here: the execution request
 * contract guarantees that at the boundary, and repeating the check would suggest this
 * module does not trust its own inputs — which is the beginning of the duplicated
 * validation that makes two layers disagree.
 */
export async function resolveWorkingDirectory(
  host: CypressResolutionHost,
  projectRoot: AbsolutePath,
): Promise<WorkingDirectoryResolution> {
  const failure = (
    code: CypressExecutableDiagnostic["code"],
    message: string,
    hint: string,
    evidence: readonly string[],
  ): WorkingDirectoryResolution => ({
    workingDirectory: null,
    resolvedPath: null,
    changedBySymlink: false,
    diagnostics: Object.freeze([blocking(code, message, hint, evidence)]),
  });

  // 1. Does it exist at all?
  const info = await host.stat(projectRoot);
  if (info === null) {
    return failure(
      "CYPRESS_WORKING_DIRECTORY_MISSING",
      "The project root does not exist on disk.",
      "Check the project path, or initialise the project before running it.",
      [projectRoot],
    );
  }

  // 2. Is it a directory? A symlink is accepted here and judged below, on its target.
  if (info.kind !== "directory" && info.kind !== "symlink") {
    return failure(
      "CYPRESS_WORKING_DIRECTORY_NOT_A_DIRECTORY",
      "The project root is not a directory.",
      "Pass the directory that contains the project, not a file inside it.",
      [projectRoot, info.kind],
    );
  }

  // 3. Where does it really live, and is that inside the approved workspace?
  //
  //    Both sides are resolved before comparing, because comparing a resolved path with an
  //    unresolved one produces false escapes on hosts where any part of either path is a
  //    link. Failure to resolve is not treated as a security event: it means the platform
  //    could not answer, and the declared paths are then compared, which is what the
  //    caller's intent describes anyway.
  const resolvedProjectRoot = (await host.realPath(projectRoot)) ?? projectRoot;
  const resolvedWorkspaceRoot =
    (await host.realPath(host.workspaceRoot)) ?? host.workspaceRoot;

  if (!isPathInside(resolvedProjectRoot, resolvedWorkspaceRoot)) {
    return failure(
      "CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE",
      "The project root resolves outside the approved workspace, so it cannot be used as the working directory.",
      "Run the tool from the workspace that contains the project.",
      [projectRoot, resolvedProjectRoot, resolvedWorkspaceRoot],
    );
  }

  if (
    resolvedProjectRoot === resolvedWorkspaceRoot &&
    info.kind === "symlink"
  ) {
    // A project root that is a link to the workspace root itself is unusual but harmless.
    // Recorded through `changedBySymlink` below rather than reported separately.
  }

  return Object.freeze({
    // The declared path is what the process is given: it is what the user asked for, it
    // appears in Cypress's own output, and rewriting it would make two reports disagree
    // about the same run.
    workingDirectory: projectRoot,
    resolvedPath: resolvedProjectRoot,
    changedBySymlink: resolvedProjectRoot !== projectRoot,
    diagnostics: Object.freeze([]),
  });
}

/**
 * Short, safe description for logs and report footers.
 *
 * Mentions the resolved path only when it differs, so the common case stays readable and
 * the interesting case is impossible to miss.
 */
export function describeWorkingDirectory(
  resolution: WorkingDirectoryResolution,
): string {
  if (resolution.workingDirectory === null) {
    return "working directory unresolved";
  }

  return resolution.changedBySymlink
    ? `${resolution.workingDirectory} (resolves to ${resolution.resolvedPath})`
    : resolution.workingDirectory;
}
