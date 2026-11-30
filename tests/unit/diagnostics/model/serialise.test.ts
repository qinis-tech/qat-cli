/**
 * Unit tests for deterministic serialisation.
 *
 * What is being pinned, and the failure each one prevents:
 *
 *   • the projection emits a fixed field order — without it, two runs of the same project produce
 *     different bytes and every snapshot test becomes a coin toss;
 *   • optional fields are omitted rather than nulled — `"evidence": null` claims there was no basis,
 *     which is a different statement from "the key is absent";
 *   • the post room runs again here — results that arrived from disk never passed through the
 *     factories, and this is the last exit before publication;
 *   • report assembly reorders and recounts — a stored report whose summary disagrees with its own
 *     findings is worse than no report at all.
 */

import { describe, expect, it } from "vitest";

import type {
  DiagnosticCategory,
  DoctorOutcome,
  DoctorReport,
  DoctorResult,
  SkipReason,
} from "~/diagnostics/models/contracts.js";
import { fail, pass, skip, warn } from "~/diagnostics/models/factories.js";
import { REDACTED } from "~/diagnostics/models/sanitise.js";
import {
  byteLength,
  normaliseReport,
  serialise,
  toSerialisableReport,
  toSerialisableResult,
  toSerialisableSummary,
} from "~/diagnostics/models/serialise.js";
import {
  emptySummary,
  outcomeOf,
  summarise,
} from "~/diagnostics/models/summarise.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** Prefix to category, so a fixture's identifier cannot contradict its category. */
const CATEGORY_BY_PREFIX: Readonly<Record<string, DiagnosticCategory>> = {
  DEP: "dependencies",
  CFG: "configuration",
  ENV: "environment",
};

function categoryOf(checkId: string): DiagnosticCategory {
  return (
    CATEGORY_BY_PREFIX[checkId.slice(0, checkId.indexOf("-"))] ?? "runtime"
  );
}

function identity(checkId: string) {
  return {
    checkId,
    checkName: "Supported Node.js version",
    category: categoryOf(checkId),
  };
}

function passing(checkId = "DEP-002"): DoctorResult {
  return pass({
    ...identity(checkId),
    severity: "INFO",
    message: "Node.js is inside the supported range.",
    durationMs: 2,
    executedAt: "2025-01-14T09:22:41.117Z",
  });
}

function failing(checkId = "DEP-002"): DoctorResult {
  return fail({
    ...identity(checkId),
    severity: "CRITICAL",
    message: "Node.js is outside the supported range.",
    evidence: { detected: "v18.19.0", expected: ">=20.11.0 <21" },
    remediation: {
      summary: "Install a supported release.",
      steps: ["nvm install 20", "nvm use 20"],
      command: "nvm install 20",
      documentation: "docs/runtime-compatibility.md",
    },
    durationMs: 3,
    executedAt: "2025-01-14T09:22:41.118Z",
  });
}

function warning(checkId = "DEP-007"): DoctorResult {
  return warn({
    ...identity(checkId),
    severity: "MEDIUM",
    message: "Two lockfiles were found.",
    durationMs: 1,
    executedAt: "2025-01-14T09:22:41.119Z",
  });
}

function skipWith(reason: SkipReason, checkId = "CFG-004"): DoctorResult {
  return skip({
    ...identity(checkId),
    severity: "INFO",
    message: "Not run.",
    skip: reason,
    durationMs: 0,
    executedAt: "2025-01-14T09:22:41.120Z",
  });
}

function buildReport(
  results: readonly DoctorResult[],
  outcome: DoctorOutcome = outcomeOf(summarise(results), { strict: false }),
): DoctorReport {
  return {
    schemaVersion: 1,
    sessionId: "01J8Z4Q9K2",
    qatVersion: "0.4.0",
    startedAt: "2025-01-14T09:22:41.000Z",
    finishedAt: "2025-01-14T09:22:42.000Z",
    durationMs: 1_000,
    results,
    summary: summarise(results),
    outcome,
  };
}

/* -------------------------------------------------------------------------- */
/* toSerialisableResult                                                       */
/* -------------------------------------------------------------------------- */

describe("toSerialisableResult", () => {
  it("emits the required fields in the contracted order", () => {
    expect(Object.keys(toSerialisableResult(passing()))).toStrictEqual([
      "checkId",
      "checkName",
      "category",
      "status",
      "severity",
      "blocking",
      "message",
      "durationMs",
      "executedAt",
      "schemaVersion",
    ]);
  });

  it("omits an absent optional field rather than emitting null", () => {
    const serialised = toSerialisableResult(passing());

    expect(serialised).not.toHaveProperty("evidence");
    expect(serialised).not.toHaveProperty("explanation");
    expect(serialised).not.toHaveProperty("remediation");
    expect(serialised).not.toHaveProperty("skip");
    expect(serialised).not.toHaveProperty("metadata");
    // And the omission survives serialisation: `null` would be a claim, absence is not.
    expect(JSON.stringify(serialised)).not.toContain("null");
  });

  it("emits the optional fields it is given", () => {
    const serialised = toSerialisableResult(failing());

    expect(serialised).toHaveProperty("evidence", {
      detected: "v18.19.0",
      expected: ">=20.11.0 <21",
    });
    expect(serialised).toHaveProperty("remediation");
  });

  it("carries every remediation field", () => {
    const serialised = toSerialisableResult(failing());
    const remediation = serialised["remediation"] as Record<string, unknown>;

    expect(Object.keys(remediation)).toStrictEqual([
      "summary",
      "steps",
      "command",
      "documentation",
    ]);
  });

  it("emits only the fields that belong to a skip reason's kind", () => {
    const prerequisite = toSerialisableResult(
      skipWith({ kind: "prerequisite-failed", prerequisite: "CFG-003" }),
    )["skip"] as Record<string, unknown>;

    expect(prerequisite).toStrictEqual({
      kind: "prerequisite-failed",
      prerequisite: "CFG-003",
    });
    expect(prerequisite).not.toHaveProperty("reason");
    expect(prerequisite).not.toHaveProperty("by");
  });

  it.each([
    [
      "not-applicable",
      { kind: "not-applicable", reason: "no Cypress project" },
    ],
    [
      "unable-to-evaluate",
      { kind: "unable-to-evaluate", reason: "the deadline passed" },
    ],
    ["filtered", { kind: "filtered", by: "--category dependencies" }],
    ["disabled", { kind: "disabled", by: "policy" }],
  ] as const)("projects a %s skip reason", (_kind, reason) => {
    const serialised = toSerialisableResult(skipWith(reason))["skip"];

    expect(serialised).toStrictEqual(reason);
  });

  it("projects explicitly, so a stray property on the input cannot reach the output", () => {
    // Results from disk may carry anything; the projection is a whitelist, not a copy.
    const withStray = {
      ...passing(),
      stray: "surprise",
    } as unknown as DoctorResult;

    expect(toSerialisableResult(withStray)).not.toHaveProperty("stray");
  });

  it("redacts a credential embedded in free text", () => {
    const result = pass({
      ...identity("DEP-002"),
      severity: "INFO",
      message: "request failed with Bearer abc123def456",
      durationMs: 1,
      executedAt: "2025-01-14T09:22:41.117Z",
    });

    const serialised = JSON.stringify(toSerialisableResult(result));

    expect(serialised).toContain(REDACTED);
    expect(serialised).not.toContain("abc123def456");
  });

  it("redacts credentials inside evidence values it did not produce", () => {
    const fromDisk = {
      ...passing(),
      evidence: { baseUrl: "https://user:pass@example.test/run" },
    } as unknown as DoctorResult;

    expect(toSerialisableResult(fromDisk)["evidence"]).toStrictEqual({
      baseUrl: `https://${REDACTED}@example.test/run`,
    });
  });

  it("drops a credential-shaped evidence key that bypassed the factories", () => {
    const fromDisk = {
      ...passing(),
      evidence: { token: "abc123", detected: "v20.11.1" },
    } as unknown as DoctorResult;

    const evidence = toSerialisableResult(fromDisk)["evidence"] as Record<
      string,
      unknown
    >;

    expect(evidence).toStrictEqual({ detected: "v20.11.1" });
    expect(evidence).not.toHaveProperty("token");
  });

  it("is frozen", () => {
    expect(Object.isFrozen(toSerialisableResult(passing()))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* toSerialisableSummary                                                      */
/* -------------------------------------------------------------------------- */

describe("toSerialisableSummary", () => {
  it("writes the buckets in the contract's order, not the object's", () => {
    const serialised = toSerialisableSummary(emptySummary());

    expect(Object.keys(serialised)).toStrictEqual([
      "total",
      "byStatus",
      "bySeverity",
      "blocking",
    ]);
    expect(Object.keys(serialised["byStatus"] as object)).toStrictEqual([
      "PASS",
      "WARN",
      "FAIL",
      "SKIP",
      "ERROR",
    ]);
    expect(Object.keys(serialised["bySeverity"] as object)).toStrictEqual([
      "CRITICAL",
      "HIGH",
      "MEDIUM",
      "LOW",
      "INFO",
    ]);
  });

  it("carries the counts through unchanged", () => {
    const summary = summarise([passing(), warning(), failing()]);

    expect(toSerialisableSummary(summary)).toStrictEqual({
      total: 3,
      byStatus: { PASS: 1, WARN: 1, FAIL: 1, SKIP: 0, ERROR: 0 },
      bySeverity: { CRITICAL: 1, HIGH: 0, MEDIUM: 1, LOW: 0, INFO: 1 },
      blocking: 1,
    });
  });
});

/* -------------------------------------------------------------------------- */
/* toSerialisableReport                                                       */
/* -------------------------------------------------------------------------- */

describe("toSerialisableReport", () => {
  it("emits the report fields in the contracted order", () => {
    expect(
      Object.keys(toSerialisableReport(buildReport([passing()]))),
    ).toStrictEqual([
      "schemaVersion",
      "sessionId",
      "qatVersion",
      "startedAt",
      "finishedAt",
      "durationMs",
      "results",
      "summary",
      "outcome",
    ]);
  });

  it("orders results by category, then identifier", () => {
    const serialised = toSerialisableReport(
      buildReport([warning("DEP-007"), passing("CFG-001"), passing("DEP-002")]),
    );
    const results = serialised["results"] as readonly Record<string, unknown>[];

    expect(results.map((result) => result["checkId"])).toStrictEqual([
      "CFG-001",
      "DEP-002",
      "DEP-007",
    ]);
  });

  it("serialises results in the same order whatever order they arrived in", () => {
    const a = passing("DEP-002");
    const b = passing("CFG-001");

    expect(toSerialisableReport(buildReport([a, b]))).toStrictEqual(
      toSerialisableReport(buildReport([b, a])),
    );
  });

  it("is frozen, including the results array", () => {
    const serialised = toSerialisableReport(buildReport([passing()]));

    expect(Object.isFrozen(serialised)).toBe(true);
    expect(Object.isFrozen(serialised["results"])).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* serialise                                                                  */
/* -------------------------------------------------------------------------- */

describe("serialise", () => {
  it("is compact by default", () => {
    const text = serialise(buildReport([passing()]));

    expect(text).not.toContain("\n");
    expect(text.endsWith("\n")).toBe(false);
    expect(JSON.parse(text)).toHaveProperty("schemaVersion", 1);
  });

  it("pretty-prints with two spaces and a trailing newline when asked", () => {
    const text = serialise(buildReport([passing()]), { pretty: true });

    expect(text).toContain('\n  "sessionId"');
    expect(text.endsWith("\n")).toBe(true);
    expect(text.trimEnd().endsWith("}")).toBe(true);
  });

  it("produces identical bytes for the same report", () => {
    const report = buildReport([passing(), warning(), failing()]);

    expect(serialise(report)).toBe(serialise(report));
  });

  it("round-trips through JSON without losing the projection", () => {
    const report = buildReport([failing()]);

    expect(JSON.parse(serialise(report, { pretty: true }))).toStrictEqual(
      JSON.parse(JSON.stringify(toSerialisableReport(report))),
    );
  });

  it("contains no credential that was present in the input", () => {
    const fromDisk = {
      ...passing(),
      evidence: { detail: "token=abc123def456" },
    } as unknown as DoctorResult;

    const text = serialise(buildReport([fromDisk]));

    expect(text).not.toContain("abc123def456");
    expect(text).toContain(REDACTED);
  });

  it("does not mutate the report it serialises", () => {
    const report = buildReport([warning("DEP-007"), passing("DEP-002")]);
    const before = report.results.map((result) => result.checkId);

    serialise(report);

    expect(report.results.map((result) => result.checkId)).toStrictEqual(
      before,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* byteLength                                                                 */
/* -------------------------------------------------------------------------- */

describe("byteLength", () => {
  it.each([
    ["an empty document", "", 0],
    ["ASCII", "abc", 3],
    ["a multi-byte character", "…", 3],
    ["a mix", '{"a":"…"}', 11],
  ])("measures %s", (_label, text, expected) => {
    expect(byteLength(text)).toBe(expected);
  });

  it("reports UTF-8 bytes, not string length", () => {
    const text = serialise(buildReport([failing()]));

    expect(byteLength(text)).toBeGreaterThanOrEqual(text.length);
  });
});

/* -------------------------------------------------------------------------- */
/* normaliseReport                                                            */
/* -------------------------------------------------------------------------- */

describe("normaliseReport", () => {
  it("recomputes a stale summary rather than trusting it", () => {
    const stale: DoctorReport = {
      ...buildReport([passing()]),
      summary: { ...emptySummary(), total: 99 },
    };

    const normalised = normaliseReport(stale);

    expect(normalised.summary.total).toBe(1);
    expect(normalised.summary.byStatus.PASS).toBe(1);
  });

  it("orders results", () => {
    const normalised = normaliseReport(
      buildReport([warning("DEP-007"), passing("CFG-001")]),
    );

    expect(normalised.results.map((result) => result.checkId)).toStrictEqual([
      "CFG-001",
      "DEP-007",
    ]);
  });

  it("leaves the input untouched and freezes its result", () => {
    const input = buildReport([warning("DEP-007"), passing("CFG-001")]);

    const normalised = normaliseReport(input);

    expect(input.results.map((result) => result.checkId)).toStrictEqual([
      "DEP-007",
      "CFG-001",
    ]);
    expect(normalised).not.toBe(input);
    expect(Object.isFrozen(normalised)).toBe(true);
  });

  it("is idempotent", () => {
    const once = normaliseReport(
      buildReport([warning("DEP-007"), passing("CFG-001")]),
    );

    expect(normaliseReport(once)).toStrictEqual(once);
  });
});
