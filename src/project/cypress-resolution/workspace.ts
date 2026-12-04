/**
 * The workspace boundary a project belongs to, as declared by its ancestors.
 *
 * `qat doctor /repo/packages/app` is handed a directory, not a repository layout, so nothing upstream can name the
 * boundary that dependency resolution has to respect. The tree can: a workspace root is an ancestor whose own
 * manifest declares the project as a member. That is a fact in a file rather than a guess, which is what keeps the
 * resolver's central promise — no silent ancestor substitution — true while still making monorepos work.
 *
 * This is the **only** place a boundary is inferred. Every other consumer either names one or accepts the project
 * root, so there is no second opinion to disagree with.
 *
 * ## Why the walk is bounded twice
 *
 * By depth, because a pathological tree must not turn one resolution into an unbounded tour; and by the first
 * matching manifest, because an ancestor that declares the project has answered the question and a higher one
 * cannot overrule it. Nearest wins, exactly as it does for package lookup.
 *
 * ## Why this does not consult the host's own boundary
 *
 * `host.workspaceRoot` is the very value being computed. Using it as an upper limit would be circular, and it would
 * also let a caller's provisional default silently truncate the search — a project whose workspace root sits above
 * the current working directory would quietly lose its hoisted install. The depth bound is the limit; the filesystem
 * root is the floor.
 *
 * ## Why nothing here is executed
 *
 * Only manifests are read. A workspace declaration is data, and a boundary derived by running something would be a
 * version check that can start a program — the one thing this module is careful never to do.
 */
import { dirname, join, relative, resolve, sep } from "node:path";

import type { AbsolutePath } from "./contracts.js";
import type { CypressResolutionHost } from "./host.js";

/**
 * How far above a project its workspace root may sit.
 *
 * A separate constant from the resolver's `MAX_ANCESTOR_DEPTH`, because they answer different questions — how far a
 * boundary may be inferred, and how many module directories may be inspected — and they happen to share a value
 * today. Two questions behind one name is how the numbers drift; the two values being equal is a coincidence worth
 * keeping visible rather than an invariant worth encoding.
 */
export const MAX_WORKSPACE_ANCESTORS = 12;

/**
 * The workspace patterns a manifest declares.
 *
 * Both declared shapes are accepted: an array (`"workspaces": ["packages/*"]`) and the object form
 * (`"workspaces": { "packages": ["packages/*"] }`). Anything else — a string, a number, a missing field — declares
 * nothing, which is a normal project rather than an error.
 *
 * Entries are returned verbatim apart from surrounding whitespace, and a leading `!` is preserved because it means
 * exclusion rather than inclusion. Normalising that away here would turn a project the repository deliberately
 * excludes into a member.
 */
export function workspacePatternsOf(manifest: unknown): readonly string[] {
  if (
    typeof manifest !== "object" ||
    manifest === null ||
    Array.isArray(manifest)
  ) {
    return [];
  }

  const workspaces = (manifest as Record<string, unknown>)["workspaces"];

  const declared = Array.isArray(workspaces)
    ? workspaces
    : typeof workspaces === "object" && workspaces !== null
      ? (workspaces as Record<string, unknown>)["packages"]
      : undefined;

  if (!Array.isArray(declared)) return [];

  return declared
    .filter((entry): entry is string => typeof entry === "string")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

/**
 * Whether one path matches one workspace pattern.
 *
 * `packages/*` and exact paths cover every workspace in the wild, so that is the syntax understood: `*` matches
 * within a segment, `**` matches across segments, and everything else is literal. A pattern using syntax this does
 * not implement — braces, brackets, extglobs — therefore fails to match rather than matching something unintended,
 * which is the safe direction: the project keeps the strict boundary instead of inheriting one it cannot justify.
 *
 * The comparison is on a `/`-separated relative path, because patterns are written that way on every platform.
 */
export function matchesWorkspacePattern(
  relativePath: string,
  pattern: string,
): boolean {
  const subject = relativePath.split(sep).join("/");
  const trimmed = pattern.replace(/\/+$/u, "");

  // Split on `**` rather than substituting it through a sentinel. Splitting needs no placeholder — so there is no
  // character that has to be guaranteed absent from the pattern, and none that a linter objects to in a pattern
  // literal. Each piece is escaped and its single stars translated; the pieces are rejoined with "anything".
  const source = trimmed
    .split("**")
    .map((part) =>
      part.replace(/[.+^${}()|[\]\\]/gu, "\\$&").replace(/\*/gu, "[^/]*"),
    )
    .join(".*");

  return new RegExp(`^${source}$`, "u").test(subject);
}

/**
 * Whether a path is a member of a set of patterns, honouring exclusions.
 *
 * Evaluated in order, like every matcher the ecosystem has: an inclusion marks the path as a member, and a later
 * exclusion un-marks it. Treating the two kinds alike would make `["packages/*", "!packages/legacy"]` claim the
 * excluded package, which is the one case a repository bothers to write the second pattern for.
 */
export function matchesWorkspacePatterns(
  relativePath: string,
  patterns: readonly string[],
): boolean {
  let included = false;

  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    const body = negated ? pattern.slice(1).trim() : pattern;

    if (body.length === 0) continue;
    if (!matchesWorkspacePattern(relativePath, body)) continue;
    if (negated) return false;

    included = true;
  }

  return included;
}

/**
 * The boundary a project belongs to, or the project itself when nothing declares it.
 *
 * Returns the **nearest** ancestor whose manifest lists the project, which is the same rule package lookup uses and
 * the one a reader of a monorepo will expect. The project root is the fallback because it is the strictest honest
 * answer: nothing outside a project can be shown to belong to it, and a boundary that is too narrow produces a
 * refusal with evidence rather than a run against somebody else's dependency.
 *
 * A manifest that cannot be read is passed over rather than reported. At this stage nothing is known about the
 * project yet — a diagnostic about an ancestor's broken `package.json` would be a finding about a directory the
 * command was never asked about.
 */
export async function deriveWorkspaceBoundary(
  projectRoot: AbsolutePath,
  host: CypressResolutionHost,
): Promise<AbsolutePath> {
  const project = resolve(projectRoot);
  let ancestor = dirname(project);

  for (let level = 0; level < MAX_WORKSPACE_ANCESTORS; level += 1) {
    const read = await host.readJson(join(ancestor, "package.json"));

    if (
      read.status === "ok" &&
      matchesWorkspacePatterns(
        relative(ancestor, project),
        workspacePatternsOf(read.value),
      )
    ) {
      return ancestor;
    }

    const parent = dirname(ancestor);
    // A filesystem root is its own parent: there is nothing above it to ask.
    if (parent === ancestor) break;

    ancestor = parent;
  }

  return project;
}
