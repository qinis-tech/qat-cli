/**
 * Unit tests for the execution policy: what is allowed, who owns what, and how far a value may go.
 *
 * This file is deliberately about *data and predicates*, not about the rules that consume them. `validate.ts` decides what
 * to do with a rejected value; here the question is only whether the table is complete, whether the guards answer
 * correctly at their boundaries, and whether a pattern can be made to work hard.
 *
 * Several tests exist to pin an *invariant between two tables* rather than a literal — "every approved flag has exactly
 * one policy", "no flag is both approved and reserved". Those are the assertions that catch the change somebody makes at
 * 5pm: a new flag added to one list and forgotten in the other.
 */
import { describe, expect, it } from "vitest";

import type { ApprovedCypressFlag } from "~/execution/domain/contracts.js";
import {
  APPROVED_CYPRESS_FLAGS,
  EXECUTION_OPTION_KEYS,
} from "~/execution/domain/contracts.js";
import { EXECUTION_DEFAULTS } from "~/execution/domain/defaults.js";
import {
  APPROVED_CYPRESS_ARGUMENTS,
  EXECUTION_LIMITS,
  RESERVED_CYPRESS_FLAGS,
  RESERVED_ENVIRONMENT_VARIABLE_PREFIXES,
  RESERVED_FLAG_OWNERS,
  isApprovedCypressFlag,
  isFlagToken,
  isReservedCypressFlag,
  isReservedEnvironmentVariableName,
} from "~/execution/domain/policy.js";

/* -------------------------------------------------------------------------- */
/* Approved arguments                                                          */
/* -------------------------------------------------------------------------- */

describe("APPROVED_CYPRESS_ARGUMENTS", () => {
  it("has exactly one policy per approved flag, and no others", () => {
    expect(Object.keys(APPROVED_CYPRESS_ARGUMENTS).sort()).toStrictEqual(
      [...APPROVED_CYPRESS_FLAGS].sort(),
    );
  });

  it("is frozen, including every entry", () => {
    expect(Object.isFrozen(APPROVED_CYPRESS_ARGUMENTS)).toBe(true);

    for (const policy of Object.values(APPROVED_CYPRESS_ARGUMENTS)) {
      expect(Object.isFrozen(policy)).toBe(true);
    }
  });

  it("marks a switch as carrying no value and no pattern", () => {
    expect(APPROVED_CYPRESS_ARGUMENTS["--parallel"]).toStrictEqual({
      requiresValue: false,
      valuePattern: null,
      rationale: expect.any(String),
    });
  });

  it("gives every valued flag a pattern", () => {
    for (const flag of APPROVED_CYPRESS_FLAGS) {
      const policy = APPROVED_CYPRESS_ARGUMENTS[flag];

      // Either the flag takes a value and constrains it, or it takes neither. A valued flag with no pattern is an
      // unrestricted pass-through, which is the one thing this table exists to prevent.
      expect(policy.requiresValue).toBe(policy.valuePattern !== null);
    }
  });

  it("explains every entry", () => {
    for (const policy of Object.values(APPROVED_CYPRESS_ARGUMENTS)) {
      expect(policy.rationale.length).toBeGreaterThan(0);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Value patterns                                                              */
/* -------------------------------------------------------------------------- */

interface ValueCase {
  readonly flag: ApprovedCypressFlag;
  readonly valid: readonly string[];
  readonly invalid: readonly string[];
}

const VALUE_CASES: readonly ValueCase[] = [
  {
    flag: "--group",
    valid: ["nightly-run", "Smoke_suite", "a.b"],
    invalid: ["", "nightly-run; rm -rf /", "nightly-run\n", "a".repeat(65)],
  },
  {
    flag: "--tag",
    valid: ["smoke,ci", "a b", "release-1.2"],
    invalid: ["", 'quote"inside', "$(whoami)", "semi;colon", "a".repeat(256)],
  },
  {
    flag: "--ci-build-id",
    valid: ["build-123", "ci:42.1", "a_b-c.d"],
    invalid: ["", "build 123", "build/123", "a".repeat(129)],
  },
];

describe.each(VALUE_CASES)("$flag", ({ flag, valid, invalid }) => {
  const pattern = APPROVED_CYPRESS_ARGUMENTS[flag].valuePattern;

  it("accepts the documented shape", () => {
    expect(pattern).not.toBeNull();

    for (const value of valid) {
      expect(pattern?.test(value)).toBe(true);
    }
  });

  it("refuses an empty value", () => {
    expect(pattern?.test("")).toBe(false);
  });

  it("refuses shell metacharacters and embedded newlines", () => {
    // Anchoring is what makes these fail. Without `^…$` a value carrying a trailing command would still match at the
    // start, and the pattern would be a suggestion rather than a constraint.
    for (const value of invalid) {
      expect(pattern?.test(value)).toBe(false);
    }
  });

  it("refuses a value past its length bound", () => {
    expect(pattern?.test("a".repeat(10_000))).toBe(false);
  });
});

describe("value patterns, as a group", () => {
  it("evaluates a hostile value in bounded time", () => {
    // Catastrophic backtracking would be a denial-of-service surface reachable from a command line. The classes are flat
    // and the quantifiers are bounded, so this is a regression guard rather than a benchmark: the budget is generous by
    // two orders of magnitude, and it only fails if a future edit introduces real backtracking.
    const hostile = "a".repeat(100_000);
    const started = performance.now();

    for (const policy of Object.values(APPROVED_CYPRESS_ARGUMENTS)) {
      policy.valuePattern?.test(hostile);
    }

    expect(performance.now() - started).toBeLessThan(50);
  });
});

/* -------------------------------------------------------------------------- */
/* Reserved flags and their owners                                             */
/* -------------------------------------------------------------------------- */

describe("RESERVED_CYPRESS_FLAGS", () => {
  it("shares no flag with the approved set", () => {
    const overlap = RESERVED_CYPRESS_FLAGS.filter((flag) =>
      isApprovedCypressFlag(flag),
    );

    // One fact, one owner. A flag in both tables would be accepted by pairing and refused by the schema, and the message
    // a user saw would depend on which stage ran last.
    expect(overlap).toStrictEqual([]);
  });

  it("contains no duplicates", () => {
    expect(new Set(RESERVED_CYPRESS_FLAGS).size).toBe(
      RESERVED_CYPRESS_FLAGS.length,
    );
  });
});

describe("RESERVED_FLAG_OWNERS", () => {
  it("has exactly one owner per reserved flag, and no others", () => {
    expect(Object.keys(RESERVED_FLAG_OWNERS).sort()).toStrictEqual(
      [...RESERVED_CYPRESS_FLAGS].sort(),
    );
  });

  it("names only real option keys as owners", () => {
    const optionKeys: readonly string[] = EXECUTION_OPTION_KEYS;
    const unknown = Object.values(RESERVED_FLAG_OWNERS).filter(
      (owner) => !optionKeys.includes(owner),
    );

    expect(unknown).toStrictEqual([]);
  });

  it("is frozen", () => {
    expect(Object.isFrozen(RESERVED_FLAG_OWNERS)).toBe(true);
  });

  it.each([
    ["--spec", "specSelection"],
    ["--config", "options"],
    ["--config-file", "cypressConfigFile"],
    ["--headed", "mode"],
    ["--headless", "mode"],
  ] as const)("points %s at %s", (flag, owner) => {
    expect(RESERVED_FLAG_OWNERS[flag]).toBe(owner);
  });

  it("sends a credential to the resolved environment rather than to an option", () => {
    // The one mapping that is a design decision rather than a rename: `--key` cannot be satisfied by an option a user can
    // set, so the message it produces has to name an action — declare a secret — instead.
    expect(RESERVED_FLAG_OWNERS["--key"]).toBe("resolvedEnvironment");
  });
});

/* -------------------------------------------------------------------------- */
/* Guards                                                                      */
/* -------------------------------------------------------------------------- */

describe("isApprovedCypressFlag", () => {
  it.each([...APPROVED_CYPRESS_FLAGS])("accepts %s", (flag) => {
    expect(isApprovedCypressFlag(flag)).toBe(true);
  });

  it.each([...RESERVED_CYPRESS_FLAGS])(
    "refuses the reserved flag %s",
    (flag) => {
      expect(isApprovedCypressFlag(flag)).toBe(false);
    },
  );

  it.each([
    ["--dev"],
    ["--tag "],
    [" --tag"],
    ["--TAG"],
    ["-t"],
    ["tag"],
    [""],
  ])("refuses %j", (value) => {
    expect(isApprovedCypressFlag(value)).toBe(false);
  });
});

describe("isReservedCypressFlag", () => {
  it.each([...RESERVED_CYPRESS_FLAGS])("accepts %s", (flag) => {
    expect(isReservedCypressFlag(flag)).toBe(true);
  });

  it.each([...APPROVED_CYPRESS_FLAGS])(
    "refuses the approved flag %s",
    (flag) => {
      expect(isReservedCypressFlag(flag)).toBe(false);
    },
  );

  it.each([["--env-file"], ["--envs"], ["--environment"], ["--"]])(
    "refuses %j",
    (value) => {
      expect(isReservedCypressFlag(value)).toBe(false);
    },
  );
});

describe("isFlagToken", () => {
  it.each([
    ["--tag", true],
    ["--", true],
    ["-t", false],
    ["tag", false],
    ["", false],
    ["–tag", false],
  ])("%j is a flag token: %s", (token, expected) => {
    // `'--'` counts as a flag, and that is deliberate: pairing treats it as a flag with a name the allow-list refuses,
    // which produces an "unknown flag" message. Treating it as a value would let it be swallowed as, say, the value of a
    // preceding `--tag`.
    expect(isFlagToken(token)).toBe(expected);
  });
});

describe("isReservedEnvironmentVariableName", () => {
  it.each([
    ["CYPRESS_baseUrl", true],
    ["CYPRESS_", true],
    ["CYPRESS_RETRIES", true],
    ["API_URL", false],
    ["MY_CYPRESS_URL", false],
  ])("%s is reserved: %s", (name, expected) => {
    expect(isReservedEnvironmentVariableName(name)).toBe(expected);
  });

  it("is case-sensitive, because environment names are", () => {
    // `cypress_baseUrl` is a different variable from `CYPRESS_baseUrl` on every POSIX host, and Cypress only promotes the
    // upper-case form. Refusing the lower-case spelling would forbid a variable that cannot influence the run.
    expect(isReservedEnvironmentVariableName("cypress_baseUrl")).toBe(false);
  });

  it("declares its prefixes rather than hard-coding them in the guard", () => {
    expect(RESERVED_ENVIRONMENT_VARIABLE_PREFIXES).toStrictEqual(["CYPRESS_"]);
    for (const prefix of RESERVED_ENVIRONMENT_VARIABLE_PREFIXES) {
      expect(isReservedEnvironmentVariableName(`${prefix}anything`)).toBe(true);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Limits                                                                      */
/* -------------------------------------------------------------------------- */

describe("EXECUTION_LIMITS", () => {
  it("is frozen", () => {
    expect(Object.isFrozen(EXECUTION_LIMITS)).toBe(true);
  });

  it("holds whole, non-negative numbers", () => {
    for (const [name, value] of Object.entries(EXECUTION_LIMITS)) {
      expect(Number.isInteger(value), `${name} must be an integer`).toBe(true);
      expect(value, `${name} must not be negative`).toBeGreaterThan(0);
    }
  });

  it("orders its ranges so a valid value exists in each", () => {
    expect(EXECUTION_LIMITS.minTimeoutMs).toBeLessThan(
      EXECUTION_LIMITS.maxTimeoutMs,
    );
    expect(EXECUTION_LIMITS.minRunIdLength).toBeLessThan(
      EXECUTION_LIMITS.maxRunIdLength,
    );
    expect(EXECUTION_LIMITS.maxTerminationGraceMs).toBeLessThan(
      EXECUTION_LIMITS.maxTimeoutMs,
    );
  });

  it("allows a grace window that fits inside the longest run", () => {
    expect(EXECUTION_LIMITS.maxTerminationGraceMs).toBeLessThanOrEqual(
      EXECUTION_LIMITS.maxTimeoutMs,
    );
  });

  it("pins the relationship that makes a very short run need a shorter grace", () => {
    // A consequence worth having written down: the shipped grace (10s) is longer than the shortest permitted budget (1s),
    // so `--timeout 1000` with default options is refused by the schema as `termination-grace-exceeds-timeout`. The
    // refusal is correct — the grace must be shorter than the budget — and it means a caller shortening the budget has to
    // shorten the grace with it. Pinned here so the pairing is visible to whoever changes either number.
    expect(
      EXECUTION_DEFAULTS.options.terminationGraceMs,
    ).toBeGreaterThanOrEqual(EXECUTION_LIMITS.minTimeoutMs);
  });
});
