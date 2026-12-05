/**
 * Unit tests for configuration overrides.
 *
 * The module's whole job is to emit *only* what the request chose, and its failure mode is the
 * quiet one: a default re-emitted as an override silently outranks the project's own Cypress
 * configuration, so a suite runs with settings nobody selected and everybody assumes came from
 * `cypress.config.ts`.
 *
 * The cases below are therefore organised around the two questions it answers — "does this setting
 * express an opinion?" and "can the opinion be rendered as one unambiguous token?" — with the
 * invalid inputs reaching the module through a cast, because a real request cannot carry them and
 * a validator that trusts its types has stopped being a validator.
 */
import { describe, expect, it } from "vitest";

import {
  describeConfigurationOverrides,
  serialiseConfigurationOverrides,
  type ConfigurationOverrideSettings,
} from "~/execution/adapters/cypress/arguments/overrides.js";
import { EXECUTION_LIMITS } from "~/execution/domain/policy.js";

/** Settings with the retry opinion stated and fail-fast left at its no-opinion value. */
const withRetries = (retries: number): ConfigurationOverrideSettings => ({
  retries,
  failFast: false,
});

/** Settings with the fail-fast opinion stated and retries left at its no-opinion value. */
const withFailFast = (failFast: boolean): ConfigurationOverrideSettings => ({
  retries: 0,
  failFast,
});

/**
 * Settings carrying a value the type forbids.
 *
 * The cast is the point of the test rather than a shortcut: overrides can arrive from a replayed
 * run or an older stored request, so the module is expected to refuse nonsense rather than assume
 * the compiler has already excluded it.
 */
const withInvalidFailFast = (value: unknown): ConfigurationOverrideSettings =>
  ({ retries: 0, failFast: value }) as unknown as ConfigurationOverrideSettings;

const codes = (settings: ConfigurationOverrideSettings): readonly string[] =>
  serialiseConfigurationOverrides(settings).diagnostics.map(
    (diagnostic) => diagnostic.code,
  );

describe("a setting that expresses no opinion", () => {
  it("emits nothing at all, rather than emitting the defaults", () => {
    // `retries=0` and `failFast=false` are the framework's own defaults. Writing them would
    // override a project that deliberately configured something else.
    expect(
      serialiseConfigurationOverrides({ retries: 0, failFast: false }),
    ).toStrictEqual({
      value: null,
      keys: [],
      diagnostics: [],
    });
  });

  it("is judged per setting, not per request", () => {
    // A stated retry opinion with a default fail-fast value emits one key, not both and not none.
    const rendered = serialiseConfigurationOverrides(withRetries(3));

    expect(rendered.value).toBe("retries=3");
    expect(rendered.keys).toStrictEqual(["retries"]);
  });
});

describe("a setting that does express an opinion", () => {
  it("renders retries on its own", () => {
    expect(serialiseConfigurationOverrides(withRetries(2)).value).toBe(
      "retries=2",
    );
  });

  it("renders fail-fast on its own", () => {
    expect(serialiseConfigurationOverrides(withFailFast(true)).value).toBe(
      "failFast=true",
    );
  });

  it("merges both into a single token, in a stable order", () => {
    const rendered = serialiseConfigurationOverrides({
      retries: 2,
      failFast: true,
    });

    expect(rendered.value).toBe("retries=2,failFast=true");
    expect(rendered.keys).toStrictEqual(["retries", "failFast"]);
  });

  it("accepts the boundary values of the retry range", () => {
    expect(serialiseConfigurationOverrides(withRetries(1)).value).toBe(
      "retries=1",
    );
    expect(
      serialiseConfigurationOverrides(withRetries(EXECUTION_LIMITS.maxRetries))
        .value,
    ).toBe(`retries=${EXECUTION_LIMITS.maxRetries}`);
  });
});

describe("a retry value outside the range is refused", () => {
  it.each([
    ["the ceiling plus one", EXECUTION_LIMITS.maxRetries + 1],
    ["negative", -1],
    ["fractional", 1.5],
    ["not a number", Number.NaN],
    ["infinite", Number.POSITIVE_INFINITY],
  ])("refuses %s", (_label, retries) => {
    const rendered = serialiseConfigurationOverrides(withRetries(retries));

    expect(rendered.value).toBeNull();
    expect(rendered.keys).toStrictEqual([]);
    expect(
      rendered.diagnostics.map((diagnostic) => diagnostic.code),
    ).toStrictEqual(["CYPRESS_CONFIGURATION_OVERRIDE_INVALID"]);
    expect(rendered.diagnostics[0]?.path).toBe("settings.retries");
  });

  it("quotes the offending value back, so the reader can see what was rejected", () => {
    const [diagnostic] = serialiseConfigurationOverrides(
      withRetries(1.5),
    ).diagnostics;

    expect(diagnostic?.evidence).toStrictEqual(["1.5"]);
    expect(diagnostic?.message).toContain(String(EXECUTION_LIMITS.maxRetries));
  });
});

describe("a fail-fast value that is not a boolean is refused", () => {
  it.each([
    ["the string true", "true"],
    ["the number one", 1],
    ["null", null],
    ["undefined", undefined],
    ["an object", {}],
  ])("refuses %s", (_label, value) => {
    const rendered = serialiseConfigurationOverrides(
      withInvalidFailFast(value),
    );

    expect(rendered.value).toBeNull();
    expect(
      rendered.diagnostics.map((diagnostic) => diagnostic.code),
    ).toStrictEqual(["CYPRESS_CONFIGURATION_OVERRIDE_INVALID"]);
    expect(rendered.diagnostics[0]?.path).toBe("settings.failFast");
  });

  it("coerces nothing: the string 'false' is not the boolean false", () => {
    // The most dangerous possible coercion here. Reading `"false"` as a falsy value would emit
    // nothing and look correct, while reading it as truthy would enable fail-fast that nobody
    // asked for.
    expect(codes(withInvalidFailFast("false"))).toStrictEqual([
      "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
    ]);
  });
});

describe("a partial emission is never produced", () => {
  it("discards a valid setting when another setting cannot be honoured", () => {
    // Emitting `retries=2` alone would run with half of what was asked for, which is worse than
    // not starting: the outcome would differ from the request and nothing would say so.
    const rendered = serialiseConfigurationOverrides({
      retries: 2,
      failFast: "yes" as unknown as boolean,
    });

    expect(rendered.value).toBeNull();
    expect(rendered.keys).toStrictEqual([]);
    expect(rendered.diagnostics).toHaveLength(1);
  });

  it("reports every invalid setting in one pass, not just the first", () => {
    const rendered = serialiseConfigurationOverrides({
      retries: 99,
      failFast: "nope" as unknown as boolean,
    });

    expect(
      rendered.diagnostics.map((diagnostic) => diagnostic.path),
    ).toStrictEqual(["settings.retries", "settings.failFast"]);
  });
});

describe("the rendered token", () => {
  it("contains no separator, space or equals sign inside a value", () => {
    // A value carrying one of these would change how the token is read rather than what it says:
    // `retries=2,failFast=true` already uses both characters structurally.
    const value =
      serialiseConfigurationOverrides({ retries: 2, failFast: true }).value ??
      "";

    expect(value).toMatch(/^[A-Za-z0-9.,=]+$/);
    expect(value.split(",").every((pair) => pair.split("=").length === 2)).toBe(
      true,
    );
  });

  it("names each key exactly once", () => {
    const { keys } = serialiseConfigurationOverrides({
      retries: 2,
      failFast: true,
    });

    expect(new Set(keys).size).toBe(keys.length);
  });
});

describe("the description of the overrides", () => {
  it("says the project configuration is in charge when nothing was overridden", () => {
    expect(
      describeConfigurationOverrides(
        serialiseConfigurationOverrides({ retries: 0, failFast: false }),
      ),
    ).toBe("project configuration");
  });

  it("names the keys it overrode, never their values", () => {
    const rendered = serialiseConfigurationOverrides({
      retries: 2,
      failFast: true,
    });
    const description = describeConfigurationOverrides(rendered);

    expect(description).toBe("overridden: retries, failFast");
    expect(description).not.toContain("2");
    expect(description).not.toContain("true");
  });
});

describe("what serialisation promises beyond its output", () => {
  it("returns frozen results, so a caller cannot edit an emitted token", () => {
    const rendered = serialiseConfigurationOverrides({
      retries: 2,
      failFast: true,
    });

    expect(Object.isFrozen(rendered.diagnostics)).toBe(true);
    expect(Object.isFrozen(rendered.keys)).toBe(true);
  });

  it("emits blocking diagnostics only, each with a hint", () => {
    const rendered = serialiseConfigurationOverrides(withRetries(99));

    for (const diagnostic of rendered.diagnostics) {
      expect(diagnostic.severity).toBe("blocking");
      expect(diagnostic.hint.length).toBeGreaterThan(0);
    }
  });

  it("is deterministic and does not mutate its input", () => {
    const settings: ConfigurationOverrideSettings = {
      retries: 2,
      failFast: true,
    };

    expect(serialiseConfigurationOverrides(settings)).toStrictEqual(
      serialiseConfigurationOverrides(settings),
    );
    expect(settings).toStrictEqual({ retries: 2, failFast: true });
  });

  it("never throws, whatever numbers it is handed", () => {
    const values = [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      Number.MAX_SAFE_INTEGER,
      1e21,
      -0,
    ];

    for (const retries of values) {
      expect(() =>
        serialiseConfigurationOverrides(withRetries(retries)),
      ).not.toThrow();
    }
  });
});
