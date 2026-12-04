/**
 * Choosing between candidates.
 *
 * Nearest wins, because that is the lookup order the ecosystem already teaches and a
 * developer should not have to learn a second one to read a report. What this module
 * adds is honesty: losing candidates are kept and explained, so "we ran 13.7 while the
 * lockfile says 14.2" becomes a diagnostic with both paths in it instead of a mystery.
 *
 * The only case that refuses to pick a winner is the one where picking would silently
 * change behaviour: the nearest copy does not satisfy what the project asked for while
 * a further copy does.
 */
import type {
  CypressPackageCandidate,
  CypressResolutionDiagnostic,
} from "./contracts.js";
import type { DeclaredRange } from "./package.js";

export interface CandidateSelection {
  /** The nearest candidate. `null` only when nothing was discovered. */
  readonly selected: CypressPackageCandidate | null;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
}

function diagnostic(
  code: CypressResolutionDiagnostic["code"],
  severity: CypressResolutionDiagnostic["severity"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressResolutionDiagnostic {
  return Object.freeze({
    code,
    severity,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/**
 * Describes a candidate for diagnostic evidence.
 *
 * Path, version and source only — the three facts a reader needs to tell two
 * installations apart. Exported because the resolver uses the same phrasing when it
 * reports an unsupported version, and one wording is easier to recognise.
 */
export function describeCandidate(candidate: CypressPackageCandidate): string {
  return `${candidate.packageRoot} (${candidate.version ?? "version unknown"}, ${candidate.source})`;
}

/** Distinct readable versions, ignoring unknown ones that were already reported. */
function distinctVersions(
  candidates: readonly CypressPackageCandidate[],
): Set<string> {
  const versions = new Set<string>();
  for (const candidate of candidates) {
    if (candidate.version !== null) versions.add(candidate.version);
  }
  return versions;
}

/**
 * Selects the winning candidate, or explains why no single answer is trustworthy.
 *
 * Diagnostics are deliberately non-overlapping: when a satisfying copy exists further
 * up the tree, the ambiguity diagnostic carries the whole story, so a separate
 * "declared range unsatisfied" message would only restate it in weaker terms.
 */
export function selectCandidate(
  candidates: readonly CypressPackageCandidate[],
  declaredRange: DeclaredRange | null,
): CandidateSelection {
  // Reading the first element and testing it covers "nothing found" and satisfies the
  // compiler, which cannot narrow an array element from a length check alone.
  const nearest = candidates[0];
  if (nearest === undefined) {
    return { selected: null, diagnostics: Object.freeze([]) };
  }

  const diagnostics: CypressResolutionDiagnostic[] = [];
  const versions = distinctVersions(candidates);

  // One computation, used by both branches below: does *any* reachable copy satisfy
  // what the project declared? It decides whether ambiguity is serious and whether
  // range drift needs its own message.
  const hasSatisfyingCopy = candidates.some(
    (candidate) => candidate.satisfiesDeclaredRange === true,
  );

  if (versions.size > 1) {
    // Changing behaviour is what makes ambiguity serious: if the nearest copy cannot
    // satisfy the declared range but a further copy can, then "nearest wins" is the
    // reason the wrong version would run.
    const changesBehaviour =
      nearest.satisfiesDeclaredRange === false && hasSatisfyingCopy;

    diagnostics.push(
      diagnostic(
        "CYPRESS_AMBIGUOUS_INSTALLATION",
        changesBehaviour ? "blocking" : "warning",
        changesBehaviour
          ? "More than one Cypress is installed; the nearest copy does not satisfy the declared range while a further copy does."
          : "More than one Cypress is installed; the nearest copy will be used.",
        changesBehaviour
          ? "Deduplicate the dependency so one Cypress version is reachable, then reinstall."
          : "If you did not expect several versions, deduplicate the dependency.",
        candidates.map(describeCandidate),
      ),
    );
  }

  // Only report the drift directly when nothing better is available; otherwise the
  // ambiguity diagnostic above already says it, and with more context.
  if (
    declaredRange !== null &&
    nearest.satisfiesDeclaredRange === false &&
    !hasSatisfyingCopy
  ) {
    diagnostics.push(
      diagnostic(
        "CYPRESS_DECLARED_RANGE_UNSATISFIED",
        "blocking",
        `The installed Cypress does not satisfy the range declared as "${declaredRange.range}" in ${declaredRange.field}.`,
        "Reinstall dependencies so the installed version matches the declared range.",
        candidates.map(describeCandidate),
      ),
    );
  }

  if (declaredRange === null) {
    diagnostics.push(
      diagnostic(
        "CYPRESS_INSTALLED_NOT_DECLARED",
        "warning",
        "Cypress is installed but not declared as a dependency, so this project does not pin its version.",
        "Declare Cypress as a development dependency so the version is reproducible.",
        [describeCandidate(nearest)],
      ),
    );
  }

  return { selected: nearest, diagnostics: Object.freeze(diagnostics) };
}
