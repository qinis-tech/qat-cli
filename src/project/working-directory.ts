/**
 * Which directory a command is working on, and why.
 *
 * Three possible answers to one question: a directory named as an argument, a directory named by the
 * global option, or the directory the process happens to be in. Resolving that in one place is what
 * stops two commands disagreeing about which project they are describing.
 *
 * ## Not recursive
 *
 * This resolves one directory, checks it, and stops. Looking upwards is discovery's decision, and it
 * only does so when asked — an unbounded search from a command started in the wrong place is how a tool
 * ends up reporting on a project nobody knew it was inside.
 *
 * ## One table per origin
 *
 * Everything a message needs to say about an origin — how to name it, what to advise when it is not a
 * directory — lives in `SOURCES`. Two switches over the same enum is how a fourth source ends up named by
 * one and advised about by another, and the message that results is worse than no message at all.
 */
import {
  WorkingDirectorySource,
  type ResolvedWorkingDirectory,
  type WorkingDirectoryCandidates,
} from "../core/application/ports.js";
import { ErrorCode, InvalidArgumentError } from "../core/errors/index.js";
import {
  isDirectory,
  normalizeAbsolutePath,
  resolveAgainst,
} from "../core/filesystem/index.js";

/** What a message says about one origin. */
interface SourceWording {
  /** How to name the input the user gave, in a sentence that starts with it. */
  readonly describe: string;
  /** What to do when the named directory does not exist. */
  readonly notADirectory: string;
}

/**
 * The wording for every origin, keyed by the enum.
 *
 * A `Record` over the union, so a fourth source fails to compile here rather than falling through to a
 * `default` that says something generically true and specifically useless.
 */
const SOURCES: Readonly<Record<WorkingDirectorySource, SourceWording>> =
  Object.freeze({
    [WorkingDirectorySource.Argument]: {
      describe: "The directory named as an argument",
      notADirectory:
        "Pass a directory that exists, or omit it to use the working directory.",
    },
    [WorkingDirectorySource.Option]: {
      describe: "The directory named by --cwd",
      notADirectory:
        "Pass a directory that exists, or omit it to use the working directory.",
    },
    [WorkingDirectorySource.Process]: {
      describe: "The working directory",
      notADirectory:
        "Run the command from a directory that exists, or pass --cwd with one.",
    },
  });

/**
 * The remedy for a value that is present but names nothing.
 *
 * Shared across origins because the fix is identical for all of them: supply something, or supply
 * nothing. The per-origin remedy in `SOURCES` answers a different question — "this path is not a
 * directory" — and reusing it here would advise a user to pass a directory they already passed.
 */
const BLANK_REMEDY =
  "Pass a directory, or omit the value entirely to use the working directory.";

/**
 * @param candidates The two values a command may have been given.
 * @param processDirectory Where relative paths resolve from, and the answer when neither value was
 *   supplied. Defaults to the process working directory; passed explicitly in tests so that a test never
 *   has to change the process to arrange its own input.
 */
export async function resolveWorkingDirectory(
  candidates: WorkingDirectoryCandidates = {},
  processDirectory: string = process.cwd(),
): Promise<ResolvedWorkingDirectory> {
  const base = normalizeAbsolutePath(processDirectory);
  const chosen = pickCandidate(candidates);

  // Resolved once, because it decides the message, the context field and the returned value. Computing
  // it inline in each place is how the three start to disagree.
  const source = chosen?.source ?? WorkingDirectorySource.Process;
  const wording = SOURCES[source];

  const directory =
    chosen === undefined
      ? base
      : resolveAgainst(base, assertUsable(chosen.value, source));

  if (!(await isDirectory(directory))) {
    const supplied = chosen?.value ?? base;

    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `${wording.describe} (${supplied}) is not a directory.`,
      {
        context: {
          source,
          supplied,
          // Only when it says something the `supplied` field does not. A relative path resolves to a
          // different absolute one and the pair is worth reading; the process directory resolves to
          // itself, and two identical fields in one context object invite a comparison that has no
          // difference to find.
          ...(directory === supplied ? {} : { resolved: directory }),
        },
        remediation: wording.notADirectory,
      },
    );
  }

  return { directory, source };
}

/** Precedence: an argument, then the option, then the process. */
function pickCandidate(
  candidates: WorkingDirectoryCandidates,
):
  | { readonly value: string; readonly source: WorkingDirectorySource }
  | undefined {
  if (candidates.argument !== undefined) {
    return {
      value: candidates.argument,
      source: WorkingDirectorySource.Argument,
    };
  }

  if (candidates.option !== undefined) {
    return { value: candidates.option, source: WorkingDirectorySource.Option };
  }

  return undefined;
}

/**
 * Rejects a value that could never name a directory.
 *
 * Checked here rather than inside path resolution because the message should say which input was wrong —
 * "the directory named by --cwd is empty" is actionable, and "path is empty" is not.
 *
 * Note what is *not* done: the value is not trimmed. A leading or trailing space is part of a POSIX
 * filename, so silently trimming would resolve to a different directory from the one the user named —
 * the failure this whole function exists to prevent. Blank input is rejected instead, which is the one
 * case where trimming would have been the helpful guess and is therefore reported rather than performed.
 */
function assertUsable(value: string, source: WorkingDirectorySource): string {
  const wording = SOURCES[source];

  if (value.includes("\0")) {
    // The value is deliberately not echoed: printing a control character into a terminal can move the
    // cursor, and the reader needs the advice rather than the offending bytes.
    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `${wording.describe} contains a null byte.`,
      {
        context: { source },
        remediation: "Remove the null byte from the value.",
      },
    );
  }

  if (value.trim().length === 0) {
    // "Empty" is a special case of this and saying only "empty" about a value of three spaces sends the
    // reader looking for a value they did not type.
    throw new InvalidArgumentError(
      ErrorCode.invalidArgument,
      `${wording.describe} is empty or contains only whitespace.`,
      {
        context: { source },
        remediation: BLANK_REMEDY,
      },
    );
  }

  return value.trim();
}
