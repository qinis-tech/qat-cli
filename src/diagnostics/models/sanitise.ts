/**
 * Sanitisation for everything that leaves the model.
 *
 * Results are printed, persisted, exported as JSON and pasted into issue
 * trackers. That makes them a publication channel, and a publication channel
 * needs a post room rather than good intentions. This module is the post room:
 * one place, on the single path out, with tests that inject secrets and assert
 * they never appear.
 *
 * Two independent layers, because either one alone has a blind spot:
 *
 *   1. KEY DENYLIST — a field whose *name* says it holds a credential is dropped
 *      before its value is even looked at. Cheap, and catches the common
 *      accident where someone adds `evidence: { token: … }`.
 *
 *   2. VALUE PATTERNS — every surviving string is scanned for credential-shaped
 *      text: credentials embedded in a URL, bearer tokens, JWTs and PEM blocks.
 *      This catches the secret that arrived under an innocent key such as
 *      `detail`, `output` or `baseUrl`.
 *
 * ### What this cannot do, stated plainly
 *
 * The logging layer's redaction is *path-based*: it is handed a list of object
 * paths and a censor token, and the logger applies it while serialising. It
 * exposes no function that transforms an arbitrary string, so there is nothing
 * here to delegate to — and more importantly, no way for this module to know
 * which *values* were registered as secrets.
 *
 * That is why the real defence is upstream: evidence must not contain secrets in
 * the first place. This module is a safety net, and a safety net is not a design.
 * If a value is secret, the fix is to stop recording it, not to censor it here.
 *
 * The module never throws. Diagnostic code is the last place that should fail
 * while reporting a failure, so every entry point degrades to a safe value: a
 * dropped field, a censor token, or an empty object.
 */

import { REDACTION_CENSOR } from "../../core/logging/redaction.js";

import type {
  DiagnosticEvidence,
  DiagnosticMetadata,
  JsonPrimitive,
  JsonValue,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Placeholder substituted for anything we refuse to publish.
 *
 * Borrowed from the logging layer's censor token so a redacted value looks the
 * same in a terminal, in a log file and in a published JSON report. Two
 * different spellings of "redacted" is how someone concludes one of them is a
 * real value.
 */
export const REDACTED = REDACTION_CENSOR;

/**
 * Bounds. Evidence is a handful of observed facts, not a document store; these
 * caps keep a single finding small enough to print, store and diff, and stop a
 * hostile or buggy producer from turning a result into a payload.
 */
export const MAX_DEPTH = 4;
export const MAX_ARRAY_ITEMS = 50;
export const MAX_STRING_LENGTH = 2_000;
export const MAX_KEYS = 64;

/* -------------------------------------------------------------------------- */
/* Key denylist                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Field names whose presence implies a credential.
 *
 * Matched against the normalised key — separators stripped, lower-cased — so `api-key`, `apiKey`,
 * `API_KEY` and `api.key` all trip the same rule. Erring towards denial is deliberate: a false
 * positive costs one unhelpful evidence field, and a false negative costs a credential in a public
 * issue.
 */
const DENIED_KEY_PATTERN =
  /(pass(word|phrase|wd)?|secret|token|apikey|accesskey|privatekey|authorization|authheader|cookie|credential|connectionstring|sessionid|bearer|clientsecret)/;

/**
 * Denylisted keys that are nonetheless legitimate in our own evidence.
 *
 * An explicit, short allowlist is safer than loosening the pattern: each entry is a decision someone
 * made on purpose and can review later.
 */
const KEY_ALLOWLIST: ReadonlySet<string> = new Set([
  "tokenizedcount", // a count, not a token
  "secretenvnames", // names of variables we must NOT read values of
]);

/* -------------------------------------------------------------------------- */
/* Value patterns                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Credential shapes redacted from strings.
 *
 * These are shape-based, not value-based: they find a credential nobody registered, which is exactly
 * the case that produces a leak from a path, a URL or a message someone interpolated. Each pattern is
 * anchored tightly enough to avoid carving up ordinary prose.
 */
const VALUE_PATTERNS: readonly {
  readonly pattern: RegExp;
  readonly replacement: string;
}[] = Object.freeze([
  // scheme://user:password@host → scheme://[REDACTED]@host
  {
    pattern: /(\b[a-z][a-z0-9+.-]*:\/\/)[^\s/@]+:[^\s/@]+@/gi,
    replacement: `$1${REDACTED}@`,
  },
  // Authorization: Bearer <token>
  {
    pattern: /(\bbearer\s+)[A-Za-z0-9._~+/-]+=*/gi,
    replacement: `$1${REDACTED}`,
  },
  // JSON Web Tokens: three base64url segments
  {
    pattern: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}/g,
    replacement: REDACTED,
  },
  // PEM private key blocks, body included
  {
    pattern:
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    replacement: REDACTED,
  },
  // name=value and name: value assignments, including the quoted JSON form.
  //
  // The quote may sit on EITHER side of the separator: `token=…`, `"token": "…"`, `apiKey: "…"`.
  // Both optional quotes are captured with the key so the replacement leaves the value slot
  // well-formed, and the value class stops at whitespace, separators and quotes, so a closing quote
  // or brace survives and the surrounding structure stays parseable.
  {
    pattern:
      /(\b(?:token|secret|password|passwd|pwd|api[-_]?key|access[-_]?key|client[-_]?secret|authorization)\s*["']?\s*[=:]\s*["']?)[^\s&;,"'}]+/gi,
    replacement: `$1${REDACTED}`,
  },
]);

/* -------------------------------------------------------------------------- */
/* Public API                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Scrubs credential-shaped text from a single string.
 *
 * Used for messages, explanations, remediation text and every evidence value —
 * including fields whose names we consider safe. The cost of a second pass over a
 * short string is nothing next to the cost of a leaked credential in a public
 * issue.
 */
export function redactText(value: string): string {
  try {
    return VALUE_PATTERNS.reduce<string>(
      (text, { pattern, replacement }) => text.replace(pattern, replacement),
      value,
    );
  } catch {
    // Failing open would be a leak. If scrubbing itself breaks, publish nothing.
    return REDACTED;
  }
}

/** True when a key name implies a credential. Exposed for the property tests. */
export function isDeniedKey(key: string): boolean {
  const normalised = key.replace(/[-_.\s]/g, "").toLowerCase();

  return !KEY_ALLOWLIST.has(normalised) && DENIED_KEY_PATTERN.test(normalised);
}

/**
 * Sanitises observed evidence.
 *
 * Returns a frozen, JSON-only object with denied keys removed, every string
 * scrubbed, and all sizes bounded. Keys are sorted so the serialised form of a
 * result does not depend on the order a check happened to build its object —
 * that is what makes snapshot tests and report diffs meaningful.
 */
export function sanitiseEvidence(
  evidence: Readonly<Record<string, unknown>>,
): DiagnosticEvidence {
  try {
    const output: Record<string, JsonValue> = {};

    // One set for the whole walk, with the root already in it. A field pointing back at the record
    // itself is a cycle, and must be dropped rather than echoed one level deep — which is what happened
    // while each top-level key got its own set.
    const seen = new WeakSet<object>([evidence]);

    for (const key of Object.keys(evidence).sort().slice(0, MAX_KEYS)) {
      if (isDeniedKey(key)) continue;

      const value = sanitiseValue(evidence[key], 1, seen);

      if (value !== undefined) output[key] = value;
    }

    return Object.freeze(output);
  } catch {
    return Object.freeze({});
  }
}

/**
 * Sanitises primitive metadata.
 *
 * Primitives only: nested structure belongs in evidence, where the depth and
 * array bounds apply. A non-primitive here is a producer bug, and dropping it is
 * more honest than coercing an object into a string nobody can interpret.
 */
export function sanitiseMetadata(
  metadata: Readonly<Record<string, unknown>>,
): DiagnosticMetadata {
  try {
    const output: Record<string, JsonPrimitive> = {};

    for (const key of Object.keys(metadata).sort().slice(0, MAX_KEYS)) {
      if (isDeniedKey(key)) continue;

      const value = sanitisePrimitive(metadata[key]);
      if (value !== undefined) output[key] = value;
    }

    return Object.freeze(output);
  } catch {
    return Object.freeze({});
  }
}

/* -------------------------------------------------------------------------- */
/* Internals                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Converts an arbitrary value into a JSON value, or drops it.
 *
 * `seen` guards against cycles: a self-referencing object would otherwise recurse
 * until the stack gives out, and a diagnostic that crashes while reporting a
 * diagnostic is the least useful thing in the codebase.
 */
function sanitiseValue(
  value: unknown,
  depth: number,
  seen: WeakSet<object>,
): JsonValue | undefined {
  if (depth > MAX_DEPTH) return undefined;
  if (value === null) return null;

  switch (typeof value) {
    case "string":
      return truncate(redactText(value));
    case "number":
      // NaN and Infinity are not JSON and would serialise as `null` — a silent
      // lie about what was observed. Drop them instead.
      return Number.isFinite(value) ? value : undefined;
    case "boolean":
      return value;
    case "bigint":
      // Cannot round-trip through JSON without losing precision or inventing a
      // representation; producers should send a string.
      return undefined;
    case "object":
      // No assertion needed: `typeof value === 'object'` plus the null guard
      // above narrows this to `object`.
      return sanitiseStructure(value, depth, seen);
    default:
      // undefined, function, symbol: not observable facts.
      return undefined;
  }
}

function sanitiseStructure(
  value: object,
  depth: number,
  seen: WeakSet<object>,
): JsonValue | undefined {
  if (seen.has(value)) return undefined; // an ancestor of this value, so a cycle
  seen.add(value);

  try {
    if (Array.isArray(value)) {
      const items: readonly unknown[] = value;
      const sanitised = items
        .slice(0, MAX_ARRAY_ITEMS)
        .map((item) => sanitiseValue(item, depth + 1, seen))
        .filter((item): item is JsonValue => item !== undefined);

      return Object.freeze(sanitised);
    }

    if (value instanceof Date) return undefined;

    if (!isPlainObject(value)) return undefined;

    const record = value as Record<string, unknown>;
    const output: Record<string, JsonValue> = {};

    for (const key of Object.keys(record).sort().slice(0, MAX_KEYS)) {
      if (isDeniedKey(key)) continue;

      const child = sanitiseValue(record[key], depth + 1, seen);
      if (child !== undefined) output[key] = child;
    }

    return Object.freeze(output);
  } finally {
    // Removed on the way out, so the set tracks the current PATH rather than every object ever seen:
    // two sibling fields that reference one shared object must both survive, and only a genuine
    // ancestor/descendant repeat is a cycle.
    seen.delete(value);
  }
}

function sanitisePrimitive(value: unknown): JsonPrimitive | undefined {
  if (value === null) return null;

  switch (typeof value) {
    case "string":
      return truncate(redactText(value));
    case "number":
      return Number.isFinite(value) ? value : undefined;
    case "boolean":
      return value;
    default:
      return undefined;
  }
}

/**
 * Bounds a string so one long message cannot dominate a stored result.
 *
 * The ellipsis is deliberate: a silently shortened value that looks complete is
 * worse than one that admits it was cut.
 */
function truncate(value: string): string {
  return value.length <= MAX_STRING_LENGTH
    ? value
    : `${value.slice(0, MAX_STRING_LENGTH - 1)}…`;
}

/**
 * Rejects objects with a custom prototype.
 *
 * `Object.create(null)` maps and class instances both serialise differently
 * depending on the encoder; only plain objects are stable across
 * `JSON.stringify`, structured clone and a database column.
 */
function isPlainObject(value: object): boolean {
  const prototype: unknown = Object.getPrototypeOf(value);

  return prototype === Object.prototype || prototype === null;
}
