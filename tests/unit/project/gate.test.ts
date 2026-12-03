/**
 * Tests for the gate — the one place a command is refused.
 *
 * Four things are pinned here, and the fourth is the reason the file exists:
 *
 *   1. **Readiness is derived.** The word comes from the gate's own counts, so a gate can no longer report
 *      `ready-with-warnings` while its `blocking` array holds errors.
 *   2. **Only `blocked` refuses.** `Ready` and `ReadyWithWarnings` both return silently — advice is not a refusal, and
 *      `inspect` is never blocked because surfacing the blockers *is* the operation.
 *   3. **The refusal names one condition and quotes it whole.** Explanation and remedy come from the same source, and a
 *      validation finding suppresses the check outcomes rather than being blended with them.
 *   4. **A code that reached both channels is listed once.** The error context is what a CI log is grepped for, and a
 *      duplicated code there is the report defect reappearing one layer down.
 *
 * Everything is a literal: `assertReadyFor` reads two fields of the assessment and throws, so no filesystem, no
 * process and no clock participates.
 *
 * ## The codes are the doctor's, not the health catalogue's
 *
 * `AnyDiagnosticFinding.code` is a closed union of `QAT-D…` and `QAT-V…` values. The `QAT-H…` codes a doctor run prints
 * are a *different* union, reached through `CheckFinding`'s type parameter, and using one here would be testing a shape
 * no gate ever sees. The explanations below are written to match the codes they carry, so a reader is not left
 * reconciling a Node message with a dependency code.
 *
 * ## Why the code type is derived rather than imported
 *
 * It has been renamed once already, and a rename is not a reason for a test to stop compiling. `AnyDiagnosticFinding` is
 * the shape the fixture already has to satisfy, so its `code` member *is* the union this file needs — read off the type
 * instead of off a name.
 */
import { describe, expect, it } from "vitest";

import {
  CheckSkipReason,
  CheckStatus,
  type CheckOutcome,
} from "~/core/application/checks.js";
import {
  CompatibilityStatus,
  DetectionStatus,
  DiagnosticSeverity,
  PackageMetadataStatus,
  type ProjectDiagnosis,
} from "~/core/application/diagnostics.js";
import {
  OperationReadiness,
  QatOperation,
  type AnyDiagnosticFinding,
  type OperationGate,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import { InvalidProjectError } from "~/core/errors/index.js";
import { assertReadyFor, readinessOf } from "~/project/validation/gate.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/** The closed set of doctor codes, read off the finding it appears on. */
type DiagnosticCode = AnyDiagnosticFinding["code"];

function finding(
  overrides: Partial<AnyDiagnosticFinding> & { readonly code: DiagnosticCode },
): AnyDiagnosticFinding {
  return {
    severity: DiagnosticSeverity.Error,
    explanation: `${overrides.code} is wrong.`,
    ...overrides,
  };
}

/** A gate stated explicitly, so a test can construct a state `readinessOf` would never produce. */
function gate(input: {
  readonly operation: QatOperation;
  readonly readiness: OperationReadiness;
  readonly blocking?: readonly AnyDiagnosticFinding[];
  readonly warnings?: readonly AnyDiagnosticFinding[];
}): OperationGate {
  return {
    operation: input.operation,
    readiness: input.readiness,
    blocking: input.blocking ?? [],
    warnings: input.warnings ?? [],
  };
}

/**
 * A concluded outcome carrying a finding.
 *
 * Parts rather than an overrides object over `Extract<CheckOutcome, …>`: that extraction resolved to `never`, which made
 * the parameter type collapse and the spread inside the body illegal. Naming the three things this test varies is
 * shorter and has no conditional type to get wrong.
 */
function concluded(
  status: typeof CheckStatus.Failed | typeof CheckStatus.Warned,
  input: {
    readonly code: DiagnosticCode;
    readonly explanation?: string;
    readonly remediation?: string;
  },
): CheckOutcome {
  return {
    check: "runtime.node-version",
    category: "runtime",
    severity: "error",
    status,
    finding: {
      code: input.code,
      severity: "error",
      explanation: input.explanation ?? `${input.code} failed.`,
      ...(input.remediation === undefined
        ? {}
        : { remediation: input.remediation }),
    },
  };
}

const failedOutcome = (input: Parameters<typeof concluded>[1]): CheckOutcome =>
  concluded(CheckStatus.Failed, input);

const warnedOutcome = (input: Parameters<typeof concluded>[1]): CheckOutcome =>
  concluded(CheckStatus.Warned, input);

/** A skipped outcome: no finding, a reason, and a sentence saying why. */
function skippedOutcome(code: DiagnosticCode): CheckOutcome {
  return {
    check: "cypress.configuration-located",
    category: "cypress-configuration",
    severity: "error",
    status: CheckStatus.Skipped,
    reason: CheckSkipReason.InputUnavailable,
    explanation: `The cypress-configuration evidence ${code} reads was not gathered.`,
  };
}

/**
 * A project assessment carrying nothing but what the gate reads.
 *
 * The diagnosis is filled in because `ProjectAssessment` embeds one, not because anything below inspects it beyond
 * `identity.root`. This builder and the three above are the only places that need adjusting if the shape changes.
 */
function assessment(input: {
  readonly root?: string;
  readonly inspect?: OperationGate;
  readonly execute?: OperationGate;
}): ProjectAssessment {
  const root = input.root ?? "/project";

  const diagnosis: ProjectDiagnosis = {
    identity: {
      root,
      name: "project",
      packageMetadata: PackageMetadataStatus.Present,
      declaredWorkspaces: [],
    },
    framework: {
      configurationsFound: [],
      unsupportedConfigurations: [],
      binaryAvailable: undefined,
    },
    detection: DetectionStatus.Detected,
    compatibility: CompatibilityStatus.Consistent,
    findings: [],
  };

  return {
    diagnosis,
    findings: [],
    requirements: [],
    outcomes: [],
    gates: {
      [QatOperation.Inspect]:
        input.inspect ??
        gate({
          operation: QatOperation.Inspect,
          readiness: OperationReadiness.Ready,
        }),
      [QatOperation.Execute]:
        input.execute ??
        gate({
          operation: QatOperation.Execute,
          readiness: OperationReadiness.Ready,
        }),
    },
  };
}

/** Runs the gate and returns the refusal it raised, failing the test if it raised none. */
function refusal(run: () => void): InvalidProjectError {
  try {
    run();
  } catch (error) {
    if (error instanceof InvalidProjectError) return error;
    throw error;
  }

  throw new Error("expected the gate to refuse, and it allowed the operation");
}

/* -------------------------------------------------------------------------- */
/* readinessOf                                                               */
/* -------------------------------------------------------------------------- */

describe("readinessOf", () => {
  it("is ready when there is nothing to report", () => {
    expect(readinessOf({ blocking: 0, warnings: 0 })).toBe(
      OperationReadiness.Ready,
    );
  });

  it("reports warnings when nothing blocks and something advises", () => {
    expect(readinessOf({ blocking: 0, warnings: 3 })).toBe(
      OperationReadiness.ReadyWithWarnings,
    );
  });

  it("is blocked when anything blocks", () => {
    expect(readinessOf({ blocking: 1, warnings: 0 })).toBe(
      OperationReadiness.Blocked,
    );
  });

  it("is blocked even when warnings outnumber the blockers", () => {
    // Count is not a tiebreak: one blocker is a refusal, and the number of advisories does not soften it.
    expect(readinessOf({ blocking: 1, warnings: 40 })).toBe(
      OperationReadiness.Blocked,
    );
  });

  it.each([1, 2, 3, 10])(
    "never reports a readiness other than blocked for %i blockers",
    (blocking) => {
      // The state that produced the reported defect: a gate saying `ready-with-warnings` beside a non-empty `blocking`
      // array. Derived from the counts, that state cannot be constructed.
      expect(readinessOf({ blocking, warnings: 0 })).not.toBe(
        OperationReadiness.ReadyWithWarnings,
      );
      expect(readinessOf({ blocking, warnings: 5 })).toBe(
        OperationReadiness.Blocked,
      );
    },
  );

  it("is pure: the same counts give the same word", () => {
    const counts = { blocking: 2, warnings: 1 } as const;

    expect(readinessOf(counts)).toBe(readinessOf(counts));
  });
});

/* -------------------------------------------------------------------------- */
/* Not refusing                                                              */
/* -------------------------------------------------------------------------- */

describe("assertReadyFor — when the gate allows the operation", () => {
  it("returns without throwing when the operation is ready", () => {
    expect(() =>
      assertReadyFor(assessment({}), QatOperation.Execute),
    ).not.toThrow();
  });

  it("returns without throwing on warnings, because advice is not a refusal", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.ReadyWithWarnings,
        warnings: [finding({ code: "QAT-D010" })],
      }),
    });

    expect(() => assertReadyFor(subject, QatOperation.Execute)).not.toThrow();
  });

  it("never refuses an inspection, even when the project blocks a run", () => {
    // `inspect` surfaces blockers rather than acting on them, so its readiness is never `blocked` — and a caller asking
    // only for a report must not be refused the report.
    const subject = assessment({
      inspect: gate({
        operation: QatOperation.Inspect,
        readiness: OperationReadiness.ReadyWithWarnings,
        blocking: [finding({ code: "QAT-V001" })],
      }),
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [finding({ code: "QAT-V001" })],
      }),
    });

    expect(() => assertReadyFor(subject, QatOperation.Inspect)).not.toThrow();
    expect(() => assertReadyFor(subject, QatOperation.Execute)).toThrow(
      InvalidProjectError,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* The refusal                                                               */
/* -------------------------------------------------------------------------- */

describe("assertReadyFor — the refusal", () => {
  it("raises an invalid-project error for a blocked operation", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-V001",
            explanation:
              "A configuration was found where Cypress does not load it.",
          }),
        ],
      }),
    });

    expect(
      refusal(() => assertReadyFor(subject, QatOperation.Execute)),
    ).toBeInstanceOf(InvalidProjectError);
  });

  it("names the project and the operation it refused", () => {
    const subject = assessment({
      root: "/home/dev/api",
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [finding({ code: "QAT-V001" })],
      }),
    });

    const error = refusal(() => assertReadyFor(subject, QatOperation.Execute));

    expect(error.message).toContain("/home/dev/api");
    expect(error.message).toContain(QatOperation.Execute);
  });

  it("quotes the first blocking finding's explanation and its remedy", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-V001",
            explanation:
              "A configuration was found where Cypress does not load it.",
            remediation: "Move it to the project root as cypress.config.ts.",
          }),
          finding({
            code: "QAT-D002",
            explanation: "Something else entirely.",
          }),
        ],
      }),
    });

    const error = refusal(() => assertReadyFor(subject, QatOperation.Execute));

    // The first condition, not a concatenation of all of them: a reader fixes one thing at a time, and the rest are in
    // the context and in the report.
    expect(error.message).toContain(
      "A configuration was found where Cypress does not load it.",
    );
    expect(error.message).not.toContain("Something else entirely.");
    expect(error.remediation).toBe(
      "Move it to the project root as cypress.config.ts.",
    );
  });

  it("lists every blocking code in the context, in order", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({ code: "QAT-V001" }),
          finding({ code: "QAT-D002" }),
        ],
      }),
    });

    const error = refusal(() => assertReadyFor(subject, QatOperation.Execute));

    expect(error.context["blocking"]).toBe("QAT-V001, QAT-D002");
    expect(error.context["root"]).toBe("/project");
    expect(error.context["operation"]).toBe(QatOperation.Execute);
  });

  it("says so rather than inventing a cause when nothing was carried along", () => {
    // Reachable when a gate is blocked without a quotable finding — the arrays are empty and the caller supplied no
    // evidence. The sentence points at the command that has the detail.
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
      }),
    });

    const error = refusal(() => assertReadyFor(subject, QatOperation.Execute));

    expect(error.message).toMatch(/qat doctor/);
    expect(error.remediation).toMatch(/qat doctor/);
    // And no empty-string code in the context, which would read as a code named "".
    expect(error.context).not.toHaveProperty("blocking");
  });
});

/* -------------------------------------------------------------------------- */
/* One cause, quoted whole                                                    */
/* -------------------------------------------------------------------------- */

describe("assertReadyFor — one cause from one source", () => {
  it("does not pair a validation explanation with a check remedy", () => {
    // The defect: `explanation` and `remediation` fell back independently, so a message could describe validation's
    // problem and then advise the fix for a different one.
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-V001",
            explanation: "The configuration is misplaced.",
          }),
        ],
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [
          failedOutcome({
            code: "QAT-D005",
            explanation: "Cypress is declared but is not installed.",
            remediation:
              "Install it with the package manager this project uses.",
          }),
        ],
      }),
    );

    expect(error.message).toContain("The configuration is misplaced.");
    expect(error.message).not.toContain(
      "Cypress is declared but is not installed.",
    );
    expect(error.remediation).not.toBe(
      "Install it with the package manager this project uses.",
    );
  });

  it("uses the generic remedy when the chosen cause carried none, rather than borrowing one", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-V001",
            explanation: "The configuration is misplaced.",
          }),
        ],
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [
          failedOutcome({
            code: "QAT-D005",
            explanation: "Cypress is declared but is not installed.",
            remediation:
              "Install it with the package manager this project uses.",
          }),
        ],
      }),
    );

    expect(error.message).toContain("The configuration is misplaced.");
    expect(error.remediation).not.toBe(
      "Install it with the package manager this project uses.",
    );
    expect(error.remediation).toMatch(/qat doctor/);
  });

  it("quotes a failed check when validation said nothing", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [
          failedOutcome({
            code: "QAT-D005",
            explanation:
              "Cypress is declared in devDependencies but is not installed.",
            remediation:
              "Install it with the package manager this project uses.",
          }),
        ],
      }),
    );

    expect(error.message).toContain(
      "Cypress is declared in devDependencies but is not installed.",
    );
    expect(error.remediation).toBe(
      "Install it with the package manager this project uses.",
    );
    expect(error.context["blocking"]).toBe("QAT-D005");
  });
});

/* -------------------------------------------------------------------------- */
/* Which outcomes count                                                      */
/* -------------------------------------------------------------------------- */

describe("assertReadyFor — reading the outcomes", () => {
  it("ignores warnings and skips when choosing a cause", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [
          warnedOutcome({
            code: "QAT-D010",
            explanation: "No package.json was found.",
          }),
          skippedOutcome("QAT-V002"),
          failedOutcome({ code: "QAT-D005" }),
        ],
      }),
    );

    expect(error.context["blocking"]).toBe("QAT-D005");
    expect(error.message).not.toContain("No package.json was found.");
  });

  it("lists a code that reached both channels exactly once", () => {
    // Promoted validation findings appear in `gate.blocking` and in the run's outcomes. Concatenating the two lists put
    // the same code in the context twice, which is the report duplication reappearing in a log line.
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-D002",
            explanation: "The configuration is misplaced.",
          }),
        ],
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [
          failedOutcome({ code: "QAT-D002" }),
          failedOutcome({ code: "QAT-D005" }),
        ],
      }),
    );

    expect(error.context["blocking"]).toBe("QAT-D002, QAT-D005");
  });

  it("quotes the validation finding when both channels name the same code", () => {
    // The two are the same condition, so either explanation is true — but validation's is the one the command has already
    // shown in its report, and the refusal must not tell a different story from the table above it.
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [
          finding({
            code: "QAT-D002",
            explanation: "The configuration is misplaced.",
          }),
        ],
      }),
    });

    const error = refusal(() =>
      assertReadyFor(subject, QatOperation.Execute, {
        outcomes: [failedOutcome({ code: "QAT-D002" })],
      }),
    );

    expect(error.message).toContain("The configuration is misplaced.");
    expect(error.message).not.toContain("failed.");
  });
});

/* -------------------------------------------------------------------------- */
/* Purity                                                                    */
/* -------------------------------------------------------------------------- */

describe("assertReadyFor — purity", () => {
  it("does not mutate the assessment or the outcomes it was given", () => {
    const blocking = [finding({ code: "QAT-V001" })];
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking,
      }),
    });
    const outcomes = Object.freeze([failedOutcome({ code: "QAT-D005" })]);

    expect(() =>
      assertReadyFor(subject, QatOperation.Execute, { outcomes }),
    ).toThrow();

    expect(blocking).toHaveLength(1);
    expect(outcomes).toHaveLength(1);
    expect(subject.gates[QatOperation.Execute].blocking).toBe(blocking);
  });

  it("refuses identically on a repeated call", () => {
    const subject = assessment({
      execute: gate({
        operation: QatOperation.Execute,
        readiness: OperationReadiness.Blocked,
        blocking: [finding({ code: "QAT-V001" })],
      }),
    });

    const first = refusal(() => assertReadyFor(subject, QatOperation.Execute));
    const second = refusal(() => assertReadyFor(subject, QatOperation.Execute));

    expect(second.message).toBe(first.message);
    expect(second.context).toStrictEqual(first.context);
    expect(second.remediation).toBe(first.remediation);
  });
});
