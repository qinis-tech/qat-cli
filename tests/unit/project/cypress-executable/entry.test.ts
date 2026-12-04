/**
 * Discovery tests: which file inside a resolved package is the CLI.
 *
 * `discoverEntry` answers one question and nothing else — it does not judge whether the
 * file it found is intact, and it does not decide how it will be launched. These tests
 * therefore assert three things and deliberately not a fourth: what was found, how it was
 * found, and what was reported when nothing could be. Whether a found file is *runnable* is
 * `validateEntry`'s subject and is covered there.
 *
 * Every scenario is a literal tree from `tests/helpers/cypress-executable.ts`, so the whole
 * suite runs without touching a disk and a failure names the case rather than a temporary
 * directory.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  fakeProject,
  healthyTree,
  json,
  normalisePath,
  recordingHost,
  WORKSPACE_ROOT,
  type FakeTree,
} from "../../../helpers/cypress-executable.js";

import {
  discoverEntry,
  type CypressEntryDiscoveryInput,
} from "~/project/cypress-executable/entry.js";

/** The three paths discovery needs, derived from the fixture project once. */
function paths(project = fakeProject()): CypressEntryDiscoveryInput {
  return {
    packageRoot: project.packageRoot,
    manifestPath: project.manifestPath,
    moduleDirectory: project.moduleDirectory,
  };
}

/**
 * Runs discovery against a literal tree.
 *
 * Returns the call log as well as the result: several assertions below are about what the
 * host was *not* asked — no content read during discovery, no second manifest parse — and
 * those are invisible from the result alone.
 */
async function discover(
  tree: FakeTree,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly overrides?: Partial<CypressEntryDiscoveryInput>;
  } = {},
) {
  const project = fakeProject();
  const { host, calls } = recordingHost(tree, {
    workspaceRoot: WORKSPACE_ROOT,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  });

  const result = await discoverEntry(host, {
    ...paths(project),
    ...options.overrides,
  });

  return { result, calls, project };
}

/** Evidence paths come back joined with the runner's separators; compare them normalised. */
function evidenceOf(result: {
  diagnostics: readonly { evidence: readonly string[] }[];
}): string[] {
  return (result.diagnostics[0]?.evidence ?? []).map(normalisePath);
}

const ENTRY_SUFFIX = "/bin/cypress";
const SHIM_SUFFIX = "/node_modules/.bin/cypress";

describe("discovering a declared entry point", () => {
  it("resolves a bin map's cypress key", async () => {
    const { result, project } = await discover(healthyTree());

    expect(normalisePath(result.entryPath ?? "")).toBe(
      normalisePath(`${project.packageRoot}${ENTRY_SUFFIX}`),
    );
    expect(result.declaredBy).toBe("bin-object");
    expect(result.diagnostics).toStrictEqual([]);
  });

  it("resolves a bin string", async () => {
    const project = fakeProject();
    const { result } = await discover({
      files: {
        [project.manifestPath]: json({
          version: "14.2.0",
          bin: "./bin/cypress",
        }),
      },
      directories: [project.packageRoot],
    });

    expect(result.declaredBy).toBe("bin-string");
    expect(result.entryPath).not.toBeNull();
  });

  it("uses an absolute declaration that stays inside the package", async () => {
    const project = fakeProject();
    const absolute = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await discover({
      files: { [project.manifestPath]: json({ bin: { cypress: absolute } }) },
    });

    expect(normalisePath(result.entryPath ?? "")).toBe(normalisePath(absolute));
  });

  it("accepts a declaration that leaves the package by text and returns by path", async () => {
    const project = fakeProject();

    // `../cypress/bin/cypress` normalises to a path inside `cypress/`, so containment —
    // which is judged on the normalised form — must accept it. Rejecting it would refuse a
    // legitimate package over the spelling of its own manifest.
    const { result } = await discover({
      files: {
        [project.manifestPath]: json({
          bin: { cypress: "../cypress/bin/cypress" },
        }),
      },
    });

    expect(result.entryPath).not.toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([]);
  });

  it("prefers the declaration over the shim, and still reports the shim", async () => {
    const { result } = await discover(healthyTree());

    expect(result.declaredBy).toBe("bin-object");
    expect(normalisePath(result.shimPath ?? "")).toContain(SHIM_SUFFIX);
  });
});

describe("recording the shim as evidence", () => {
  it("reports a POSIX shim as a script that needs no shell", async () => {
    const { result } = await discover(healthyTree());

    expect(result.shimPath).not.toBeNull();
    expect(result.shimRequiresShell).toBe(false);
    expect(result.shimIsExecutable).toBe(true);
  });

  it("reports a Windows batch shim as shell-dependent", async () => {
    const project = fakeProject();
    const { result } = await discover(
      {
        files: {
          [`${project.moduleDirectory}/.bin/cypress.cmd`]: "@echo off\r\n",
        },
      },
      { platform: "win32" },
    );

    expect(normalisePath(result.shimPath ?? "")).toMatch(/cypress\.cmd$/);
    expect(result.shimRequiresShell).toBe(true);
  });

  it("reports a shim whose execute bit is clear without refusing it", async () => {
    const project = fakeProject();
    const shimPath = `${project.moduleDirectory}/.bin/cypress`;

    const { result } = await discover({
      files: {
        [project.manifestPath]: json({ bin: { cypress: "./bin/cypress" } }),
        [shimPath]: "#!/bin/sh\n",
      },
      nonExecutable: [shimPath],
    });

    // Discovery finds; the strategy decides whether an unexecutable shim matters. Failing
    // here would make a `node-entry` launch impossible for no reason.
    expect(result.shimIsExecutable).toBe(false);
    expect(result.entryPath).not.toBeNull();
  });

  it("reports no shim at all as three explicit falses", async () => {
    const project = fakeProject();
    const { result } = await discover({
      files: {
        [project.manifestPath]: json({ bin: { cypress: "./bin/cypress" } }),
      },
    });

    expect(result.shimPath).toBeNull();
    expect(result.shimRequiresShell).toBe(false);
    expect(result.shimIsExecutable).toBe(false);
  });
});

describe("falling back to the shim", () => {
  it("follows a POSIX shim symlink when the manifest declares nothing", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await discover({
      files: { [project.manifestPath]: json({ version: "14.2.0" }) },
      symlinks: { [`${project.moduleDirectory}/.bin/cypress`]: entryPath },
    });

    expect(result.declaredBy).toBe("shim-link");
    expect(normalisePath(result.entryPath ?? "")).toBe(
      normalisePath(entryPath),
    );
  });

  it("does not follow a batch shim", async () => {
    const project = fakeProject();

    const { result } = await discover(
      {
        files: {
          [project.manifestPath]: json({ version: "14.2.0" }),
          [`${project.moduleDirectory}/.bin/cypress.cmd`]: "@echo off\r\n",
        },
      },
      { platform: "win32" },
    );

    // Reading batch syntax to find a path is the parsing that breaks on quotation styles
    // nobody expected. Refusing to guess is the whole point.
    expect(result.entryPath).toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_DECLARED",
    ]);
  });

  it("does not follow a shim that resolves outside the package", async () => {
    const project = fakeProject();

    const { result } = await discover({
      files: { [project.manifestPath]: json({ version: "14.2.0" }) },
      symlinks: {
        [`${project.moduleDirectory}/.bin/cypress`]:
          "/opt/vendored/cypress/bin/cypress",
      },
    });

    expect(result.entryPath).toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_DECLARED",
    ]);
  });

  it("still resolves through a shim when the manifest is unreadable", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await discover({
      files: {
        [project.manifestPath]: json({ bin: { cypress: "./bin/cypress" } }),
      },
      unreadable: [project.manifestPath],
      symlinks: { [`${project.moduleDirectory}/.bin/cypress`]: entryPath },
    });

    expect(result.declaredBy).toBe("shim-link");
  });
});

describe("containment", () => {
  it("refuses a declaration that escapes the package", async () => {
    const project = fakeProject();

    const { result } = await discover({
      files: {
        [project.manifestPath]: json({ bin: { cypress: "../../evil.js" } }),
      },
      symlinks: {
        [`${project.moduleDirectory}/.bin/cypress`]: `${project.packageRoot}${ENTRY_SUFFIX}`,
      },
    });

    expect(result.entryPath).toBeNull();
    expect(result.declaredBy).toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
    ]);

    // The shim was still inspected: the refusal is about the declaration, and evidence
    // gathered before it is not thrown away.
    expect(result.shimPath).not.toBeNull();
  });

  it("refuses a declaration pointing at a directory", async () => {
    const project = fakeProject();
    const { result } = await discover({
      files: { [project.manifestPath]: json({ bin: { cypress: "." } }) },
      directories: [`${project.packageRoot}/.`],
    });

    // A directory is contained, so the position is accepted here and the *validator*
    // refuses it. Discovery's job is location, and this test pins that division.
    expect(codes(result.diagnostics)).toStrictEqual([]);
    expect(normalisePath(result.entryPath ?? "")).toBe(
      normalisePath(project.packageRoot),
    );
  });
});

describe("manifest shapes that declare nothing", () => {
  it.each([
    ["a bin map without a cypress key", { bin: { other: "./other.js" } }],
    ["an empty bin string", { bin: "" }],
    ["a numeric bin field", { bin: 42 }],
    ["an array bin field", { bin: ["./a.js"] }],
    ["no bin field at all", { version: "14.2.0" }],
  ])("reports %s as undeclared", async (_label, manifest) => {
    const project = fakeProject();
    const { result } = await discover({
      files: { [project.manifestPath]: json(manifest) },
    });

    expect(result.entryPath).toBeNull();
    expect(result.declaredBy).toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_DECLARED",
    ]);
  });

  it("reports a missing manifest as undeclared, not as an unreadable package", async () => {
    const project = fakeProject();
    const { result } = await discover({ directories: [project.packageRoot] });

    // Package resolution already reported the absence. Discovery saying it again would
    // present one fault as two problems.
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_DECLARED",
    ]);
    expect(evidenceOf(result)).toContain(normalisePath(project.manifestPath));
  });

  it("reports malformed JSON the same way", async () => {
    const project = fakeProject();
    const { result } = await discover({
      files: { [project.manifestPath]: "{ not json" },
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_DECLARED",
    ]);
  });

  it("names the shim locations it looked in on this platform", async () => {
    const project = fakeProject();
    const { result } = await discover({ directories: [project.packageRoot] });

    const evidence = evidenceOf(result);

    // The manifest, plus exactly one shim candidate: POSIX has a single variant.
    expect(evidence).toHaveLength(2);
    expect(evidence).toContain(normalisePath(project.manifestPath));
    expect(evidence).toContain(
      normalisePath(`${project.moduleDirectory}/.bin/cypress`),
    );
    // No suffixes: a reader on a POSIX host should not be told about `.cmd` files that the
    // search never attempted.
    expect(evidence.some((entry) => entry.endsWith(".cmd"))).toBe(false);
  });

  it("names every Windows variant it looked in", async () => {
    const project = fakeProject();
    const { result } = await discover(
      { directories: [project.packageRoot] },
      { platform: "win32" },
    );

    const evidence = evidenceOf(result);

    // The manifest, plus all four Windows variants.
    expect(evidence).toHaveLength(5);

    for (const suffix of [".cmd", ".exe", ".ps1"]) {
      expect(evidence).toContain(
        normalisePath(`${project.moduleDirectory}/.bin/cypress${suffix}`),
      );
    }
    // The extensionless sibling npm also writes on Windows.
    expect(evidence).toContain(
      normalisePath(`${project.moduleDirectory}/.bin/cypress`),
    );
  });
});

describe("contract", () => {
  it("reads the manifest exactly once and never reads file contents", async () => {
    const { calls } = await discover(healthyTree());

    expect(calls.readJson).toHaveLength(1);
    // Discovery locates; it does not sniff. `readHead` belongs to the validator, and a
    // call here would mean the two stages had started overlapping.
    expect(calls.readHead).toStrictEqual([]);
  });

  it("is deterministic", async () => {
    const first = await discover(healthyTree());
    const second = await discover(healthyTree());

    expect(second.result).toStrictEqual(first.result);
  });

  it("returns a frozen result with frozen issues", async () => {
    const { result } = await discover({ directories: [] });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });

  it("never throws, whatever the tree contains", async () => {
    const project = fakeProject();

    for (const tree of [
      {},
      { files: { [project.manifestPath]: "" } },
      { files: { [project.manifestPath]: "null" } },
      { files: { [project.manifestPath]: json({ bin: null }) } },
      { symlinks: { [`${project.moduleDirectory}/.bin/cypress`]: "" } },
    ] satisfies FakeTree[]) {
      await expect(discover(tree)).resolves.toHaveProperty("result");
    }
  });
});
