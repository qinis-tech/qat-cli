/**
 * Tests for the doctor's status decision.
 *
 * One rule, and the only reason it is a module rather than a ternary inside the handler is that the ternary could not be
 * tested without driving a whole run. Four facts are pinned here:
 *
 *   • a run the caller has decided to stop exits non-zero;
 *   • a run it has not stopped exits successfully;
 *   • a verdict contradicting that decision is reported as an internal defect rather than resolved by picking a side;
 *   • `TestsFailed` is never emitted — and now not merely filtered, but unexpressible: the function consumes a verdict and
 *     a boolean, so a code from anywhere else cannot reach the process through it.
 *
 * The last point changed shape when this module did. It used to take an assessment's *code* and map `TestsFailed` to
 * `Internal`; it now takes the assessment's *verdict*, which is a closed three-word union, so the only codes it can return
 * are the three it hands out itself. The "never returns TestsFailed" cases below survive as regression guards — a suite
 * that only tests what is currently impossible is how a formerly-impossible defect comes back.
 */
import { describe, expect, it } from "vitest";

import { exitCodeForDoctorRun } from "~/cli/commands/doctor/exit-code.js";
import { OperationReadiness } from "~/core/application/validation.js";
import { ExitCode } from "~/core/errors/index.js";

/**
 * Every verdict the contract defines.
 *
 * Read from the constant object rather than listed, so a fourth verdict is exercised by the generated cases below without
 * an edit here — and so the "has verdicts to exercise" guard at the bottom cannot pass over an empty array.
 */
const VERDICTS = Object.values(OperationReadiness);

/**
 * The codes this module is permitted to return.
 *
 * `Success` for a run that proceeded, `InvalidInput` for one that was stopped, `Internal` for a pairing it cannot
 * resolve. `TestsFailed` is absent by construction, which is why the domain cases assert membership of *this* set rather
 * than merely "not TestsFailed".
 */
const EMITTED: readonly ExitCode[] = [
  ExitCode.Success,
  ExitCode.InvalidInput,
  ExitCode.Internal,
];

describe("exitCodeForDoctorRun", () => {
  describe("a blocked run", () => {
    it("exits non-zero", () => {
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.Blocked,
          blocking: true,
        }),
      ).not.toBe(ExitCode.Success);
    });

    it("uses the invalid-input code, because a project that cannot be used is a defect in the project", () => {
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.Blocked,
          blocking: true,
        }),
      ).toBe(ExitCode.InvalidInput);
    });
  });

  describe("a run the caller has not stopped", () => {
    it.each([OperationReadiness.Ready, OperationReadiness.ReadyWithWarnings])(
      "exits successfully for a %s verdict",
      (verdict) => {
        // `ready-with-warnings` is advice, and advice is not a failure. The caller had the option to disagree by passing
        // `--strict`; it did not, and that decision is already reflected in `blocking`.
        expect(exitCodeForDoctorRun({ verdict, blocking: false })).toBe(
          ExitCode.Success,
        );
      },
    );
  });

  describe("strict mode", () => {
    it("exits non-zero for warnings the caller chose to treat as blocking", () => {
      // The verdict stays `ready-with-warnings` — the report must read the same with and without `--strict` — while the
      // status moves. That divergence is the flag working, not an inconsistency.
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.ReadyWithWarnings,
          blocking: true,
        }),
      ).toBe(ExitCode.InvalidInput);
    });

    it("exits non-zero for a ready verdict paired with a blocking decision", () => {
      // Unreachable from the current pipeline — `ready` means no warnings, so strict mode has nothing to promote — but the
      // module follows the decision rather than the word, and that asymmetry is deliberate: the dangerous direction is
      // claiming success, so when the two facts disagree the quieter one loses.
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.Ready,
          blocking: true,
        }),
      ).toBe(ExitCode.InvalidInput);
    });
  });

  describe("an inconsistent pair", () => {
    it("reports a blocked verdict with no blocking decision as an internal defect", () => {
      // Two layers disagreeing about whether the project may run: one says stop, the other says the run is not stopped.
      // There is no winner to pick from here, and picking one silently is how a green status escapes a refused run.
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.Blocked,
          blocking: false,
        }),
      ).toBe(ExitCode.Internal);
    });

    it("does not let a blocked verdict mask the defect as invalid input", () => {
      // Ordering matters: "this program is broken" outranks "this project is blocked", because the second cannot be
      // trusted when the first is true.
      expect(
        exitCodeForDoctorRun({
          verdict: OperationReadiness.Blocked,
          blocking: false,
        }),
      ).not.toBe(ExitCode.InvalidInput);
    });
  });

  describe("an unrecognised verdict", () => {
    it("reports it as an internal defect rather than falling through to success", () => {
      // A verdict from persisted data, a future release or a mapper that returned `undefined` must not reach the process
      // as a zero. The union is a compile-time promise; this is the boundary where it becomes an exit status.
      expect(
        exitCodeForDoctorRun({
          // @ts-expect-error — deliberately outside the union; that is the case under test.
          verdict: "not-a-verdict",
          blocking: false,
        }),
      ).toBe(ExitCode.Internal);
    });

    it("reports it as an internal defect even when the caller wanted to stop", () => {
      expect(
        exitCodeForDoctorRun({
          // @ts-expect-error — deliberately outside the union; that is the case under test.
          verdict: "",
          blocking: true,
        }),
      ).toBe(ExitCode.Internal);
    });
  });

  describe("the whole domain", () => {
    it("has verdicts to exercise, so the generated cases above cannot silently run nothing", () => {
      // A guard on the guard: `it.each` over an empty array is a green suite that tests nothing at all.
      expect(VERDICTS.length).toBeGreaterThan(0);
      expect(EMITTED.length).toBeGreaterThan(0);
    });

    it.each(VERDICTS)(
      "returns one of the three documented codes for a %s verdict",
      (verdict) => {
        for (const blocking of [true, false]) {
          expect(EMITTED).toContain(
            exitCodeForDoctorRun({ verdict, blocking }),
          );
        }
      },
    );

    it.each(VERDICTS)(
      "never returns TestsFailed for a %s verdict",
      (verdict) => {
        // A pipeline branches on this number alone, and "your tests failed" is the one thing a health check cannot mean.
        // The function no longer takes a code it could pass through, so this can only fail if somebody reintroduces one.
        for (const blocking of [true, false]) {
          expect(exitCodeForDoctorRun({ verdict, blocking })).not.toBe(
            ExitCode.TestsFailed,
          );
        }
      },
    );

    it.each(VERDICTS)(
      "never reports success for a %s verdict the caller stopped",
      (verdict) => {
        // The single guarantee every caller relies on: stopping is never silent.
        expect(exitCodeForDoctorRun({ verdict, blocking: true })).not.toBe(
          ExitCode.Success,
        );
      },
    );

    it("cannot report a refusal for a run the caller allowed", () => {
      // The other direction, and it is asymmetric on purpose. `InvalidInput` implies the caller stopped the run; a
      // permitted run never produces it, so a caller reading a refusal knows its own strictness caused it.
      for (const verdict of [
        OperationReadiness.Ready,
        OperationReadiness.ReadyWithWarnings,
      ]) {
        expect(exitCodeForDoctorRun({ verdict, blocking: false })).toBe(
          ExitCode.Success,
        );
      }
    });

    it("is pure: the same facts always produce the same code", () => {
      const input = {
        verdict: OperationReadiness.Blocked,
        blocking: true,
      } as const;

      expect(exitCodeForDoctorRun(input)).toBe(exitCodeForDoctorRun(input));
      expect(exitCodeForDoctorRun({ ...input })).toBe(
        exitCodeForDoctorRun(input),
      );
    });

    it("reads no fact other than the two it is given", () => {
      // Same verdict, different decision: the result differs exactly as the rule says it should, which is what proves
      // the answer is a function of the arguments rather than of anything ambient.
      const stopped = exitCodeForDoctorRun({
        verdict: OperationReadiness.ReadyWithWarnings,
        blocking: true,
      });
      const permitted = exitCodeForDoctorRun({
        verdict: OperationReadiness.ReadyWithWarnings,
        blocking: false,
      });

      expect(stopped).toBe(ExitCode.InvalidInput);
      expect(permitted).toBe(ExitCode.Success);
      expect(stopped).not.toBe(permitted);
    });
  });
});
