/**
 * The validation service.
 *
 * One call to the detection engine — or none at all, when the caller already has a result — then one pass over
 * the requirement table and one lookup per code in the catalogue.
 *
 * ## No I/O
 *
 * `assessDetection` touches no filesystem. Every fact it uses is already on the detection result, which is
 * what makes the whole rule set testable from a value and what keeps validation from becoming a second place
 * that guesses about a project's shape.
 *
 * ## Two gates, two inputs
 *
 * The gates judge two independent bodies of evidence, and they must judge both or the report lies:
 *
 *   1. the project's **shape**     — manifest, framework, configuration, layout. Arrives as findings.
 *   2. what the checks **learned** — the diagnostic outcomes. Arrives as outcomes.
 *
 * A project can be perfectly shaped and still be unable to run: a supported manifest, a discoverable
 * configuration and a detected framework say nothing about whether the interpreter is a version QAT supports.
 * Judging only the first input is how a report came to say `ready` while a blocking finding sat underneath it
 * and the process exited 2.
 *
 * ## The findings do not depend on the operation; only the verdict does
 *
 * Building the gates is therefore the last step and the only step that knows about operations at all — one place
 * to read when the question is "what stops what".
 *
 * ## Every detection option is forwarded, never rebuilt
 *
 * `assessProject` takes the caller's options and passes the detection half of them through unchanged. An earlier
 * version enumerated the one field it happened to need — `{ maxDepth }` — which silently dropped
 * `workspaceRoot`, so a monorepo member was assessed as though its dependencies ended at its own directory and
 * reported a missing dependency it did not have.
 *
 * The failure was invisible in every way that matters: the option existed, the type accepted it, and the
 * docblock on `AssessmentOptions` promised the forwarding. A literal that lists fields is how a promise like
 * that gets broken without anyone editing the promise, and the only durable answer is not to write such a
 * literal at a seam.
 */
import {
  CheckStatus,
  didNotEstablish,
  type CheckOutcome,
} from "../../core/application/checks.js";
import {
  DiagnosticSeverity,
  type ProjectDiagnosis,
} from "../../core/application/diagnostics.js";
import {
  OperationReadiness,
  QatOperation,
  RequirementOutcome,
  type AnyDiagnosticFinding,
  type OperationGate,
  type ProjectAssessment,
  type ValidationCode,
  type ValidationFinding,
  type ValidationRequirementResult,
} from "../../core/application/validation.js";
import { DEFAULT_MAX_PARENT_DEPTH } from "../contracts.js";
import { detectCypress } from "../cypress-detection/index.js";
import type {
  CypressDetection,
  DetectionOptions,
} from "../cypress-detection/index.js";
import {
  diagnosisFrom,
  unreadableProjectDiagnosis,
} from "../diagnostics/index.js";

import { VALIDATION_GUIDANCE, type ValidationFacts } from "./catalogue.js";
import type {
  AssessmentOptions,
  RequirementVerdict,
  ValidationInput,
  ValidationRequirement,
} from "./contracts.js";
import { classifyLayout } from "./layout-policy.js";
import { REQUIREMENTS } from "./rules.js";

/**
 * The detection options implied by a caller's assessment options.
 *
 * The seam between assessment and detection, and the reason it is a function rather than an object literal at
 * the call site: a literal that lists fields compiles just as well when a field is missing, which is precisely
 * how `workspaceRoot` was lost here once and in two sibling call sites before that.
 *
 * Only two fields cross, and each crosses for a reason:
 *
 * - `maxDepth` — how far discovery climbs for a hoisted package or an ancestor root.
 * - `workspaceRoot` — whose dependencies the project may claim at all.
 *
 * `outcomes` deliberately does not cross: it is a fact the *checks* established, and detection is a reading of
 * the tree that must not be influenced by what a test run later learned.
 *
 * If a shared helper for this exists (`detectionOptions`), this is the one place to replace — every caller
 * benefits and none has to be audited again.
 */
function detectionOptionsFor(options: AssessmentOptions): DetectionOptions {
  return {
    maxDepth: options.maxDepth ?? DEFAULT_MAX_PARENT_DEPTH,
    // Conditional spread rather than `workspaceRoot: options.workspaceRoot`: under
    // `exactOptionalPropertyTypes` an explicit `undefined` is not the absent key that detection's
    // "default to the project root" branch is written against.
    ...(options.workspaceRoot === undefined
      ? {}
      : { workspaceRoot: options.workspaceRoot }),
  };
}

/**
 * Assesses a detection result.
 *
 * Pure and synchronous. Given the same result it returns the same assessment, which is what lets a rule be
 * tested by constructing evidence rather than by constructing a directory.
 *
 * `options` is the shared `AssessmentOptions` rather than a local shape: the seam callers pass outcomes through
 * is exactly the seam that must have one definition. A caller that will derive a verdict passes the wider
 * `VerdictAssessmentOptions`, which is assignable to this and makes the required field impossible to forget at
 * the call site that needs it.
 *
 * Detection options are accepted here and ignored: the tree has already been read, and re-reading it would be the
 * second reading this layer exists to avoid. They are part of the same type so a caller has one object to build,
 * not because this function has any use for them.
 */
export function assessDetection(
  detection: CypressDetection,
  options: AssessmentOptions = {},
): ProjectAssessment {
  const diagnosis = diagnosisFrom(detection);
  const outcomes = options.outcomes ?? []; // ← hoisted: the gates and the record read the same array

  const input: ValidationInput = {
    detection,
    diagnosis,
    layout: classifyLayout(detection.layout, diagnosis.framework.configuration),
  };

  const facts = factsOf(input);

  const evaluations = REQUIREMENTS.map((requirement) =>
    evaluate(requirement, requirement.evaluate(input), facts),
  );

  const raised = evaluations.flatMap((evaluation) => evaluation.raised);
  const all = sortBySeverity(
    evaluations.flatMap((evaluation) => evaluation.all),
  );

  return {
    diagnosis,
    findings: raised,
    requirements: evaluations.map((evaluation) => evaluation.result),
    gates: buildGates(all, outcomes),
    // The evidence the gates were judged against. Without it a blocked gate cannot say what blocked it, and a
    // caller reading `readiness` alone learns nothing actionable. It is also what lets `assertReadyFor` drop its
    // optional `evidence` parameter — the gate already holds the outcomes it was judged on.
    outcomes,
  };
}

/**
 * Assesses a project on disk.
 *
 * Never throws for an unfavourable answer. The one condition detection refuses to classify — a manifest that
 * does not parse — becomes an assessment that blocks execution, so a command asking "may I run" receives an
 * answer naming the file rather than an exception it has to translate.
 *
 * The outcomes survive that path. A project whose manifest cannot be read can still have a runtime worth
 * judging, and dropping the outcomes because detection failed would let an unsupported interpreter hide behind
 * an unreadable `package.json`.
 */
export async function assessProject(
  root: string,
  options: AssessmentOptions = {},
): Promise<ProjectAssessment> {
  try {
    return assessDetection(
      await detectCypress(root, detectionOptionsFor(options)),
      options,
    );
  } catch (error) {
    // Nothing was gather-able, so no requirement can be evaluated. The diagnosis is the whole answer, and its
    // findings are the only ones there are.
    return assessmentWithoutEvidence(
      unreadableProjectDiagnosis(root, error),
      options.outcomes ?? [],
    );
  }
}

interface Evaluation {
  readonly result: ValidationRequirementResult;
  /** Conditions this layer noticed. */
  readonly raised: readonly ValidationFinding[];
  /** Everything the requirement contributed, raised and forwarded together. */
  readonly all: readonly AnyDiagnosticFinding[];
}

function evaluate(
  requirement: ValidationRequirement,
  verdict: RequirementVerdict,
  facts: ValidationFacts,
): Evaluation {
  const raised = (verdict.codes ?? []).map((code) => render(code, facts));
  const all: readonly AnyDiagnosticFinding[] = [
    ...(verdict.findings ?? []),
    ...raised,
  ];

  return {
    result: {
      requirement: requirement.id,
      summary: requirement.summary,
      outcome: outcomeOf(all),
      codes: all.map((finding) => finding.code),
    },
    raised,
    all,
  };
}

/**
 * A conclusion from the findings, not from the verdict.
 *
 * Derived rather than declared so a requirement cannot call itself satisfied while returning an error, which
 * is the kind of contradiction a table of hand-written outcomes invites.
 */
function outcomeOf(
  findings: readonly AnyDiagnosticFinding[],
): RequirementOutcome {
  if (
    findings.some((finding) => finding.severity === DiagnosticSeverity.Error)
  ) {
    return RequirementOutcome.Violated;
  }

  return findings.length > 0
    ? RequirementOutcome.Warning
    : RequirementOutcome.Satisfied;
}

/** Renders one code through the catalogue. The only place prose meets a code in this layer. */
function render(
  code: ValidationCode,
  facts: ValidationFacts,
): ValidationFinding {
  const guidance = VALIDATION_GUIDANCE[code];
  const text = guidance.describe(facts);

  return {
    code,
    severity: guidance.severity,
    explanation: text.explanation,
    ...(text.remediation === undefined
      ? {}
      : { remediation: text.remediation }),
    ...(text.path === undefined ? {} : { path: text.path }),
  };
}

/** The fact set the catalogue entries describe themselves from. Computed once per assessment. */
function factsOf({ diagnosis, detection }: ValidationInput): ValidationFacts {
  const { framework, identity } = diagnosis;
  const { layout } = detection;

  return {
    root: identity.root,
    declaredWorkspaces: identity.declaredWorkspaces,
    ...(framework.installation === undefined
      ? {}
      : { installedVersion: framework.installation.version }),
    ...(framework.configuration === undefined
      ? {}
      : { configuration: framework.configuration }),
    misplacedConfigurations: layout.misplacedConfigurations,
    occupiedConfigurationPaths: layout.occupiedConfigurationPaths,
    specDirectories: layout.specDirectories,
    ...(layout.componentDirectory === undefined
      ? {}
      : { componentDirectory: layout.componentDirectory }),
    unsupportedConfigurations: framework.unsupportedConfigurations,
  };
}

/**
 * One gate per operation.
 *
 * The only function that knows what an operation means. `inspect` reports, so it is never blocked; `execute`
 * acts, so any error stops it. A caller reading a gate never needs to know which of those rules produced the
 * answer.
 *
 * Two sources feed each gate and neither can be skipped:
 *
 *   project findings  severity `error` blocks, severity `warning` advises.
 *   check outcomes    `failed` blocks, `warned` advises, and a skip with no evidence behind it caps the answer
 *                     at `ReadyWithWarnings` — a run that never asked the question is not a run that found
 *                     nothing.
 *
 * Blocking is read from `failed` rather than from a per-outcome flag because `CheckOutcome` has none, and only
 * an `error`-severity check can produce `failed` — the invariant `isBlocked()` already relies on, asserted by
 * the catalogue test.
 *
 * The gate's `blocking` and `warnings` lists remain project findings only. Outcome evidence is not duplicated
 * here: the command already holds the `DoctorReport` it just ran, and copying outcomes into two structures is
 * how the two copies eventually disagree.
 *
 * Strict mode is deliberately absent. Whether a warning ought to fail a run is a property of the *command*, not
 * of the operation being assessed, and `blocksRun()` is where that opinion belongs.
 */
function buildGates(
  findings: readonly AnyDiagnosticFinding[],
  outcomes: readonly CheckOutcome[],
): Readonly<Record<QatOperation, OperationGate>> {
  const blocking = findings.filter(
    (finding) => finding.severity === DiagnosticSeverity.Error,
  );
  const warnings = findings.filter(
    (finding) => finding.severity === DiagnosticSeverity.Warning,
  );

  /**
   * A failure blocks when its severity says so — `error`, and nothing else.
   *
   * `failed` alone was the earlier test, and it was wrong in both directions: it promoted a `warning`-severity failure to
   * a blocker, and it disagreed with the verdict derivation that had been written to be careful about exactly this. The
   * gate is now the single place that classifies, so it has to be the careful one.
   */
  const blocks =
    blocking.length > 0 ||
    outcomes.some(
      (outcome) =>
        outcome.status === CheckStatus.Failed && outcome.severity === "error",
    );

  const advises =
    warnings.length > 0 ||
    outcomes.some(
      (outcome) =>
        outcome.status === CheckStatus.Warned ||
        (outcome.status === CheckStatus.Failed && outcome.severity !== "error"),
    ) ||
    outcomes.some(didNotEstablish);

  /**
   * Readiness, derived from the same material the gate carries.
   *
   * That is the invariant: a gate may not say `ready-with-warnings` while both of its lists are empty. The
   * inspect branch used to be derived from `findings.length`, which counts informational findings as well as
   * warnings — so a project with one observation produced a gate with no blockers, no warnings, and a readiness
   * of `ready-with-warnings`. Observations are not warnings; they are printed, and they are quiet here.
   */
  function readiness(operation: QatOperation): OperationReadiness {
    if (operation === QatOperation.Inspect) {
      // Never blocked: surfacing the blockers is the operation. The findings are still listed, because an
      // inspection that hid them would have nothing to report — but `inspect` readiness is about what the
      // *inspection* would tell you, so an error finding is advisory here and a blocker in `execute`.
      return blocking.length === 0 &&
        warnings.length === 0 &&
        outcomes.every(isQuiet)
        ? OperationReadiness.Ready
        : OperationReadiness.ReadyWithWarnings;
    }

    if (blocks) return OperationReadiness.Blocked;

    return advises
      ? OperationReadiness.ReadyWithWarnings
      : OperationReadiness.Ready;
  }

  function gate(operation: QatOperation): OperationGate {
    return { operation, readiness: readiness(operation), blocking, warnings };
  }

  return {
    [QatOperation.Inspect]: gate(QatOperation.Inspect),
    [QatOperation.Execute]: gate(QatOperation.Execute),
  };
}

/**
 * Whether an outcome leaves an inspection with nothing to say.
 *
 * A pass, or a skip whose cause is already visible elsewhere in the list. A skip for missing evidence is not
 * quiet: it is the one thing an inspection would otherwise be silently unable to report.
 */
function isQuiet(outcome: CheckOutcome): boolean {
  return (
    outcome.status === CheckStatus.Passed ||
    (outcome.status === CheckStatus.Skipped && !didNotEstablish(outcome))
  );
}

/**
 * Errors first, warnings next, observations last, otherwise untouched.
 *
 * `Array.prototype.sort` is stable, so within a severity the requirement order survives — which is what makes
 * the first blocking finding the most fundamental problem rather than an arbitrary one.
 *
 * The third entry is not decoration. A two-entry table compares an informational finding against `undefined`,
 * and `NaN` in a comparator is unspecified behaviour — in practice it moves the element to the front, which is
 * the one position a reader looks for something that stops a run. `Record<DiagnosticSeverity, number>` is what
 * makes the omission a compile error instead of a sort that is quietly wrong.
 */
const SEVERITY_RANK: Readonly<Record<DiagnosticSeverity, number>> = {
  [DiagnosticSeverity.Error]: 0,
  [DiagnosticSeverity.Warning]: 1,
  [DiagnosticSeverity.Information]: 2,
};

function sortBySeverity(
  findings: readonly AnyDiagnosticFinding[],
): readonly AnyDiagnosticFinding[] {
  return [...findings].sort(
    (left, right) =>
      SEVERITY_RANK[left.severity] - SEVERITY_RANK[right.severity],
  );
}

/**
 * The assessment for a project whose description could not be read.
 *
 * No requirements are listed, because none ran: there was no evidence to judge. The diagnosis's findings are the
 * whole answer, and they gate execution exactly as they would have if the forwarding requirement had run — as do
 * the outcomes, which is the point of passing them in rather than starting from zero.
 */
function assessmentWithoutEvidence(
  diagnosis: ProjectDiagnosis,
  outcomes: readonly CheckOutcome[],
): ProjectAssessment {
  return {
    diagnosis,
    findings: [],
    requirements: [],
    gates: buildGates(sortBySeverity(diagnosis.findings), outcomes),
    // The unreadable-project path keeps its outcomes for the same reason: a manifest nobody could parse must not
    // be able to hide an unsupported interpreter behind it.
    outcomes,
  };
}
