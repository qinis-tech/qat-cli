/**
 * probe-ledger.ts
 *
 * Run-scoped ownership registry for write-probe files.
 *
 * Why this exists
 * ---------------
 * Cleanup that depends on remembering is cleanup that eventually does not
 * happen. A later step throws, a command is cancelled, a probe hits its
 * deadline, or the process is killed — and the `unlink` that was planned never
 * runs. The result is a `.qat-probe-…` file sitting in somebody's repository
 * until they ask the internet what it is.
 *
 * The ledger turns "we always clean up" from an intention into a property of
 * the code:
 *
 *   1. the probe registers the path the instant the file exists;
 *   2. the probe releases it once removal is confirmed;
 *   3. whatever remains is swept at the end of the run — in `finally`, and
 *      again on shutdown;
 *   4. anything that survives the sweep is *reported with its path*, never
 *      swallowed.
 *
 * Safety rule for sweeps
 * ----------------------
 * A sweep deletes only paths it was given, and only when the entry still looks
 * like something this framework created: the basename must match the probe name
 * pattern, and the entry must be a regular file reached without following
 * symlinks. Deleting a file merely because it occupies a path we once used is
 * how a cleanup routine becomes a data-loss incident.
 *
 * The ledger is created once per command invocation and injected — never a
 * module-level singleton — so concurrent commands in one process cannot sweep
 * each other's paths.
 */

import { lstat, unlink } from "node:fs/promises";
import { basename } from "node:path";

import { PROBE_NAME_PATTERN } from "./write-probe.js";

/* -------------------------------------------------------------------------- */
/* Contracts                                                                   */
/* -------------------------------------------------------------------------- */

/** Stable, machine-readable cause for a file that could not be removed. */
export type ProbeLeftoverReason =
  | "file-still-present" // unlink reported success (or was skipped) yet the path remains
  | "not-a-probe-file" // name does not match the probe pattern: not ours, not deleted
  | "not-a-regular-file" // symlink, directory or device: not ours, not deleted
  | "syscall-failed"; // the filesystem refused the call; `errno` says why

/**
 * A probe file that survived cleanup.
 *
 * Reported to the user rather than logged and forgotten: a stray file in a
 * project is a problem the user owns, and they can only own it if they are told
 * the exact path.
 */
export interface ProbeLeftover {
  readonly path: string;
  readonly reason: ProbeLeftoverReason;
  /** Present when `reason` is `'syscall-failed'`, e.g. `EACCES`, `EROFS`. */
  readonly errno?: string;
}

export interface ProbeLedger {
  /** Takes ownership of a path. Idempotent. */
  readonly track: (absolutePath: string) => void;
  /** Gives up ownership. Idempotent; safe to call for an untracked path. */
  readonly release: (absolutePath: string) => void;
  /** True while the ledger still believes it owns the path. */
  readonly contains: (absolutePath: string) => boolean;
  /** Paths still believed to be ours, sorted for deterministic output. */
  readonly pending: () => readonly string[];
  /** Attempts removal of everything still tracked. Never throws. */
  readonly sweep: () => Promise<readonly ProbeLeftover[]>;
}

/**
 * The filesystem surface this module needs.
 *
 * Deliberately narrow — two calls — so the ledger can be unit-tested against
 * controlled failures without a disk, and wired to the shared filesystem port
 * at composition time. Widening this interface would make the ledger a
 * filesystem abstraction instead of a bookkeeper.
 */
export interface ProbeLedgerFileSystem {
  readonly statNoFollow: (
    path: string,
  ) => Promise<{ isFile: () => boolean; isSymbolicLink: () => boolean }>;
  readonly remove: (path: string) => Promise<void>;
}

const defaultFileSystem: ProbeLedgerFileSystem = {
  // `lstat`, not `stat`: a symlink is not our probe file and must not be
  // followed to discover what it points at.
  statNoFollow: (path) => lstat(path),
  remove: (path) => unlink(path),
};

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Creates a ledger.
 *
 * `onLeftover` receives every file a sweep could not remove, as it happens.
 * It exists so a caller can surface the finding immediately (or persist it for
 * a support bundle) without having to match up paths afterwards.
 */
export function createProbeLedger(
  fileSystem: ProbeLedgerFileSystem = defaultFileSystem,
  onLeftover?: (leftover: ProbeLeftover) => void,
): ProbeLedger {
  /** Insertion order is irrelevant: every read path sorts for determinism. */
  const tracked = new Set<string>();

  return {
    track(absolutePath) {
      tracked.add(absolutePath);
    },

    release(absolutePath) {
      tracked.delete(absolutePath);
    },

    contains(absolutePath) {
      return tracked.has(absolutePath);
    },

    pending() {
      // Code-unit sort, not locale-aware: identical output on every machine,
      // which matters because this list appears in diagnostic evidence.
      return Object.freeze([...tracked].sort());
    },

    async sweep() {
      const leftovers: ProbeLeftover[] = [];

      // Snapshot first: `onLeftover` and the caller may both interact with the
      // ledger while we iterate, and a mutating Set during iteration is the
      // classic way to skip entries.
      const candidates = [...tracked].sort();
      const report = (leftover: ProbeLeftover): void => {
        leftovers.push(Object.freeze(leftover));
        onLeftover?.(leftover);
      };

      for (const path of candidates) {
        const outcome = await sweepOne(path, fileSystem);

        if (outcome === undefined) {
          // Removed, or already gone. Either way we no longer own it.
          tracked.delete(path);
          continue;
        }

        // Ownership is released even on failure only when the entry is
        // demonstrably not ours; otherwise we keep it, so a later sweep can
        // retry once the condition (a lock, a transient EACCES) clears.
        if (
          outcome.reason === "not-a-probe-file" ||
          outcome.reason === "not-a-regular-file"
        ) {
          tracked.delete(path);
        }

        report(outcome);
      }

      return Object.freeze(leftovers);
    },
  };
}

/* -------------------------------------------------------------------------- */
/* One path                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Attempts to remove a single tracked path.
 *
 * Returns `undefined` on success (including "already gone"), or a leftover
 * describing why the file is still there. Never throws: a sweep runs in a
 * `finally` block, and an exception there would mask the original failure that
 * sent us into cleanup in the first place.
 */
async function sweepOne(
  path: string,
  fileSystem: ProbeLedgerFileSystem,
): Promise<ProbeLeftover | undefined> {
  // Guard one: the name must be one this framework could have produced. If it
  // is not, the ledger was handed something it should never delete.
  if (!PROBE_NAME_PATTERN.test(basename(path))) {
    return { path, reason: "not-a-probe-file" };
  }

  let before;
  try {
    before = await fileSystem.statNoFollow(path);
  } catch (error) {
    // ENOENT is the happy case: a previous attempt removed it, or the caller
    // already cleaned up. Anything else means we cannot even inspect the path.
    return errnoOf(error) === "ENOENT"
      ? undefined
      : { path, reason: "syscall-failed", errno: errnoOf(error) };
  }

  // Guard two: only ever delete a plain file. A directory, a symlink or a
  // device node at our probe path is not something we created, and following it
  // could remove data outside the directory we were asked to probe.
  if (before.isSymbolicLink() || !before.isFile()) {
    return { path, reason: "not-a-regular-file" };
  }

  try {
    await fileSystem.remove(path);
  } catch (error) {
    const errno = errnoOf(error);
    if (errno === "ENOENT") return undefined; // raced with someone else's cleanup; still gone

    return { path, reason: "syscall-failed", errno };
  }

  // Verify, do not assume: some filesystems accept an unlink and quietly keep
  // the entry until the directory is flushed.
  try {
    await fileSystem.statNoFollow(path);
    return { path, reason: "file-still-present" };
  } catch (error) {
    return errnoOf(error) === "ENOENT"
      ? undefined
      : { path, reason: "syscall-failed", errno: errnoOf(error) };
  }
}

/** Extracts a stable error code; filesystem errnos are the useful vocabulary. */
function errnoOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { code?: unknown };
    if (typeof code === "string" && code !== "") return code;
  }

  return "EUNKNOWN";
}
