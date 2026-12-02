/**
 * The engine against the real catalogue.
 *
 * The unit suites inject two-line checks, which is what makes them fast and what makes them unable to say anything about *this*
 * catalogue: how many checks it declares, what order they were written in, which ones cascade from which, and whether a real
 * version comparison produces a blocking verdict.
 *
 * So every test here uses `CHECKS` — the shipped catalogue — and supplies evidence as literals. There is no filesystem and no
 * process, because the catalogue is a set of pure functions over gathered facts; what is "integration" about this suite is that
 * the planner, the runner and the orchestrator are the real ones and the checks are the ones that ship.
 *
 * The assertions are about properties the catalogue must have, not about the wording of individual findings. A message belongs to
 * the guidance table and is asserted where it is written; here a test that pinned one would break on a copy edit and tell nobody
 * anything.
 *
 * Identifiers and categories come from `CheckId` and `CheckCategory` rather than from string literals. An identifier is
 * permanent and is quoted in documentation and bug reports; a literal copy in a test compiles even when it names a check that no
 * longer exists, and the failure then reads as "the catalogue produced no outcome" rather than as "this identifier is stale".
 */
import { describe, expect, it } from "vitest";

import {
  CheckCategory,
  CheckId,
  CheckSeverity,
  CheckStatus,
  type CheckOutcome,
  type DoctorReport,
} from "~/core/application/checks.js";
import type {
  CheckFacts,
  RuntimeFacts,
} from "~/diagnostics/checks/contracts.js";
import { CHECKS } from "~/diagnostics/checks/rules.js";
import { runChecks } from "~/diagnostics/checks/run.js";
import { blocksRun } from "~/diagnostics/models/summarise.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const NO_FACTS: CheckFacts = {};

/**
 * A runtime group: what the host reports, and the range this build declares.
 *
 * The range is fully pinned — `<21.0.0`, not `<21` — because every comparator must name a complete version. A partial bound is
 * not expanded; it makes the whole range unreadable, and the check then reports unreadable policy instead of comparing
 * anything. That is correct behaviour and it is asserted on its own below, but it is not what the version cases are about.
 *
 * `nodeVersion` is optional here because "the host reported nothing" is a case worth a test, and
 * `exactOptionalPropertyTypes` distinguishes an omitted property from one holding `undefined` — so the field is spread in or
 * left out rather than assigned.
 */
function runtimeFacts(
  nodeVersion: string | undefined,
  range = ">=20.11.0 <21.0.0",
): RuntimeFacts {
  const required = { range, origin: "package.json#engines.node" };

  return nodeVersion === undefined ? { required } : { nodeVersion, required };
}

/** The outcome for one identifier, failing loudly when the catalogue reported none. */
function outcomeFor(report: DoctorReport, id: string): CheckOutcome {
  const found = report.outcomes.find((outcome) => outcome.check === id);

  if (found === undefined)
    throw new Error(`The catalogue produced no outcome for "${id}".`);

  return found;
}

/** Every outcome with a given status, as identifiers. */
function checksWith(report: DoctorReport, status: CheckStatus): string[] {
  return report.outcomes
    .filter((outcome) => outcome.status === status)
    .map((outcome) => outcome.check);
}

/* -------------------------------------------------------------------------- */
/* The catalogue as a whole                                                  */
/* -------------------------------------------------------------------------- */

describe("the shipped catalogue", () => {
  it("declares at least fifteen checks, which is the floor the specification sets", () => {
    expect(CHECKS.length).toBeGreaterThanOrEqual(15);
  });

  it("reports one outcome per declared check, in declaration order", () => {
    const report = runChecks(NO_FACTS);

    // The strongest statement available about the engine as a whole: nothing was dropped, nothing was invented, and the order a
    // reader sees is the order the catalogue was written in.
    expect(report.outcomes.map((outcome) => outcome.check)).toStrictEqual(
      CHECKS.map((check) => check.id),
    );
  });

  it("invents no identifier that the catalogue does not declare", () => {
    const declared = new Set<string>(CHECKS.map((check) => check.id));

    for (const outcome of runChecks(NO_FACTS).outcomes)
      expect(declared.has(outcome.check)).toBe(true);
  });

  it("blocks nothing when no evidence was gathered, because nothing was observed", () => {
    // Every check skips for missing input, and a skip is not a finding. A doctor that failed on an empty fact set would be
    // reporting its own incomplete gathering as a defect in the project.
    const report = runChecks(NO_FACTS);

    expect(blocksRun(report, { strict: false })).toBe(false);
    expect(checksWith(report, CheckStatus.Failed)).toStrictEqual([]);
  });

  it("does not throw on an empty fact set, however many groups the catalogue declares", () => {
    // The catalogue's own guards (`present`, `requireFact`) throw when a check reads a group it did not declare — and the
    // previous version of this case asserted "no failure", which cannot distinguish a guard that fired from one that did not:
    // the runner turns a throw into a skip, and a skip is not a failure either way.
    //
    // A throw escaping `runChecks` is the observable form. This asserts exactly that, and nothing else.
    expect(() => runChecks(NO_FACTS)).not.toThrow();
  });
});

/* -------------------------------------------------------------------------- */
/* One group end to end                                                      */
/* -------------------------------------------------------------------------- */

describe("a runtime group, end to end", () => {
  it("runs the runtime check once its group is supplied", () => {
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.11.1") }),
        CheckId.NodeVersion,
      ).status,
    ).toBe(CheckStatus.Passed);
  });

  it("fails the runtime check on a version below the declared range, and blocks the run", () => {
    const report = runChecks({ runtime: runtimeFacts("v18.19.0") });

    expect(outcomeFor(report, CheckId.NodeVersion).status).toBe(
      CheckStatus.Failed,
    );
    expect(blocksRun(report, { strict: false })).toBe(true);
  });

  it("fails on a version above the declared range, because newer is not automatically compatible", () => {
    // The upper bound is part of the range, not decoration: a major nobody tested is an unsupported runtime, and the
    // catalogue's severity for it is decided once rather than at the point of failure.
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v22.1.0") }),
        CheckId.NodeVersion,
      ).status,
    ).toBe(CheckStatus.Failed);
  });

  it("passes on the inclusive floor of the range", () => {
    // `>=20.11.0` includes its own boundary; a check that read it as exclusive would report a supported runtime as
    // unsupported.
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.11.0") }),
        CheckId.NodeVersion,
      ).status,
    ).toBe(CheckStatus.Passed);
  });

  it("fails one patch below the floor", () => {
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.10.9") }),
        CheckId.NodeVersion,
      ).status,
    ).toBe(CheckStatus.Failed);
  });

  it("warns rather than passing when the host reported no version at all", () => {
    // Absence is modelled *inside* the group — the range is pinned here so this test is about the missing version and not
    // about the range being readable.
    const report = runChecks({ runtime: runtimeFacts(undefined) });
    const outcome = outcomeFor(report, CheckId.NodeVersion);

    expect(outcome.status).toBe(CheckStatus.Warned);
    // Never a pass: silence must not read as consent…
    expect(blocksRun(report, { strict: false })).toBe(false);
    // …and blocking only when the caller says warnings are unacceptable, which is a property of the run.
    expect(blocksRun(report, { strict: true })).toBe(true);
  });

  it("warns when the declared range cannot be read at all", () => {
    // A malformed authority is a defect in the installation, not in the project, so it must not block somebody's pipeline.
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.11.1", "twenty") }),
        CheckId.NodeVersion,
      ).status,
    ).toBe(CheckStatus.Warned);
  });

  it("warns on a partial bound, because the parser refuses to guess a patch level", () => {
    // `<21` could mean `<21.0.0` or `<21.999.999`, and the check will not invent either: it reports unreadable policy, which
    // warns and never passes. Worth its own case because a fixture written with a partial bound looks supported and is not.
    const report = runChecks({
      runtime: runtimeFacts("v18.19.0", ">=20.11.0 <21"),
    });

    expect(outcomeFor(report, CheckId.NodeVersion).status).toBe(
      CheckStatus.Warned,
    );
    expect(blocksRun(report, { strict: false })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Cascades across the real catalogue                                        */
/* -------------------------------------------------------------------------- */

describe("preconditions across the real catalogue", () => {
  it("declares at least one dependency, or the cascade cases below prove nothing", () => {
    // A guard on the guard. If the catalogue ever loses its only precondition, the two cases beneath this one become loops
    // over an empty list — green, and testing nothing at all. That is the failure mode this suite has already produced once.
    expect(
      CHECKS.filter((check) => check.precondition !== undefined),
    ).not.toStrictEqual([]);
  });

  it("skips a dependent when its gate could not conclude", () => {
    // Whatever the catalogue's own dependency graph is, the property must hold: an outcome whose precondition did not pass is
    // a skip naming that precondition, never a second failure.
    const report = runChecks(NO_FACTS);

    for (const check of CHECKS) {
      if (check.precondition === undefined) continue;

      const gate = outcomeFor(report, check.precondition);
      const dependent = outcomeFor(report, check.id);

      if (
        gate.status === CheckStatus.Passed ||
        gate.status === CheckStatus.Warned
      )
        continue;

      expect(dependent.status).toBe(CheckStatus.Skipped);
    }
  });

  it("reports one failure, not one per dependent", () => {
    // The collapse the whole diagnostics chain exists to prevent: one broken condition reported five times because four
    // checks depended on it.
    const report = runChecks({ runtime: runtimeFacts("v18.19.0") });

    // Named rather than counted — a count of one would still pass if the wrong check failed.
    expect(checksWith(report, CheckStatus.Failed)).toStrictEqual([
      CheckId.NodeVersion,
    ]);

    // And whatever the catalogue declares as depending on the runtime is a skip, not a second failure. Written as a filter
    // over the dependents rather than as a loop with a `continue`: the loop form asserted nothing when the failing check had
    // no precondition, which is exactly the scenario here.
    const dependents = CHECKS.filter(
      (check) => check.precondition === CheckId.NodeVersion,
    );

    expect(
      dependents
        .map((check) => outcomeFor(report, check.id))
        .filter((outcome) => outcome.status === CheckStatus.Failed),
    ).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Filtering                                                                 */
/* -------------------------------------------------------------------------- */

describe("category filtering", () => {
  it("runs only the selected categories and reports the rest as skipped", () => {
    const report = runChecks(
      { runtime: runtimeFacts("v18.19.0") },
      { categories: [CheckCategory.Runtime] },
    );

    // Still one outcome per check: filtering changes what runs, not what the report accounts for.
    expect(report.outcomes).toHaveLength(CHECKS.length);

    for (const check of CHECKS.filter(
      (candidate) => candidate.category !== CheckCategory.Runtime,
    )) {
      expect(outcomeFor(report, check.id).status).toBe(CheckStatus.Skipped);
    }
  });

  it("does not block on anything outside the selected category", () => {
    const report = runChecks(
      { runtime: runtimeFacts("v20.11.1") },
      { categories: [CheckCategory.Runtime] },
    );

    // Asserted on failures rather than on `strict`. Strict mode promotes *any* warning in scope, and the runtime category
    // contains more than one check — one of which may be advisory about something this run cannot establish. Tying this to
    // `strict: true` would make it a statement about those checks instead of about filtering.
    expect(checksWith(report, CheckStatus.Failed)).toStrictEqual([]);
    expect(blocksRun(report, { strict: false })).toBe(false);
  });

  it("reports an empty selection as a full run, because an empty list means 'no filter'", () => {
    // Not an error and not a refusal: the documented meaning of an empty selection is every category.
    const report = runChecks(
      { runtime: runtimeFacts("v18.19.0") },
      { categories: [] },
    );

    expect(report.outcomes).toHaveLength(CHECKS.length);
    expect(outcomeFor(report, CheckId.NodeVersion).status).toBe(
      CheckStatus.Failed,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Contract                                                                  */
/* -------------------------------------------------------------------------- */

describe("the report", () => {
  it("is frozen, so a consumer cannot reorder the catalogue's output", () => {
    const report = runChecks(NO_FACTS);

    expect(Object.isFrozen(report)).toBe(true);
    expect(Object.isFrozen(report.outcomes)).toBe(true);
  });

  it("is deterministic, so a stored report can be compared with the next one", () => {
    expect(runChecks({ runtime: runtimeFacts("v20.11.1") })).toStrictEqual(
      runChecks({ runtime: runtimeFacts("v20.11.1") }),
    );
  });

  it("carries the check's declared severity on every outcome, including the ones that never ran", () => {
    // A skipped check still belongs to a severity class: that is what lets a report group "everything about dependencies"
    // without the run having concluded anything about any of them. Compared against the closed set rather than a restated
    // list, so a renamed severity fails here rather than in a renderer.
    const severities = Object.values(CheckSeverity);

    for (const outcome of runChecks(NO_FACTS).outcomes) {
      expect(severities).toContain(outcome.severity);
    }
  });
});
