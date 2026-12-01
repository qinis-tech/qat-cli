/**
 * Tests for the doctor's status decision.
 *
 * One rule, and the only reason it is a module rather than a ternary inside the handler is that the ternary could not be
 * tested without driving a whole run. Three facts are pinned here:
 *
 *   • a blocked run exits non-zero, whatever the assessment said;
 *   • a run that is not blocked exits with the assessment's own code, unchanged;
 *   • `TestsFailed` is never emitted — not even when a caller hands one in, which is treated as a defect rather than
 *     passed through, because a health finding is not a failing test suite and a pipeline that cannot tell the two apart
 *     investigates the wrong repository.
 *
 * The function takes the assessment's *code* rather than the assessment, so this file needs no fixture for a type it does
 * not own: mapping an assessment to a code is `exitCodeFor`'s business, tested where it lives. What is under test here is
 * only the combination of two facts.
 */
import { describe, expect, it } from "vitest";

import { exitCodeForDoctorRun } from "~/cli/commands/doctor/exit-code.js";
import { ExitCode } from "~/core/errors/index.js";

/**
 * Every code the contract defines.
 *
 * Read from the enum rather than listed, so a sixth code is exercised by the generated cases below without an edit here.
 */
const CODES = Object.values(ExitCode);

/**
 * The codes that outrank everything else.
 *
 * `Internal` because a defect must not be rebadged; `TestsFailed` because it is unrepresentable for a diagnostic run and
 * is consequently mapped to `Internal`. Both are excluded from the "blocking overrides" and "defers unchanged" cases,
 * which only make sense for codes the run can actually produce.
 */
const UNREPRESENTABLE: readonly ExitCode[] = [
  ExitCode.Internal,
  ExitCode.TestsFailed,
];
const PRODUCIBLE = CODES.filter((code) => !UNREPRESENTABLE.includes(code));

describe("exitCodeForDoctorRun", () => {
  describe("a blocked run", () => {
    it("exits non-zero", () => {
      expect(
        exitCodeForDoctorRun({
          blocking: true,
          assessmentCode: ExitCode.Success,
        }),
      ).not.toBe(ExitCode.Success);
    });

    it("uses the invalid-input code, because a project that cannot be used is a defect in the project", () => {
      expect(
        exitCodeForDoctorRun({
          blocking: true,
          assessmentCode: ExitCode.Success,
        }),
      ).toBe(ExitCode.InvalidInput);
    });

    it.each(PRODUCIBLE)(
      "overrides an assessment that would otherwise have exited %d",
      (assessmentCode) => {
        // The assessment answers "is this directory usable"; the catalogue answers "are the conditions a run depends on
        // met". Either can refuse, so blocking has to dominate every answer the other one gives.
        expect(exitCodeForDoctorRun({ blocking: true, assessmentCode })).toBe(
          ExitCode.InvalidInput,
        );
      },
    );
  });

  describe("a run that is not blocked", () => {
    it("exits successfully when the assessment allowed it", () => {
      expect(
        exitCodeForDoctorRun({
          blocking: false,
          assessmentCode: ExitCode.Success,
        }),
      ).toBe(ExitCode.Success);
    });

    it.each(PRODUCIBLE)(
      "defers to an assessment code of %d, unchanged",
      (assessmentCode) => {
        // Not `InvalidInput` unconditionally: if the assessment refused for an environmental reason, that reason is the
        // honest one and this layer has no business rewording it.
        expect(exitCodeForDoctorRun({ blocking: false, assessmentCode })).toBe(
          assessmentCode,
        );
      },
    );
  });

  describe("an internal defect", () => {
    it.each([true, false])(
      "survives as Internal when blocking is %s",
      (blocking) => {
        // The one code that must never be rebadged: if QAT itself broke, reporting "your project is invalid" sends the
        // reader to fix a repository that was never at fault, and hides a bug report in the process.
        expect(
          exitCodeForDoctorRun({ blocking, assessmentCode: ExitCode.Internal }),
        ).toBe(ExitCode.Internal);
      },
    );
  });

  describe("an unrepresentable assessment code", () => {
    it.each([true, false])(
      "maps TestsFailed to Internal when blocking is %s",
      (blocking) => {
        // A health check never executes anything, so an assessment claiming a test failure is a defect in this program.
        // Passing it through is the one way a diagnostic could tell a pipeline the repository's tests failed.
        expect(
          exitCodeForDoctorRun({
            blocking,
            assessmentCode: ExitCode.TestsFailed,
          }),
        ).toBe(ExitCode.Internal);
      },
    );

    it("does not let a blocked verdict mask the defect", () => {
      // Ordering matters: "this program is broken" outranks "this project is blocked", because the second cannot be
      // trusted when the first is true.
      expect(
        exitCodeForDoctorRun({
          blocking: true,
          assessmentCode: ExitCode.TestsFailed,
        }),
      ).not.toBe(ExitCode.InvalidInput);
    });
  });

  describe("the whole domain", () => {
    it("has codes to exercise, so the generated cases above cannot silently run nothing", () => {
      // A guard on the guard: `it.each` over an empty array is a green suite that tests nothing at all.
      expect(CODES.length).toBeGreaterThan(0);
      expect(PRODUCIBLE.length).toBeGreaterThan(0);
    });

    it.each([true, false])(
      "returns a documented code for every input when blocking is %s",
      (blocking) => {
        for (const assessmentCode of CODES) {
          expect(CODES).toContain(
            exitCodeForDoctorRun({ blocking, assessmentCode }),
          );
        }
      },
    );

    it.each([true, false])(
      "never returns TestsFailed when blocking is %s",
      (blocking) => {
        // A pipeline branches on this number alone, and "your tests failed" is the one thing a health check cannot mean —
        // including when it arrives from the caller rather than being computed here.
        for (const assessmentCode of CODES) {
          expect(exitCodeForDoctorRun({ blocking, assessmentCode })).not.toBe(
            ExitCode.TestsFailed,
          );
        }
      },
    );

    it("is pure: the same facts always produce the same code", () => {
      const input = {
        blocking: true,
        assessmentCode: ExitCode.Success,
      } as const;

      expect(exitCodeForDoctorRun(input)).toBe(exitCodeForDoctorRun(input));
      expect(exitCodeForDoctorRun({ ...input })).toBe(
        exitCodeForDoctorRun(input),
      );
    });

    it("reads no fact other than the two it is given", () => {
      // Same blocking value, different assessment codes: the result differs only as far as the rule says it should,
      // which is what proves the decision is a function of its arguments rather than of anything ambient.
      const permitted = exitCodeForDoctorRun({
        blocking: false,
        assessmentCode: ExitCode.Success,
      });
      const refused = exitCodeForDoctorRun({
        blocking: false,
        assessmentCode: ExitCode.Environment,
      });

      expect(permitted).toBe(ExitCode.Success);
      expect(refused).toBe(ExitCode.Environment);
      expect(permitted).not.toBe(refused);
    });
  });
});
