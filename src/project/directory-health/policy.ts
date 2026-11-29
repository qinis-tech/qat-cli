/**
 * policy.ts
 *
 * The decisions a directory check makes *before* it touches anything: which
 * directories are checked, where their values come from, what they default to,
 * and whether their absence should block the requested operation.
 *
 * Kept as data plus one pure function, for the same reason the errno table lives
 * in one place: policy that is scattered across `if` statements cannot be
 * reviewed, and policy that lives in two places will eventually disagree with
 * itself. The canonical example is the fallback paths — the configuration
 * resolver already applies defaults for omitted fields, so the values here must
 * match it exactly, and a contract test asserts that rather than trusting review.
 *
 * What deliberately does not live here:
 *   • the probe's size limit and file-name shape — they belong to the probe, and
 *     this module only reuses its timeout so the number exists once;
 *   • severities — those are `classify.ts`, decided from evidence and requirement;
 *   • any filesystem access — this module is pure and instant.
 */

import { DEFAULT_PROBE_TIMEOUT_MS } from "../../core/filesystem/write-probe.js";

import {
  DIRECTORY_TARGETS,
  type DirectoryRequest,
  type DirectoryTarget,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Operations                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The operations whose needs decide whether a directory is blocking.
 *
 * Necessity is a property of what the user asked for, not of the directory: a run
 * that promised reports cannot proceed without a report directory, while a doctor
 * invocation merely reporting on one can warn and continue.
 */
export type DirectoryOperation = "run" | "doctor";

/* -------------------------------------------------------------------------- */
/* Per-target policy                                                           */
/* -------------------------------------------------------------------------- */

export interface DirectoryTargetPolicy {
  readonly target: DirectoryTarget;
  /** Dotted configuration field that supplies the directory, for guidance text. */
  readonly configField: string;
  /**
   * Value used when the field is omitted.
   *
   * Must match the configuration defaults exactly; asserted by a contract test.
   * Duplicating this value is unavoidable (this module is pure and cannot import
   * the resolver's applied result), so the duplication is made explicit and
   * guarded rather than left to memory.
   */
  readonly defaultPath: string;
  /** Human label used in findings and documentation. */
  readonly label: string;
  /** Operations for which this directory is required rather than advisory. */
  readonly requiredFor: readonly DirectoryOperation[];
}

/**
 * One row per target, exhaustive by type.
 *
 * `satisfies Record<DirectoryTarget, …>` means adding a third output directory
 * will not compile until somebody decides its field, its default and its
 * necessity — rather than silently producing a check with no policy behind it.
 */
export const DIRECTORY_POLICY = {
  reports: {
    target: "reports",
    configField: "reports.directory",
    defaultPath: "./reports",
    label: "Report",
    // A run exists to produce reports; without a writable directory the run has
    // nowhere to put the thing the user asked for.
    requiredFor: ["run"],
  },
  evidence: {
    target: "evidence",
    configField: "evidence.directory",
    defaultPath: "./evidence",
    label: "Evidence",
    // Evidence capture is part of a run, but it is the part most often turned
    // off; `resolveDirectoryRequests` narrows this further when collection is
    // explicitly disabled.
    requiredFor: ["run"],
  },
} as const satisfies Record<DirectoryTarget, DirectoryTargetPolicy>;

/* -------------------------------------------------------------------------- */
/* Probe policy                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Whether the doctor may prove writability by writing at all.
 *
 * The probe is the only write this framework performs during a diagnostic, and it
 * is enabled by default because every cheap alternative (mode bits, `access()`)
 * reports confidently wrong answers on exactly the filesystems where the answer
 * matters. Callers that must not write — a packaged read-only validation run, or
 * a hardened CI check — pass `verifyWrite: false` and receive `indeterminate`
 * rather than a fabricated pass.
 */
export const PROBE_POLICY = Object.freeze({
  enabledByDefault: true,
  /** Reused from the probe so the timeout is defined in exactly one place. */
  timeoutMs: DEFAULT_PROBE_TIMEOUT_MS,
});

/* -------------------------------------------------------------------------- */
/* Configuration view                                                          */
/* -------------------------------------------------------------------------- */

/**
 * The slice of resolved QAT configuration this module reads.
 *
 * Declared structurally rather than imported from the configuration domain: the
 * check needs two optional strings, and coupling it to the full resolved
 * configuration type would make every future configuration change ripple into a
 * filesystem diagnostic. Structural typing keeps the dependency one-way and the
 * tests trivial.
 */
export interface DirectoryConfiguration {
  readonly reports?: { readonly directory?: string };
  readonly evidence?: {
    readonly directory?: string;
    readonly enabled?: boolean;
  };
}

/* -------------------------------------------------------------------------- */
/* Request resolution                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Builds the inspection requests for one invocation.
 *
 * Pure and total: every target always yields a request, because "the user did not
 * configure a report directory" is still a directory question (the default path is
 * used), not an absence of work. Skipping a target silently is how an output
 * directory ends up unverified until a run fails.
 *
 * `required` is computed from the operation and the target policy rather than
 * passed in per target: that keeps the caller from having to remember which
 * directory matters for which command, which is precisely the kind of knowledge
 * that rots.
 */
export function resolveDirectoryRequests(
  configuration: DirectoryConfiguration,
  context: {
    readonly projectRoot: string;
    readonly operation: DirectoryOperation;
    /** Explicit override; defaults to `PROBE_POLICY.enabledByDefault`. */
    readonly verifyWrite?: boolean;
  },
): readonly DirectoryRequest[] {
  const verifyWrite = context.verifyWrite ?? PROBE_POLICY.enabledByDefault;

  return Object.freeze(
    DIRECTORY_TARGETS.map((target): DirectoryRequest => {
      const policy = DIRECTORY_POLICY[target];

      return Object.freeze({
        target,
        projectRoot: context.projectRoot,
        configuredPath: configuredPathFor(configuration, target, policy),
        required: isRequired(target, policy, context.operation, configuration),
        verifyWrite,
      });
    }),
  );
}

/**
 * The configured directory, or the documented default.
 *
 * A blank value is treated as omitted rather than as a path. `''` would resolve to
 * the project root, which is technically a directory, writable, and completely
 * wrong as an output location — the schema is expected to reject it first, and
 * this fallback exists only so a defensive path cannot silently aim reports at the
 * repository root.
 */
function configuredPathFor(
  configuration: DirectoryConfiguration,
  target: DirectoryTarget,
  policy: DirectoryTargetPolicy,
): string {
  const configured =
    target === "reports"
      ? configuration.reports?.directory
      : configuration.evidence?.directory;

  const trimmed = configured?.trim() ?? "";

  return trimmed === "" ? policy.defaultPath : trimmed;
}

/**
 * Whether this directory blocks the requested operation.
 *
 * Reports are required for a run. Evidence is required for a run *unless* the
 * project has explicitly disabled collection — a directory nobody will write to
 * should never fail a run, and the catalogue's "Warning or Error depending on
 * requirement" exists precisely to allow that distinction.
 *
 * The doctor never requires either: it answers questions, it does not produce
 * output, so its findings are advisory by construction.
 */
function isRequired(
  target: DirectoryTarget,
  policy: DirectoryTargetPolicy,
  operation: DirectoryOperation,
  configuration: DirectoryConfiguration,
): boolean {
  if (!policy.requiredFor.includes(operation)) return false;

  if (target === "evidence" && configuration.evidence?.enabled === false)
    return false;

  return true;
}
