/**
 * Run-budget arithmetic.
 *
 * A single question: how much time is left for the next check? Answered as a
 * pure function of a clock reading, so it can be tested exhaustively at a
 * boundary without sleeping, and so every caller computes it the same way.
 *
 * Deliberately holds no timers. The division of labour is:
 *
 *   this file   "how much is left?"          arithmetic, no side effects
 *   runner.ts   "was this check within it?"  measurement, mapping, scheduling
 *
 * Mixing the two would make the budget untestable and the measurement
 * unshareable, which is the usual reason a "simple" timeout grows arms.
 */

/**
 * Shortest slice worth starting a check in.
 *
 * Below this there is no point scheduling: the check cannot finish, and a run
 * that starts it reports an overrun — which blames the check for a shortage the
 * budget caused. Below this the honest answer is "the run ran out of time".
 */
export const MIN_USEFUL_SLICE_MS = 25;

/**
 * A wall-clock budget for one diagnostic run, anchored at a monotonic reading.
 *
 * Every method takes `now` rather than reading a clock, because a deadline that
 * reads time itself cannot be tested at a boundary without the test becoming
 * timing-dependent — and a timing-dependent test is a flaky test with extra
 * steps.
 *
 * Declared with method syntax throughout rather than a mixture of methods and
 * `readonly` function properties: one shape, no `readonly` noise on some members
 * and not others. The implementation closes over its values rather than relying
 * on `this`, so extracting a method (such as `remaining` to use as a callback) is
 * safe.
 */
export interface Deadline {
  /** The budget this deadline was created with. Never negative; `Infinity` when unbounded. */
  readonly budgetMs: number;

  /** Monotonic reading at which the budget started. */
  readonly startedAt: number;

  /** `startedAt + budgetMs`. For logging, and for tests that assert the anchor. */
  readonly expiresAt: number;

  /** Time consumed so far. Clamped at zero so a non-monotonic clock cannot yield −1 ms. */
  elapsed(now: number): number;

  /** Time left. Clamped at zero: "negative time remaining" is never useful. */
  remaining(now: number): number;

  /** True when nothing is left. */
  exhausted(now: number): boolean;

  /** True when there is enough left for a check to do something real. */
  hasUsefulSlice(now: number): boolean;

  /**
   * The bound to use for the next check: the smaller of what it asked for and
   * what is left.
   *
   * Returns 0 when there is nothing left, which callers treat as "do not start"
   * rather than "start with a zero timeout".
   */
  allocate(requestedMs: number, now: number): number;
}

/**
 * Creates a deadline from a monotonic reading.
 *
 * @param startedAt Clock reading taken when the run began.
 * @param budgetMs  Total allowance. Must be a finite, non-negative integer.
 * @throws RangeError when either argument is unusable — a programmer error at
 *         composition time, not a runtime condition to report to a user.
 */
export function createDeadline(startedAt: number, budgetMs: number): Deadline {
  if (!Number.isFinite(startedAt)) {
    throw new RangeError(
      `Deadline start must be a finite clock reading (received ${String(startedAt)}).`,
    );
  }

  if (
    !Number.isFinite(budgetMs) ||
    !Number.isInteger(budgetMs) ||
    budgetMs < 0
  ) {
    throw new RangeError(
      `Diagnostic run budget must be a finite, non-negative integer number of milliseconds (received ${String(budgetMs)}).`,
    );
  }

  return freezeDeadline(startedAt, budgetMs, startedAt + budgetMs);
}

/**
 * A deadline that never expires.
 *
 * For callers that genuinely have no budget — a unit test driving the
 * orchestrator, or an interactive mode. Represented as an explicit factory
 * rather than by passing `Infinity` at call sites, so the unbounded case is a
 * decision someone made on purpose and can be found by searching for its name.
 */
export function unboundedDeadline(startedAt: number): Deadline {
  if (!Number.isFinite(startedAt)) {
    throw new RangeError(
      `Deadline start must be a finite clock reading (received ${String(startedAt)}).`,
    );
  }

  return freezeDeadline(
    startedAt,
    Number.POSITIVE_INFINITY,
    Number.POSITIVE_INFINITY,
  );
}

/* -------------------------------------------------------------------------- */
/* Implementation                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Builds a frozen deadline.
 *
 * The object is annotated as `Deadline` *before* it is frozen. That ordering is
 * load-bearing: `Object.freeze` infers its own type parameter from the literal,
 * so a `return Object.freeze({...})` under a `Deadline` return type gives the
 * literal no contextual type at all, and every un-annotated callback parameter
 * silently becomes `any`. Annotating a const first restores context, and the
 * freeze then simply removes mutability.
 */
function freezeDeadline(
  startedAt: number,
  budgetMs: number,
  expiresAt: number,
): Deadline {
  const deadline: Deadline = {
    budgetMs,
    startedAt,
    expiresAt,

    elapsed(now: number): number {
      return Math.max(0, now - startedAt);
    },

    remaining(now: number): number {
      if (budgetMs === Number.POSITIVE_INFINITY)
        return Number.POSITIVE_INFINITY;

      // Clamped at both ends. Below by zero, because negative time remaining is not a fact; above by the budget, because a
      // reading from before the anchor must not mint time the caller never granted. Together with `elapsed`, this keeps
      // `elapsed(now) + remaining(now) === budgetMs` for every reading — including one a monotonic clock should never produce.
      return Math.min(budgetMs, Math.max(0, expiresAt - now));
    },

    exhausted(now: number): boolean {
      return this.remaining(now) <= 0;
    },

    hasUsefulSlice(now: number): boolean {
      return this.remaining(now) >= MIN_USEFUL_SLICE_MS;
    },

    allocate(requestedMs: number, now: number): number {
      // Sanitise the request before comparing. A `NaN` or negative bound passed
      // on to a timer fires immediately, which reads as a check that failed
      // instantly rather than as a caller that passed nonsense.
      if (!Number.isFinite(requestedMs) || requestedMs <= 0) return 0;

      const left = this.remaining(now);

      return left === Number.POSITIVE_INFINITY
        ? requestedMs
        : Math.max(0, Math.min(requestedMs, left));
    },
  };

  return Object.freeze(deadline);
}
