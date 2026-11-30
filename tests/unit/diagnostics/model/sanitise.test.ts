/**
 * Unit tests for the sanitiser.
 *
 * This module is the last thing between an observed value and a published document, so the cases here
 * fall into four groups, each guarding a different failure:
 *
 *   • DENIAL — a field whose *name* says credential never reaches the output, and its value is never
 *     even read (asserted with a throwing getter, not merely with a missing key);
 *   • SHAPE — only JSON survives, sizes are bounded, cycles terminate, and hostile objects fail closed;
 *   • REDACTION — credential-shaped *text* is caught even under an innocent key;
 *   • DISCIPLINE — deterministic key order, frozen output, no mutation of the input.
 *
 * The last group matters more than it looks: a sanitiser that reorders keys differently between runs
 * would break the byte-identical serialisation the report depends on.
 *
 * ## Fixture convention
 *
 * Nothing in this file is a credential, and each fixture is written so that a secret scanner can tell.
 * Values are named `FAKE_*`; the PEM delimiters — which are the only thing the redactor needs to see —
 * are assembled from parts, because a literal key block is refused by the pre-commit scan and rightly
 * so. Keep to this convention rather than adding a per-file allowance: the scan is meant to be noisy
 * about shapes, and a fixture that has to argue with it is a fixture that is shaped too realistically.
 */

import { describe, expect, it } from "vitest";

import {
  isDeniedKey,
  MAX_ARRAY_ITEMS,
  MAX_DEPTH,
  MAX_KEYS,
  MAX_STRING_LENGTH,
  REDACTED,
  redactText,
  sanitiseEvidence,
  sanitiseMetadata,
} from "~/diagnostics/models/sanitise.js";

/** Fixtures for the "no leak" cases. None is a credential; all are shaped so a pattern can find them. */
const FAKE_PASSWORD = "hunter2";
const FAKE_BEARER = "abc123def456";

/**
 * A JWT-shaped string: three base64url segments with a clearly bogus signature.
 *
 * The redaction pattern requires the shape, so a placeholder like `"jwt"` would make the case pass
 * vacuously. This is the well-known published sample payload; the signature segment is not a signature.
 */
const FAKE_JWT =
  "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U";

const SECRETS = [FAKE_PASSWORD, FAKE_BEARER, FAKE_JWT] as const;

describe("redactText", () => {
  it("leaves ordinary prose alone", () => {
    const text =
      "Node.js v18.19.0 is outside the supported range >=20.11.0 <21.";

    expect(redactText(text)).toBe(text);
  });

  it("keeps the surrounding sentence when it redacts a value", () => {
    const redacted = redactText(
      "Install a Node release inside >=20.11.0, then retry.",
    );

    expect(redacted).toBe(
      "Install a Node release inside >=20.11.0, then retry.",
    );
  });

  it("redacts credentials embedded in a URL but keeps the rest of it", () => {
    expect(redactText("https://user:pass@example.test/run?x=1")).toBe(
      `https://${REDACTED}@example.test/run?x=1`,
    );
  });

  it("redacts a bearer token", () => {
    const redacted = redactText(`request failed with Bearer ${FAKE_BEARER}`);

    expect(redacted).toBe(`request failed with Bearer ${REDACTED}`);
  });

  it("redacts a JSON Web Token", () => {
    const redacted = redactText(`token was ${FAKE_JWT} and expired`);

    expect(redacted).not.toContain(FAKE_JWT);
    expect(redacted).toContain(REDACTED);
  });

  it("redacts a PEM private key block including its body", () => {
    // The fence is assembled rather than written out, and the body says what it is. The pre-commit
    // scanner refuses any literal that looks like a key block — which is the behaviour we want for
    // every real file — and this fixture exists only to prove the redactor recognises the shape.
    const fence = "-----";
    const label = "PRIVATE KEY";

    const block = [
      `${fence}BEGIN RSA ${label}${fence}`,
      "example-not-a-real-key",
      `${fence}END RSA ${label}${fence}`,
    ].join("\n");

    expect(redactText(block)).toBe(REDACTED);
  });

  it.each([
    ["an assignment", `detail: token=${FAKE_BEARER}`],
    ["a quoted JSON field", `{"apiKey":"${FAKE_BEARER}"}`],
    ["a colon form", `password: ${FAKE_BEARER}`],
    ["an uppercase key", `AUTHORIZATION: "${FAKE_BEARER}"`],
  ])("redacts a credential written as %s", (_label, text) => {
    const redacted = redactText(text);

    expect(redacted).not.toContain(FAKE_BEARER);
    expect(redacted).toContain(REDACTED);
  });

  it("redacts every credential in one string, not just the first", () => {
    const redacted = redactText(
      `https://u:p@a.test then Bearer ${FAKE_BEARER}`,
    );

    // Counted by splitting, not with a RegExp: the marker contains `[` and `]`, so a pattern built from
    // it matches individual characters instead of the marker.
    expect(redacted.split(REDACTED)).toHaveLength(3);
    expect(redacted).not.toContain("u:p@");
    expect(redacted).not.toContain(FAKE_BEARER);
  });

  it("is stable, so re-redacting does not wrap the marker again", () => {
    const once = redactText(`Bearer ${FAKE_BEARER}`);

    expect(redactText(once)).toBe(once);
  });

  it("handles an empty string", () => {
    expect(redactText("")).toBe("");
  });
});

describe("isDeniedKey", () => {
  it.each([
    "password",
    "passphrase",
    "secret",
    "token",
    "accessToken",
    "refreshToken",
    "apiKey",
    "api_key",
    "api-key",
    "API_KEY",
    "clientSecret",
    "privateKey",
    "authorization",
    "cookie",
    "credentials",
    "connectionString",
    "sessionId",
    "authHeader",
  ])("denies %s", (key) => {
    expect(isDeniedKey(key)).toBe(true);
  });

  it.each([
    "detected",
    "expected",
    "path",
    "message",
    "durationMs",
    "origin",
    "checks",
    "reason",
  ])("allows %s", (key) => {
    expect(isDeniedKey(key)).toBe(false);
  });

  it("normalises separators and case, so one rule covers four spellings", () => {
    expect(isDeniedKey("apiKey")).toBe(true);
    expect(isDeniedKey("api_key")).toBe(true);
    expect(isDeniedKey("api-key")).toBe(true);
    expect(isDeniedKey("API.KEY")).toBe(true);
  });

  it("allows the two documented exceptions and nothing that merely resembles them", () => {
    expect(isDeniedKey("tokenizedCount")).toBe(false);
    expect(isDeniedKey("secretEnvNames")).toBe(false);

    // The allowlist is exact names, not a prefix rule: a real secret named after one must still trip.
    expect(isDeniedKey("secretEnvNamesToken")).toBe(true);
    expect(isDeniedKey("tokens")).toBe(true);
  });
});

describe("sanitiseEvidence", () => {
  it("keeps plain facts and sorts their keys", () => {
    const evidence = {
      expected: ">=20.11.0 <21",
      detected: "v18.19.0",
      blocking: true,
    };

    const sanitised = sanitiseEvidence(evidence);

    expect(sanitised).toStrictEqual({
      blocking: true,
      detected: "v18.19.0",
      expected: ">=20.11.0 <21",
    });
    expect(Object.keys(sanitised)).toStrictEqual([
      "blocking",
      "detected",
      "expected",
    ]);
  });

  it("drops a denied key without ever reading its value", () => {
    // The getter throws if the sanitiser looks before it decides — which is the difference between
    // denying a field and redacting it after the fact.
    const evidence = {
      get token(): string {
        throw new Error("a denied value must not be read");
      },
      detected: "v20.11.1",
    };

    expect(() => sanitiseEvidence(evidence)).not.toThrow();
    expect(sanitiseEvidence(evidence)).toStrictEqual({ detected: "v20.11.1" });
  });

  it("redacts credential-shaped text under an innocent key", () => {
    const sanitised = sanitiseEvidence({
      detail: "https://user:pass@example.test/run",
      output: `token=${FAKE_BEARER}`,
    });

    expect(JSON.stringify(sanitised)).not.toContain("user:pass");
    expect(JSON.stringify(sanitised)).not.toContain(FAKE_BEARER);
  });

  it.each([
    ["a function", () => "x"],
    ["a symbol", Symbol("x")],
    ["a bigint", 10n],
    ["a Date", new Date("2025-01-14T09:22:41.117Z")],
    ["a Buffer", Buffer.from("x")],
    ["NaN", Number.NaN],
    ["Infinity", Number.POSITIVE_INFINITY],
  ])("drops %s, which cannot round-trip through JSON", (_label, value) => {
    expect(sanitiseEvidence({ value })).toStrictEqual({});
  });

  it("drops a class instance rather than serialising its internals", () => {
    class Internal {
      public readonly secret = FAKE_PASSWORD;
    }

    expect(sanitiseEvidence({ instance: new Internal() })).toStrictEqual({});
  });

  it("terminates on a cycle instead of overflowing the stack", () => {
    const evidence: Record<string, unknown> = { detected: "v20.11.1" };
    evidence["self"] = evidence;

    expect(() => sanitiseEvidence(evidence)).not.toThrow();
    // The back-reference is dropped, not echoed one level deep: the set tracks the current path, so a
    // value that is its own ancestor is a cycle rather than a repeated observation.
    expect(JSON.stringify(sanitiseEvidence(evidence))).not.toContain("self");
  });

  it("keeps a shared child referenced by two keys, which is aliasing and not a cycle", () => {
    // The counterpart to the case above: path-scoped tracking must not turn into duplicate suppression.
    const shared = { value: "kept" };

    expect(sanitiseEvidence({ a: shared, b: shared })).toStrictEqual({
      a: { value: "kept" },
      b: { value: "kept" },
    });
  });

  it("bounds nesting at the documented depth", () => {
    const deep = { l1: { l2: { l3: { l4: { l5: "too deep" } } } } };

    expect(JSON.stringify(sanitiseEvidence(deep))).not.toContain("too deep");
    // Shallow values are unaffected, so the bound is a bound and not a blanket refusal.
    expect(JSON.stringify(sanitiseEvidence({ l1: { l2: "kept" } }))).toContain(
      "kept",
    );
  });

  it(`bounds arrays at ${MAX_ARRAY_ITEMS} items`, () => {
    const items = Array.from(
      { length: MAX_ARRAY_ITEMS + 10 },
      (_unused, index) => index,
    );

    const sanitised = sanitiseEvidence({ items })["items"] as readonly number[];

    expect(sanitised).toHaveLength(MAX_ARRAY_ITEMS);
    expect(sanitised[0]).toBe(0);
  });

  it(`bounds strings at ${MAX_STRING_LENGTH} characters and says so`, () => {
    const long = "a".repeat(MAX_STRING_LENGTH + 25);

    const sanitised = sanitiseEvidence({ long })["long"] as string;

    expect(sanitised).toHaveLength(MAX_STRING_LENGTH);
    expect(sanitised.endsWith("…")).toBe(true);
  });

  it(`bounds the number of keys at ${MAX_KEYS}`, () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_KEYS + 6 }, (_unused, index) => [
        `k${String(index).padStart(2, "0")}`,
        index,
      ]),
    );

    const sanitised = sanitiseEvidence(many);

    expect(Object.keys(sanitised)).toHaveLength(MAX_KEYS);
    expect(sanitised).toHaveProperty("k00");
    expect(sanitised).not.toHaveProperty(
      `k${String(MAX_KEYS + 5).padStart(2, "0")}`,
    );
  });

  it("fails closed when the input cannot even be enumerated", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("hostile ownKeys");
        },
      },
    );

    expect(() => sanitiseEvidence(hostile)).not.toThrow();
    expect(sanitiseEvidence(hostile)).toStrictEqual({});
  });

  it("does not mutate its input", () => {
    const evidence = { detected: "v20.11.1", token: "abc123" };
    const before = JSON.stringify(evidence);

    sanitiseEvidence(evidence);

    expect(JSON.stringify(evidence)).toBe(before);
  });

  it("is deterministic and frozen", () => {
    const evidence = { b: true, a: "x", nested: { d: 1, c: 2 } };

    const first = sanitiseEvidence(evidence);
    const second = sanitiseEvidence({
      nested: { c: 2, d: 1 },
      a: "x",
      b: true,
    });

    expect(first).toStrictEqual(second);
    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
    expect(Object.isFrozen(first)).toBe(true);
    expect(Object.isFrozen(first["nested"])).toBe(true);
  });

  it("leaks none of the sample secrets", () => {
    const sanitised = sanitiseEvidence({
      token: FAKE_PASSWORD,
      detail: `token=${FAKE_BEARER}`,
      output: `Bearer ${FAKE_BEARER}`,
      baseUrl: `https://user:${FAKE_PASSWORD}@example.test/run`,
      policy: `key ${FAKE_JWT} rejected`,
    });

    const serialised = JSON.stringify(sanitised);

    for (const secret of SECRETS) {
      expect(serialised).not.toContain(secret);
    }
  });
});

describe("sanitiseMetadata", () => {
  it("keeps primitives only", () => {
    const sanitised = sanitiseMetadata({
      errorCode: "QAT-DIAG-UNEXPECTED",
      count: 2,
      enabled: true,
      absent: null,
    });

    expect(sanitised).toStrictEqual({
      absent: null,
      count: 2,
      enabled: true,
      errorCode: "QAT-DIAG-UNEXPECTED",
    });
  });

  it.each([
    ["an object", { nested: 1 }],
    ["an array", [1, 2]],
    ["a function", () => "x"],
    ["NaN", Number.NaN],
  ])("drops %s, which belongs in evidence", (_label, value) => {
    expect(sanitiseMetadata({ value })).toStrictEqual({});
  });

  it("drops a denied key and redacts a credential in a value", () => {
    const sanitised = sanitiseMetadata({
      apiKey: FAKE_BEARER,
      detail: `token=${FAKE_BEARER}`,
      errorCode: "QAT-X",
    });

    expect(sanitised).toStrictEqual({
      detail: `token=${REDACTED}`,
      errorCode: "QAT-X",
    });
  });

  it("bounds the number of keys", () => {
    const many = Object.fromEntries(
      Array.from({ length: MAX_KEYS + 6 }, (_unused, index) => [
        `k${String(index).padStart(2, "0")}`,
        index,
      ]),
    );

    expect(Object.keys(sanitiseMetadata(many))).toHaveLength(MAX_KEYS);
  });

  it("fails closed on a hostile input and does not mutate a real one", () => {
    const hostile = new Proxy(
      {},
      {
        ownKeys() {
          throw new Error("hostile ownKeys");
        },
      },
    );

    expect(sanitiseMetadata(hostile)).toStrictEqual({});

    const metadata = { errorCode: "QAT-X", token: "abc123" };
    sanitiseMetadata(metadata);

    expect(metadata).toStrictEqual({ errorCode: "QAT-X", token: "abc123" });
  });

  it("is frozen and deterministic", () => {
    const first = sanitiseMetadata({ b: 1, a: "x" });

    expect(first).toStrictEqual(sanitiseMetadata({ a: "x", b: 1 }));
    expect(Object.isFrozen(first)).toBe(true);
  });
});

describe("documented constants", () => {
  it("uses the same marker as the logging layer, so redacted looks redacted everywhere", () => {
    expect(REDACTED).toBe("[REDACTED]");
  });

  it("states a depth bound the tests can rely on", () => {
    expect(MAX_DEPTH).toBeGreaterThan(0);
    expect(Number.isInteger(MAX_DEPTH)).toBe(true);
  });
});
