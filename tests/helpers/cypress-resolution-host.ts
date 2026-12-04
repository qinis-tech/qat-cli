/**
 * A Cypress resolution host backed by a literal tree.
 *
 * The resolver was built so that a whole scenario is data: a set of paths, a set of
 * manifests, a set of symlinks. This helper makes that data easy to write, so a test states
 * a *project shape* rather than building a temporary directory and hoping it can be removed
 * again.
 *
 * Four properties are deliberate:
 *
 *  - **Nothing touches disk.** A suite that resolves two hundred scenarios runs in
 *    milliseconds, and on a machine with no Cypress installed at all.
 *  - **Every call is recorded.** The interesting non-functional claim about this resolver is
 *    what it does *not* do — no PATH lookup when a local package exists, no `realpath` for a
 *    path it never reaches — and a spy is the only way to assert an absence.
 *  - **Comparison delegates to the shipped engine.** `satisfiesRange` calls the same version
 *    engine the resolver is given in production, so a test that says `^14` is exercising real
 *    range logic rather than a test-only approximation of it.
 *  - **Content is parsed, exactly as the real host parses it.** A string in `files` is bytes on
 *    disk, not a JSON value: the fake parses it and reports `unreadable` when the parse fails.
 *    Skipping that step makes every manifest arrive at the version reader as a string, so every
 *    package reports an unknown version — and a suite full of `null` versions still passes,
 *    because it agrees with itself.
 */
import { join, normalize } from "node:path";

import {
  cypressRuntimeRequirement,
  evaluateVersionRequirement,
  isSatisfied,
} from "../../src/core/compatibility/index.js";
import type {
  CypressCompatibilityPolicy,
  CypressHostStat,
  CypressJsonRead,
  CypressResolution,
  CypressResolutionHost,
} from "../../src/project/cypress-resolution/index.js";

/**
 * A value a manifest can hold.
 *
 * A recursive JSON type rather than `unknown`, because `unknown` absorbs every other member
 * of a union — which would have made the `UNREADABLE` marker unrepresentable and the whole
 * tree untyped in one line.
 */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/**
 * Marks a manifest that exists but cannot be parsed.
 *
 * A symbol rather than a magic string, because a package manifest may legitimately contain
 * any string and a sentinel that could collide with real content is a test that passes for
 * the wrong reason.
 */
export const UNREADABLE: unique symbol = Symbol("unreadable-manifest");

/** One entry of `files`: JSON content, or the marker for content that cannot be read. */
export type FakeManifest = JsonValue | typeof UNREADABLE;

export interface FakeTree {
  /**
   * Absolute path → file content, the unreadable marker, or an already-parsed JSON value.
   *
   * A **string is content**, and is parsed the way the real host parses it — passed through
   * `JSON.parse`, with a parse failure reported as `unreadable`. Anything else is taken as an
   * already-parsed value, which keeps a test that only cares about shape from writing
   * `JSON.stringify` around a literal.
   *
   * A file whose content is a bare JSON string (`"cypress"`) is therefore written `'"cypress"'`,
   * which is what would be on disk. That is not a limitation but the point: the fake models a
   * file, not a value.
   */
  readonly files?: Readonly<Record<string, FakeManifest>>;
  /** Absolute paths that exist as directories. */
  readonly directories?: readonly string[];
  /** Absolute paths that exist as files the current user may execute. */
  readonly executables?: readonly string[];
  /** Absolute path → the path it really is. Every key here is reported as a symlink. */
  readonly realPaths?: Readonly<Record<string, string>>;
  /** Bare executable name → absolute path, for `findOnPath`. */
  readonly onPath?: Readonly<Record<string, string>>;
}

export interface FakeHostCalls {
  readonly readJson: string[];
  readonly stat: string[];
  readonly realPath: string[];
  readonly findOnPath: string[];
}

/** Joins path segments, so expectations stay platform-correct without string literals. */
export function at(...segments: readonly string[]): string {
  return join(...segments);
}

function key(path: string): string {
  return normalize(path);
}

/** Parses file content the way the real host does, mapping a failure onto the read result. */
function parseContent(content: string): CypressJsonRead {
  try {
    return { status: "ok", value: JSON.parse(content) as JsonValue };
  } catch {
    // Malformed content is an unreadable file. Reporting `ok` with the raw string would make the
    // version reader the thing that discovers the file was never JSON, which is a different
    // module's question.
    return { status: "unreadable" };
  }
}

/**
 * Builds a host over a literal tree.
 *
 * `platform` is a parameter rather than the ambient value for the reason the resolver's own
 * containment check accepts one: the Windows branch of a case-insensitive comparison and the
 * Windows branch of shim resolution are otherwise only testable on Windows.
 *
 * Nothing is `async`: none of these operations awaits anything, and a method that returns a
 * resolved promise says so more accurately than a method that is declared asynchronous and
 * has nothing to wait for.
 */
export function fakeHost(
  workspaceRoot: string,
  tree: FakeTree = {},
  platform: NodeJS.Platform = "linux",
): { readonly host: CypressResolutionHost; readonly calls: FakeHostCalls } {
  const files = new Map<string, FakeManifest>(
    Object.entries(tree.files ?? {}).map(
      ([path, value]): [string, FakeManifest] => [key(path), value],
    ),
  );
  const directories = new Set((tree.directories ?? []).map(key));
  const executables = new Set((tree.executables ?? []).map(key));
  const realPaths = new Map<string, string>(
    Object.entries(tree.realPaths ?? {}).map(
      ([path, target]): [string, string] => [key(path), target],
    ),
  );
  const pathEntries = new Map<string, string>(
    Object.entries(tree.onPath ?? {}),
  );

  const calls: FakeHostCalls = {
    readJson: [],
    stat: [],
    realPath: [],
    findOnPath: [],
  };

  const host: CypressResolutionHost = {
    platform,
    workspaceRoot,

    readJson(path): Promise<CypressJsonRead> {
      calls.readJson.push(path);
      const entry = files.get(key(path));
      if (entry === undefined) return Promise.resolve({ status: "missing" });
      // Identity comparison: a parser is not involved, so "unreadable" must be stated rather
      // than imitated with content that happens to be bad JSON.
      if (entry === UNREADABLE)
        return Promise.resolve({ status: "unreadable" });

      // A string is what is on disk. Parsing here rather than leaving it to the reader is what
      // makes the fake agree with the real host about the *shape* of a read result — and it is
      // what stops a manifest arriving at the version reader as a string.
      if (typeof entry === "string")
        return Promise.resolve(parseContent(entry));

      return Promise.resolve({ status: "ok", value: entry });
    },

    stat(path): Promise<CypressHostStat | null> {
      calls.stat.push(path);
      const normalised = key(path);
      if (executables.has(normalised))
        return Promise.resolve({ kind: "file", executable: true });
      if (directories.has(normalised))
        return Promise.resolve({ kind: "directory", executable: false });
      if (files.has(normalised))
        return Promise.resolve({ kind: "file", executable: false });
      if (realPaths.has(normalised))
        return Promise.resolve({ kind: "symlink", executable: false });
      return Promise.resolve(null);
    },

    realPath(path): Promise<string | null> {
      calls.realPath.push(path);
      // A path with no recorded target resolves to itself, which is what a real filesystem
      // does for anything that is not a link.
      return Promise.resolve(realPaths.get(key(path)) ?? path);
    },

    findOnPath(executable): Promise<string | null> {
      calls.findOnPath.push(executable);
      return Promise.resolve(pathEntries.get(executable) ?? null);
    },
  };

  return { host, calls: Object.freeze(calls) };
}

/**
 * Whether a version satisfies a range, using the engine the resolver is given in production.
 *
 * Deliberately not a test-only comparison: a resolution test that asserts "13.7 satisfies
 * ^13" should fail if the shipped range logic changes its mind, because that is the code the
 * product runs.
 */
export function satisfiesRange(version: string, range: string): boolean {
  const requirement = cypressRuntimeRequirement(range);
  return (
    requirement !== undefined &&
    isSatisfied(evaluateVersionRequirement(requirement, version))
  );
}

/**
 * A compatibility window, expressed as the policy the resolver takes.
 *
 * The window is stated as two bounds because that is how a support claim is discussed, and
 * the predicate is built from them through the real engine so the inclusive lower and
 * exclusive upper bound cannot drift from the sentence describing them.
 */
export function compatibilityWindow(
  minimum: string,
  maximumExclusive: string,
): CypressCompatibilityPolicy {
  return Object.freeze({
    minimum,
    maximumExclusive,
    isSupported: (version: string) =>
      satisfiesRange(version, `>=${minimum} <${maximumExclusive}`),
  });
}

/**
 * A healthy project tree: a manifest declaring Cypress, the package installed, and a
 * runnable shim.
 *
 * The common case, in one call, so a test that is about ambiguity or containment does not
 * spend fifteen lines establishing that a normal project works.
 */
export function projectTree(input: {
  readonly root: string;
  readonly version: string;
  readonly range?: string;
  readonly declareIn?: "dependencies" | "devDependencies" | "peerDependencies";
  readonly files?: Readonly<Record<string, FakeManifest>>;
  readonly executables?: readonly string[];
  readonly directories?: readonly string[];
  readonly realPaths?: Readonly<Record<string, string>>;
}): FakeTree {
  const { root, version } = input;
  const field = input.declareIn ?? "devDependencies";
  const nodeModules = at(root, "node_modules");

  // Typed as an open record so the declaration field can be computed. Written inline, a
  // computed key over a union of literal names produces a mapped type with optional members,
  // which an index-signature type need not accept.
  const manifest: Record<string, JsonValue> =
    input.range === undefined
      ? { name: "app" }
      : { name: "app", [field]: { cypress: input.range } };

  return {
    files: {
      [at(root, "package.json")]: manifest,
      [at(nodeModules, "cypress", "package.json")]: {
        name: "cypress",
        version,
      },
      ...(input.files ?? {}),
    },
    executables: [
      at(nodeModules, ".bin", "cypress"),
      ...(input.executables ?? []),
    ],
    directories: [
      nodeModules,
      at(nodeModules, "cypress"),
      ...(input.directories ?? []),
    ],
    ...(input.realPaths === undefined ? {} : { realPaths: input.realPaths }),
  };
}

/** Diagnostic codes from a resolution, in the order they were produced. */
export function codesOf(resolution: CypressResolution): readonly string[] {
  return resolution.diagnostics.map((diagnostic) => diagnostic.code);
}

/** Blocking codes only — the ones a caller would actually act on. */
export function blockingCodesOf(
  resolution: CypressResolution,
): readonly string[] {
  return resolution.diagnostics
    .filter((diagnostic) => diagnostic.severity === "blocking")
    .map((diagnostic) => diagnostic.code);
}
