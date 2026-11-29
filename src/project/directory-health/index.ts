/**
 * directory-health — public surface
 *
 * Answers one question per output directory: *can QAT actually write here?* —
 * and answers it from observed facts rather than from permission bits.
 *
 * The module is split so that each part can be trusted on its own:
 *
 *   contracts.ts  the vocabulary (reasons, evidence, verdicts, ports)
 *   inspect.ts    the only module that touches the disk; observes, never judges
 *   classify.ts   pure: evidence plus a requirement becomes a verdict
 *   policy.ts     pure: which directories are checked, and whether they block
 *
 * Everything is exported explicitly. There is no `export *` here on purpose:
 * a wildcard barrel turns every internal helper into public API by accident, and
 * the next refactor then has to preserve symbols nobody meant to promise.
 *
 * Typical consumer:
 *
 *   const requests = resolveDirectoryRequests(config, { projectRoot, operation: 'run' });
 *   for (const request of requests) {
 *     const evidence = await inspectDirectory(request, { fileSystem, probe });
 *     const verdict  = classifyDirectory(evidence, { required: request.required });
 *     // verdict.reason + verdict.severity → a diagnostic finding
 *   }
 */

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                  */
/* -------------------------------------------------------------------------- */

/** The two output directories, and the iterable form so no target is forgotten. */
export { DIRECTORY_TARGETS } from "./contracts.js";
export type { DirectoryTarget } from "./contracts.js";

/** Why a directory is or is not usable. One member per distinct user action. */
export type { DirectoryReason } from "./contracts.js";

/** Outcome and severity are separate: a warning is not a pass, an indeterminate is neither. */
export type { DirectorySeverity, DirectoryStatus } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Observed facts and verdicts                                                 */
/* -------------------------------------------------------------------------- */

/**
 * `DirectoryKind` is what an observation may be while in flight (including a
 * symlink); `ResolvedDirectoryKind` is what evidence may be once links have been
 * followed. Exporting both makes the distinction available to callers building
 * fixtures, which is where it matters.
 */
export type { DirectoryKind, ResolvedDirectoryKind } from "./contracts.js";

export type {
  DirectoryEvidence,
  DirectoryVerdict,
  ParentStatus,
  ProbeEvidence,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Requests and ports                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Ports are exported because composition has to wire them; they are interfaces,
 * not implementations, so exporting them promises nothing about how they work.
 */
export type {
  DirectoryFileSystemPort,
  DirectoryInspectionDependencies,
  DirectoryRequest,
  DirectoryWriteProbePort,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Behaviour                                                                   */
/* -------------------------------------------------------------------------- */

/** The single I/O entry point: gathers facts, decides nothing. */
export { inspectDirectory } from "./inspect.js";

/** The single decision point: pure, total, and exhaustive over every reason. */
export { classifyDirectory, isBlocking } from "./classify.js";

/**
 * Policy: the frozen tables plus the pure function that turns resolved
 * configuration into requests. Exported so the doctor, the run preflight and
 * tests all derive their expectations from the same source.
 */
export {
  DIRECTORY_POLICY,
  PROBE_POLICY,
  resolveDirectoryRequests,
} from "./policy.js";

export type {
  DirectoryConfiguration,
  DirectoryOperation,
  DirectoryTargetPolicy,
} from "./policy.js";
