/**
 * The filesystem and PATH surface that Cypress resolution is allowed to use.
 *
 * Narrow on purpose. Resolution needs a fixed set of capabilities: know the platform,
 * know the approved workspace boundary, read and parse a manifest, inspect a path,
 * follow a symlink, read a bounded header and look for a binary on PATH. Nothing here
 * can execute a file, spawn a process, write to disk or read the ambient environment on
 * a caller's behalf — which makes "resolution has no side effects" a property you can
 * verify by reading this file rather than by trusting a comment.
 *
 * Keeping the surface explicit also means every resolution scenario can be exercised
 * against a literal in-memory tree, with no temporary directories and no
 * platform-specific fixtures.
 */
import { constants } from "node:fs";
import { access, lstat, open, readFile, realpath } from "node:fs/promises";
import { delimiter, extname, join, resolve, sep } from "node:path";

import type { AbsolutePath } from "./contracts.js";

/**
 * Longest manifest this host will parse.
 *
 * A dependency manifest is a few kilobytes. A megabyte "package.json" is either a
 * packed artefact or something hostile, and either way it is not something a version
 * check should be parsing. The limit bounds parsing work, not reading work — a file
 * still has to be read before it can be measured — but it is enough to stop a
 * pathological tree from turning a version check into a memory problem.
 */
export const MANIFEST_TEXT_LIMIT = 1024 * 1024;

/**
 * Largest header a single `readHead` call may request.
 *
 * The validator asks for a few hundred bytes to find a shebang. Clamping means a caller
 * cannot turn a bounded sniff into an unbounded allocation by passing a large number,
 * which is the sort of mistake that only shows up when someone reads a vendored bundle.
 */
export const HEAD_TEXT_LIMIT = 64 * 1024;

/** The environment shape this host accepts: any string key, possibly absent. */
export type CypressResolutionEnvironment = Readonly<
  Record<string, string | undefined>
>;

export type CypressHostStatKind = "file" | "directory" | "symlink" | "other";

export interface CypressHostStat {
  readonly kind: CypressHostStatKind;
  /**
   * Whether the current user can execute this path. Symlinks are followed, so the
   * answer refers to the target — the question a caller actually has.
   */
  readonly executable: boolean;
  /**
   * Size in bytes, for a file its length and for a symlink the length of its target
   * string; zero for directories and anything else.
   *
   * A symlink's size is deliberately not the size of what it points at. Two different
   * questions are being asked of two different paths — "is the link well formed?" and
   * "is the program intact?" — and reporting the same number for both would collapse
   * them. The validator follows the link and stats the target when it wants the second.
   */
  readonly size: number;
}

/**
 * Three outcomes for a manifest read, because the caller needs three messages.
 *
 * "Absent" means this location simply has no Cypress and the walk should continue.
 * "Unreadable" means something is there but broken, which is worth reporting.
 * Collapsing them would turn a corrupt install into a silent "not installed".
 */
export type CypressJsonRead =
  | { readonly status: "ok"; readonly value: unknown }
  | { readonly status: "missing" }
  | { readonly status: "unreadable" };

export interface CypressResolutionHost {
  readonly platform: NodeJS.Platform;
  /** Approved outer boundary for every path resolution this resolver performs. */
  readonly workspaceRoot: AbsolutePath;
  /** Reads and parses a JSON file, distinguishing absence from corruption. */
  readJson(path: AbsolutePath): Promise<CypressJsonRead>;
  /** Inspects a path without throwing; `null` means it does not exist. */
  stat(path: AbsolutePath): Promise<CypressHostStat | null>;
  /** Resolves symlinks and normalises the path; `null` when it cannot be resolved. */
  realPath(path: AbsolutePath): Promise<AbsolutePath | null>;
  /**
   * Reads at most `maxBytes` from the start of a file, decoded as UTF-8.
   *
   * Returns `null` when the file cannot be read. A short file is not an error and is
   * not padded: a forty-byte entry point must come back as forty bytes rather than as a
   * failed attempt to read five hundred. Reading a prefix is how content is judged
   * without loading a multi-megabyte bundle, and it is the only read here that is not a
   * whole file — which is why it is capped separately from `MANIFEST_TEXT_LIMIT`.
   */
  readHead(path: AbsolutePath, maxBytes: number): Promise<string | null>;
  /**
   * Locates an executable on PATH.
   *
   * Used only to explain what was ignored: a global Cypress is reported in a
   * diagnostic and never used, because a run must belong to the project.
   */
  findOnPath(executable: string): Promise<AbsolutePath | null>;
}

/**
 * Reads one environment entry.
 *
 * The only place that knows an environment is a string-keyed bag and therefore the
 * only place that needs the first of a list of candidate spellings. Windows exposes
 * `Path` as often as `PATH`, so callers ask for both without repeating the lookup.
 */
function readEnvironment(
  environment: CypressResolutionEnvironment,
  ...names: readonly string[]
): string | undefined {
  for (const name of names) {
    const value = environment[name];
    if (typeof value === "string" && value.length > 0) return value;
  }
  return undefined;
}

function toStatKind(info: {
  isSymbolicLink(): boolean;
  isFile(): boolean;
  isDirectory(): boolean;
}): CypressHostStatKind {
  if (info.isSymbolicLink()) return "symlink";
  if (info.isFile()) return "file";
  if (info.isDirectory()) return "directory";
  return "other";
}

/**
 * Whether the current user may execute a path, following symlinks.
 *
 * Windows has no execute bit in the POSIX sense, so a file that exists is
 * executable as far as this check is concerned; the platform decides.
 */
async function isExecutableForCurrentUser(
  path: string,
  platform: NodeJS.Platform,
): Promise<boolean> {
  if (platform === "win32") return true;
  try {
    await access(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * The single implementation of `stat`, shared by the host and by PATH lookup.
 *
 * Extracted so `findOnPath` does not have to reach back through the object it is
 * being defined on — a self-reference that works but reads as though it might not.
 *
 * Directories report a size of zero even though the filesystem has a number for them:
 * a directory's byte count is an implementation detail of the filesystem, not a fact
 * any caller of this host should be reasoning about.
 */
async function statPath(
  path: string,
  platform: NodeJS.Platform,
): Promise<CypressHostStat | null> {
  try {
    const info = await lstat(path);
    const kind = toStatKind(info);

    if (kind === "directory") return { kind, executable: false, size: 0 };

    return {
      kind,
      executable: await isExecutableForCurrentUser(path, platform),
      size: info.size,
    };
  } catch {
    return null;
  }
}

/** Reads and parses a manifest, mapping filesystem errors onto the three outcomes. */
async function readManifest(path: string): Promise<CypressJsonRead> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    // A path component that is a file, or a missing entry, both mean "not here".
    if (code === "ENOENT" || code === "ENOTDIR") return { status: "missing" };
    return { status: "unreadable" };
  }

  if (text.length > MANIFEST_TEXT_LIMIT) return { status: "unreadable" };

  try {
    return { status: "ok", value: JSON.parse(text) as unknown };
  } catch {
    // Malformed JSON is a corrupt installation, not an absent one.
    return { status: "unreadable" };
  }
}

/**
 * Reads a bounded prefix of a file.
 *
 * A directory opens successfully on most POSIX systems and then fails on read, while
 * Windows refuses the open outright; both outcomes are the same answer here, because
 * "there is no text header to inspect" is the only thing the caller can do with it.
 * Zero and negative requests return an empty string without touching the filesystem,
 * so a caller cannot allocate by arithmetic accident.
 */
async function readFileHead(
  path: string,
  maxBytes: number,
): Promise<string | null> {
  const length = Math.min(Math.max(0, Math.trunc(maxBytes)), HEAD_TEXT_LIMIT);
  if (length === 0) return "";

  let handle;
  try {
    handle = await open(path, "r");
  } catch {
    return null;
  }

  try {
    const buffer = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buffer, 0, length, 0);
    return buffer.subarray(0, bytesRead).toString("utf8");
  } catch {
    return null;
  } finally {
    await handle.close();
  }
}

/**
 * Builds the real host.
 *
 * `environment` is captured once at construction rather than read per call, so a
 * resolution pass cannot observe a PATH that changed halfway through its walk.
 */
export function createNodeCypressResolutionHost(
  workspaceRoot: AbsolutePath,
  environment: CypressResolutionEnvironment = globalThis.process.env,
): CypressResolutionHost {
  const platform = globalThis.process.platform;

  const pathValue = readEnvironment(environment, "PATH", "Path") ?? "";
  const rawExtensions =
    readEnvironment(environment, "PATHEXT", "PathExt") ?? ".COM;.EXE;.BAT;.CMD";

  const pathExtensions = rawExtensions
    .split(";")
    .map((extension) => extension.trim())
    .filter((extension) => extension.length > 0);

  // An empty PATH entry means "the current directory" on POSIX, which is exactly
  // the kind of implicit lookup a version check must not perform.
  const pathDirectories = pathValue
    .split(delimiter)
    .filter((entry) => entry.length > 0);

  const host: CypressResolutionHost = {
    platform,
    workspaceRoot,

    readJson: readManifest,

    async stat(path) {
      return statPath(path, platform);
    },

    async realPath(path) {
      try {
        return await realpath(path);
      } catch {
        // Broken symlink, a loop, or a path that vanished mid-walk: the caller
        // treats an unresolvable path as unusable rather than guessing at it.
        return null;
      }
    },

    async readHead(path, maxBytes) {
      return readFileHead(path, maxBytes);
    },

    async findOnPath(executable) {
      // Windows resolves names case-insensitively, so trying the lower-case
      // extensions is enough; a caller that already passed a suffix keeps it.
      const names =
        platform === "win32" && extname(executable) === ""
          ? [
              executable,
              ...pathExtensions.map(
                (extension) => `${executable}${extension.toLowerCase()}`,
              ),
            ]
          : [executable];

      for (const directory of pathDirectories) {
        for (const name of names) {
          const candidate = join(directory, name);
          const info = await statPath(candidate, platform);
          if (info !== null && info.kind !== "directory" && info.executable) {
            return candidate;
          }
        }
      }

      return null;
    },
  };

  return Object.freeze(host);
}

/**
 * Separator-aware containment test for absolute paths.
 *
 * Both inputs are resolved first, so trailing separators, `.` segments and `..`
 * segments cannot be used to slip past the check. Comparison is case-insensitive
 * on platforms whose filesystems are, because `C:\Work` and `c:\work` are the same
 * directory and treating them as different would refuse a legitimate project.
 *
 * The default platform is deliberately a POSIX one: only `win32` needs case folding,
 * so the default behaviour is the strict, case-sensitive comparison.
 */
export function isPathInside(
  candidate: string,
  root: string,
  platform: NodeJS.Platform = "linux",
): boolean {
  const fold = (value: string) =>
    platform === "win32" ? value.toLowerCase() : value;

  const resolvedRoot = fold(resolve(root));
  const resolvedCandidate = fold(resolve(candidate));

  if (resolvedCandidate === resolvedRoot) return true;

  // A root that already ends with a separator (including a bare filesystem root)
  // must not gain a second one, or the prefix match would never succeed.
  const prefix = resolvedRoot.endsWith(sep)
    ? resolvedRoot
    : `${resolvedRoot}${sep}`;
  return resolvedCandidate.startsWith(prefix);
}
