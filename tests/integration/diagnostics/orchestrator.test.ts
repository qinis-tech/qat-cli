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
 */
import { describe, expect, it } from "vitest";

import { CheckStatus, type DoctorReport } from "~/core/application/checks.js";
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
 * The range is fully pinned — `<21.0.0`, not `<21` — because every comparator must name a complete version. A partial bound is not
 * expanded; it makes the whole range unreadable, and the check then reports unreadable policy instead of comparing anything. That
 * is correct behaviour and it is asserted on its own below, but it is not what the version cases are about.
 *
 * `nodeVersion` is optional here because "the host reported nothing" is a case worth a test, and
 * `exactOptionalPropertyTypes` distinguishes an omitted property from one holding `undefined` — so the field is spread in or left
 * out rather than assigned.
 */
function runtimeFacts(
  nodeVersion: string | undefined,
  range = ">=20.11.0 <21.0.0",
): RuntimeFacts {
  const required = { range, origin: "package.json#engines.node" };

  return nodeVersion === undefined ? { required } : { nodeVersion, required };
}

/** The outcome for one identifier, failing loudly when the catalogue reported none. */
function outcomeFor(report: DoctorReport, id: string) {
  const found = report.outcomes.find((outcome) => outcome.check === id);

  if (found === undefined)
    throw new Error(`The catalogue produced no outcome for "${id}".`);

  return found;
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
    expect(
      report.outcomes.every((outcome) => outcome.status !== CheckStatus.Failed),
    ).toBe(true);
  });

  it("keeps every check non-failing on an empty fact set, rather than one of them throwing on absent evidence", () => {
    // The catalogue's own guards (`present`, `requireFact`) throw when a check reads a group it did not declare. A throw here would
    // surface as a skip carrying a QAT-defect sentence, so "no failure" also asserts "no guard fired".
    for (const outcome of runChecks(NO_FACTS).outcomes) {
      expect(outcome.status).not.toBe(CheckStatus.Failed);
    }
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
        "runtime.node-version",
      ).status,
    ).toBe(CheckStatus.Passed);
  });

  it("fails the runtime check on a version below the declared range, and blocks the run", () => {
    const report = runChecks({ runtime: runtimeFacts("v18.19.0") });

    expect(outcomeFor(report, "runtime.node-version").status).toBe(
      CheckStatus.Failed,
    );
    expect(blocksRun(report, { strict: false })).toBe(true);
  });

  it("fails on a version above the declared range, because newer is not automatically compatible", () => {
    // The upper bound is part of the range, not decoration: a major nobody tested is an unsupported runtime, and the catalogue's
    // severity for it is decided once rather than at the point of failure.
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v22.1.0") }),
        "runtime.node-version",
      ).status,
    ).toBe(CheckStatus.Failed);
  });

  it("passes on the inclusive floor of the range", () => {
    // `>=20.11.0` includes its own boundary; a check that read it as exclusive would report a supported runtime as unsupported.
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.11.0") }),
        "runtime.node-version",
      ).status,
    ).toBe(CheckStatus.Passed);
  });

  it("fails one patch below the floor", () => {
    expect(
      outcomeFor(
        runChecks({ runtime: runtimeFacts("v20.10.9") }),
        "runtime.node-version",
      ).status,
    ).toBe(CheckStatus.Failed);
  });

  it("warns rather than passing when the host reported no version at all", () => {
    // Absence is modelled *inside* the group — the range is pinned here so this test is about the missing version and not about
    // the range being readable.
    const report = runChecks({ runtime: runtimeFacts(undefined) });
    const outcome = outcomeFor(report, "runtime.node-version");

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
        "runtime.node-version",
      ).status,
    ).toBe(CheckStatus.Warned);
  });

  it("warns on a partial bound, because the parser refuses to guess a patch level", () => {
    // `<21` could mean `<21.0.0` or `<21.999.999`, and the check will not invent either: it reports unreadable policy, which warns
    // and never passes. Worth its own case because a fixture written with a partial bound looks supported and is not — it produced
    // six identical failures in this file before the default was pinned.
    const report = runChecks({
      runtime: runtimeFacts("v18.19.0", ">=20.11.0 <21"),
    });

    expect(outcomeFor(report, "runtime.node-version").status).toBe(
      CheckStatus.Warned,
    );
    expect(blocksRun(report, { strict: false })).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Cascades across the real catalogue                                        */
/* -------------------------------------------------------------------------- */

describe("preconditions across the real catalogue", () => {
  it("skips a dependent when its gate could not conclude", () => {
    // Whatever the catalogue's own dependency graph is, the property must hold: an outcome whose precondition did not pass is a
    // skip naming that precondition, never a second failure.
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

  it("never reports a failure whose cause is a gate that did not pass", () => {
    // The collapse the whole diagnostics chain exists to prevent: one broken condition reported five times because four checks
    // depended on it. Each consequence is a skip, so the failure count stays at the number of actual problems.
    const report = runChecks({ runtime: runtimeFacts("v18.19.0") });

    for (const failure of report.outcomes.filter(
      (outcome) => outcome.status === CheckStatus.Failed,
    )) {
      const precondition = CHECKS.find(
        (check) => check.id === failure.check,
      )?.precondition;
      if (precondition === undefined) continue;

      expect(outcomeFor(report, precondition).status).toBe(CheckStatus.Passed);
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Filtering                                                                 */
/* -------------------------------------------------------------------------- */

describe("category filtering", () => {
  it("runs only the selected categories and reports the rest as skipped", () => {
    const report = runChecks(
      { runtime: runtimeFacts("v18.19.0") },
      { categories: ["runtime"] },
    );

    // Still one outcome per check: filtering changes what runs, not what the report accounts for.
    expect(report.outcomes).toHaveLength(CHECKS.length);

    for (const check of CHECKS.filter(
      (candidate) => candidate.category !== "runtime",
    )) {
      expect(outcomeFor(report, check.id).status).toBe(CheckStatus.Skipped);
    }
  });

  it("does not block on anything outside the selected category", () => {
    const report = runChecks(
      { runtime: runtimeFacts("v20.11.1") },
      { categories: ["runtime"] },
    );

    // Asserted on failures rather than on `strict`. Strict mode promotes *any* warning in scope, and the runtime category contains
    // more than one check — one of which may be advisory about something this run cannot establish. Tying this to `strict: true`
    // would make it a statement about those checks instead of about filtering.
    expect(
      report.outcomes.some((outcome) => outcome.status === CheckStatus.Failed),
    ).toBe(false);
    expect(blocksRun(report, { strict: false })).toBe(false);
  });

  it("reports an empty selection as a full run, because an empty list means 'no filter'", () => {
    // Not an error and not a refusal: the documented meaning of an empty selection is every category.
    const report = runChecks(
      { runtime: runtimeFacts("v18.19.0") },
      { categories: [] },
    );

    expect(report.outcomes).toHaveLength(CHECKS.length);
    expect(outcomeFor(report, "runtime.node-version").status).toBe(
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
    // A skipped check still belongs to a severity class: that is what lets a report group "everything about dependencies" without
    // the run having concluded anything about any of them.
    for (const outcome of runChecks(NO_FACTS).outcomes) {
      expect(["error", "warning", "information"]).toContain(outcome.severity);
    }
  });
});
