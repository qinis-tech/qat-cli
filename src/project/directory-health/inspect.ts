/**
 * inspect.ts
 *
 * Gathers the filesystem facts a directory verdict is built from.
 *
 * This is the only module in `directory-health` that touches the disk, and it is
 * deliberately dumb: it observes, records, and returns. It does not decide
 * severity, choose wording, or know what a diagnostic finding looks like — that
 * is `classify.ts` and the rules. Keeping observation separate from judgement is
 * what lets the interesting cases (read-only mount, quota, a file where a
 * directory should be, a probe we could not remove) be tested from fixtures
 * instead of from a broken machine.
 *
 * Three behaviours worth stating explicitly, because they are the ones that get
 * quietly changed later:
 *
 *   1. Nothing here throws for an expected condition. A missing directory, an
 *      unreadable parent and a failed probe are all *observations*. A diagnostic
 *      that throws cannot report.
 *   2. Writability is proven, not predicted. Permission bits are recorded only
 *      as context; the probe result is the fact.
 *   3. "Cannot create it" is answered by probing the nearest existing ancestor,
 *      never by creating the directory. Creating directories is execution's job.
 */

import { dirname, relative, resolve, sep } from "node:path";

import { isMissingPathError } from "../../core/filesystem/errors.js";
import type {
  ProbeLeftover,
  ProbeLeftoverReason,
} from "../../core/filesystem/probe-ledger.js";

import type {
  DirectoryEvidence,
  DirectoryFileSystemPort,
  DirectoryInspectionDependencies,
  DirectoryKind,
  DirectoryRequest,
  ParentStatus,
  ProbeEvidence,
  ResolvedDirectoryKind,
} from "./contracts.js";

/** Guards against pathological paths; deeper nesting is not a real project. */
const MAX_ANCESTOR_DEPTH = 64;

/**
 * Observes one configured output directory.
 *
 * Resolution rules, in order:
 *   • the configured value is resolved against the project root, never the
 *     process working directory, so the same configuration means the same place
 *     regardless of where the command was invoked from;
 *   • symlinks are resolved to their target and recorded, because "writes land
 *     somewhere else" is a fact the user needs to see;
 *   • a missing path triggers an ancestor walk, and the nearest existing
 *     ancestor is probed to answer "could this be created?".
 */
export async function inspectDirectory(
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<DirectoryEvidence> {
  const resolvedPath = resolve(request.projectRoot, request.configuredPath);

  const base = {
    target: request.target,
    configuredPath: request.configuredPath,
    resolvedPath,
    displayPath: toDisplayPath(request.projectRoot, resolvedPath),
  };

  const observed = await observe(resolvedPath, request, deps);

  // Optional fields are omitted rather than set to `undefined`, so two runs over
  // the same directory serialise to identical evidence. That matters because this
  // evidence is compared byte-for-byte in tests and stored in diagnostic reports.
  return Object.freeze({
    ...base,
    kind: observed.kind,
    parent: observed.parent,
    probe: observed.probe,
    ...(observed.realPath === undefined ? {} : { realPath: observed.realPath }),
    ...(observed.leftovers === undefined
      ? {}
      : { leftovers: Object.freeze(observed.leftovers) }),
  });
}

/* -------------------------------------------------------------------------- */
/* Observation                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * A finished observation is never a symlink.
 *
 * Links are resolved before evidence exists, so every field below describes the
 * place writes will actually land — which is exactly what `ResolvedDirectoryKind`
 * encodes, and why a verdict can never be asked to explain a link nobody followed.
 */
interface Observation {
  readonly kind: ResolvedDirectoryKind;
  readonly parent: ParentStatus;
  readonly probe: ProbeEvidence;
  readonly realPath?: string;
  readonly leftovers?: readonly ProbeLeftover[];
}

/**
 * Determines what is at the path, then what can be done about it.
 *
 * Written as a switch rather than a chain of `if`s followed by a tail call: the
 * `'symlink'` case is visibly *resolved into something else*, which is what keeps
 * the returned type free of a member a verdict cannot describe — and what makes a
 * future observation kind a compile error instead of a silent fallthrough.
 *
 * Order matters and mirrors how a user fixes things: does it exist → is it a
 * directory → can we see inside it → can we write to it.
 */
async function observe(
  resolvedPath: string,
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<Observation> {
  const stat = await safeStat(resolvedPath, deps.fileSystem);

  if (stat === undefined) {
    // Could not inspect at all (EACCES on the path itself, ELOOP, ENOTDIR).
    return {
      kind: "unreadable",
      parent: "unknown",
      probe: skipped("unreadable-path"),
    };
  }

  switch (stat.kind) {
    case "missing":
      return observeMissing(resolvedPath, request, deps);

    case "file":
      // A regular file in the configured position is a configuration problem, not
      // a permission problem, and no probe can change that. `parent` is left
      // unknown on purpose: the file says nothing about whether its parent is
      // writable, and guessing there would be a claim the classifier could act on.
      return {
        kind: "file",
        parent: "unknown",
        probe: skipped("path-is-a-file"),
      };

    case "symlink":
      return observeSymlink(resolvedPath, request, deps);

    case "directory":
      return observeDirectory(resolvedPath, request, deps);

    case "unreadable":
      return {
        kind: "unreadable",
        parent: "unknown",
        probe: skipped("unreadable-path"),
      };
  }
}

/**
 * A directory exists: decide whether it is inspectable and whether it is writable.
 *
 * The kind is a literal, not a parameter: this function's entire purpose is "we
 * are looking at a directory", and accepting a kind would let a caller push a raw
 * observation back into a resolved one.
 *
 * A directory we can stat but cannot list is reported as `unreadable` rather than
 * as a working directory with a missing probe. QAT will need to enumerate output
 * later, and "I can create files here but cannot see what is here" is not a
 * healthy output location.
 */
async function observeDirectory(
  path: string,
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<Observation> {
  const listable = await deps.fileSystem.canList(path).catch(() => false);

  if (!listable) {
    return {
      kind: "unreadable",
      parent: "unknown",
      probe: skipped("directory-not-listable"),
    };
  }

  const probe = await probeWritable(path, request, deps);

  return {
    kind: "directory",
    parent: "exists-writable",
    probe: probe.evidence,
    ...maybeLeftovers(probe.leftovers),
  };
}

/**
 * The path is a symlink: resolve it, then describe the target.
 *
 * The resolved target is recorded so the verdict can say where writes will
 * actually land. A link that points outside the project is not automatically
 * wrong — CI volumes and shared output directories are legitimate — but it is a
 * fact worth surfacing, and the classifier decides how loudly.
 *
 * Every branch returns a resolved kind: `'directory'`, `'file'`, `'missing'` for a
 * dangling link, or `'unreadable'` when resolution itself is refused.
 */
async function observeSymlink(
  path: string,
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<Observation> {
  const realPath = await deps.fileSystem.realPath(path).catch(() => undefined);

  // A link with no target: the resolver refused, or answered "this is not a link" — which, for a symlink,
  // is the same thing.
  if (realPath === undefined || realPath === path) {
    return {
      kind: "missing",
      parent: "unknown",
      probe: skipped("broken-symlink"),
    };
  }

  const target = await safeStat(realPath, deps.fileSystem);

  // `undefined` means the resolver could not look at the target — EACCES on a parent, an I/O error, a link
  // loop — and that is a different fact from "the target is not there". Reporting `missing` here would tell a
  // user to create a directory that may already exist, which is the wrong instruction and the reason
  // `unreadable` is a distinct kind.
  if (target === undefined) {
    return {
      kind: "unreadable",
      realPath,
      parent: "unknown",
      probe: skipped("unreadable-path"),
    };
  }

  // The link is valid and the target is gone. Nothing can be written through it, and the fix is the same one
  // as for a path that was never there.
  if (target.kind === "missing") {
    return {
      kind: "missing",
      realPath,
      parent: "unknown",
      probe: skipped("broken-symlink"),
    };
  }

  if (target.kind === "file") {
    return {
      kind: "file",
      realPath,
      parent: "unknown",
      probe: skipped("path-is-a-file"),
    };
  }

  if (target.kind === "unreadable") {
    return {
      kind: "unreadable",
      realPath,
      parent: "unknown",
      probe: skipped("unreadable-path"),
    };
  }

  const listable = await deps.fileSystem.canList(realPath).catch(() => false);

  if (!listable) {
    return {
      kind: "unreadable",
      realPath,
      parent: "unknown",
      probe: skipped("directory-not-listable"),
    };
  }

  const probe = await probeWritable(realPath, request, deps);

  return {
    kind: "directory",
    realPath,
    parent: "exists-writable",
    probe: probe.evidence,
    ...maybeLeftovers(probe.leftovers),
  };
}

/**
 * The path does not exist.
 *
 * "Missing" is only a finding if it cannot be created, so we walk up to the
 * nearest existing ancestor and ask whether *that* is writable. For
 * `./reports/2025/run-1` this typically means probing `./reports`, or the project
 * root when nothing below it exists yet — a legitimate, bounded write in the
 * directory whose writability the answer depends on.
 */
async function observeMissing(
  path: string,
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<Observation> {
  const ancestor = await findNearestExistingAncestor(path, deps.fileSystem);

  if (ancestor.status === "is-file") {
    // A path segment is a regular file, so resolution fails before any write.
    return {
      kind: "missing",
      parent: "is-file",
      probe: skipped("ancestor-is-a-file"),
    };
  }

  if (ancestor.status === "unknown") {
    return {
      kind: "missing",
      parent: "unknown",
      probe: skipped("ancestor-unknown"),
    };
  }

  const probe = await probeWritable(ancestor.path, request, deps);

  // The probe ran against the ancestor, so its verdict describes the *parent's*
  // writability, not the missing directory's. That distinction is the whole point
  // of DIR_MISSING_CREATABLE versus DIR_MISSING_PARENT_UNWRITABLE.
  const parent: ParentStatus =
    probe.evidence.outcome === "writable"
      ? "exists-writable"
      : "exists-not-writable";

  return {
    kind: "missing",
    parent,
    probe: probe.evidence,
    ...maybeLeftovers(probe.leftovers),
  };
}

/* -------------------------------------------------------------------------- */
/* Probes                                                                      */
/* -------------------------------------------------------------------------- */

interface ProbeOutcome {
  readonly evidence: ProbeEvidence;
  readonly leftovers?: readonly ProbeLeftover[];
}

/**
 * Runs the write probe, or records that policy forbade it.
 *
 * A skipped probe is `indeterminate`, not a pass: we are entitled to say "not
 * verified", not "fine". The classifier enforces that; this function only reports
 * what happened.
 */
async function probeWritable(
  path: string,
  request: DirectoryRequest,
  deps: DirectoryInspectionDependencies,
): Promise<ProbeOutcome> {
  if (request.verifyWrite === false) {
    return {
      evidence: { outcome: "skipped", errno: "write-probe-disabled-by-policy" },
    };
  }

  const result = await deps.probe.probe(path);

  switch (result.outcome) {
    case "writable":
      return { evidence: { outcome: "writable", attempts: result.attempts } };

    case "not-writable":
      return {
        evidence: {
          outcome: "not-writable",
          errno: result.errno,
          attempts: result.attempts,
        },
      };

    case "name-collision":
      // Every attempted random name was taken. Nothing was written, so this is an
      // observation about the directory, not a permission failure.
      return {
        evidence: { outcome: "name-collision", attempts: result.attempts },
      };

    case "left-behind":
      return {
        evidence: { outcome: "left-behind", errno: result.reason },
        leftovers: [toLeftover(result.path, result.reason)],
      };
  }
}

/**
 * Adapts a probe's failure token into a reported leftover.
 *
 * The probe speaks in syscall terms; the diagnostic speaks in "what do I do about
 * it" terms. The original token is preserved in `errno` so nothing is lost for
 * whoever investigates.
 */
function toLeftover(path: string, reason: string): ProbeLeftover {
  const known: Record<string, ProbeLeftoverReason> = {
    "unlink-not-effective": "file-still-present",
    "file-still-present": "file-still-present",
    "probe-path-reused": "not-a-regular-file",
    "not-a-probe-file": "not-a-probe-file",
  };

  const mapped = known[reason];

  return {
    path,
    reason: mapped ?? "syscall-failed",
    ...(mapped === undefined ? { errno: reason } : {}),
  };
}

function skipped(reason: string): ProbeEvidence {
  return { outcome: "skipped", errno: reason };
}

/** Spread helper: an absent or empty leftover list must not appear in evidence. */
function maybeLeftovers(leftovers: readonly ProbeLeftover[] | undefined): {
  leftovers?: readonly ProbeLeftover[];
} {
  return leftovers === undefined || leftovers.length === 0 ? {} : { leftovers };
}

/* -------------------------------------------------------------------------- */
/* Filesystem helpers                                                          */
/* -------------------------------------------------------------------------- */

/** A raw observation may still be a symlink; `Observation` narrows afterwards. */
interface StatResult {
  readonly kind: DirectoryKind;
}

/**
 * `statNoFollow`, with "does not exist" and "cannot inspect" kept apart.
 *
 * `ENOENT` and `ENOTDIR` both mean absence — the second is "a path segment is a file", which is why nothing can
 * ever exist at the path we asked about. `isMissingPathError` is the shared rule for that pair, imported rather
 * than restated: a local `errno === "ENOENT"` check would be a second copy of a rule the error module already
 * owns, and the copy is what tells a user their path is *unreadable* when what they need to do is change a
 * segment of it.
 *
 * An `undefined` result always means "we could not look", never "it is not there".
 */
async function safeStat(
  path: string,
  fileSystem: DirectoryFileSystemPort,
): Promise<StatResult | undefined> {
  try {
    const stat = await fileSystem.statNoFollow(path);
    return { kind: stat.kind };
  } catch (error) {
    // Only the errno matters here; the classifier has no use for the message.
    return isMissingPathError(error) ? { kind: "missing" } : undefined;
  }
}

type AncestorResult =
  | { readonly status: "found"; readonly path: string }
  | { readonly status: "is-file" }
  | { readonly status: "unknown" };

/**
 * Walks up from `path` to the nearest existing entry.
 *
 * Iterative rather than recursive, and depth-capped: a filesystem that reports
 * ENOENT for everything, or a path built from a loop, must terminate rather than
 * exhaust the stack inside a diagnostic.
 */
async function findNearestExistingAncestor(
  path: string,
  fileSystem: DirectoryFileSystemPort,
): Promise<AncestorResult> {
  let current = dirname(path);

  for (let depth = 0; depth < MAX_ANCESTOR_DEPTH; depth += 1) {
    const stat = await safeStat(current, fileSystem);

    if (stat === undefined) return { status: "unknown" };
    if (stat.kind === "file") return { status: "is-file" };
    if (stat.kind !== "missing") return { status: "found", path: current };

    const parent = dirname(current);

    // Reached the filesystem root without finding anything: not something we can
    // reason about, so we decline to claim anything.
    if (parent === current) return { status: "unknown" };

    current = parent;
  }

  return { status: "unknown" };
}

/**
 * Project-relative, forward-slashed path for messages and evidence.
 *
 * Absolute paths are avoided on purpose: a diagnostic shared in an issue or a CI
 * log should not disclose somebody's home directory. `'.'` is used for the project
 * root itself, which reads better than an empty string.
 *
 * The one case that yields an absolute path is a target on a different Windows
 * drive, where no relative form exists; it is returned normalised rather than
 * hidden, and the classifier treats it accordingly.
 */
function toDisplayPath(projectRoot: string, resolvedPath: string): string {
  const rel = relative(projectRoot, resolvedPath);

  if (rel === "") return ".";

  return rel.split(sep).join("/");
}
