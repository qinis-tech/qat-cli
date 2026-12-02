/**
 * The shapes the validation rules are written against.
 *
 * Internal to this layer. A rule receives everything known about a project and returns the conditions it
 * found; it renders nothing, so the prose stays in one catalogue and the rule table stays readable as logic.
 *
 * The file holds two kinds of shape, and they are kept together on purpose:
 *
 *   rule-facing     `ValidationInput`, `RequirementVerdict`, `ValidationRequirement` — what a requirement reads
 *                   and answers.
 *   service-facing  `AssessmentOptions` — what a caller passes to `assessDetection` / `assessProject`.
 *
 * Splitting them into `contracts.ts` and `options.ts` would put one import between a rule and the shape it
 * returns, and the import would be the thing people forgot to add when the service gained an input.
 */
import type { CheckOutcome } from "../../core/application/checks.js";
import type { ProjectDiagnosis } from "../../core/application/diagnostics.js";
import type {
  AnyDiagnosticFinding,
  ValidationCode,
  ValidationRequirementId,
} from "../../core/application/validation.js";
import type { CypressDetection } from "../cypress-detection/contracts.js";

import type { LayoutAssessment } from "./layout-policy.js";

/** Everything a requirement is allowed to look at. */
export interface ValidationInput {
  /** The structured detection result, including evidence the diagnosis does not surface. */
  readonly detection: CypressDetection;
  /** The diagnosis derived from the same result, so a requirement can carry its findings forward. */
  readonly diagnosis: ProjectDiagnosis;
  /** The layout, classified once so every requirement agrees about the shape. */
  readonly layout: LayoutAssessment;
}

/**
 * What a requirement found.
 *
 * Two fields because conditions originate in two places, and treating them alike would be wrong:
 *
 * - `codes` are conditions *this layer* is the first to notice; the validation catalogue renders them.
 * - `findings` are what detection already said, carried forward **unchanged**. Re-wording them here would put
 *   one condition's prose in two catalogues, and the two would drift the first time either was edited.
 *   Detection decides what is wrong; this layer decides only whether it stops the operation.
 *
 * ### Both empty means "looked, and found nothing"
 *
 * That is the one reading `{}` is allowed to have, and it is a claim about the project, not a shrug. The
 * distinction matters because the assessment turns an empty verdict into `Satisfied`, so a requirement that
 * could not see its evidence and returned `{}` would report a clean bill of health it never earned — the same
 * false pass the diagnostic layer refuses when it makes a check with no evidence a `skipped` outcome rather
 * than a `passed` one.
 *
 * **Invariant, held by the rule table's tests:** a requirement that cannot judge returns a code describing
 * why. There is no "unknown" verdict to return, and inventing one here would require a fourth
 * `RequirementOutcome` upstream — a change with a wider blast radius than the problem. A code is already
 * enough: its severity decides whether the unanswerable question becomes a warning or a violation, and its
 * prose tells the reader which evidence was missing.
 *
 * The converse holds too. A requirement must not return a code for something it did not observe; `codes` are
 * conditions, not hedges.
 */
export interface RequirementVerdict {
  readonly codes?: readonly ValidationCode[];
  readonly findings?: readonly AnyDiagnosticFinding[];
}

/** One check, as data. */
export interface ValidationRequirement {
  readonly id: ValidationRequirementId;
  /** What it asserts, in one line. Printed for the ones that passed as well as the ones that did not. */
  readonly summary: string;
  readonly evaluate: (input: ValidationInput) => RequirementVerdict;
}

/**
 * What a caller may pass to the validation service.
 *
 * Two inputs, because validation is asked two different questions and only one of them needs the second:
 *
 * - "Is this a well-formed Cypress project?" is answerable from detection alone. A caller that omits
 *   `outcomes` is asking only that, and receives gates built from the project's shape.
 * - "May I run it?" is not. A structurally perfect project on an unsupported runtime answers the first
 *   question yes and the second no, which is why the gates judge both bodies of evidence when the second is
 *   supplied.
 *
 * Kept optional rather than required so that a caller who has not run the checks — a partial command, an
 * editor integration, a test that only exercises the rule table — is not forced to fabricate an empty run.
 * `undefined` and `[]` mean different things: "not asked" versus "asked, and nothing was found".
 */
export interface AssessmentOptions {
  /** How far to climb for a hoisted install. Carried through to the engine unchanged. */
  readonly maxDepth?: number;
  /**
   * What the diagnostic checks learned, when a caller has already run them.
   *
   * Passed through to both `assessDetection` and the unreadable-project path: a manifest that cannot be parsed
   * must not be able to hide an unsupported interpreter behind it.
   */
  readonly outcomes?: readonly CheckOutcome[];
}
