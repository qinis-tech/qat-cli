/**
 * Unit tests for argument inspection.
 *
 * Inspection is the one surface that must be safe to print, so these tests are organised around a
 * single question: what may leave the process? The four functions answer it differently and
 * deliberately — `toArgv` carries real values because it is the spawn path, while `inspect`,
 * `describe` and `fingerprint` are all expected to remain safe after redaction.
 *
 * Vectors here are hand-built rather than produced by the builder. That is the only way to reach
 * masking at all: the builder emits nothing sensitive today, and a test that could only exercise
 * the public path would leave the mechanism unproven until the day it is first needed.
 */
import { describe, expect, it } from "vitest";

import {
  describeCypressArguments,
  fingerprintCypressArguments,
  inspectCypressArguments,
  REDACTED,
  toArgv,
  type CypressArgumentSegment,
  type CypressArgumentVector,
} from "~/execution/adapters/cypress/arguments/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** One token, with the flag it belongs to inferred from its own spelling. */
function segment(
  token: string,
  role: CypressArgumentSegment["role"],
  origin: CypressArgumentSegment["origin"] = "request-field",
  flag: string | null = token.startsWith("--") ? token : null,
  sensitivity: CypressArgumentSegment["sensitivity"] = "public",
): CypressArgumentSegment {
  const entry: CypressArgumentSegment = Object.freeze({
    token,
    role,
    origin,
    sensitivity,
    flag,
  });
  return entry;
}

/** A sealed vector around the given segments; inspection never reads `byteLength`. */
function vectorOf(
  segments: readonly CypressArgumentSegment[],
): CypressArgumentVector {
  const vector: CypressArgumentVector = Object.freeze({
    segments: Object.freeze([...segments]),
    diagnostics: Object.freeze([]),
    byteLength: segments.reduce(
      (total, entry) => total + entry.token.length + 1,
      0,
    ),
  });
  return vector;
}

/** An ordinary invocation: command, browser, selection. */
function sampleVector(): CypressArgumentVector {
  return vectorOf([
    segment("run", "command", "constant", null),
    segment("--browser", "browser"),
    segment("electron", "browser"),
    segment("--spec", "specifications"),
    segment("cypress/e2e/a.cy.ts,cypress/e2e/b.cy.ts", "specifications"),
  ]);
}

/** An invocation carrying a credential-shaped token, which nothing here may reveal. */
function sensitiveVector(secret: string): CypressArgumentVector {
  return vectorOf([
    segment("run", "command", "constant", null),
    segment("--key", "recording", "request-field", "--key", "sensitive"),
    segment(secret, "recording", "request-field", "--key", "sensitive"),
  ]);
}

/* -------------------------------------------------------------------------- */
/* The spawn path                                                             */
/* -------------------------------------------------------------------------- */

describe("toArgv", () => {
  it("returns the tokens exactly as the process receives them", () => {
    expect(toArgv(sampleVector())).toStrictEqual([
      "run",
      "--browser",
      "electron",
      "--spec",
      "cypress/e2e/a.cy.ts,cypress/e2e/b.cy.ts",
    ]);
  });

  it("carries real values, because it is the spawn path and not a report", () => {
    // The distinction the rest of this file depends on: masking belongs to the surfaces a reader
    // sees, not to the one that starts a process.
    expect(toArgv(sensitiveVector("resolved-secret-value"))).toContain(
      "resolved-secret-value",
    );
  });

  it("returns a frozen array, so a caller cannot reorder the vector between a fingerprint and a spawn", () => {
    const argv = toArgv(sampleVector());

    expect(Object.isFrozen(argv)).toBe(true);
    expect(() => {
      (argv as string[]).push("--evil");
    }).toThrow();
  });

  it("returns an empty array for an empty vector", () => {
    expect(toArgv(vectorOf([]))).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Pairing                                                                    */
/* -------------------------------------------------------------------------- */

describe("inspectCypressArguments", () => {
  it("pairs each flag with the value that follows it", () => {
    const [, browser] = inspectCypressArguments(sampleVector());

    expect(browser).toStrictEqual({
      role: "browser",
      origin: "request-field",
      flag: "--browser",
      value: "electron",
      masked: false,
    });
  });

  it("reports the command token as a group of its own", () => {
    expect(inspectCypressArguments(sampleVector())[0]).toStrictEqual({
      role: "command",
      origin: "constant",
      flag: "run",
      value: null,
      masked: false,
    });
  });

  it("reports a switch with no value", () => {
    const vector = vectorOf([
      segment("run", "command", "constant", null),
      segment("--headed", "mode"),
    ]);

    expect(inspectCypressArguments(vector)[1]).toStrictEqual({
      role: "mode",
      origin: "request-field",
      flag: "--headed",
      value: null,
      masked: false,
    });
  });

  it("preserves the order of the vector", () => {
    expect(
      inspectCypressArguments(sampleVector()).map((entry) => entry.flag),
    ).toStrictEqual(["run", "--browser", "--spec"]);
  });

  it("does not pair a value with a flag of a different role", () => {
    const vector = vectorOf([
      segment("--spec", "specifications"),
      segment("electron", "browser"),
    ]);

    expect(
      inspectCypressArguments(vector).map((entry) => entry.flag),
    ).toStrictEqual(["--spec", "electron"]);
  });

  it("still reports a value that arrived with no flag in front of it", () => {
    // Dropping a token silently would make the inspection less trustworthy than the vector it
    // describes, so an orphan is shown rather than swallowed.
    const vector = vectorOf([segment("orphan", "browser")]);

    expect(inspectCypressArguments(vector)).toStrictEqual([
      {
        role: "browser",
        origin: "request-field",
        flag: "orphan",
        value: null,
        masked: false,
      },
    ]);
  });

  it("pairs by position, so a value that looks like a flag is not attached", () => {
    // A tag value of `--` passes the approved value pattern yet starts with the flag prefix, so the
    // positional rule leaves it unpaired. No supported value begins with `--` today, which is why
    // the rule can stay simple — but this pins the behaviour so a grammar relaxation has to revisit
    // it, at which point grouping should key on `segment.flag` rather than on the token's spelling.
    const vector = vectorOf([
      segment("--tag", "approved-extra", "approved-extra"),
      segment("--", "approved-extra", "approved-extra"),
    ]);

    expect(
      inspectCypressArguments(vector).map((entry) => entry.flag),
    ).toStrictEqual(["--tag", "--"]);
  });

  it("returns frozen entries", () => {
    const inspected = inspectCypressArguments(sampleVector());

    expect(Object.isFrozen(inspected)).toBe(true);
    expect(Object.isFrozen(inspected[0])).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Masking                                                                    */
/* -------------------------------------------------------------------------- */

describe("masking", () => {
  it("replaces both halves of a sensitive group", () => {
    const inspected = inspectCypressArguments(
      sensitiveVector("resolved-secret-value"),
    );

    expect(inspected[1]).toStrictEqual({
      role: "recording",
      origin: "request-field",
      flag: REDACTED,
      value: REDACTED,
      masked: true,
    });
  });

  it("masks the whole group, not just the half that was marked", () => {
    // A flag name beside a secret is a hint about what the secret is for; when either half is
    // sensitive the pair is withheld together.
    const vector = vectorOf([
      segment("--key", "recording", "request-field", "--key", "sensitive"),
      segment("secret", "recording", "request-field", "--key", "public"),
    ]);

    expect(inspectCypressArguments(vector)[0]?.masked).toBe(true);
    expect(inspectCypressArguments(vector)[0]?.value).toBe(REDACTED);
  });

  it("masks a sensitive switch that has no value", () => {
    const vector = vectorOf([
      segment(
        "--credential",
        "recording",
        "request-field",
        "--credential",
        "sensitive",
      ),
    ]);

    expect(inspectCypressArguments(vector)[0]).toStrictEqual({
      role: "recording",
      origin: "request-field",
      flag: REDACTED,
      value: null,
      masked: true,
    });
  });

  it("keeps public groups unmasked when a neighbour is masked", () => {
    const vector = vectorOf([
      segment("run", "command", "constant", null),
      segment("--key", "recording", "request-field", "--key", "sensitive"),
      segment("secret", "recording", "request-field", "--key", "sensitive"),
      segment("--browser", "browser"),
      segment("electron", "browser"),
    ]);

    const inspected = inspectCypressArguments(vector);

    expect(inspected.map((entry) => entry.masked)).toStrictEqual([
      false,
      true,
      false,
    ]);
    expect(inspected[2]?.value).toBe("electron");
  });

  it("leaks nothing into the serialised inspection", () => {
    const serialised = JSON.stringify(
      inspectCypressArguments(sensitiveVector("resolved-secret-value")),
    );

    expect(serialised).not.toContain("resolved-secret-value");
    expect(serialised).toContain(REDACTED);
  });
});

/* -------------------------------------------------------------------------- */
/* Description                                                                */
/* -------------------------------------------------------------------------- */

describe("describeCypressArguments", () => {
  it("names the command and the flags, with values where they are short", () => {
    expect(describeCypressArguments(sampleVector())).toBe(
      "run · --browser electron · --spec 2 selectors",
    );
  });

  it("says so when there is nothing to describe", () => {
    // An empty string would read like a bug; the caller asked for a line about a vector.
    expect(describeCypressArguments(vectorOf([]))).toBe("empty invocation");
  });

  it("counts one selector in the singular", () => {
    const vector = vectorOf([
      segment("--spec", "specifications"),
      segment("cypress/e2e/only.cy.ts", "specifications"),
    ]);

    expect(describeCypressArguments(vector)).toBe("--spec 1 selector");
  });

  it("summarises an override token by its keys, never its values", () => {
    const vector = vectorOf([
      segment("--config", "configuration-override"),
      segment("retries=2,failFast=true", "configuration-override"),
    ]);

    expect(describeCypressArguments(vector)).toBe(
      "--config overridden: retries, failFast",
    );
  });

  it("never prints a selector name", () => {
    // A spec path can carry a customer or feature name; the count answers the same question.
    expect(describeCypressArguments(sampleVector())).not.toContain(
      "login.cy.ts",
    );
    expect(describeCypressArguments(sampleVector())).not.toContain(
      "cypress/e2e",
    );
  });

  it("withholds a sensitive value and says that it did", () => {
    expect(
      describeCypressArguments(sensitiveVector("resolved-secret-value")),
    ).toBe(`run · --key ${REDACTED}`);
  });

  it("leaks nothing into the line", () => {
    const line = describeCypressArguments(
      sensitiveVector("resolved-secret-value"),
    );

    expect(line).not.toContain("resolved-secret-value");
  });

  it("is deterministic", () => {
    expect(describeCypressArguments(sampleVector())).toBe(
      describeCypressArguments(sampleVector()),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Fingerprint                                                                */
/* -------------------------------------------------------------------------- */

describe("fingerprintCypressArguments", () => {
  it("is a lower-case SHA-256 digest", () => {
    expect(fingerprintCypressArguments(sampleVector())).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("is stable for identical vectors", () => {
    expect(fingerprintCypressArguments(sampleVector())).toBe(
      fingerprintCypressArguments(sampleVector()),
    );
  });

  it("changes when a public token changes", () => {
    const other = vectorOf([
      segment("run", "command", "constant", null),
      segment("--browser", "browser"),
      segment("chrome", "browser"),
    ]);

    expect(fingerprintCypressArguments(other)).not.toBe(
      fingerprintCypressArguments(sampleVector()),
    );
  });

  it("changes when the order changes", () => {
    const forward = vectorOf([
      segment("run", "command", "constant", null),
      segment("--headed", "mode"),
      segment("--record", "recording"),
    ]);
    const reversed = vectorOf([
      segment("run", "command", "constant", null),
      segment("--record", "recording"),
      segment("--headed", "mode"),
    ]);

    expect(fingerprintCypressArguments(forward)).not.toBe(
      fingerprintCypressArguments(reversed),
    );
  });

  it("does not change when only a sensitive value changes", () => {
    // The property that makes a fingerprint safe to store: two runs that differ solely in a
    // credential must be indistinguishable to an auditor.
    expect(fingerprintCypressArguments(sensitiveVector("first-secret"))).toBe(
      fingerprintCypressArguments(sensitiveVector("second-secret")),
    );
  });

  it("still distinguishes a sensitive token from a public one", () => {
    const sensitive = vectorOf([
      segment("--key", "recording", "request-field", "--key", "sensitive"),
      segment("a", "recording", "request-field", "--key", "sensitive"),
    ]);
    const publicVector = vectorOf([
      segment("--key", "recording", "request-field", "--key", "public"),
      segment("a", "recording", "request-field", "--key", "public"),
    ]);

    expect(fingerprintCypressArguments(sensitive)).not.toBe(
      fingerprintCypressArguments(publicVector),
    );
  });

  it("fingerprints an empty vector without throwing", () => {
    expect(fingerprintCypressArguments(vectorOf([]))).toMatch(/^[0-9a-f]{64}$/);
  });
});

/* -------------------------------------------------------------------------- */
/* Invariants                                                                 */
/* -------------------------------------------------------------------------- */

describe("what inspection promises beyond its output", () => {
  it("never throws, whatever the vector contains", () => {
    const vectors = [
      vectorOf([]),
      vectorOf([segment("run", "command", "constant", null)]),
      vectorOf([segment("--", "approved-extra", "approved-extra")]),
      vectorOf([segment("", "browser", "request-field", null)]),
      vectorOf([segment("🚀", "browser", "request-field", null)]),
    ];

    for (const vector of vectors) {
      expect(() => toArgv(vector)).not.toThrow();
      expect(() => inspectCypressArguments(vector)).not.toThrow();
      expect(() => describeCypressArguments(vector)).not.toThrow();
      expect(() => fingerprintCypressArguments(vector)).not.toThrow();
    }
  });

  it("does not mutate the vector it was given", () => {
    const vector = sampleVector();
    const before = vector.segments.map((entry) => entry.token);

    toArgv(vector);
    inspectCypressArguments(vector);
    describeCypressArguments(vector);
    fingerprintCypressArguments(vector);

    expect(vector.segments.map((entry) => entry.token)).toStrictEqual(before);
  });
});
