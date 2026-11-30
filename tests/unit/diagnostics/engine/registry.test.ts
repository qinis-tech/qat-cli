/**
 * Registration is the one place a catalogue can contradict itself, so these tests are mostly about *refusal*: what must
 * be rejected, what the issue must name, and what must happen to the checks that were fine.
 *
 * Two properties are load-bearing and appear repeatedly below:
 *
 * - **All problems at once.** A registry that throws on the first fault turns adding a check into a guessing game; the
 *   assertion everywhere is on `issues`, not on a message.
 * - **Nothing partially built.** A rejected catalogue leaves no half-registry behind, because a registry that exists is
 *   one every consumer believes is complete.
 *
 * Identifiers here are the catalogue's own — dotted slugs such as `runtime.node-version`. That is deliberate: the check
 * vocabulary is a closed union of those slugs, not the `DEP-002` form the *diagnostic code* catalogue uses, and a test
 * written against the wrong one would pass while the product rejected every real check.
 *
 * `issuesFrom` returns `RegistrationIssue[]` rather than `{ kind: string }[]`. The narrower shape compiles and then
 * cannot read `checkId`, `position` or `scenario` — the payload is the half of the union worth asserting on.
 */
import { describe, expect, it } from "vitest";

import type {
  CheckDefinition,
  CheckVerdict,
} from "../../../../src/diagnostics/checks/contracts.js";
import {
  CheckRegistrationError,
  createRegistry,
  type RegistrationIssue,
} from "../../../../src/diagnostics/engine/registry.js";

/** A minimal well-formed check, so each test states only what it is actually about. */
function check(
  overrides: Partial<CheckDefinition> & Pick<CheckDefinition, "id">,
): CheckDefinition {
  return {
    category: "runtime",
    title: "A check",
    purpose: "One sentence a reader can disagree with.",
    procedure: "One sentence in the present tense.",
    requires: [],
    severity: "error",
    // Attributed to its own identifier, which is the rule the traceability check enforces.
    scenarios: [`${overrides.id}: default scenario`],
    evaluate: (): CheckVerdict => ({ verdict: "pass" }),
    ...overrides,
  };
}

/** The issues a rejected catalogue produced. Fails the test if it was accepted. */
function issuesFrom(
  checks: readonly CheckDefinition[],
): readonly RegistrationIssue[] {
  try {
    createRegistry(checks);
  } catch (error) {
    expect(error).toBeInstanceOf(CheckRegistrationError);

    return (error as CheckRegistrationError).issues;
  }

  throw new Error("Expected registration to be rejected, but it was accepted.");
}

describe("createRegistry", () => {
  describe("accepts a coherent catalogue", () => {
    it("registers a single check and answers every lookup", () => {
      const registry = createRegistry([check({ id: "runtime.node-version" })]);

      expect(registry.size).toBe(1);
      expect(registry.has("runtime.node-version")).toBe(true);
      expect(registry.get("runtime.node-version")?.id).toBe(
        "runtime.node-version",
      );
      expect(registry.ids()).toStrictEqual(["runtime.node-version"]);
    });

    it("preserves declaration order, because the report is read in that order", () => {
      const registry = createRegistry([
        check({ id: "runtime.node-version" }),
        check({ id: "project.recognised" }),
        check({
          id: "output.reports-writable",
          category: "output-permissions",
        }),
      ]);

      expect(registry.ids()).toStrictEqual([
        "runtime.node-version",
        "project.recognised",
        "output.reports-writable",
      ]);
    });

    it("accepts an empty catalogue, because a build with no checks is a real state", () => {
      const registry = createRegistry([]);

      expect(registry.size).toBe(0);
      expect(registry.all()).toStrictEqual([]);
      expect(registry.get("runtime.node-version")).toBeUndefined();
    });

    it("answers an unknown identifier with undefined rather than throwing", () => {
      const registry = createRegistry([check({ id: "runtime.node-version" })]);

      expect(registry.has("cypress.installed")).toBe(false);
      expect(registry.get("cypress.installed")).toBeUndefined();
    });
  });

  describe("byCategory", () => {
    it("returns only the checks in that category, in declaration order", () => {
      const registry = createRegistry([
        check({ id: "runtime.node-version", category: "runtime" }),
        check({ id: "cypress.installed", category: "cypress-installation" }),
        check({
          id: "cypress.configuration-located",
          category: "cypress-configuration",
        }),
      ]);

      expect(
        registry.byCategory("cypress-installation").map((entry) => entry.id),
      ).toStrictEqual(["cypress.installed"]);
    });

    it("returns an empty list for a category with no checks, allocating nothing shared", () => {
      const registry = createRegistry([check({ id: "runtime.node-version" })]);

      const first = registry.byCategory("output-permissions");
      const second = registry.byCategory("output-permissions");

      expect(first).toStrictEqual([]);
      // The same shared empty array, so a lookup miss costs no allocation and no caller can mutate one call's result to
      // affect another's.
      expect(first).toBe(second);
      expect(Object.isFrozen(first)).toBe(true);
    });
  });

  describe("rejects a check it cannot register", () => {
    it("rejects a duplicate identifier and names every position", () => {
      const issues = issuesFrom([
        check({ id: "runtime.node-version" }),
        check({ id: "runtime.node-version" }),
      ]);

      expect(issues).toContainEqual({
        kind: "duplicate-id",
        checkId: "runtime.node-version",
        positions: [0, 1],
      });
    });

    it("rejects a check with no title", () => {
      const issues = issuesFrom([
        check({ id: "runtime.node-version", title: "   " }),
      ]);

      expect(issues.map((issue) => issue.kind)).toStrictEqual([
        "invalid-title",
      ]);
    });

    it("rejects a category the report cannot group by", () => {
      const issues = issuesFrom([
        check({
          id: "runtime.node-version",
          category: "not-a-category" as never,
        }),
      ]);

      expect(issues).toContainEqual({
        kind: "unknown-category",
        checkId: "runtime.node-version",
        position: 0,
        category: "not-a-category",
      });
    });

    it("rejects a check with no verifying scenarios, because the list is the traceability artefact", () => {
      const issues = issuesFrom([
        check({ id: "runtime.node-version", scenarios: [] }),
      ]);

      expect(issues.map((issue) => issue.kind)).toStrictEqual(["no-scenarios"]);
    });

    it("rejects a scenario that is not attributed to its own check", () => {
      const issues = issuesFrom([
        check({
          id: "runtime.node-version",
          scenarios: ["cypress.installed: borrowed"],
        }),
      ]);

      expect(issues).toContainEqual({
        kind: "unattributed-scenario",
        checkId: "runtime.node-version",
        position: 0,
        scenario: "cypress.installed: borrowed",
      });
    });

    it("rejects a scenario claimed by another check", () => {
      const issues = issuesFrom([
        check({
          id: "runtime.node-version",
          scenarios: ["runtime.node-version: shared"],
        }),
        check({
          id: "cypress.installed",
          scenarios: ["runtime.node-version: shared"],
        }),
      ]);

      // Only the second is at fault, and the reason is attribution rather than duplication: a scenario may only be claimed by
      // the check whose identifier prefixes it, which makes cross-check duplication unreachable by construction.
      expect(issues).toContainEqual({
        kind: "unattributed-scenario",
        checkId: "cypress.installed",
        position: 1,
        scenario: "runtime.node-version: shared",
      });
    });

    it("rejects a hand-built check with no evaluate function", () => {
      // The only way to reach this rule is an object that never went through the compiler — which is exactly why the
      // registry checks it at runtime. The cast is the point of the test, not a shortcut around it.
      const broken = {
        ...check({ id: "runtime.node-version" }),
        evaluate: undefined,
      } as unknown as CheckDefinition;

      expect(issuesFrom([broken]).map((issue) => issue.kind)).toStrictEqual([
        "missing-evaluate",
      ]);
    });

    it("reports every problem at once rather than the first one found", () => {
      const issues = issuesFrom([
        check({
          id: "runtime.node-version",
          title: "",
          scenarios: [],
          category: "not-a-category" as never,
        }),
      ]);

      expect(issues.map((issue) => issue.kind).sort()).toStrictEqual([
        "invalid-title",
        "no-scenarios",
        "unknown-category",
      ]);
    });

    it("reports issues for several checks together, so one pass fixes the whole catalogue", () => {
      const issues = issuesFrom([
        check({ id: "runtime.node-version", title: "" }),
        check({ id: "cypress.installed", scenarios: [] }),
      ]);

      expect(issues.map((issue) => issue.checkId).sort()).toStrictEqual([
        "cypress.installed",
        "runtime.node-version",
      ]);
    });
  });

  describe("is immutable once built", () => {
    it("freezes the arrays a caller receives", () => {
      const registry = createRegistry([check({ id: "runtime.node-version" })]);

      expect(Object.isFrozen(registry.all())).toBe(true);
      expect(Object.isFrozen(registry.ids())).toBe(true);
      expect(Object.isFrozen(registry.byCategory("runtime"))).toBe(true);
    });

    it("is unaffected by later mutation of the array it was built from", () => {
      const source = [check({ id: "runtime.node-version" })];
      const registry = createRegistry(source);

      source.push(check({ id: "cypress.installed" }));

      expect(registry.size).toBe(1);
      expect(registry.has("cypress.installed")).toBe(false);
    });

    it("does not let a caller reorder the registry through a category bucket", () => {
      const registry = createRegistry([
        check({ id: "runtime.node-version" }),
        check({ id: "project.package-metadata", category: "runtime" }),
      ]);

      const bucket = registry.byCategory("runtime") as CheckDefinition[];

      expect(() => bucket.reverse()).toThrow(TypeError);
    });
  });
});
