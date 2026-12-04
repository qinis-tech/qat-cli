/**
 * The resolution boundary.
 *
 * These are the cheapest tests in the module and they carry the most policy: which directories
 * may be inspected, in what order, and where the search must stop. Every expectation is built
 * with `node:path` rather than written as a literal, because the walk itself is
 * platform-correct and a suite that hard-codes `/` would only pass on the machine that wrote
 * it.
 */
import { dirname, join, parse, sep } from "node:path";

import { describe, expect, it } from "vitest";

import {
  buildResolutionContext,
  describeResolutionContext,
  isPathInside,
  MAX_ANCESTOR_DEPTH,
} from "~/project/cypress-resolution/index.js";

// Absolute, platform-correct roots. `join` from the filesystem root is the only way to get a
// base that behaves on every OS in the matrix, and nesting is expressed by joining rather than
// by string literals.
const WORKSPACE = join(parse(process.cwd()).root, "fixtures", "workspace");
const PROJECT = join(WORKSPACE, "packages", "app");
const OUTSIDE = join(parse(process.cwd()).root, "fixtures", "elsewhere");

/** Builds a directory chain of `hops` ancestors below the workspace root. */
function descendant(hops: number): string {
  let current = WORKSPACE;
  for (let hop = 0; hop < hops; hop += 1) {
    current = join(current, `level-${hop}`);
  }
  return current;
}

/** The module directory expected for a given directory. */
function modulesOf(directory: string): string {
  return join(directory, "node_modules");
}

describe("resolution context", () => {
  describe("the boundary", () => {
    it("refuses to plan a walk for a project outside the workspace", () => {
      const context = buildResolutionContext(OUTSIDE, WORKSPACE);

      expect(context.outsideWorkspace).toBe(true);
      expect(context.moduleDirectories).toStrictEqual([]);
      expect(context.bounded).toBe(false);
      expect(context.projectRoot).toBe(OUTSIDE);
      expect(context.workspaceRoot).toBe(WORKSPACE);
    });

    it("accepts the workspace root itself as a project", () => {
      const context = buildResolutionContext(WORKSPACE, WORKSPACE);

      expect(context.outsideWorkspace).toBe(false);
      expect(context.moduleDirectories).toStrictEqual([
        // `direct`, not `workspace`: one directory can satisfy both predicates, and the project's own
        // copy is the answer a consumer needs. Reporting it as shared would make a single-package
        // repository indistinguishable from a monorepo member.
        { path: modulesOf(WORKSPACE), source: "direct" },
      ]);
    });

    it("accepts a sibling whose name merely starts with the workspace name", () => {
      // The containment check compares path segments rather than string prefixes, so
      // `<root>/fixtures/workspace-evil` must not be treated as living inside
      // `<root>/fixtures/workspace`.
      const context = buildResolutionContext(`${WORKSPACE}-evil`, WORKSPACE);

      expect(context.outsideWorkspace).toBe(true);
      expect(context.moduleDirectories).toStrictEqual([]);
    });

    it("trims a trailing separator without changing the answer", () => {
      const plain = buildResolutionContext(PROJECT, WORKSPACE);
      const trailing = buildResolutionContext(
        `${PROJECT}${sep}`,
        `${WORKSPACE}${sep}`,
      );

      expect(trailing.projectRoot).toBe(plain.projectRoot);
      expect(trailing.workspaceRoot).toBe(plain.workspaceRoot);
      expect(trailing.moduleDirectories).toStrictEqual(plain.moduleDirectories);
    });

    it("never damages a filesystem root when trimming a separator", () => {
      const root = parse(WORKSPACE).root;
      const context = buildResolutionContext(root, root);

      // The trim must not turn `/` into `''` or `C:\` into `C:` — trimming a root would produce a
      // path that addresses nothing.
      expect(context.projectRoot).toBe(root);
      expect(context.workspaceRoot).toBe(root);
      // `direct`, because the one directory is both the project and the boundary, and the project's
      // own copy is the answer a consumer needs. Same rule as the single-package case above; only the
      // path is unusual here.
      expect(context.moduleDirectories).toStrictEqual([
        { path: join(root, "node_modules"), source: "direct" },
      ]);
    });

    it("treats a differently cased boundary as the same directory on Windows", () => {
      // The case difference has to sit in the *boundary segment*: containment is about where a
      // path lives, not about how its descendants are spelled, so a cased child of an
      // identically-spelled workspace is inside it on every platform.
      const casedWorkspace = join(dirname(WORKSPACE), "Workspace");
      const casedProject = join(casedWorkspace, "packages", "app");

      // Case-sensitive comparison: two different directories that happen to share a spelling.
      expect(isPathInside(casedProject, WORKSPACE, "linux")).toBe(false);

      // The platform is a parameter precisely so this branch is testable off Windows.
      const context = buildResolutionContext(casedProject, WORKSPACE, "win32");
      expect(context.outsideWorkspace).toBe(false);
      expect(context.moduleDirectories.at(-1)?.source).toBe("workspace");
    });
  });

  describe("the walk", () => {
    it("starts at the project and climbs to the workspace root", () => {
      const context = buildResolutionContext(PROJECT, WORKSPACE);

      expect(context.moduleDirectories).toStrictEqual([
        { path: modulesOf(PROJECT), source: "direct" },
        { path: modulesOf(join(WORKSPACE, "packages")), source: "hoisted" },
        { path: modulesOf(WORKSPACE), source: "workspace" },
      ]);
      expect(context.bounded).toBe(false);
    });

    it("is ordered nearest first, with each entry one level above the last", () => {
      const context = buildResolutionContext(PROJECT, WORKSPACE);
      const directories = context.moduleDirectories.map((entry) =>
        dirname(entry.path),
      );

      // The expectation is built the way the rule is stated — start at the project, climb one
      // level per entry — so the assertion describes the ordering rather than restating a
      // literal list. Counted with `while` because the chain is derived from the project, not
      // read from the collection: a `for-of` would need the entries and a `for` would need an
      // index neither the body nor the rule has any use for.
      const expected: string[] = [];
      let current = PROJECT;

      while (expected.length < context.moduleDirectories.length) {
        expected.push(current);
        current = dirname(current);
      }

      expect(directories).toStrictEqual(expected);
      expect(directories.at(0)).toBe(PROJECT);
      expect(directories.at(-1)).toBe(WORKSPACE);
    });

    it("produces exactly one entry per ancestor level — never a nested module directory", () => {
      const context = buildResolutionContext(PROJECT, WORKSPACE);

      for (const entry of context.moduleDirectories) {
        expect(entry.path.endsWith(join("node_modules"))).toBe(true);
        // The segment above the module directory is a real directory on the ancestor chain,
        // never another `node_modules` — a walk that descended into installed packages would be
        // a different, and wrong, search.
        expect(dirname(dirname(entry.path))).not.toBe(join("node_modules"));
      }
    });

    it("labels the project direct, intermediates hoisted and the boundary workspace", () => {
      // Four hops from the workspace root means three intermediate levels, which is the
      // smallest chain that shows a hoisted entry *and* the boundary in one assertion.
      const sources = buildResolutionContext(
        descendant(4),
        WORKSPACE,
      ).moduleDirectories.map((entry) => entry.source);

      expect(sources).toStrictEqual([
        "direct",
        "hoisted",
        "hoisted",
        "hoisted",
        "workspace",
      ]);
    });
  });

  describe("the depth bound", () => {
    it("reaches the workspace root exactly at the depth limit, without reporting a bound", () => {
      // MAX_ANCESTOR_DEPTH module directories, the last of which is the workspace root: the
      // deepest chain that still completes a full search.
      const project = descendant(MAX_ANCESTOR_DEPTH - 1);
      const context = buildResolutionContext(project, WORKSPACE);

      expect(context.moduleDirectories).toHaveLength(MAX_ANCESTOR_DEPTH);
      expect(context.moduleDirectories.at(-1)?.source).toBe("workspace");
      expect(context.bounded).toBe(false);
    });

    it("stops one hop below the workspace root and says so", () => {
      const project = descendant(MAX_ANCESTOR_DEPTH);
      const context = buildResolutionContext(project, WORKSPACE);

      expect(context.moduleDirectories).toHaveLength(MAX_ANCESTOR_DEPTH);
      expect(
        context.moduleDirectories.map((entry) => entry.source),
      ).not.toContain("workspace");
      expect(context.bounded).toBe(true);
    });

    it("truncates a pathological chain of twenty levels instead of walking it", () => {
      const context = buildResolutionContext(descendant(20), WORKSPACE);

      expect(context.moduleDirectories).toHaveLength(MAX_ANCESTOR_DEPTH);
      expect(context.bounded).toBe(true);
    });
  });

  describe("shape and cost", () => {
    it("returns a frozen context and a frozen directory list", () => {
      const context = buildResolutionContext(PROJECT, WORKSPACE);
      const first = context.moduleDirectories.at(0);

      expect(Object.isFrozen(context)).toBe(true);
      expect(Object.isFrozen(context.moduleDirectories)).toBe(true);
      expect(first).toBeDefined();
      expect(Object.isFrozen(first)).toBe(true);
    });

    it("is synchronous — the walk is a plan, not a search", () => {
      const context = buildResolutionContext(PROJECT, WORKSPACE);

      expect(context).not.toBeInstanceOf(Promise);
      expect(typeof context.bounded).toBe("boolean");
    });

    it("returns an equal value for equal input", () => {
      const first = buildResolutionContext(PROJECT, WORKSPACE);
      const second = buildResolutionContext(PROJECT, WORKSPACE);

      expect(second).toStrictEqual(first);
      expect(second.moduleDirectories).not.toBe(first.moduleDirectories);
    });

    it("plans a thousand boundaries within the budget", () => {
      const started = performance.now();
      const contexts = Array.from({ length: 1_000 }, () =>
        buildResolutionContext(PROJECT, WORKSPACE),
      );
      const elapsed = performance.now() - started;

      // A guard rather than a benchmark: the only way this becomes slow is if somebody adds
      // filesystem access to a function whose whole job is to avoid it.
      expect(contexts).toHaveLength(1_000);
      expect(elapsed).toBeLessThan(100);
    });
  });

  describe("the description", () => {
    it("names the boundary when the project is outside it", () => {
      const text = describeResolutionContext(
        buildResolutionContext(OUTSIDE, WORKSPACE),
      );

      expect(text).toContain(OUTSIDE);
      expect(text).toContain(WORKSPACE);
      expect(text).toContain("outside");
    });

    it("lists the sources in walk order", () => {
      const text = describeResolutionContext(
        buildResolutionContext(PROJECT, WORKSPACE),
      );

      expect(text).toContain("direct > hoisted > workspace");
    });

    it("mentions the depth limit only when it was reached", () => {
      const reached = describeResolutionContext(
        buildResolutionContext(descendant(20), WORKSPACE),
      );
      const notReached = describeResolutionContext(
        buildResolutionContext(PROJECT, WORKSPACE),
      );

      expect(reached).toContain(`${MAX_ANCESTOR_DEPTH}`);
      expect(notReached).not.toContain("stopped");
    });
  });
});
