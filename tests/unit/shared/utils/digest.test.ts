/**
 * Unit tests for the digest helpers.
 *
 * These functions produce identities that end up in stored records and log lines, so the tests lean
 * on two kinds of evidence rather than on self-comparison. **Known-answer vectors** prove the
 * functions agree with the algorithm the rest of the world uses; **canonicalisation assertions**
 * prove that two different inputs cannot produce the same digest by accident, which is the failure
 * a "does it look like hex" test would never catch.
 *
 * The one thing deliberately *not* tested here is rediscovering `node:crypto`. The published vectors
 * below are what pins the algorithm; asserting against a second call to the same library would only
 * assert that the library is deterministic.
 */
import { describe, expect, it } from "vitest";

import {
  isSha256Hex,
  SHA256_HEX_LENGTH,
  sha256Hex,
  sha256OfBytes,
  sha256OfParts,
  shortDigest,
} from "~/shared/utils/digest.js";

/* -------------------------------------------------------------------------- */
/* Known answers                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Published SHA-256 vectors.
 *
 * Three of them, because each catches a different mistake: the empty string catches a digest that
 * hashes nothing, `abc` is the NIST example everyone uses, and `hello` is the case a hand-rolled
 * implementation most often gets wrong at the padding boundary.
 */
const VECTORS: readonly (readonly [string, string])[] = [
  ["", "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"],
  ["abc", "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"],
  ["hello", "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824"],
];

const encoder = new TextEncoder();

/* -------------------------------------------------------------------------- */
/* sha256Hex                                                                   */
/* -------------------------------------------------------------------------- */

describe("sha256Hex", () => {
  it.each(VECTORS)("matches the published digest of %o", (input, expected) => {
    expect(sha256Hex(input)).toBe(expected);
  });

  it("produces a lower-case digest of the documented length", () => {
    const digest = sha256Hex("anything");

    expect(digest).toHaveLength(SHA256_HEX_LENGTH);
    expect(digest).toBe(digest.toLowerCase());
  });

  it("is case-sensitive about its input", () => {
    expect(sha256Hex("a")).not.toBe(sha256Hex("A"));
  });

  it("is deterministic", () => {
    expect(sha256Hex("repeatable")).toBe(sha256Hex("repeatable"));
  });

  it("handles input longer than a single block", () => {
    const long = "x".repeat(10_000);

    expect(sha256Hex(long)).toHaveLength(SHA256_HEX_LENGTH);
    expect(sha256Hex(long)).not.toBe(sha256Hex(`${long}y`));
  });

  it("encodes as UTF-8 rather than as UTF-16", () => {
    // A digest taken over UTF-16 code units would differ from every other tool's answer for the
    // same text, which is the whole risk of hashing a JavaScript string.
    expect(sha256Hex("café")).toBe(sha256Hex("caf\u00e9"));
    expect(sha256Hex("café")).not.toBe(sha256Hex("cafe"));
  });
});

/* -------------------------------------------------------------------------- */
/* sha256OfBytes                                                               */
/* -------------------------------------------------------------------------- */

describe("sha256OfBytes", () => {
  it.each(VECTORS)("agrees with the string path for %o", (input, expected) => {
    // The cheapest proof that the two entry points agree on encoding: if either changes, this fails.
    expect(sha256OfBytes(encoder.encode(input))).toBe(expected);
  });

  it("hashes an empty byte array exactly as it hashes the empty string", () => {
    expect(sha256OfBytes(new Uint8Array([]))).toBe(sha256Hex(""));
  });

  it("hashes bytes rather than their textual form", () => {
    // `0x00` is the NUL byte; "0" is the character. A digest of the stringified value would collide.
    expect(sha256OfBytes(new Uint8Array([0]))).not.toBe(sha256Hex("0"));
    expect(sha256OfBytes(new Uint8Array([0]))).toBe(sha256Hex("\u0000"));
  });

  it("distinguishes a one-byte difference", () => {
    expect(sha256OfBytes(new Uint8Array([1, 2, 3]))).not.toBe(
      sha256OfBytes(new Uint8Array([1, 2, 4])),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* sha256OfParts                                                               */
/* -------------------------------------------------------------------------- */

describe("sha256OfParts", () => {
  it("hashes the empty string when there are no parts", () => {
    expect(sha256OfParts([])).toBe(sha256Hex(""));
  });

  it("uses a length-prefixed canonical form", () => {
    // Stated rather than inferred: the canonical form is `<length>:<part>` joined by `|`, so a
    // single canonical string can be asserted directly instead of only comparing digests.
    expect(sha256OfParts(["ab", "c"])).toBe(sha256Hex("2:ab|1:c"));
  });

  it("does not collide across part boundaries", () => {
    // The failure mode a plain `join("|")` has: both become `a|bc`.
    expect(sha256OfParts(["ab", "c"])).not.toBe(sha256OfParts(["a", "bc"]));
  });

  it("does not collide with a part that contains the separator", () => {
    expect(sha256OfParts(["a|b"])).not.toBe(sha256OfParts(["a", "b"]));
  });

  it("does not collide with a part that looks like a length prefix", () => {
    expect(sha256OfParts(["1:a"])).not.toBe(sha256OfParts(["a"]));
  });

  it("is order-sensitive, and says so rather than sorting", () => {
    // Callers sort when order does not matter; the helper must not hide that decision.
    expect(sha256OfParts(["a", "b"])).not.toBe(sha256OfParts(["b", "a"]));
  });

  it("keeps surrogate pairs distinct from their halves", () => {
    // `"😀".length` is 2, so the prefix counts UTF-16 units — stable, but worth pinning because it
    // means an astral character and its two halves cannot collide.
    expect(sha256OfParts(["😀"])).not.toBe(sha256OfParts(["\uD83D", "\uDE00"]));
  });

  it("is deterministic and does not modify its input", () => {
    const parts = ["one", "two"];
    const snapshot = [...parts];

    expect(sha256OfParts(parts)).toBe(sha256OfParts(parts));
    expect(parts).toStrictEqual(snapshot);
  });

  it("distinguishes a trailing empty part from none at all", () => {
    expect(sha256OfParts([""])).not.toBe(sha256OfParts([]));
    expect(sha256OfParts(["a", ""])).not.toBe(sha256OfParts(["a"]));
  });
});

/* -------------------------------------------------------------------------- */
/* isSha256Hex                                                                 */
/* -------------------------------------------------------------------------- */

describe("isSha256Hex", () => {
  it("accepts a digest the module itself produced", () => {
    expect(isSha256Hex(sha256Hex("round trip"))).toBe(true);
  });

  it("accepts the all-zero digest, because it is a well-formed value", () => {
    expect(isSha256Hex("0".repeat(SHA256_HEX_LENGTH))).toBe(true);
  });

  it.each([
    ["one character short", "a".repeat(SHA256_HEX_LENGTH - 1)],
    ["one character long", "a".repeat(SHA256_HEX_LENGTH + 1)],
    ["upper case", "A".repeat(SHA256_HEX_LENGTH)],
    ["mixed case", `${"a".repeat(SHA256_HEX_LENGTH - 1)}A`],
    ["a non-hex character", `${"a".repeat(SHA256_HEX_LENGTH - 1)}g`],
    ["a prefix marker", `sha256:${"a".repeat(57)}`],
    ["empty", ""],
  ])("rejects %s", (_label, value) => {
    expect(isSha256Hex(value)).toBe(false);
  });

  it.each([[null], [undefined], [12], [{}], [[]], [true]])(
    "rejects the non-string %o",
    (value) => {
      expect(isSha256Hex(value)).toBe(false);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* shortDigest                                                                 */
/* -------------------------------------------------------------------------- */

describe("shortDigest", () => {
  const digest = sha256Hex("shorten me");

  it("keeps twelve characters by default", () => {
    const short = shortDigest(digest);

    expect(short).toHaveLength(12);
    expect(digest.startsWith(short)).toBe(true);
  });

  it("honours an explicit length", () => {
    expect(shortDigest(digest, 8)).toBe(digest.slice(0, 8));
  });

  it.each([
    [0, 1],
    [-5, 1],
    [1, 1],
    [12.7, 12],
    [SHA256_HEX_LENGTH, SHA256_HEX_LENGTH],
    [999, SHA256_HEX_LENGTH],
  ])("clamps a length of %s to %s characters", (requested, expected) => {
    // Clamped rather than trusted: the caller's number only ever feeds a log line, and a "short"
    // digest that turned out to be the whole thing would defeat the point of shortening it.
    expect(shortDigest(digest, requested)).toHaveLength(expected);
  });

  it("never returns anything but a prefix of the digest it was given", () => {
    for (const length of [0, 1, 12, 63, 64, 999]) {
      expect(digest.startsWith(shortDigest(digest, length))).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("what the digest helpers promise beyond their output", () => {
  it("does not add anything to the response that a reader would have to strip", () => {
    // Digests are compared, stored and printed. Any decoration here would become a bug in three
    // places at once, so the shape is asserted once, here.
    expect(sha256Hex("shape")).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stays inside its budget for a large batch", () => {
    const started = performance.now();

    for (let index = 0; index < 10_000; index += 1) {
      sha256Hex(`part-${index}`);
    }

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
