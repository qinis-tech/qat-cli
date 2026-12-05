/**
 * Unit tests for browser selection.
 *
 * The module is pure and total, so these tests need no fixtures, no filesystem and no
 * clock — every case is a literal in and a literal out. They are grouped by the question the
 * module answers, in the order it answers it: is this a path, is it an identifier, is the
 * family known, is the channel published by that family.
 *
 * Three properties are asserted repeatedly rather than once, because they are the ones a
 * future refactor would quietly lose: exactly one diagnostic per refusal, every refusal
 * carries the evidence a reader needs, and no input is ever mutated.
 */
import { describe, expect, it } from "vitest";

import {
  BROWSER_FAMILIES,
  browserFamily,
  describeSupportedBrowsers,
  isBrowserNameToken,
  renderBrowserSelection,
  SUPPORTED_BROWSER_NAMES,
} from "~/execution/adapters/cypress/arguments/browser.js";

/** Every diagnostic code produced by a refused selection. */
const codes = (
  name: string,
  channel: string | null = null,
): readonly string[] =>
  renderBrowserSelection(name, channel).diagnostics.map(
    (diagnostic) => diagnostic.code,
  );

describe("browser families", () => {
  it("publishes Electron as a family with no channels", () => {
    expect(BROWSER_FAMILIES["electron"]?.channels).toStrictEqual([]);
    expect(SUPPORTED_BROWSER_NAMES).toContain("electron");
  });

  it("publishes channels for every family that ships separately", () => {
    for (const name of ["chrome", "chromium", "edge", "firefox"]) {
      expect(browserFamily(name)?.channels.length).toBeGreaterThan(0);
    }
  });

  it("lists every selectable family in the description", () => {
    const description = describeSupportedBrowsers();

    for (const name of SUPPORTED_BROWSER_NAMES) {
      expect(description).toContain(name);
    }
  });

  it("is frozen, so a test cannot accidentally widen the surface", () => {
    expect(Object.isFrozen(BROWSER_FAMILIES)).toBe(true);
    expect(Object.isFrozen(BROWSER_FAMILIES["chrome"]?.channels)).toBe(true);
  });

  it("does not treat inherited object properties as families", () => {
    // `Object.hasOwn`, not a truthiness test: these names exist on every object's
    // prototype chain and must not resolve to a browser.
    expect(browserFamily("constructor")).toBeNull();
    expect(browserFamily("toString")).toBeNull();
    expect(browserFamily("__proto__")).toBeNull();
  });
});

describe("identifier grammar", () => {
  it.each(["electron", "chrome", "firefox", "edge", "chrome-beta"])(
    "accepts %s as a token",
    (value) => {
      expect(isBrowserNameToken(value)).toBe(true);
    },
  );

  it.each([
    ["empty", ""],
    ["uppercase", "Chrome"],
    ["leading digit", "1chrome"],
    ["leading hyphen", "-chrome"],
    ["trailing hyphen", "chrome-"],
    ["double hyphen", "chrome--beta"],
    ["space", "chrome beta"],
    ["path separator", "chrome/chromium"],
  ])("rejects %s", (_label, value) => {
    expect(isBrowserNameToken(value)).toBe(false);
  });

  it("accepts a 32-character name and rejects 33", () => {
    expect(isBrowserNameToken(`c${"a".repeat(31)}`)).toBe(true);
    expect(isBrowserNameToken(`c${"a".repeat(32)}`)).toBe(false);
  });
});

describe("rendering a selection", () => {
  it("renders a family with no channel", () => {
    expect(renderBrowserSelection("electron", null)).toStrictEqual({
      value: "electron",
      diagnostics: [],
    });
  });

  it("renders a family with a published channel", () => {
    expect(renderBrowserSelection("chrome", "canary").value).toBe(
      "chrome:canary",
    );
    expect(renderBrowserSelection("firefox", "nightly").value).toBe(
      "firefox:nightly",
    );
  });

  it.each(["stable", "beta", "dev", "canary"])(
    "accepts the %s channel of Chrome",
    (channel) => {
      expect(renderBrowserSelection("chrome", channel).value).toBe(
        `chrome:${channel}`,
      );
    },
  );

  it("composes the token from validated parts rather than raw text", () => {
    const rendered = renderBrowserSelection("edge", "beta");
    expect(rendered.value).toBe("edge:beta");
    expect(rendered.value).not.toContain(" ");
  });
});

describe("paths are refused before anything else", () => {
  it.each([
    ["absolute POSIX path", "/usr/bin/google-chrome"],
    ["relative path", "./chrome"],
    ["parent-relative path", "../chrome"],
    ["Windows path", "C:\\Program Files\\Chrome\\chrome.exe"],
    ["drive letter", "C:chrome"],
    ["backslash path", "chrome\\chrome.exe"],
  ])("refuses a %s", (_label, name) => {
    const rendered = renderBrowserSelection(name, null);

    expect(rendered.value).toBeNull();
    expect(rendered.diagnostics).toHaveLength(1);
    expect(rendered.diagnostics[0]?.code).toBe(
      "CYPRESS_BROWSER_PATH_UNSUPPORTED",
    );
    expect(rendered.diagnostics[0]?.path).toBe("browser.name");
  });

  it("lists the selectable families as evidence", () => {
    const [diagnostic] = renderBrowserSelection(
      "/usr/bin/chrome",
      null,
    ).diagnostics;
    expect(diagnostic?.evidence).toStrictEqual(SUPPORTED_BROWSER_NAMES);
  });
});

describe("names and channels are refused with one actionable message", () => {
  it("names the lowercase spelling when the family exists in the wrong case", () => {
    const [diagnostic] = renderBrowserSelection("Chrome", null).diagnostics;

    expect(diagnostic?.code).toBe("CYPRESS_BROWSER_NAME_INVALID");
    expect(diagnostic?.hint).toContain("lowercase");
  });

  it("falls back to the supported list for an unknown family", () => {
    const [diagnostic] = renderBrowserSelection("safari", null).diagnostics;

    expect(diagnostic?.code).toBe("CYPRESS_BROWSER_NAME_INVALID");
    expect(diagnostic?.hint).toContain("supported browser families");
    expect(diagnostic?.evidence).toContain("safari");
  });

  it("refuses a channel for Electron and says why", () => {
    const [diagnostic] = renderBrowserSelection(
      "electron",
      "canary",
    ).diagnostics;

    expect(diagnostic?.code).toBe("CYPRESS_BROWSER_CHANNEL_UNSUPPORTED");
    expect(diagnostic?.hint).toContain("ships with the framework");
    expect(diagnostic?.evidence).toStrictEqual(["electron"]);
  });

  it("refuses a channel the family does not publish, listing the ones it does", () => {
    const [diagnostic] = renderBrowserSelection(
      "chrome",
      "nightly",
    ).diagnostics;

    expect(diagnostic?.code).toBe("CYPRESS_BROWSER_CHANNEL_UNSUPPORTED");
    expect(diagnostic?.hint).toContain("stable");
    expect(diagnostic?.evidence).toStrictEqual([
      "chrome",
      "stable",
      "beta",
      "dev",
      "canary",
    ]);
  });

  it.each([
    ["uppercase", "CANARY"],
    ["empty", ""],
    ["trailing hyphen", "canary-"],
    ["space", "can ary"],
  ])("refuses a %s channel", (_label, channel) => {
    expect(codes("chrome", channel)).toStrictEqual([
      "CYPRESS_BROWSER_CHANNEL_UNSUPPORTED",
    ]);
  });

  it("reports one fault, not two, when the family is unknown and a channel was given", () => {
    const rendered = renderBrowserSelection("safari", "beta");

    expect(rendered.diagnostics).toHaveLength(1);
    expect(rendered.diagnostics[0]?.code).toBe("CYPRESS_BROWSER_NAME_INVALID");
  });

  it.each([
    ["", null],
    ["safari", null],
    ["Chrome", null],
    ["electron", "canary"],
    ["/usr/bin/chrome", null],
  ])("returns no value when %s is refused", (name, channel) => {
    expect(renderBrowserSelection(name, channel).value).toBeNull();
  });
});

describe("invariants", () => {
  it("produces blocking diagnostics only, each with a hint and frozen evidence", () => {
    for (const [name, channel] of [
      ["/usr/bin/chrome", null],
      ["safari", null],
      ["electron", "canary"],
      ["chrome", "nightly"],
    ] as const) {
      const rendered = renderBrowserSelection(name, channel);

      expect(Object.isFrozen(rendered.diagnostics)).toBe(true);
      for (const diagnostic of rendered.diagnostics) {
        expect(diagnostic.severity).toBe("blocking");
        expect(diagnostic.hint.length).toBeGreaterThan(0);
        expect(diagnostic.message.length).toBeGreaterThan(0);
        expect(Object.isFrozen(diagnostic.evidence)).toBe(true);
      }
    }
  });

  it("returns an empty, frozen diagnostic list on success", () => {
    const rendered = renderBrowserSelection("chrome", "beta");

    expect(rendered.diagnostics).toStrictEqual([]);
    expect(Object.isFrozen(rendered.diagnostics)).toBe(true);
  });

  it("is deterministic", () => {
    expect(renderBrowserSelection("chrome", "nightly")).toStrictEqual(
      renderBrowserSelection("chrome", "nightly"),
    );
  });

  it("does not mutate its arguments", () => {
    const name = "chrome";
    const channel = "canary";
    renderBrowserSelection(name, channel);

    expect([name, channel]).toStrictEqual(["chrome", "canary"]);
  });

  it("never throws, whatever it is handed", () => {
    const values = [
      "",
      " ",
      "\0",
      "chrome:",
      "chrome:canary",
      "🚀",
      "a".repeat(200),
    ];

    for (const value of values) {
      for (const channel of [null, "", "beta"]) {
        expect(() => renderBrowserSelection(value, channel)).not.toThrow();
      }
    }
  });
});
