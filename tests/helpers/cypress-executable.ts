/**
 * Shared fixtures for the executable-resolution suite.
 *
 * Every test in `tests/unit/project/cypress-executable` and the contract suite needs the
 * same four things: a literal filesystem that answers the widened resolution host, a
 * resolved package to point at, an already-validated entry point for the strategy tests,
 * and a node runtime probe. Building them inline makes each test long enough that the
 * assertion gets lost, and makes the fourth test's fake subtly different from the first's.
 *
 * Two properties are worth preserving in anything added here:
 *
 *   1. **No real disk.** Every scenario is a literal tree, so a test runs in microseconds
 *      and a failure names the case rather than "something under /tmp".
 *   2. **Recorded calls.** The host remembers what it was asked. That is the only way to
 *      assert the things that must *not* happen — that a global Cypress is never looked
 *      up when a local copy exists, that a strategy does not stat a path it decided
 *      against — and those assertions are where most of this task's value lives.
 *
 * The host methods are synchronous inside and return resolved promises. That is not
 * laziness: the real host does I/O, so the port is asynchronous, but a fixture that
 * awaited nothing would be an `async` function with no `await` — a claim that it does
 * asynchronous work, which is the one thing a literal tree does not do.
 *
 * Import paths go to the modules rather than to `src/project/index.ts`: the executable
 * resolver is not yet re-exported from that barrel, and a helper that depends on the
 * barrel would break the day it is. If it is added there later, these imports can
 * collapse with no change to the fixtures below.
 */
import { posix } from "node:path";

import {
  DEFAULT_LAUNCH_POLICY,
  type CypressEntryValidation,
  type CypressExecutableDiagnostic,
  type CypressLaunchPolicy,
} from "~/project/cypress-executable/contracts.js";
import type { NodeRuntimeProbe } from "~/project/cypress-executable/runtime.js";
import type {
  CypressShimFacts,
  StrategyInput,
} from "~/project/cypress-executable/strategy.js";
import type {
  CypressPackageCandidate,
  CypressResolution,
} from "~/project/cypress-resolution/contracts.js";
import type {
  CypressHostStat,
  CypressJsonRead,
  CypressResolutionHost,
} from "~/project/cypress-resolution/host.js";

/* -------------------------------------------------------------------------- */
/* Paths                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Canonicalises a path for key comparison.
 *
 * Two normalisations, for two different reasons. Backslashes become forward slashes because
 * the code under test builds paths with the host platform's separators. A trailing separator
 * is stripped because `posix.normalize` preserves it — `/work/app/` and `/work/app` are one
 * directory, and a fixture keyed by the first must match a lookup of the second.
 *
 * The filesystem root keeps its slash: `posix.normalize("/")` is `"/"`, and a workspace can
 * legitimately be a root.
 */
export function normalisePath(value: string): string {
  const normalised = posix.normalize(value.replaceAll("\\", "/"));

  return normalised.length > 1 && normalised.endsWith("/")
    ? normalised.slice(0, -1)
    : normalised;
}

/** The default project the fixtures describe: a package inside an approved workspace. */
export const PROJECT_ROOT = "/work/app";
export const WORKSPACE_ROOT = "/work";

/* -------------------------------------------------------------------------- */
/* A literal filesystem                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The tree a fake host answers from.
 *
 * Deliberately small: four collections, each with one meaning. Content is a string
 * because `readHead` needs bytes, and a size derived from that string cannot disagree with
 * the text a test wrote — which is exactly the class of bug a hand-written `size` field
 * introduces.
 */
export interface FakeTree {
  /** File contents by absolute path. Size is derived from the content. */
  readonly files?: Readonly<Record<string, string>>;
  readonly directories?: readonly string[];
  /** Linked paths mapped to their targets, so `realPath` has a real answer. */
  readonly symlinks?: Readonly<Record<string, string>>;
  /** Paths whose execute bit is clear. Everything else in `files` is executable. */
  readonly nonExecutable?: readonly string[];
  /** Paths that exist but cannot be read, so `readHead` and `readJson` can fail. */
  readonly unreadable?: readonly string[];
  /** What `findOnPath` answers, keyed by the requested executable name. */
  readonly onPath?: Readonly<Record<string, string>>;
}

/** Serialises a manifest for a `files` entry, without the whitespace a reader would add. */
export function json(value: unknown): string {
  return JSON.stringify(value);
}

export interface RecordingHost {
  readonly host: CypressResolutionHost;
  readonly calls: {
    readonly readJson: string[];
    readonly stat: string[];
    readonly realPath: string[];
    readonly readHead: string[];
    readonly findOnPath: string[];
  };
}

/**
 * Builds a host that answers from a literal tree and records every question.
 *
 * The lookups are normalised through `normalisePath` for one reason: the modules under test
 * join paths with the *host platform's* separators, so a Windows run would otherwise look
 * up `\\work\\app\\node_modules\\cypress` in a tree keyed with forward slashes and find
 * nothing. Absorbing that here keeps the fixtures readable and the tests OS-independent —
 * which matters because CI runs the full matrix.
 *
 * Fidelity details that exist because the real host has them: a symlink reports the length
 * of its target string as its size, a directory reports zero, and `readHead` follows one
 * hop so a link to a real file returns that file's content.
 */
export function recordingHost(
  tree: FakeTree,
  options: {
    readonly workspaceRoot?: string;
    readonly platform?: NodeJS.Platform;
  } = {},
): RecordingHost {
  const workspaceRoot = options.workspaceRoot ?? WORKSPACE_ROOT;
  const platform = options.platform ?? "linux";

  const calls = {
    readJson: [] as string[],
    stat: [] as string[],
    realPath: [] as string[],
    readHead: [] as string[],
    findOnPath: [] as string[],
  };

  const files = tree.files ?? {};
  const directories = tree.directories ?? [];
  const symlinks = tree.symlinks ?? {};
  const nonExecutable = tree.nonExecutable ?? [];
  const unreadable = tree.unreadable ?? [];

  const isUnreadable = (path: string): boolean =>
    unreadable.some((entry) => normalisePath(entry) === normalisePath(path));

  const isNonExecutable = (key: string): boolean =>
    nonExecutable.some((entry) => normalisePath(entry) === key);

  /** One hop of link resolution, which is all a fixture ever needs. */
  const resolveOneHop = (path: string): string => {
    const key = normalisePath(path);
    return symlinks[path] ?? symlinks[key] ?? path;
  };

  const lookupFile = (path: string): string | null => {
    const key = normalisePath(path);

    const direct = files[path] ?? files[key];
    if (direct !== undefined) return direct;

    const target = symlinks[path] ?? symlinks[key];
    if (target === undefined) return null;

    return files[target] ?? files[normalisePath(target)] ?? null;
  };

  const host: CypressResolutionHost = {
    platform,
    workspaceRoot,

    readJson(path): Promise<CypressJsonRead> {
      calls.readJson.push(normalisePath(path));

      if (isUnreadable(path)) return Promise.resolve({ status: "unreadable" });

      const content = lookupFile(path);
      if (content === null) return Promise.resolve({ status: "missing" });

      try {
        return Promise.resolve({
          status: "ok",
          value: JSON.parse(content) as unknown,
        });
      } catch {
        // A manifest that exists but is not JSON is unreadable, not missing: the remedy is a
        // reinstall, not "you never installed this".
        return Promise.resolve({ status: "unreadable" });
      }
    },

    stat(path): Promise<CypressHostStat | null> {
      calls.stat.push(normalisePath(path));
      const key = normalisePath(path);

      const linkTarget = symlinks[path] ?? symlinks[key];
      if (linkTarget !== undefined) {
        return Promise.resolve({
          kind: "symlink",
          executable: !isNonExecutable(key),
          // A link's own size is the length of the string it points at, never the size of
          // what it points at — the distinction the validator depends on.
          size: linkTarget.length,
        });
      }

      if (directories.some((entry) => normalisePath(entry) === key)) {
        return Promise.resolve({
          kind: "directory",
          executable: false,
          size: 0,
        });
      }

      const content = files[path] ?? files[key];
      if (content === undefined) return Promise.resolve(null);

      return Promise.resolve({
        kind: "file",
        executable: !isNonExecutable(key),
        size: new TextEncoder().encode(content).length,
      });
    },

    realPath(path): Promise<string> {
      calls.realPath.push(normalisePath(path));
      const key = normalisePath(path);
      return Promise.resolve(symlinks[path] ?? symlinks[key] ?? path);
    },

    readHead(path, maxBytes): Promise<string | null> {
      calls.readHead.push(normalisePath(path));

      if (isUnreadable(path)) return Promise.resolve(null);

      const content = lookupFile(resolveOneHop(path));
      if (content === null) return Promise.resolve(null);

      // Slicing by code units, which equals bytes for the ASCII fixtures in this suite.
      // A fixture with multi-byte characters would need a byte-accurate slice; none is,
      // and pretending otherwise would add machinery no test exercises.
      return Promise.resolve(content.slice(0, maxBytes));
    },

    findOnPath(executable): Promise<string | null> {
      calls.findOnPath.push(executable);
      return Promise.resolve(tree.onPath?.[executable] ?? null);
    },
  };

  return { host, calls };
}

/* -------------------------------------------------------------------------- */
/* A resolved package                                                         */
/* -------------------------------------------------------------------------- */

/** The four paths one resolved package implies, so tests never re-derive them. */
export interface FakeProject {
  readonly root: string;
  readonly moduleDirectory: string;
  readonly packageRoot: string;
  readonly manifestPath: string;
}

export function fakeProject(root: string = PROJECT_ROOT): FakeProject {
  const moduleDirectory = `${root}/node_modules`;
  const packageRoot = `${moduleDirectory}/cypress`;

  return {
    root,
    moduleDirectory,
    packageRoot,
    manifestPath: `${packageRoot}/package.json`,
  };
}

/** Builds a candidate for a project, with the fields the executable resolver reads. */
export function candidate(
  overrides: Partial<CypressPackageCandidate> = {},
): CypressPackageCandidate {
  const project = fakeProject();

  return {
    packageRoot: project.packageRoot,
    manifestPath: project.manifestPath,
    version: "14.2.0",
    source: "direct",
    moduleDirectory: project.moduleDirectory,
    satisfiesDeclaredRange: true,
    binEntry: "./bin/cypress",
    ...overrides,
  };
}

/**
 * Builds a resolution whose `selected` candidate is set.
 *
 * `resolveCypressExecutable` returns immediately when nothing was selected — package
 * resolution already explained why — so every executable scenario needs a positive one to
 * start from. `executable` and `executableIsExecutable` stay at their unresolved defaults:
 * they are what these tests are *producing*.
 */
export function resolution(
  overrides: Partial<CypressResolution> = {},
): CypressResolution {
  const project = fakeProject();
  const selected = candidate();

  return {
    detected: true,
    layout: "node_modules",
    projectRoot: project.root,
    workspaceRoot: WORKSPACE_ROOT,
    declaredRange: "^14.0.0",
    declaredRangeField: "devDependencies",
    manifestReadable: true,
    selected,
    candidates: [selected],
    executable: null,
    executableIsExecutable: false,
    diagnostics: [],
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Inputs for the later stages                                                */
/* -------------------------------------------------------------------------- */

/** A validated entry point, with nothing blocking — the starting point for strategy tests. */
export function entryValidation(
  overrides: Partial<CypressEntryValidation> = {},
): CypressEntryValidation {
  return {
    path: `${fakeProject().packageRoot}/bin/cypress`,
    sizeBytes: 1024,
    kind: "javascript",
    shebang: "#!/usr/bin/env node",
    diagnostics: [],
    ...overrides,
  };
}

/** The running interpreter, as the adapter would see it under a normal `node` invocation. */
export function nodeProbe(
  overrides: Partial<NodeRuntimeProbe> = {},
): NodeRuntimeProbe {
  return {
    execPath: "/usr/local/bin/node",
    releaseName: "node",
    version: "v22.0.0",
    isElectron: false,
    ...overrides,
  };
}

/** The shim facts `entry.ts` would have discovered for a healthy install. */
export function shimFacts(
  overrides: Partial<CypressShimFacts> = {},
): CypressShimFacts {
  return {
    path: `${fakeProject().moduleDirectory}/.bin/cypress`,
    requiresShell: false,
    isExecutable: true,
    ...overrides,
  };
}

/**
 * Everything strategy selection is allowed to look at, in its happy configuration.
 *
 * Overriding one field is the whole point: a test that wants "no interpreter available"
 * passes `{ runtime: null }` and nothing else changes, so the assertion is about the
 * runtime rather than about the fixture.
 */
export function strategyInput(
  overrides: Partial<StrategyInput> = {},
): StrategyInput {
  return {
    platform: "linux",
    policy: DEFAULT_LAUNCH_POLICY,
    entry: entryValidation(),
    runtime: {
      path: "/usr/local/bin/node",
      version: "v22.0.0",
      source: "running-process",
    },
    shim: shimFacts(),
    workingDirectory: PROJECT_ROOT,
    ...overrides,
  };
}

/** The permissive policy, named so a test never restates the object. */
export const PERMISSIVE_POLICY: CypressLaunchPolicy = Object.freeze({
  globalFallback: "never",
  allowShimExecution: true,
});

/* -------------------------------------------------------------------------- */
/* A healthy tree                                                             */
/* -------------------------------------------------------------------------- */

/**
 * A project whose executable is resolvable in one line.
 *
 * Four artefacts, because four facts decide the outcome: the manifest that declares the
 * entry, the installed package, the shim the package manager wrote, and the entry itself
 * with a shebang `validateEntry` can recognise. Tests that want a broken installation
 * override one key — or omit it — rather than building a tree from nothing.
 */
export function healthyTree(root: string = PROJECT_ROOT): FakeTree {
  const project = fakeProject(root);
  const entryPath = `${project.packageRoot}/bin/cypress`;
  const shimPath = `${project.moduleDirectory}/.bin/cypress`;

  return {
    files: {
      [`${project.root}/package.json`]: json({
        name: "app",
        devDependencies: { cypress: "^14.0.0" },
      }),
      [project.manifestPath]: json({
        name: "cypress",
        version: "14.2.0",
        bin: { cypress: "./bin/cypress" },
      }),
      [entryPath]: "#!/usr/bin/env node\nrequire('cypress/cli');\n",
    },
    directories: [project.moduleDirectory, project.packageRoot],
    symlinks: { [shimPath]: entryPath },
    onPath: {},
  };
}

/* -------------------------------------------------------------------------- */
/* Assertions                                                                 */
/* -------------------------------------------------------------------------- */

/** Diagnostic codes in the order they were produced — the shape most assertions want. */
export function codes(
  diagnostics: readonly CypressExecutableDiagnostic[],
): readonly string[] {
  return diagnostics.map((diagnostic) => diagnostic.code);
}

/** Blocking codes only, for asserting that an advisory did not become fatal. */
export function blockingCodes(
  diagnostics: readonly CypressExecutableDiagnostic[],
): readonly string[] {
  return diagnostics
    .filter((diagnostic) => diagnostic.severity === "blocking")
    .map((diagnostic) => diagnostic.code);
}
