/**
 * Interpreting installation evidence.
 *
 * This module answers one question: "given what the project layer already found, is
 * this installation safe to launch, and if not, why not?"
 *
 * It performs no file access and repeats no discovery. A second detector would
 * eventually disagree with the first, and the disagreement would surface as the worst
 * kind of bug: `doctor` reporting a healthy project while `run` refuses to start.
 * Discovery stays where it already lives, next to the project checks; this file only
 * decides what those facts mean for execution.
 *
 * ## Why the version predicate arrives as an argument
 *
 * The compatibility module declares *what* is supported and states plainly that it does
 * not compare versions against that declaration. Comparison belongs to the shared version
 * engine, which owns one definition of "in range" for every check in the product.
 *
 * Importing a comparison helper here — or writing one — would create a second definition,
 * and a second definition is how you get a doctor that passes while a run refuses. So the
 * predicate is injected: this file decides what a verdict *means*, the engine decides what
 * the verdict *is*, and the composition root is the only place the two meet.
 *
 * That also keeps every branch below reachable from a literal fixture: `() => true` and
 * `() => false` cover the whole module, with no engine, no filesystem and no Cypress
 * installation on the machine running the tests.
 */
import type {
  CypressAdapterIssue,
  CypressInstallation,
  CypressInstallationEvidence,
} from "../../application/ports.js";
import type { FrameworkIdentity } from "../../domain/result.js";

import {
  CYPRESS_ADAPTER_COMPATIBILITY,
  describeCypressCompatibility,
  type CypressAdapterCompatibility,
} from "./compatibility.js";

/**
 * The engine's answer to "does this release satisfy the supported range?".
 *
 * Named as a type so the injection point reads as a dependency rather than as a stray
 * function parameter, and so a test double needs no cast.
 */
export type CypressVersionPredicate = (version: string) => boolean;

/**
 * Everything the interpreter needs that is not in the evidence.
 *
 * `isSupportedVersion` is required because a silent default would let a caller forget the
 * policy entirely and start runs against releases nobody qualified. `compatibility` is
 * optional because the adapter's own declaration is the sensible answer for every caller
 * that does not need to override it — a test asserting a message, for instance.
 */
export interface InstallationInterpretationOptions {
  readonly isSupportedVersion: CypressVersionPredicate;
  readonly compatibility?: CypressAdapterCompatibility;
}

/**
 * Builds a blocking issue.
 *
 * Severity is not a parameter because nothing in this file is advisory: every fact it
 * examines either permits a launch or prevents one. Advisory issues are the planner's
 * business, where an unusual-but-workable environment belongs.
 */
function blocking(
  code: CypressAdapterIssue["code"],
  path: string,
  message: string,
): CypressAdapterIssue {
  // Frozen here rather than in the descriptor: the array is frozen at the boundary, so an
  // unfrozen element would be the one remaining way to edit a published decision in place.
  return Object.freeze({ code, severity: "blocking", path, message });
}

/**
 * Treats an empty string as absent.
 *
 * A resolution that fails quietly commonly returns `""` rather than `null`, and an empty
 * command would reach the process layer and fail there with a message about nothing at
 * all. Normalising here keeps that confusion out of the diagnostic.
 */
function presentOrNull(value: string | null): string | null {
  return value !== null && value.trim().length > 0 ? value : null;
}

/**
 * Asks the engine, and refuses to let a malformed release crash the interpretation.
 *
 * The version string comes from an installed package manifest, which is data this tool
 * reads rather than data it wrote: `"latest"`, `"1.2"` or `""` are all things a manifest
 * can contain. A predicate that throws on an unparseable value must not take down a run,
 * and "cannot be shown to be supported" is the safe reading of such a value — the
 * descriptor still reports the version it saw, so nothing is hidden.
 */
function isSupported(
  predicate: CypressVersionPredicate,
  version: string,
): boolean {
  try {
    return predicate(version);
  } catch {
    return false;
  }
}

/**
 * Turns evidence into a descriptor.
 *
 * The order of the checks is deliberate and user-facing. The first question is whether
 * anything is installed at all, because every later message — an unreadable manifest, an
 * unsupported version, a missing binary — would be noise if the answer is no.
 *
 * The remaining checks are ordered so that each one is only reported when it is not the
 * consequence of an earlier one: a manifest that cannot be read is not also reported as
 * an unreadable version, and a missing executable is not also reported as one that lacks
 * permission.
 *
 * Note what is *not* an issue: Cypress installed but undeclared in the project manifest.
 * That is a real condition worth reporting, but it belongs to the project's health
 * checks — declaration is a question about the manifest, while execution only asks
 * whether the binary runs. Recording it here would duplicate a finding that already has
 * an owner, and would let one condition be fixed in two places.
 */
export function interpretInstallation(
  evidence: CypressInstallationEvidence,
  options: InstallationInterpretationOptions,
): CypressInstallation {
  const compatibility = options.compatibility ?? CYPRESS_ADAPTER_COMPATIBILITY;

  /**
   * The version as evidence reported it, and the version this descriptor will publish.
   *
   * Two values rather than one, because they answer different questions. "Is anything
   * installed" is a question about the installation as a whole, and any evidence of it may
   * answer. "Version 13.6.0" is a *claim*, and a claim can only be made from a manifest that
   * was actually read — a manifest that could not be read makes any version string
   * untrustworthy, including one handed to us by a caller who cached it earlier.
   *
   * Publishing the untrusted value would let a descriptor contradict itself: an issue saying
   * the version cannot be confirmed, next to a field that states one confidently. The first
   * consumer to read `framework.version` would believe the field and never see the issue.
   */
  const reportedVersion = presentOrNull(evidence.installedVersion);
  const trustedVersion = evidence.packageManifestReadable
    ? reportedVersion
    : null;
  const executablePath = presentOrNull(evidence.executablePath);

  // 1. Nothing to launch. An absent dependency is an outcome, not a crash: the caller
  //    gets a descriptor with a blocking issue and a `null` executable, and the attempt
  //    that follows is recorded as not started rather than as a failed suite.
  //
  //    Judged on the reported version rather than the trusted one: whether anything is
  //    installed is not a question about trusting a manifest, and answering it "no" only
  //    because a manifest could not be read would hide an installation that exists.
  if (!evidence.declaredInProject && reportedVersion === null) {
    const framework: FrameworkIdentity = Object.freeze({
      name: "cypress",
      version: null,
    });

    return Object.freeze({
      framework,
      detected: false,
      executable: null,
      source: "unknown",
      issues: Object.freeze([
        blocking(
          "cypress-not-installed",
          "installation",
          "Cypress is neither declared nor installed in this project, so a run cannot be started.",
        ),
      ]),
    });
  }

  const issues: CypressAdapterIssue[] = [];

  // 2. Version. Read from the installed manifest, never guessed from the executable: the
  //    manifest is the only place that states what was actually installed, and the
  //    engine's verdict is only as trustworthy as the version it is given.
  if (!evidence.packageManifestReadable) {
    issues.push(
      blocking(
        "cypress-package-unreadable",
        "installation.packageManifest",
        "The installed Cypress package manifest could not be read, so its version cannot be trusted.",
      ),
    );
  } else if (trustedVersion === null) {
    issues.push(
      blocking(
        "cypress-version-unreadable",
        "installation.version",
        "The installed Cypress package does not report a version.",
      ),
    );
  } else if (!isSupported(options.isSupportedVersion, trustedVersion)) {
    // The range is quoted from the declaration rather than retyped, so a policy change
    // cannot leave a message behind claiming the old numbers. The installed version is
    // not interpolated: it is carried by the descriptor, and keeping messages free of
    // values is what makes every issue safe to log without review.
    issues.push(
      blocking(
        "cypress-version-unsupported",
        "installation.version",
        `The installed Cypress version is outside the supported range (${describeCypressCompatibility(compatibility)}); install a supported release.`,
      ),
    );
  }

  // 3. Executable. Both facts are recorded even when they block: knowing which path was
  //    resolved is what makes "not executable" actionable instead of mysterious.
  if (executablePath === null) {
    issues.push(
      blocking(
        "cypress-binary-missing",
        "installation.executable",
        "Cypress is installed but its executable has not been downloaded or could not be resolved.",
      ),
    );
  } else if (!evidence.executableIsExecutable) {
    issues.push(
      blocking(
        "cypress-binary-not-executable",
        "installation.executable",
        "The resolved Cypress executable exists but is not executable; check its permissions.",
      ),
    );
  }

  const framework: FrameworkIdentity = Object.freeze({
    name: "cypress",
    version: trustedVersion,
  });

  // The descriptor reports what exists, not only what is wrong: a caller inspecting a
  // refused installation still wants to know which version and which path were found.
  return Object.freeze({
    framework,
    detected: true,
    executable: executablePath,
    source: "project",
    issues: Object.freeze(issues),
  });
}
