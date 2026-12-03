/**
 * Short, stable identities for values that must be referenced without being stored.
 *
 * Two consumers, one requirement. The invocation fingerprint needs to name "exactly
 * what we launched" in a form that is safe to print and compare; an output reference
 * needs to prove "this is the same capture" long after the content is gone. Both want
 * a digest, and both want it computed the same way, so the computation lives here
 * rather than being re-derived next to each caller.
 *
 * ## What a digest is, and what it is not
 *
 * A digest answers *is this the same?* It does not answer *what was it?* — and it is
 * not a way to hide anything. Hashing a low-entropy value such as a short token,
 * a password or a hostname is reversible by guesswork, so a digest must never be used
 * as a substitute for the redaction that already happens before a secret reaches a
 * value. It is a comparison tool, not a curtain.
 *
 * ## Scope
 *
 * For values and small captures only. These helpers take the whole input in one call,
 * which means the input is held in memory twice; a multi-megabyte log should be hashed
 * by streaming at the point it is written, not routed through here.
 *
 * Node-only, like the rest of the tool. Nothing else in the module: no state, no cache,
 * no configuration.
 */
import { createHash } from "node:crypto";

/** Length of a lower-case SHA-256 hex digest. Named so comparisons need no literal. */
export const SHA256_HEX_LENGTH = 64;

/**
 * A digest is accepted in exactly one spelling.
 *
 * Lower-case hex, always 64 characters. Accepting mixed case would make two digests of
 * the same bytes compare unequal, which is the one thing a digest exists to prevent.
 */
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

/** Digest of a string, encoded as UTF-8 so the result does not depend on the platform. */
export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/**
 * Digest of raw bytes.
 *
 * Used for captured streams, which are bytes before they are text: a capture may be
 * truncated mid-character, and decoding it first would silently change what was
 * actually produced.
 */
export function sha256OfBytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Digest of an ordered list of parts, made unambiguous by length prefixes.
 *
 * Joining with a separator alone would collide across boundaries: `["ab", "c"]` and
 * `["a", "bc"]` both become `a|bc`. Prefixing each part with its own length removes
 * that class of collision without needing an escape mechanism, and it keeps working
 * when a part itself contains the separator.
 *
 * Order is significant and is *not* normalised here. A caller that wants
 * order-insensitive identity must sort its parts first, because only the caller knows
 * which differences matter — argument order decides what Cypress runs, while
 * environment variable order does not.
 */
export function sha256OfParts(parts: readonly string[]): string {
  const canonical = parts.map((part) => `${part.length}:${part}`).join("|");
  return sha256Hex(canonical);
}

/**
 * True when a value is a well-formed lower-case SHA-256 digest.
 *
 * Exists so a stored reference can be validated at its boundary — a digest that was
 * truncated by a column width, upper-cased by a database, or invented by a test is a
 * broken reference, and "not 64 lower-case hex characters" is the whole test for it.
 */
export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

/**
 * The leading characters of a digest, for log lines and summaries.
 *
 * Twelve characters is enough to recognise a value in a log and far too few to be
 * confused with the digest itself. The length is clamped rather than trusted, so a
 * careless caller cannot produce a "short" digest that is the whole thing.
 *
 * @param digest A digest already validated with `isSha256Hex`.
 * @param length How many leading characters to keep; clamped to 1–64.
 */
export function shortDigest(digest: string, length = 12): string {
  const clamped = Math.min(Math.max(Math.trunc(length), 1), SHA256_HEX_LENGTH);
  return digest.slice(0, clamped);
}
