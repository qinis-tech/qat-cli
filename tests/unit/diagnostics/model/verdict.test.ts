/**
 * The verdict: one word, derived from the gate's word and the caller's strictness.
 *
 * This file used to be large, because `deriveVerdict` used to classify outcomes — counting blocking failures, advisories
 * and gaps. That made it a second implementation of rules the execute gate already applied, with different inputs and a
 * slightly different rule for "blocking"; the guard that compared the two turned the inevitable disagreement into an
 * internal fault.
 *
 * Classification now lives in `buildGates`, which is the only place that has seen both bodies of evidence: the project's
 * shape and the checks' outcomes. So the three questions this file's cases were once organised around are answered
 * elsewhere, and a reader looking for them should know where:
 *
 *   1. does anything block?            `buildGates` — `outcomes.some(failed at error severity)`
 *   2. is there advice to give?        `buildGates` — `warned`, `failed` short of `error`, or a check that could not run
 *   3. did we learn what we set out?   `countIncomplete` / `didNotEstablish`, consumed by `summarise` and by the gate
 *
 * Their cases moved with them: the gate's are in the assessment suites, the gap count's in `summarise.test.ts`, and the
 * agreement between all of them across a real project is `tests/integration/diagnostics/verdict-consistency.test.ts`.
 *
 * ## What is left, and why it is worth its own file
 *
 * A total function of two inputs, and a guard. Small enough to read in one screen — which is the point: the word that
 * decides whether a CI job passes should be something a reviewer can hold in their head, not something they have to
 * trace through five modules.
 */
import { describe, expect, it } from "vitest";

import { OperationReadiness } from "~/core/application/validation.js";
import {
  assertVerdictConsistent,
  deriveVerdict,
  VerdictDivergedError,
  type Verdict,
} from "~/diagnostics/models/verdict.js";

const relaxed = { strict: false } as const;
const strict = { strict: true } as const;

/* -------------------------------------------------------------------------- */
/* deriveVerdict                                                              */
/* -------------------------------------------------------------------------- */

describe("deriveVerdict", () => {
  /**
   * The whole contract, one row at a time, because each row is a policy decision rather than a data point.
   *
   * Written as separate cases instead of a `it.each` table: a table is right for enumerating *inputs*, and wrong for
   * stating *reasons*. Every one of these six has a sentence justifying it, and that sentence is the thing a future
   * reader needs when they are tempted to "simplify" one row into another.
   */
  it("is ready when the gate is ready, whatever the caller asked for", () => {
    // Strictness promotes advice. A gate with no advice to give has nothing to promote, so `--strict` cannot turn a clean
    // run into a failure — a flag that did would be a flag that fails on nothing.
    expect(
      deriveVerdict({ readiness: OperationReadiness.Ready, ...relaxed }),
    ).toBe("ready");
    expect(
      deriveVerdict({ readiness: OperationReadiness.Ready, ...strict }),
    ).toBe("ready");
  });

  it("is ready-with-warnings when the gate advises and the caller is relaxed", () => {
    // The gate already reconciled the shape and the outcomes; "advises" here means a warning, a weak failure, or a check
    // that could not run. One word covers all three, because the reader's action is the same: look at the detail.
    expect(
      deriveVerdict({
        readiness: OperationReadiness.ReadyWithWarnings,
        ...relaxed,
      }),
    ).toBe("ready-with-warnings");
  });

  it("is blocked when the gate advises and the caller asked for strictness", () => {
    // The documented meaning of the flag: advice becomes a refusal. This is the *only* transformation `--strict` may
    // perform, and it happens here rather than inside any finding.
    expect(
      deriveVerdict({
        readiness: OperationReadiness.ReadyWithWarnings,
        ...strict,
      }),
    ).toBe("blocked");
  });

  it("is blocked when the gate is blocked, whatever the caller asked for", () => {
    // There is no `--lax`. A project that cannot run cannot be made runnable by an argument, and a flag that appeared to
    // do so would be the most dangerous option in the tool.
    expect(
      deriveVerdict({ readiness: OperationReadiness.Blocked, ...relaxed }),
    ).toBe("blocked");
    expect(
      deriveVerdict({ readiness: OperationReadiness.Blocked, ...strict }),
    ).toBe("blocked");
  });

  it("uses one vocabulary for the gate and for the word", () => {
    // The two unions are declared separately and happen to be spelled identically. This asserts the correspondence rather
    // than trusting it: if one were ever respelled, every relaxation below would silently return a word the renderer does
    // not know, and the failure would appear in a terminal rather than here.
    for (const readiness of Object.values(OperationReadiness)) {
      expect(deriveVerdict({ readiness, ...relaxed })).toBe(readiness);
    }
  });

  it("is monotone in strictness: it never makes a run more permissive", () => {
    // Stated as a property over the whole domain rather than as three comparisons, because the property is the promise.
    // `never satisfied` would be a regression no individual case above would necessarily catch.
    const rank: Readonly<Record<Verdict, number>> = {
      ready: 0,
      "ready-with-warnings": 1,
      blocked: 2,
    };

    for (const readiness of Object.values(OperationReadiness)) {
      const lenient = deriveVerdict({ readiness, ...relaxed });
      const severe = deriveVerdict({ readiness, ...strict });

      expect(rank[severe]).toBeGreaterThanOrEqual(rank[lenient]);
    }
  });

  it("always answers with one of the three words", () => {
    const words: readonly Verdict[] = [
      "ready",
      "ready-with-warnings",
      "blocked",
    ];

    for (const readiness of Object.values(OperationReadiness)) {
      for (const mode of [relaxed, strict]) {
        expect(words).toContain(deriveVerdict({ readiness, ...mode }));
      }
    }
  });

  it("is pure: the same input gives the same word, repeatedly", () => {
    const input = {
      readiness: OperationReadiness.ReadyWithWarnings,
      ...relaxed,
    } as const;

    expect(deriveVerdict(input)).toBe(deriveVerdict(input));
  });
});

/* -------------------------------------------------------------------------- */
/* assertVerdictConsistent                                                    */
/* -------------------------------------------------------------------------- */

describe("assertVerdictConsistent", () => {
  const EVERY_READINESS: readonly OperationReadiness[] =
    Object.values(OperationReadiness);
  const EVERY_VERDICT: readonly Verdict[] = Object.values(OperationReadiness);

  it.each(EVERY_READINESS)(
    "accepts the word derived from a %s gate",
    (readiness) => {
      for (const mode of [relaxed, strict]) {
        const verdict = deriveVerdict({ readiness, ...mode });

        expect(() =>
          assertVerdictConsistent({ verdict, readiness, ...mode }),
        ).not.toThrow();
      }
    },
  );

  it.each(EVERY_READINESS)(
    "rejects every other word for a %s gate",
    (readiness) => {
      // The exhaustive half. A guard tested only on the pairings a defect happened to produce is a guard that catches that
      // defect and no other, so every wrong word is tried for every gate.
      for (const mode of [relaxed, strict]) {
        const derived = deriveVerdict({ readiness, ...mode });

        for (const verdict of EVERY_VERDICT) {
          if (verdict === derived) continue;

          expect(() =>
            assertVerdictConsistent({ verdict, readiness, ...mode }),
          ).toThrow(VerdictDivergedError);
        }
      }
    },
  );

  it("judges a strict verdict against a strict derivation", () => {
    // Consistency is judged against the same run configuration the verdict came from. Checking a strict verdict with
    // `strict: false` would report a divergence that does not exist — and a guard that cries wolf is a guard people
    // disable.
    const readiness = OperationReadiness.ReadyWithWarnings;
    const verdict = deriveVerdict({ readiness, ...strict });

    expect(verdict).toBe("blocked");
    expect(() =>
      assertVerdictConsistent({ verdict, readiness, ...strict }),
    ).not.toThrow();
    expect(() =>
      assertVerdictConsistent({ verdict, readiness, ...relaxed }),
    ).toThrow(VerdictDivergedError);
  });

  it("names both words, so a log says what disagreed", () => {
    const error = captureError(() =>
      assertVerdictConsistent({
        verdict: "ready",
        readiness: OperationReadiness.Blocked,
        ...relaxed,
      }),
    );

    expect(error.message).toContain("ready");
    expect(error.message).toContain("blocked");
    expect(error.message).toContain("derived, never assigned");
  });
});

/* -------------------------------------------------------------------------- */
/* The error                                                                  */
/* -------------------------------------------------------------------------- */

describe("VerdictDivergedError", () => {
  it("carries the code a handler branches on", () => {
    // The code is what lets the top-level handler report this as an internal fault rather than as a project problem — the
    // difference between exit 4 and exit 2 for the same message.
    const error = new VerdictDivergedError("ready", "blocked");

    expect(error.code).toBe("QAT-DIAG-VERDICT-DIVERGED");
  });

  it("is recognisable as its own type, not merely as an Error", () => {
    // A caller that can only catch `Error` cannot distinguish "the report is inconsistent" from "the disk is full", and
    // the two need different responses.
    const error = new VerdictDivergedError("ready", "blocked");

    expect(error).toBeInstanceOf(VerdictDivergedError);
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("VerdictDivergedError");
  });
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Runs a callback that is expected to throw, and returns the error with its type narrowed.
 *
 * Written here rather than imported: the assertion helper a suite uses should be the one it can read, and these two lines
 * are the whole contract.
 */
function captureError(run: () => void): VerdictDivergedError {
  try {
    run();
  } catch (error) {
    if (error instanceof VerdictDivergedError) return error;
    throw error;
  }

  throw new Error(
    "Expected the call to throw VerdictDivergedError, but it returned.",
  );
}
