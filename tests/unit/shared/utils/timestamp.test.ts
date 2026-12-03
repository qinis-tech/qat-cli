/**
 * Timestamp helpers.
 *
 * The module exists to enforce two rules, and the tests are split along them:
 *
 *   1. **A matching pattern is not a valid instant.** `Date` normalises out-of-range
 *      fields, so "2026-02-30T00:00:00.000Z" parses and quietly becomes 2 March. The
 *      guard rejects it by round-tripping through the platform.
 *   2. **A timestamp is a label, a duration is arithmetic.** Ordering and clamping are
 *      here; measuring elapsed time is not, and no function below reads a clock.
 *
 * Everything is pure, so there is nothing to mock — a spy on `Date.now` is used only to
 * prove the absence of a call.
 */
import { describe, expect, it, vi } from "vitest";

import {
  compareTimestamps,
  isIsoTimestamp,
  millisecondsBetween,
  parseTimestamp,
  toIsoTimestamp,
  type IsoTimestamp,
} from "../../../../src/shared/utils/timestamp.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const VALID = "2026-12-03T05:45:23.801Z";

/** Instants in chronological order, used for ordering and round-trip properties. */
const ORDERED: readonly IsoTimestamp[] = [
  "0000-01-01T00:00:00.000Z",
  "1999-12-31T23:59:59.999Z",
  "2026-12-03T05:45:23.801Z",
  "2026-12-03T05:45:23.802Z",
  "2028-02-29T12:00:00.000Z",
  "9999-12-31T23:59:59.999Z",
];

/**
 * The same instants out of order.
 *
 * Written as literals rather than as an indexed permutation of `ORDERED`, because
 * `noUncheckedIndexedAccess` makes `ORDERED[3]` a `string | undefined` — which would make
 * this array `(string | undefined)[]` and therefore incompatible with the comparator under
 * test. Literals keep the fixture and the type honest at the same time.
 */
const SHUFFLED: readonly IsoTimestamp[] = [
  "2026-12-03T05:45:23.802Z",
  "0000-01-01T00:00:00.000Z",
  "9999-12-31T23:59:59.999Z",
  "1999-12-31T23:59:59.999Z",
  "2028-02-29T12:00:00.000Z",
  "2026-12-03T05:45:23.801Z",
];

/** Two distinct instants, for comparisons that must not be trivially equal. */
const EARLIER: IsoTimestamp = "1999-12-31T23:59:59.999Z";
const LATER: IsoTimestamp = "2026-12-03T05:45:23.801Z";

/* -------------------------------------------------------------------------- */
/* isIsoTimestamp — accepts                                                    */
/* -------------------------------------------------------------------------- */

describe("isIsoTimestamp accepts a well-formed instant", () => {
  it.each([...ORDERED])("accepts %s", (value) => {
    expect(isIsoTimestamp(value)).toBe(true);
  });

  it("accepts a leap day in a leap year", () => {
    expect(isIsoTimestamp("2028-02-29T00:00:00.000Z")).toBe(true);
  });

  it("accepts the extreme years the contract's four-digit pattern allows", () => {
    // 0000 and 9999 are the edges of the accepted range: the pattern is four digits
    // followed by the UTC designator, and both are representable by the platform.
    expect(isIsoTimestamp("0000-01-01T00:00:00.000Z")).toBe(true);
    expect(isIsoTimestamp("9999-12-31T23:59:59.999Z")).toBe(true);
  });

  it("narrows the type for the compiler after a check", () => {
    const candidate: unknown = VALID;

    // The guard's purpose in one line: after this branch the value can be passed to the
    // functions that require a validated instant.
    if (!isIsoTimestamp(candidate)) throw new Error("expected a valid instant");
    const parsed: number = parseTimestamp(candidate);

    expect(Number.isNaN(parsed)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* isIsoTimestamp — rejects by shape                                           */
/* -------------------------------------------------------------------------- */

describe("isIsoTimestamp rejects a malformed spelling", () => {
  it.each([
    ["a second-precision instant", "2026-12-03T05:45:23Z"],
    ["a two-digit fraction", "2026-12-03T05:45:23.80Z"],
    ["a local offset", "2026-12-03T05:45:23.801+02:00"],
    ["a space separator", "2026-12-03 05:45:23.801Z"],
    ["a lower-case designator", "2026-12-03T05:45:23.801z"],
    ["a date with no time", "2026-12-03"],
    ["a time with no date", "05:45:23.801Z"],
    ["a missing final digit", "2026-12-03T05:45:23.01Z"],
    ["a missing Z", "2026-12-03T05:45:23.801"],
    ["trailing whitespace", " 2026-12-03T05:45:23.801Z "],
    ["an empty string", ""],
    ["free text", "not-a-date"],
  ])("rejects %s", (_name, value) => {
    expect(isIsoTimestamp(value)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* isIsoTimestamp — rejects instants that do not exist                         */
/* -------------------------------------------------------------------------- */

describe("isIsoTimestamp rejects an instant that does not exist", () => {
  /**
   * The round-trip is the whole reason this guard is not a regular expression.
   *
   * `Date.parse` accepts every one of these and normalises it: 30 February becomes 2 March,
   * 29 February in a common year becomes 1 March, second 60 rolls into the next minute.
   * A pattern-only check would accept a day into history that the caller never named.
   */
  it.each([
    ["30 February", "2026-02-30T00:00:00.000Z"],
    ["29 February in a common year", "2026-02-29T00:00:00.000Z"],
    ["31 April", "2026-04-31T00:00:00.000Z"],
    ["month 13", "2026-13-01T00:00:00.000Z"],
    ["day 0", "2026-12-00T00:00:00.000Z"],
    ["hour 24", "2026-12-03T24:00:00.000Z"],
    ["second 60", "2026-12-03T05:45:60.801Z"],
  ])("rejects %s", (_name, value) => {
    expect(isIsoTimestamp(value)).toBe(false);
  });

  it("proves the platform would have accepted them", () => {
    // Not an assertion about the module, but the evidence for why it round-trips: these
    // values parse without error, so nothing here would fail without the check.
    expect(Number.isNaN(Date.parse("2026-02-30T00:00:00.000Z"))).toBe(false);
    expect(Number.isNaN(Date.parse("2026-12-03T24:00:00.000Z"))).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* isIsoTimestamp — rejects non-strings                                        */
/* -------------------------------------------------------------------------- */

describe("isIsoTimestamp rejects anything that is not a string", () => {
  it.each([
    ["undefined", undefined],
    ["null", null],
    ["a number", 1_766_000_000_000],
    ["a bigint", 10n],
    ["a symbol", Symbol("instant")],
    ["a boolean", true],
    ["an array", ["2026-12-03T05:45:23.801Z"]],
    ["a plain object", { timestamp: "2026-12-03T05:45:23.801Z" }],
    ["a Date", new Date("2026-12-03T05:45:23.801Z")],
  ])("rejects %s", (_name, value) => {
    // A `Date` is rejected deliberately: the contract exchanges strings, and accepting a
    // Date here would give the tool two representations of the same fact.
    expect(isIsoTimestamp(value)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* toIsoTimestamp                                                              */
/* -------------------------------------------------------------------------- */

describe("toIsoTimestamp", () => {
  it("formats an instant", () => {
    expect(toIsoTimestamp(new Date("2026-12-03T05:45:23.801Z"))).toBe(VALID);
  });

  it("formats the epoch", () => {
    expect(toIsoTimestamp(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
  });

  it("returns null for an invalid date instead of throwing", () => {
    // `Date#toISOString` throws a RangeError; a caller describing a run should be able to
    // report a defective clock rather than crash while describing it.
    expect(() => toIsoTimestamp(new Date(Number.NaN))).not.toThrow();
    expect(toIsoTimestamp(new Date(Number.NaN))).toBeNull();
  });

  it("returns null for something that is not a Date", () => {
    expect(toIsoTimestamp(VALID as unknown as Date)).toBeNull();
    expect(toIsoTimestamp(null as unknown as Date)).toBeNull();
    expect(toIsoTimestamp(undefined as unknown as Date)).toBeNull();
  });

  it("round-trips through the guard", () => {
    for (const milliseconds of [
      0,
      1_766_000_000_000,
      Date.parse("2028-02-29T12:00:00.000Z"),
    ]) {
      const formatted = toIsoTimestamp(new Date(milliseconds));

      // The runtime check documents the branch; the `!` is how this repository strips the
      // `null` afterwards (a type assertion here is rejected by lint).
      expect(formatted).not.toBeNull();
      expect(isIsoTimestamp(formatted)).toBe(true);
      expect(parseTimestamp(formatted!)).toBe(milliseconds);
    }
  });

  it("can produce an instant the guard rejects, because the contract is bounded", () => {
    // The platform supports six-digit years; the contract's pattern does not. Documenting
    // the gap here means a future caller passing an absurd date gets a null from the
    // validator rather than a value that looks fine in a row.
    const maximum = toIsoTimestamp(new Date(8.64e15));

    expect(maximum).not.toBeNull();
    expect(isIsoTimestamp(maximum)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* parseTimestamp                                                              */
/* -------------------------------------------------------------------------- */

describe("parseTimestamp", () => {
  it("returns epoch milliseconds", () => {
    expect(parseTimestamp(VALID)).toBe(Date.parse(VALID));
    expect(parseTimestamp("1970-01-01T00:00:00.000Z")).toBe(0);
  });

  it("returns NaN for an unvalidated value rather than a plausible default", () => {
    // A missed validation surfaces immediately instead of becoming a wrong date in a report.
    expect(Number.isNaN(parseTimestamp("not-a-date"))).toBe(true);
    expect(Number.isNaN(parseTimestamp(""))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* compareTimestamps                                                           */
/* -------------------------------------------------------------------------- */

describe("compareTimestamps", () => {
  it("orders earlier before later", () => {
    expect(
      compareTimestamps("2026-12-03T05:00:00.000Z", "2026-12-03T05:00:01.000Z"),
    ).toBeLessThan(0);
    expect(
      compareTimestamps("2026-12-03T05:00:01.000Z", "2026-12-03T05:00:00.000Z"),
    ).toBeGreaterThan(0);
  });

  it("treats the same instant as equal", () => {
    expect(compareTimestamps(VALID, VALID)).toBe(0);
  });

  it("separates instants one millisecond apart", () => {
    // The contract's precision is milliseconds, so this is the smallest meaningful step and
    // the one a duration of a fast run depends on.
    expect(
      compareTimestamps("2026-12-03T05:45:23.801Z", "2026-12-03T05:45:23.802Z"),
    ).toBe(-1);
  });

  it("orders a whole list chronologically when used as a comparator", () => {
    expect([...SHUFFLED].sort(compareTimestamps)).toStrictEqual([...ORDERED]);
  });

  it("agrees with lexicographic order, which is why report sorting is stable", () => {
    // A property of the format rather than of this module, but the one that lets a SQLite
    // index on a timestamp column sort correctly without parsing.
    expect([...SHUFFLED].sort()).toStrictEqual([...ORDERED]);
  });
});

/* -------------------------------------------------------------------------- */
/* millisecondsBetween                                                         */
/* -------------------------------------------------------------------------- */

describe("millisecondsBetween", () => {
  it("returns the interval between two instants", () => {
    expect(
      millisecondsBetween(
        "2026-12-03T05:45:00.000Z",
        "2026-12-03T05:45:23.801Z",
      ),
    ).toBe(23_801);
  });

  it("returns zero for the same instant", () => {
    expect(millisecondsBetween(VALID, VALID)).toBe(0);
  });

  it("clamps a reversed interval at zero", () => {
    // A wall clock can step backwards. A negative duration in a stored record would make
    // every aggregate below it wrong, so the direction is absorbed here.
    expect(
      millisecondsBetween(
        "2026-12-03T05:45:23.801Z",
        "2026-12-03T05:45:00.000Z",
      ),
    ).toBe(0);
  });

  it("never returns a negative value across an ordered list", () => {
    for (const from of ORDERED) {
      for (const to of ORDERED) {
        expect(millisecondsBetween(from, to)).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional", () => {
  it("reads no ambient clock", () => {
    // Every function takes its values as arguments. A `Date.now()` anywhere here would make
    // a stored timestamp depend on when the assertion ran.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("timestamp helpers must not read the system clock");
    });

    try {
      expect(isIsoTimestamp(VALID)).toBe(true);
      expect(toIsoTimestamp(new Date(0))).toBe("1970-01-01T00:00:00.000Z");
      expect(parseTimestamp(VALID)).toBe(Date.parse(VALID));
      expect(compareTimestamps(VALID, VALID)).toBe(0);
      expect(millisecondsBetween(VALID, VALID)).toBe(0);
    } finally {
      spy.mockRestore();
    }
  });

  it("is deterministic", () => {
    expect(isIsoTimestamp(VALID)).toBe(isIsoTimestamp(VALID));
    expect(compareTimestamps(EARLIER, LATER)).toBe(
      compareTimestamps(EARLIER, LATER),
    );
  });

  it("never throws for any input the guard is given", () => {
    const hostile: unknown[] = [
      undefined,
      null,
      0,
      10n,
      Symbol("x"),
      {},
      [],
      () => VALID,
      new Date(Number.NaN),
    ];

    for (const value of hostile) {
      expect(() => isIsoTimestamp(value)).not.toThrow();
    }
  });

  it("stays within the performance budget", () => {
    const started = performance.now();
    for (let index = 0; index < 50_000; index += 1) {
      isIsoTimestamp(VALID);
    }
    const elapsed = performance.now() - started;

    // The guard parses and re-serialises on the success path, so this bound is generous on
    // purpose: it catches an accidental repeated walk, not a slow machine.
    expect(elapsed).toBeLessThan(1_000);
  });
});
