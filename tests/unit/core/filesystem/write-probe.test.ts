/**
 * write-probe.test.ts
 *
 * Two kinds of test in one file, and the split is deliberate:
 *
 * - **Real filesystem.** Everything reachable with a temporary directory and an injected nonce — the happy
 *   path, `ENOENT`, `ENOTDIR`, collisions and retries, the file mode, the payload budget, the absence of
 *   debris afterwards. Real files exercise real `open`, `unlink` and `sync` semantics, and those are the
 *   semantics the module exists to lean on.
 *
 * - **Injected failures.** `unlink` throwing, the path being swapped under the probe, and a call that never
 *   returns cannot be produced portably from a real filesystem — root ignores `chmod 0o555`, and no test
 *   should race against its own cleanup. Those cases use `vi.mock` on the three `node:fs/promises`
 *   functions the probe calls, with a call-through default so the real tests are unaffected.
 *
 * What is *not* here: what happens to a leftover once the ledger is swept. That is `probe-ledger.ts`'s
 * contract, tested beside it; this file only proves the probe hands the leftover to the ledger correctly.
 */

import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

/**
 * The three functions the mock intercepts, described by the types of their real counterparts.
 *
 * An interface rather than a type alias: nothing here is a union or a mapped type, so the alias form
 * buys nothing and `consistent-type-definitions` is configured to prefer the interface. The rule is
 * mostly a readability one — but it also means the declaration can be reopened by a future test that
 * wants to add `rename` to the intercept set without rewriting the whole shape.
 */
interface InterceptedFilesystem {
  readonly open: typeof open;
  readonly lstat: typeof lstat;
  readonly unlink: typeof unlink;
}

/**
 * Call-through mocks. Each defaults to the real implementation, so a test that does not touch the mock
 * behaves exactly as if it were not there; only `mockImplementationOnce` / `mockRejectedValueOnce` divert a
 * call, and both are consumed after one use.
 *
 * Hoisted by vitest above the imports below, and its factory does not run until `write-probe.ts` — the
 * first module that imports `node:fs/promises` — is evaluated. By then the mock is in place.
 */
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<InterceptedFilesystem>();

  return {
    ...actual,
    open: vi.fn(actual.open),
    lstat: vi.fn(actual.lstat),
    unlink: vi.fn(actual.unlink),
  };
});

import type { ProbeLedger } from "../../../../src/core/filesystem/probe-ledger.js";
import {
  createWriteProbe,
  isProbeFileName,
  PROBE_MAX_BYTES,
  PROBE_NAME_PATTERN,
  PROBE_PREFIX,
  PROBE_SUFFIX,
} from "../../../../src/core/filesystem/write-probe.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

let root: string;

/**
 * The real implementations of the two functions the mock intercepts.
 *
 * Captured once, because two tests must divert a call and then fall through to the real one — reading the
 * mode a real `open` was called with, and returning a `Stats` that says the path is not ours. Taking them
 * from `vi.importActual` is the only way to reach them from inside a file that has mocked their module.
 */
let realOpen: typeof open;
let realLstat: typeof lstat;

beforeAll(async () => {
  const actual =
    await vi.importActual<InterceptedFilesystem>("node:fs/promises");

  realOpen = actual.open;
  realLstat = actual.lstat;
});

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qat-probe-"));
});

afterEach(async () => {
  // Clear first, then clean: `rm` must not inherit a `mockImplementationOnce` a test left half-consumed.
  // Every test in this file consumes its own one-shot, so clearing the queue is belt-and-braces rather than
  // load-bearing — but a future test that forgets would otherwise poison the next one silently.
  vi.clearAllMocks();
  await rm(root, { recursive: true, force: true });
});

/**
 * A ledger that records instead of forgetting.
 *
 * The probe's contract with its ledger is three calls — `track` when the file exists, `release` on success or
 * on discovering the path is not ours, and nothing on a removal failure — so an in-memory recorder with no
 * sweep is the right shape. A sweep here would test the probe-ledger's behaviour, not the probe's.
 *
 * `sweep` returns a resolved promise rather than being declared `async`: there is nothing to await, and an
 * `async` function with no `await` in its body is a lint error precisely because it advertises work that does
 * not happen. Saying `Promise.resolve` explicitly says the same thing without the misleading keyword.
 */
function recordingLedger(): {
  readonly ledger: ProbeLedger;
  readonly tracked: readonly string[];
  readonly released: readonly string[];
  readonly pending: readonly string[];
} {
  const tracked: string[] = [];
  const released: string[] = [];
  const live = new Set<string>();

  const ledger: ProbeLedger = {
    track: (path) => {
      tracked.push(path);
      live.add(path);
    },
    release: (path) => {
      released.push(path);
      live.delete(path);
    },
    contains: (path) => live.has(path),
    pending: () => [...live].sort(),
    sweep: () => Promise.resolve([]),
  };

  return {
    ledger,
    get tracked() {
      return tracked;
    },
    get released() {
      return released;
    },
    get pending() {
      return [...live].sort();
    },
  };
}

/**
 * A nonce source that advances, so each call names a different file.
 *
 * The name comes from one call and the payload from the next, and a collision consumes only the name call —
 * so a test that pre-creates `nonce-00000000` forces exactly one retry and lets the second attempt succeed
 * under `nonce-00000001`.
 */
function sequentialNonce(start = 0): () => string {
  let counter = start;
  return () => `nonce-${String(counter++).padStart(8, "0")}`;
}

/** The filename a given nonce would produce, built from the module's own constants rather than restated. */
function probeName(nonce: string): string {
  return `${PROBE_PREFIX}${nonce}${PROBE_SUFFIX}`;
}

/**
 * The single entry in a directory, or a distinctive failure.
 *
 * `.at(0)` rather than `[0]` because the array accessor's return type depends on `noUncheckedIndexedAccess`,
 * while `.at` is `T | undefined` either way — so this helper narrows without a non-null assertion, which is
 * the shape both callers want and neither can avoid expressing.
 */
async function soleEntry(directory: string): Promise<string> {
  const entries = await readdir(directory);
  const first = entries.at(0);

  if (first === undefined || entries.length !== 1) {
    throw new Error(
      `Expected exactly one entry in ${directory}, found ${String(entries.length)}.`,
    );
  }

  return first;
}

/**
 * A `Permission denied` error of the shape a filesystem rejects with.
 *
 * Typed and named rather than inlined so the mock argument reads as a value the domain understands, not as
 * an `Object.assign` call somebody has to decode.
 */
function permissionDenied(): NodeJS.ErrnoException {
  const denied: NodeJS.ErrnoException = Object.assign(
    new Error("permission denied"),
    { code: "EACCES" },
  );

  return denied;
}

/**
 * A promise that never settles.
 *
 * Neither `resolve` nor `reject` is called, so the deadline in the probe is what ends the wait. The
 * expression body is deliberate: an empty block would be a lint error, and `undefined` here is meaningless
 * to the caller — the executor's return value is discarded by `Promise`.
 */
function neverSettles<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/* -------------------------------------------------------------------------- */
/* The name pattern                                                            */
/* -------------------------------------------------------------------------- */

describe("isProbeFileName", () => {
  it("accepts a name this probe would produce", () => {
    expect(isProbeFileName(probeName("abc12345"))).toBe(true);
  });

  it("accepts a name at the minimum nonce length", () => {
    expect(isProbeFileName(probeName("12345678"))).toBe(true);
  });

  it("accepts a name at the maximum nonce length", () => {
    expect(isProbeFileName(probeName("a".repeat(64)))).toBe(true);
  });

  it("rejects a name one character below the minimum", () => {
    expect(isProbeFileName(probeName("1234567"))).toBe(false);
  });

  it("rejects a name one character above the maximum", () => {
    expect(isProbeFileName(probeName("a".repeat(65)))).toBe(false);
  });

  it("rejects characters a filename may hold but a probe name may not", () => {
    // The pattern is deliberately narrower than the filesystem. A leftover sweep deletes what it recognises,
    // so the recognition rule has to be the strictest one in the system.
    expect(isProbeFileName(probeName("has space"))).toBe(false);
    expect(isProbeFileName(probeName("path/sep."))).toBe(false);
    expect(isProbeFileName(probeName("under_score"))).toBe(false);
  });

  it("rejects the project's own files", () => {
    // A diagnostic that mistook a real file for its own debris would delete it on the next sweep.
    expect(isProbeFileName("qat.config.json")).toBe(false);
    expect(isProbeFileName("package.json")).toBe(false);
    expect(isProbeFileName("cypress.config.ts")).toBe(false);
  });

  it.each([
    probeName("abc12345"),
    probeName("1234567"),
    probeName("a".repeat(65)),
    "package.json",
  ])("agrees with PROBE_NAME_PATTERN for %s", (name) => {
    expect(isProbeFileName(name)).toBe(PROBE_NAME_PATTERN.test(name));
  });
});

/* -------------------------------------------------------------------------- */
/* writable                                                                    */
/* -------------------------------------------------------------------------- */

describe("probe — writable", () => {
  it("reports writable on the first attempt", async () => {
    const result = await createWriteProbe(recordingLedger().ledger).probe(root);

    expect(result).toStrictEqual({ outcome: "writable", attempts: 1 });
  });

  it("removes the file it created", async () => {
    await createWriteProbe(recordingLedger().ledger).probe(root);

    expect(await readdir(root)).toStrictEqual([]);
  });

  it("is repeatable — a second probe still finds an empty directory", async () => {
    const probe = createWriteProbe(recordingLedger().ledger);

    await probe.probe(root);
    await probe.probe(root);
    await probe.probe(root);

    expect(await readdir(root)).toStrictEqual([]);
  });

  it("tracks the probe path and releases it once removed", async () => {
    const { ledger, tracked, released, pending } = recordingLedger();

    await createWriteProbe(ledger).probe(root);

    expect(tracked).toHaveLength(1);
    expect(released).toStrictEqual(tracked);
    expect(pending).toStrictEqual([]);
  });

  it.skipIf(process.platform === "win32")(
    "creates the file owner-only",
    async () => {
      // Windows has no POSIX mode bits, so the assertion would be meaningless there rather than wrong.
      let observedMode: number | undefined;

      vi.mocked(open).mockImplementationOnce(async (path, flags, mode) => {
        observedMode = typeof mode === "number" ? mode : undefined;
        return realOpen(path, flags, mode);
      });

      await createWriteProbe(recordingLedger().ledger).probe(root);

      expect(observedMode).toBe(0o600);
    },
  );

  it("writes no more than the payload budget", async () => {
    // The file is left behind deliberately, because the module deletes what it creates and there is nothing
    // left to measure otherwise. `unlink` is rejected once; the file survives so the test can inspect it.
    vi.mocked(unlink).mockRejectedValueOnce(permissionDenied());

    const oversizedNonce = "a".repeat(200);

    await createWriteProbe(recordingLedger().ledger, {
      nonceSource: () => oversizedNonce,
    }).probe(root);

    const { size } = await stat(join(root, await soleEntry(root)));

    expect(size).toBeLessThanOrEqual(PROBE_MAX_BYTES);
  });
});

/* -------------------------------------------------------------------------- */
/* not-writable                                                                */
/* -------------------------------------------------------------------------- */

describe("probe — not-writable", () => {
  it("reports ENOENT for a directory that does not exist", async () => {
    const result = await createWriteProbe(recordingLedger().ledger).probe(
      join(root, "does-not-exist"),
    );

    expect(result).toStrictEqual({
      outcome: "not-writable",
      errno: "ENOENT",
      attempts: 1,
    });
  });

  it("does not create the missing directory as a side effect", async () => {
    // "Cannot create it" is the answer; making it would be a different answer to a question nobody asked.
    await createWriteProbe(recordingLedger().ledger).probe(
      join(root, "does-not-exist"),
    );

    expect(await readdir(root)).toStrictEqual([]);
  });

  it("reports ENOTDIR when the path is a regular file", async () => {
    const notADirectory = join(root, "is-a-file.txt");
    await writeFile(notADirectory, "x", "utf8");

    const result = await createWriteProbe(recordingLedger().ledger).probe(
      notADirectory,
    );

    // The errno is part of the assertion rather than a follow-up branch: narrowing the union first would
    // put an `expect` behind a condition, and one `toStrictEqual` says the same thing unconditionally.
    expect(result).toStrictEqual({
      outcome: "not-writable",
      errno: "ENOTDIR",
      attempts: 1,
    });
  });

  it("tracks nothing when the file was never created", async () => {
    const { ledger, tracked, released } = recordingLedger();

    await createWriteProbe(ledger).probe(join(root, "does-not-exist"));

    expect(tracked).toStrictEqual([]);
    expect(released).toStrictEqual([]);
  });

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "reports EACCES for a directory the user may not write to",
    async () => {
      // Skipped on Windows (no POSIX modes) and as root (which ignores them). The behaviour under test is
      // the same one this file just proved for ENOENT and ENOTDIR: a refusal the classifier will translate.
      const readonlyDirectory = join(root, "readonly");
      await mkdir(readonlyDirectory);
      await chmod(readonlyDirectory, 0o555);

      try {
        const result = await createWriteProbe(recordingLedger().ledger).probe(
          readonlyDirectory,
        );

        expect(result).toStrictEqual({
          outcome: "not-writable",
          errno: "EACCES",
          attempts: 1,
        });
      } finally {
        await chmod(readonlyDirectory, 0o755);
      }
    },
  );
});

/* -------------------------------------------------------------------------- */
/* collisions                                                                  */
/* -------------------------------------------------------------------------- */

describe("probe — name collisions", () => {
  it("retries with a fresh name when the first is taken", async () => {
    // The first name the sequence produces is already a real file, so a non-exclusive create would truncate
    // it. `wx` refuses instead, and the retry is what turns a refusal into a success.
    const taken = probeName("nonce-00000000");
    await writeFile(join(root, taken), "somebody else's file", "utf8");

    const result = await createWriteProbe(recordingLedger().ledger, {
      nonceSource: sequentialNonce(),
    }).probe(root);

    expect(result).toStrictEqual({ outcome: "writable", attempts: 2 });
  });

  it("never touches the file whose name it could not have", async () => {
    const taken = probeName("nonce-00000000");
    await writeFile(join(root, taken), "somebody else's file", "utf8");

    await createWriteProbe(recordingLedger().ledger, {
      nonceSource: sequentialNonce(),
    }).probe(root);

    // The original file survives with its content intact — the whole point of O_EXCL over a pre-check.
    expect(await readFile(join(root, taken), "utf8")).toBe(
      "somebody else's file",
    );
  });

  it("reports name-collision after every attempt is exhausted", async () => {
    // Three names, three pre-existing files: the loop bound is what turns "unlucky" into a reportable state
    // rather than an unbounded search.
    for (const nonce of [
      "nonce-00000000",
      "nonce-00000001",
      "nonce-00000002",
    ]) {
      await writeFile(join(root, probeName(nonce)), "", "utf8");
    }

    const result = await createWriteProbe(recordingLedger().ledger, {
      nonceSource: sequentialNonce(),
    }).probe(root);

    expect(result).toStrictEqual({ outcome: "name-collision", attempts: 3 });
  });

  it("writes nothing and tracks nothing when every attempt collides", async () => {
    for (const nonce of [
      "nonce-00000000",
      "nonce-00000001",
      "nonce-00000002",
    ]) {
      await writeFile(join(root, probeName(nonce)), "", "utf8");
    }

    const { ledger, tracked } = recordingLedger();
    await createWriteProbe(ledger, {
      nonceSource: sequentialNonce(),
    }).probe(root);

    expect(tracked).toStrictEqual([]);
    // The three pre-existing files are still there, and nothing else is.
    expect(await readdir(root)).toHaveLength(3);
  });
});

/* -------------------------------------------------------------------------- */
/* left-behind                                                                 */
/* -------------------------------------------------------------------------- */

describe("probe — left-behind", () => {
  it("reports a leftover when removal fails", async () => {
    vi.mocked(unlink).mockRejectedValueOnce(permissionDenied());

    const { ledger } = recordingLedger();
    const result = await createWriteProbe(ledger).probe(root);

    expect(result).toMatchObject({ outcome: "left-behind" });
  });

  it("leaves the file on disk when removal fails", async () => {
    vi.mocked(unlink).mockRejectedValueOnce(permissionDenied());

    await createWriteProbe(recordingLedger().ledger).probe(root);

    // Exactly one entry, and it is a probe file — the assertion proves both the count and the shape without
    // indexing into the array.
    expect(await readdir(root)).toStrictEqual([
      expect.stringMatching(PROBE_NAME_PATTERN),
    ]);
  });

  it("keeps ownership of the path so a later sweep can retry", async () => {
    vi.mocked(unlink).mockRejectedValueOnce(permissionDenied());

    const { ledger, tracked, released } = recordingLedger();
    await createWriteProbe(ledger).probe(root);

    // Tracked on creation, not released on failure: the ledger is the only thing still holding the path, and
    // releasing it here would make the file unreachable to every later sweep.
    expect(tracked).toHaveLength(1);
    expect(released).toStrictEqual([]);
  });

  it("reports a leftover when the path no longer holds our file", async () => {
    // The file was replaced between write and removal. Deleting what is there now would delete a stranger's
    // file, so the probe reports instead of unlinking.
    vi.mocked(lstat).mockImplementationOnce(async (path) => {
      const real = await realLstat(path);
      // Only `ino` and `dev` are read, so overriding those is sufficient. The result is still a `Stats`:
      // spreading preserves every field, and the two overrides keep their declared types.
      return { ...real, ino: real.ino + 1, dev: real.dev + 1 };
    });

    const result = await createWriteProbe(recordingLedger().ledger).probe(root);

    expect(result).toMatchObject({
      outcome: "left-behind",
      reason: "probe-path-reused",
    });
  });

  it("releases the path when it is no longer ours", async () => {
    vi.mocked(lstat).mockImplementationOnce(async (path) => {
      const real = await realLstat(path);
      return { ...real, ino: real.ino + 1, dev: real.dev + 1 };
    });

    const { ledger, tracked, released } = recordingLedger();
    await createWriteProbe(ledger).probe(root);

    // The path was ours when we created it, so it was tracked; it is not ours now, so ownership is released.
    // A sweep that trusted a stale entry would delete whatever replaced us.
    expect(tracked).toHaveLength(1);
    expect(released).toStrictEqual(tracked);
  });
});

/* -------------------------------------------------------------------------- */
/* timeouts                                                                    */
/* -------------------------------------------------------------------------- */

describe("probe — timeouts", () => {
  it("reports not-writable with ETIMEDOUT when the open never returns", async () => {
    // A call that never settles is the closest portable analogue to a stalled network mount: the deadline
    // fires and the probe reports the code the classifier maps to `unverified`.
    vi.mocked(open).mockImplementationOnce(() => neverSettles());

    const result = await createWriteProbe(recordingLedger().ledger).probe(
      root,
      {
        timeoutMs: 20,
      },
    );

    expect(result).toStrictEqual({
      outcome: "not-writable",
      errno: "ETIMEDOUT",
      attempts: 1,
    });
  });

  it("uses the per-call deadline rather than the default", async () => {
    // Guards against the deadline being read once at construction: a probe configured with a long default must
    // still honour a short one supplied for a single call, or a test cannot exercise the timeout cheaply.
    vi.mocked(open).mockImplementationOnce(() => neverSettles());

    const started = Date.now();
    const result = await createWriteProbe(recordingLedger().ledger).probe(
      root,
      {
        timeoutMs: 20,
      },
    );

    expect(result).toMatchObject({ errno: "ETIMEDOUT" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
