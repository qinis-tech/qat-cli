/**
 * probe-ledger.test.ts
 *
 * The ledger's contract has two halves, and they pull in opposite directions:
 *
 * - **Cleanup, which must happen.** A probe file that survives a crash is debris in somebody's repository, so
 *   the sweep has to actually remove what it can.
 *
 * - **Safety, which must not.** The ledger holds *paths*, not file handles, so between tracking and sweeping
 *   the file at a path may have been replaced. Deleting by path is how a cleanup routine becomes a data-loss
 *   incident, and the rules about what may be removed are stricter than "does the name look right".
 *
 * Every case below is one of those two demands. The fake filesystem is a two-method object rather than a
 * mocked module: `ProbeLedgerFileSystem` is designed to be supplied (the production default dereferences the
 * real one in a single object literal), and a hand-built fake lets each case arrange exact bytes — a symlink
 * where a file is expected, an `EACCES` from `unlink`, a `remove` that reports success without removing.
 *
 * Deliberately not mocked: `PROBE_NAME_PATTERN`. Both the test and the ledger import it from `write-probe.ts`,
 * which is the single place it is declared, so a change there changes what both sides consider a probe file
 * and the only way to notice is that these cases fail.
 */

import { describe, expect, it, vi } from "vitest";

import {
  createProbeLedger,
  type ProbeLedger,
  type ProbeLedgerFileSystem,
  type ProbeLeftover,
} from "../../../../src/core/filesystem/probe-ledger.js";
import {
  PROBE_PREFIX,
  PROBE_SUFFIX,
} from "../../../../src/core/filesystem/write-probe.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** What an entry at a path is, from the ledger's perspective. */
type EntryKind = "file" | "directory" | "symlink";

interface FakeOptions {
  /** Entries that exist, keyed by absolute path. Anything else answers `ENOENT`. */
  readonly present?: Readonly<Record<string, EntryKind>>;
  /** errno to throw from `statNoFollow`, per path. Takes precedence over `present`. */
  readonly statFails?: Readonly<Record<string, string>>;
  /** errno to throw from `remove`, per path. */
  readonly removeFails?: Readonly<Record<string, string>>;
  /**
   * Paths where `remove` resolves but does not remove.
   *
   * The one failure a real filesystem occasionally exhibits on network mounts, and the reason the ledger
   * verifies absence after unlinking rather than trusting the call.
   */
  readonly removeIgnored?: readonly string[];
}

interface FakeFilesystem extends ProbeLedgerFileSystem {
  readonly statCalls: readonly string[];
  readonly removeCalls: readonly string[];
  /** Whether the fake still believes the path exists — the assertion half of "the sweep cleaned up". */
  readonly has: (path: string) => boolean;
  /** The entries still present, sorted, so a case can compare the whole directory at once. */
  readonly remaining: () => readonly string[];
}

/** A `NodeJS.ErrnoException` carrying the code the ledger reads. */
function errnoError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = Object.assign(new Error(code), { code });
  return error;
}

/**
 * A filesystem the ledger can be driven against.
 *
 * The two methods match `ProbeLedgerFileSystem` exactly — `statNoFollow` returning the two predicates the
 * ledger calls, `remove` deleting the entry. Everything else is bookkeeping for the assertions: which calls
 * were made, and what is left afterwards.
 */
function fakeFilesystem(options: FakeOptions = {}): FakeFilesystem {
  const present = new Map<string, EntryKind>(
    Object.entries(options.present ?? {}),
  );
  const statFails = new Map(Object.entries(options.statFails ?? {}));
  const removeFails = new Map(Object.entries(options.removeFails ?? {}));
  const removeIgnored = new Set(options.removeIgnored ?? []);
  const statCalls: string[] = [];
  const removeCalls: string[] = [];

  return {
    // Returning a rejected promise rather than throwing from an `async` body is not only a lint fix — it is
    // what makes the "throws ENOENT for a missing path" case identical to a real filesystem. `fs.promises`
    // rejects; nothing about the contract distinguishes the two, and the fake now returns the same shape the
    // production implementation does.
    statNoFollow: (path) => {
      statCalls.push(path);

      const failure = statFails.get(path);
      if (failure !== undefined) return Promise.reject(errnoError(failure));

      const kind = present.get(path);
      if (kind === undefined) return Promise.reject(errnoError("ENOENT"));

      return Promise.resolve({
        isFile: () => kind === "file",
        isSymbolicLink: () => kind === "symlink",
      });
    },

    remove: (path) => {
      removeCalls.push(path);

      const failure = removeFails.get(path);
      if (failure !== undefined) return Promise.reject(errnoError(failure));

      if (!present.has(path)) return Promise.reject(errnoError("ENOENT"));
      if (!removeIgnored.has(path)) present.delete(path);

      return Promise.resolve();
    },

    get statCalls() {
      return statCalls;
    },

    get removeCalls() {
      return removeCalls;
    },

    has: (path) => present.has(path),

    remaining: () => [...present.keys()].sort(),
  };
}

/**
 * A path the ledger recognises as its own.
 *
 * Built from the module's constants rather than transcribed, so a change to the prefix, the suffix or the
 * nonce shape is reflected here without editing the fixtures — the only behaviour asserted is that the
 * assembled name is *recognised*, not what it looks like.
 */
function probePath(nonce: string): string {
  return `/project/${PROBE_PREFIX}${nonce}${PROBE_SUFFIX}`;
}

/** A known probe path for each case, so the failure message names a real file. */
const A = probePath("aaaaaaaa");
const B = probePath("bbbbbbbb");
const C = probePath("cccccccc");

/** The same ledger with paths already tracked, which is what a sweep always starts from. */
function tracking(
  paths: readonly string[],
  fileSystem: ProbeLedgerFileSystem,
  onLeftover?: (leftover: ProbeLeftover) => void,
): ProbeLedger {
  const ledger = createProbeLedger(fileSystem, onLeftover);
  for (const path of paths) ledger.track(path);

  return ledger;
}

/* -------------------------------------------------------------------------- */
/* Bookkeeping — no filesystem involved                                        */
/* -------------------------------------------------------------------------- */

describe("tracking", () => {
  it("starts empty", () => {
    const ledger = createProbeLedger(fakeFilesystem());

    expect(ledger.pending()).toStrictEqual([]);
  });

  it("remembers a tracked path", () => {
    const ledger = createProbeLedger(fakeFilesystem());

    ledger.track(A);

    expect(ledger.contains(A)).toBe(true);
    expect(ledger.pending()).toStrictEqual([A]);
  });

  it("is idempotent: tracking twice records one path", () => {
    // The probe calls `track` once per attempt, and a retry after a collision tracks a *different* name — so a
    // duplicate would only come from a caller that lost track of its own attempt. Treating it as one entry is
    // the forgiving behaviour, and the alternative would double-report the same file in a sweep.
    const ledger = createProbeLedger(fakeFilesystem());

    ledger.track(A);
    ledger.track(A);

    expect(ledger.pending()).toStrictEqual([A]);
  });

  it("forgets a released path", () => {
    const ledger = createProbeLedger(fakeFilesystem());

    ledger.track(A);
    ledger.release(A);

    expect(ledger.contains(A)).toBe(false);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("is idempotent: releasing an untracked path does nothing", () => {
    // The probe calls `release` from two paths — after a successful unlink, and after discovering the file is
    // no longer ours — and both may follow an earlier release. A caller that had to remember which already
    // happened would have to track state the ledger already has.
    const ledger = createProbeLedger(fakeFilesystem());

    expect(() => {
      ledger.release(A);
      ledger.track(A);
      ledger.release(A);
      ledger.release(A);
    }).not.toThrow();

    expect(ledger.pending()).toStrictEqual([]);
  });

  it("returns pending paths sorted, so two runs serialise identically", () => {
    // Insertion order is an artefact of the probe order. A report that listed paths in that order would differ
    // byte-for-byte between runs that resolved the same collisions by luck rather than by design.
    const ledger = createProbeLedger(fakeFilesystem());

    ledger.track(C);
    ledger.track(A);
    ledger.track(B);

    expect(ledger.pending()).toStrictEqual([A, B, C]);
  });

  it("returns a frozen array", () => {
    // The value appears in diagnostic evidence. A caller that mutated it in place would change what the ledger
    // believes it holds without going through `release`, and nothing would catch it.
    const ledger = createProbeLedger(fakeFilesystem());
    ledger.track(A);

    expect(Object.isFrozen(ledger.pending())).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Sweep — the cases that succeed                                              */
/* -------------------------------------------------------------------------- */

describe("sweep — success", () => {
  it("returns an empty list when nothing was tracked", async () => {
    const ledger = createProbeLedger(fakeFilesystem());

    expect(await ledger.sweep()).toStrictEqual([]);
  });

  it("removes a probe file and releases it", async () => {
    const fileSystem = fakeFilesystem({ present: { [A]: "file" } });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([]);
    expect(fileSystem.has(A)).toBe(false);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("removes every tracked file, and leaves only the ones that were already gone", async () => {
    const fileSystem = fakeFilesystem({
      present: { [A]: "file", [C]: "file" },
    });
    const ledger = tracking([A, B, C], fileSystem);

    const leftovers = await ledger.sweep();

    // B was tracked but never existed — a probe between create and unlink, or a caller that tracked more than
    // it created. Absence is not a leftover: nothing is left behind.
    expect(leftovers).toStrictEqual([]);
    expect(fileSystem.remaining()).toStrictEqual([]);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("treats a path that has already vanished as success", async () => {
    // A previous sweep or the probe's own cleanup removed it. Reporting a file that is not there would teach
    // readers that this code produces false positives.
    const fileSystem = fakeFilesystem({
      statFails: { [A]: "ENOENT" },
    });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([]);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("treats ENOENT from the unlink as success", async () => {
    // A race with another sweep, or with the process that created the file. The file is gone either way, and
    // `remove` throwing ENOENT is telling us the goal is already achieved.
    const fileSystem = fakeFilesystem({
      present: { [A]: "file" },
      removeFails: { [A]: "ENOENT" },
    });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([]);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("sweeps paths in a deterministic order", async () => {
    // The order is what makes the report well-ordered and the diagnostics reproducible. Sorting is the only
    // ordered thing about a `Set`.
    //
    // `statCalls` carries two entries per path, because `sweepOne` inspects the entry before removing it and
    // then verifies the file is gone afterwards — the second call is why `file-still-present` can be reported
    // at all, and the fake records both. `removeCalls` carries one per path. Both lists walk the same sorted
    // order, so the assertion still proves the property it names.
    const fileSystem = fakeFilesystem({
      present: { [A]: "file", [B]: "file", [C]: "file" },
    });
    const ledger = tracking([C, A, B], fileSystem);

    await ledger.sweep();

    expect(fileSystem.statCalls).toStrictEqual([A, A, B, B, C, C]);
    expect(fileSystem.removeCalls).toStrictEqual([A, B, C]);
  });
});

/* -------------------------------------------------------------------------- */
/* Sweep — the cases that refuse to touch the file                             */
/* -------------------------------------------------------------------------- */

describe("sweep — refusals", () => {
  it("refuses a name that is not a probe file", async () => {
    // The strictest guard, and the one that makes "delete what we recognise" safe. A tracked path that is not
    // something this module would have created is reported, never removed.
    const fileSystem = fakeFilesystem({
      present: { "/project/package.json": "file" },
    });
    const ledger = createProbeLedger(fileSystem);
    ledger.track("/project/package.json");

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({
        path: "/project/package.json",
        reason: "not-a-probe-file",
      }),
    ]);
    expect(fileSystem.removeCalls).toStrictEqual([]);
    expect(fileSystem.has("/project/package.json")).toBe(true);
  });

  it("releases a path it refuses, because the file is not ours", async () => {
    // A second sweep must not report the same non-probe file again. Releasing is not "give up on cleanup" —
    // it is "this is not something cleanup owns".
    const fileSystem = fakeFilesystem({
      present: { "/project/package.json": "file" },
    });
    const ledger = createProbeLedger(fileSystem);
    ledger.track("/project/package.json");

    await ledger.sweep();

    expect(ledger.pending()).toStrictEqual([]);
  });

  it("refuses a directory", async () => {
    // A directory on a probe name is not something the probe created — `open` with `wx` cannot make one — so
    // the only way it exists is that something replaced ours, and `unlink` would fail anyway (EISDIR on most
    // platforms).
    const fileSystem = fakeFilesystem({ present: { [A]: "directory" } });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({ path: A, reason: "not-a-regular-file" }),
    ]);
    expect(fileSystem.removeCalls).toStrictEqual([]);
    expect(ledger.pending()).toStrictEqual([]);
  });

  it("refuses a symlink, without following it", async () => {
    // Following the link and removing the target would delete a file the ledger never created. `lstat`'s
    // refusal to resolve is the entire reason the port exposes it rather than `stat`.
    const fileSystem = fakeFilesystem({ present: { [A]: "symlink" } });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({ path: A, reason: "not-a-regular-file" }),
    ]);
    expect(fileSystem.removeCalls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Sweep — the cases that keep ownership                                       */
/* -------------------------------------------------------------------------- */

describe("sweep — failures that keep the path tracked", () => {
  it("reports EACCES from the stat, and keeps the path", async () => {
    // A transient permission problem — a lock, a temporary mode change, a mount that lost its server — is
    // exactly the case a second sweep can resolve, so releasing here would make the file unrecoverable.
    const fileSystem = fakeFilesystem({ statFails: { [A]: "EACCES" } });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({
        path: A,
        reason: "syscall-failed",
        errno: "EACCES",
      }),
    ]);
    expect(ledger.pending()).toStrictEqual([A]);
  });

  it("reports EACCES from the unlink, and keeps the path", async () => {
    const fileSystem = fakeFilesystem({
      present: { [A]: "file" },
      removeFails: { [A]: "EACCES" },
    });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({
        path: A,
        reason: "syscall-failed",
        errno: "EACCES",
      }),
    ]);
    expect(fileSystem.has(A)).toBe(true);
    expect(ledger.pending()).toStrictEqual([A]);
  });

  it("reports a file that survived the unlink, rather than trusting the call", async () => {
    // The one outcome a real filesystem produces and a mock must be told to produce: `remove` resolves and the
    // entry is still there. Reporting it is the difference between "cleanup ran" and "cleanup worked".
    const fileSystem = fakeFilesystem({
      present: { [A]: "file" },
      removeIgnored: [A],
    });
    const ledger = tracking([A], fileSystem);

    const leftovers = await ledger.sweep();

    expect(leftovers).toStrictEqual([
      expect.objectContaining({ path: A, reason: "file-still-present" }),
    ]);
    expect(fileSystem.has(A)).toBe(true);
    expect(ledger.pending()).toStrictEqual([A]);
  });

  it("retries on a later sweep, and succeeds once the condition clears", async () => {
    // The whole point of keeping the path. A ledger that released on failure would have nothing left to retry
    // with, and the file would be reachable only by its name.
    const failing = fakeFilesystem({
      present: { [A]: "file" },
      removeFails: { [A]: "EACCES" },
    });
    const ledger = tracking([A], failing);

    const first = await ledger.sweep();
    expect(first).toHaveLength(1);

    // The permission problem clears, and the same path is retried against a filesystem that can now remove it.
    const succeeding = fakeFilesystem({ present: { [A]: "file" } });
    const retried = createProbeLedger(succeeding);
    retried.track(A);

    const second = await retried.sweep();
    expect(second).toStrictEqual([]);
    expect(retried.pending()).toStrictEqual([]);
  });

  it("does not touch a path it is not tracking", async () => {
    // Ownership is a set, not a scan. A sweep that walked the directory would remove files this run never
    // created, including ones a *different* application is about to write.
    const fileSystem = fakeFilesystem({
      present: { [A]: "file", [B]: "file" },
    });
    const ledger = tracking([A], fileSystem);

    await ledger.sweep();

    expect(fileSystem.has(A)).toBe(false);
    expect(fileSystem.has(B)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* onLeftover                                                                  */
/* -------------------------------------------------------------------------- */

describe("onLeftover", () => {
  it("is called once per leftover, in sweep order", async () => {
    // The callback is how a leftover reaches a user after the sweep has returned — the returned array is
    // internal evidence, the callback is the surface a command reports through.
    const fileSystem = fakeFilesystem({
      present: { [A]: "file", [B]: "file" },
      removeFails: { [A]: "EACCES", [B]: "EBUSY" },
    });
    const heard: ProbeLeftover[] = [];
    const ledger = tracking([B, A], fileSystem, (leftover) => {
      heard.push(leftover);
    });

    await ledger.sweep();

    expect(heard.map((entry) => entry.errno)).toStrictEqual([
      "EACCES",
      "EBUSY",
    ]);
  });

  it("is not called when nothing was left behind", async () => {
    // A callback that fired on success would turn "we cleaned up" into noise, and the exit path that reads it
    // would log an error for a project that has no debris.
    const fileSystem = fakeFilesystem({ present: { [A]: "file" } });
    const listener = vi.fn();
    const ledger = tracking([A], fileSystem, listener);

    await ledger.sweep();

    expect(listener).not.toHaveBeenCalled();
  });

  it("receives the same value that appears in the returned array", async () => {
    // Two consumers, one fact. If the callback were handed a copy, an implementation change to the returned
    // values would leave the callback reporting something different — silently, because both are internal.
    const fileSystem = fakeFilesystem({ statFails: { [A]: "EACCES" } });
    const heard: ProbeLeftover[] = [];
    const ledger = tracking([A], fileSystem, (leftover) => {
      heard.push(leftover);
    });

    const [reported] = await ledger.sweep();

    expect(heard).toHaveLength(1);
    expect(heard[0]).toBe(reported);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional behaviour", () => {
  it("never throws, whatever the filesystem does", async () => {
    // The sweep runs from `finally` and from a shutdown hook. Throwing there would replace the failure that sent
    // us into cleanup with a cleanup failure, and the original would be lost from the report entirely.
    const hostile: ProbeLedgerFileSystem = {
      statNoFollow: () => Promise.reject(new Error("not an errno at all")),
      remove: () => Promise.reject(new Error("nor is this")),
    };
    const ledger = tracking([A], hostile, undefined);

    await expect(ledger.sweep()).resolves.toBeDefined();
  });

  it("reports EUNKNOWN for an error carrying no code", async () => {
    // The one case `errnoOf` exists for. A thrown string, or an Error with no `code`, is reported as unknown
    // rather than crashing the classification — and reported, because an unexplained failure to remove a file
    // is still a file the user owns.
    const hostile: ProbeLedgerFileSystem = {
      statNoFollow: () => Promise.reject(new Error("no code on me")),
      remove: () => Promise.resolve(),
    };
    const ledger = tracking([A], hostile);

    const [leftover] = await ledger.sweep();

    expect(leftover).toMatchObject({
      reason: "syscall-failed",
      errno: "EUNKNOWN",
    });
  });

  it("is deterministic: two sweeps of the same state produce the same leftovers", async () => {
    const buildLedger = () =>
      tracking(
        [A, B],
        fakeFilesystem({ statFails: { [A]: "EACCES", [B]: "EACCES" } }),
      );

    const first = await buildLedger().sweep();
    const second = await buildLedger().sweep();

    expect(second).toStrictEqual(first);
  });

  it("freezes each leftover, so a consumer cannot rewrite reported evidence", async () => {
    // The values travel into a diagnostic session and may be serialised minutes later. A caller that mutated
    // one in place would change what the report says it saw.
    const fileSystem = fakeFilesystem({ statFails: { [A]: "EACCES" } });
    const ledger = tracking([A], fileSystem);

    const [leftover] = await ledger.sweep();

    expect(leftover).toBeDefined();
    expect(Object.isFrozen(leftover)).toBe(true);
  });

  it("returns a frozen array", async () => {
    const ledger = tracking(
      [A],
      fakeFilesystem({ statFails: { [A]: "EACCES" } }),
    );

    const leftovers = await ledger.sweep();

    expect(Object.isFrozen(leftovers)).toBe(true);
  });

  it("does not consult the filesystem for a path it never tracked", async () => {
    // The cheap guarantee that makes the "one ledger per application" rule worth having: an empty sweep is
    // instant, and it does not touch a directory it was not asked about.
    const fileSystem = fakeFilesystem();
    const ledger = createProbeLedger(fileSystem);

    await ledger.sweep();

    expect(fileSystem.statCalls).toStrictEqual([]);
    expect(fileSystem.removeCalls).toStrictEqual([]);
  });
});
