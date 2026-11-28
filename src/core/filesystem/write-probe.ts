/**
 * write-probe.ts
 *
 * An exclusive, self-deleting write probe.
 *
 * Why this exists
 * ---------------
 * Every cheap way to answer "can QAT write here?" is unreliable. Permission
 * bits describe a mode, not an outcome. `fs.access(dir, W_OK)` asks the kernel
 * on behalf of the real uid, which is confidently wrong under ACLs, POSIX
 * capabilities, SELinux labels, read-only mounts, quota limits, and several
 * network filesystems. Creating the real output would modify the user's
 * project, which a diagnostic must never do.
 *
 * One tiny exclusive write is the only honest test. The probe is engineered so
 * that it cannot cause harm even when the filesystem misbehaves:
 *
 *   • `O_CREAT | O_EXCL` (`wx`) makes overwriting an existing file impossible
 *     at the syscall level — not by a "does it exist?" pre-check that races;
 *   • the name is randomised, so a leftover can never be mistaken for a real
 *     artefact and two concurrent probes cannot collide;
 *   • the payload is a nonce, capped at PROBE_MAX_BYTES, written mode 0o600;
 *   • the file's absence is *verified* after removal rather than assumed;
 *   • every path we create is registered with the ledger the moment the file
 *     exists, so a crash, a timeout or a later exception still leaves the
 *     cleanup machinery in possession of it.
 *
 * Deliberately mechanism-only: the probe reports errno strings and never the
 * diagnostic vocabulary (`DIR_*` reasons). Mapping failures to user-facing
 * explanations belongs to the classifier, so this file stays free of the
 * presentation layer and can be reused by any future writer.
 */

import { randomUUID } from "node:crypto";
import { lstat, open, unlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";

/* -------------------------------------------------------------------------- */
/* Policy                                                                      */
/* -------------------------------------------------------------------------- */

/** Prefix that makes a probe file recognisable in a directory listing. */
export const PROBE_PREFIX = ".qat-probe-";

/** Suffix that keeps probe files out of most tooling's glob patterns. */
export const PROBE_SUFFIX = ".tmp";

/** Enough payload to prove a real write; small enough that no quota notices. */
export const PROBE_MAX_BYTES = 64;

/** A write slower than this is an environment problem, not a slow disk. */
export const DEFAULT_PROBE_TIMEOUT_MS = 2_000;

/** Distinct names attempted before we conclude the directory is unusable. */
const MAX_NAME_ATTEMPTS = 3;

/**
 * `O_CREAT | O_EXCL | O_WRONLY`.
 *
 * The `x` is the entire safety story of this module: the kernel refuses the
 * call if the path exists, so a user file can never be truncated by a probe.
 */
const PROBE_FLAGS = "wx";

/** Owner-only. A probe must not widen access on a shared or world-readable dir. */
const PROBE_MODE = 0o600;

/** Name shape is exported so cleanup utilities and tests agree with the writer. */
export const PROBE_NAME_PATTERN = /^\.qat-probe-[A-Za-z0-9-]{8,64}\.tmp$/;

/** True when `name` looks like a probe file this module could have created. */
export function isProbeFileName(name: string): boolean {
  return PROBE_NAME_PATTERN.test(name);
}

/* -------------------------------------------------------------------------- */
/* Contracts                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Run-scoped registry of probe paths created but not yet confirmed removed.
 *
 * Declared here rather than imported because this module is the only producer:
 * the probe knows exactly what the ledger must guarantee, so it states the
 * contract it needs. An implementation must re-verify file identity before
 * removing anything, so a sweep can never delete a file that merely occupies a
 * path we once used.
 */
export interface ProbeLedger {
  /** Takes ownership of a path. Called immediately after the file is created. */
  readonly track: (absolutePath: string) => void;
  /** Gives up ownership once the file is confirmed gone, or is not ours. */
  readonly release: (absolutePath: string) => void;
  /** True when the ledger still believes it owns the path. */
  readonly contains: (absolutePath: string) => boolean;
}

/**
 * Result of one probe.
 *
 * `left-behind` is a first-class outcome, not a failure path: if QAT created a
 * file and cannot remove it, that fact must reach the user with the exact path.
 * Silently leaking a file into someone's project is worse than reporting it.
 */
export type ProbeResult =
  | { readonly outcome: "writable"; readonly attempts: number }
  | {
      readonly outcome: "not-writable";
      readonly errno: string;
      readonly attempts: number;
    }
  | {
      readonly outcome: "left-behind";
      readonly path: string;
      readonly reason: string;
    }
  | { readonly outcome: "name-collision"; readonly attempts: number };

export interface WriteProbePort {
  /** Proves writability of `directory`. Never throws, always resolves. */
  readonly probe: (
    directory: string,
    options?: { readonly timeoutMs?: number },
  ) => Promise<ProbeResult>;
}

export interface WriteProbeOptions {
  readonly timeoutMs?: number;
  /** Injectable for deterministic tests; defaults to `randomUUID`. */
  readonly nonceSource?: () => string;
}

/* -------------------------------------------------------------------------- */
/* Internal attempt outcome                                                    */
/* -------------------------------------------------------------------------- */

type Attempt =
  | { readonly kind: "ok" }
  | { readonly kind: "errno"; readonly errno: string }
  | { readonly kind: "collision" }
  | {
      readonly kind: "left-behind";
      readonly path: string;
      readonly reason: string;
    };

/* -------------------------------------------------------------------------- */
/* Factory                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Creates a probe bound to `ledger`.
 *
 * The ledger is injected rather than created here so that one ledger can cover
 * an entire command invocation, including probes issued by several checks in
 * parallel, and so that cleanup can be swept once at the end of the run.
 */
export function createWriteProbe(
  ledger: ProbeLedger,
  options: WriteProbeOptions = {},
): WriteProbePort {
  const timeoutMs = options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS;
  const nonceSource = options.nonceSource ?? randomUUID;

  return {
    async probe(directory, callOptions = {}) {
      const budget = callOptions.timeoutMs ?? timeoutMs;
      let lastAttempt = 1;

      for (let attempt = 1; attempt <= MAX_NAME_ATTEMPTS; attempt += 1) {
        lastAttempt = attempt;

        // A fresh name per attempt: a collision means "this name is taken",
        // not "this directory is unwritable", so retrying is the correct answer.
        const name = `${PROBE_PREFIX}${nonceSource()}${PROBE_SUFFIX}`;

        const outcome = await withDeadline(
          runAttempt(directory, name, ledger, nonceSource),
          budget,
          (): Attempt => ({ kind: "errno", errno: "ETIMEDOUT" }),
        );

        switch (outcome.kind) {
          case "ok":
            return Object.freeze({ outcome: "writable", attempts: attempt });

          case "collision":
            // Keep trying: three random UUID names taken in a row is not bad
            // luck, and the loop bound turns it into a reportable condition.
            continue;

          case "left-behind":
            return Object.freeze({
              outcome: "left-behind",
              path: outcome.path,
              reason: outcome.reason,
            });

          case "errno":
            return Object.freeze({
              outcome: "not-writable",
              errno: outcome.errno,
              attempts: attempt,
            });
        }
      }

      return Object.freeze({
        outcome: "name-collision",
        attempts: lastAttempt,
      });
    },
  };
}

/* -------------------------------------------------------------------------- */
/* One attempt                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Performs a single create-write-flush-remove-verify cycle.
 *
 * Contract: this function never throws. Every failure is an `Attempt`, because
 * a probe that throws would force every caller to wrap a diagnostic in error
 * handling — and would lose the distinction between "cannot write" and "the
 * filesystem misbehaved after we wrote".
 */
async function runAttempt(
  directory: string,
  name: string,
  ledger: ProbeLedger,
  nonceSource: () => string,
): Promise<Attempt> {
  const path = join(directory, name);

  let handle: FileHandle | undefined;
  let created = false;

  try {
    handle = await open(path, PROBE_FLAGS, PROBE_MODE);

    // From this instant the file belongs to us. Registering before writing any
    // byte means even an out-of-memory crash cannot strand an untracked file.
    created = true;
    ledger.track(path);

    // A nonce, not a fixed string: it proves we wrote *our* bytes, and a
    // leftover file carries no meaning that a tool could misread as output.
    await handle.writeFile(nonceSource().slice(0, PROBE_MAX_BYTES), {
      encoding: "utf8",
    });

    // Flush to the device. Without this we would be testing the page cache
    // rather than the filesystem, which is exactly where full-disk and
    // read-only conditions hide.
    await handle.sync();

    // Capture identity while the file is ours, before we ever touch the path
    // again. Used below to avoid deleting a file that replaced ours.
    const identity = await handle.stat();
    await handle.close();
    handle = undefined;

    const removed = await removeIfStillOurs(
      path,
      identity.ino,
      identity.dev,
      ledger,
    );
    if (!removed) {
      return { kind: "left-behind", path, reason: "probe-path-reused" };
    }

    // Verify, do not assume. A silently ignored unlink on a network filesystem
    // is precisely the failure this check exists to surface.
    if (await existsNoFollow(path)) {
      return { kind: "left-behind", path, reason: "unlink-not-effective" };
    }

    return { kind: "ok" };
  } catch (error) {
    const errno = errnoOf(error);

    // Nothing was created: the directory itself refused us. This is the common
    // EACCES / EROFS / ENOSPC / ENOTDIR path and needs no cleanup.
    if (!created) {
      return errno === "EEXIST"
        ? { kind: "collision" }
        : { kind: "errno", errno };
    }

    // We created something and then failed. Clean up best-effort, and if that
    // also fails, report the file rather than swallowing it.
    const cleaned = await removeQuietly(path, ledger);

    return cleaned
      ? { kind: "errno", errno }
      : { kind: "left-behind", path, reason: errno };
  } finally {
    // Closing twice is harmless; leaving a descriptor open on a full filesystem
    // locks it until the process exits.
    if (handle !== undefined) await handle.close().catch(() => undefined);
  }
}

/* -------------------------------------------------------------------------- */
/* Small, careful helpers                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Removes the probe only if the file at `path` is still the one we created.
 *
 * `ino`+`dev` are the cheapest available identity. Checking them closes the
 * window where something else occupies our path; the sub-millisecond gap that
 * remains requires write access to the directory, which already implies a trust
 * level at which this module's threat model ends. Documented rather than
 * pretended away.
 */
async function removeIfStillOurs(
  path: string,
  ino: number,
  dev: number,
  ledger: ProbeLedger,
): Promise<boolean> {
  try {
    const current = await lstat(path);

    if (current.ino !== ino || current.dev !== dev) {
      // Not our file any more. Releasing ownership is essential: a sweep that
      // trusted a stale ledger entry would delete a stranger's file.
      ledger.release(path);
      return false;
    }

    await unlink(path);
    ledger.release(path);
    return true;
  } catch {
    return false;
  }
}

/** Attempts cleanup without caring why it failed; reports only success. */
async function removeQuietly(
  path: string,
  ledger: ProbeLedger,
): Promise<boolean> {
  try {
    await unlink(path);
    ledger.release(path);
    return !(await existsNoFollow(path));
  } catch {
    return false;
  }
}

/** `lstat`, not `stat`: a symlink is not our probe and must not be followed. */
async function existsNoFollow(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Extracts a stable error code.
 *
 * Filesystem errors are the one place where the platform's own vocabulary
 * (`EACCES`, `EROFS`, `ENOSPC`, `EDQUOT`, `ENOTDIR`) is more useful than ours:
 * each maps to a different user action, and collapsing them into "permission
 * denied" would tell someone to ask for access when their disk is full.
 */
function errnoOf(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const { code } = error as { code?: unknown };
    if (typeof code === "string" && code !== "") return code;
  }

  return "EUNKNOWN";
}

/**
 * Bounds the operation without attempting to cancel it.
 *
 * A blocked syscall cannot be interrupted portably, so this resolves the *call*
 * early while the attempt continues in the background and, crucially, still
 * performs its own cleanup via its `finally` block. Until it does, the ledger
 * keeps ownership, so a later sweep can confirm or report the path.
 *
 * `runAttempt` is written never to throw, so the rejection path below is only
 * reachable through a programming error. It is still normalised to a real
 * `Error`: a promise rejected with a string or a bare object loses its stack
 * trace precisely when someone is trying to find out what went wrong.
 */
function withDeadline<T>(
  work: Promise<T>,
  timeoutMs: number,
  onTimeout: () => T,
): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return work;

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => resolve(onTimeout()), timeoutMs);

    // A diagnostic timer must never be the reason a CLI process stays alive.
    timer.unref?.();

    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (reason: unknown) => {
        clearTimeout(timer);
        reject(asError(reason));
      },
    );
  });
}

/**
 * Normalises an arbitrary rejection reason into an `Error`.
 *
 * The original value is preserved as `cause` rather than stringified away, so a
 * debugger still shows what was actually thrown. `Error` options require
 * `lib: ["ES2022"]` or newer; on an older target, assign `error.cause` instead
 * of passing the second constructor argument.
 */
function asError(reason: unknown): Error {
  if (reason instanceof Error) return reason;

  return new Error(
    `write probe failed: ${typeof reason === "string" ? reason : JSON.stringify(reason)}`,
    { cause: reason },
  );
}
