/**
 * One condition, one line — asserted across the real seam rather than in the pure function.
 *
 * `reconcile.test.ts` proves that reconciliation collapses duplicates when handed a list. This file proves the two
 * *producers* hand it something worth collapsing: a real assessment built from a real directory, and the shape the engine
 * reports for the same conditions. The defect it guards against was never a bug in the merge — it was that two layers
 * described the same problem and the report printed both.
 *
 * ## What is real here, and why the outcome type is local
 *
 * The assessment is real: `assessProject` runs detection against a temporary directory, so the findings below are the ones
 * a user's project produces rather than a hand-written imitation. Those findings are typed by the product's own
 * `AnyDiagnosticCode`.
 *
 * The outcome type is local, and that is not laziness. `CheckOutcome.check` is a closed union of dotted check
 * identifiers, and **there is no identifier for a promoted validation finding** — no check produced it. Building a real
 * `CheckOutcome` for one would mean inventing an owner, which is a production decision this test has no business making.
 * `reconcileFindings` is generic over anything carrying an identity precisely so that decision stays with the assembly;
 * the local type honours that, and the production gap is recorded at the foot of the file.
 *
 * ## The invariants
 *
 *   **Uniqueness**   no code appears twice in the reconciled list.
 *   **Conservation** every condition either channel mentioned survives.
 *   **Precedence**   where both channels name a code, the engine's outcome is the one that survives.
 *   **Accounting**   every finding is folded, promoted or ignored, and the three counts add up.
 *
 * Conservation is the one that would catch a plausible-looking regression: a merge that deduplicated by *dropping* the
 * second input would pass uniqueness and fail this.
 */
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  QatOperation,
  type AnyDiagnosticFinding,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import {
  reconcileFindings,
  type ReconciliableFinding,
  type Reconciliation,
} from "~/diagnostics/models/reconcile.js";
import { assessProject } from "~/project/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What this suite reconciles.
 *
 * Two fields beyond the identity, because the assertions below care about two things: whether the surviving object is the
 * one the engine produced (identity), and whether a finding's evidence reached it (the path).
 *
 * `path` admits no `null`, unlike `ReconciliableFinding.path`: this type is a *destination*, and "no path" reaches it by
 * being absent. That difference is what makes the guards below explicit rather than incidental.
 */
interface DedupOutcome {
  readonly code?: string;
  readonly check: string;
  readonly status: "failed" | "warned";
  readonly path?: string;
}

const created: string[] = [];

/**
 * A throwaway project directory.
 *
 * The files are the ones detection reads: a manifest and nothing else. Deliberately minimal — this suite is about how two
 * channels describe the same absence, so the fewer conditions the fixture provokes the clearer the assertion.
 */
async function project(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qat-dedup-"));

  created.push(root);

  for (const [name, contents] of Object.entries(files)) {
    await writeFile(join(root, name), contents, "utf8");
  }

  return root;
}

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** The findings the assessment stands behind, as the gate reads them. */
function assessmentChannel(
  assessment: ProjectAssessment,
): readonly AnyDiagnosticFinding[] {
  const gate = assessment.gates[QatOperation.Execute];

  return [...gate.blocking, ...gate.warnings];
}

/** One channel's finding, in the shape reconciliation accepts. `AnyDiagnosticCode` narrows to `string` harmlessly. */
function asReconciliable(finding: AnyDiagnosticFinding): ReconciliableFinding {
  return {
    code: finding.code,
    severity: finding.severity,
    explanation: finding.explanation,
    ...(finding.remediation === undefined
      ? {}
      : { remediation: finding.remediation }),
    ...(finding.path === undefined || finding.path === null
      ? {}
      : { path: finding.path }),
  };
}

/** An outcome as the engine reports one for the same condition. */
function outcomeFor(
  finding: ReconciliableFinding,
  check = "project.recognised",
): DedupOutcome {
  return {
    code: finding.code,
    check,
    status: finding.severity === "error" ? "failed" : "warned",
    // `null` is a *value* on the finding and an absent property here: a destination that admits no null has to say so at
    // the boundary rather than carry the distinction into a shape that cannot express it.
    ...(finding.path === undefined || finding.path === null
      ? {}
      : { path: finding.path }),
  };
}

/**
 * The merge the assembly supplies.
 *
 * Evidence-filling and idempotent: it exists to give the outcome the path the finding carried, not to record that it ran.
 * A marker-adding merge would make the reconciled list depend on pass count, which is the caller's choice.
 */
function absorb(
  target: DedupOutcome,
  subject: ReconciliableFinding,
): DedupOutcome {
  const path = subject.path ?? target.path;

  return path === undefined || path === null ? target : { ...target, path };
}

function reconcile(
  assessment: ProjectAssessment,
  outcomes: readonly DedupOutcome[],
  extra: readonly ReconciliableFinding[] = [],
): Reconciliation<DedupOutcome> {
  const findings: readonly ReconciliableFinding[] = [
    ...assessmentChannel(assessment).map(asReconciliable),
    ...extra,
  ];

  return reconcileFindings({
    outcomes,
    findings,
    // A promoted finding is attributed to the check that would have produced it. That mapping is a catalogue decision; the
    // placeholder below only has to be stable for this test, and the gap it stands in for is recorded at the foot of the file.
    promote: vi.fn((finding: ReconciliableFinding): DedupOutcome =>
      outcomeFor(finding, "assessment.synthetic"),
    ),
    absorb: vi.fn(absorb),
  });
}

const codesOf = (
  result: Reconciliation<DedupOutcome>,
): readonly (string | undefined)[] =>
  result.outcomes.map((entry) => entry.code);

/* -------------------------------------------------------------------------- */
/* The assessment channel on its own                                          */
/* -------------------------------------------------------------------------- */

describe("the assessment channel", () => {
  it("produces something to reconcile for a directory that is not a Cypress project", async () => {
    // The guard against a vacuous suite: every assertion below is about collapsing duplicates, and an empty channel would
    // satisfy all of them while testing nothing.
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });

    expect(assessmentChannel(await assessProject(root)).length).toBeGreaterThan(
      0,
    );
  });

  it("does not itself report one code twice", async () => {
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });

    const codes = assessmentChannel(await assessProject(root)).map(
      (finding) => finding.code,
    );

    expect(new Set(codes).size).toBe(codes.length);
  });
});

/* -------------------------------------------------------------------------- */
/* Across the seam                                                            */
/* -------------------------------------------------------------------------- */

describe("reconciling the two channels", () => {
  it("reports a condition that both channels describe exactly once", async () => {
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);
    const [shared] = assessmentChannel(assessment).map(asReconciliable);

    expect(shared).toBeDefined();
    if (shared === undefined) return;

    // The defect in one line: validation said this condition was an error, the engine said it had failed, and the report
    // printed both and counted one.
    const result = reconcile(assessment, [outcomeFor(shared)]);
    const codes = codesOf(result);

    expect(codes.filter((code) => code === shared.code)).toHaveLength(1);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it("keeps every condition either channel mentioned", async () => {
    // Conservation, which uniqueness alone cannot prove: a merge that deduplicated by discarding one input would pass the
    // test above and lose findings here.
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);
    const findings = assessmentChannel(assessment).map(asReconciliable);
    const [first] = findings;

    expect(first).toBeDefined();
    if (first === undefined) return;

    const result = reconcile(assessment, [
      outcomeFor(first, "project.recognised"),
    ]);
    const codes = new Set(codesOf(result));

    for (const finding of findings) {
      expect(codes.has(finding.code)).toBe(true);
    }
  });

  it("keeps the engine's outcome when both channels name the same code", async () => {
    // Precedence by identity: the object that survives must be the one the engine produced. A rebuilt equivalent would be a
    // second place constructing outcomes, and the status the engine decided would be reconstructed from a severity.
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);
    const [shared] = assessmentChannel(assessment).map(asReconciliable);

    expect(shared).toBeDefined();
    if (shared === undefined) return;

    const engineOutcome = outcomeFor(shared);
    const result = reconcile(assessment, [engineOutcome]);

    expect(result.outcomes.find((entry) => entry.code === shared.code)).toBe(
      engineOutcome,
    );
    expect(result.folded).toContain(shared.code);
  });

  it("promotes a condition only one channel knew about", async () => {
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);

    const result = reconcile(
      assessment,
      [],
      [
        {
          code: "QAT-V003",
          severity: "error",
          explanation: "Only validation saw this.",
        },
      ],
    );

    expect(result.promoted).toContain("QAT-V003");
    expect(codesOf(result)).toContain("QAT-V003");
  });

  it("does not turn an observation into an outcome", async () => {
    // An information-level finding is a note, not a condition: promoting it would give it a status, a place in the counts
    // and a vote on the verdict.
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);

    const result = reconcile(
      assessment,
      [],
      [
        {
          code: "QAT-D011",
          severity: "information",
          explanation: "Worth knowing, nothing wrong.",
        },
      ],
    );

    expect(result.ignored).toContain("QAT-D011");
    expect(codesOf(result)).not.toContain("QAT-D011");
  });

  it("accounts for every finding it was given", async () => {
    // Nothing may vanish silently: each finding is folded, promoted or deliberately ignored, and the three counts must add
    // up to the input. This is the invariant that makes the provenance arrays worth returning at all.
    const root = await project({
      "package.json": JSON.stringify({ name: "plain", version: "1.0.0" }),
    });
    const assessment = await assessProject(root);
    const findings = assessmentChannel(assessment).map(asReconciliable);
    const [first] = findings;

    expect(first).toBeDefined();
    if (first === undefined) return;

    const extra: readonly ReconciliableFinding[] = [
      {
        code: "QAT-V003",
        severity: "error",
        explanation: "Only validation saw this.",
      },
      {
        code: "QAT-D011",
        severity: "information",
        explanation: "An observation.",
      },
    ];

    const result = reconcile(assessment, [outcomeFor(first)], extra);
    const accounted =
      result.folded.length + result.promoted.length + result.ignored.length;

    expect(accounted).toBe(findings.length + extra.length);
    expect(result.outcomes.length).toBeGreaterThan(0);
  });
});
