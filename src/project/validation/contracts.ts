/**
 * The shapes the validation rules are written against.
 *
 * Internal to this layer. A rule receives everything known about a project and returns the conditions it
 * found; it renders nothing, so the prose stays in one catalogue and the rule table stays readable as logic.
 *
 * The file holds three kinds of shape, and they are kept together on purpose:
 *
 *   rule-facing     `ValidationInput`, `RequirementVerdict`, `ValidationRequirement` — what a requirement reads
 *                   and answers, and which question it answers.
 *   service-facing  `AssessmentOptions`, `VerdictAssessmentOptions` — what a caller passes to `assessDetection`
 *                   / `assessProject`.
 *   partition       `AssessmentOperation` — the axis the gates divide on.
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

/**
 * The question an assessment answers.
 *
 * `inspect` asks whether the project is well-formed; `execute` asks whether it may be run. They are separate
 * because the answers genuinely differ — a structurally perfect project on an unsupported runtime passes the
 * first and fails the second — and because a reader looking at a report needs to know which question a
 * blocker refused.
 *
 * Declared here because this layer is the only place that partitions by it today. If a second layer ever
 * needs the axis, it moves to core and this becomes a re-export: one definition, one spelling.
 */
export type AssessmentOperation = "inspect" | "execute";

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

  /**
   * Which question this requirement contributes to.
   *
   * Declared rather than inferred. The gate builder partitions outcomes by operation, so a finding without
   * one needs a default — and a default is a guess about what "inspect" means. The first time the guess is
   * wrong, a reader sees a blocker filed under a question it never answered. The rule author knows which
   * question they are asking; requiring the field costs one line and removes the guess.
   *
   * Every condition a requirement yields inherits its operation, which is why the field lives here rather
   * than on `RequirementVerdict`: a requirement is evaluated for one question, not two.
   */
  readonly operation: AssessmentOperation;

  /** What it asserts, in one line. Printed for the ones that passed as well as the ones that did not. */
  readonly summary: string;

  readonly evaluate: (input: ValidationInput) => RequirementVerdict;
}

/**
 * What a caller may pass when only the project's shape is in question.
 *
 * "Is this a well-formed Cypress project?" is answerable from detection alone, and a caller who has not run
 * the checks — a partial command, an editor integration, a test that only exercises the rule table — should
 * not be forced to fabricate an empty run.
 *
 * `undefined` and `[]` mean different things and the difference is load-bearing: "not asked" versus "asked,
 * and nothing was found". Collapsing them would let "we never looked" read as "we looked and it was clean".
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

  /**
   * Outermost directory the dependency search may inspect.
   *
   * Forwarded unchanged, never derived here. Assessment is a view over a detection, and a detection performed
   * under a different boundary is a different project — so a caller that names one for discovery must name the
   * same one for assessment, or the report and the verdict will describe two trees.
   */
  readonly workspaceRoot?: string;
}

/**
 * What a caller must pass when a verdict will be produced.
 *
 * `outcomes` is required here and optional above, and the asymmetry is the whole point. Asking whether a
 * project is well-formed is answerable from its shape. Asking whether it may be run is not: a structurally
 * perfect project on an unsupported runtime answers the first yes and the second no.
 *
 * A verdict computed without the outcomes is how a report came to say `ready` while a blocking finding said
 * otherwise and the process exited 2. That call is no longer writable rather than merely discouraged — the
 * compiler refuses it, which is the only kind of discipline that survives a busy release.
 */
export interface VerdictAssessmentOptions extends AssessmentOptions {
  readonly outcomes: readonly CheckOutcome[];
}
