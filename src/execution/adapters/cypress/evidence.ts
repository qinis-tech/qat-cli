/**
 * Projection from Cypress resolution to installation evidence.
 *
 * The project layer must never learn that the execution layer exists, so the
 * translation lives here, on the execution side, and nowhere else. This file is the
 * single permitted bridge between the two: every other file under
 * `src/execution/adapters/**` stays ignorant of `src/project/**`.
 *
 * Two outputs, because the adapter needs two different things:
 *
 *   toInstallationEvidence  the five facts it interprets into a descriptor
 *   toInstallationBlockers  the reasons the project layer already reached, carried
 *                           over verbatim so the adapter never re-derives a rule it
 *                           cannot see all the inputs for
 *
 * Note what this file deliberately does *not* do: it does not map reasons onto the
 * adapter's issue codes. That union is closed and owned by the adapter, and a second
 * hand-maintained translation of it would drift the first time either side gains a
 * code. Reasons travel in the vocabulary that produced them; the adapter classifies
 * them in the one place that owns the vocabulary.
 */
import type {
  CypressResolution,
  CypressResolutionDiagnostic,
  CypressResolutionDiagnosticCode,
} from "../../../project/cypress-resolution/index.js";
import type { CypressInstallationEvidence } from "../../application/ports.js";

/**
 * One reason the project layer refused, or warned about, this installation.
 *
 * Structurally identical to a resolution diagnostic on purpose — no translation, and
 * therefore nothing to keep in sync. The `evidence` list holds the concrete paths and
 * versions that make the reason actionable.
 */
export interface CypressInstallationBlocker {
  readonly code: CypressResolutionDiagnosticCode;
  readonly severity: "blocking" | "warning";
  readonly message: string;
  readonly hint: string;
  readonly evidence: readonly string[];
}

/**
 * The five facts the adapter interprets.
 *
 * Deliberately shallow: this is the input to `interpret`, not a verdict. `null` means
 * "not known", never "empty", so an absent executable stays distinguishable from an
 * unreadable manifest.
 */
export function toInstallationEvidence(
  resolution: CypressResolution,
): CypressInstallationEvidence {
  return {
    declaredInProject: resolution.declaredRange !== null,
    packageManifestReadable: resolution.manifestReadable,
    installedVersion: resolution.selected?.version ?? null,
    executablePath: resolution.executable?.path ?? null,
    executableIsExecutable: resolution.executableIsExecutable,
  };
}

/**
 * Carries the project layer's reasons across the boundary unchanged.
 *
 * Severity is preserved rather than re-judged: the project layer knows whether a second
 * installation is merely confusing or genuinely ambiguous, and quietly downgrading that
 * here would hide a real problem from a caller that only sees adapter output.
 */
export function toInstallationBlockers(
  resolution: CypressResolution,
): readonly CypressInstallationBlocker[] {
  return Object.freeze(
    resolution.diagnostics.map((diagnostic: CypressResolutionDiagnostic) =>
      Object.freeze({
        code: diagnostic.code,
        severity: diagnostic.severity,
        message: diagnostic.message,
        hint: diagnostic.hint,
        evidence: Object.freeze([...diagnostic.evidence]),
      }),
    ),
  );
}

/**
 * Both projections at once, for a caller holding a resolution that needs to hand the
 * adapter everything it requires in one step.
 */
export function toInstallation(resolution: CypressResolution): {
  readonly evidence: CypressInstallationEvidence;
  readonly blockers: readonly CypressInstallationBlocker[];
} {
  return Object.freeze({
    evidence: toInstallationEvidence(resolution),
    blockers: toInstallationBlockers(resolution),
  });
}

/** True when at least one carried reason prevents a launch. */
export function hasBlockingBlocker(
  blockers: readonly CypressInstallationBlocker[],
): boolean {
  return blockers.some((blocker) => blocker.severity === "blocking");
}
