/**
 * Unit tests for specification selectors.
 *
 * Two properties make this module worth testing hard rather than casually. It is the only place
 * that decides whether a selector can be expressed in the framework's single comma-joined token,
 * and its failure mode is silent: a selector that slips through unchanged changes *what runs*
 * without changing whether the run looks healthy.
 *
 * The cases are therefore grouped by the question the module answers, in the order it answers them
 * — is there a comma, is the text shaped like a path, does the selection as a whole make sense —
 * and each refusal is asserted by code *and* by the path it reports, because a correct complaint
 * about the wrong selector is its own bug.
 */
import { describe, expect, it } from "vitest";

import {
  describeSelection,
  MAX_SELECTORS,
  MAX_SELECTOR_LENGTH,
  renderSpecifications,
  validateSelector,
} from "~/execution/adapters/cypress/arguments/specifications.js";

/** Codes produced for one selector, in the order they were reported. */
const codesOf = (selector: string, index = 0): readonly string[] =>
  validateSelector(selector, index).map((diagnostic) => diagnostic.code);

describe("a selector that can be expressed", () => {
  it.each([
    ["a file", "cypress/e2e/login.cy.ts"],
    ["a nested file", "cypress/e2e/authentication/sso/login.cy.ts"],
    ["a suite-sized directory glob", "cypress/e2e/**/*.cy.ts"],
    ["a whole-segment double star", "cypress/**/login.cy.ts"],
    ["a single-character wildcard", "cypress/e2e/?ogin.cy.ts"],
    ["an scoped path", "@scope/cypress/e2e/login.cy.ts"],
    ["a path with a plus", "cypress/e2e/a+b.cy.ts"],
    ["a path with an underscore", "cypress/e2e/login_page.cy.ts"],
    ["a path with a space", "cypress/e2e/login page.cy.ts"],
  ])("accepts %s", (_label, selector) => {
    expect(codesOf(selector)).toStrictEqual([]);
  });

  it("accepts a selector of exactly the maximum length and refuses one longer", () => {
    expect(codesOf("c".repeat(MAX_SELECTOR_LENGTH))).toStrictEqual([]);
    expect(codesOf("c".repeat(MAX_SELECTOR_LENGTH + 1))).toStrictEqual([
      "CYPRESS_SPECIFICATION_INVALID",
    ]);
  });
});

describe("a selector that cannot be expressed", () => {
  it.each([
    ["an empty selector", ""],
    ["a leading space", " cypress/e2e/login.cy.ts"],
    ["a trailing space", "cypress/e2e/login.cy.ts "],
    ["a tab", "cypress\te2e/login.cy.ts"],
    ["a newline", "cypress/e2e/login.cy.ts\n"],
    ["a carriage return", "cypress/e2e/login\r.cy.ts"],
    ["a shell separator", "cypress/e2e/login;rm -rf .cy.ts"],
    ["a command substitution", "cypress/e2e/$(id).cy.ts"],
    ["a brace expansion", "cypress/e2e/{a}.cy.ts"],
    ["a character class", "cypress/e2e/[ab].cy.ts"],
    ["a backslash", "cypress\\e2e\\login.cy.ts"],
    ["a pipe", "cypress/e2e/a|b.cy.ts"],
    ["an absolute path", "/etc/passwd"],
    ["a Windows drive prefix", "C:/project/cypress/e2e/login.cy.ts"],
    ["a leading dot segment", "./cypress/e2e/login.cy.ts"],
    ["a leading dash", "-cypress/e2e/login.cy.ts"],
    ["a repeated slash", "cypress//e2e/login.cy.ts"],
    ["a trailing slash", "cypress/e2e/"],
    ["a traversal segment", "cypress/../secrets/login.cy.ts"],
    ["a partial double star", "cypress/e2e/a**/login.cy.ts"],
  ])("refuses %s", (_label, selector) => {
    expect(codesOf(selector)).toStrictEqual(["CYPRESS_SPECIFICATION_INVALID"]);
  });

  it("reports the index it was given, so a complaint points at the right selector", () => {
    const [diagnostic] = validateSelector("../escape.cy.ts", 4);

    expect(diagnostic?.path).toBe("specifications[4]");
    expect(diagnostic?.severity).toBe("blocking");
    expect(diagnostic?.evidence).toStrictEqual(["../escape.cy.ts"]);
  });

  it("defaults to the first position", () => {
    expect(validateSelector("")[0]?.path).toBe("specifications[0]");
  });

  it("names the specific reason in the message rather than one generic complaint", () => {
    const [traversal] = validateSelector("cypress/../a.cy.ts");
    const [absolute] = validateSelector("/etc/passwd");
    const [brace] = validateSelector("cypress/e2e/{a}.cy.ts");

    expect(traversal?.message).toContain("parent directory");
    expect(traversal?.hint).toContain("project root");
    expect(absolute?.message).toContain("relative to the project root");
    expect(brace?.message).toContain("characters this tool does not accept");
  });

  it("rejects a drive prefix on its characters before its shape", () => {
    // The alphabet has no colon, so the colon is what refuses this — the dedicated drive-letter
    // reason below it in `detectProblem` cannot currently be reached. The code and the remedy are
    // the same either way, which is why this asserts the code and not the wording: reordering those
    // two checks is a message improvement, not a behaviour change.
    const [diagnostic] = validateSelector("C:/project/a.cy.ts");

    expect(diagnostic?.code).toBe("CYPRESS_SPECIFICATION_INVALID");
    expect(diagnostic?.hint).toContain("letters, digits");
  });
});

describe("the comma", () => {
  it("has its own code, because the problem is ambiguity rather than bad characters", () => {
    expect(codesOf("cypress/e2e/a,b.cy.ts")).toStrictEqual([
      "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
    ]);
  });

  it("explains that one path would become two selections", () => {
    const [diagnostic] = validateSelector("cypress/e2e/a,b.cy.ts", 1);

    expect(diagnostic?.path).toBe("specifications[1]");
    expect(diagnostic?.message).toContain("separator");
    expect(diagnostic?.hint).toContain("individually");
  });

  it("is refused in preference to a shape complaint about the same selector", () => {
    // `a,b` is also missing a `.cy.ts` suffix and would fail the alphabet check; the comma is
    // reported because renaming the file is the fix, and no shape advice would help.
    expect(codesOf("a,b")).toStrictEqual([
      "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
    ]);
  });

  it("outranks every other reason, because it is the one that changes what runs", () => {
    // `{a,b}` fails the alphabet *and* carries a comma. The comma wins: a selector that silently
    // becomes two selections runs tests nobody asked for, whereas a rejected character only makes
    // the name unavailable — and the reader would be sent to fix the wrong thing by the other
    // message. The brace without a comma still proves the alphabet refusal is reachable.
    expect(codesOf("cypress/e2e/{a,b}.cy.ts")).toStrictEqual([
      "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
    ]);
    expect(codesOf("cypress/e2e/{a}.cy.ts")).toStrictEqual([
      "CYPRESS_SPECIFICATION_INVALID",
    ]);
  });
});

describe("the selection as a whole", () => {
  it("emits nothing when nothing was selected, so the project pattern stays in charge", () => {
    expect(renderSpecifications([])).toStrictEqual({
      value: null,
      count: 0,
      diagnostics: [],
    });
  });

  it("renders one selector unchanged", () => {
    const rendered = renderSpecifications(["cypress/e2e/login.cy.ts"]);

    expect(rendered.value).toBe("cypress/e2e/login.cy.ts");
    expect(rendered.count).toBe(1);
    expect(rendered.diagnostics).toStrictEqual([]);
  });

  it("joins a selection into one token, preserving the order it was given", () => {
    const patterns = [
      "cypress/e2e/b.cy.ts",
      "cypress/e2e/a.cy.ts",
      "cypress/e2e/c.cy.ts",
    ];

    // Deliberately unsorted: the framework runs what it is given, and re-ordering a selection would
    // quietly change the sequence of a suite that reports failures in order.
    expect(renderSpecifications(patterns).value).toBe(patterns.join(","));
  });

  it("keeps spaces inside a selector and adds no quoting", () => {
    const value = renderSpecifications(["cypress/e2e/login page.cy.ts"]).value;

    expect(value).toBe("cypress/e2e/login page.cy.ts");
    expect(value).not.toContain('"');
  });

  it("accepts the maximum number of selectors and refuses one more", () => {
    const patterns = (count: number): readonly string[] =>
      Array.from(
        { length: count },
        (_, index) => `cypress/e2e/s${index}.cy.ts`,
      );

    expect(
      renderSpecifications(patterns(MAX_SELECTORS)).diagnostics,
    ).toStrictEqual([]);
    expect(
      renderSpecifications(patterns(MAX_SELECTORS + 1)).diagnostics.map(
        (diagnostic) => diagnostic.code,
      ),
    ).toStrictEqual(["CYPRESS_SPECIFICATION_INVALID"]);
  });

  it("reports the count it was given, even when it refuses", () => {
    const rendered = renderSpecifications(
      Array.from(
        { length: MAX_SELECTORS + 1 },
        (_, index) => `s${index}.cy.ts`,
      ),
    );

    expect(rendered.value).toBeNull();
    expect(rendered.count).toBe(MAX_SELECTORS + 1);
    expect(rendered.diagnostics[0]?.path).toBe("specifications");
  });

  it("refuses a duplicate at the position where it repeats", () => {
    const rendered = renderSpecifications([
      "cypress/e2e/a.cy.ts",
      "cypress/e2e/b.cy.ts",
      "cypress/e2e/a.cy.ts",
    ]);

    expect(rendered.value).toBeNull();
    expect(
      rendered.diagnostics.map((diagnostic) => diagnostic.code),
    ).toStrictEqual(["CYPRESS_SPECIFICATION_DUPLICATE"]);
    expect(rendered.diagnostics[0]?.path).toBe("specifications[2]");
  });

  it("does not call an invalid selector a duplicate as well", () => {
    // One fault, one instruction: the reader has to fix the shape before "selected twice" means
    // anything, so a second message would only add noise.
    const rendered = renderSpecifications(["../a.cy.ts", "../a.cy.ts"]);

    expect(
      rendered.diagnostics.map((diagnostic) => diagnostic.code),
    ).toStrictEqual([
      "CYPRESS_SPECIFICATION_INVALID",
      "CYPRESS_SPECIFICATION_INVALID",
    ]);
  });

  it("produces no token at all when any selector is refused", () => {
    // Half a selection would run a suite nobody asked for, so the whole request is refused.
    const rendered = renderSpecifications([
      "cypress/e2e/a.cy.ts",
      "cypress/e2e/a,b.cy.ts",
    ]);

    expect(rendered.value).toBeNull();
    expect(rendered.count).toBe(2);
  });
});

describe("the description of a selection", () => {
  it.each([
    [0, "project default specification pattern"],
    [1, "1 selector"],
    [2, "2 selectors"],
    [200, "200 selectors"],
  ])("describes %i as %s", (count, expected) => {
    expect(describeSelection(count)).toBe(expected);
  });
});

describe("what a selection promises beyond its output", () => {
  it("freezes the diagnostics it returns", () => {
    const rendered = renderSpecifications(["../a.cy.ts"]);

    expect(Object.isFrozen(rendered.diagnostics)).toBe(true);
    expect(Object.isFrozen(rendered.diagnostics[0]?.evidence)).toBe(true);
  });

  it("emits blocking diagnostics only", () => {
    const rendered = renderSpecifications([
      "",
      "/etc/passwd",
      "cypress/e2e/a,b.cy.ts",
    ]);

    for (const diagnostic of rendered.diagnostics) {
      expect(diagnostic.severity).toBe("blocking");
      expect(diagnostic.hint.length).toBeGreaterThan(0);
    }
  });

  it("is deterministic and does not mutate its input", () => {
    const patterns = ["cypress/e2e/a.cy.ts", "cypress/e2e/b.cy.ts"];

    expect(renderSpecifications(patterns)).toStrictEqual(
      renderSpecifications(patterns),
    );
    expect(patterns).toStrictEqual([
      "cypress/e2e/a.cy.ts",
      "cypress/e2e/b.cy.ts",
    ]);
  });

  it("never throws, whatever it is handed", () => {
    const selectors = ["", " ", "\0", "🚀", "a".repeat(1_000), "a,b", "c:\\x"];

    for (const selector of selectors) {
      expect(() => validateSelector(selector)).not.toThrow();
      expect(() => renderSpecifications([selector])).not.toThrow();
    }

    expect(() => renderSpecifications([])).not.toThrow();
  });
});
