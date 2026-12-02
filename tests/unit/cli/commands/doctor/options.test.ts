/**
 * Tests for the doctor command's option parsing.
 *
 * The rules under test decide whether a diagnostic run happens at all, so they are asserted here rather than through the
 * handler: a mistyped flag must fail before anything is read, and every rejected value must arrive with the alternatives that
 * would have been accepted.
 *
 * Three invariants run through the file:
 *
 *   • the parser *aggregates* — five bad options produce one error carrying five issues, not five runs of the command;
 *   • the category vocabulary is the engine's, read from `CheckCategory` rather than restated, so a test cannot pass while the
 *     command advertises a category the catalogue has never heard of;
 *   • an absent option stays absent — for the two selections. `environment` and `directory` are optional by policy: a run may
 *     legitimately name neither, and the resolver downstream applies its own precedence.
 *
 * ## Where the format decision lives, and why this file now asserts it
 *
 * Format can arrive two ways: `--format` belongs to this command, `--json` belongs to the program. This function is the only
 * one that receives **both**, so it is the only one that can apply the precedence — an explicit format wins, and the switch
 * applies only when nothing was named.
 *
 * An earlier revision left an absent format absent, on the argument that the command would resolve it. The command could not:
 * it had to reconstruct the pair from a validated value and a global flag, and the flag was lost. `qat doctor --json` printed
 * the human report for an entire revision while `--help` advertised the switch.
 *
 * Two consequences for this file:
 *
 *   • `format` is total on `DoctorOptions`, and the default case asserts `"pretty"` rather than asserting absence. Absence was
 *     the design that failed, so it cannot be the expectation that guards it.
 *   • the precedence cases live here, because this is where the decision is made. `handler.test.ts` asserts that the answer was
 *     forwarded, not what it is.
 *
 * ## Why every case goes through a helper
 *
 * `no-conditional-expect` forbids an expectation under an `if` or inside a `catch`, and the obvious alternatives are worse: a
 * non-null assertion hides a real `undefined`, and an `as` cast that claims to remove one does not. So the helpers below do the
 * narrowing by *throwing* — a failure in the setup is a failed test with a clear message — and every expectation sits
 * unconditionally at the top level of its case.
 *
 * ## Why the two types are derived, not imported
 *
 * `options.ts` exports `RawDoctorOptions`, `parseDoctorOptions`, `validateDoctorOptions` and `DoctorOptionError`. It does not
 * export a name for the *parsed* shape, and inventing one here would be a second definition of a type the module already owns.
 * Reading it off the function — and the issue shape off the error that carries them — means this file cannot drift from the
 * module even if the internal names change.
 */
import { describe, expect, it } from "vitest";

import {
  DoctorOptionError,
  parseDoctorOptions,
  validateDoctorOptions,
  type RawDoctorOptions,
} from "~/cli/commands/doctor/options.js";
import { CheckCategory } from "~/core/application/checks.js";
import { InvalidArgumentError } from "~/core/errors/index.js";

/** The parsed options, taken from the function that produces them. */
type DoctorOptions = ReturnType<typeof parseDoctorOptions>;

/** One rejected option, taken from the error that carries them. */
type DoctorOptionIssue = DoctorOptionError["issues"][number];

/** The engine's categories, in declaration order. Read, never restated. */
const CATEGORIES = Object.values(CheckCategory);

/**
 * The category at `index`, proved present.
 *
 * `CATEGORIES[index]` is `CheckCategory | undefined` under `noUncheckedIndexedAccess`, and the two tempting ways to silence
 * that are both wrong here: `!` would turn a catalogue change into a confusing runtime failure inside an expectation, and `as`
 * does not narrow at all. Throwing names the real problem — "the catalogue has fewer categories than this test assumes" —
 * which is a setup defect, not a product one.
 */
function categoryAt(index: number): (typeof CATEGORIES)[number] {
  const value = CATEGORIES[index];

  if (value === undefined) {
    throw new Error(
      `expected the catalogue to declare at least ${index + 1} categories`,
    );
  }

  return value;
}

/** The first two categories, named so the cases below read as prose rather than as array arithmetic. */
const FIRST_CATEGORY = categoryAt(0);
const SECOND_CATEGORY = categoryAt(1);

/** Runs the parser and returns the error it raised, failing the test if it raised none. */
function captureError(raw: RawDoctorOptions): DoctorOptionError {
  try {
    parseDoctorOptions(raw);
  } catch (error) {
    if (error instanceof DoctorOptionError) return error;
    throw error;
  }

  throw new Error(
    "expected the parser to refuse these options, and it did not",
  );
}

/** The issues the parser reported. */
function captureIssues(raw: RawDoctorOptions): readonly DoctorOptionIssue[] {
  return captureError(raw).issues;
}

/** The first issue, proved present and typed without an assertion. */
function firstIssue(raw: RawDoctorOptions): DoctorOptionIssue {
  const [first] = captureIssues(raw);

  if (first === undefined) {
    throw new Error("expected at least one issue, and none was reported");
  }

  return first;
}

/** Validates and returns the options, failing the test if validation refused them. */
function requireOptions(raw: RawDoctorOptions): DoctorOptions {
  const result = validateDoctorOptions(raw);

  if (!result.ok) {
    throw new Error(
      `expected valid options, got issues for: ${result.issues.map((issue) => issue.option).join(", ")}`,
    );
  }

  return result.options;
}

/** Validates and returns the issues, failing the test if validation accepted the input. */
function requireIssues(raw: RawDoctorOptions): readonly DoctorOptionIssue[] {
  const result = validateDoctorOptions(raw);

  if (result.ok) {
    throw new Error("expected validation to fail, and it accepted the input");
  }

  return result.issues;
}

describe("parseDoctorOptions", () => {
  describe("defaults", () => {
    it("resolves what the user supplied and invents nothing else", () => {
      const options = parseDoctorOptions({});

      // The two options with a documented default *inside the command*: every category runs, and strictness is off.
      expect(options.categories).toStrictEqual(CATEGORIES);
      expect(options.strict).toBe(false);
    });

    it("omits the two selections rather than setting them to undefined", () => {
      const options = parseDoctorOptions({});

      // Meaningful under `exactOptionalPropertyTypes`: "absent" and "present but undefined" are different facts, and the
      // resolver downstream is entitled to rely on absence to mean "the user named nothing".
      expect(Object.hasOwn(options, "environment")).toBe(false);
      expect(Object.hasOwn(options, "directory")).toBe(false);
    });

    it("resolves the format to pretty when nothing named one", () => {
      // The field is total, and this is the case that says so. It used to assert *absence* — the design in which the command
      // had to resolve the format itself — and that design is what made `--json` unreachable: the state it depended on was
      // consumed before the command could read it.
      //
      // A test asserting absence here would be green while the command printed human output to a pipeline, which is exactly
      // what it was.
      expect(parseDoctorOptions({}).format).toBe("pretty");
    });

    it("returns a frozen value, so a handler cannot adjust a validated request", () => {
      expect(Object.isFrozen(parseDoctorOptions({}))).toBe(true);
    });

    it("is deterministic: the same input twice produces equal results", () => {
      const raw: RawDoctorOptions = {
        category: [FIRST_CATEGORY],
        strict: "true",
      };

      expect(parseDoctorOptions(raw)).toStrictEqual(parseDoctorOptions(raw));
    });
  });

  describe("format", () => {
    it("accepts json", () => {
      expect(parseDoctorOptions({ format: "json" }).format).toBe("json");
    });

    it("accepts pretty", () => {
      expect(parseDoctorOptions({ format: "pretty" }).format).toBe("pretty");
    });

    it("takes the program-wide switch when no format was named", () => {
      // The precedence rule, stated where it is decided. `--json` never reaches `commandOptions` — it is a program option —
      // so it can only arrive here as `raw.json`, and this is the assertion whose absence let the switch do nothing.
      expect(parseDoctorOptions({ json: true }).format).toBe("json");
    });

    it("lets an explicit format override the program-wide switch", () => {
      // The more specific request wins. The reverse would make `--format pretty --json` silently ignore the format.
      expect(parseDoctorOptions({ format: "pretty", json: true }).format).toBe(
        "pretty",
      );
    });

    it("takes the explicit format even when the switch is off", () => {
      // The mirror of the case above, and worth its own line: without it, an implementation that returned `"json"` whenever
      // *either* input asked for it would pass every assertion above.
      expect(parseDoctorOptions({ format: "json", json: false }).format).toBe(
        "json",
      );
    });

    it("rejects an unknown format and names the alternatives", () => {
      const issue = firstIssue({ format: "yaml" });

      expect(issue.option).toBe("format");
      expect(issue.hint).toContain("pretty");
      expect(issue.hint).toContain("json");
    });

    it("rejects a blank value rather than silently falling back", () => {
      // Falling back here would print human-readable output to somebody who asked for JSON.
      expect(() => parseDoctorOptions({ format: "  " })).toThrow(
        DoctorOptionError,
      );
    });

    it("does not let the program switch rescue a blank format", () => {
      // A blank `--format` is a mistake even when `--json` was also given: the user typed something, and it is unusable.
      // Treating it as absent would make a typo behave as a valid request for a different format.
      expect(() => parseDoctorOptions({ format: "  ", json: true })).toThrow(
        DoctorOptionError,
      );
    });

    it("is case-sensitive, so help text and accepted values cannot diverge", () => {
      expect(() => parseDoctorOptions({ format: "JSON" })).toThrow(
        DoctorOptionError,
      );
    });
  });

  describe("categories", () => {
    it("accepts a single category", () => {
      expect(
        parseDoctorOptions({ category: FIRST_CATEGORY }).categories,
      ).toStrictEqual([FIRST_CATEGORY]);
    });

    it("accepts a repeated flag", () => {
      const selected = [FIRST_CATEGORY, SECOND_CATEGORY];

      expect(
        parseDoctorOptions({ category: selected }).categories,
      ).toStrictEqual(selected);
    });

    it("splits comma-separated values, because that is the habit people bring to a repeatable flag", () => {
      expect(
        parseDoctorOptions({ category: `${FIRST_CATEGORY},${SECOND_CATEGORY}` })
          .categories,
      ).toStrictEqual([FIRST_CATEGORY, SECOND_CATEGORY]);
    });

    it("trims surrounding whitespace around each value", () => {
      expect(
        parseDoctorOptions({ category: `  ${FIRST_CATEGORY}  ` }).categories,
      ).toStrictEqual([FIRST_CATEGORY]);
    });

    it("drops empty entries instead of reporting them as unknown", () => {
      expect(
        parseDoctorOptions({ category: `${FIRST_CATEGORY},,` }).categories,
      ).toStrictEqual([FIRST_CATEGORY]);
    });

    it("treats an empty selection as 'no filter'", () => {
      expect(parseDoctorOptions({ category: [] }).categories).toStrictEqual(
        CATEGORIES,
      );
      expect(parseDoctorOptions({ category: "   " }).categories).toStrictEqual(
        CATEGORIES,
      );
    });

    it("deduplicates while preserving declaration order, so a report cannot be reordered by a shell history", () => {
      const last = categoryAt(CATEGORIES.length - 1);

      // The last category twice and the first once, given in reverse.
      const options = parseDoctorOptions({
        category: [last, FIRST_CATEGORY, last],
      });

      expect(options.categories).toStrictEqual([FIRST_CATEGORY, last]);
    });

    it("rejects an unknown value with the offending name and the valid set", () => {
      const issue = firstIssue({ category: "dependancies" });

      expect(issue.option).toBe("category");
      expect(issue.value).toContain("dependancies");
      expect(issue.hint).toContain(FIRST_CATEGORY);
    });

    it("reports every unknown value once, not one per run", () => {
      const issue = firstIssue({ category: "nope,also-nope" });

      expect(captureIssues({ category: "nope,also-nope" })).toHaveLength(1);
      expect(issue.value).toContain("nope");
      expect(issue.value).toContain("also-nope");
    });
  });

  describe("environment", () => {
    it("is absent when not supplied", () => {
      expect(Object.hasOwn(parseDoctorOptions({}), "environment")).toBe(false);
    });

    it("is trimmed when supplied", () => {
      expect(parseDoctorOptions({ env: "  staging " }).environment).toBe(
        "staging",
      );
    });

    it("rejects a blank name, because that is not 'unset'", () => {
      // A present-but-empty selection must not fall through to the configured default: that is how a run ends up against an
      // environment nobody chose.
      expect(() => parseDoctorOptions({ env: "   " })).toThrow(
        DoctorOptionError,
      );
    });

    it("rejects a name beyond the documented length", () => {
      expect(() => parseDoctorOptions({ env: "a".repeat(65) })).toThrow(
        DoctorOptionError,
      );
    });

    it("accepts a name at the documented limit", () => {
      expect(
        parseDoctorOptions({ env: "a".repeat(64) }).environment,
      ).toHaveLength(64);
    });
  });

  describe("strict", () => {
    it.each([
      [undefined, false],
      [true, true],
      ["true", true],
      ["1", true],
      [false, false],
      ["false", false],
      ["0", false],
    ] as const)("reads %s as %s", (input, expected) => {
      const raw: RawDoctorOptions =
        input === undefined ? {} : { strict: input };

      expect(parseDoctorOptions(raw).strict).toBe(expected);
    });

    it("rejects a value it cannot interpret rather than treating it as true", () => {
      expect(() => parseDoctorOptions({ strict: "maybe" })).toThrow(
        DoctorOptionError,
      );
    });
  });

  describe("directory", () => {
    it("is absent when not supplied, so the resolver can apply its own precedence", () => {
      expect(Object.hasOwn(parseDoctorOptions({}), "directory")).toBe(false);
    });

    it("is trimmed when supplied", () => {
      expect(
        parseDoctorOptions({ directory: " ./packages/api " }).directory,
      ).toBe("./packages/api");
    });

    it("rejects an empty positional argument", () => {
      expect(() => parseDoctorOptions({ directory: "   " })).toThrow(
        DoctorOptionError,
      );
    });

    it("rejects a null byte, which no path syscall could survive", () => {
      expect(() => parseDoctorOptions({ directory: "packages\0api" })).toThrow(
        DoctorOptionError,
      );
    });

    it("does not check existence: that is a filesystem question, and this module is pure", () => {
      // A path that does not exist is legal *input*; the resolver refuses it later, once, with a message that can name which
      // of the three sources it came from.
      expect(
        parseDoctorOptions({ directory: "/definitely/not/here" }).directory,
      ).toBe("/definitely/not/here");
    });
  });
});

describe("validateDoctorOptions", () => {
  it("returns the options rather than throwing", () => {
    expect(requireOptions({ format: "json" }).format).toBe("json");
  });

  it("reports every bad option at once", () => {
    const issues = requireIssues({
      category: "nope",
      format: "yaml",
      env: "",
      strict: "maybe",
      directory: "   ",
    });

    expect(issues.length).toBeGreaterThanOrEqual(4);
    expect(new Set(issues.map((issue) => issue.option))).toStrictEqual(
      new Set(["category", "format", "env", "strict", "directory"]),
    );
  });

  it("keeps the offending option's name separate from the sentence about it", () => {
    // Separate fields so a renderer can align a list of problems without re-parsing our prose.
    expect(firstIssue({ format: "yaml" })).toMatchObject({
      option: "format",
      value: "yaml",
    });
  });
});

describe("DoctorOptionError", () => {
  it("belongs to the category the bootstrap maps to a usage exit", () => {
    // The assertion that matters is the *class*: the exit status is derived from the error's category, so an error outside
    // the invalid-argument family lands on the internal-defect code. That is precisely what happened when this class carried
    // a private `QAT-CLI-USAGE` marker instead: `qat doctor ""` exited 4 while `qat --nope` exited 2, for the same kind of
    // mistake.
    expect(captureError({ format: "yaml" })).toBeInstanceOf(
      InvalidArgumentError,
    );
  });

  it("carries the code a script matches on", () => {
    // The literal, not a derived value: this is the identifier a caller greps for in CI logs, and `--log-level verbose` — a
    // program-level usage error — renders the same one. Two codes for one class of failure would mean a script had to know
    // which layer refused it.
    expect(captureError({ format: "yaml" }).code).toBe("QAT1001");
  });

  it("joins the issues into a message, so a caught error still reads as one sentence", () => {
    const message = captureError({ format: "yaml", env: "" }).message;

    expect(message).toContain("format");
    expect(message).toContain("environment");
  });

  it("is frozen, so a catch site cannot edit the issues before rendering them", () => {
    expect(Object.isFrozen(captureError({ format: "yaml" }))).toBe(true);
  });
});
