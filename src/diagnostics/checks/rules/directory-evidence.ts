/**
 * directory-evidence.ts
 *
 * `output.evidence-writable` — can QAT write its managed evidence?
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
 * | Question | `CheckId.EvidenceWritable` (`output.evidence-writable`) | The register; a scenario name is prefixed with it and a stored report quotes it |
 * | Report grouping | `CheckCategory.OutputPermissions` (`output-permissions`) | Closed set: a row in a category the report does not group by would never be rendered |
 * | What a bad answer means | `CheckSeverity.Error` | Declared once per check; `Failed` is reserved for error-severity checks by the catalogue test |
 * | What was wrong | One of three `QAT-H` codes via a per-outcome renderer | Owned by the guidance catalogue, which owns every sentence a user reads |
 *
 * ## Identical in form to the report check, and deliberately not merged with it
 *
 * Reports are what a run exists to produce; evidence capture can be switched off entirely.
 * One check with a target parameter would have to encode that difference in prose, and two
 * genuinely different questions would then share one heading in the report.
 *
 * ## Where "evidence collection is disabled" went
 *
 * `CheckVerdict` has no `skipped`, and skipping belongs to `precondition`, which describes a
 * check blocked by *another check*. "The feature is off" is not that: the question does not
 * apply, so assembly does not register this check when `evidence.enabled` is false — before
 * any facts are gathered, and without running a probe on behalf of something the user turned
 * off. The probe is the only write a diagnostic performs.
 *
 * ## Why the check switches on `state` rather than reading a boolean
 *
 * `OutputTarget` used to carry `writable: boolean`, and a boolean cannot hold the three
 * answers the probe actually produces: writable, refused, and *not established* — a probe
 * that hit its deadline, or one that policy forbade. Collapsing the third onto `false`
 * reports an unanswered question as a failure, which is the habit the whole diagnostics layer
 * argues against everywhere else.
 *
 * The switch below is exhaustive over `OutputState`, so a fourth outcome tomorrow will not
 * compile until it has a branch here and a code in the guidance catalogue. That is the same
 * guarantee the register gives, applied one level down.
 *
 * ## Why the reason is read on the `writable` branch too
 *
 * "Writable" is not one condition. `DIR_OK` and `DIR_MISSING_CREATABLE` are the unremarkable
 * case — a run will create what it needs — while `DIR_OUTSIDE_PROJECT` passes the probe and
 * still deserves one sentence: files written there will not appear in a checkout, and an
 * artefact-collection step that walks the project root will miss them. Reporting all three as
 * `PASS` would hide a real surprise; reporting `DIR_OUTSIDE_PROJECT` as a failure would block
 * a run that is going to work. The Warning code is exactly that middle place.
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

export const evidenceDirectoryCheck: CheckDefinition = {
  id: CheckId.EvidenceWritable,
  category: CheckCategory.OutputPermissions,
  title: "Evidence directory available",
  purpose:
    "Confirm that generated evidence can be written, so a run does not fail after it has already executed tests.",
  procedure:
    "Reads the inspected evidence directory and reports whether a write to it would succeed.",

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
  // louder than the check that produced it. A `Warned` status is still reachable from an
  // error-severity check — the two advisory codes carry Warning severity, which is *lower*
  // than this, and the catalogue's "Warning or Error, depending on requirement" is satisfied
  // by registering this check only where evidence is genuinely required.
  severity: CheckSeverity.Error,

  // One scenario per branch, prefixed by the check's own identifier as the register requires.
  // The richer reason matrix — creatable later, read-only mount, quota, probe leftover — is
  // verified at the `directory-health` module level, where those distinctions are actually
  // decided; listing them here would claim coverage this layer does not have.
  scenarios: [
    "output.evidence-writable.writable",
    "output.evidence-writable.writable-outside-project",
    "output.evidence-writable.unverified",
    "output.evidence-writable.unwritable",
  ],

  evaluate(facts: CheckFacts): CheckVerdict {
    const target = present(facts.output).evidence;

    // Exhaustive over `OutputState`. Each branch maps to a code whose severity has already
    // been decided in the guidance catalogue; nothing here re-decides it.
    switch (target.state) {
      case "writable":
        // The unremarkable case: return the shared PASS rather than allocating an identical
        // object on every run. The one exception is a directory that passed the probe but
        // resolves outside the project — writable, and still worth a sentence.
        return target.reason === "DIR_OUTSIDE_PROJECT"
          ? { verdict: "warn", finding: outsideProjectFinding(target) }
          : PASS;

      case "unverified":
        // Neither a pass nor a failure: the probe reached no conclusion. Reported as a
        // warning because an unanswered question must not block work we can still perform
        // and must not count as clean either.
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
