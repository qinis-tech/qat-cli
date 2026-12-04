/**
 * Working-directory resolution tests.
 *
 * `resolveWorkingDirectory` establishes the directory the Cypress process will start in, and
 * the failures it prevents are quiet ones: a run that succeeds against the wrong project, or
 * a report whose paths point somewhere the caller never named. So the assertions here are
 * mostly about *which* refusal was produced, and about the one pair of facts that makes a
 * symlinked workspace explainable rather than mysterious — the declared path and the resolved
 * path, reported together.
 *
 * Two rules the tests exist to keep true:
 *
 *   * The declared path is what the process is given. Rewriting it to the resolved path would
 *     make Cypress's own output disagree with the caller's, and two descriptions of one run is
 *     the failure mode this module was written to remove.
 *   * Containment is judged on resolved paths, on both sides. Comparing a resolved candidate
 *     against an unresolved root produces false escapes on any host where either path contains
 *     a link — which is every macOS temp directory and most version manager installations.
 *
 * A note on the link fixtures below: the target decides the verdict, not the link. Two links
 * at the same declared path, one pointing inside the workspace and one pointing outside it,
 * are the cheapest possible demonstration of that, and they are written as a table for that
 * reason.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  normalisePath,
  PROJECT_ROOT,
  recordingHost,
  WORKSPACE_ROOT,
  type FakeTree,
} from "../../../helpers/cypress-executable.js";

import {
  describeWorkingDirectory,
  isWorkingDirectoryUsable,
  resolveWorkingDirectory,
  type WorkingDirectoryResolution,
} from "~/project/cypress-executable/working-directory.js";
import type { CypressResolutionHost } from "~/project/cypress-resolution/host.js";

interface ResolveOptions {
  readonly projectRoot?: string;
  readonly workspaceRoot?: string;
  readonly wrapHost?: (host: CypressResolutionHost) => CypressResolutionHost;
}

async function resolve(tree: FakeTree, options: ResolveOptions = {}) {
  const base = recordingHost(tree, {
    workspaceRoot: options.workspaceRoot ?? WORKSPACE_ROOT,
  });

  const host = options.wrapHost?.(base.host) ?? base.host;
  const result = await resolveWorkingDirectory(
    host,
    options.projectRoot ?? PROJECT_ROOT,
  );

  return { result, calls: base.calls };
}

/** A tree where the project root exists as a directory and the workspace is its parent. */
const PROJECT_DIRECTORY: FakeTree = { directories: [PROJECT_ROOT] };

/** A directory inside the workspace, reachable through a link from the project root. */
const LINKED_TARGET = "/work/packages/app";

describe("an established working directory", () => {
  it("returns the declared path untouched when nothing is linked", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY);

    expect(result.workingDirectory).toBe(PROJECT_ROOT);
    expect(result.resolvedPath).toBe(PROJECT_ROOT);
    expect(result.changedBySymlink).toBe(false);
    expect(result.diagnostics).toStrictEqual([]);
  });

  it("accepts the workspace root itself as the project root", async () => {
    const { result } = await resolve(
      { directories: [WORKSPACE_ROOT] },
      { projectRoot: WORKSPACE_ROOT },
    );

    // A boundary case worth stating: "inside" includes "equal to".
    expect(result.workingDirectory).toBe(WORKSPACE_ROOT);
    expect(codes(result.diagnostics)).toStrictEqual([]);
  });

  it("accepts a path that reaches the project through .. and a trailing separator", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY, {
      projectRoot: "/work/app/../app/",
    });

    expect(codes(result.diagnostics)).toStrictEqual([]);
    // The declared form is preserved: normalisation is for the containment check, not for
    // rewriting what the caller asked for.
    expect(result.workingDirectory).toBe("/work/app/../app/");
  });

  it("reports a symlink to a directory inside the workspace, and says where it went", async () => {
    const { result } = await resolve({
      directories: [LINKED_TARGET],
      symlinks: { [PROJECT_ROOT]: LINKED_TARGET },
    });

    expect(result.workingDirectory).toBe(PROJECT_ROOT);
    expect(normalisePath(result.resolvedPath ?? "")).toBe(LINKED_TARGET);
    expect(result.changedBySymlink).toBe(true);
    expect(codes(result.diagnostics)).toStrictEqual([]);
  });

  it.each<[string, boolean]>([
    [LINKED_TARGET, true],
    ["/mnt/actual/app", false],
  ])("judges a link target at %s as inside=%s", async (target, inside) => {
    const { result } = await resolve({
      directories: [target],
      symlinks: { [PROJECT_ROOT]: target },
    });

    // Same declared path, same link, different target: the verdict is entirely the target's.
    expect(isWorkingDirectoryUsable(result)).toBe(inside);
    expect(result.diagnostics).toHaveLength(inside ? 0 : 1);
  });
});

describe("a symlinked workspace", () => {
  it("compares resolved with resolved, so a linked workspace is not a false escape", async () => {
    // The macOS shape: every temp directory lives under `/var`, which is a link to
    // `/private/var`. Comparing the resolved project against the *declared* workspace root
    // would report this legitimate project as outside the workspace.
    const { result } = await resolve({
      symlinks: {
        [WORKSPACE_ROOT]: "/mnt/actual",
        [PROJECT_ROOT]: "/mnt/actual/app",
      },
    });

    expect(codes(result.diagnostics)).toStrictEqual([]);
    expect(result.changedBySymlink).toBe(true);
  });

  it("falls back to the declared paths when the workspace cannot be resolved", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY, {
      wrapHost: (host) => ({
        ...host,
        realPath: () => Promise.resolve(null),
      }),
    });

    // A platform that cannot answer is not a security event. The declared paths are what the
    // caller meant, and refusing here would be refusing a project that exists.
    expect(result.workingDirectory).toBe(PROJECT_ROOT);
    expect(result.changedBySymlink).toBe(false);
    expect(codes(result.diagnostics)).toStrictEqual([]);
  });
});

describe("refusals", () => {
  it("reports a project root that does not exist", async () => {
    const { result } = await resolve({});

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_MISSING",
    ]);
    expect(result.workingDirectory).toBeNull();
    expect(result.resolvedPath).toBeNull();
    expect(result.changedBySymlink).toBe(false);
  });

  it("reports a file where a directory was named, and says which kind it found", async () => {
    const { result } = await resolve({
      files: { [PROJECT_ROOT]: "not a directory" },
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_NOT_A_DIRECTORY",
    ]);
    // The kind is in the evidence because "it is a file" and "it is a socket" lead a reader
    // to different suspicions.
    expect(result.diagnostics[0]?.evidence).toContain("file");
  });

  it("refuses a link that resolves outside the workspace", async () => {
    const { result } = await resolve({
      symlinks: { [PROJECT_ROOT]: "/opt/elsewhere/app" },
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE",
    ]);
    expect(result.diagnostics[0]?.evidence.map(normalisePath)).toContain(
      "/opt/elsewhere/app",
    );
  });

  it("refuses a path that is only a prefix of the workspace", async () => {
    const { result } = await resolve(
      { directories: ["/work/application"] },
      { projectRoot: "/work/application", workspaceRoot: "/work/app" },
    );

    // `/work/application` starts with `/work/app`, and is not inside it. This is the case a
    // naive `startsWith` gets wrong.
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE",
    ]);
  });

  it("refuses a declared path outside the workspace even when it exists", async () => {
    const { result } = await resolve(
      { directories: ["/elsewhere/app"] },
      { projectRoot: "/elsewhere/app" },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE",
    ]);
  });

  it("produces exactly one blocking diagnostic per refusal", async () => {
    for (const tree of [
      {},
      { files: { [PROJECT_ROOT]: "x" } },
      { symlinks: { [PROJECT_ROOT]: "/opt/elsewhere/app" } },
    ] satisfies FakeTree[]) {
      const { result } = await resolve(tree);

      expect(result.diagnostics).toHaveLength(1);
      expect(result.diagnostics[0]?.severity).toBe("blocking");
      expect(result.diagnostics[0]?.hint).not.toBe("");
    }
  });
});

describe("the predicate", () => {
  it("accepts a resolved directory", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY);

    expect(isWorkingDirectoryUsable(result)).toBe(true);
  });

  it("rejects every refusal", async () => {
    for (const tree of [
      {},
      { files: { [PROJECT_ROOT]: "x" } },
      { symlinks: { [PROJECT_ROOT]: "/opt/elsewhere/app" } },
    ] satisfies FakeTree[]) {
      const { result } = await resolve(tree);

      expect(isWorkingDirectoryUsable(result)).toBe(false);
    }
  });
});

describe("contract", () => {
  it("stat is the only question about the project root", async () => {
    const { calls } = await resolve(PROJECT_DIRECTORY);

    // One stat, plus the two link resolutions containment needs. No manifest read, no header
    // sniff, no search path — a call in any of those would mean this module had started
    // answering a question it does not own.
    expect(calls.stat).toStrictEqual([normalisePath(PROJECT_ROOT)]);
    expect(calls.readJson).toStrictEqual([]);
    expect(calls.readHead).toStrictEqual([]);
    expect(calls.findOnPath).toStrictEqual([]);
  });

  it("never changes the tool's own working directory", async () => {
    const before = process.cwd();

    await resolve(PROJECT_DIRECTORY);

    // The child's cwd is applied at spawn time by the process utility. Changing it here would
    // affect every later operation in the same process, which is how one run becomes an
    // unexplainable second run.
    expect(process.cwd()).toBe(before);
  });

  it("is deterministic", async () => {
    const first = await resolve(PROJECT_DIRECTORY);
    const second = await resolve(PROJECT_DIRECTORY);

    expect(second.result).toStrictEqual(first.result);
  });

  it("freezes its diagnostics, so a caller cannot edit a refusal", async () => {
    const { result } = await resolve({});

    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });

  it("never throws, whatever the tree contains", async () => {
    for (const tree of [
      {},
      { files: { [PROJECT_ROOT]: "" } },
      { directories: [PROJECT_ROOT] },
      { symlinks: { [PROJECT_ROOT]: "" } },
      { nonExecutable: [PROJECT_ROOT], directories: [PROJECT_ROOT] },
    ] satisfies FakeTree[]) {
      await expect(resolve(tree)).resolves.toHaveProperty("result");
    }
  });

  it("stays inside its budget", async () => {
    const started = performance.now();
    for (let index = 0; index < 1_000; index += 1) {
      await resolve(PROJECT_DIRECTORY);
    }

    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe("describing the decision", () => {
  it("says the directory was not established when it was refused", async () => {
    const { result } = await resolve({});

    expect(describeWorkingDirectory(result)).toBe(
      "working directory unresolved",
    );
  });

  it("states the path plainly in the ordinary case", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY);

    expect(describeWorkingDirectory(result)).toBe(PROJECT_ROOT);
  });

  it("shows where a link pointed, because that is the part a reader cannot guess", async () => {
    const { result } = await resolve({
      directories: [LINKED_TARGET],
      symlinks: { [PROJECT_ROOT]: LINKED_TARGET },
    });

    const described = describeWorkingDirectory(result);
    expect(described).toContain(PROJECT_ROOT);
    expect(described).toContain(LINKED_TARGET);
  });

  it("never prints an unresolved path for an established directory", async () => {
    const { result } = await resolve(PROJECT_DIRECTORY);

    // A report line containing the word "undefined" is how a resolved directory ends up
    // looking like a failure in a log somebody is reading at 2am.
    expect(describeWorkingDirectory(result)).not.toContain("unresolved");
    expect(describeWorkingDirectory(result)).not.toContain("undefined");
  });
});

/** Compile-time reassurance that the fixture type is the module's own result type. */
const _typecheck: (result: WorkingDirectoryResolution) => string =
  describeWorkingDirectory;
void _typecheck;
