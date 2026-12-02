/**
 * The invariant the whole command rests on, tested where all four modules meet.
 *
 * Each of these modules is unit-tested against its own contract:
 *
 *   `summarise`            counts what it is given
 *   `deriveVerdict`        turns outcomes and a strictness flag into one word
 *   `blocksRun`            turns a report and a strictness flag into one boolean
 *   `exitCodeForDoctorRun` turns a verdict and that boolean into an exit status
 *   `assessProject`        combines the project's shape with the same outcomes into gates
 *
 * Every one of them can pass its own suite while the chain disagrees with itself — which is precisely what happened: a
 * gate said `ready` while the outcomes implied `blocked` and the process exited 2. A unit test cannot see that, because
 * the disagreement lives *between* the modules. This file exists to see it.
 *
 * ## What is asserted
 *
 *   • the summary's totals and gap count agree with the outcomes they came from;
 *   • `blocksRun` agrees with `deriveVerdict` for every outcome set the catalogue can produce;
 *   • the exit status is success exactly when the gate allows the run, and never masks a contradiction;
 *   • the assessment's gate **never under-reports** — it may be more severe than the outcomes alone (a project-shape
 *     problem is a real problem), but it may never be less severe, which is the direction the defect went;
 *   • the consistency guard accepts the derived verdict and rejects every other word.
 *
 * ## Why this file builds its own project
 *
 * The assessment section needs a project whose *shape* contributes nothing, so that a difference between two gates is
 * attributable to the outcomes alone. A shared fixture would be a fixture this suite does not control: the moment
 * somebody adds a spec directory or removes a lockfile, an assertion here would fail for a reason that has nothing to do
 * with verdict consistency — or worse, would keep passing while measuring something else.
 *
 * The tree below is the recipe a manual pass uses for exactly this purpose, and it is checked by the guard case: if it
 * ever stops producing a runnable project, that case says so instead of leaving the differential vacuous.
 */
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { exitCodeForDoctorRun } from "~/cli/commands/doctor/exit-code.js";
import {
  CheckSkipReason,
  CheckStatus,
  type CheckFinding,
  type CheckOutcome,
  type DoctorReport,
} from "~/core/application/checks.js";
import {
  OperationReadiness,
  QatOperation,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import { ExitCode } from "~/core/errors/index.js";
import {
  blocksRun,
  summarise,
  type CheckSummary,
} from "~/diagnostics/models/summarise.js";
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

const report = (outcomes: readonly CheckOutcome[]): DoctorReport => ({
  outcomes,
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

/** Ordered severity, so "the gate may be more severe, never less" is an assertion rather than a paragraph. */
const RANK: Readonly<Record<OperationReadiness, number>> = {
  [OperationReadiness.Ready]: 0,
  [OperationReadiness.ReadyWithWarnings]: 1,
  [OperationReadiness.Blocked]: 2,
};

const RELAXED = { strict: false };
const STRICT = { strict: true };

/**
 * A manifest declaring the framework, a configuration Cypress would load, a spec directory, an installed package and a
 * lockfile.
 *
 * Every member is load-bearing: without the spec directory the layout is unsupported, without the installed package the
 * dependency check fails, without the lockfile the package-manager check advises. Any of those would put a project
 * finding into the gate and turn this section into a test of the fixture.
 */
async function buildRunnableProject(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qat-verdict-"));

  const files: Record<string, unknown> = {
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
  };

  for (const [path, contents] of Object.entries(files)) {
    const absolute = join(root, path);
    await mkdir(dirname(absolute), { recursive: true });
    await writeFile(absolute, JSON.stringify(contents), "utf8");
  }

  await writeFile(
    join(root, "cypress.config.ts"),
    "export default {};\n",
    "utf8",
  );
  await mkdir(join(root, "cypress", "e2e"), { recursive: true });
  await writeFile(
    join(root, "cypress", "e2e", "example.cy.ts"),
    "// spec\n",
    "utf8",
  );

  return root;
}

/* -------------------------------------------------------------------------- */
/* summarise → deriveVerdict                                                  */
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
    // started counting something that is not a skip — and every sentence built from it describes a different number
    // from the one printed beside it.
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
/* deriveVerdict → blocksRun                                                  */
/* -------------------------------------------------------------------------- */

describe("the verdict and the blocking decision describe the same run", () => {
  /**
   * The two functions answer different questions — "how does the report describe this" and "should the process fail" —
   * and they must never disagree about whether a run is stoppable. This is the property that keeps the printed word, the
   * exit status and the JSON in step, and it is only true if both consult the same statuses.
   */
  it.each(Object.keys(SCENARIOS))("%s: relaxed", (name) => {
    const outcomes = SCENARIOS[name as keyof typeof SCENARIOS];

    expect(blocksRun(report(outcomes), RELAXED)).toBe(
      deriveVerdict({ outcomes, ...RELAXED }) === OperationReadiness.Blocked,
    );
  });

  it.each(Object.keys(SCENARIOS))("%s: strict", (name) => {
    const outcomes = SCENARIOS[name as keyof typeof SCENARIOS];

    expect(blocksRun(report(outcomes), STRICT)).toBe(
      deriveVerdict({ outcomes, ...STRICT }) === OperationReadiness.Blocked,
    );
  });

  it("does not let strictness turn a gap into a refusal", () => {
    // `--strict` is "treat warnings as blocking". A check nobody could run is an absence, so it caps the verdict and
    // stops there — otherwise CI would refuse a project over a defect in QAT's own evidence collection.
    const outcomes = SCENARIOS["a gap and no findings"];

    expect(deriveVerdict({ outcomes, ...STRICT })).toBe(
      OperationReadiness.ReadyWithWarnings,
    );
    expect(blocksRun(report(outcomes), STRICT)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* verdict → exit status                                                      */
/* -------------------------------------------------------------------------- */

describe("the exit status agrees with the verdict", () => {
  it.each(Object.keys(SCENARIOS))("%s", (name) => {
    const outcomes = SCENARIOS[name as keyof typeof SCENARIOS];
    const verdict = deriveVerdict({ outcomes, ...RELAXED });
    const blocking = blocksRun(report(outcomes), RELAXED);

    const code = exitCodeForDoctorRun({ verdict, blocking });

    expect(code).toBe(blocking ? ExitCode.InvalidInput : ExitCode.Success);
  });

  it("reports a verdict that contradicts the decision as an internal defect, not a success", () => {
    // The one pairing this layer can see and the others cannot: two callers disagreeing about whether the run may
    // proceed. Neither answer can be trusted, so neither is given.
    const code = exitCodeForDoctorRun({
      verdict: OperationReadiness.Blocked,
      blocking: false,
    });

    expect(code).toBe(ExitCode.Internal);
    expect(code).not.toBe(ExitCode.Success);
  });
});

/* -------------------------------------------------------------------------- */
/* assessment gate vs the derived verdict                                     */
/* -------------------------------------------------------------------------- */

describe("the assessment gate never under-reports the run", () => {
  /**
   * The gate is allowed to be *more* severe than the outcomes alone, because it also sees the project's shape: a valid
   * outcome set on an undetectable project is still a blocked project. It is never allowed to be *less* severe — that is
   * exactly the defect, where the gate said `ready` because it had only looked at the shape.
   */
  let projectRoot: string;
  let assessments: ReadonlyMap<string, ProjectAssessment>;

  beforeAll(async () => {
    projectRoot = await buildRunnableProject();

    const entries = await Promise.all(
      Object.entries(SCENARIOS).map(
        async ([name, outcomes]) =>
          [name, await assessProject(projectRoot, { outcomes })] as const,
      ),
    );

    assessments = new Map(entries);
  });

  afterAll(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  /**
   * The guard on the rest of this block.
   *
   * Every case below compares one gate against another and attributes the difference to the outcomes. That inference is
   * only valid if the project itself contributes nothing blocking — so the first thing asserted is that it does not.
   * Without this, a fixture that quietly gained a project finding would make the differential pass for the wrong reason
   * and the section would stop testing anything.
   */
  it("uses a project whose shape does not block, so the comparison isolates the outcomes", () => {
    const clean = assessments.get("everything that applied passed");
    expect(clean).toBeDefined();

    expect(clean!.gates[QatOperation.Execute].readiness).not.toBe(
      OperationReadiness.Blocked,
    );
  });

  it.each(Object.keys(SCENARIOS))(
    "%s: the gate is never less severe than the outcomes alone",
    (name) => {
      const assessment = assessments.get(name);
      expect(assessment).toBeDefined();

      const gate = assessment!.gates[QatOperation.Execute].readiness;
      const derived = deriveVerdict({
        outcomes: SCENARIOS[name as keyof typeof SCENARIOS],
        ...RELAXED,
      });

      expect(RANK[gate]).toBeGreaterThanOrEqual(RANK[derived]);
    },
  );

  it("blocks the run when a health check failed, whatever the project's shape", () => {
    // The reported defect, asserted as a differential: one project, one set of project findings, two outcome sets. Any
    // difference between the gates is attributable to the outcomes, because nothing else changed.
    const clean = assessments.get("everything that applied passed");
    const withFailure = assessments.get(
      "a failure and the checks it prevented",
    );
    expect(clean).toBeDefined();
    expect(withFailure).toBeDefined();

    // Same project, therefore the same project findings — the gate's own lists must be identical.
    expect(withFailure!.gates[QatOperation.Execute].blocking).toStrictEqual(
      clean!.gates[QatOperation.Execute].blocking,
    );
    expect(withFailure!.gates[QatOperation.Execute].warnings).toStrictEqual(
      clean!.gates[QatOperation.Execute].warnings,
    );

    // Yet the verdict differs, and only the outcomes can have caused it.
    expect(clean!.gates[QatOperation.Execute].readiness).not.toBe(
      OperationReadiness.Blocked,
    );
    expect(withFailure!.gates[QatOperation.Execute].readiness).toBe(
      OperationReadiness.Blocked,
    );
    expect(withFailure!.outcomes).toBeDefined();
    expect(
      withFailure!.outcomes.some(
        (outcome) => outcome.status === CheckStatus.Failed,
      ),
    ).toBe(true);
  });

  it("still allows an inspection of a project it would refuse to run", () => {
    // The gate is per operation. A blocked execution must not become a blocked report, or the report could never show
    // the blockers that caused it.
    const assessment = assessments.get("a failure and the checks it prevented");
    expect(assessment).toBeDefined();

    expect(assessment!.gates[QatOperation.Inspect].readiness).not.toBe(
      OperationReadiness.Blocked,
    );
  });

  it("caps, without blocking, a run that established nothing", () => {
    const assessment = assessments.get("a gap and no findings");
    expect(assessment).toBeDefined();

    const gate = assessment!.gates[QatOperation.Execute].readiness;

    expect(gate).not.toBe(OperationReadiness.Blocked);
    expect(RANK[gate]).toBeGreaterThanOrEqual(
      RANK[OperationReadiness.ReadyWithWarnings],
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The guard                                                                  */
/* -------------------------------------------------------------------------- */

describe("the consistency guard", () => {
  const EVERY_VERDICT: readonly Verdict[] = Object.values(OperationReadiness);

  it.each(Object.keys(SCENARIOS))(
    "%s: accepts the verdict its own outcomes imply",
    (name) => {
      const outcomes = SCENARIOS[name as keyof typeof SCENARIOS];
      const verdict = deriveVerdict({ outcomes, ...RELAXED });

      expect(() =>
        assertVerdictConsistent({ verdict, outcomes, ...RELAXED }),
      ).not.toThrow();
    },
  );

  it.each(Object.keys(SCENARIOS))(
    "%s: rejects every verdict the outcomes do not imply",
    (name) => {
      const outcomes = SCENARIOS[name as keyof typeof SCENARIOS];
      const derived = deriveVerdict({ outcomes, ...RELAXED });

      for (const verdict of EVERY_VERDICT) {
        if (verdict === derived) continue;

        expect(() =>
          assertVerdictConsistent({ verdict, outcomes, ...RELAXED }),
        ).toThrow(VerdictDivergedError);
      }
    },
  );

  it("names the discrepancy in a way a log can be searched for", () => {
    const outcomes = SCENARIOS["a failure and the checks it prevented"];

    const error = captureError(() =>
      assertVerdictConsistent({ verdict: "ready", outcomes, ...RELAXED }),
    );

    expect(error.code).toBe("QAT-DIAG-VERDICT-DIVERGED");
    expect(error.message).toContain("ready");
    expect(error.message).toContain("blocked");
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

/** Kept so the imported type is exercised rather than merely present: a summary is what these seams exchange. */
export type SummaryExchange = CheckSummary;
