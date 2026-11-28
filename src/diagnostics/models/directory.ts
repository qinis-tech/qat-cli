/**
 * directory.ts
 *
 * The bridge between a decided directory verdict and the two things that consume it:
 * the checks (which read one state, one reason and one path) and the report (which needs
 * the whole story).
 *
 * ## Why this module exists at all
 *
 * `project/directory-health` decides a great deal: whether the directory is missing but
 * creatable, whether a path segment is a file, whether the filesystem is read-only, whether
 * the probe timed out, whether we left a file behind. `CheckFacts` is deliberately narrow —
 * a check must be a pure function of a small value — so most of that detail cannot reach it.
 * None of it may be thrown away either: a reader debugging a failed run needs the reason,
 * and an investigation needs the leftover path.
 *
 * So there are two projections, and they are different on purpose:
 *
 *   toOutputTarget          narrow, for checks. `{ path, state, reason }`.
 *   toDirectoryObservation  lossless, for reports, JSON output and stored sessions.
 *
 * Keeping both here means the collapse happens once, visibly, rather than inside a check
 * (which must not know about probes) or inside a gatherer (which would then own a rule
 * about writability that nobody can find).
 *
 * ## The gap that used to be here, and how it closed
 *
 * `OutputTarget.writable` was a boolean, and a directory verdict has three outcomes:
 * writable, known-unwritable, and *not established* — a probe that timed out, or one
 * disabled by policy. A boolean could not hold three values, so the third was mapped onto
 * `false` and an unverified directory was reported as a failure.
 *
 * That contradicted a rule this codebase applies everywhere else — `RuntimeUnknown`,
 * `PackageManagerVersionUnverified` and `CypressConfigurationUnverified` are all warnings
 * precisely because "I could not establish it" must not block work — and the fix has landed:
 * `OutputTarget` carries `state: "writable" | "unwritable" | "unverified"` plus the
 * classified `reason`, the guidance catalogue renders each outcome under its own code, and
 * the checks dispatch exhaustively over the three. Nothing is invented, and nothing is lost.
 *
 * ## One imprecision that is still here
 *
 * A verdict with leftover files classifies as `DIR_PROBE_LEFTOVER`, and the checks render it
 * through `OutputUnwritable` — "the configured output directory cannot be written to." That
 * is not what happened: the write succeeded and the cleanup did not. The outcome is right
 * (it should be loud — QAT left debris in somebody's repository), the sentence is wrong.
 *
 * Fixing it is a fourth `OutputState` value (`"leftover"`), a fourth `QAT-H` code, and a
 * fourth branch in each output check. Not done here because it would put the sentence and
 * the state in different commits, which is worse than a state that is loud about the wrong
 * thing; `toDirectoryObservation` already carries the leftover paths precisely so a report
 * can be specific today.
 *
 * Nothing here performs I/O. Both projections are pure functions of a value.
 */

import { relative, sep } from "node:path";

import type { DirectoryVerdict } from "../../project/directory-health/index.js";
import type {
  OutputFacts,
  OutputState,
  OutputTarget,
} from "../checks/contracts.js";

/* -------------------------------------------------------------------------- */
/* The narrow projection: what a check needs                                   */
/* -------------------------------------------------------------------------- */

/**
 * The facts a check reads: the path, the state and the reason.
 *
 * `state` comes from the verdict's *status*, not its severity. The distinction matters for
 * one real case: `DIR_OUTSIDE_PROJECT` is a `pass` carrying a `warning` — writes will
 * succeed there, so reporting it as unwritable would be a false claim about the filesystem —
 * and the check needs both halves to reach a verdict. A `writable` state that is *not*
 * `DIR_OK` or `DIR_MISSING_CREATABLE` is the one case that is reported rather than passed;
 * the reason is how the check tells them apart without re-deriving anything from a path.
 *
 * `reason` is carried rather than dropped, even on the writable branch, for exactly that
 * distinction. Copying it is not the same as interpreting it: the check layer decides what
 * each reason means, and this projection only reports what the classifier concluded.
 */
export function toOutputTarget(verdict: DirectoryVerdict): OutputTarget {
  return {
    path: verdict.evidence.displayPath,
    state: toDirectoryOutcome(verdict),
    reason: verdict.reason,
  };
}

/**
 * Both output directories at once, which is what the `output` fact group holds.
 *
 * Takes the two verdicts rather than a list, so a caller cannot supply them in the wrong
 * order or omit one — a silently missing group would make both output checks skip, and a
 * skip reads as "not applicable" in every summary the framework prints.
 */
export function toOutputFacts(
  reports: DirectoryVerdict,
  evidence: DirectoryVerdict,
): OutputFacts {
  return {
    reports: toOutputTarget(reports),
    evidence: toOutputTarget(evidence),
  };
}

/* -------------------------------------------------------------------------- */
/* The lossless projection: what a report needs                                */
/* -------------------------------------------------------------------------- */

/**
 * Three outcomes, because two of them are not the same kind of "no".
 *
 * The same closed vocabulary `OutputState` uses, aliased rather than re-declared: the
 * report and the check are answering the same question ("could we establish that this
 * directory is writable?"), and two identical unions would drift the first time one gained
 * a fourth value. If the report ever needs to say something the check cannot — a distinct
 * "writable but with debris" outcome, say — this becomes
 * `type DirectoryOutcome = OutputState | "leftover"`, which is a one-line change that will
 * fail to compile in the report renderers until they handle it. That is the shape worth
 * keeping.
 */
export type DirectoryOutcome = OutputState;

/**
 * A serialisable summary of a directory inspection.
 *
 * Deliberately flat and made of primitives: it is written to JSON, quoted in a terminal,
 * attached to an issue, and stored in a diagnostic session, so it must survive serialisation
 * unchanged and must not carry anything environment-specific.
 *
 * Every path is project-relative. The verdict's leftover paths are absolute because the probe
 * produced them, which is why `projectRoot` is required here: a report shared in a CI log
 * should not disclose somebody's home directory, and a leftover path is exactly the line
 * that would.
 */
export interface DirectoryObservation {
  readonly target: DirectoryVerdict["target"];
  /** Project-relative, forward-slashed. `.` for the project root. */
  readonly path: string;
  /** Present only when the path resolves through a link somewhere else; also project-relative. */
  readonly resolvesTo?: string;
  readonly outcome: DirectoryOutcome;
  /** The classified reason, which is what makes the observation diagnosable. */
  readonly reason: DirectoryVerdict["reason"];
  /** Whether the invoking operation needed this directory. Echoed so severity is reproducible. */
  readonly required: boolean;
  /** Files QAT created and could not remove. Present only when there are any. */
  readonly leftovers?: readonly {
    readonly path: string;
    readonly reason: string;
  }[];
}

/**
 * Collapses a verdict into something a report can print without losing the reason.
 *
 * The projection is lossless in one direction only — a check cannot recover the reason it
 * was not given — and this is the side that keeps everything: the classified reason, the
 * resolved location when it differs, and the leftover paths.
 *
 * `outcome` is derived from `indeterminate` rather than from the severity, because severity
 * answers "how bad" and this answers "did we find out" — two questions that a single enum
 * cannot hold, which is why the verdict carries both. The frozen result is compared
 * byte-for-byte in tests and stored in diagnostic sessions, so two runs over the same
 * directory must serialise identically; that is why `realPath` and `leftovers` are omitted
 * when absent rather than set to `undefined`.
 */
export function toDirectoryObservation(
  verdict: DirectoryVerdict,
  options: { readonly projectRoot: string },
): DirectoryObservation {
  const { evidence } = verdict;

  return Object.freeze({
    target: verdict.target,
    path: evidence.displayPath,
    ...(evidence.realPath === undefined
      ? {}
      : { resolvesTo: toRelative(options.projectRoot, evidence.realPath) }),
    outcome: toDirectoryOutcome(verdict),
    reason: verdict.reason,
    required: verdict.required,
    ...(evidence.leftovers === undefined
      ? {}
      : {
          leftovers: evidence.leftovers.map((leftover) => ({
            path: toRelative(options.projectRoot, leftover.path),
            // The reason is a closed vocabulary from the probe ledger, already safe to print.
            reason: leftover.reason,
          })),
        }),
  });
}

/**
 * The three-way outcome both projections share.
 *
 * Order matters twice:
 *
 * - **Leftovers outrank everything**, because they are QAT's own debris in somebody's
 *   repository and must be visible even when the directory is otherwise writable. The
 *   classifier already marks such a verdict `fail`, so this is belt-and-braces against a
 *   future classifier variant that does not — an unmapped leftover must never slide into a
 *   pass, and the one-line guard is what stops that.
 * - **`pass` before `indeterminate`**, because a verdict that is `pass` while carrying a
 *   warning is `DIR_OUTSIDE_PROJECT`: it succeeded, and the warning lives in `reason` where
 *   the check reads it rather than in the state.
 *
 * The final fall-through is `unwritable`, not an exhaustive switch on `DirectoryStatus`.
 * `fail` is the only remaining member today, and a fourth status would be a plan for a
 * classification nobody has decided how to report — falling into `unwritable` is the safe
 * direction for the same reason it is the safe direction for the leftover guard.
 */
export function toDirectoryOutcome(
  verdict: DirectoryVerdict,
): DirectoryOutcome {
  if ((verdict.evidence.leftovers?.length ?? 0) > 0) return "unwritable";
  if (verdict.status === "pass") return "writable";
  if (verdict.status === "indeterminate") return "unverified";

  return "unwritable";
}

/* -------------------------------------------------------------------------- */
/* Helper                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Project-relative, forward-slashed path.
 *
 * The same shape a finding's `path` uses, so a rendered report and a stored observation
 * agree about how a location is written. `.` is used for the project root: an empty string
 * reads as a missing value rather than as a location.
 */
function toRelative(projectRoot: string, absolutePath: string): string {
  const rel = relative(projectRoot, absolutePath);

  return rel === "" ? "." : rel.split(sep).join("/");
}
