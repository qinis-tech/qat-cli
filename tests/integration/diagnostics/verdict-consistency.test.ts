/**
 * The invariant the whole command rests on, tested where the modules meet.
 *
 * Each module is unit-tested against its own contract:
 *
 *   `summarise`             counts what it is given
 *   `deriveVerdict`         turns the execute gate's readiness and a strictness flag into one word
 *   `assessProject`         builds that gate from the project's shape *and* the same outcomes
 *   `exitCodeForDoctorRun`  turns the verdict into an exit status, refusing to trust a contradiction
 *   `assertVerdictConsistent` refuses a verdict that was assigned rather than derived
 *
 * Every one of them can pass its own suite while the chain disagrees with itself — which is precisely what happened: a
 * gate said `blocked` while a second derivation from the outcome list said `ready-with-warnings`, and four end-to-end
 * cases exited `4`. A unit test cannot see that, because the disagreement lives *between* the modules.
 *
 * ## What changed here, and why the obvious sections are gone
 *
 * This file used to compare `deriveVerdict(outcomes)` against the gate. That comparison was itself a second
 * implementation: two functions deciding one word from two different inputs, and the guard that compared them turned the
 * inevitable disagreement into an internal fault. Classification now happens once, in the gate, and this file asserts the
 * properties that must hold between the two *channels* rather than between two derivations:
 *
 *   • a blocking failure among the outcomes implies a blocked gate;
 *   • a warning, or a check that could not run, implies the gate is not `ready`;
 *   • and — the direction that used to crash — a gate blocked by a **project** condition with no failed outcome at all is
 *     legal, produces the word `blocked`, and exits `2` rather than `4`.
 *
 * The last of those is the regression test. It is the case the old chain could not express, and the reason a project
 * whose configuration is missing failed four of thirteen end-to-end cases.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { exitCodeForDoctorRun } from "~/cli/commands/doctor/exit-code.js";
import {
  CheckSkipReason,
  CheckStatus,
  type CheckFinding,
  type CheckOutcome,
} from "~/core/application/checks.js";
import {
  OperationReadiness,
  QatOperation,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import { ExitCode } from "~/core/errors/index.js";
import { summarise } from "~/diagnostics/models/summarise.js";
import {
  assertVerdictConsistent,
  deriveVerdict,
  VerdictDivergedError,
  type Verdict,
} from "~/diagnostics/models/verdict.js";
import { assessProject } from "~/project/validation/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

function finding(overrides: Partial<CheckFinding> = {}): CheckFinding {
  const base: CheckFinding = {
    code: "QAT-H018",
    severity: "error",
    explanation: "A condition was observed.",
  };

  return { ...base, ...overrides };
}

const passed = (
  check: CheckOutcome["check"] = "runtime.node-version",
): CheckOutcome => ({
  check,
  category: "runtime",
  severity: "error",
  status: CheckStatus.Passed,
});

const warned = (
  check: CheckOutcome["check"] = "cypress.installed",
): CheckOutcome => ({
  check,
  category: "cypress-installation",
  severity: "warning",
  status: CheckStatus.Warned,
  finding: finding({ code: "QAT-H015", severity: "warning" }),
});

const failed = (
  check: CheckOutcome["check"] = "cypress.configuration-located",
): CheckOutcome => ({
  check,
  category: "cypress-configuration",
  severity: "error",
  status: CheckStatus.Failed,
  finding: finding(),
});

/** A skip whose cause is already an outcome in the same report — a consequence, not an absence. */
const cascade = (
  check: CheckOutcome["check"] = "cypress.version-supported",
): CheckOutcome => ({
  check,
  category: "cypress-installation",
  severity: "error",
  status: CheckStatus.Skipped,
  reason: CheckSkipReason.PreconditionFailed,
  explanation: "Skipped because cypress.installed did not produce a verdict.",
});

/** A skip with nothing behind it — the one absence nothing else in the report records. */
const gap = (
  check: CheckOutcome["check"] = "environment.package-manager",
): CheckOutcome => ({
  check,
  category: "package-manager",
  severity: "warning",
  status: CheckStatus.Skipped,
  reason: CheckSkipReason.InputUnavailable,
  explanation:
    "The package-manager evidence this check reads was not gathered.",
});

/**
 * The outcome sets the chain must agree about.
 *
 * Named rather than generated from a cross-product: a named set is a claim about a *situation*, and when one breaks the
 * failure message says which situation, not which index.
 */
const SCENARIOS = {
  "everything that applied passed": [passed(), passed("project.recognised")],
  "a warning and nothing else": [passed(), warned()],
  "a failure and the checks it prevented": [
    failed(),
    cascade(),
    cascade("cypress.version-supported"),
  ],
  "a gap and no findings": [passed(), gap()],
  "a failure among warnings and gaps": [failed(), warned(), gap(), cascade()],
  "nothing ran at all": [] as readonly CheckOutcome[],
} satisfies Record<string, readonly CheckOutcome[]>;

/** Ordered severity, so "this may be more severe, never less" is an assertion rather than a paragraph. */
const RANK: Readonly<Record<OperationReadiness | Verdict, number>> = {
  ready: 0,
  "ready-with-warnings": 1,
  blocked: 2,
};

/**
 * A manifest declaring the framework, a configuration Cypress would load, a spec directory, an installed package and a
 * lockfile.
 *
 * Every member is load-bearing: without the spec directory the layout is unsupported, without the installed package the
 * dependency check fails, without the lockfile the package-manager check advises. Any of those would put a project
 * finding into the gate and turn the assessment section into a test of the fixture.
 */
async function writeProject(
  files: Readonly<Record<string, unknown>>,
  extra: Readonly<Record<string, string>> = {},
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qat-verdict-"));

  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, JSON.stringify(contents), "utf8");
  }

  for (const [path, contents] of Object.entries(extra)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, contents, "utf8");
  }

  return root;
}

function buildRunnableProject(): Promise<string> {
  return writeProject(
    {
      "package.json": {
        name: "verdict-fixture",
        version: "1.0.0",
        devDependencies: { cypress: "^13.15.0" },
      },
      "package-lock.json": { name: "verdict-fixture", lockfileVersion: 3 },
      "node_modules/cypress/package.json": {
        name: "cypress",
        version: "13.15.0",
      },
    },
    {
      "cypress.config.ts": "export default {};\n",
      "cypress/e2e/example.cy.ts": "// spec\n",
    },
  );
}

/**
 * A Cypress project with no configuration file.
 *
 * The shape that used to crash: detection blocks it with `QAT-D002`, which lives in the assessment and in no outcome at
 * all, because the check that would report it skips for want of evidence.
 */
function buildUnconfiguredProject(): Promise<string> {
  return writeProject(
    {
      "package.json": {
        name: "verdict-fixture",
        version: "1.0.0",
        devDependencies: { cypress: "^13.15.0" },
      },
      "node_modules/cypress/package.json": {
        name: "cypress",
        version: "13.15.0",
      },
    },
    { "cypress/e2e/example.cy.ts": "// spec\n" },
  );
}

/* -------------------------------------------------------------------------- */
/* summarise                                                                  */
/* -------------------------------------------------------------------------- */

describe("the summary agrees with the outcomes it describes", () => {
  it.each(Object.entries(SCENARIOS))("%s", (_name, outcomes) => {
    const summary = summarise(outcomes);

    expect(summary.total).toBe(outcomes.length);
    expect(summary.byStatus[CheckStatus.Skipped]).toBe(
      outcomes.filter((outcome) => outcome.status === CheckStatus.Skipped)
        .length,
    );

    // The gap count is a subset of the skip count, never a separate tally. If it ever exceeds it, `incomplete` has
    // started counting something that is not a skip — and every sentence built from it describes a different number from
    // the one printed beside it.
    const gaps = outcomes.filter(
      (outcome) =>
        outcome.status === CheckStatus.Skipped &&
        outcome.reason === CheckSkipReason.InputUnavailable,
    ).length;

    expect(summary.incomplete).toBe(gaps);
    expect(summary.incomplete).toBeLessThanOrEqual(
      summary.byStatus[CheckStatus.Skipped],
    );
  });
});

/* -------------------------------------------------------------------------- */
/* deriveVerdict                                                              */
/* -------------------------------------------------------------------------- */

describe("the verdict is a total function of the gate and the caller", () => {
  /**
   * Six cases, and the table is the whole contract. `deriveVerdict` decides nothing about the run — the gate did that —
   * so there is nothing here to vary except the word it is given and whether the caller asked for strictness.
   */
  const TABLE: readonly (readonly [OperationReadiness, boolean, Verdict])[] = [
    [OperationReadiness.Ready, false, "ready"],
    [OperationReadiness.Ready, true, "ready"],
    [OperationReadiness.ReadyWithWarnings, false, "ready-with-warnings"],
    [OperationReadiness.ReadyWithWarnings, true, "blocked"],
    [OperationReadiness.Blocked, false, "blocked"],
    [OperationReadiness.Blocked, true, "blocked"],
  ];

  it.each(TABLE)("gate %s + strict=%s → %s", (readiness, strict, expected) => {
    expect(deriveVerdict({ readiness, strict })).toBe(expected);
  });

  it("does not let strictness make a run permissive", () => {
    // The only direction strict may move is towards refusing. A `--strict` that turned `blocked` into anything else
    // would be a flag that makes a broken project runnable.
    expect(
      deriveVerdict({ readiness: OperationReadiness.Blocked, strict: true }),
    ).toBe("blocked");
  });

  it("is pure: the same input gives the same word", () => {
    expect(
      deriveVerdict({
        readiness: OperationReadiness.ReadyWithWarnings,
        strict: false,
      }),
    ).toBe(
      deriveVerdict({
        readiness: OperationReadiness.ReadyWithWarnings,
        strict: false,
      }),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The guard                                                                  */
/* -------------------------------------------------------------------------- */

describe("the consistency guard", () => {
  const EVERY_READINESS: readonly OperationReadiness[] =
    Object.values(OperationReadiness);

  it.each(EVERY_READINESS)(
    "accepts the word its own gate implies (%s)",
    (readiness) => {
      for (const strict of [false, true]) {
        const verdict = deriveVerdict({ readiness, strict });

        expect(() =>
          assertVerdictConsistent({ verdict, readiness, strict }),
        ).not.toThrow();
      }
    },
  );

  it.each(EVERY_READINESS)("rejects every other word (%s)", (readiness) => {
    for (const strict of [false, true]) {
      const derived = deriveVerdict({ readiness, strict });

      for (const verdict of Object.values(OperationReadiness)) {
        if (verdict === derived) continue;

        expect(() =>
          assertVerdictConsistent({ verdict, readiness, strict }),
        ).toThrow(VerdictDivergedError);
      }
    }
  });

  it("names the discrepancy in a way a log can be searched for", () => {
    const error = captureError(() =>
      assertVerdictConsistent({
        verdict: "ready",
        readiness: OperationReadiness.Blocked,
        strict: false,
      }),
    );

    expect(error.code).toBe("QAT-DIAG-VERDICT-DIVERGED");
    expect(error.message).toContain("ready");
    expect(error.message).toContain("blocked");
  });
});

/* -------------------------------------------------------------------------- */
/* The gate against the outcomes                                              */
/* -------------------------------------------------------------------------- */

describe("the gate reflects the outcomes without being derived from them alone", () => {
  let runnableRoot: string;
  let unconfiguredRoot: string;
  let assessments: ReadonlyMap<string, ProjectAssessment>;
  let unconfigured: ProjectAssessment;

  beforeAll(async () => {
    runnableRoot = await buildRunnableProject();
    unconfiguredRoot = await buildUnconfiguredProject();

    const entries = await Promise.all(
      Object.entries(SCENARIOS).map(
        async ([name, outcomes]) =>
          [name, await assessProject(runnableRoot, { outcomes })] as const,
      ),
    );

    assessments = new Map(entries);

    // The regression fixture: a project blocked by its own shape, with an outcome set containing no failure at all.
    unconfigured = await assessProject(unconfiguredRoot, {
      outcomes: SCENARIOS["a gap and no findings"],
    });
  });

  afterAll(async () => {
    await Promise.all([
      rm(runnableRoot, { recursive: true, force: true }),
      rm(unconfiguredRoot, { recursive: true, force: true }),
    ]);
  });

  /**
   * The guard on the rest of this block.
   *
   * The cases below attribute a difference in the gate to the outcomes, and that inference is only valid if the project
   * itself contributes nothing blocking. Without this, a fixture that quietly gained a project finding would make the
   * comparison pass for the wrong reason and the section would stop testing anything.
   */
  it("uses a project whose shape does not block, so the comparison isolates the outcomes", () => {
    const clean = assessments.get("everything that applied passed");

    expect(clean).toBeDefined();
    expect(clean!.gates[QatOperation.Execute].readiness).not.toBe(
      OperationReadiness.Blocked,
    );
  });

  it("blocks when an outcome is a blocking failure", () => {
    const assessment = assessments.get("a failure and the checks it prevented");

    expect(assessment).toBeDefined();
    expect(assessment!.gates[QatOperation.Execute].readiness).toBe(
      OperationReadiness.Blocked,
    );
  });

  it("never reports ready when an outcome is a warning", () => {
    const assessment = assessments.get("a warning and nothing else");

    expect(assessment).toBeDefined();
    expect(
      RANK[assessment!.gates[QatOperation.Execute].readiness],
    ).toBeGreaterThanOrEqual(RANK[OperationReadiness.ReadyWithWarnings]);
  });

  it("never reports ready when a check could not run", () => {
    // Silence is not evidence of health. A run that established nothing caps the word at `ready-with-warnings`, and the
    // cap is the gate's, so the verdict inherits it without a second rule.
    const assessment = assessments.get("a gap and no findings");

    expect(assessment).toBeDefined();

    const gate = assessment!.gates[QatOperation.Execute].readiness;

    expect(gate).not.toBe(OperationReadiness.Blocked);
    expect(RANK[gate]).toBeGreaterThanOrEqual(
      RANK[OperationReadiness.ReadyWithWarnings],
    );
  });

  it("keeps the gate's lists to project findings, so outcome evidence is not duplicated", () => {
    // Same project, therefore the same project findings — the gate's lists are the shape's, and the outcomes reach the
    // gate through `readiness` rather than by being copied into them. Two structures holding one fact is how the copies
    // eventually disagree.
    const clean = assessments.get("everything that applied passed");
    const withFailure = assessments.get(
      "a failure and the checks it prevented",
    );

    expect(clean).toBeDefined();
    expect(withFailure).toBeDefined();

    expect(withFailure!.gates[QatOperation.Execute].blocking).toStrictEqual(
      clean!.gates[QatOperation.Execute].blocking,
    );
    expect(withFailure!.gates[QatOperation.Execute].warnings).toStrictEqual(
      clean!.gates[QatOperation.Execute].warnings,
    );
  });

  it("still allows an inspection of a project it would refuse to run", () => {
    // Per operation. A blocked execution must not become a blocked report, or the report could never show the blockers
    // that caused it.
    const assessment = assessments.get("a failure and the checks it prevented");

    expect(assessment).toBeDefined();
    expect(assessment!.gates[QatOperation.Inspect].readiness).not.toBe(
      OperationReadiness.Blocked,
    );
  });

  /**
   * The regression. A project blocked by a *project* condition, with no failed outcome anywhere in the run.
   *
   * This shape used to exit `4`: the gate said `blocked`, a second derivation from the outcomes said `ready-with-warnings`,
   * and the guard between them raised an internal fault. It is now the ordinary case it always should have been — the
   * gate is the authority, and a blocking condition that only the assessment can see is still blocking.
   */
  it("blocks on a project condition the outcomes never mention, and exits two rather than four", () => {
    const readiness = unconfigured.gates[QatOperation.Execute].readiness;

    expect(readiness).toBe(OperationReadiness.Blocked);
    expect(
      unconfigured.gates[QatOperation.Execute].blocking.map(
        (entry) => entry.code,
      ),
    ).toContain("QAT-D002");

    // Nothing failed, and that is the point: the condition is in the assessment channel only.
    expect(
      unconfigured.outcomes.some(
        (outcome) => outcome.status === CheckStatus.Failed,
      ),
    ).toBe(false);

    const verdict = deriveVerdict({ readiness, strict: false });

    expect(verdict).toBe("blocked");
    expect(() =>
      assertVerdictConsistent({ verdict, readiness, strict: false }),
    ).not.toThrow();
    expect(
      exitCodeForDoctorRun({ verdict, blocking: verdict === "blocked" }),
    ).toBe(ExitCode.InvalidInput);
  });
});

/* -------------------------------------------------------------------------- */
/* The exit status                                                            */
/* -------------------------------------------------------------------------- */

describe("the exit status agrees with the verdict", () => {
  /**
   * The whole table, because the interesting content is the asymmetry.
   *
   * `blocking` wins towards failure everywhere: a caller that said "this stops" gets a failing status, whatever word
   * accompanies it. The internal status is reserved for the one pairing with no safe side — a report calling the project
   * blocked while the decision says it may proceed — where believing either field produces a status nobody should act on.
   *
   * Stated as a table rather than as three separate cases because a reader comparing two rows learns the policy, and a
   * future change that "tidies" the asymmetry fails here with the pairing quoted back.
   */
  const TABLE: readonly (readonly [Verdict, boolean, ExitCode])[] = [
    ["ready", false, ExitCode.Success],
    ["ready", true, ExitCode.InvalidInput],
    ["ready-with-warnings", false, ExitCode.Success],
    ["ready-with-warnings", true, ExitCode.InvalidInput],
    ["blocked", false, ExitCode.Internal],
    ["blocked", true, ExitCode.InvalidInput],
  ];

  it.each(TABLE)(
    "verdict %s + blocking=%s → %s",
    (verdict, blocking, expected) => {
      expect(exitCodeForDoctorRun({ verdict, blocking })).toBe(expected);
    },
  );

  it("never succeeds when any signal says the run stops", () => {
    // The safety property behind the table, asserted on its own so a future rule can be checked against it directly: it
    // does not matter which side a caller believed, a decision to block must never exit 0.
    for (const verdict of [
      "ready",
      "ready-with-warnings",
      "blocked",
    ] as const) {
      expect(exitCodeForDoctorRun({ verdict, blocking: true })).not.toBe(
        ExitCode.Success,
      );
    }
  });

  it("names an unresolvable disagreement instead of choosing a side", () => {
    // `blocked` with `blocking: false` is the pairing with no safe answer: both readings produce a status that would
    // mislead somebody, so the caller is told the run is internally inconsistent rather than given either.
    const code = exitCodeForDoctorRun({ verdict: "blocked", blocking: false });

    expect(code).toBe(ExitCode.Internal);
    expect(code).not.toBe(ExitCode.Success);
  });

  it("treats a decision to block as a project failure, not as a QAT defect", () => {
    // The mirror image, and the one my earlier assertion got wrong by assuming symmetry. `ready` + `blocking: true` is a
    // caller disagreeing with itself — but the decision is the safe side to believe, so the run fails for the ordinary
    // reason rather than being reported as a defect in QAT.
    expect(exitCodeForDoctorRun({ verdict: "ready", blocking: true })).toBe(
      ExitCode.InvalidInput,
    );
  });

  it("fails a run that warned only when the caller asked for strictness", () => {
    const relaxed = deriveVerdict({
      readiness: OperationReadiness.ReadyWithWarnings,
      strict: false,
    });
    const strict = deriveVerdict({
      readiness: OperationReadiness.ReadyWithWarnings,
      strict: true,
    });

    expect(
      exitCodeForDoctorRun({
        verdict: relaxed,
        blocking: relaxed === "blocked",
      }),
    ).toBe(ExitCode.Success);
    expect(
      exitCodeForDoctorRun({ verdict: strict, blocking: strict === "blocked" }),
    ).toBe(ExitCode.InvalidInput);
  });
});

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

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
