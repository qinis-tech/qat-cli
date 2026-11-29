/**
 * inspect.test.ts
 *
 * The inspector is the only module in `directory-health` that would touch a disk, and this file replaces that
 * disk with two ports: a `DirectoryFileSystemPort` that answers `statNoFollow` / `realPath` / `canList` from a
 * map, and a `DirectoryWriteProbePort` that returns one of four outcomes and records where it was called.
 *
 * ## What is asserted
 *
 * Three properties, in this order of importance:
 *
 * - **The probe does not run when the answer is already known.** Writing to a path that a file, an unreadable
 *   directory or an escaping symlink occupies would be a side effect of a diagnostic nobody asked for. Every
 *   refusal case below asserts `probe.calls` is empty.
 *
 * - **The probe runs against the right directory.** For a directory that is the resolved path; for a missing
 *   path it is the nearest existing ancestor (because that ancestor's writability is what decides "creatable");
 *   for a symlink it is the *target*, because a probe through a link tests the link's destination, not the link.
 *
 * - **Optional evidence is absent, not `undefined`.** With `exactOptionalPropertyTypes` the two are different,
 *   and the difference is what makes two runs over the same filesystem serialise identically.
 */

import { describe, expect, it } from "vitest";

import type { ProbeLeftover } from "../../../../src/core/filesystem/probe-ledger.js";
import type {
  DirectoryFileSystemPort,
  DirectoryKind,
  DirectoryRequest,
  DirectoryWriteProbePort,
  ProbeEvidence,
} from "../../../../src/project/directory-health/contracts.js";
import { inspectDirectory } from "../../../../src/project/directory-health/inspect.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** What the fake reports at a path. */
interface Entry {
  readonly kind: DirectoryKind;
  /** Defaults to `true` for a directory, irrelevant otherwise. */
  readonly listable?: boolean;
}

interface FakeOptions {
  /** Paths the fake considers present. Anything else answers `ENOENT` from `statNoFollow`. */
  readonly present?: Readonly<Record<string, Entry>>;
  /** errno to throw from `statNoFollow` for a given path. Takes precedence over `present`. */
  readonly statFails?: Readonly<Record<string, string>>;
  /** Paths whose `realPath` resolves somewhere else. */
  readonly realPaths?: Readonly<Record<string, string>>;
  /** Paths whose `realPath` throws — a broken link, from the resolver's perspective. */
  readonly realPathFails?: Readonly<Record<string, string>>;
}

interface FakeFilesystem extends DirectoryFileSystemPort {
  readonly statCalls: readonly string[];
  readonly listCalls: readonly string[];
  readonly realPathCalls: readonly string[];
}

/**
 * A `NodeJS.ErrnoException` carrying the code the inspector maps to a kind.
 *
 * The mapping is what the inspector is judged on: `ENOENT` is "nothing here", everything else is "I could not
 * look". A fake that threw a plain `Error` would be indistinguishable from either, and the test would not be
 * testing the distinction the inspector actually makes.
 */
function errnoError(code: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = Object.assign(new Error(code), { code });
  return error;
}

function fakeFilesystem(options: FakeOptions = {}): FakeFilesystem {
  const present = new Map(Object.entries(options.present ?? {}));
  const statFails = new Map(Object.entries(options.statFails ?? {}));
  const realPaths = new Map(Object.entries(options.realPaths ?? {}));
  const realPathFails = new Map(Object.entries(options.realPathFails ?? {}));
  const statCalls: string[] = [];
  const listCalls: string[] = [];
  const realPathCalls: string[] = [];

  return {
    statNoFollow: (path) => {
      statCalls.push(path);

      const failure = statFails.get(path);
      if (failure !== undefined) return Promise.reject(errnoError(failure));

      const entry = present.get(path);
      if (entry === undefined) return Promise.reject(errnoError("ENOENT"));

      return Promise.resolve({
        kind: entry.kind,
        isDirectory: entry.kind === "directory",
      });
    },

    canList: (path) => {
      listCalls.push(path);
      const entry = present.get(path);
      // A path with no entry is not listable — the port's contract is "false for any reason the entries cannot
      // be read", and "the directory is not there" is one of those reasons.
      return Promise.resolve(entry?.listable ?? entry?.kind === "directory");
    },

    realPath: (path) => {
      realPathCalls.push(path);

      const failure = realPathFails.get(path);
      if (failure !== undefined) return Promise.reject(errnoError(failure));

      const target = realPaths.get(path);
      // A link that resolves to itself is what the inspector treats as dangling, so an unconfigured path answers
      // itself. That is the shape the port's contract describes for a link with no target.
      return Promise.resolve(target ?? path);
    },

    get statCalls() {
      return statCalls;
    },

    get listCalls() {
      return listCalls;
    },

    get realPathCalls() {
      return realPathCalls;
    },
  };
}

/** One of the four probe outcomes, as the port returns it. */
type ProbeResult =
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

interface RecordingProbe extends DirectoryWriteProbePort {
  readonly calls: readonly string[];
}

/**
 * A probe that always returns the same result, and records where it was asked to run.
 *
 * Returning `Promise.resolve` rather than being declared `async`: the executor does no awaiting, and an `async`
 * body with no `await` advertises work that never happens. The recording is the reason this fake exists at all —
 * several cases assert the probe was *not* called.
 */
function recordingProbe(result: ProbeResult): RecordingProbe {
  const calls: string[] = [];

  return {
    probe: (directory) => {
      calls.push(directory);
      return Promise.resolve(result);
    },
    get calls() {
      return calls;
    },
  };
}

const WRITABLE: ProbeResult = { outcome: "writable", attempts: 1 };
const NOT_WRITABLE: ProbeResult = {
  outcome: "not-writable",
  errno: "EACCES",
  attempts: 1,
};
const TIMED_OUT: ProbeResult = {
  outcome: "not-writable",
  errno: "ETIMEDOUT",
  attempts: 1,
};
const NAME_COLLISION: ProbeResult = { outcome: "name-collision", attempts: 3 };
const LEFT_BEHIND: ProbeResult = {
  outcome: "left-behind",
  path: "/project/reports/.qat-probe-0123456789abcdef.tmp",
  reason: "unlink-not-effective",
};

/** A request pointing at `/project/reports` with a healthy project root. */
function request(overrides: Partial<DirectoryRequest> = {}): DirectoryRequest {
  return {
    target: "reports",
    projectRoot: "/project",
    configuredPath: "./reports",
    required: true,
    ...overrides,
  };
}

/**
 * A `DirectoryEvidence` with sensible defaults for assertions that only care about part of it.
 *
 * Not used to construct the *expected* value: each test asserts the fields it is about, on the value the
 * inspector actually returned. Defaulting the expected shape would let a test pass on an evidence object that
 * differed in every field it did not name.
 */
function probeOf(evidence: { readonly probe: ProbeEvidence }): ProbeEvidence {
  return evidence.probe;
}

/* -------------------------------------------------------------------------- */
/* Path resolution                                                             */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — path resolution", () => {
  it("resolves the configured path against the project root", async () => {
    // Not against the process working directory. A doctor invocation from any directory must produce the same
    // answer for the same project, which is only true if the root is what the path is resolved against.
    const evidence = await inspectDirectory(request(), {
      fileSystem: fakeFilesystem(),
      probe: recordingProbe(WRITABLE),
    });

    expect(evidence.resolvedPath).toBe("/project/reports");
  });

  it("presents the path project-relative, with forward slashes", async () => {
    // What a finding carries. An absolute path would put somebody's home directory in a shared CI log, and a
    // platform-specific separator would make the same evidence render differently on two machines.
    const evidence = await inspectDirectory(request(), {
      fileSystem: fakeFilesystem(),
      probe: recordingProbe(WRITABLE),
    });

    expect(evidence.displayPath).toBe("reports");
  });

  it("uses `.` for the project root itself", async () => {
    const evidence = await inspectDirectory(request({ configuredPath: "." }), {
      fileSystem: fakeFilesystem(),
      probe: recordingProbe(WRITABLE),
    });

    expect(evidence.displayPath).toBe(".");
  });

  it("keeps the `..` form for a path that escapes the root", async () => {
    // Escaping is reported, not normalised away: a symlinked volume legitimately lives outside the project, and
    // the pre-normalised relative path is the fact a reader needs to see.
    const evidence = await inspectDirectory(
      request({ configuredPath: "../shared/reports" }),
      { fileSystem: fakeFilesystem(), probe: recordingProbe(WRITABLE) },
    );

    expect(evidence.displayPath).toBe("../shared/reports");
  });

  it("echoes the target and the configured value unchanged", async () => {
    // The configured value is what a reader typed; changing it here would make a finding quote something the
    // project never wrote.
    const evidence = await inspectDirectory(
      request({ target: "evidence", configuredPath: "./evidence" }),
      { fileSystem: fakeFilesystem(), probe: recordingProbe(WRITABLE) },
    );

    expect(evidence.target).toBe("evidence");
    expect(evidence.configuredPath).toBe("./evidence");
  });
});

/* -------------------------------------------------------------------------- */
/* A directory that exists                                                    */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — a directory that exists", () => {
  it("reports a writable, listable directory", async () => {
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("directory");
    expect(evidence.parent).toBe("exists-writable");
    expect(evidence.probe).toStrictEqual({ outcome: "writable", attempts: 1 });
    expect(probe.calls).toStrictEqual(["/project/reports"]);
  });

  it("reports a refusal with its errno and attempts, so the classifier can name a remedy", async () => {
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(NOT_WRITABLE),
    });

    expect(evidence.probe).toStrictEqual({
      outcome: "not-writable",
      errno: "EACCES",
      attempts: 1,
    });
  });

  it("reports a probe that timed out as a refusal carrying ETIMEDOUT", async () => {
    // The classifier maps ETIMEDOUT to `DIR_PROBE_TIMED_OUT`, which is `indeterminate` — so the errno is what
    // separates "not writable" from "could not establish", and the inspector must pass it through untouched.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(TIMED_OUT),
    });

    expect(probeOf(evidence).errno).toBe("ETIMEDOUT");
  });

  it("reports a name collision as its own outcome, not as a refusal", async () => {
    // Three random UUIDs taken in a row is not a permission problem, and a probe that wrote nothing cannot have
    // been refused by one. The distinct outcome is what lets the classifier say so.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(NAME_COLLISION),
    });

    expect(evidence.probe).toStrictEqual({
      outcome: "name-collision",
      attempts: 3,
    });
  });

  it("attaches the leftover the probe could not remove, with its path", async () => {
    // The whole reason a leftover is a first-class outcome: the file is still on disk, the check reports it, and
    // the finding has to name the path so the user can delete it.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(LEFT_BEHIND),
    });

    expect(evidence.probe).toStrictEqual({
      outcome: "left-behind",
      errno: "unlink-not-effective",
    });
    expect(evidence.leftovers).toStrictEqual<readonly ProbeLeftover[]>([
      {
        path: "/project/reports/.qat-probe-0123456789abcdef.tmp",
        reason: "file-still-present",
      },
    ]);
  });

  it.each([
    ["unlink-not-effective", "file-still-present"],
    ["file-still-present", "file-still-present"],
    ["probe-path-reused", "not-a-regular-file"],
    ["not-a-probe-file", "not-a-probe-file"],
  ] as const)(
    "translates the probe's %s into the ledger's %s",
    async (reason, expected) => {
      // The probe speaks in syscall terms and the ledger in "what do I do about it". The inspector is the only
      // place that bridge is crossed, so an unrecognised token reaching the ledger would surface as an
      // unfamiliar reason in a report with no remedy attached.
      const fileSystem = fakeFilesystem({
        present: { "/project/reports": { kind: "directory" } },
      });

      const evidence = await inspectDirectory(request(), {
        fileSystem,
        probe: recordingProbe({ outcome: "left-behind", path: "/x", reason }),
      });

      const [leftover] = evidence.leftovers ?? [];
      expect(leftover?.reason).toBe(expected);
    },
  );

  it("translates an unrecognised probe reason into `syscall-failed` with the original token", async () => {
    // The fallback that keeps the original fact visible: a probe failure this build does not know is still a
    // file the user owns, and its errno is the only clue to why it would not go.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe({
        outcome: "left-behind",
        path: "/x",
        reason: "EWEIRD",
      }),
    });

    const [leftover] = evidence.leftovers ?? [];
    expect(leftover).toStrictEqual({
      path: "/x",
      reason: "syscall-failed",
      errno: "EWEIRD",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* A directory that cannot be listed                                           */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — a directory that cannot be listed", () => {
  it("reports it as unreadable and does not probe", async () => {
    // A directory QAT can write into but cannot enumerate is not a usable output location: the run writes a
    // report and nothing can find it again. The probe is skipped because the verdict is already known, and a
    // probe would put a file into a directory we are about to report as unusable.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory", listable: false } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("unreadable");
    expect(evidence.parent).toBe("unknown");
    expect(evidence.probe).toStrictEqual({
      outcome: "skipped",
      errno: "directory-not-listable",
    });
    expect(probe.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* A symlink                                                                   */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — a symlink", () => {
  it("probes the target, and records the path it resolves to", async () => {
    // The link's presence tells us nothing about its target's writability. Probing the link would test the
    // destination, but the *recorded* path is what makes the difference visible: writes will land in `/shared`,
    // not in `/project/reports`, and a reader who does not see that will not understand the finding.
    const fileSystem = fakeFilesystem({
      present: {
        "/project/reports": { kind: "symlink" },
        "/shared/reports": { kind: "directory" },
      },
      realPaths: { "/project/reports": "/shared/reports" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("directory");
    expect(evidence.realPath).toBe("/shared/reports");
    expect(probe.calls).toStrictEqual(["/shared/reports"]);
  });

  it("reports a link to a regular file as the file it points at", async () => {
    // A different filesystem question with the same remedy as a file at the path: put a directory there. Saying
    // "no directory" when the path is a link to a file would leave the reader wondering which path to change.
    const fileSystem = fakeFilesystem({
      present: {
        "/project/reports": { kind: "symlink" },
        "/shared/reports.txt": { kind: "file" },
      },
      realPaths: { "/project/reports": "/shared/reports.txt" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("file");
    expect(evidence.realPath).toBe("/shared/reports.txt");
    expect(probe.calls).toStrictEqual([]);
  });

  it("reports a broken link as missing, and does not probe", async () => {
    // A link with no target is the same absence as a path with no directory: nothing can be written through it,
    // and the fix is the same one. Probing would be a write through a link that goes nowhere.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "symlink" } },
      realPathFails: { "/project/reports": "ENOENT" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("missing");
    expect(evidence.parent).toBe("unknown");
    expect(probe.calls).toStrictEqual([]);
  });

  it("reports a link whose target does not exist as missing", async () => {
    // The resolver answered, and the answer names a path that is not there. A second state of the same absence:
    // the link is valid, the target is gone.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "symlink" } },
      realPaths: { "/project/reports": "/shared/gone" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("missing");
    expect(evidence.realPath).toBe("/shared/gone");
    expect(probe.calls).toStrictEqual([]);
  });

  it("reports a link whose target is unreadable without probing it", async () => {
    // The target could not be inspected, so nothing about it can be claimed — including that it is not writable.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "symlink" } },
      realPaths: { "/project/reports": "/shared/reports" },
      statFails: { "/shared/reports": "EACCES" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("unreadable");
    expect(probe.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The path does not exist                                                     */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — the path does not exist", () => {
  it("probes the nearest existing ancestor, and calls it creatable when the probe succeeds", async () => {
    // "Missing" is only a problem if it cannot be created, and the ancestor's writability is what decides that.
    // The probe runs against the *ancestor* — the directory a future `mkdir` would happen inside — and not
    // against the path itself, which does not exist.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(
      request({ configuredPath: "./reports/2025" }),
      { fileSystem, probe },
    );

    expect(evidence.kind).toBe("missing");
    expect(evidence.parent).toBe("exists-writable");
    expect(probe.calls).toStrictEqual(["/project/reports"]);
  });

  it("reports the parent as unwritable when the ancestor refuses the probe", async () => {
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    const evidence = await inspectDirectory(
      request({ configuredPath: "./reports/2025" }),
      { fileSystem, probe: recordingProbe(NOT_WRITABLE) },
    );

    expect(evidence.parent).toBe("exists-not-writable");
    expect(probeOf(evidence).errno).toBe("EACCES");
  });

  it("walks up to the first ancestor that exists, not just the immediate parent", async () => {
    // `./a/b/c` with only `/project` present. The alternative — reporting "parent does not exist" — would
    // refuse to probe a directory that does exist and is very likely writable.
    const fileSystem = fakeFilesystem({
      present: { "/project": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(
      request({ configuredPath: "./a/b/c" }),
      { fileSystem, probe },
    );

    expect(evidence.parent).toBe("exists-writable");
    expect(probe.calls).toStrictEqual(["/project"]);
  });

  it("reports `parent: is-file` when a segment of the path is a regular file, and does not probe", async () => {
    // `notes.txt/reports` cannot be created by any operation, and a probe against the file would tell us
    // nothing. This is a structural impossibility rather than a permission problem, and the classifier is what
    // turns "parent is a file" into the accurate reason and remedy.
    const fileSystem = fakeFilesystem({
      present: { "/project/notes.txt": { kind: "file" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(
      request({ configuredPath: "./notes.txt/reports" }),
      { fileSystem, probe },
    );

    expect(evidence.kind).toBe("missing");
    expect(evidence.parent).toBe("is-file");
    expect(probe.calls).toStrictEqual([]);
  });

  it("reports `parent: unknown` when no ancestor could be inspected", async () => {
    // The walk reached the filesystem root without finding anything, or an ancestor stat failed for a reason
    // that is not absence. Declining to guess is the honest answer: "cannot be created" is a claim nothing
    // observed supports.
    const fileSystem = fakeFilesystem({
      present: {},
      statFails: { "/": "EACCES" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(
      request({ configuredPath: "./a/b/c" }),
      { fileSystem, probe },
    );

    expect(evidence.parent).toBe("unknown");
    expect(probe.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The path is unusable                                                        */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — the path is unusable", () => {
  it("reports a regular file at the path and does not probe", async () => {
    // A configuration problem, not a permission problem, and no write can change it. Probing the file would be a
    // write into a file — the exact thing the probe's `O_EXCL` exists to prevent.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "file" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("file");
    expect(evidence.probe).toStrictEqual({
      outcome: "skipped",
      errno: "path-is-a-file",
    });
    expect(probe.calls).toStrictEqual([]);
  });

  it("reports `unreadable` when the stat fails with anything other than ENOENT", async () => {
    // The distinction the safe-stat helper exists for: ENOENT means "nothing there", everything else means "I
    // could not look". Collapsing them would tell a user their directory is missing when they simply cannot
    // read its parent.
    const fileSystem = fakeFilesystem({
      statFails: { "/project/reports": "EACCES" },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.kind).toBe("unreadable");
    expect(evidence.probe.outcome).toBe("skipped");
    expect(probe.calls).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The verifyWrite policy                                                      */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — the verifyWrite policy", () => {
  it("does not probe when the request forbids it", async () => {
    // A caller that cannot write — a packaged read-only validation, a hardened CI step — must be able to say
    // so. The port is otherwise the only way this module touches the disk, and a policy switch that did not
    // reach it would be a policy that did nothing.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request({ verifyWrite: false }), {
      fileSystem,
      probe,
    });

    expect(evidence.probe).toStrictEqual({
      outcome: "skipped",
      errno: "write-probe-disabled-by-policy",
    });
    expect(probe.calls).toStrictEqual([]);
  });

  it("skips the probe for a missing path too, and reports the parent as unwritable", async () => {
    // The policy is not "skip when writability does not matter". It is "do not write at all", which reaches
    // every branch — including the ancestor probe, because that probe also creates a file.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(
      request({ configuredPath: "./reports/2025", verifyWrite: false }),
      { fileSystem, probe },
    );

    expect(evidence.kind).toBe("missing");
    expect(evidence.parent).toBe("exists-not-writable");
    expect(probe.calls).toStrictEqual([]);
  });

  it("probes when the request is silent about it, because the policy default is to check", async () => {
    // `verifyWrite` is optional and the default is "on": a caller who has not thought about it gets the check
    // the doctor exists to run. The opposite default would silently turn the doctor into a per-verdict no-op.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });
    const probe = recordingProbe(WRITABLE);

    const evidence = await inspectDirectory(request(), { fileSystem, probe });

    expect(evidence.probe.outcome).toBe("writable");
    expect(probe.calls).toStrictEqual(["/project/reports"]);
  });
});

/* -------------------------------------------------------------------------- */
/* The evidence contract                                                       */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — the evidence contract", () => {
  it("omits `realPath` when there was no symlink, rather than setting it to undefined", async () => {
    // `exactOptionalPropertyTypes` distinguishes absent from present-and-undefined, and so does a report that
    // serialises its evidence: two runs over the same directory must produce byte-identical JSON.
    const evidence = await inspectDirectory(request(), {
      fileSystem: fakeFilesystem({
        present: { "/project/reports": { kind: "directory" } },
      }),
      probe: recordingProbe(WRITABLE),
    });

    expect(Object.hasOwn(evidence, "realPath")).toBe(false);
  });

  it("omits `leftovers` when there were none", async () => {
    // A present-but-empty array would read as "we looked, there were none" — which is true here — but a
    // *present* empty array on every healthy directory is noise in every report that carries evidence.
    const evidence = await inspectDirectory(request(), {
      fileSystem: fakeFilesystem({
        present: { "/project/reports": { kind: "directory" } },
      }),
      probe: recordingProbe(WRITABLE),
    });

    expect(Object.hasOwn(evidence, "leftovers")).toBe(false);
  });

  it("freezes the result, so a consumer cannot rewrite what was observed", async () => {
    const evidence = await inspectDirectory(request(), {
      fileSystem: fakeFilesystem(),
      probe: recordingProbe(WRITABLE),
    });

    expect(Object.isFrozen(evidence)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("inspectDirectory — non-functional behaviour", () => {
  it("never calls the probe for a path it has already judged unusable", async () => {
    // Every refusal path in one pass. This is the invariant the module's contract states — "the only write a
    // diagnostic performs" — and a future branch that reached the probe before deciding would make the doctor
    // write files into directories it then reported as broken.
    const probes = recordingProbe(WRITABLE);
    const fileSystem = fakeFilesystem({
      present: {
        "/project/file": { kind: "file" },
        "/project/dir": { kind: "directory", listable: false },
        "/project/link": { kind: "symlink" },
      },
      realPathFails: { "/project/link": "ENOENT" },
    });

    await inspectDirectory(request({ configuredPath: "./file" }), {
      fileSystem,
      probe: probes,
    });
    await inspectDirectory(request({ configuredPath: "./dir" }), {
      fileSystem,
      probe: probes,
    });
    await inspectDirectory(request({ configuredPath: "./link" }), {
      fileSystem,
      probe: probes,
    });

    expect(probes.calls).toStrictEqual([]);
  });

  it("is deterministic: the same snapshot produces deeply equal evidence", async () => {
    // Two diagnostic runs over the same filesystem must produce identical evidence, because the evidence is
    // serialised, stored and compared. Nothing in the module reads a clock, a random source or the
    // environment — asserting it stops a future one from starting.
    const build = () =>
      fakeFilesystem({
        present: { "/project/reports": { kind: "directory" } },
        statFails: { "/project/unreadable": "EACCES" },
      });

    const first = await inspectDirectory(request(), {
      fileSystem: build(),
      probe: recordingProbe(WRITABLE),
    });
    const second = await inspectDirectory(request(), {
      fileSystem: build(),
      probe: recordingProbe(WRITABLE),
    });

    expect(second).toStrictEqual(first);
  });

  it("does not invoke `realPath` for a path that is not a symlink", async () => {
    // A directory, a file, or a missing path is not a link, and `realPath` on a regular directory would be a
    // syscall spent arriving at the path we already have.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "directory" } },
    });

    await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(WRITABLE),
    });

    expect(fileSystem.realPathCalls).toStrictEqual([]);
  });

  it("does not invoke `canList` for a file, because there is nothing to enumerate", async () => {
    // `canList` on a regular file answers `EACCES` on some platforms and `ENOTDIR` on others, and either way
    // the answer would be meaningless: the check is about whether the directory's *entries* can be read.
    const fileSystem = fakeFilesystem({
      present: { "/project/reports": { kind: "file" } },
    });

    await inspectDirectory(request(), {
      fileSystem,
      probe: recordingProbe(WRITABLE),
    });

    expect(fileSystem.listCalls).toStrictEqual([]);
  });
});
