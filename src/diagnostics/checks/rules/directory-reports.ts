/**
 * directory-reports.ts
 *
 * `output.reports-writable` — can QAT write its report output?
 *
 * Pure by contract: the gatherer has already resolved the path, probed it and decided the
 * outcome, so this check reads one field of `facts.output` and maps it. There is no
 * filesystem here, no probe, no `await` — a check that could reach for a disk would form a
 * second opinion about what "writable" means, and the two opinions would eventually disagree
 * in a report about the same directory.
 *
 * ## Four vocabularies meet in this file, and only one of them is this file's own
 *
 * | Layer | Value used here | Why it is not ours to invent |
 * | --- | --- | --- |
 * | Question | `CheckId.ReportsWritable` (`output.reports-writable`) | The register; a scenario name is prefixed with it and a stored report quotes it |
 * | Report grouping | `CheckCategory.OutputPermissions` (`output-permissions`) | Closed set: a row in a category the report does not group by would never be rendered |
 * | What a bad answer means | `CheckSeverity.Error` | Declared once per check; `Failed` is reserved for error-severity checks by the catalogue test |
 * | What was wrong | One of three `QAT-H` codes via a per-outcome renderer | Owned by the guidance catalogue, which owns every sentence a user reads |
 *
 * ## Why reports and evidence are separate checks rather than one with a target
 *
 * Reports are what a run exists to produce, so this check is required for every invocation.
 * Evidence capture can be switched off entirely, and when it is, the evidence check is not
 * registered at all. One check taking a target parameter would have to encode that
 * difference in prose, and two genuinely different questions would then share one heading in
 * the report — with one severity that is wrong for one of them.
 *
 * ## Why severity is Error even though two branches produce `warn`
 *
 * A directory that cannot be written means the run cannot do what it was asked to do, and
 * `OutputUnwritable` is documented as blocking. That fixes the check's declared severity at
 * Error, because a finding may never be louder than the check that produced it.
 *
 * The other two branches — writable-but-outside-the-project, and unverified — carry Warning
 * findings, and Warning is *lower* than Error, so the invariant holds. Returning `warn` from
 * an error-severity check is exactly the arrangement the catalogue describes: one declared
 * severity, two possible statuses, chosen by which condition fired.
 *
 * ## Why the check switches on `state` rather than reading a boolean
 *
 * `OutputTarget` used to carry `writable: boolean`, and a boolean cannot hold the three
 * answers the probe actually produces: writable, refused, and *not established*. Collapsing
 * the third onto `false` reports an unanswered question as a failure, which is the habit the
 * whole diagnostics layer argues against everywhere else.
 *
 * The switch below is exhaustive over `OutputState`, so a fourth outcome tomorrow will not
 * compile until it has a branch here and a code in the guidance catalogue.
 *
 * ## Why the reason is read on the `writable` branch too
 *
 * "Writable" is not one condition. `DIR_OK` and `DIR_MISSING_CREATABLE` are the unremarkable
 * case, while `DIR_OUTSIDE_PROJECT` passes the probe and still deserves one sentence: files
 * written there will not appear in a checkout, and artefact collection that walks the project
 * root will miss them. Reporting all three as `PASS` would hide a real surprise; reporting
 * `DIR_OUTSIDE_PROJECT` as a failure would block a run that is going to work.
 */

import {
  CheckCategory,
  CheckId,
  CheckSeverity,
} from "../../../core/application/checks.js";
import {
  FactGroup,
  PASS,
  present,
  type CheckDefinition,
  type CheckFacts,
  type CheckVerdict,
} from "../contracts.js";
import {
  outsideProjectFinding,
  unverifiedFinding,
  unwritableFinding,
} from "../guidance.js";

export const reportDirectoryCheck: CheckDefinition = {
  id: CheckId.ReportsWritable,
  category: CheckCategory.OutputPermissions,
  title: "Report directory available",
  purpose:
    "Confirm that a run can write its reports before it executes any test, rather than after.",
  procedure:
    "Reads the inspected report directory and reports whether a write to it would succeed.",

  // The gatherer inspects both output directories in one pass; this check reads the half it
  // owns. Declaring the group is what makes the runner skip the check rather than call it
  // with nothing — which is why `present()` below is safe.
  requires: [FactGroup.Output],

  // The output paths come from the configuration. A file that could not be read declares none, so probing the
  // documented defaults would produce a green row about a directory the user never configured — and the one thing the
  // reader does need to know (the configuration is broken) is already on a row above this one. The runner skips with
  // `PreconditionFailed` rather than this check inventing a directory nothing declared.
  precondition: CheckId.QatConfigurationLoadable,

  // Error because `OutputUnwritable` is documented as blocking and a finding may never be
  // louder than the check that produced it. A `Warned` status remains reachable from an
  // error-severity check — the two advisory codes carry Warning severity, which is lower.
  severity: CheckSeverity.Error,

  // One scenario per branch, prefixed by the check's own identifier as the register
  // requires. The richer reason matrix — creatable later, read-only mount, quota, leftover
  // probe file — is verified at the `directory-health` module level, where those distinctions
  // are actually decided; listing them here would claim coverage this layer does not have.
  scenarios: [
    "output.reports-writable.writable",
    "output.reports-writable.writable-outside-project",
    "output.reports-writable.unverified",
    "output.reports-writable.unwritable",
  ],

  evaluate(facts: CheckFacts): CheckVerdict {
    const target = present(facts.output).reports;

    // Exhaustive over `OutputState`. Each branch maps to a code whose severity has already
    // been decided in the guidance catalogue; nothing here re-decides it.
    switch (target.state) {
      case "writable":
        // The unremarkable case: return the shared PASS rather than allocating an identical
        // object on every run. The exception is a directory that passed the probe but
        // resolves outside the project — writable, and still worth a sentence.
        return target.reason === "DIR_OUTSIDE_PROJECT"
          ? { verdict: "warn", finding: outsideProjectFinding(target) }
          : PASS;

      case "unverified":
        // Neither a pass nor a failure: the probe reached no conclusion. A warning, because
        // an unanswered question must not block work we can still perform and must not count
        // as clean either.
        return { verdict: "warn", finding: unverifiedFinding(target) };

      case "unwritable":
        // The path travels through the renderer rather than through guidance text, because
        // one code covers both output directories and only this check knows which one it
        // probed. A message naming the wrong directory sends a reader to fix something that
        // is fine.
        return { verdict: "fail", finding: unwritableFinding(target) };
    }
  },
};
