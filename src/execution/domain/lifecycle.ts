/**
 * Lifecycle shape and timing for one execution.
 *
 * Two clocks, on purpose.
 *
 *   - The wall clock answers "when?". It is what a human reads in a report, and it
 *     can step when the host synchronises time or resumes from suspend.
 *   - A monotonic clock answers "how long?". It cannot run backwards, so it is the
 *     only honest source of a duration.
 *
 * The lifecycle therefore carries wall-clock timestamps *and* a measured duration,
 * plus `durationSource` recording which clock actually produced the number. A report
 * never has to guess how trustworthy a duration is, and a run that never started is
 * never averaged in as a zero-second run.
 *
 * This module also holds the documented shape of every status. Keeping that table in
 * code rather than only in prose means the verifier, the documentation and the tests
 * all read the same source, so a status cannot quietly acquire a shape nobody wrote
 * down.
 *
 * ## Why the shapes look indirect
 *
 * `ExecutionStatus` has four members, which is right for what a user is told and for
 * deriving an exit code — but four members cannot express everything a record must
 * prove. `errored` covers both "never launched" and "launched and failed to produce a
 * verdict", and those two differ in whether a process existed at all.
 *
 * The shape therefore states what a status *requires* rather than what it *is*:
 * `requiresStarted` and `requiresExitCode` are tri-states, so a coarse status can
 * still pin down the facts the verifier needs. `false` means "this status does not
 * constrain it", which is a decision someone made and can be read here.
 *
 * Units live in field names (`durationMs`), not in branded types: this domain uses
 * plain aliases from `core/domain/primitives.ts` throughout, and one module adopting
 * nominal types would give the codebase a second dialect for the same facts.
 */
import { ExecutionStatus } from "../../core/domain/execution.js";
import type { IsoTimestamp } from "../../core/domain/primitives.js";
import { compareTimestamps } from "../../shared/utils/timestamp.js";

/* -------------------------------------------------------------------------- */
/* Duration provenance                                                         */
/* -------------------------------------------------------------------------- */

export const DURATION_SOURCES = [
  "monotonic",
  "wall-clock",
  "unavailable",
] as const;

/**
 * Where a duration came from.
 *
 * `monotonic` is measured, `wall-clock` is derived from two timestamps because no
 * measurement was available, and `unavailable` means no duration exists at all.
 */
export type DurationSource = (typeof DURATION_SOURCES)[number];

export function isDurationSource(value: unknown): value is DurationSource {
  return (
    typeof value === "string" &&
    (DURATION_SOURCES as readonly string[]).includes(value)
  );
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                   */
/* -------------------------------------------------------------------------- */

/** Raw timing as reported by the process adapter. Facts only; no judgement. */
export interface ExecutionLifecycleInput {
  /** Inherited from the execution request, so both contracts name the same instant. */
  readonly requestedAt: IsoTimestamp;
  readonly startedAt: IsoTimestamp | null;
  readonly completedAt: IsoTimestamp | null;
  /** Measured on a monotonic clock by the caller; `null` when it could not be read. */
  readonly durationMs: number | null;
}

export interface ExecutionLifecycle {
  readonly requestedAt: IsoTimestamp;
  readonly startedAt: IsoTimestamp | null;
  readonly completedAt: IsoTimestamp | null;
  /** Milliseconds. `null` means no duration exists, which is not the same as zero. */
  readonly durationMs: number | null;
  readonly durationSource: DurationSource;
}

/**
 * Builds the lifecycle block.
 *
 * Two rules, both about not laundering a defect into plausible data:
 *
 *   1. A supplied duration is recorded as given, including a negative one. A
 *      monotonic clock cannot run backwards, so a negative value is a fault in the
 *      caller; replacing it with a wall-clock estimate would hide the fault instead
 *      of letting the verifier report it.
 *   2. `completedAt` is clamped so it never precedes `startedAt`. If the host clock
 *      stepped backwards mid-run, the measured duration is still correct and the two
 *      timestamps must not contradict each other in a stored record.
 *
 * Total: never throws, and never invents a value it was not given.
 */
export function buildLifecycle(
  input: ExecutionLifecycleInput,
): ExecutionLifecycle {
  const { requestedAt, startedAt } = input;
  let { completedAt } = input;

  if (
    startedAt !== null &&
    completedAt !== null &&
    compareTimestamps(completedAt, startedAt) < 0
  ) {
    completedAt = startedAt;
  }

  // A measurement exists: trust it, even when it looks wrong, so the fault surfaces.
  if (input.durationMs !== null) {
    return Object.freeze({
      requestedAt,
      startedAt,
      completedAt,
      durationMs: input.durationMs,
      durationSource: "monotonic" as const,
    });
  }

  // No measurement, but both ends are known: derive one and label it honestly.
  if (startedAt !== null && completedAt !== null) {
    const derived = Math.max(0, compareTimestamps(completedAt, startedAt));
    return Object.freeze({
      requestedAt,
      startedAt,
      completedAt,
      durationMs: derived,
      durationSource: "wall-clock" as const,
    });
  }

  // Nothing to measure from: a run that never started has no duration at all.
  return Object.freeze({
    requestedAt,
    startedAt,
    completedAt,
    durationMs: null,
    durationSource: "unavailable" as const,
  });
}

/**
 * True when a duration is meaningful enough to aggregate.
 *
 * Reporting uses this before computing a mean or a percentile; without it, runs that
 * never started would be counted as instantaneous successes.
 */
export function hasMeasuredDuration(lifecycle: ExecutionLifecycle): boolean {
  return (
    lifecycle.durationMs !== null && lifecycle.durationSource !== "unavailable"
  );
}

/* -------------------------------------------------------------------------- */
/* Status shapes                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The documented shape of one status.
 *
 * Both tri-states read the same way:
 *   - `"started"` / `"present"`  the status is only possible when the fact exists
 *   - `"not-started"` / `"absent"`  the status is only possible when it does not
 *   - `false`                      the status does not constrain it
 */
export interface ExecutionStatusShape {
  /** Whether a framework process must have existed for this status. */
  readonly requiresStarted: false | "started" | "not-started";
  /** Whether a completion timestamp must exist. */
  readonly completed: boolean;
  /** Whether the exit code that proved the status must be recorded. */
  readonly requiresExitCode: false | "present" | "absent";
  /** Whether `failure` must be populated on the record. */
  readonly failurePresent: boolean;
  /** One sentence for reports and CLI output. */
  readonly description: string;
  /** How a run reaches this status, in plain language. */
  readonly transition: string;
}

/**
 * One documented shape per status.
 *
 * This is the contract's prose and its test fixture at once: the verifier reads it,
 * documentation renders it, and a test asserts every status has an entry with a
 * non-empty transition.
 *
 * Keys are the domain's own constants rather than repeated string literals, so a
 * renamed status fails to compile here instead of leaving a stale entry behind.
 */
export const EXECUTION_STATUS_SHAPES: Readonly<
  Record<ExecutionStatus, ExecutionStatusShape>
> = Object.freeze({
  [ExecutionStatus.Succeeded]: {
    requiresStarted: "started",
    completed: true,
    requiresExitCode: "present",
    failurePresent: false,
    description: "The suite ran and the framework judged it successful.",
    transition: "Clean exit, with no framework verdict contradicting it.",
  },
  [ExecutionStatus.Failed]: {
    requiresStarted: "started",
    completed: true,
    requiresExitCode: "present",
    failurePresent: false,
    description: "The suite ran and the framework judged it unsuccessful.",
    transition: "Non-zero exit, with a framework verdict that agrees with it.",
  },
  [ExecutionStatus.Errored]: {
    // Deliberately unconstrained: this status covers a refused spawn (no process) and
    // a fault after the process existed. `failurePresent` is what must hold in both
    // cases, so a reader still knows the tool broke rather than the code.
    requiresStarted: false,
    completed: false,
    requiresExitCode: false,
    failurePresent: true,
    description: "The execution layer could not obtain a trustworthy verdict.",
    transition:
      "A refused spawn, a run fault, a termination by a non-interrupt signal, a missing exit code, an exhausted deadline, or a verdict contradicting the exit code.",
  },
  [ExecutionStatus.Cancelled]: {
    // A cancellation can only be observed on a run that was actually running.
    requiresStarted: "started",
    completed: true,
    requiresExitCode: false,
    failurePresent: true,
    description:
      "A caller or an operator stopped the run before it could finish.",
    transition:
      "An interrupt was requested, or an interrupt signal was observed.",
  },
});

/**
 * Reads the documented shape for a status.
 *
 * An accessor rather than direct indexing: one place to change if the shapes are ever
 * reorganised, and a single point to add behaviour for a status that gains special
 * cases.
 */
export function executionStatusShape(
  status: ExecutionStatus,
): ExecutionStatusShape {
  return EXECUTION_STATUS_SHAPES[status];
}

/** Human-readable text for reports and CLI output. */
export function describeExecutionStatus(status: ExecutionStatus): string {
  return EXECUTION_STATUS_SHAPES[status].description;
}
