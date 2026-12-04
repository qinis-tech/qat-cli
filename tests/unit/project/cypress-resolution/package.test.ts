/**
 * Finding candidate Cypress packages.
 *
 * Everything here is data: a literal tree, a resolution context built from two paths, and the shipped range
 * engine. No `node_modules` on disk, no symlinks, no platform assumptions — which matters because almost every
 * case in this file is about a *tree shape* rather than a value.
 *
 * The grouping follows the module: what the project declared, what the installed package reports, and then the
 * walk itself — every candidate recorded, the nearest first, with the awkward shapes refused or de-duplicated.
 */
import { join, parse } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildResolutionContext,
  discoverCandidates,
  readDeclaredRange,
  readInstalledVersion,
  type CypressResolutionDiagnostic,
  type DeclaredRange,
} from "../../../../src/project/cypress-resolution/index.js";
import {
  UNREADABLE,
  fakeHost,
  satisfiesRange,
  type FakeManifest,
} from "../../../helpers/cypress-resolution-host.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const WORKSPACE = join(parse(process.cwd()).root, "fixtures", "workspace");
const PROJECT = join(WORKSPACE, "packages", "app");
const PROJECT_MODULES = join(PROJECT, "node_modules");
const PACKAGE_DIR = join(PROJECT_MODULES, "cypress");
const PACKAGE_MANIFEST = join(PACKAGE_DIR, "package.json");

const HOSTED_MODULES = join(WORKSPACE, "packages", "node_modules");
const WORKSPACE_MODULES = join(WORKSPACE, "node_modules");

const DECLARED: DeclaredRange = { range: "^13.15.0", field: "devDependencies" };

function manifest(extra: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: "cypress", version: "13.15.0", ...extra });
}

/** The codes the discovery reported, in order. */
function codesOf(
  diagnostics: readonly CypressResolutionDiagnostic[],
): readonly string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

/** A literal file tree, named so the optional and the present cases cannot drift apart. */
type Files = Readonly<Record<string, FakeManifest>>;

interface RunOptions {
  readonly files?: Files;
  readonly realPaths?: Readonly<Record<string, string>>;
  readonly declaredRange?: DeclaredRange | null;
  readonly projectRoot?: string;
  readonly workspaceRoot?: string;
}

/** Runs discovery over a literal tree, with one candidate installed at the project root by default. */
async function discover(options: RunOptions = {}) {
  const projectRoot = options.projectRoot ?? PROJECT;
  const workspaceRoot = options.workspaceRoot ?? WORKSPACE;

  // A plain object, not a cast. `FakeTree['files']` is the type of an *optional* property, so it includes
  // `undefined` — casting the fallback to it makes the fallback itself possibly-undefined, which `exactOptional`
  // then refuses to hand to `fakeHost`. Naming the value's type keeps the union honest in both directions.
  const files: Files = options.files ?? {
    [join(projectRoot, "node_modules", "cypress", "package.json")]: manifest(),
  };

  const { host, calls } = fakeHost(workspaceRoot, {
    files,
    ...(options.realPaths === undefined
      ? {}
      : { realPaths: options.realPaths }),
  });

  const context = buildResolutionContext(projectRoot, workspaceRoot);

  const discovery = await discoverCandidates({
    host,
    context,
    declaredRange:
      options.declaredRange === undefined ? DECLARED : options.declaredRange,
    satisfiesRange,
  });

  return { discovery, calls, context };
}

/* -------------------------------------------------------------------------- */
/* readDeclaredRange                                                          */
/* -------------------------------------------------------------------------- */

describe("readDeclaredRange", () => {
  it("reads the range and the field it came from", () => {
    const declared = readDeclaredRange({
      name: "app",
      devDependencies: { cypress: "^13.15.0" },
    });

    // The field travels with the range because a diagnostic needs to say *where* the project asked for it, and
    // "declared" alone is not actionable.
    expect(declared).toStrictEqual({
      range: "^13.15.0",
      field: "devDependencies",
    });
  });

  it.each([
    ["dependencies", { dependencies: { cypress: "^13" } }],
    ["devDependencies", { devDependencies: { cypress: "^13" } }],
    ["optionalDependencies", { optionalDependencies: { cypress: "^13" } }],
    ["peerDependencies", { peerDependencies: { cypress: "^13" } }],
  ])("reads a declaration in %s", (field, manifestValue) => {
    expect(readDeclaredRange(manifestValue)?.field).toBe(field);
  });

  it("prefers the runtime field when the project declares it twice", () => {
    // A project listing Cypress in both places is asking for the runtime dependency to be installed, so the first
    // field in priority order wins. Choosing the other would make the reported range contradict what installs.
    const declared = readDeclaredRange({
      dependencies: { cypress: "^13.0.0" },
      devDependencies: { cypress: "^12.0.0" },
    });

    expect(declared).toStrictEqual({ range: "^13.0.0", field: "dependencies" });
  });

  it("reports nothing when no field mentions Cypress", () => {
    // Information, not an error: an installed-but-undeclared package is a real state with its own diagnostic.
    expect(
      readDeclaredRange({ name: "app", devDependencies: { mocha: "^10" } }),
    ).toBeNull();
  });

  it("reports nothing for a manifest that is not an object", () => {
    // Every value below is something a corrupt or hostile manifest can legitimately be once parsed.
    for (const value of [null, 42, "app", true, ["cypress"]]) {
      expect(readDeclaredRange(value)).toBeNull();
    }
  });

  it.each([
    ["a number", 13],
    ["null", null],
    ["an object", { range: "^13" }],
    ["an empty string", ""],
  ])("ignores a declaration that is %s", (_label, value) => {
    // A malformed declaration is not a declaration. `""` in particular would satisfy a naive presence check and
    // then satisfy no version at all, which reads as a project with a broken dependency.
    expect(
      readDeclaredRange({ devDependencies: { cypress: value } }),
    ).toBeNull();
  });

  it("finds a declaration in a later field when an earlier one is malformed", () => {
    // The malformed field is skipped rather than aborting the search, because a broken `dependencies` entry says
    // nothing about the `devDependencies` one.
    const declared = readDeclaredRange({
      dependencies: { cypress: 13 },
      peerDependencies: { cypress: "^13" },
    });

    expect(declared?.field).toBe("peerDependencies");
  });
});

/* -------------------------------------------------------------------------- */
/* readInstalledVersion                                                       */
/* -------------------------------------------------------------------------- */

describe("readInstalledVersion", () => {
  it("reads a plain semantic version", () => {
    expect(readInstalledVersion({ version: "13.15.0" })).toBe("13.15.0");
  });

  it.each([
    "0.0.0",
    "14.0.0-rc.1",
    "13.6.0+build.7",
    "10.0.0-beta.2+sha.5114f85",
  ])("accepts %s unchanged", (version) => {
    // Verbatim, never normalised: parsing is the version engine's job, and a resolver that tidied a pre-release
    // would be a second opinion about what a version looks like.
    expect(readInstalledVersion({ version })).toBe(version);
  });

  it.each([
    ["a bare prerelease tag", "beta"],
    ["a two-part version", "13.6"],
    ["a leading v", "v13.6.0"],
    ["surrounding whitespace", " 13.6.0"],
    ["a trailing newline", "13.6.0\n"],
    ["an empty string", ""],
  ])("refuses %s", (_label, version) => {
    // The reader is a schema, not a tidier. Accepting any of these would push the ambiguity into every later
    // comparison, where a range check would quietly fail on a version that merely looked right.
    expect(readInstalledVersion({ version })).toBeNull();
  });

  it.each([
    ["a number", 13.6],
    ["null", null],
    ["an object", { major: 13 }],
    ["absent", undefined],
  ])("refuses a version that is %s", (_label, value) => {
    expect(
      readInstalledVersion(value === undefined ? {} : { version: value }),
    ).toBeNull();
  });

  it("reports nothing for a manifest that is not an object", () => {
    for (const value of [null, 42, "cypress", ["cypress"]]) {
      expect(readInstalledVersion(value)).toBeNull();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* discoverCandidates — the happy walk                                        */
/* -------------------------------------------------------------------------- */

describe("discoverCandidates — a project with one local install", () => {
  it("records the package with its version and source", async () => {
    const { discovery } = await discover();

    expect(discovery.candidates).toHaveLength(1);
    expect(discovery.candidates[0]).toMatchObject({
      packageRoot: PACKAGE_DIR,
      manifestPath: PACKAGE_MANIFEST,
      version: "13.15.0",
      source: "direct",
      moduleDirectory: PROJECT_MODULES,
    });
    expect(discovery.layout).toBe("node_modules");
    expect(discovery.diagnostics).toStrictEqual([]);
  });

  it("reports whether the installed version satisfies the declared range", async () => {
    const satisfied = await discover();
    const unsatisfied = await discover({
      declaredRange: { range: "^14.0.0", field: "devDependencies" },
    });
    const undeclared = await discover({ declaredRange: null });

    expect(satisfied.discovery.candidates[0]?.satisfiesDeclaredRange).toBe(
      true,
    );
    expect(unsatisfied.discovery.candidates[0]?.satisfiesDeclaredRange).toBe(
      false,
    );
    // `null`, not `false`: with nothing declared there is no question to answer, and `false` would read as drift.
    expect(
      undeclared.discovery.candidates[0]?.satisfiesDeclaredRange,
    ).toBeNull();
  });

  it("carries the executable path the manifest declares", async () => {
    // Carried on the candidate so the executable resolver does not have to re-read a manifest this layer parsed.
    const asString = await discover({
      files: { [PACKAGE_MANIFEST]: manifest({ bin: "bin/cypress" }) },
    });
    const asMap = await discover({
      files: {
        [PACKAGE_MANIFEST]: manifest({
          bin: { cypress: "bin/cypress", other: "x" },
        }),
      },
    });
    const absent = await discover();

    expect(asString.discovery.candidates[0]?.binEntry).toBe("bin/cypress");
    expect(asMap.discovery.candidates[0]?.binEntry).toBe("bin/cypress");
    expect(absent.discovery.candidates[0]?.binEntry).toBeNull();
  });

  it("reports a candidate whose version cannot be read, rather than hiding the package", async () => {
    // Installed and unreadable are different from absent. The candidate stays, so the caller can say "installed,
    // version unknown" instead of "not installed".
    const { discovery } = await discover({
      files: { [PACKAGE_MANIFEST]: JSON.stringify({ name: "cypress" }) },
    });

    expect(discovery.candidates).toHaveLength(1);
    expect(discovery.candidates[0]?.version).toBeNull();
    expect(codesOf(discovery.diagnostics)).toStrictEqual([
      "CYPRESS_VERSION_UNREADABLE",
    ]);
  });

  it("blocks on a package whose version cannot be read, while still recording it", async () => {
    const { discovery } = await discover({
      files: { [PACKAGE_MANIFEST]: JSON.stringify({ name: "cypress" }) },
    });

    // Blocking even though the candidate is recorded: "installed but unusable" must stop a run, and the candidate
    // is what lets the report name the directory the reader has to deal with.
    expect(discovery.candidates).toHaveLength(1);
    expect(discovery.diagnostics[0]).toMatchObject({
      code: "CYPRESS_VERSION_UNREADABLE",
      severity: "blocking",
      // `evidence`, not `path`: a diagnostic carries the facts behind it as a list, so one finding can name a
      // manifest, a candidate and a boundary when all three are relevant.
      evidence: [PACKAGE_MANIFEST],
    });
  });
});

/* -------------------------------------------------------------------------- */
/* discoverCandidates — the walk's order and labels                           */
/* -------------------------------------------------------------------------- */

describe("discoverCandidates — where packages were found", () => {
  it("records a hoisted copy and the boundary copy with their sources", async () => {
    const { discovery } = await discover({
      files: {
        [join(HOSTED_MODULES, "cypress", "package.json")]: JSON.stringify({
          version: "13.1.0",
        }),
        [join(WORKSPACE_MODULES, "cypress", "package.json")]: JSON.stringify({
          version: "13.0.0",
        }),
      },
    });

    expect(
      discovery.candidates.map((candidate) => candidate.source),
    ).toStrictEqual(["hoisted", "workspace"]);
    expect(
      discovery.candidates.map((candidate) => candidate.version),
    ).toStrictEqual(["13.1.0", "13.0.0"]);
  });

  it("keeps the whole reachable set, nearest first", async () => {
    // Every candidate is recorded, not just the winner: selecting between them is a later stage, and it cannot
    // explain a choice it was never told about.
    const { discovery } = await discover({
      files: {
        [PACKAGE_MANIFEST]: manifest(),
        [join(WORKSPACE_MODULES, "cypress", "package.json")]: JSON.stringify({
          version: "12.0.0",
        }),
      },
    });

    expect(
      discovery.candidates.map((candidate) => candidate.moduleDirectory),
    ).toStrictEqual([PROJECT_MODULES, WORKSPACE_MODULES]);
  });

  it("treats an absent package as an ordinary answer, with no diagnostic", async () => {
    const { discovery } = await discover({
      files: {
        [join(PROJECT, "package.json")]: JSON.stringify({ name: "app" }),
      },
    });

    expect(discovery.candidates).toStrictEqual([]);
    expect(discovery.layout).toBe("none");
    // Nothing is wrong here: the walk looked in the module directories it was given and found nothing. Reporting
    // that as a diagnostic would make every project without Cypress produce a warning about Cypress.
    expect(discovery.diagnostics).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* discoverCandidates — refusals                                              */
/* -------------------------------------------------------------------------- */

describe("discoverCandidates — shapes it refuses", () => {
  it("reports an unreadable manifest and skips the candidate", async () => {
    const { discovery } = await discover({
      files: { [PACKAGE_MANIFEST]: UNREADABLE },
    });

    // Skipped, not recorded with a null version: a manifest nobody could parse says nothing about which release
    // is installed, and recording it would let a caller treat "damaged" and "unversioned" as the same state.
    expect(discovery.candidates).toStrictEqual([]);
    expect(codesOf(discovery.diagnostics)).toStrictEqual([
      "CYPRESS_PACKAGE_UNREADABLE",
    ]);
    expect(discovery.diagnostics[0]).toMatchObject({
      severity: "blocking",
      evidence: [PACKAGE_MANIFEST],
    });
  });

  it("rejects a package that resolves outside the workspace", async () => {
    const { discovery } = await discover({
      realPaths: { [PACKAGE_DIR]: "/opt/vendored/cypress" },
    });

    expect(discovery.candidates).toStrictEqual([]);
    expect(codesOf(discovery.diagnostics)).toStrictEqual([
      "CYPRESS_OUTSIDE_WORKSPACE",
    ]);
    // The evidence names both the path it was reached by and the path it really is, because the difference between
    // them is the whole reason it was refused.
    expect(discovery.diagnostics[0]?.evidence).toContain(
      "/opt/vendored/cypress",
    );
  });

  it("reports a plug-and-play layout instead of claiming nothing is installed", async () => {
    // Without the marker check, a working project using a lockfile-only linker would be reported as having no
    // Cypress at all — a false statement about a project that runs.
    const { discovery } = await discover({
      files: { [join(PROJECT, ".pnp.cjs")]: "// generated\n" },
    });

    expect(discovery.candidates).toStrictEqual([]);
    expect(discovery.layout).toBe("yarn-pnp");
    expect(codesOf(discovery.diagnostics)).toStrictEqual([
      "CYPRESS_UNSUPPORTED_LAYOUT",
    ]);
  });

  it("does not consult the marker when a package was found", async () => {
    // The marker costs two stats and is only meaningful when nothing was found, so it is not looked at on the
    // ordinary path.
    const { discovery, calls } = await discover({
      files: {
        [PACKAGE_MANIFEST]: manifest(),
        [join(PROJECT, ".pnp.cjs")]: "// generated\n",
      },
    });

    expect(discovery.layout).toBe("node_modules");
    expect(calls.stat.some((path) => path.endsWith(".pnp.cjs"))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* discoverCandidates — layouts and duplicates                                */
/* -------------------------------------------------------------------------- */

describe("discoverCandidates — layouts and duplicates", () => {
  it("reports a pnpm store layout when the real path passes through one", async () => {
    const stored = join(
      PROJECT_MODULES,
      ".pnpm",
      "cypress@13.15.0",
      "node_modules",
      "cypress",
    );
    const { discovery } = await discover({
      realPaths: { [PACKAGE_DIR]: stored },
    });

    expect(discovery.layout).toBe("pnpm");
    expect(discovery.candidates[0]?.packageRoot).toBe(stored);
  });

  it("counts one physical package once, even when two module directories reach it", async () => {
    // pnpm and hoisting routinely resolve two starting points to one directory. Counting it twice would manufacture
    // an ambiguity that does not exist, and the ambiguity diagnostic would then be wrong about a healthy tree.
    const stored = join(
      PROJECT_MODULES,
      ".pnpm",
      "cypress@13.15.0",
      "node_modules",
      "cypress",
    );
    const { discovery } = await discover({
      files: {
        [PACKAGE_MANIFEST]: manifest(),
        [join(WORKSPACE_MODULES, "cypress", "package.json")]: manifest(),
      },
      realPaths: {
        [PACKAGE_DIR]: stored,
        [join(WORKSPACE_MODULES, "cypress")]: stored,
      },
    });

    expect(discovery.candidates).toHaveLength(1);
    expect(discovery.candidates[0]?.source).toBe("direct");
    expect(discovery.diagnostics).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Contract and cost                                                          */
/* -------------------------------------------------------------------------- */

describe("discoverCandidates — contract", () => {
  it("returns a frozen result with frozen parts", async () => {
    const { discovery } = await discover();

    expect(Object.isFrozen(discovery)).toBe(true);
    expect(Object.isFrozen(discovery.candidates)).toBe(true);
    expect(Object.isFrozen(discovery.candidates[0])).toBe(true);
    expect(Object.isFrozen(discovery.diagnostics)).toBe(true);
  });

  it("returns an equal value for equal input", async () => {
    const first = await discover();
    const second = await discover();

    expect(second.discovery).toStrictEqual(first.discovery);
  });

  it("reads each manifest once per discovery", async () => {
    const { calls } = await discover();

    expect(
      calls.readJson.filter((path) => path === PACKAGE_MANIFEST),
    ).toHaveLength(1);
    expect(new Set(calls.readJson).size).toBe(calls.readJson.length);
  });

  it("does not look for an executable — that is another module’s question", async () => {
    const { calls } = await discover();

    // Candidate discovery answers "which packages are here". Whether one can be launched belongs to the executable
    // resolver, and duplicating the check here would let the two disagree about the same package.
    expect(calls.stat.some((path) => path.includes(".bin"))).toBe(false);
  });
});
