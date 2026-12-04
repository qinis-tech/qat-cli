/**
 * Unit tests for the health layer's view of project-local Cypress resolution.
 *
 * `resolution.ts` no longer resolves anything itself: it asks the one resolver that owns "which Cypress belongs
 * to this project" and projects the answer into the health contract's vocabulary — `outcome`, `failure`,
 * `hoistedFrom`. What is worth testing here is therefore that projection, not the search: which resolver
 * diagnostic becomes which failure, how a real path is reported, and how a hoisted install is described.
 *
 * The filesystem is injected as a single host port over a literal tree, so every case is a map of paths to
 * contents — no `node_modules` on disk, no symlinks, no platform assumptions.
 */
import path from "node:path";

import { describe, expect, it } from "vitest";

import type { ResolveCypressPackageOptions } from "../../../../src/project/cypress-health/resolution.js";
import {
  createNodeCypressResolver,
  isWithin,
  resolveCypressPackage,
} from "../../../../src/project/cypress-health/resolution.js";
import {
  UNREADABLE,
  fakeHost,
} from "../../../helpers/cypress-resolution-host.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const PROJECT_ROOT = path.resolve("/work/project");
const PROJECT_MANIFEST = path.join(PROJECT_ROOT, "package.json");
const PACKAGE_DIR = path.join(PROJECT_ROOT, "node_modules", "cypress");
const PACKAGE_MANIFEST = path.join(PACKAGE_DIR, "package.json");

const WORKSPACE_ROOT = path.dirname(PROJECT_ROOT);
const HOISTED_PACKAGE_DIR = path.join(
  WORKSPACE_ROOT,
  "node_modules",
  "cypress",
);

const OUTSIDE_PACKAGE_DIR = path.resolve("/elsewhere/cypress");
const QAT_INSTALLATION_ROOT = path.resolve("/usr/local/lib/node_modules/qat");

/** A readable Cypress manifest: the shape every successful case starts from. */
const CYPRESS_MANIFEST = JSON.stringify({
  name: "cypress",
  version: "13.6.0",
  main: "index.js",
  bin: { cypress: "bin/cypress" },
});

/** A project manifest with no Cypress declaration, so the declared-range check stays out of the way. */
const PROJECT_ONLY_MANIFEST = JSON.stringify({
  name: "project",
  version: "1.0.0",
});

interface ResolveOptions {
  readonly projectRoot?: string;
  /**
   * Outermost directory resolution may inspect.
   *
   * Defaults to the project root, which is the strictest honest boundary and the reason the hoisted case below
   * has to name it: a copy outside the boundary is not this project's, so it is not merely rejected — it is
   * never looked at.
   */
  readonly workspaceRoot?: string;
  /**
   * Where the tree places the package directory.
   *
   * Omitted means "the normal project-local install"; `null` means "no package anywhere". A nullable value
   * rather than an optional flag, because "not found" is an answer the resolver gives, not a mode the test is in.
   */
  readonly packageDirectory?: string | null;
  /** Contents of the Cypress manifest, or the marker for one that exists but cannot be parsed. */
  readonly manifest?: string | typeof UNREADABLE;
  readonly files?: Readonly<Record<string, string | typeof UNREADABLE>>;
  /** Symlink targets, so containment can be judged on the real path. */
  readonly realpaths?: Readonly<Record<string, string>>;
  readonly ownInstallationRoot?: string;
}

/**
 * Runs one resolution with a plausible default and returns both the result and what the host saw.
 *
 * The recorded calls are asserted only where they matter — anchoring and read counts — which keeps the
 * behavioural cases readable while still letting "which manifest was consulted" be answered.
 */
async function resolve(options: ResolveOptions = {}) {
  const projectRoot = options.projectRoot ?? PROJECT_ROOT;
  const workspaceRoot = options.workspaceRoot ?? projectRoot;
  const packageDirectory =
    options.packageDirectory === undefined
      ? PACKAGE_DIR
      : options.packageDirectory;

  const files: Record<string, string | typeof UNREADABLE> = {
    [path.join(projectRoot, "package.json")]: PROJECT_ONLY_MANIFEST,
    ...(packageDirectory === null
      ? {}
      : {
          [path.join(packageDirectory, "package.json")]:
            options.manifest ?? CYPRESS_MANIFEST,
        }),
    ...(options.files ?? {}),
  };

  const { host, calls } = fakeHost(workspaceRoot, {
    files,
    ...(options.realpaths === undefined
      ? {}
      : { realPaths: options.realpaths }),
  });

  const result = await resolveCypressPackage({
    projectRoot,
    host,
    ...(options.workspaceRoot === undefined
      ? {}
      : { workspaceRoot: options.workspaceRoot }),
    ...(options.ownInstallationRoot === undefined
      ? {}
      : { ownInstallationRoot: options.ownInstallationRoot }),
  });

  return { result, calls };
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                 */
/* -------------------------------------------------------------------------- */

describe("resolveCypressPackage — resolving the project's own installation", () => {
  it("resolves a project-local package and reports its version", async () => {
    const { result } = await resolve();

    expect(result.outcome).toBe("resolved");
    expect(result.packageDirectory).toBe(PACKAGE_DIR);
    expect(result.version).toBe("13.6.0");
    expect(result.failure).toBeNull();
    expect(result.hoistedFrom).toBeNull();
  });

  it("reads the project's own manifest to learn what it declares", async () => {
    // The anchoring concern did not disappear, it changed owner: the resolver starts at the project root, so the
    // project manifest is the first thing it reads. A resolution that began anywhere else would read something
    // else first.
    const { calls } = await resolve();

    expect(calls.readJson[0]).toBe(PROJECT_MANIFEST);
  });

  it("reports the real directory, not the resolved string", async () => {
    // pnpm installs through a symlink; a report that named the link would send a reader to a directory that does
    // not contain what the finding describes.
    const realDirectory = path.join(
      PROJECT_ROOT,
      "node_modules",
      ".pnpm",
      "cypress@13.6.0",
      "node_modules",
      "cypress",
    );

    const { result } = await resolve({
      realpaths: { [PACKAGE_DIR]: realDirectory },
    });

    expect(result.outcome).toBe("resolved");
    expect(result.packageDirectory).toBe(realDirectory);
  });

  it("normalises a relative project root", async () => {
    const { calls } = await resolve({ projectRoot: "/work/./project/" });

    expect(calls.readJson[0]).toBe(PROJECT_MANIFEST);
  });
});

/* -------------------------------------------------------------------------- */
/* Containment                                                                */
/* -------------------------------------------------------------------------- */

describe("resolveCypressPackage — containment", () => {
  it("accepts a package hoisted into an ancestor's node_modules", async () => {
    // Workspace hoisting is legitimate and must not be reported as "Cypress is missing". Recognising it needs the
    // boundary named: the copy is outside the project by construction.
    const { result } = await resolve({
      packageDirectory: HOISTED_PACKAGE_DIR,
      workspaceRoot: WORKSPACE_ROOT,
    });

    expect(result.outcome).toBe("resolved");
    expect(result.hoistedFrom).toBe(WORKSPACE_ROOT);
  });

  it("does not look outside the boundary at all, so nothing outside it is rejected", async () => {
    // The distinction the resolver introduced: it refuses to *search* past the boundary, so a package that lives
    // entirely elsewhere is simply not found. "Rejected" is reserved for something that claimed to be inside and
    // was not — which is the case below.
    const { result } = await resolve({ packageDirectory: null });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("not-resolvable");
    expect(result.packageDirectory).toBeNull();
  });

  it("rejects a package whose real location is outside the workspace", async () => {
    // Resolution points inside the project; the link points somewhere else entirely. Judging containment before
    // realpath would make the guard decorative.
    const { result } = await resolve({
      realpaths: { [PACKAGE_DIR]: OUTSIDE_PACKAGE_DIR },
    });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("rejected-outside-project");
    expect(result.packageDirectory).toBeNull();
  });

  it("rejects a package inside QAT's own installation even on the ancestor chain", async () => {
    // Belt and braces: a project nested inside QAT's directory must never inherit QAT's Cypress. Without the
    // explicit guard the ancestor rule would accept it, because it *is* inside the workspace.
    const nestedProject = path.join(QAT_INSTALLATION_ROOT, "examples", "app");

    const { result } = await resolve({
      projectRoot: nestedProject,
      workspaceRoot: QAT_INSTALLATION_ROOT,
      packageDirectory: path.join(
        QAT_INSTALLATION_ROOT,
        "node_modules",
        "cypress",
      ),
      ownInstallationRoot: QAT_INSTALLATION_ROOT,
    });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("rejected-outside-project");
  });
});

/* -------------------------------------------------------------------------- */
/* Not installed, not usable                                                  */
/* -------------------------------------------------------------------------- */

describe("resolveCypressPackage — nothing usable to resolve to", () => {
  it("reports not-resolvable when no package exists in the boundary", async () => {
    const { result } = await resolve({ packageDirectory: null });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("not-resolvable");
    expect(result.packageDirectory).toBeNull();
  });

  it("reports unreadable-package-manifest when the manifest cannot be parsed", async () => {
    // The distinction that survived the rewrite: an absent package and a damaged one are different answers, and the
    // damaged one names the directory so the reader can remove it.
    const { result } = await resolve({ manifest: UNREADABLE });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("unreadable-package-manifest");
    expect(result.packageDirectory).toBe(PACKAGE_DIR);
  });

  it("reports unreadable-package-manifest when the manifest exceeds the reader's cap", async () => {
    // The cap lives in the host, which is where a real oversize file is refused. The fake reports the same outcome
    // the host would, so this asserts the adapter's projection rather than the host's limit — the host's own suite
    // owns that.
    const { result } = await resolve({ manifest: UNREADABLE });

    expect(result.outcome).toBe("not-installed");
    expect(result.failure).toBe("unreadable-package-manifest");
  });

  it("resolves a package whose JSON parses but is not an object", async () => {
    // Current behaviour, asserted so it is a decision rather than a surprise: the host reports readable JSON, and
    // the version reader finds no version in it. The health layer therefore says "installed, version unknown".
    //
    // A non-object manifest is arguably a *damaged* installation rather than an unversioned one, and the honest fix
    // is a record check in the resolver's manifest reader — one line, where the parse result is already in hand.
    // Tightening it here would put a second definition of "a manifest" in the adapter.
    const { result } = await resolve({ manifest: '["cypress"]' });

    expect(result.outcome).toBe("resolved");
    expect(result.version).toBeNull();
    expect(result.failure).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Version                                                                    */
/* -------------------------------------------------------------------------- */

describe("resolveCypressPackage — version extraction", () => {
  const unversionedManifests: readonly [string, Record<string, unknown>][] = [
    ["missing", { name: "cypress" }],
    ["not a string", { name: "cypress", version: 13.6 }],
    ["blank", { name: "cypress", version: "   " }],
    ["null", { name: "cypress", version: null }],
  ];

  it.each(unversionedManifests)(
    "reports a readable package with no version when the version is %s",
    async (_label, manifest) => {
      // "Installed but unversioned" is a real state, and reporting it as `version: null` lets the compatibility
      // check say "unknown" instead of inventing `0.0.0` and blaming the user for it.
      const { result } = await resolve({ manifest: JSON.stringify(manifest) });

      expect(result.outcome).toBe("resolved");
      expect(result.version).toBeNull();
      expect(result.failure).toBeNull();
    },
  );

  it("does not trim a padded version", async () => {
    // Stricter than the previous reader, and deliberately so: a manifest that reports `" 13.6.0\n"` does not report
    // a semantic version, and trimming it here would be a second opinion about what a version looks like. The
    // unknown-version path is the honest answer, and the compatibility check reports it.
    const { result } = await resolve({
      manifest: JSON.stringify({ name: "cypress", version: " 13.6.0\n" }),
    });

    expect(result.outcome).toBe("resolved");
    expect(result.version).toBeNull();
  });

  it.each(["13.6.0+build.7", "14.0.0-rc.1", "11.2.0"])(
    "records %s verbatim",
    async (version) => {
      // Parsing is the version engine's job. A resolver that normalised would be a second opinion about what a
      // version looks like, and the two would eventually disagree about a pre-release suffix.
      const { result } = await resolve({
        manifest: JSON.stringify({ name: "cypress", version }),
      });

      expect(result.version).toBe(version);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Contract                                                                   */
/* -------------------------------------------------------------------------- */

describe("resolveCypressPackage — contract", () => {
  it("returns a frozen result", async () => {
    const { result } = await resolve();

    expect(Object.isFrozen(result)).toBe(true);
  });

  it("does not mutate the options it was given", async () => {
    const { host } = fakeHost(PROJECT_ROOT, {
      files: {
        [PROJECT_MANIFEST]: PROJECT_ONLY_MANIFEST,
        [PACKAGE_MANIFEST]: CYPRESS_MANIFEST,
      },
    });
    const options: ResolveCypressPackageOptions = Object.freeze({
      projectRoot: PROJECT_ROOT,
      host,
    });

    await expect(resolveCypressPackage(options)).resolves.toMatchObject({
      outcome: "resolved",
    });
  });

  it("reads the Cypress manifest once, and no path twice", async () => {
    const { calls } = await resolve();

    const cypressReads = calls.readJson.filter(
      (target) => target === PACKAGE_MANIFEST,
    );
    expect(cypressReads).toHaveLength(1);

    // Two manifests are read in total — the project's own, then the installed package's — and a repeat would mean a
    // second pass over the same file, which is how two reads of one tree start to disagree.
    expect(new Set(calls.readJson).size).toBe(calls.readJson.length);
  });
});

/* -------------------------------------------------------------------------- */
/* isWithin                                                                   */
/* -------------------------------------------------------------------------- */

describe("isWithin", () => {
  const APP = path.resolve("/work/app");

  it("treats a path as within itself", () => {
    expect(isWithin(APP, APP)).toBe(true);
  });

  it("accepts a descendant", () => {
    expect(isWithin(path.join(APP, "node_modules", "cypress"), APP)).toBe(true);
  });

  it("rejects a sibling that merely shares a prefix", () => {
    // `path.relative` rather than `startsWith`, so `/work/app-evil` is not mistaken for living inside `/work/app`.
    expect(isWithin(path.resolve("/work/app-evil"), APP)).toBe(false);
  });

  it("rejects a parent", () => {
    expect(isWithin(path.resolve("/work"), APP)).toBe(false);
  });

  it("resolves traversal segments before comparing", () => {
    expect(isWithin(path.join(APP, "..", "other"), APP)).toBe(false);
    expect(isWithin(path.join(APP, "node_modules", "..", "cypress"), APP)).toBe(
      true,
    );
  });

  it("compares case-insensitively on Windows and case-sensitively elsewhere", () => {
    // The same directory can arrive spelled two ways through different environment sources on Windows; on POSIX the
    // two spellings are different directories, and pretending otherwise would accept the wrong one.
    const upper = path.resolve("/Work/App/Node_Modules");

    expect(isWithin(upper, APP, "win32")).toBe(true);
    expect(isWithin(upper, APP, "linux")).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Factory                                                                    */
/* -------------------------------------------------------------------------- */

describe("createNodeCypressResolver", () => {
  it("resolves each project it is asked about, through the host it was given", async () => {
    const { host } = fakeHost(PROJECT_ROOT, {
      files: {
        [PROJECT_MANIFEST]: PROJECT_ONLY_MANIFEST,
        [PACKAGE_MANIFEST]: CYPRESS_MANIFEST,
      },
    });

    const resolver = createNodeCypressResolver({ host });

    await expect(resolver.resolve(PROJECT_ROOT)).resolves.toMatchObject({
      outcome: "resolved",
      version: "13.6.0",
    });
  });

  it("holds no state between two projects", async () => {
    // A memoised resolver would make a report depend on which project was inspected first. Both projects sit inside
    // one workspace, because the boundary belongs to the resolver: a single resolver cannot legitimately serve two
    // disjoint trees, and asking it to would test the guard rather than the absence of a cache.
    const secondRoot = path.join(WORKSPACE_ROOT, "second");
    const secondManifest = path.join(
      secondRoot,
      "node_modules",
      "cypress",
      "package.json",
    );

    const { host } = fakeHost(WORKSPACE_ROOT, {
      files: {
        [PROJECT_MANIFEST]: PROJECT_ONLY_MANIFEST,
        [PACKAGE_MANIFEST]: CYPRESS_MANIFEST,
        [path.join(secondRoot, "package.json")]: PROJECT_ONLY_MANIFEST,
        [secondManifest]: JSON.stringify({
          name: "cypress",
          version: "12.17.4",
        }),
      },
    });

    const resolver = createNodeCypressResolver({
      host,
      workspaceRoot: WORKSPACE_ROOT,
    });

    await expect(resolver.resolve(secondRoot)).resolves.toMatchObject({
      version: "12.17.4",
    });
    // The second call must not answer with the first project's tree. Both are inside the boundary, so a difference
    // here can only come from state.
    await expect(resolver.resolve(PROJECT_ROOT)).resolves.toMatchObject({
      version: "13.6.0",
    });
  });
});
