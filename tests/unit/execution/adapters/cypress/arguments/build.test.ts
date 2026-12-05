/**
 * Unit tests for the argument vector builder.
 *
 * The builder is the only place where the whole surface meets: browser, selection, configuration
 * file, overrides, extras and the emitted order. Its tests therefore do two jobs — one case per
 * input, and one case per *relationship* between inputs, because the interesting failures live in
 * the joins (a selection that overrides another selection, an extra that arrives after the flag it
 * would duplicate, an advisory that must not become a refusal).
 *
 * Everything here is a literal fixture: the builder is pure, so a temporary directory or a clock
 * would only obscure what is being asserted. The one non-obvious fixture decision is that
 * recording is off unless a test asks for it, which means dashboard extras arrive with an advisory —
 * tests that assert an empty diagnostic list either accept dashboard flags with recording on, or
 * say why the advisory is expected.
 */
import { describe, expect, it } from "vitest";

import { ExecutionMode } from "~/core/domain/execution.js";
import {
  buildCypressArgumentVector,
  MAX_ARGUMENT_BYTES,
  type CypressArgumentBuildInput,
  type CypressArgumentBuildOutcome,
} from "~/execution/adapters/cypress/arguments/index.js";
import {
  EXECUTION_OPTION_KEYS,
  EXECUTION_REQUEST_CONTRACT_VERSION,
  type CypressArgument,
  type CypressExecutionRequest,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The request a test starts from before any override: a headless Electron run that selects nothing
 * and states no options.
 *
 * Annotated rather than cast, so a new required field on the request fails here instead of being
 * silently absent at runtime. Provenance is the one value built rather than written out — it is a
 * total map over the option keys, and repeating eight keys in a fixture invites one of them to go
 * missing the day a ninth is added.
 */
function baseRequest(): CypressExecutionRequest {
  const base: CypressExecutionRequest = {
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: "run-20261203-0500",
    requestedAt: "2026-12-03T05:00:00.000Z",
    projectRoot: "/tmp/qat-project",
    environment: "staging",
    resolvedEnvironment: null,
    mode: ExecutionMode.Headless,
    browser: { name: "electron", channel: null },
    specSelection: { kind: "all" },
    options: {
      timeoutMs: 900_000,
      terminationGraceMs: 10_000,
      retries: 0,
      failFast: false,
      collectEvidence: false,
    },
    cypressConfigFile: null,
    arguments: [],
    provenance: Object.fromEntries(
      EXECUTION_OPTION_KEYS.map((key) => [key, "default"]),
    ) as CypressExecutionRequest["provenance"],
  };

  return base;
}

/** The request a test starts from; overrides say what that test is about. */
function request(
  overrides: Partial<CypressExecutionRequest> = {},
): CypressExecutionRequest {
  const merged: CypressExecutionRequest = { ...baseRequest(), ...overrides };
  return merged;
}

/**
 * One approved extra, as a request carries it.
 *
 * A helper rather than a literal at each call site, for the same reason the fixtures use annotated
 * consts: the shape is written once, and a change to the extra type breaks one place.
 */
function extra(
  flag: CypressArgument["flag"],
  value: string | null = null,
): CypressArgument {
  const argument: CypressArgument = { flag, value, source: "user" };
  return argument;
}

/**
 * An extra the policy is expected to refuse.
 *
 * Reserved and unknown flags are refused *by name*, so testing that refusal needs a flag the type
 * does not admit. The assertion is on the flag string, never on the object: widening a whole
 * literal would silence the checking of every other field in it, which is the opposite of what a
 * refusal test wants.
 */
function rawExtra(flag: string, value: string | null = null): CypressArgument {
  const argument: CypressArgument = {
    flag: flag as CypressArgument["flag"],
    value,
    source: "user",
  };
  return argument;
}

/** Build context: everything the builder needs beyond the request itself. */
type BuildContext = Omit<CypressArgumentBuildInput, "request">;

function build(
  overrides: Partial<CypressExecutionRequest> = {},
  context: BuildContext = {},
): CypressArgumentBuildOutcome {
  const input: CypressArgumentBuildInput = {
    request: request(overrides),
    ...context,
  };
  return buildCypressArgumentVector(input);
}

/** The context in which no advisory or recording conflict can appear. */
const RECORDING: BuildContext = { recording: true, recordKeyAvailable: true };

/** The emitted tokens, or an empty list when the build was refused. */
const tokensOf = (outcome: CypressArgumentBuildOutcome): readonly string[] =>
  outcome.ok ? outcome.vector.segments.map((segment) => segment.token) : [];

/** Every diagnostic code, from whichever branch produced the outcome. */
const codesOf = (outcome: CypressArgumentBuildOutcome): readonly string[] =>
  outcome.ok
    ? outcome.vector.diagnostics.map((diagnostic) => diagnostic.code)
    : outcome.diagnostics.map((diagnostic) => diagnostic.code);

/** The value that follows a flag, or `null` when the flag is absent. */
const valueAfter = (tokens: readonly string[], flag: string): string | null => {
  const index = tokens.indexOf(flag);
  return index === -1 ? null : (tokens[index + 1] ?? null);
};

/**
 * The selection kinds a request can express, each with the token the builder must produce.
 *
 * Typed rows rather than positional tuples: an added member on the union breaks this table where it
 * is written, and `$label` interpolation keeps the test name readable without a tuple the reader has
 * to count.
 */
interface SelectionCase {
  readonly label: string;
  readonly selection: CypressExecutionRequest["specSelection"];
  readonly expected: string;
}

const SELECTION_CASES: readonly SelectionCase[] = [
  {
    label: "a single spec",
    selection: { kind: "spec", specPattern: "cypress/e2e/s.cy.ts" },
    expected: "cypress/e2e/s.cy.ts",
  },
  {
    label: "a suite",
    selection: { kind: "suite", suite: "cypress/e2e" },
    expected: "cypress/e2e",
  },
  {
    label: "a list",
    selection: { kind: "specs", specPatterns: ["a.cy.ts", "b.cy.ts"] },
    expected: "a.cy.ts,b.cy.ts",
  },
];

/* -------------------------------------------------------------------------- */
/* Assembly                                                                   */
/* -------------------------------------------------------------------------- */

describe("the command", () => {
  it("starts with the run subcommand, recorded as a constant", () => {
    const outcome = build();
    if (!outcome.ok) throw new Error("expected a vector");

    expect(outcome.vector.segments[0]).toStrictEqual({
      token: "run",
      role: "command",
      origin: "constant",
      sensitivity: "public",
      flag: null,
    });
  });

  it("emits the browser unconditionally, so a run is never ambiguous about it", () => {
    expect(tokensOf(build())).toStrictEqual(["run", "--browser", "electron"]);
  });

  it("renders a channel as part of the browser token", () => {
    const tokens = tokensOf(
      build({ browser: { name: "chrome", channel: "canary" } }),
    );

    expect(valueAfter(tokens, "--browser")).toBe("chrome:canary");
  });
});

describe("the emitted order", () => {
  it("follows the published role order", () => {
    const tokens = tokensOf(
      build(
        {
          browser: { name: "chrome", channel: "canary" },
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
          options: {
            timeoutMs: 900_000,
            terminationGraceMs: 10_000,
            retries: 2,
            failFast: false,
            collectEvidence: false,
          },
          arguments: [extra("--tag", "smoke"), extra("--group", "api")],
        },
        {
          specPatterns: ["cypress/e2e/a.cy.ts", "cypress/e2e/b.cy.ts"],
          ...RECORDING,
        },
      ),
    );

    // command, browser, recording, configuration file, configuration override, specifications,
    // approved extras — and extras sorted by flag rather than by the order they were typed.
    expect(tokens).toStrictEqual([
      "run",
      "--browser",
      "chrome:canary",
      "--record",
      "--config-file",
      "/tmp/qat-project/cypress.config.ts",
      "--config",
      "retries=2",
      "--spec",
      "cypress/e2e/a.cy.ts,cypress/e2e/b.cy.ts",
      "--group",
      "api",
      "--tag",
      "smoke",
    ]);
  });

  it("places the mode flag before recording and configuration", () => {
    const tokens = tokensOf(
      build(
        {
          mode: ExecutionMode.Interactive,
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
        },
        RECORDING,
      ),
    );

    expect(tokens).toStrictEqual([
      "run",
      "--browser",
      "electron",
      "--headed",
      "--record",
      "--config-file",
      "/tmp/qat-project/cypress.config.ts",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Selection                                                                  */
/* -------------------------------------------------------------------------- */

describe("the specification selection", () => {
  it("emits nothing when the caller resolved the selection to nothing", () => {
    expect(tokensOf(build({}, { specPatterns: [] }))).not.toContain("--spec");
  });

  it("emits one token for a resolved selection", () => {
    const tokens = tokensOf(
      build(
        {},
        { specPatterns: ["cypress/e2e/a.cy.ts", "cypress/e2e/b.cy.ts"] },
      ),
    );

    expect(valueAfter(tokens, "--spec")).toBe(
      "cypress/e2e/a.cy.ts,cypress/e2e/b.cy.ts",
    );
    expect(tokens.filter((token) => token === "--spec")).toHaveLength(1);
  });

  it("lets the caller's resolved patterns win over the request's own selection", () => {
    // Presence, not content, decides the source: the caller has resolved the selection, and a
    // builder that re-read the request would silently run something else.
    const tokens = tokensOf(
      build(
        { specSelection: { kind: "specs", specPatterns: ["request.cy.ts"] } },
        { specPatterns: ["options.cy.ts"] },
      ),
    );

    expect(valueAfter(tokens, "--spec")).toBe("options.cy.ts");
  });

  it.each(SELECTION_CASES)(
    "reads $label from the request when no patterns were supplied",
    ({ selection, expected }) => {
      const tokens = tokensOf(build({ specSelection: selection }));

      expect(valueAfter(tokens, "--spec")).toBe(expected);
    },
  );

  it("reads nothing from a request that asked for the project's own pattern", () => {
    expect(tokensOf(build({ specSelection: { kind: "all" } }))).not.toContain(
      "--spec",
    );
  });

  it("refuses a selector it cannot express, and produces no vector", () => {
    const outcome = build({}, { specPatterns: ["cypress/e2e/a,b.cy.ts"] });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_SPECIFICATION_COMMA_AMBIGUOUS",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Mode, configuration and overrides                                          */
/* -------------------------------------------------------------------------- */

describe("the presentation mode", () => {
  it("emits nothing for a headless run, because that is the framework default", () => {
    const tokens = tokensOf(build({ mode: ExecutionMode.Headless }));

    expect(tokens).not.toContain("--headed");
    expect(tokens).not.toContain("--headless");
  });

  it("emits the headed flag for an interactive run", () => {
    expect(tokensOf(build({ mode: ExecutionMode.Interactive }))).toContain(
      "--headed",
    );
  });
});

describe("the configuration file", () => {
  it("emits nothing when the request names none", () => {
    expect(tokensOf(build({ cypressConfigFile: null }))).not.toContain(
      "--config-file",
    );
  });

  it("passes an absolute path through unchanged", () => {
    const tokens = tokensOf(
      build({ cypressConfigFile: "/tmp/qat-project/cypress.config.mjs" }),
    );

    expect(valueAfter(tokens, "--config-file")).toBe(
      "/tmp/qat-project/cypress.config.mjs",
    );
  });

  it("refuses a relative path rather than passing it to the framework", () => {
    const outcome = build({ cypressConfigFile: "cypress.config.ts" });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_CONFIGURATION_FILE_INVALID",
    ]);
    expect(outcome.ok === false && outcome.diagnostics[0]?.path).toBe(
      "cypressConfigFile",
    );
  });
});

describe("the configuration overrides", () => {
  it("emits nothing when the request expresses no opinion", () => {
    expect(tokensOf(build())).not.toContain("--config");
  });

  it("emits only the settings that were chosen", () => {
    const tokens = tokensOf(
      build({
        options: {
          timeoutMs: 900_000,
          terminationGraceMs: 10_000,
          retries: 2,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    expect(valueAfter(tokens, "--config")).toBe("retries=2");
  });

  it("merges both settings into one token", () => {
    const tokens = tokensOf(
      build({
        options: {
          timeoutMs: 900_000,
          terminationGraceMs: 10_000,
          retries: 2,
          failFast: true,
          collectEvidence: false,
        },
      }),
    );

    expect(valueAfter(tokens, "--config")).toBe("retries=2,failFast=true");
    expect(tokens.filter((token) => token === "--config")).toHaveLength(1);
  });

  it("refuses an out-of-range retry value", () => {
    const outcome = build({
      options: {
        timeoutMs: 900_000,
        terminationGraceMs: 10_000,
        retries: 99,
        failFast: false,
        collectEvidence: false,
      },
    });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Extras and their advisory                                                  */
/* -------------------------------------------------------------------------- */

describe("the approved extras", () => {
  it("emits them after the typed options, sorted by flag", () => {
    const tokens = tokensOf(
      build(
        { arguments: [extra("--tag", "smoke"), extra("--group", "api")] },
        RECORDING,
      ),
    );

    expect(tokens.slice(tokens.indexOf("--group"))).toStrictEqual([
      "--group",
      "api",
      "--tag",
      "smoke",
    ]);
  });

  it("keeps an advisory in a successful result instead of refusing", () => {
    // Dashboard flags without recording: accepted, and reported. The difference between a warning
    // and a refusal is the difference between a run that starts and one that does not.
    const outcome = build({ arguments: [extra("--tag", "smoke")] });

    expect(outcome.ok).toBe(true);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
    ]);
    expect(outcome.ok && outcome.vector.diagnostics[0]?.severity).toBe(
      "warning",
    );
    expect(tokensOf(outcome)).toContain("--tag");
  });

  it("refuses a duplicate extra", () => {
    const outcome = build(
      { arguments: [extra("--tag", "smoke"), extra("--tag", "smoke")] },
      RECORDING,
    );

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual(["CYPRESS_ARGUMENT_DUPLICATE"]);
  });

  it("refuses a reserved flag supplied as an extra", () => {
    const outcome = build({ arguments: [rawExtra("--spec", "x")] });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual(["CYPRESS_ARGUMENT_RESERVED"]);
  });

  it("refuses a flag that is not on the approved list", () => {
    const outcome = build({ arguments: [rawExtra("--dev", null)] }, RECORDING);

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual(["CYPRESS_ARGUMENT_UNSUPPORTED"]);
  });
});

describe("recording", () => {
  it("emits the recording flag only when the caller asks for it", () => {
    expect(tokensOf(build({}, RECORDING))).toContain("--record");
    expect(tokensOf(build())).not.toContain("--record");
  });

  it("refuses recording when no key reaches the child", () => {
    const outcome = build({}, { recording: true, recordKeyAvailable: false });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual(["CYPRESS_RECORD_KEY_MISSING"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

describe("a refusal", () => {
  it("produces no vector at all, because half a command line would change what runs", () => {
    const outcome = build({
      browser: { name: "/usr/bin/chrome", channel: null },
    });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_BROWSER_PATH_UNSUPPORTED",
    ]);
  });

  it("reports every blocking reason in one pass", () => {
    const outcome = build(
      {
        browser: { name: "safari", channel: null },
        cypressConfigFile: "relative.config.ts",
      },
      { specPatterns: ["../escape.cy.ts"] },
    );

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual([
      "CYPRESS_BROWSER_NAME_INVALID",
      "CYPRESS_SPECIFICATION_INVALID",
      "CYPRESS_CONFIGURATION_FILE_INVALID",
    ]);
    expect(
      outcome.ok === false &&
        outcome.diagnostics.every(
          (diagnostic) => diagnostic.severity === "blocking",
        ),
    ).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* The byte limit                                                             */
/* -------------------------------------------------------------------------- */

describe("the command-line limit", () => {
  const oversizePatterns: readonly string[] = Array.from(
    { length: 200 },
    (_, index) => `cypress/e2e/${"x".repeat(200)}-${index}.cy.ts`,
  );

  it("refuses a vector past the portable ceiling and says how far past it went", () => {
    const outcome = build({}, { specPatterns: oversizePatterns });

    expect(outcome.ok).toBe(false);
    expect(codesOf(outcome)).toStrictEqual(["CYPRESS_ARGUMENTS_TOO_LARGE"]);

    if (outcome.ok) return;
    const [diagnostic] = outcome.diagnostics;

    expect(diagnostic?.severity).toBe("blocking");
    expect(diagnostic?.path).toBe("arguments");

    // The measured size and the ceiling are carried as evidence, which is where a reader — and the
    // adapter that folds evidence into its message — finds them. Parsing the message here would
    // assert on wording that belongs to the adapter, not to this module.
    const evidence: readonly string[] = diagnostic?.evidence ?? [];
    const reported = Number(/(\d+)/.exec(evidence[0] ?? "")?.[1] ?? "0");

    expect(evidence[0]).toMatch(/^\d+ bytes$/);
    expect(evidence[1]).toBe(`${MAX_ARGUMENT_BYTES} bytes allowed`);
    expect(reported).toBeGreaterThan(MAX_ARGUMENT_BYTES);
  });

  it("accepts a vector that fits and reports its measured length", () => {
    const outcome = build({}, { specPatterns: ["cypress/e2e/login.cy.ts"] });

    expect(outcome.ok).toBe(true);
    expect(outcome.ok && outcome.vector.byteLength).toBeLessThan(
      MAX_ARGUMENT_BYTES,
    );
    expect(outcome.ok && outcome.vector.byteLength).toBeGreaterThan(0);
  });
});

/* -------------------------------------------------------------------------- */
/* Provenance and invariants                                                  */
/* -------------------------------------------------------------------------- */

describe("the provenance of each token", () => {
  it("distinguishes a request field from an approved extra", () => {
    const outcome = build(
      {
        browser: { name: "chrome", channel: "canary" },
        arguments: [extra("--tag", "smoke")],
      },
      RECORDING,
    );
    if (!outcome.ok) throw new Error("expected a vector");

    const byToken = new Map(
      outcome.vector.segments.map((segment) => [segment.token, segment]),
    );

    expect(byToken.get("--browser")?.origin).toBe("request-field");
    expect(byToken.get("chrome:canary")?.role).toBe("browser");
    expect(byToken.get("--tag")?.origin).toBe("approved-extra");
    expect(byToken.get("--tag")?.role).toBe("approved-extra");
  });

  it("marks every emitted token public, because nothing sensitive is an argument", () => {
    const outcome = build({}, { specPatterns: ["cypress/e2e/a.cy.ts"] });
    if (!outcome.ok) throw new Error("expected a vector");

    expect(
      outcome.vector.segments.every(
        (segment) => segment.sensitivity === "public",
      ),
    ).toBe(true);
  });

  it("records the flag each value belongs to", () => {
    const outcome = build({}, { specPatterns: ["cypress/e2e/a.cy.ts"] });
    if (!outcome.ok) throw new Error("expected a vector");

    const specValue = outcome.vector.segments.find(
      (segment) => segment.token === "cypress/e2e/a.cy.ts",
    );

    expect(specValue?.flag).toBe("--spec");
  });
});

describe("what the builder promises beyond its output", () => {
  it("returns a frozen vector, so a later layer cannot edit the launch", () => {
    const outcome = build();
    if (!outcome.ok) throw new Error("expected a vector");

    expect(Object.isFrozen(outcome.vector)).toBe(true);
    expect(Object.isFrozen(outcome.vector.segments)).toBe(true);
    expect(Object.isFrozen(outcome.vector.diagnostics)).toBe(true);
  });

  it("is deterministic", () => {
    const overrides: Partial<CypressExecutionRequest> = {
      cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
      arguments: [extra("--tag", "smoke")],
    };

    expect(build(overrides, RECORDING)).toStrictEqual(
      build(overrides, RECORDING),
    );
  });

  it("never emits a flag joined to its value", () => {
    const tokens = tokensOf(
      build(
        {
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
          arguments: [extra("--tag", "smoke")],
        },
        { specPatterns: ["cypress/e2e/a.cy.ts"], ...RECORDING },
      ),
    );

    for (const token of tokens) {
      expect(token).not.toMatch(/^--[a-z-]+=/);
    }
  });

  it("does not mutate the request it was given", () => {
    const candidate = request({
      arguments: [extra("--tag", "smoke"), extra("--group", "api")],
    });

    buildCypressArgumentVector({ request: candidate, ...RECORDING });

    expect(candidate.arguments.map((entry) => entry.flag)).toStrictEqual([
      "--tag",
      "--group",
    ]);
  });
});
