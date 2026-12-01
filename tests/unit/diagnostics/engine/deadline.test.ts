/**
 * Budget arithmetic, which is the only thing standing between a bounded diagnostic run and one that quietly overruns.
 *
 * Every case supplies `now` explicitly. That is the whole reason the deadline takes a reading instead of reading a clock: a
 * test of a boundary is worthless if it has to sleep to reach the boundary, and a timing-dependent assertion is a flaky
 * assertion with extra steps.
 *
 * The boundaries here are exact integers around `MIN_USEFUL_SLICE_MS` and around zero, because those are the two thresholds
 * the runner acts on: "do not start" and "start with this much".
 */
import { describe, expect, it } from "vitest";

import {
  MIN_USEFUL_SLICE_MS,
  createDeadline,
  unboundedDeadline,
} from "~/diagnostics/engine/deadline.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A deadline anchored at a round number with a round budget.
 *
 * `startedAt: 1_000` and `budgetMs: 100` mean the expiry is `1_100`, so every expectation below can be read as "how far
 * past the start" without arithmetic in the reader's head.
 */
const anchored = () => createDeadline(1_000, 100);

/* -------------------------------------------------------------------------- */
/* Construction                                                              */
/* -------------------------------------------------------------------------- */

describe("createDeadline", () => {
  it("records the budget and the anchor it was given", () => {
    const deadline = createDeadline(1_000, 100);

    expect(deadline.startedAt).toBe(1_000);
    expect(deadline.budgetMs).toBe(100);
    expect(deadline.expiresAt).toBe(1_100);
  });

  it("accepts a zero budget, because 'plan only' is a real request", () => {
    const deadline = createDeadline(1_000, 0);

    expect(deadline.expiresAt).toBe(1_000);
    expect(deadline.exhausted(1_000)).toBe(true);
  });

  it("refuses a budget that is not a finite, non-negative integer", () => {
    // `NaN` earns its place in this list: it is the one invalid value that passes every naive comparison, so a bound built
    // from it would silently disable the limit it was meant to set.
    for (const budget of [-1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => createDeadline(1_000, budget)).toThrow(RangeError);
    }
  });

  it("refuses an anchor that is not a finite reading", () => {
    // A non-finite start would make every `remaining` answer `NaN`, and `NaN <= 0` is false — so the budget would appear
    // infinite rather than broken.
    for (const startedAt of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    ]) {
      expect(() => createDeadline(startedAt, 100)).toThrow(RangeError);
    }
  });

  it("names the offending value in the message, so a bad CLI flag is obvious", () => {
    expect(() => createDeadline(1_000, 1.5)).toThrow(/1\.5/);
  });
});

/* -------------------------------------------------------------------------- */
/* Reading the budget                                                        */
/* -------------------------------------------------------------------------- */

describe("elapsed", () => {
  it("is the distance travelled since the anchor", () => {
    expect(anchored().elapsed(1_040)).toBe(40);
  });

  it("is zero at the anchor", () => {
    expect(anchored().elapsed(1_000)).toBe(0);
  });

  it("is clamped at zero for a clock that went backwards, because negative time is not a fact", () => {
    // A wall-clock adjustment mid-run is exactly the scenario a monotonic source is meant to prevent; the clamp is what stops
    // a stray reading from producing a negative duration in a stored result.
    expect(anchored().elapsed(900)).toBe(0);
  });
});

describe("remaining", () => {
  it("counts down from the budget", () => {
    expect(anchored().remaining(1_000)).toBe(100);
    expect(anchored().remaining(1_050)).toBe(50);
    expect(anchored().remaining(1_099)).toBe(1);
  });

  it("is zero at the expiry and beyond, never negative", () => {
    expect(anchored().remaining(1_100)).toBe(0);
    expect(anchored().remaining(5_000)).toBe(0);
  });

  it("is the full budget when the clock reads earlier than the anchor", () => {
    // Clamped rather than extrapolated: an over-generous budget would let a check run past a limit the caller set.
    expect(anchored().remaining(500)).toBe(100);
  });
});

describe("exhausted", () => {
  it("is false while anything is left", () => {
    expect(anchored().exhausted(1_099)).toBe(false);
  });

  it("is true exactly at the expiry, because zero is spent", () => {
    expect(anchored().exhausted(1_100)).toBe(true);
  });

  it("stays true afterwards", () => {
    expect(anchored().exhausted(10_000)).toBe(true);
  });
});

describe("hasUsefulSlice", () => {
  it("is true exactly at the minimum slice, because the threshold is inclusive", () => {
    // The boundary the runner acts on: at this reading there is still time for a check to do something real.
    expect(anchored().hasUsefulSlice(1_100 - MIN_USEFUL_SLICE_MS)).toBe(true);
  });

  it("is false one millisecond below the minimum slice", () => {
    expect(anchored().hasUsefulSlice(1_100 - MIN_USEFUL_SLICE_MS + 1)).toBe(
      false,
    );
  });

  it("is false once the budget is spent", () => {
    expect(anchored().hasUsefulSlice(1_100)).toBe(false);
  });

  it("shares its threshold with the constant, rather than restating twenty-five", () => {
    // Asserted against the exported constant so the two cannot drift: a hard-coded 25 here would pass today and hide a change
    // to the policy tomorrow.
    const deadline = createDeadline(0, MIN_USEFUL_SLICE_MS);

    expect(deadline.hasUsefulSlice(0)).toBe(true);
    expect(deadline.hasUsefulSlice(1)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Allocation                                                                */
/* -------------------------------------------------------------------------- */

describe("allocate", () => {
  it("grants the request when there is room for it", () => {
    expect(anchored().allocate(40, 1_000)).toBe(40);
  });

  it("grants exactly the remainder when the request is larger than it", () => {
    // Clamping rather than failing is the point: one over-eager check must not be able to spend a run shared with nine others,
    // and it must still be allowed to try with what is left.
    expect(anchored().allocate(10_000, 1_050)).toBe(50);
  });

  it("grants exactly as much as was asked when the two are equal", () => {
    expect(anchored().allocate(50, 1_050)).toBe(50);
  });

  it("grants nothing once the budget is spent", () => {
    expect(anchored().allocate(40, 1_100)).toBe(0);
    expect(anchored().allocate(40, 9_999)).toBe(0);
  });

  it("grants nothing for a request that is not a usable number", () => {
    // A `NaN` or negative bound reaching a timer fires immediately, which reads as a check that failed instantly rather than a
    // caller that passed nonsense. Refusing up front makes the cause visible where it happened.
    for (const requested of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(anchored().allocate(requested, 1_000)).toBe(0);
    }
  });

  it("is never larger than the request, and never larger than the remainder", () => {
    // The two invariants together, over a spread of readings: this is the property the runner relies on when it passes the
    // result straight to a check.
    const deadline = anchored();

    for (const now of [1_000, 1_025, 1_050, 1_075, 1_100, 2_000]) {
      const granted = deadline.allocate(60, now);

      expect(granted).toBeLessThanOrEqual(60);
      expect(granted).toBeLessThanOrEqual(deadline.remaining(now));
    }
  });
});

/* -------------------------------------------------------------------------- */
/* The unbounded deadline                                                    */
/* -------------------------------------------------------------------------- */

describe("unboundedDeadline", () => {
  it("never runs out, whatever the reading", () => {
    const deadline = unboundedDeadline(1_000);

    expect(deadline.remaining(1_000)).toBe(Number.POSITIVE_INFINITY);
    expect(deadline.remaining(Number.MAX_SAFE_INTEGER)).toBe(
      Number.POSITIVE_INFINITY,
    );
    expect(deadline.exhausted(Number.MAX_SAFE_INTEGER)).toBe(false);
  });

  it("always has a useful slice", () => {
    expect(unboundedDeadline(0).hasUsefulSlice(0)).toBe(true);
  });

  it("grants the request unchanged", () => {
    expect(unboundedDeadline(0).allocate(5_000, 0)).toBe(5_000);
  });

  it("still refuses an unusable request, because unbounded is not the same as unguarded", () => {
    // `Infinity` as a request is a defect in the caller, not a budget to grant: the point of the check is that no caller can
    // hand a check an unbounded slice.
    expect(unboundedDeadline(0).allocate(Number.POSITIVE_INFINITY, 0)).toBe(0);
  });

  it("records that it is unbounded rather than pretending to a large number", () => {
    const deadline = unboundedDeadline(1_000);

    expect(deadline.budgetMs).toBe(Number.POSITIVE_INFINITY);
    expect(deadline.expiresAt).toBe(Number.POSITIVE_INFINITY);
  });
});

/* -------------------------------------------------------------------------- */
/* Immutability and purity                                                   */
/* -------------------------------------------------------------------------- */

describe("immutability", () => {
  it("freezes the deadline, so a caller cannot move its own limit", () => {
    expect(Object.isFrozen(anchored())).toBe(true);
  });

  it("holds no state: a later reading does not change an earlier one", () => {
    // The property that makes the arithmetic testable. A deadline that recorded "the last time asked" would be a mutable
    // object wearing a value's clothes, and the runner would be sharing it across checks.
    const deadline = anchored();

    const late = deadline.remaining(1_090);
    const early = deadline.remaining(1_010);

    expect(late).toBe(10);
    expect(early).toBe(90);
  });

  it("answers identically for the same reading, however many times it is asked", () => {
    const deadline = anchored();

    expect(deadline.allocate(30, 1_040)).toBe(deadline.allocate(30, 1_040));
    expect(deadline.remaining(1_040)).toBe(deadline.remaining(1_040));
    expect(deadline.hasUsefulSlice(1_040)).toBe(deadline.hasUsefulSlice(1_040));
  });

  it("gives two deadlines built from the same arguments the same answers", () => {
    const now = 1_025;

    expect(createDeadline(1_000, 100).remaining(now)).toBe(
      createDeadline(1_000, 100).remaining(now),
    );
  });
});
