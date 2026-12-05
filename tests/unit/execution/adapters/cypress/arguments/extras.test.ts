/**
 * Unit tests for approved extras.
 *
 * Extras are the only place a duplicate flag can arrive — every other flag is derived exactly once
 * from a typed request field — so this is where the duplicate rule, the value rules and the real
 * framework conflicts are all decided. The tests follow that order: one flag on its own, then two
 * flags that disagree, then the combinations that cannot work at all.
 *
 * Two severities are asserted repeatedly, because conflating them is the failure that matters: a
 * **blocking** issue refuses the run, while a **warning** is recorded and ignored. Getting that
 * backwards either stops a legitimate run or silently starts one that cannot work.
 *
 * That distinction also decides which context each group uses. `RECORDING` is the context where no
 * advisory can appear, so a test in the acceptance group is about acceptance and nothing else;
 * the plain `context()` is the context where advisories and conflicts are the subject.
 */
import { describe, expect, it } from "vitest";

import {
  analyseExtras,
  DASHBOARD_FLAGS,
  type CypressArgumentCandidate,
  type ExtrasContext,
} from "~/execution/adapters/cypress/arguments/extras.js";
import { EXECUTION_LIMITS } from "~/execution/domain/policy.js";

/** One candidate extra, as it would arrive from a request. */
const candidate = (
  flag: string,
  value: string | null = null,
): CypressArgumentCandidate => ({ flag, value, source: "user" });

/** The context a run has when nothing is recorded and no key is available. */
const context = (overrides: Partial<ExtrasContext> = {}): ExtrasContext => ({
  record: false,
  recordKeyAvailable: false,
  ...overrides,
});

/**
 * The context where the advisory about dashboard flags cannot appear.
 *
 * Dashboard labels without recording are deliberately a warning rather than a refusal, so a test
 * that asserts "this flag is accepted with no diagnostics at all" must run where recording is on —
 * otherwise it is asserting two things: acceptance, and the absence of an advisory that is
 * supposed to be there.
 */
const RECORDING: Partial<ExtrasContext> = {
  record: true,
  recordKeyAvailable: true,
};

const analyse = (
  candidates: readonly CypressArgumentCandidate[],
  overrides: Partial<ExtrasContext> = {},
) => analyseExtras(candidates, context(overrides));

const codes = (
  candidates: readonly CypressArgumentCandidate[],
  overrides: Partial<ExtrasContext> = {},
): readonly string[] =>
  analyse(candidates, overrides).diagnostics.map((d) => d.code);

describe("approved flags", () => {
  it("accepts nothing when nothing was supplied", () => {
    expect(analyse([])).toStrictEqual({ extras: [], diagnostics: [] });
  });

  it.each([
    ["--group", "api"],
    ["--tag", "smoke,ci"],
    ["--ci-build-id", "build:42.1"],
    ["--group", "Team A"],
    ["--tag", "a_b-c.d"],
  ])("accepts %s with %s", (flag, value) => {
    const result = analyse([candidate(flag, value)], RECORDING);

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.extras).toStrictEqual([{ flag, value, source: "user" }]);
  });

  it("accepts a switch that takes no value", () => {
    const result = analyse([candidate("--parallel")], RECORDING);

    expect(result.diagnostics).toStrictEqual([]);
    expect(result.extras[0]?.value).toBeNull();
  });

  it("accepts a dashboard flag without recording, recording an advisory", () => {
    // The interaction that makes `RECORDING` necessary above: the flag is accepted, and the run is
    // told the label will have no effect. Accepted *and* diagnosed is the intended state, not a
    // contradiction.
    const result = analyse([candidate("--group", "api")]);

    expect(result.extras).toStrictEqual([
      { flag: "--group", value: "api", source: "user" },
    ]);
    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
    ]);
    expect(result.diagnostics[0]?.severity).toBe("warning");
  });

  it("keeps the provenance the caller reported", () => {
    const result = analyseExtras(
      [{ flag: "--tag", value: "smoke", source: "configuration" }],
      context(RECORDING),
    );

    expect(result.extras[0]?.source).toBe("configuration");
  });

  it("documents the dashboard flags it treats specially", () => {
    expect([...DASHBOARD_FLAGS]).toStrictEqual([
      "--group",
      "--tag",
      "--ci-build-id",
    ]);
  });
});

describe("a flag the policy does not allow", () => {
  it.each([["--dev"], ["--component"], ["-g"], ["group"]])(
    "refuses %s as unsupported",
    (flag) => {
      const result = analyse([candidate(flag, null)]);

      expect(result.extras).toStrictEqual([]);
      expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
        "CYPRESS_ARGUMENT_UNSUPPORTED",
      ]);
      expect(result.diagnostics[0]?.severity).toBe("blocking");
      expect(result.diagnostics[0]?.hint).toContain("approved flags");
    },
  );

  it.each([
    ["--spec", "specSelection"],
    ["--env", "environment"],
    ["--record", "options"],
    ["--key", "resolvedEnvironment"],
    ["--browser", "browser"],
  ])(
    "refuses the reserved flag %s and names the option that owns it",
    (flag, owner) => {
      const result = analyse([candidate(flag, "x")]);

      expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
        "CYPRESS_ARGUMENT_RESERVED",
      ]);
      expect(result.diagnostics[0]?.message).toContain(`"${owner}"`);
      expect(result.diagnostics[0]?.hint).toContain(`"${owner}"`);
    },
  );

  it("does not treat a reserved flag as a duplicate when it appears twice", () => {
    // Both occurrences are refused for the same reason. A duplicate complaint would be a second
    // instruction for a fault the reader has not been told how to fix yet.
    expect(
      codes([candidate("--spec", "a"), candidate("--spec", "b")]),
    ).toStrictEqual(["CYPRESS_ARGUMENT_RESERVED", "CYPRESS_ARGUMENT_RESERVED"]);
  });
});

describe("a value that does not fit its flag", () => {
  it("refuses a flag that needs a value and has none", () => {
    const result = analyse([candidate("--tag")]);

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_ARGUMENT_VALUE_MISSING",
    ]);
    expect(result.diagnostics[0]?.path).toBe("arguments[0]");
  });

  it("refuses a value on a switch that takes none", () => {
    expect(codes([candidate("--parallel", "true")])).toStrictEqual([
      "CYPRESS_ARGUMENT_VALUE_UNEXPECTED",
    ]);
  });

  it.each([
    ["empty", ""],
    ["whitespace only", "   "],
    ["a semicolon", "smoke;calc"],
    ["a shell substitution", "$(id)"],
    ["a pipe", "a|b"],
  ])("refuses %s as a tag value", (_label, value) => {
    expect(codes([candidate("--tag", value)])).toStrictEqual([
      "CYPRESS_ARGUMENT_VALUE_INVALID",
    ]);
  });

  it("refuses a group value longer than its pattern allows", () => {
    expect(codes([candidate("--group", "g".repeat(65))])).toStrictEqual([
      "CYPRESS_ARGUMENT_VALUE_INVALID",
    ]);
  });

  it("names the flag in the message but never echoes the value", () => {
    // The flag is a constant this module's own table names; the value is user text and must not be
    // copied into a message that could reach a log.
    const [diagnostic] = analyse([
      candidate("--tag", "smoke;calc"),
    ]).diagnostics;

    expect(diagnostic?.message).toContain("--tag");
    expect(diagnostic?.message).not.toContain("calc");
  });
});

describe("the same flag twice", () => {
  it("refuses the second occurrence and keeps the first", () => {
    const result = analyse(
      [candidate("--tag", "smoke"), candidate("--tag", "regression")],
      RECORDING,
    );

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_ARGUMENT_DUPLICATE",
    ]);
    expect(result.diagnostics[0]?.path).toBe("arguments[1]");
    expect(result.diagnostics[0]?.severity).toBe("blocking");
    expect(result.extras).toStrictEqual([
      { flag: "--tag", value: "smoke", source: "user" },
    ]);
  });

  it("refuses the duplicate rather than merging the values", () => {
    // Merging would silently run with tags nobody asked for, and there is no way to express the
    // intent "both" through a single flag.
    const result = analyse(
      [candidate("--tag", "smoke"), candidate("--tag", "smoke")],
      RECORDING,
    );

    expect(result.extras).toHaveLength(1);
    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_ARGUMENT_DUPLICATE",
    ]);
  });
});

describe("the count of extras", () => {
  it("refuses more than the documented maximum, before judging any of them", () => {
    const many = Array.from({ length: EXECUTION_LIMITS.maxArguments + 1 }, () =>
      candidate("--parallel"),
    );

    const result = analyse(many, RECORDING);

    expect(result.extras).toStrictEqual([]);
    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_ARGUMENT_COUNT_EXCEEDED",
    ]);
    expect(result.diagnostics[0]?.path).toBe("arguments");
  });

  it("does not apply the count rule at the maximum itself", () => {
    // Only four flags are approved, so this boundary is asserted by the rule rather than through a
    // realistic request: sixteen candidates produce duplicates, never a count refusal.
    const many = Array.from({ length: EXECUTION_LIMITS.maxArguments }, () =>
      candidate("--parallel"),
    );

    expect(codes(many, RECORDING)).not.toContain(
      "CYPRESS_ARGUMENT_COUNT_EXCEEDED",
    );
  });
});

describe("conflicts between flags and the rest of the run", () => {
  it("refuses parallel execution without recording", () => {
    const result = analyse([candidate("--parallel")], { record: false });

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_PARALLEL_WITHOUT_RECORD",
    ]);
    expect(result.diagnostics[0]?.severity).toBe("blocking");
    expect(result.diagnostics[0]?.hint).toContain("Enable recording");
  });

  it("refuses recording when no key reaches the child", () => {
    const result = analyse([], { record: true, recordKeyAvailable: false });

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_RECORD_KEY_MISSING",
    ]);
    expect(result.diagnostics[0]?.severity).toBe("blocking");
  });

  it("accepts recording when a key is available", () => {
    expect(codes([], { record: true, recordKeyAvailable: true })).toStrictEqual(
      [],
    );
  });

  it("treats dashboard flags without recording as a warning, not a refusal", () => {
    const result = analyse([
      candidate("--group", "api"),
      candidate("--tag", "smoke"),
    ]);

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
    ]);
    expect(result.diagnostics[0]?.severity).toBe("warning");
    expect(result.diagnostics[0]?.evidence).toStrictEqual(["--group", "--tag"]);
    // The extras survive: a warning informs and does not remove what was supplied.
    expect(result.extras).toHaveLength(2);
  });

  it("does not warn about dashboard flags when recording is on", () => {
    expect(
      codes([candidate("--tag", "smoke")], {
        record: true,
        recordKeyAvailable: true,
      }),
    ).toStrictEqual([]);
  });

  it("lists only the dashboard flags actually present as evidence", () => {
    const [diagnostic] = analyse([
      candidate("--ci-build-id", "b1"),
    ]).diagnostics;

    expect(diagnostic?.evidence).toStrictEqual(["--ci-build-id"]);
    expect(diagnostic?.evidence).not.toContain("--group");
  });

  it("reports the parallel and dashboard problems together, in one pass", () => {
    // Two distinct remedies — enable recording, or drop the label — so both are stated at once.
    const result = analyse([
      candidate("--parallel"),
      candidate("--tag", "smoke"),
    ]);

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_PARALLEL_WITHOUT_RECORD",
      "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
    ]);
  });

  it("does not raise a conflict about a flag that was itself refused", () => {
    // A refused flag must not be able to trigger a second message the reader cannot act on yet.
    const result = analyse([candidate("--spec", "cypress/e2e")], {
      record: false,
    });

    expect(result.diagnostics.map((d) => d.code)).toStrictEqual([
      "CYPRESS_ARGUMENT_RESERVED",
    ]);
  });
});

describe("ordering and invariants", () => {
  it("sorts accepted extras by flag, so two identical requests agree", () => {
    const first = analyse(
      [candidate("--tag", "smoke"), candidate("--group", "api")],
      RECORDING,
    );
    const second = analyse(
      [candidate("--group", "api"), candidate("--tag", "smoke")],
      RECORDING,
    );

    expect(first.extras.map((extra) => extra.flag)).toStrictEqual([
      "--group",
      "--tag",
    ]);
    expect(first.extras).toStrictEqual(second.extras);
  });

  it("does not reorder the caller's list", () => {
    const supplied = [candidate("--tag", "smoke"), candidate("--group", "api")];

    analyse(supplied, RECORDING);

    expect(supplied.map((entry) => entry.flag)).toStrictEqual([
      "--tag",
      "--group",
    ]);
  });

  it("returns frozen results", () => {
    const result = analyse([candidate("--tag", "smoke")], RECORDING);

    expect(Object.isFrozen(result.extras)).toBe(true);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });

  it("freezes the evidence of a diagnostic", () => {
    const [diagnostic] = analyse([candidate("--tag", "smoke")]).diagnostics;

    expect(Object.isFrozen(diagnostic?.evidence)).toBe(true);
  });

  it("gives every diagnostic a path, a hint and a severity", () => {
    const result = analyse([
      candidate("--dev"),
      candidate("--spec", "x"),
      candidate("--tag"),
      candidate("--parallel", "true"),
    ]);

    for (const diagnostic of result.diagnostics) {
      expect(diagnostic.path.startsWith("arguments")).toBe(true);
      expect(diagnostic.hint.length).toBeGreaterThan(0);
      expect(["blocking", "warning"]).toContain(diagnostic.severity);
    }
  });

  it("never throws, whatever it is handed", () => {
    const flags = ["", " ", "--", "--TAG", "🏷", "x".repeat(200)];

    for (const flag of flags) {
      for (const value of [null, "", " ", "a".repeat(300)]) {
        expect(() => analyse([candidate(flag, value)])).not.toThrow();
      }
    }
  });

  it("is deterministic", () => {
    const supplied = [candidate("--tag", "smoke"), candidate("--parallel")];

    expect(analyse(supplied)).toStrictEqual(analyse(supplied));
  });
});
