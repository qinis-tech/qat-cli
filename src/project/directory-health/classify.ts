/**
 * classify.ts
 *
 * Turns observed directory facts into a verdict.
 *
 * Pure by construction: no filesystem, no clock, no environment. Everything the
 * decision needs is already in `DirectoryEvidence`, which means every branch
 * below can be exercised from a fixture object rather than from a machine whose
 * disk happens to be full.
 *
 * Two ideas are encoded as tables rather than as `if` chains, because both are
 * policy that other people will want to review and change:
 *
 *   1. which errno means what — EACCES, EROFS, ENOSPC and EDQUOT are four
 *      different problems with four different fixes, and collapsing them into
 *      "permission denied" tells someone to ask for access when their disk is
 *      full;
 *   2. how severe each reason is — expressed exhaustively against the
 *      `DirectoryReason` union, so adding a new reason without deciding its
 *      severity is a compile error rather than a default that nobody chose.
 *
 * Severity note (worth a review comment if you disagree): *structural*
 * impossibilities are always Error, regardless of whether the directory was
 * required. A configured path that is a regular file, or whose parent is a
 * regular file, cannot work for any invocation — calling that a Warning because
 * "nothing needed reports this time" would be technically true and practically
 * useless. The catalogue's requirement-dependent severity is applied to
 * *environmental* capability failures, where a doctor-only invocation genuinely
 * is informational.
 */

import type {
  DirectoryEvidence,
  DirectoryReason,
  DirectorySeverity,
  DirectoryStatus,
  DirectoryVerdict,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Public entry point                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Produces the verdict for one inspected directory.
 *
 * `required` comes from the caller and is echoed into the verdict, so a stored
 * verdict explains its own severity later: the same failing filesystem is an
 * Error for a run that promised reports and a Warning for an invocation that only
 * asked whether reports *would* be possible.
 */
export function classifyDirectory(
  evidence: DirectoryEvidence,
  options: { readonly required: boolean },
): DirectoryVerdict {
  const reason = decideReason(evidence);
  const policy = REASON_POLICY[reason];

  return Object.freeze({
    target: evidence.target,
    reason,
    status: policy.status,
    severity: resolveSeverity(policy.severity, options.required),
    required: options.required,
    evidence,
  });
}

/**
 * True when the verdict should stop the requested operation.
 *
 * Rules ask this instead of inspecting `status` and `severity` separately, so the
 * definition of "blocking" lives in one place if it ever needs to change (for
 * example when a strict mode promotes warnings).
 */
export function isBlocking(verdict: DirectoryVerdict): boolean {
  return verdict.status === "fail" && verdict.severity === "error";
}

/* -------------------------------------------------------------------------- */
/* Severity policy                                                             */
/* -------------------------------------------------------------------------- */

type SeverityRule =
  "information" | "warning" | "error-always" | "error-when-required";

/**
 * One row per reason, exhaustive by type.
 *
 * `satisfies Record<DirectoryReason, …>` is doing real work here: a new reason
 * added to the union will not compile until somebody decides how severe it is,
 * and a reviewer can read the whole severity policy in one screen.
 */
const REASON_POLICY = {
  /** Healthy and proven writable. */
  DIR_OK: { status: "pass", severity: "information" },

  /** Not created yet, but the parent is writable — a run will create it. */
  DIR_MISSING_CREATABLE: { status: "pass", severity: "information" },

  /** Cannot be created: the nearest existing ancestor refused a write. */
  DIR_MISSING_PARENT_UNWRITABLE: {
    status: "fail",
    severity: "error-when-required",
  },

  /** A regular file occupies the configured path. No invocation can succeed. */
  DIR_PATH_IS_FILE: { status: "fail", severity: "error-always" },

  /** A path segment is a regular file, so resolution fails before any write. */
  DIR_PARENT_IS_FILE: { status: "fail", severity: "error-always" },

  /** Exists but cannot be inspected; usability is unknown, not proven bad. */
  DIR_NOT_READABLE: { status: "fail", severity: "error-always" },

  /** Mode, ACL, ownership or capability refused the probe write. */
  DIR_NOT_WRITABLE: { status: "fail", severity: "error-when-required" },

  /** Read-only mount: no permission change will help. */
  DIR_READ_ONLY_FILESYSTEM: { status: "fail", severity: "error-when-required" },

  /** ENOSPC — the filesystem has no room for even a 64-byte file. */
  DIR_NO_SPACE: { status: "fail", severity: "error-when-required" },

  /** EDQUOT — the user or project quota is exhausted. */
  DIR_QUOTA_EXCEEDED: { status: "fail", severity: "error-when-required" },

  /** EMFILE/ENFILE — the process is out of descriptors, not out of access. */
  DIR_TOO_MANY_OPEN_FILES: { status: "fail", severity: "error-when-required" },

  /** The probe exceeded its deadline: we learned nothing, so we claim nothing. */
  DIR_PROBE_TIMED_OUT: { status: "indeterminate", severity: "warning" },

  /** Every random probe name was already taken; the directory is misbehaving. */
  DIR_PROBE_NAME_COLLISION: { status: "fail", severity: "error-when-required" },

  /**
   * The path resolves outside the project. Legitimate for CI volumes and shared
   * output directories, so it warns even when required — but it is stated,
   * because writes landing somewhere unexpected is worth knowing.
   */
  DIR_OUTSIDE_PROJECT: { status: "pass", severity: "warning" },

  /**
   * QAT created a file it could not remove. Always Error: this is our debris in
   * somebody's repository, and it is unfair to make its visibility depend on
   * whether the current command happened to need the directory.
   */
  DIR_PROBE_LEFTOVER: { status: "fail", severity: "error-always" },

  /** Writability deliberately not tested, so no claim is made either way. */
  DIR_UNVERIFIED: { status: "indeterminate", severity: "warning" },
} as const satisfies Record<
  DirectoryReason,
  { status: DirectoryStatus; severity: SeverityRule }
>;

function resolveSeverity(
  rule: SeverityRule,
  required: boolean,
): DirectorySeverity {
  switch (rule) {
    case "information":
      return "information";
    case "warning":
      return "warning";
    case "error-always":
      return "error";
    case "error-when-required":
      return required ? "error" : "warning";
  }
}

/* -------------------------------------------------------------------------- */
/* Reason selection                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Chooses the single reason that best describes the situation.
 *
 * Deliberately returns exactly one reason. A verdict that names five problems
 * gives the user no first step; the evidence still carries everything observed,
 * so nothing is lost — it is simply not competing for attention.
 */
function decideReason(evidence: DirectoryEvidence): DirectoryReason {
  // Debris outranks everything. If we left a file behind, that is the fact the
  // user must act on, whatever else is true about the directory.
  if ((evidence.leftovers?.length ?? 0) > 0) return "DIR_PROBE_LEFTOVER";

  switch (evidence.kind) {
    case "unreadable":
      return "DIR_NOT_READABLE";

    case "file":
      // Probed nothing: no write can fix a configuration that points at a file.
      return "DIR_PATH_IS_FILE";

    case "missing":
      return decideMissing(evidence);

    case "directory":
      return decideDirectory(evidence);
  }
}

/**
 * The path does not exist — so the question is whether it *could*.
 *
 * The probe in this case ran against the nearest existing ancestor, which is why
 * a storage-wide failure (full disk, read-only mount) is reported as-is instead
 * of being flattened into "parent not writable": the user's fix is to free space,
 * not to change permissions.
 */
function decideMissing(evidence: DirectoryEvidence): DirectoryReason {
  if (evidence.parent === "is-file") return "DIR_PARENT_IS_FILE";

  // No probe ran: policy disabled it, or the ancestor could not be found. We are
  // not entitled to call this creatable, and certainly not to call it broken.
  if (evidence.probe.outcome === "skipped") return "DIR_UNVERIFIED";

  if (evidence.parent === "exists-writable") return "DIR_MISSING_CREATABLE";

  if (evidence.parent === "exists-not-writable") {
    const storageWide = reasonForErrno(evidence.probe.errno);
    const specific: readonly DirectoryReason[] = [
      "DIR_READ_ONLY_FILESYSTEM",
      "DIR_NO_SPACE",
      "DIR_QUOTA_EXCEEDED",
      "DIR_TOO_MANY_OPEN_FILES",
    ];

    return specific.includes(storageWide)
      ? storageWide
      : "DIR_MISSING_PARENT_UNWRITABLE";
  }

  // Parent state unknown: we declined to guess upstream, and we decline here too.
  return "DIR_UNVERIFIED";
}

/** The directory exists; the probe result is the verdict. */
function decideDirectory(evidence: DirectoryEvidence): DirectoryReason {
  switch (evidence.probe.outcome) {
    case "writable":
      // Healthy — unless writes will land outside the project, which is worth
      // saying once, quietly, while still reporting the directory as usable.
      return isOutsideProject(evidence) ? "DIR_OUTSIDE_PROJECT" : "DIR_OK";

    case "skipped":
      return "DIR_UNVERIFIED";

    case "name-collision":
      return "DIR_PROBE_NAME_COLLISION";

    case "left-behind":
      // Already handled by decideReason; kept for exhaustiveness so a future
      // change to the ordering cannot silently fall through to a pass.
      return "DIR_PROBE_LEFTOVER";

    case "not-writable":
      return reasonForErrno(evidence.probe.errno);
  }
}

/** True when the project-relative display path escapes the project root. */
function isOutsideProject(evidence: DirectoryEvidence): boolean {
  return (
    evidence.displayPath === ".." || evidence.displayPath.startsWith("../")
  );
}

/* -------------------------------------------------------------------------- */
/* errno vocabulary                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Maps a filesystem errno to a reason.
 *
 * This table is the single answer to platform-specific behaviour. Each entry
 * exists because it leads to a different instruction: free space, mount
 * read-write, raise a quota, raise a descriptor limit, change ownership.
 * Anything unrecognised degrades to `DIR_NOT_WRITABLE`, which is vague but never
 * wrong — it says "the write failed" without inventing a cause.
 */
const FS_ERRNO_REASONS = {
  EACCES: "DIR_NOT_WRITABLE",
  EPERM: "DIR_NOT_WRITABLE",
  EROFS: "DIR_READ_ONLY_FILESYSTEM",
  ENOSPC: "DIR_NO_SPACE",
  EDQUOT: "DIR_QUOTA_EXCEEDED",
  EMFILE: "DIR_TOO_MANY_OPEN_FILES",
  ENFILE: "DIR_TOO_MANY_OPEN_FILES",
  ENOTDIR: "DIR_PARENT_IS_FILE",
  EISDIR: "DIR_PATH_IS_FILE",
  ETIMEDOUT: "DIR_PROBE_TIMED_OUT",
  /** The directory vanished between inspection and probe: nothing was established. */
  ENOENT: "DIR_UNVERIFIED",
} as const satisfies Record<string, DirectoryReason>;

function reasonForErrno(errno: string | undefined): DirectoryReason {
  if (errno === undefined) return "DIR_NOT_WRITABLE";

  return (
    (FS_ERRNO_REASONS as Record<string, DirectoryReason>)[errno] ??
    "DIR_NOT_WRITABLE"
  );
}
