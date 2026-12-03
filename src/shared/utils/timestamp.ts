/**
 * Timestamp helpers.
 *
 * The contracts in this project exchange instants as ISO-8601 UTC strings with
 * millisecond precision — "2026-12-03T05:45:23.801Z". Keeping the spelling, the
 * validation and the arithmetic in one place means the execution request and the
 * execution result can never disagree about how the same moment is written down.
 *
 * Two rules this module exists to enforce:
 *
 *   1. A matching pattern is not a valid instant. "2026-02-30T00:00:00.000Z" looks
 *      right, parses, and is silently rolled forward to 2 March by the platform.
 *      Validation therefore round-trips through `Date` instead of trusting a regex.
 *   2. A timestamp is a label; a duration is arithmetic. Durations must come from a
 *      monotonic clock. The helpers here exist for labels, ordering and clamping —
 *      never as a substitute for measuring elapsed time.
 *
 * The module imports nothing, so any layer may use it, including the domain layer,
 * without taking a dependency on a framework or on Node-specific APIs.
 *
 * Typical use:
 *
 *   const requestedAt = toIsoTimestamp(clock.now());      // string | null
 *   if (requestedAt === null) { ...report an invalid clock... }
 *   if (!isIsoTimestamp(value)) { ...report a malformed timestamp... }
 *   if (compareTimestamps(completedAt, startedAt) < 0) { ...clock stepped back... }
 */

/**
 * An ISO-8601 UTC instant.
 *
 * A semantic alias, not an enforced one: TypeScript cannot express "string that
 * passed `isIsoTimestamp`". Aliasing documents intent at every call site and keeps
 * the validator as the single gate.
 */
export type IsoTimestamp = string;

/**
 * Shape check only: four-digit year, UTC designator, millisecond precision.
 *
 * Kept private and applied first because it is cheap: it rejects non-strings,
 * local-offset forms and second-precision forms before anything is parsed.
 */
const ISO_8601_UTC_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

/**
 * Type guard for a well-formed instant the platform can represent.
 *
 * The canonical round-trip is the part that matters. `Date` normalises
 * out-of-range fields, so "2026-02-30T00:00:00.000Z" parses into 2 March; accepting
 * it would write a day into history that the caller never named. Requiring the
 * re-serialised value to match the input rejects those cases exactly.
 *
 * Cost is one parse plus one allocation on the success path, paid only by values
 * that already look correct.
 */
export function isIsoTimestamp(value: unknown): value is IsoTimestamp {
  if (typeof value !== "string" || !ISO_8601_UTC_PATTERN.test(value)) {
    return false;
  }

  const epochMilliseconds = Date.parse(value);
  if (Number.isNaN(epochMilliseconds)) {
    return false;
  }

  return new Date(epochMilliseconds).toISOString() === value;
}

/**
 * Formats an instant, or returns `null` when the date is invalid.
 *
 * Total on purpose. `Date#toISOString` throws a `RangeError` for an invalid date,
 * and a caller holding a defective clock should surface a validation issue about
 * the run it was describing — not crash while describing it. Every caller already
 * has a "no valid instant" branch, so the `null` costs nothing and hides nothing.
 */
export function toIsoTimestamp(instant: Date): IsoTimestamp | null {
  // `getTime()` never throws: on an invalid date it returns NaN, which is the
  // signal wanted. The `instanceof` guard keeps untyped callers from crashing too.
  if (!(instant instanceof Date) || Number.isNaN(instant.getTime())) {
    return null;
  }

  return instant.toISOString();
}

/**
 * Epoch milliseconds for a validated instant.
 *
 * Returns `NaN` for an unvalidated string rather than falling back to "now" or zero,
 * so a missed validation surfaces at once instead of becoming a plausible-looking
 * date in a report.
 */
export function parseTimestamp(timestamp: IsoTimestamp): number {
  return Date.parse(timestamp);
}

/**
 * Chronological comparison: negative when `left` is earlier, positive when later.
 *
 * Millisecond-precision UTC strings happen to sort lexicographically, but parsing is
 * used so the behaviour stays correct if the format is ever widened, and so the
 * intent is obvious to whoever reads the call site.
 */
export function compareTimestamps(
  left: IsoTimestamp,
  right: IsoTimestamp,
): number {
  return parseTimestamp(left) - parseTimestamp(right);
}

/**
 * Whole milliseconds between two instants, clamped at zero.
 *
 * Used only to derive a display duration when no monotonic measurement exists. The
 * clamp absorbs a clock step caused by time synchronisation or by the host resuming
 * from suspend, which would otherwise store a negative duration.
 */
export function millisecondsBetween(
  from: IsoTimestamp,
  to: IsoTimestamp,
): number {
  return Math.max(0, compareTimestamps(to, from));
}
