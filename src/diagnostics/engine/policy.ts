/**
 * Execution bounds for a diagnostic run.
 *
 * Every number the engine enforces lives here, and nowhere else. A budget
 * documented as "under ten seconds" and a budget enforced as `10_000` spread
 * across three call sites are two different numbers waiting to disagree, and the
 * disagreement is only discovered by a user whose CI job timed out.
 *
 * This file also owns the ceiling every bound must respect, so that "no bound may
 * exceed a minute" is stated once. A ceiling declared in two modules is a ceiling
 * that will one day be raised in one of them.
 *
 * ## These are measurement thresholds, not pre-emption deadlines
 *
 * Checks in this model are synchronous pure functions over evidence gathered
 * beforehand, so nothing can interrupt one mid-flight. A bound here answers "was
 * this check unreasonably slow?", measured by the runner and reported, while the
 * run budget answers the question that actually protects a user: do we start the
 * next check at all.
 *
 * That is also why the numbers are generous rather than tight. They are not
 * allowances for work — no check here performs I/O — they are the point at which
 * a reviewer should suspect a defect.
 *
 * ## What a caller may override, and what it may not
 *
 * A check cannot declare its own bound: `CheckDefinition` has no such field, and
 * the category is the only knob the catalogue offers. If a per-check override is
 * ever needed it belongs on `CheckDefinition`, not here — adding it here would
 * give one concept two sources and leave a reader guessing which wins.
 */

import type { CheckCategory } from "../../core/application/checks.js";

import type { TimeoutPolicy } from "./contracts.js";

/**
 * Ceiling for any single bound.
 *
 * Guards against `Infinity`, a stray extra zero, and a configuration override
 * larger than the whole run budget — each of which turns "bounded execution" into
 * a claim the code does not honour. Exported because the runner and the tests
 * both need to reason about it, and because a second copy would drift.
 */
export const MAX_CHECK_TIMEOUT_MS = 60_000;

/**
 * Bound for a category that declares none.
 *
 * With the record below being total, this value is only reached by a category a
 * newer consumer knows about and this build does not — a real scenario once
 * overrides arrive from JSON rather than from this file. It is the safety net,
 * not the usual answer.
 */
export const DEFAULT_CHECK_TIMEOUT_MS = 5_000;

/**
 * Wall-clock ceiling for an entire run.
 *
 * Ten seconds is the documented responsiveness target for a full doctor run. It
 * is a *ceiling*, not a sum: the per-category values below are individual worst
 * cases, and the budget shrinks what remains for each successive check so the
 * total cannot exceed this figure.
 */
export const DEFAULT_RUN_BUDGET_MS = 10_000;

/**
 * Per-category worst cases.
 *
 * Typed as a complete record rather than a partial one, on purpose: adding a
 * check category later becomes a compile error here, forcing somebody to decide
 * how expensive its checks may be. That is not hypothetical — the first draft of
 * this table was missing `package-manager`, and the compiler caught it before a
 * release did.
 *
 * Ordered by observation, not by importance. Importance is expressed through
 * severity and blocking, never through time: an important check is not given
 * longer, it is given a clearer result when it cannot finish.
 *
 * These are lower than the figures a gatherer needs, and deliberately so. The
 * expensive work — resolving a package, probing a binary, invoking the project's
 * own Cypress CLI for deep configuration validation — happens *before* the
 * catalogue runs, under timeouts declared by the code that performs it. What is
 * bounded here is a decision over data already in memory.
 */
export const DEFAULT_CATEGORY_TIMEOUT_MS: Readonly<
  Record<CheckCategory, number>
> = Object.freeze({
  /** One version comparison against the declared policy. */
  runtime: 1_000,
  /** One comparison against the installed manager's reported version. */
  "package-manager": 1_000,
  /** Compares already-detected structure against expectations. */
  "project-structure": 2_000,
  /** Decides between conditions gathered from an installation and a binary probe. */
  "cypress-installation": 2_000,
  /** Reads located and validated configuration verdicts. */
  "cypress-configuration": 2_000,
  /** Reads the composed configuration inspection. */
  "qat-configuration": 2_000,
  /** Reads the resolved profile and its presence states. */
  "environment-profiles": 2_000,
  /** Reads two probed output targets. */
  "output-permissions": 2_000,
});

/**
 * Overrides supplied by command-line options or configuration.
 *
 * Every field optional, so a caller can adjust one number without restating the
 * rest — which keeps the defaults above the single source of truth rather than a
 * starting point somebody copies.
 */
export interface TimeoutPolicyOverrides {
  readonly defaultTimeoutMs?: number;
  readonly categoryTimeoutMs?: Readonly<Partial<Record<CheckCategory, number>>>;
  readonly runBudgetMs?: number;
}

/**
 * Builds a validated policy from the defaults plus any overrides.
 *
 * Validation is strict and eager. An invalid bound would otherwise surface as a
 * mysterious "this check is always slow" finding, and the arithmetic that
 * produces that symptom — `NaN` comparisons, a non-integer millisecond count — is
 * precisely what is invisible in a stack trace. Better to reject the number at
 * the boundary, while the person who typed it is still looking at it.
 *
 * @throws RangeError for a non-finite, non-integer or out-of-range value, or for
 *         a category name that does not exist.
 */
export function createTimeoutPolicy(
  overrides: TimeoutPolicyOverrides = {},
): TimeoutPolicy {
  const defaultTimeoutMs = assertUsableTimeout(
    overrides.defaultTimeoutMs ?? DEFAULT_CHECK_TIMEOUT_MS,
    "defaultTimeoutMs",
  );

  const categoryTimeoutMs: Partial<Record<CheckCategory, number>> = {
    ...DEFAULT_CATEGORY_TIMEOUT_MS,
  };

  for (const [category, value] of Object.entries(
    overrides.categoryTimeoutMs ?? {},
  )) {
    // An unknown key would otherwise be accepted and silently ignored: the user
    // would believe they had raised the bound for "networkk" and never discover
    // why their check is still reported as slow.
    if (!isKnownCategory(category)) {
      throw new RangeError(
        `Unknown check category in timeout overrides: "${category}".`,
      );
    }

    if (value !== undefined) {
      categoryTimeoutMs[category] = assertUsableTimeout(
        value,
        `categoryTimeoutMs.${category}`,
      );
    }
  }

  const runBudgetMs = assertUsableBudget(
    overrides.runBudgetMs ?? DEFAULT_RUN_BUDGET_MS,
  );

  return Object.freeze({
    defaultTimeoutMs,
    categoryTimeoutMs: Object.freeze(categoryTimeoutMs),
    runBudgetMs,
  });
}

/**
 * The frozen default policy.
 *
 * Declared after the factory so a top-to-bottom reader meets the function before
 * the call to it. Hoisting would make the earlier order work; relying on hoisting
 * for something a reader can simply be shown is a needless tax on the next person.
 */
export const DEFAULT_TIMEOUT_POLICY: TimeoutPolicy = createTimeoutPolicy();

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A bound must be a positive whole number of milliseconds within the ceiling.
 *
 * `NaN` gets its own sentence because it is the one invalid value that passes
 * every naive check: every comparison against it is false, so a `NaN` bound would
 * silently disable the bound it was meant to set — the exact opposite of intent.
 */
function assertUsableTimeout(value: number, label: string): number {
  if (
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value <= 0 ||
    value > MAX_CHECK_TIMEOUT_MS
  ) {
    throw new RangeError(
      `${label} must be a positive integer number of milliseconds no greater than ${MAX_CHECK_TIMEOUT_MS} (received ${String(value)}).`,
    );
  }

  return value;
}

/** The run budget may legitimately be zero — a caller may want "plan only". */
function assertUsableBudget(value: number): number {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < 0) {
    throw new RangeError(
      `runBudgetMs must be a finite, non-negative integer number of milliseconds (received ${String(value)}).`,
    );
  }

  return value;
}

/**
 * Category names are derived from the defaults table, never from a second list.
 *
 * A parallel array of valid names is the classic way a validation rule and its
 * data drift apart; deriving the set means the two cannot disagree.
 */
function isKnownCategory(value: string): value is CheckCategory {
  return Object.hasOwn(DEFAULT_CATEGORY_TIMEOUT_MS, value);
}
