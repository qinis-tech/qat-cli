/**
 * Translation of operating-system failures into the application error model.
 *
 * Node reports filesystem failures as an `Error` with a `code` string — `ENOENT`, `EACCES`, `EDQUOT`. Those strings are
 * meaningful to a systems programmer and meaningless to the person running the command. This module is the single place
 * that converts one into the other, so that every filesystem failure in QAT arrives with a code, a category and, where one
 * exists, something to do about it.
 *
 * Translated errors keep the original as `cause`. The errno is also recorded in the context, because it is the first thing
 * anyone diagnosing a filesystem problem looks for.
 *
 * ## Three functions, and the order they are used in
 *
 * `isMissingPathError` answers whether a failure means "there is nothing at that path". `translateFilesystemError` converts
 * everything else. A caller that treats absence as an answer — detection, the configuration loader, the read-only file
 * inspector — checks the first and translates only what is left, which is what keeps "the file is not there" from arriving
 * as a failure.
 *
 * `translateUnlessMissing` is that pair, in that order, encoded once. It exists because the two-step stopped being a
 * description of what two callers happened to do and became a rule a third caller had to remember: three copies of "check
 * absence, then translate" is three chances to forget the first half and report a missing optional file as a filesystem
 * fault. The predicate stays exported for callers that need absence for something other than "do nothing" — a boolean
 * answer, a branch with its own message — because a helper that only knew how to return `undefined` would be a narrower
 * tool than the one this module is meant to be.
 *
 * ## Why the errno reader is exported
 *
 * `errorCodeOf` used to exist as three private three-line copies — in the write probe, in its cleanup ledger and in the
 * directory inspector — because each needed "which errno was this?" and none of them should throw a translated error to
 * find out. Three copies of an extractor is how the fourth copy ends up subtly different: one returning `undefined`, one
 * returning `"EUNKNOWN"`, one admitting neither. It lives here now, beside the only table that knows what the codes mean.
 *
 * ## Why the translation is a table and not a switch
 *
 * Two reasons, both structural rather than aesthetic. A table can be enumerated, which is what lets `TRANSLATED_ERRNOS`
 * exist and lets a caller that classifies errnos — the directory diagnostics, for one — assert that every code this module
 * explains has a classification rather than discovering the gap in a bug report. And shared outcomes are expressed by
 * shared values: `EACCES` and `EPERM` are one translation referenced twice, not two paragraphs that must be edited in step.
 *
 * ## Why every entry is an `InfrastructureCode`
 *
 * A filesystem failure is always an environment problem, never a defect in the project and never a user's typing mistake.
 * The error model states that once, by narrowing `FilesystemError`'s constructor to `InfrastructureCode`; this file states it
 * again by typing the table the same way. The alternative — typing the table as the full `ErrorCode` union — compiles
 * nowhere, which is the point: a table entry that drifted into a `QAT1xxx` configuration code would produce a message about
 * a directory carrying a code about a YAML field.
 *
 * ## The codes added for output diagnostics
 *
 * `EDQUOT`, `ENAMETOOLONG`, `ETIMEDOUT`, `EEXIST` and `ENOTSUP` are here because the directory diagnostics distinguish them
 * and a reader needs different instructions for each. A quota-exhausted container, a path longer than the filesystem
 * allows, a stalled network mount and a file already occupying a probe's name are four different mornings, and "permission
 * denied" would be wrong for all four.
 */
import { ErrorCode, type InfrastructureCode } from "../errors/codes.js";
import { FilesystemError } from "../errors/errors.js";

/**
 * Narrows an unknown value to something carrying a Node error code.
 *
 * A type predicate rather than a cast: casts inside `catch` blocks are how an assumption about the thrown value becomes a
 * second exception while handling the first.
 */
export function hasErrorCode(error: unknown): error is { code: string } {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  );
}

/**
 * The errno a value carries, or `undefined`.
 *
 * Deliberately not falling back to `"EUNKNOWN"`. A caller composing a message wants a stable non-empty token and can write
 * `?? "EUNKNOWN"` in one place; a caller deciding whether a failure is a timeout must be able to see "there was no code"
 * as distinct from "the code was EUNKNOWN", because those two lead to different sentences.
 */
export function errorCodeOf(error: unknown): string | undefined {
  return hasErrorCode(error) ? error.code : undefined;
}

/**
 * Whether a failure means there is nothing at the path.
 *
 * ## Two codes, not one
 *
 * `ENOENT` is the ordinary absence. `ENOTDIR` is a path whose parent segment is a file — `notes.txt/qat.config.json` — and
 * from a caller's side it is the same absence: there is nothing at that path, and there never could be.
 *
 * ## Why this is not a branch inside the translation
 *
 * The same errno means different things depending on the operation. A `stat` that returns `ENOTDIR` has found nothing,
 * which is an answer; a `writeFile` that returns it has been asked to create a file inside a file, which is a failure. Only
 * the caller knows which it was, so the predicate is separate and the caller decides — a translation that decided for
 * everybody would be wrong for half of them.
 *
 * ## Why not every "not found"-shaped code
 *
 * `ELOOP` is a symlink loop and `EACCES` is a directory that cannot be read; both can look like absence to a reader and
 * neither is. They are failures, and reporting them as "no configuration here" would send somebody to check the wrong
 * thing, which is the distinction the whole error model exists for.
 */
export function isMissingPathError(error: unknown): boolean {
  if (!hasErrorCode(error)) return false;

  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

/**
 * Translates a failure, or answers `undefined` when the failure was absence.
 *
 * The two-step the module's own header describes, encoded once. Callers use it like this:
 *
 * ```ts
 * const stats = await lstat(path).catch((error: unknown) => {
 *   const failure = translateUnlessMissing(error, "inspect", path);
 *   if (failure === undefined) return undefined;
 *   throw failure;
 * });
 * ```
 *
 * ## Read-shaped operations only, and the name says so
 *
 * `undefined` means "the caller's question has a legitimate empty answer". That is true for `stat`, `readFile` and
 * `realpath`; it is **not** true for a write, where `ENOTDIR` means the caller was asked to create a file inside a file.
 * Passing a write through this helper would convert a genuine failure into silence, which is the one outcome worse than a
 * confusing message.
 *
 * ## Why `undefined` rather than a sentinel error
 *
 * A sentinel would be a `FilesystemError` that every caller has to remember not to report, and forgetting would be
 * invisible: the type would be satisfied and the report would carry a finding for a file that is simply absent. `undefined`
 * cannot be reported by accident — the caller has to write the branch that produces an answer instead.
 */
export function translateUnlessMissing(
  error: unknown,
  operation: string,
  path: string,
): FilesystemError | undefined {
  return isMissingPathError(error)
    ? undefined
    : translateFilesystemError(error, operation, path);
}

/**
 * One errno, explained.
 *
 * `message` receives the operation and the path rather than closing over them, so the table stays a value that can be read
 * in one screen and a translation can be shared between codes without capturing anything.
 */
interface ErrnoTranslation {
  /**
   * An `InfrastructureCode`, not an `ErrorCode`.
   *
   * The narrowed type is the error model's own rule made checkable: a filesystem failure is an environment problem, so a
   * table entry cannot drift into a configuration, project or user-input code without the build failing here rather than in
   * a report six months later.
   */
  readonly code: InfrastructureCode;
  readonly message: (operation: string, path: string) => string;
  /** Omitted only where there is genuinely nothing honest to suggest. */
  readonly remediation?: string;
}

/* -------------------------------------------------------------------------- */
/* Translations shared between codes                                           */
/* -------------------------------------------------------------------------- */

/**
 * `EACCES` and `EPERM` are one outcome reported by two codes — one from the filesystem, one from the kernel refusing the
 * operation outright. A reader's next step is identical, so the sentence is one value referenced twice rather than two
 * paragraphs that must be kept in step.
 */
const PERMISSION_DENIED: ErrnoTranslation = {
  code: ErrorCode.filesystemFailure,
  message: (operation, path) =>
    `Permission denied: cannot ${operation} ${path}.`,
  remediation: "Check the permissions on the file and its parent directories.",
};

/**
 * "Another process is using it" is a *lock*, not a fault, and it is the one filesystem failure where waiting is the fix.
 * It keeps its own error code so a caller can recognise the category without matching on message text.
 */
const IN_USE: ErrnoTranslation = {
  code: ErrorCode.filesystemLocked,
  message: (operation, path) =>
    `Cannot ${operation} ${path}: another process is using it.`,
  remediation: "Close the program holding the file, then try again.",
};

/**
 * Descriptor exhaustion is a process-level limit rather than a filesystem one — the usual cause is a leaked handle rather
 * than a busy machine — so the remediation names both possibilities.
 */
const OUT_OF_DESCRIPTORS: ErrnoTranslation = {
  code: ErrorCode.filesystemFailure,
  message: (operation, path) =>
    `Cannot ${operation} ${path}: too many files are open.`,
  remediation: "Close other programs, or raise the open-file limit.",
};

/**
 * A filesystem that cannot perform the operation at all — a network mount without the feature, a FUSE layer that does not
 * implement it. Distinct from a refusal: no permission change will help.
 */
const UNSUPPORTED_OPERATION: ErrnoTranslation = {
  code: ErrorCode.filesystemFailure,
  message: (operation, path) =>
    `Cannot ${operation} ${path}: the filesystem does not support this operation.`,
  remediation:
    "Choose a location on a filesystem that supports it, or use a local directory for output.",
};

/* -------------------------------------------------------------------------- */
/* The table                                                                   */
/* -------------------------------------------------------------------------- */

const TRANSLATIONS = {
  ENOENT: {
    code: ErrorCode.filesystemFailure,
    message: (_operation, path) => `${path} does not exist.`,
    remediation:
      "Check the path, or run the command that creates it. QAT does not create parent directories implicitly.",
  },
  EACCES: PERMISSION_DENIED,
  EPERM: PERMISSION_DENIED,

  ENOSPC: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `No space left on the device while trying to ${operation} ${path}.`,
    remediation: "Free some space and run the command again.",
  },

  /**
   * A quota is not a full disk, and the fix is different: the filesystem may have terabytes free and this account may still
   * be over its allowance. Common in containers and on shared CI runners, and the usual symptom is a run that writes small
   * files successfully and then fails on the first report.
   */
  EDQUOT: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the disk quota for this account is exhausted.`,
    remediation:
      "Free some space, or raise the quota for this account. A container or CI runner usually states the limit in its own documentation.",
  },

  EROFS: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the filesystem is read-only.`,
    remediation: "Choose a writable location for output.",
  },

  EISDIR: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: it is a directory.`,
    remediation: "Choose a file path rather than a directory.",
  },

  ENOTDIR: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: part of the path is not a directory.`,
    remediation: "Check the path for a segment that is actually a file.",
  },

  ELOOP: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: too many levels of symbolic links.`,
    remediation: "Replace the symlink loop with a path that resolves.",
  },

  /**
   * A hardware or filesystem-level fault.
   *
   * Named separately because it is the one failure a reader cannot fix by correcting a path or a permission: the message has
   * to say that the storage is misbehaving, or the reader will spend an afternoon checking a file that is fine. It arises in
   * practice from removable media, a network mount that lost its server, and a failing disk.
   */
  EIO: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the storage reported an I/O error.`,
    remediation:
      "Check the drive or network mount holding the file, then run the command again.",
  },

  /**
   * The bounded-operation timeout. A filesystem call that never returns is almost always a network mount whose server has
   * gone away, so the remediation names that cause rather than suggesting the machine is slow.
   */
  ETIMEDOUT: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the operation did not complete in time.`,
    remediation:
      "Check that the filesystem is responsive — a stalled network mount is the usual cause — then run the command again.",
  },

  /**
   * `O_CREAT | O_EXCL` refused because the name is taken. QAT never overwrites an existing file, so this is a report rather
   * than something a retry loop can resolve; the caller decides whether a fresh name is appropriate.
   */
  EEXIST: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: a file already exists at that path.`,
    remediation:
      "QAT never overwrites an existing file. Choose a different name, or move the file that is already there.",
  },

  /**
   * Longer than the filesystem or platform allows. Worth its own translation because the remedy is a shorter *path*, not a
   * permission or a free-space fix, and because deep CI checkout directories make this more common than it sounds.
   */
  ENAMETOOLONG: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the path is longer than the filesystem allows.`,
    remediation:
      "Use a shorter output directory, or move the project to a shorter path.",
  },

  EBUSY: IN_USE,
  ETXTBSY: IN_USE,

  EMFILE: OUT_OF_DESCRIPTORS,
  ENFILE: OUT_OF_DESCRIPTORS,

  EXDEV: {
    code: ErrorCode.filesystemFailure,
    message: (operation, path) =>
      `Cannot ${operation} ${path}: the source and destination are on different filesystems.`,
  },

  ENOTSUP: UNSUPPORTED_OPERATION,
  EOPNOTSUPP: UNSUPPORTED_OPERATION,
} as const satisfies Record<string, ErrnoTranslation>;

/**
 * The errnos this module can explain, sorted.
 *
 * Derived from the table rather than listed again, so a caller that classifies errnos — the directory diagnostics map each
 * one to a reason of its own — can be held to covering exactly this set by a contract test. A second hand-written list would
 * be the first thing to fall behind the table, and the fall-behind would be silent: an unexplained errno still reaches a
 * user, as a message with no next step.
 */
export const TRANSLATED_ERRNOS: readonly string[] = Object.freeze(
  Object.keys(TRANSLATIONS).sort(),
);

/* -------------------------------------------------------------------------- */
/* Translation                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Looks an errno up without a value-side cast.
 *
 * `hasOwnProperty` rather than a bare index because `errno` is an arbitrary string from the operating system, and an
 * inherited key such as `toString` would otherwise be handed back as a translation. Only the key is asserted; the value
 * keeps the literal type the table declared, which is what the `satisfies` clause is checking.
 */
function lookupTranslation(errno: string): ErrnoTranslation | undefined {
  return Object.prototype.hasOwnProperty.call(TRANSLATIONS, errno)
    ? TRANSLATIONS[errno as keyof typeof TRANSLATIONS]
    : undefined;
}

/**
 * Converts anything caught during a filesystem operation into a `FilesystemError`.
 *
 * @param error Whatever was thrown.
 * @param operation What was being attempted, phrased to follow "Cannot …". Recorded in the context rather than interpolated
 *   into the message, so a message stays a single sentence while the operation remains searchable.
 * @param path The path the operation was about. Not the temporary path an implementation happened to use internally.
 */
export function translateFilesystemError(
  error: unknown,
  operation: string,
  path: string,
): FilesystemError {
  const errno = errorCodeOf(error);

  const base = {
    cause: error,
    context: { path, operation, ...(errno === undefined ? {} : { errno }) },
  };

  const translation =
    errno === undefined ? undefined : lookupTranslation(errno);

  if (translation === undefined) {
    // No remediation, because there is nothing honest to suggest for a code this module does not know. The errno is in
    // the context and in the message, which is what a reader needs to search for it — inventing advice for an unknown code
    // would be worse than admitting there is none.
    return new FilesystemError(
      ErrorCode.filesystemFailure,
      errno === undefined
        ? `Cannot ${operation} ${path}.`
        : `Cannot ${operation} ${path} (${errno}).`,
      base,
    );
  }

  return new FilesystemError(
    translation.code,
    translation.message(operation, path),
    translation.remediation === undefined
      ? base
      : { ...base, remediation: translation.remediation },
  );
}
