/**
 * Unit tests for the diagnostic result factories.
 *
 * What is being pinned here, and why each group exists:
 *
 *   • every factory produces the shape its status promises;
 *   • the contract's invariants are enforced at construction, not merely documented;
 *   • normalisation is deterministic (message collapsing, timestamp canonicalising, duration rounding);
 *   • nothing reaches a published result unredacted;
 *   • and the values a caller passes in are never mutated.
 *
 * The "invariant" cases deliberately build objects the type system forbids. That is the point: the
 * factories are the guarantee for call sites that arrive through a cast, a JSON round-trip or a stale
 * compiled dependency, so the runtime check is tested with exactly those inputs rather than only with
 * the inputs TypeScript would allow.
 *
 * Two rules for writing cases here, learned the hard way:
 *
 *   • Assert on a *shape*, never on a fragment of prose. `toContain("at ")` fails on the word "that".
 *   • Do not test the JavaScript engine. `new Date("2025-02-30T00:00:00Z")` is not an invalid date on
 *     V8 — the fallback parser rolls it to 2 March — so a case built on that assumption passes on one
 *     runtime and fails on the next.
 */

import { describe, expect, it } from "vitest";

import { DIAGNOSTIC_SCHEMA_VERSION } from "~/diagnostics/models/contracts.js";
import {
  errorFromThrown,
  fail,
  MESSAGE_MAX_LENGTH,
  pass,
  skip,
  warn,
} from "~/diagnostics/models/factories.js";
import type { SkipInput } from "~/diagnostics/models/factories.js";
import { REDACTED } from "~/diagnostics/models/sanitise.js";

/** A valid identity, used by every case so a failure names a plausible check. */
const identity = {
  checkId: "DEP-002",
  checkName: "Supported Node.js version",
  category: "runtime",
} as const;

/** A minimal finding input that satisfies every required field. */
const finding = {
  ...identity,
  severity: "CRITICAL",
  message: "Node.js v18.19.0 is outside the supported range >=20.11.0 <21.",
  durationMs: 2,
} as const;

/** The exact key set of a result with no optional field populated. */
const REQUIRED_KEYS = [
  "blocking",
  "category",
  "checkId",
  "checkName",
  "durationMs",
  "executedAt",
  "message",
  "schemaVersion",
  "severity",
  "status",
];

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/** The shape of a stack frame, which is what "no stack trace leaked" actually means. */
const STACK_FRAME = /\bat\s+\S+\s+\(?[^\s)]+:\d+:\d+\)?/;

describe("pass", () => {
  it("passes, never blocks, and carries no optional keys", () => {
    const result = pass({ ...finding, severity: "INFO" });

    expect(result.status).toBe("PASS");
    expect(result.blocking).toBe(false);
    expect(Object.keys(result).sort()).toStrictEqual([...REQUIRED_KEYS].sort());
  });

  it("stamps the contract version and a canonical instant", () => {
    const result = pass(finding);

    expect(result.schemaVersion).toBe(DIAGNOSTIC_SCHEMA_VERSION);
    expect(result.executedAt).toMatch(ISO_UTC);
  });

  it("keeps optional fields when they are supplied", () => {
    const result = pass({
      ...finding,
      explanation: "The runtime is inside the range.",
      evidence: { detected: "v20.11.1" },
      metadata: { errorCode: "n/a" },
    });

    expect(result.explanation).toBe("The runtime is inside the range.");
    expect(result.evidence).toStrictEqual({ detected: "v20.11.1" });
    expect(result.metadata).toStrictEqual({ errorCode: "n/a" });
  });
});

describe("warn", () => {
  it("warns without blocking", () => {
    const result = warn({
      ...finding,
      severity: "MEDIUM",
      message: "Two lockfiles were found.",
    });

    expect(result.status).toBe("WARN");
    expect(result.blocking).toBe(false);
    expect(result.severity).toBe("MEDIUM");
  });

  it("keeps severity independent of status", () => {
    // The pair the model exists for: a MEDIUM warning and a CRITICAL failure are different findings,
    // and neither status can be inferred from the other axis.
    const warning = warn({
      ...finding,
      severity: "MEDIUM",
      message: "Advisory.",
    });
    const failure = fail({
      ...finding,
      severity: "CRITICAL",
      explanation: "Blocking.",
    });

    expect(warning.status).toBe("WARN");
    expect(warning.severity).toBe("MEDIUM");
    expect(failure.status).toBe("FAIL");
    expect(failure.severity).toBe("CRITICAL");
  });
});

describe("fail", () => {
  it("blocks by default", () => {
    const result = fail({ ...finding, evidence: { detected: "v18.19.0" } });

    expect(result.status).toBe("FAIL");
    expect(result.blocking).toBe(true);
  });

  it("can be advisory when the policy says so", () => {
    const result = fail({
      ...finding,
      severity: "MEDIUM",
      blocking: false,
      explanation: "Cypress 14.0.0 is newer than the highest tested release.",
      remediation: { summary: "Continue, but treat results with care." },
    });

    expect(result.status).toBe("FAIL");
    expect(result.blocking).toBe(false);
  });

  it("accepts an explanation as the basis when there is no evidence", () => {
    const result = fail({
      ...finding,
      explanation: "The check could not read the manifest.",
    });

    expect(result.evidence).toBeUndefined();
    expect(result.explanation).toBe("The check could not read the manifest.");
  });
});

describe("skip", () => {
  it.each([
    { kind: "prerequisite-failed", prerequisite: "DEP-003" },
    { kind: "not-applicable", reason: "no Cypress project here" },
    { kind: "unable-to-evaluate", reason: "the probe deadline passed" },
    { kind: "filtered", by: "--category dependencies" },
    { kind: "disabled", by: "policy" },
  ] as const)("carries a $kind reason verbatim", (reason) => {
    const result = skip({
      ...finding,
      severity: "INFO",
      message: "Not run.",
      skip: reason,
    });

    expect(result.status).toBe("SKIP");
    expect(result.blocking).toBe(false);
    expect(result.skip).toStrictEqual(reason);
  });

  it("does not require a basis, because nothing was observed", () => {
    const result = skip({
      ...finding,
      severity: "INFO",
      message: "Not run.",
      skip: { kind: "prerequisite-failed", prerequisite: "CFG-003" },
    });

    expect(result.evidence).toBeUndefined();
    expect(result.explanation).toBeUndefined();
  });
});

describe("errorFromThrown", () => {
  it("reports the doctor's own failure, not a project condition", () => {
    const result = errorFromThrown({
      ...identity,
      durationMs: 7,
      error: new Error("boom"),
    });

    expect(result.status).toBe("ERROR");
    expect(result.severity).toBe("HIGH");
    expect(result.blocking).toBe(true);
    expect(result.metadata).toStrictEqual({ errorCode: "QAT-DIAG-UNEXPECTED" });
  });

  it("preserves a coded error so identical defects group together", () => {
    const coded = Object.assign(new Error("invalid configuration"), {
      code: "QAT-CONFIG-001",
    });
    const result = errorFromThrown({
      ...identity,
      durationMs: 1,
      error: coded,
    });

    expect(result.metadata).toStrictEqual({ errorCode: "QAT-CONFIG-001" });
  });

  it("accepts a severity override but not a lower one", () => {
    const result = errorFromThrown({
      ...identity,
      durationMs: 1,
      severity: "CRITICAL",
      error: new Error("boom"),
    });

    expect(result.severity).toBe("CRITICAL");
  });

  it.each([
    ["a thrown string", "boom"],
    ["a thrown undefined", undefined],
    ["a thrown object with no code", { message: "boom" }],
    ["a numeric code", { code: 42 }],
  ])("falls back to the generic code for %s", (_label, thrown) => {
    const result = errorFromThrown({
      ...identity,
      durationMs: 1,
      error: thrown,
    });

    expect(result.metadata).toStrictEqual({ errorCode: "QAT-DIAG-UNEXPECTED" });
  });

  it("never throws, even when the error object throws from a getter", () => {
    const hostile = Object.defineProperty({}, "code", {
      get() {
        throw new Error("hostile getter");
      },
    });

    const result = errorFromThrown({
      ...identity,
      durationMs: 1,
      error: hostile,
    });

    expect(result.status).toBe("ERROR");
    expect(result.metadata).toStrictEqual({ errorCode: "QAT-DIAG-UNEXPECTED" });
  });

  it("falls back to a literal result when the input itself violates the contract", () => {
    // An invalid identifier would make `finalise` throw; the fallback exists precisely so a broken
    // check still produces a result instead of taking the report down with it.
    const result = errorFromThrown({
      ...identity,
      checkId: "not-an-id",
      durationMs: 1,
      error: new Error("boom"),
    });

    expect(result.status).toBe("ERROR");
    expect(result.durationMs).toBe(0);
    expect(result.executedAt).toMatch(ISO_UTC);
  });

  it("does not leak a stack trace into the published result", () => {
    // `error` is constructed in this file, so its stack names this file. If a stack ever reached the
    // result, that name would be in the JSON — a far more precise assertion than searching for "at ",
    // which matches the word "that" inside the explanation.
    const error = new Error("boom");
    const result = errorFromThrown({ ...identity, durationMs: 1, error });

    const published = JSON.stringify(result);

    expect(published).not.toContain("factories.test.ts");
    expect(published).not.toMatch(STACK_FRAME);
    expect(result).not.toHaveProperty("stack");
  });
});

describe("invariants", () => {
  it("rejects a failure with neither evidence nor an explanation", () => {
    expect(() => fail(finding)).toThrow(/QAT-DIAG-CONTRACT/);
  });

  it("rejects a skip with no reason", () => {
    // Cast rather than `@ts-expect-error`: a directive applies to the next line only, so a formatter
    // wrapping the call moves the error away from it and the directive becomes unused. Casting also
    // states the scenario honestly — a value that reached the factory without the compiler's help.
    const withoutReason = {
      ...finding,
      severity: "INFO",
      message: "Not run.",
      skip: undefined,
    } as unknown as SkipInput;

    expect(() => skip(withoutReason)).toThrow(/QAT-DIAG-CONTRACT/);
  });

  it("rejects an identifier that is not catalogue-shaped", () => {
    expect(() => pass({ ...finding, checkId: "dep2" })).toThrow(/checkId/);
    expect(() => pass({ ...finding, checkId: "DEP-2" })).toThrow(/checkId/);
    expect(() => pass({ ...finding, checkId: "" })).toThrow(/checkId/);
  });

  it("rejects an empty name or message", () => {
    expect(() => pass({ ...finding, checkName: "   " })).toThrow(/checkName/);
    expect(() => pass({ ...finding, message: "" })).toThrow(/message/);
    expect(() => pass({ ...finding, message: "   " })).toThrow(/message/);
  });

  it("ignores a blocking flag passed to pass or warn, because those statuses never block", () => {
    // The factory sets `blocking` after spreading its input, so the caller's value is overridden rather
    // than rejected. That is the contract the invariant protects indirectly: no path through `pass` or
    // `warn` can produce a blocking result, and no call site can change that from the outside.
    const forcedPass =
      // @ts-expect-error -- PassInput has no `blocking`; this pins what happens if a cast slips one in.
      pass({ ...finding, blocking: true });

    const forcedWarn =
      // @ts-expect-error -- WarnInput has no `blocking`; same reasoning.
      warn({ ...finding, severity: "MEDIUM", blocking: true });

    expect(forcedPass.blocking).toBe(false);
    expect(forcedWarn.blocking).toBe(false);
  });

  it("rejects a skip reason on a non-skip status", () => {
    expect(() =>
      // @ts-expect-error -- PassInput has no `skip`; the invariant is what catches a cast-built draft.
      pass({ ...finding, skip: { kind: "disabled", by: "policy" } }),
    ).toThrow(/skip/);
  });
});

describe("normalisation", () => {
  it("collapses a multi-line message to one line", () => {
    const result = pass({ ...finding, message: "line one\n\n  line two\t" });

    expect(result.message).toBe("line one line two");
  });

  it("keeps a message at the cap and truncates one past it", () => {
    const atCap = "a".repeat(MESSAGE_MAX_LENGTH);
    const overCap = "a".repeat(MESSAGE_MAX_LENGTH + 50);

    expect(pass({ ...finding, message: atCap }).message).toBe(atCap);

    const truncated = pass({ ...finding, message: overCap }).message;

    expect(truncated).toHaveLength(MESSAGE_MAX_LENGTH);
    expect(truncated.endsWith("…")).toBe(true);
  });

  it("rounds a fractional duration and keeps zero", () => {
    expect(pass({ ...finding, durationMs: 0 }).durationMs).toBe(0);
    expect(pass({ ...finding, durationMs: 1.6 }).durationMs).toBe(2);
    expect(pass({ ...finding, durationMs: 2 ** 31 }).durationMs).toBe(2 ** 31);
  });

  it.each([
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
    ["a negative value", -1],
  ])("rejects %s as a duration", (_label, durationMs) => {
    expect(() => pass({ ...finding, durationMs })).toThrow(/durationMs/);
  });

  it("canonicalises a timestamp with an offset to UTC", () => {
    const result = pass({
      ...finding,
      executedAt: "2025-01-14T09:22:41+02:00",
    });

    expect(result.executedAt).toBe("2025-01-14T07:22:41.000Z");
  });

  it.each(["not-a-date", "yesterday", "soon"])(
    "rejects an unparseable instant: %s",
    (executedAt) => {
      expect(() => pass({ ...finding, executedAt })).toThrow(/executedAt/);
    },
  );

  it("normalises an out-of-range calendar day rather than rejecting it", () => {
    // Documents observed behaviour, not desired behaviour: V8's fallback parser rolls 2025-02-30 to
    // 2025-03-02, so the normaliser sees a valid instant. Pinning it means a future change to that
    // behaviour is visible here instead of surfacing as a mysterious date in a report.
    const result = pass({ ...finding, executedAt: "2025-02-30T00:00:00Z" });

    expect(result.executedAt).toMatch(ISO_UTC);
    expect(Number.isNaN(new Date(result.executedAt).getTime())).toBe(false);
  });
});

describe("sanitisation", () => {
  it("drops a credential-shaped evidence key before reading its value", () => {
    const result = pass({
      ...finding,
      evidence: { token: "abc123", detected: "v20.11.1" },
    });

    expect(result.evidence).toStrictEqual({ detected: "v20.11.1" });
    expect(result.evidence).not.toHaveProperty("token");
  });

  it("drops a credential-shaped metadata key", () => {
    const result = pass({
      ...finding,
      metadata: { apiKey: "secret", errorCode: "QAT-X" },
    });

    expect(result.metadata).toStrictEqual({ errorCode: "QAT-X" });
  });

  it("redacts credentials embedded in a free-text message", () => {
    const result = pass({
      ...finding,
      message: "request failed with Bearer abc123def456",
    });

    expect(result.message).toContain(REDACTED);
    expect(result.message).not.toContain("abc123def456");
  });

  it("redacts credentials embedded in an evidence value", () => {
    const result = pass({
      ...finding,
      evidence: { baseUrl: "https://user:pass@example.test/run" },
    });

    expect(result.evidence).toStrictEqual({
      baseUrl: `https://${REDACTED}@example.test/run`,
    });
  });

  it("redacts the explanation and the remediation too", () => {
    const result = fail({
      ...finding,
      explanation: "could not authenticate with Bearer abc123def456",
      remediation: {
        summary: "rotate the token",
        command: "curl -H 'Authorization: Bearer abc123def456'",
      },
    });

    expect(result.explanation).not.toContain("abc123def456");
    expect(result.remediation?.command).not.toContain("abc123def456");
  });
});

describe("immutability and determinism", () => {
  it("freezes the result and its nested objects", () => {
    const result = fail({
      ...finding,
      evidence: { detected: "v18.19.0" },
      remediation: { summary: "Upgrade Node.", steps: ["nvm install 20"] },
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.evidence)).toBe(true);
    expect(Object.isFrozen(result.remediation)).toBe(true);
    expect(Object.isFrozen(result.remediation?.steps)).toBe(true);
  });

  it("does not mutate the input it was given", () => {
    const evidence = { detected: "v20.11.1" };
    const input = { ...finding, evidence };

    pass(input);

    expect(evidence).toStrictEqual({ detected: "v20.11.1" });
    expect(input.severity).toBe("CRITICAL");
  });

  it("produces equal results for equal inputs", () => {
    const input = {
      ...finding,
      executedAt: "2025-01-14T09:22:41.117Z",
      evidence: { detected: "v20.11.1" },
    };

    expect(pass(input)).toStrictEqual(pass(input));
  });

  it("sorts evidence keys, so two builds of one object serialise identically", () => {
    const first = pass({ ...finding, evidence: { b: true, a: "x" } });
    const second = pass({ ...finding, evidence: { a: "x", b: true } });

    expect(JSON.stringify(first.evidence)).toBe(
      JSON.stringify(second.evidence),
    );
  });
});
