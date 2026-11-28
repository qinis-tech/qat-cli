/**
 * directory-checks.test.ts
 *
 * The two output checks are projections, not decisions: `facts.output` already carries a path, a state from
 * `writable | unwritable | unverified`, and the classified reason. The whole job of these checks is to turn that
 * into the verdict the runner understands — pass, warn with a finding, or fail with a finding — and to reach the
 * right renderer for the code that outcome earns.
 *
 * That last part is the interesting half. `OutputTarget` has one code for "unwritable", one for "unverified", one
 * for "writable-but-outside-the-project", and none for the ordinary passing case. So each branch must reach the
 * renderer whose code matches its severity, and a check that swapped two of them would produce a correct verdict
 * carrying the wrong sentence. Every case below asserts the code as well as the verdict for that reason.
 *
 * ## One assertion, not a conditional and a follow-up
 *
 * Every case asserts the discriminant and the payload in a single `toMatchObject`. The alternative — `expect(v).
 * toBe("fail")` followed by `if (v.verdict === "fail") { expect(v.finding.code)… }` — asserts nothing on the
 * branch it skips, which is exactly the failure this file exists to catch: a check that returned `warn` when it
 * should have returned `fail` would still pass the second assertion because it did not run.
 *
 * ## Two directories, one shape
 *
 * The two checks are deliberately not merged, and the test file is deliberately one file rather than two. The
 * *bodies* are almost identical — the switch on `state`, the `DIR_OUTSIDE_PROJECT` special case, the renderer
 * calls — but the *identifiers* are not, and an assertion that only exercised `ReportsWritable` would leave the
 * evidence check's `CheckId` a free variable that could be renamed without a test noticing. Both are driven below,
 * from the same fixture builder, so the pair is verified as a pair.
 *
 * ## What is not here
 *
 * The rules of `classifyDirectory` — that a read-only mount is `DIR_READ_ONLY_FILESYSTEM`, that a probe leftover
 * outranks everything, that `required: false` downgrades a capability failure to a warning. Those live in
 * `classify.test.ts`, where the classifier's own inputs and outputs are exercised directly. Here, the reason is a
 * literal the check reads, and what is asserted is that a given reason at a given state produces the right
 * verdict.
 */

import { describe, expect, it } from "vitest";

import {
  CheckCategory,
  CheckId,
  CheckSeverity,
  HealthCode,
  type CheckFinding,
} from "~/core/application/checks.js";
import { DiagnosticSeverity } from "~/core/application/diagnostics.js";
import { PASS, type CheckVerdict } from "~/diagnostics/checks/contracts.js";
import {
  CHECKS,
  type CheckDefinition,
  type CheckFacts,
  type OutputFacts,
  type OutputTarget,
} from "~/diagnostics/checks/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** A writable directory with nothing to mention. The unremarkable case, and the base for every override. */
function writable(path: string): OutputTarget {
  return { path, state: "writable", reason: "DIR_OK" };
}

/** A writable directory that resolves outside the project. Passes the probe, and is still worth a sentence. */
function writableOutside(path: string): OutputTarget {
  return { path, state: "writable", reason: "DIR_OUTSIDE_PROJECT" };
}

/** A directory the probe refused. The state carries the outcome; the reason names the cause. */
function unwritable(
  path: string,
  reason: OutputTarget["reason"] = "DIR_NOT_WRITABLE",
): OutputTarget {
  return { path, state: "unwritable", reason };
}

/** A directory the probe could not decide about — a deadline, or a policy that forbade probing. */
function unverified(
  path: string,
  reason: OutputTarget["reason"] = "DIR_PROBE_TIMED_OUT",
): OutputTarget {
  return { path, state: "unverified", reason };
}

/** The `output` fact group, with both directories in their healthy state. */
function output(overrides: Partial<OutputFacts> = {}): OutputFacts {
  return {
    reports: writable("results/reports"),
    evidence: writable("results/evidence"),
    ...overrides,
  };
}

/** Everything the checks read, in the shape a gatherer would supply it. */
function factsWith(outputFacts: OutputFacts): CheckFacts {
  return { output: outputFacts };
}

/** The definition for a given identifier, or a failure naming the one that is missing. */
function checkFor(id: CheckId): CheckDefinition {
  const found = CHECKS.find((candidate) => candidate.id === id);

  if (found === undefined) {
    throw new Error(`No check registered for ${id}.`);
  }

  return found;
}

/** Runs one check over a fact set. The evaluator is synchronous by contract. */
function run(id: CheckId, facts: CheckFacts): CheckVerdict {
  return checkFor(id).evaluate(facts);
}

/**
 * The finding a concluded verdict carries.
 *
 * A narrowing helper rather than a cast, and it throws rather than asserting: an `expect` inside an `if` runs
 * only on the branch it guards, so a case that asserted "the finding's code is X" without first asserting "the
 * verdict is not pass" would pass vacuously when the check returned `pass`. Throwing makes the failure loud and
 * keeps the assertions linear.
 */
function findingOf(verdict: CheckVerdict): CheckFinding {
  if (verdict.verdict === "pass") {
    throw new Error(`Expected a concluded verdict, got ${verdict.verdict}.`);
  }

  return verdict.finding;
}

/* -------------------------------------------------------------------------- */
/* The pair — properties that must hold for both checks                        */
/* -------------------------------------------------------------------------- */

describe("the output pair", () => {
  it.each([CheckId.ReportsWritable, CheckId.EvidenceWritable])(
    "%s declares the output fact group and the output-permissions category",
    (id) => {
      // The category is what the report groups by; a row in a category the report does not render would be an
      // invisible check. `FactGroup.Output` is what makes the runner skip the check rather than call it with
      // nothing when the gatherer has no output facts.
      const check = checkFor(id);

      expect(check.category).toBe(CheckCategory.OutputPermissions);
      expect(check.requires).toStrictEqual(["output"]);
    },
  );

  it.each([CheckId.ReportsWritable, CheckId.EvidenceWritable])(
    "%s is an error-severity check, because a run that cannot write has not done its job",
    (id) => {
      // The findings below are all `error` or `warning`, and a finding may never be louder than its check.
      // Making this check advisory would make the `unwritable` branch illegal, which is the compile-time
      // expression of "reports are not optional".
      expect(checkFor(id).severity).toBe(CheckSeverity.Error);
    },
  );

  it.each([CheckId.ReportsWritable, CheckId.EvidenceWritable])(
    "%s prefixes its scenarios with its own identifier",
    (id) => {
      // The register's rule, applied to the two files that had the separator wrong once already. The prefix is
      // what makes a scenario readable on its own in `run.test.ts`, where the fixture key *is* the string.
      for (const scenario of checkFor(id).scenarios) {
        expect(scenario.startsWith(`${id}.`)).toBe(true);
      }
    },
  );

  it.each([CheckId.ReportsWritable, CheckId.EvidenceWritable])(
    "%s refuses to run without the output fact group",
    (id) => {
      // The runner checks `requires` before calling `evaluate`, so this never happens in production — but a
      // check that shrugged at absent facts would return a verdict it had no evidence for, and `present()` is
      // what turns the assembly defect into a loud failure rather than a silent pass.
      expect(() => run(id, {})).toThrow();
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Reports writable                                                            */
/* -------------------------------------------------------------------------- */

describe("output.reports-writable", () => {
  const id = CheckId.ReportsWritable;

  it("passes a writable directory", () => {
    // The shared `PASS` object, not a fresh one: the happy path allocates nothing, and the identity assertion is
    // what stops a future change from introducing a per-call object without thinking about it.
    expect(run(id, factsWith(output()))).toBe(PASS);
  });

  it("does not read the evidence directory", () => {
    // Reports writable, evidence not: the reports check must still pass. A check that read the whole group would
    // report a failure about a directory it never probed, which is the mistake the two-identifier split exists to
    // prevent.
    expect(
      run(id, factsWith(output({ evidence: unwritable("out/evidence") }))),
    ).toBe(PASS);
  });

  it("fails an unwritable directory, with the code that names a write refusal", () => {
    expect(
      run(id, factsWith(output({ reports: unwritable("out/reports") }))),
    ).toMatchObject({
      verdict: "fail",
      finding: {
        code: HealthCode.OutputUnwritable,
        severity: DiagnosticSeverity.Error,
      },
    });
  });

  it("carries the path the check probed onto the finding", () => {
    // The whole reason `unwritableFinding` takes a target rather than a fact set: one code covers both
    // directories, and a message that named the wrong one would send a reader to fix something that is fine.
    expect(
      run(id, factsWith(output({ reports: unwritable("custom/reports") }))),
    ).toMatchObject({
      verdict: "fail",
      finding: { path: "custom/reports" },
    });
  });

  it.each([
    "DIR_NOT_WRITABLE",
    "DIR_READ_ONLY_FILESYSTEM",
    "DIR_NO_SPACE",
    "DIR_QUOTA_EXCEEDED",
    "DIR_TOO_MANY_OPEN_FILES",
    "DIR_MISSING_PARENT_UNWRITABLE",
    "DIR_PROBE_NAME_COLLISION",
    "DIR_PROBE_LEFTOVER",
  ] as const)(
    "fails for %s, because every unwritable reason is a failure at this weight",
    (reason) => {
      // One code, many reasons. The check does not branch on which: an unwritable directory is a failure to the
      // check, and the classifier already decided whether it should be a warning or an error based on the
      // requirement. A check that re-read the reason would be re-deciding that.
      expect(
        run(
          id,
          factsWith(output({ reports: unwritable("out/reports", reason) })),
        ),
      ).toMatchObject({
        verdict: "fail",
        finding: { code: HealthCode.OutputUnwritable },
      });
    },
  );

  it("warns — rather than fails — for a directory outside the project", () => {
    // The probe succeeded. Files will be written; the review is that a checkout will not contain them. Making
    // this a failure would refuse a run that is going to work.
    expect(
      run(
        id,
        factsWith(output({ reports: writableOutside("../shared/reports") })),
      ),
    ).toMatchObject({
      verdict: "warn",
      finding: {
        code: HealthCode.OutputWriteOutsideProject,
        severity: DiagnosticSeverity.Warning,
        path: "../shared/reports",
      },
    });
  });

  it("warns — rather than passes — for a directory the probe could not decide about", () => {
    // Neither a pass nor a failure. A pass would claim a verification that never happened; a failure would
    // refuse work on the strength of an unanswered question.
    expect(
      run(id, factsWith(output({ reports: unverified("results/reports") }))),
    ).toMatchObject({
      verdict: "warn",
      finding: {
        code: HealthCode.OutputUnverified,
        severity: DiagnosticSeverity.Warning,
      },
    });
  });

  it.each(["DIR_PROBE_TIMED_OUT", "DIR_UNVERIFIED"] as const)(
    "warns for %s, which are two ways of not knowing",
    (reason) => {
      // The same warning, and the same sentence, whatever the cause. Both mean "QAT could not establish it", and
      // they reach the same code because the remedy — get a probe, then ask again — is the same for both.
      expect(
        run(id, factsWith(output({ reports: unverified("out", reason) }))),
      ).toMatchObject({
        verdict: "warn",
        finding: { code: HealthCode.OutputUnverified },
      });
    },
  );

  it("passes a directory that does not exist yet but could be created", () => {
    // `DIR_MISSING_CREATABLE` is a `pass` in the classifier's view: the gatherer reports it as `state: "writable"`
    // with that reason, and this check must not add a finding to it. The information-only case is the one where
    // the check contributes nothing, which is exactly what makes `PASS` the right return.
    expect(
      run(
        id,
        factsWith(
          output({
            reports: {
              path: "reports",
              state: "writable",
              reason: "DIR_MISSING_CREATABLE",
            },
          }),
        ),
      ),
    ).toBe(PASS);
  });
});

/* -------------------------------------------------------------------------- */
/* Evidence writable                                                           */
/* -------------------------------------------------------------------------- */

describe("output.evidence-writable", () => {
  const id = CheckId.EvidenceWritable;

  it("passes a writable directory", () => {
    expect(run(id, factsWith(output()))).toBe(PASS);
  });

  it("does not read the reports directory", () => {
    // The mirror of the reports case above. Both directions are asserted, because a check that read `reports`
    // instead of `evidence` would still distinguish writable from unwritable — it would just be answering the
    // wrong question for both rows of the report.
    expect(
      run(id, factsWith(output({ reports: unwritable("out/reports") }))),
    ).toBe(PASS);
  });

  it("fails an unwritable directory, with the code that names a write refusal", () => {
    expect(
      run(id, factsWith(output({ evidence: unwritable("out/evidence") }))),
    ).toMatchObject({
      verdict: "fail",
      finding: {
        code: HealthCode.OutputUnwritable,
        path: "out/evidence",
      },
    });
  });

  it("warns for a directory outside the project", () => {
    expect(
      run(
        id,
        factsWith(output({ evidence: writableOutside("../shared/evidence") })),
      ),
    ).toMatchObject({
      verdict: "warn",
      finding: { code: HealthCode.OutputWriteOutsideProject },
    });
  });

  it("warns for a directory the probe could not decide about", () => {
    expect(
      run(
        id,
        factsWith(
          output({
            evidence: unverified("results/evidence", "DIR_UNVERIFIED"),
          }),
        ),
      ),
    ).toMatchObject({
      verdict: "warn",
      finding: { code: HealthCode.OutputUnverified },
    });
  });

  it("reports its own path, never the reports path", () => {
    // The one defect a shared renderer can produce silently: `unwritableFinding` takes whatever target it is
    // given, so a caller that passed `facts.output.reports` would still produce a well-formed finding about the
    // wrong directory. The negative assertion is the point — a `toMatchObject({ path })` alone would not catch a
    // check that reported *both* paths in some new shape.
    const verdict = run(
      id,
      factsWith(
        output({
          reports: writable("results/reports"),
          evidence: unwritable("custom/evidence"),
        }),
      ),
    );

    expect(verdict).toMatchObject({
      verdict: "fail",
      finding: { path: "custom/evidence" },
    });
    expect(findingOf(verdict).path).not.toBe("results/reports");
  });
});

/* -------------------------------------------------------------------------- */
/* One condition, two rows                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The four states a target can be in, as the report sees them.
 *
 * A single mapping rather than a ternary per column: the version of this table that built each side's fixture
 * inline had two separate ternaries, and they disagreed about which states they handled — `reports` knew about
 * `"writable-outside"` but not `"unverified"`, `evidence` knew the reverse. The row that caught it was the one
 * pairing the state each ternary forgot. One function is one answer.
 */
type TableState = "writable" | "writable-outside" | "unverified" | "unwritable";

function targetFor(
  state: TableState,
  leaf: "reports" | "evidence",
): OutputTarget {
  switch (state) {
    case "writable":
      return writable(`results/${leaf}`);
    case "writable-outside":
      return writableOutside(`../shared/${leaf}`);
    case "unverified":
      return unverified(`results/${leaf}`);
    case "unwritable":
      return unwritable(`out/${leaf}`);
  }
}

describe("the two directories are independent", () => {
  it.each([
    // Reports pass while evidence does not — the direction that proves the reports check is not reading the
    // evidence directory, and that the evidence check is not inheriting the reports verdict.
    ["writable", "writable", "pass", "pass"],
    ["writable", "writable-outside", "pass", "warn"],
    ["writable", "unverified", "pass", "warn"],
    ["writable", "unwritable", "pass", "fail"],

    // Reports advisory while evidence does something else. Every verdict other than `fail` has to survive
    // alongside every other verdict, because a `warn` is the one branch a naive "not passing means failing"
    // implementation would collapse.
    ["writable-outside", "writable", "warn", "pass"],
    ["writable-outside", "writable-outside", "warn", "warn"],
    ["writable-outside", "unverified", "warn", "warn"],
    ["writable-outside", "unwritable", "warn", "fail"],

    ["unverified", "writable", "warn", "pass"],
    ["unverified", "writable-outside", "warn", "warn"],
    ["unverified", "unverified", "warn", "warn"],
    ["unverified", "unwritable", "warn", "fail"],

    ["unwritable", "writable", "fail", "pass"],
    ["unwritable", "writable-outside", "fail", "warn"],
    ["unwritable", "unverified", "fail", "warn"],
    ["unwritable", "unwritable", "fail", "fail"],
  ] as const)(
    "reports %s with evidence %s as %s and %s",
    (reportsState, evidenceState, expectedReports, expectedEvidence) => {
      // The full 4×4 cross-product. A check that defaulted to reading the other directory, or that shared a
      // memoised result between the two, would fail at exactly one of these sixteen rows — and the failure would
      // present as "the evidence row is wrong" rather than "the two checks share state", which is why both
      // outcomes are asserted on the same fixture rather than in separate cases.
      const facts = factsWith({
        reports: targetFor(reportsState, "reports"),
        evidence: targetFor(evidenceState, "evidence"),
      });

      expect(run(CheckId.ReportsWritable, facts).verdict).toBe(expectedReports);
      expect(run(CheckId.EvidenceWritable, facts).verdict).toBe(
        expectedEvidence,
      );
    },
  );
});

/* -------------------------------------------------------------------------- */
/* What the check does not do                                                  */
/* -------------------------------------------------------------------------- */

describe("delegation", () => {
  it("does not decide whether a failure blocks — that is the declared severity's job", () => {
    // The check returns `fail`; the runner reads `severity` to decide whether a `fail` stops a run. A check that
    // tried to express "not blocking" as `warn` would be collapsing two facts into one and losing the distinction
    // between "an advisory failure" and "a warning".
    const verdict = run(
      CheckId.ReportsWritable,
      factsWith(output({ reports: unwritable("out/reports") })),
    );

    expect(verdict).toMatchObject({ verdict: "fail" });
    expect(checkFor(CheckId.ReportsWritable).severity).toBe(
      CheckSeverity.Error,
    );
  });

  it("does not re-derive the severity from the reason", () => {
    // Both of these reasons are the classifier's, and both reach the same finding. The one place that decides
    // whether a reason should have been a warning is `classifyDirectory`, which had `required` available; the
    // check does not, so it does not try.
    const readOnly = findingOf(
      run(
        CheckId.ReportsWritable,
        factsWith(
          output({ reports: unwritable("out", "DIR_READ_ONLY_FILESYSTEM") }),
        ),
      ),
    );
    const noSpace = findingOf(
      run(
        CheckId.ReportsWritable,
        factsWith(output({ reports: unwritable("out", "DIR_NO_SPACE") })),
      ),
    );

    expect(readOnly.code).toBe(noSpace.code);
    expect(readOnly.severity).toBe(noSpace.severity);
  });

  it("returns the same verdict for the same facts, every time", () => {
    // Both checks are pure functions of the evidence. Two calls with equal input must produce equal output,
    // because `run.test.ts` compares its report across runs byte-for-byte.
    const facts = factsWith(output({ reports: unwritable("out/reports") }));

    expect(run(CheckId.ReportsWritable, facts)).toStrictEqual(
      run(CheckId.ReportsWritable, facts),
    );
  });

  it("does not mutate the evidence it was given", () => {
    // A check that reassigned `target.state` while normalising would corrupt what the *other* output check reads
    // from the same group, and nothing would report it — the evidence is shared, and both checks run against it
    // in one pass.
    const facts = factsWith(output({ reports: unwritable("out/reports") }));
    const before = structuredClone(facts);

    run(CheckId.ReportsWritable, facts);
    run(CheckId.EvidenceWritable, facts);

    expect(facts).toStrictEqual(before);
  });
});
