/**
 * contracts.ts
 *
 * Data contracts for directory health diagnostics.
 *
 * Scope of this module
 * --------------------
 * These types describe *facts and verdicts* about the two directories QAT needs
 * to write into — generated reports and managed evidence. They deliberately say
 * nothing about how the facts are gathered or how a verdict becomes user-facing
 * text:
 *
 *   inspect.ts   gathers facts from the filesystem (the only module here doing I/O)
 *   classify.ts  turns facts plus a requirement into a verdict (pure)
 *   rules/*.ts   turn a verdict into a diagnostic finding (presentation)
 *
 * Keeping the three apart is what makes the interesting cases — read-only
 * mounts, quotas, a file where a directory should be, a probe we could not
 * remove — testable without a disk, and what stops filesystem vocabulary from
 * leaking into messages or vice versa.
 *
 * Two rules encoded in the types rather than in prose:
 *   1. A verdict can be `indeterminate`. "We could not establish writability"
 *      is a legitimate answer and must be representable, because a shape that
 *      only allows pass/fail invites callers to round up to pass.
 *   2. Probe *names* never appear in evidence. They are random per run and
 *      would make otherwise identical diagnostics differ byte-for-byte. The one
 *      exception is a leftover file, which is reported by its exact path
 *      because the user has to delete it.
 */

import type { ProbeLeftover } from "../../core/filesystem/probe-ledger.js";

/* -------------------------------------------------------------------------- */
/* Targets                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The two output directories QAT must be able to write to.
 *
 * They are separate findings on purpose: report generation is usually the point
 * of a run, while evidence capture is often optional. Sharing one message would
 * force one severity onto two different requirements.
 */
export type DirectoryTarget = "reports" | "evidence";

/** Iterable form, so checks and tests cannot silently forget a target. */
export const DIRECTORY_TARGETS = Object.freeze([
  "reports",
  "evidence",
] as const);

/* -------------------------------------------------------------------------- */
/* Verdict vocabulary                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Why a directory is or is not usable.
 *
 * Each member exists because it needs a *different* user action. Collapsing
 * these into "permission denied" tells someone to ask an administrator for
 * access when the real problem is a full disk, a file in the way, or a path that
 * escaped the project.
 */
export type DirectoryReason =
  /** Exists, is a directory, and a probe write succeeded (or was not required). */
  | "DIR_OK"
  /** Does not exist yet, but its nearest existing ancestor is writable — a run can create it. */
  | "DIR_MISSING_CREATABLE"
  /** Does not exist and cannot be created: an ancestor exists but is not writable. */
  | "DIR_MISSING_PARENT_UNWRITABLE"
  /** The configured path resolves to a regular file; nothing can be written into it. */
  | "DIR_PATH_IS_FILE"
  /** A segment of the path is a regular file, so resolution itself fails (ENOTDIR). */
  | "DIR_PARENT_IS_FILE"
  /** Exists but cannot be inspected or listed, so its usability is unknown. */
  | "DIR_NOT_READABLE"
  /** The probe failed: mode, ACL, ownership or capability refused the write. */
  | "DIR_NOT_WRITABLE"
  /** The filesystem is mounted read-only (EROFS) — no permission change will help. */
  | "DIR_READ_ONLY_FILESYSTEM"
  /** No space left on the filesystem (ENOSPC). */
  | "DIR_NO_SPACE"
  /** The user or project quota is exhausted (EDQUOT). */
  | "DIR_QUOTA_EXCEEDED"
  /** Too many open descriptors on this process (EMFILE). */
  | "DIR_TOO_MANY_OPEN_FILES"
  /** The probe exceeded its deadline; we learned nothing about writability. */
  | "DIR_PROBE_TIMED_OUT"
  /** Every attempted probe name was already taken — the directory is not behaving normally. */
  | "DIR_PROBE_NAME_COLLISION"
  /** The path resolves outside the project root (typically a symlinked volume). */
  | "DIR_OUTSIDE_PROJECT"
  /** QAT created a probe file and could not remove it. Reported so the user can delete it. */
  | "DIR_PROBE_LEFTOVER"
  /** Writability was deliberately not tested by policy, so no claim is made. */
  | "DIR_UNVERIFIED";

/** Outcome of the check, independent of how severe it is. */
export type DirectoryStatus = "pass" | "fail" | "indeterminate";

/** Approved severity ladder. Severity is decided by the classifier, never by the reason alone. */
export type DirectorySeverity = "information" | "warning" | "error";

/* -------------------------------------------------------------------------- */
/* Observed facts                                                              */
/* -------------------------------------------------------------------------- */

/** What the path turned out to be, when that could be determined at all. */
export type DirectoryKind =
  "missing" | "directory" | "file" | "symlink" | "unreadable";

/** What a verdict can be built from: links are resolved during inspection. */
export type ResolvedDirectoryKind = Exclude<DirectoryKind, "symlink">;

/** State of the nearest existing ancestor, which is what decides "creatable". */
export type ParentStatus =
  "exists-writable" | "exists-not-writable" | "missing" | "is-file" | "unknown";

/**
 * Writability evidence.
 *
 * `outcome` mirrors the probe result rather than restating it, so a new probe
 * outcome forces every consumer to handle it. `attempts > 1` is meaningful: it
 * means the first names were taken, which is itself a signal worth surfacing.
 */
export interface ProbeEvidence {
  readonly outcome:
    "writable" | "not-writable" | "left-behind" | "name-collision" | "skipped";
  /** errno for `not-writable`, or the cause for a skipped probe. */
  readonly errno?: string;
  readonly attempts?: number;
}

/**
 * Everything the classifier is allowed to reason about.
 *
 * Frozen and complete: the classifier performs no I/O, so anything not present
 * here cannot influence the verdict. `displayPath` is project-relative for
 * output; `resolvedPath` is absolute for the filesystem calls that already
 * happened. `realPath` is only populated when it differs, which is the case a
 * reviewer actually needs to see.
 */
export interface DirectoryEvidence {
  readonly target: DirectoryTarget;
  /** Configured value, as written by the user (e.g. "./reports"). */
  readonly configuredPath: string;
  /** Absolute, normalised path after resolution against the project root. */
  readonly resolvedPath: string;
  /** Project-relative form used in messages and evidence; never an absolute home path. */
  readonly displayPath: string;
  /** Populated only when the path traverses a symlink to somewhere else. */
  readonly realPath?: string;
  readonly kind: ResolvedDirectoryKind;
  readonly parent: ParentStatus;
  readonly probe: ProbeEvidence;
  /** Non-empty only when the probe could not remove a file it created. */
  readonly leftovers?: readonly ProbeLeftover[];
}

/* -------------------------------------------------------------------------- */
/* Verdict                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * A single, self-contained answer about one directory.
 *
 * `required` is echoed from the request so that a stored verdict explains its
 * own severity: the same failing filesystem is an Error for a run that promised
 * reports and a Warning for a doctor invocation that only asked about it.
 */
export interface DirectoryVerdict {
  readonly target: DirectoryTarget;
  readonly reason: DirectoryReason;
  readonly status: DirectoryStatus;
  readonly severity: DirectorySeverity;
  readonly required: boolean;
  readonly evidence: DirectoryEvidence;
}

/* -------------------------------------------------------------------------- */
/* Requests and dependencies                                                   */
/* -------------------------------------------------------------------------- */

/**
 * What the caller asks for.
 *
 * `required` belongs to the request, not to the policy: necessity is a property
 * of the operation being guarded (`qat run` needs report output; `qat doctor`
 * does not), and only the caller knows which one it is running.
 */
export interface DirectoryRequest {
  readonly target: DirectoryTarget;
  readonly projectRoot: string;
  readonly configuredPath: string;
  readonly required: boolean;
  /** Set false to forbid the write probe, e.g. on a packaged read-only artefact. */
  readonly verifyWrite?: boolean;
}

/**
 * The filesystem surface directory inspection needs.
 *
 * Deliberately tiny: stat-without-following, symlink resolution, and a
 * readability/listability check. Anything larger would turn this into a second
 * filesystem abstraction, and the shared one already exists.
 */
export interface DirectoryFileSystemPort {
  readonly statNoFollow: (
    path: string,
  ) => Promise<{ kind: DirectoryKind; isDirectory: boolean }>;
  /** Symlink target resolution; returns the input unchanged when there is no link. */
  readonly realPath: (path: string) => Promise<string>;
  /** True when the directory can be listed; false for EACCES and friends. */
  readonly canList: (path: string) => Promise<boolean>;
}

/** Writability proof, kept as a port so the inspection is testable without a disk. */
export interface DirectoryWriteProbePort {
  readonly probe: (
    directory: string,
    options?: { readonly timeoutMs?: number },
  ) => Promise<
    | { readonly outcome: "writable"; readonly attempts: number }
    | {
        readonly outcome: "not-writable";
        readonly errno: string;
        readonly attempts: number;
      }
    | {
        readonly outcome: "left-behind";
        readonly path: string;
        readonly reason: string;
      }
    | { readonly outcome: "name-collision"; readonly attempts: number }
  >;
}

/** Everything `inspectDirectory` is allowed to touch. */
export interface DirectoryInspectionDependencies {
  readonly fileSystem: DirectoryFileSystemPort;
  readonly probe: DirectoryWriteProbePort;
}
