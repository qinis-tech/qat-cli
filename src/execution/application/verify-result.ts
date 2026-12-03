/**
 * Attempt invariants.
 *
 * The contract is only worth having if a stored row can be trusted, so this module
 * asks one question per concern: does this record describe a coherent execution?
 *
 * Three kinds of check live here, deliberately in this order:
 *
 *   1. Envelope   the version and status are ones this build can interpret at all
 *   2. Facts      identity, framework, location and timing are individually valid
 *   3. Coherence  the recorded status, its shape and its failure agree with the
 *                 process facts the same record carries
 *
 * The third kind is the important one. It re-derives the status from the record's own
 * facts, so an attempt whose status was edited, mis-derived, or produced by a buggy
 * adapter is refused rather than stored and trusted later.
 *
 * One root cause may legitimately produce more than one issue. A `succeeded` attempt
 * that never started reports both the missing start evidence and the missing exit code,
 * because those are the two fields a reader would have to fix. Collapsing them into one
 * message would hide the second.
 *
 * Everything here is pure and total: no I/O, no clock, nothing thrown. Issues are
 * returned as a frozen array, in a stable order, so two verifications of the same
 * record can be compared directly.
 */
import {
  EXECUTION_MODES,
  ExecutionStatus,
} from "../../core/domain/execution.js";
import type { ExecutionMode } from "../../core/domain/execution.js";
import {
  compareTimestamps,
  isIsoTimestamp,
} from "../../shared/utils/timestamp.js";
import {
  classifyExecution,
  isClassificationBasis,
} from "../domain/classify.js";
import {
  executionStatusShape,
  isDurationSource,
  type ExecutionStatusShape,
} from "../domain/lifecycle.js";
import {
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  isFrameworkName,
  isFrameworkOutcome,
  isFrameworkVerdictSource,
  type ExecutionAttempt,
  type ExecutionAttemptIssue,
  type ExecutionAttemptIssueCode,
  type ExecutionOutputReference,
} from "../domain/result.js";

/* -------------------------------------------------------------------------- */
/* Local mirrors and guards                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Slots the attempt knows about, paired with the stream each must describe.
 *
 * The `satisfies` clause couples these literals to the union in the contract: if a
 * capture mode is added there, this file stops compiling until it is handled here too.
 * Cheaper and more reliable than a second hand-written list.
 */
const OUTPUT_CAPTURES = [
  "captured",
  "file",
  "discarded",
] as const satisfies readonly ExecutionOutputReference["capture"][];

/**
 * Every status the domain defines, read from the domain's own constant.
 *
 * `core/domain/execution.ts` exports the constant object but no `isExecutionStatus`
 * guard, and inventing one there would be a bigger change than this verifier needs.
 * Deriving the members from the object keeps a single source of truth: a status added
 * upstream appears here without an edit.
 */
const EXECUTION_STATUSES: readonly string[] = Object.values(ExecutionStatus);

function isExecutionStatus(value: unknown): value is ExecutionStatus {
  return typeof value === "string" && EXECUTION_STATUSES.includes(value);
}

/** The modes the domain defines, taken from its exported list rather than restated. */
function isExecutionMode(value: unknown): value is ExecutionMode {
  return (
    typeof value === "string" &&
    (EXECUTION_MODES as readonly string[]).includes(value)
  );
}

/**
 * Absolute path on either convention.
 *
 * The tool is tested on a matrix of operating systems, so "absolute" cannot mean
 * "starts with a slash". A drive-letter prefix is accepted for the same reason a POSIX
 * prefix is: the record must be checkable on the machine that wrote it.
 */
const ABSOLUTE_PATH = /^(?:[A-Za-z]:[\\/]|\/)/;

const SIGNAL_PATTERN = /^SIG[A-Z0-9]{1,15}$/;
const DIGEST_PATTERN = /^[0-9a-f]{64}$/;
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;
const MAX_EXIT_CODE = 255;

/**
 * Upper bound for an opaque identifier.
 *
 * Not a format rule. `primitives.ts` is explicit that execution and environment
 * identifiers are opaque and must never be parsed, so this is only a storage guard
 * against a runaway value being written into a row or a filename.
 */
const MAX_IDENTIFIER_LENGTH = 200;

function issue(
  code: ExecutionAttemptIssueCode,
  path: string,
  message: string,
): ExecutionAttemptIssue {
  return { code, path, message };
}

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Execution identity and retry lineage.
 *
 * Identifiers are checked for presence and bounded length, never for shape: the domain
 * documents them as opaque and system-generated, and the first pattern test here would
 * turn an implementation detail into a contract nobody can change. A retry must name
 * its predecessor and a first attempt must not, so history reads as a chain rather than
 * a set of numbers that happen to be adjacent.
 */
export function verifyIdentity(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const { executionId, lineage } = attempt;

  if (!isUsableIdentifier(executionId)) {
    issues.push(
      issue(
        "execution-id-invalid",
        "executionId",
        "An execution id must be a non-empty identifier assigned by the composition root.",
      ),
    );
  }

  /**
   * Whether the attempt number can be reasoned about at all.
   *
   * The two retry rules below are questions about a *valid* attempt number — "the second
   * attempt must name its predecessor". Asking them about `1.5` produces a second message
   * that blames a retry for a value that is not an attempt, which is the cascade every
   * other rule in this codebase avoids: one fault, one instruction.
   *
   * It is also not merely noise. `lineage-parent-missing` would be *false*: a record with
   * an unusable attempt number has no lineage to be missing a predecessor from.
   */
  const attemptNumberIsUsable =
    Number.isInteger(lineage.attempt) && lineage.attempt >= 1;

  if (!attemptNumberIsUsable) {
    issues.push(
      issue(
        "lineage-attempt-invalid",
        "lineage.attempt",
        "An attempt number must be a positive integer.",
      ),
    );
  }

  if (lineage.parentExecutionId !== null) {
    if (!isUsableIdentifier(lineage.parentExecutionId)) {
      issues.push(
        issue(
          "execution-id-invalid",
          "lineage.parentExecutionId",
          "A predecessor id must be a non-empty identifier.",
        ),
      );
    }
    // Self-reference is a standalone contradiction, not a conclusion drawn from the
    // attempt number, so it is reported even when that number is unusable.
    if (lineage.parentExecutionId === executionId) {
      issues.push(
        issue(
          "parent-execution-self-reference",
          "lineage.parentExecutionId",
          "An attempt cannot be its own predecessor.",
        ),
      );
    }
  }

  if (
    attemptNumberIsUsable &&
    lineage.attempt > 1 &&
    lineage.parentExecutionId === null
  ) {
    issues.push(
      issue(
        "lineage-parent-missing",
        "lineage.parentExecutionId",
        "A retry must reference the attempt it retried.",
      ),
    );
  }

  if (
    attemptNumberIsUsable &&
    lineage.attempt === 1 &&
    lineage.parentExecutionId !== null
  ) {
    issues.push(
      issue(
        "lineage-parent-unexpected",
        "lineage.parentExecutionId",
        "A first attempt cannot have a predecessor.",
      ),
    );
  }

  return issues;
}

/** Present, non-blank and bounded. Deliberately no shape rule. */
function isUsableIdentifier(value: string): boolean {
  return (
    typeof value === "string" &&
    value.trim().length > 0 &&
    value.length <= MAX_IDENTIFIER_LENGTH
  );
}

/* -------------------------------------------------------------------------- */
/* Framework                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Framework identity and verdict.
 *
 * `version: null` is legitimate — the framework was installed but its version could not
 * be read — so only a present value is pattern-checked. Both verdict fields are
 * validated, because classification depends on the outcome being one of three known
 * values and on the source being honest about whether anything was read at all.
 */
export function verifyFramework(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const { framework, frameworkVerdict } = attempt;

  if (!isFrameworkName(framework.name)) {
    issues.push(
      issue(
        "framework-name-invalid",
        "framework.name",
        "The framework must be one this build can interpret.",
      ),
    );
  }

  if (framework.version !== null && !VERSION_PATTERN.test(framework.version)) {
    issues.push(
      issue(
        "framework-version-invalid",
        "framework.version",
        "The framework version must be a semantic version.",
      ),
    );
  }

  if (!isFrameworkOutcome(frameworkVerdict.outcome)) {
    issues.push(
      issue(
        "framework-verdict-invalid",
        "frameworkVerdict.outcome",
        "A framework verdict must be passed, failed or unknown.",
      ),
    );
  }

  if (!isFrameworkVerdictSource(frameworkVerdict.source)) {
    issues.push(
      issue(
        "framework-verdict-invalid",
        "frameworkVerdict.source",
        "A framework verdict must record where it came from.",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Location                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Parses a URL, returning `null` instead of throwing.
 *
 * The `URL` constructor throws on anything it cannot parse, and this verifier must be
 * total. Wrapping it here keeps the `try`/`catch` in one place instead of at each call
 * site, and lets callers work with a `const` rather than a mutable local that has to be
 * assigned in both branches.
 */
function toAbsoluteUrl(value: string): URL | null {
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

/**
 * Project root, environment and mode.
 *
 * The base URL is re-checked for embedded credentials even though the request refused
 * them: a record can outlive the code that wrote it, and this is the last point before
 * it is persisted. The environment identifier gets the same treatment as the execution
 * identifier — presence and bound, no format — because `primitives.ts` notes it is
 * user-authored and its shape belongs to the project's configuration loader.
 */
export function verifyLocation(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const { projectRoot, environment } = attempt;

  if (!ABSOLUTE_PATH.test(projectRoot) || projectRoot.includes("\0")) {
    issues.push(
      issue(
        "project-root-invalid",
        "projectRoot",
        "The project root must be an absolute path without NUL characters.",
      ),
    );
  }

  if (!isUsableIdentifier(environment.id)) {
    issues.push(
      issue(
        "environment-id-invalid",
        "environment.id",
        "The environment identifier must not be empty.",
      ),
    );
  }

  if (!isExecutionMode(attempt.mode)) {
    issues.push(
      issue(
        "mode-invalid",
        "mode",
        'Mode must be either "headless" or "interactive".',
      ),
    );
  }

  if (environment.baseUrl !== null) {
    const parsed = toAbsoluteUrl(environment.baseUrl);

    if (parsed === null) {
      issues.push(
        issue(
          "environment-base-url-has-credentials",
          "environment.baseUrl",
          "A stored base URL must be an absolute URL.",
        ),
      );
    } else if (parsed.username !== "" || parsed.password !== "") {
      issues.push(
        issue(
          "environment-base-url-has-credentials",
          "environment.baseUrl",
          "A stored base URL must not embed credentials.",
        ),
      );
    }
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Timestamps and duration.
 *
 * The pair rules are what keep a duration honest: a `monotonic` or `wall-clock` source
 * must actually supply a number, and an `unavailable` source must not supply one, so
 * "no duration" can never be confused with "zero duration".
 */
export function verifyLifecycle(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const lifecycle = attempt.lifecycle;

  if (!isIsoTimestamp(lifecycle.requestedAt)) {
    issues.push(
      issue(
        "timestamp-invalid",
        "lifecycle.requestedAt",
        "The request timestamp must be an ISO-8601 UTC instant.",
      ),
    );
  }

  if (lifecycle.startedAt !== null && !isIsoTimestamp(lifecycle.startedAt)) {
    issues.push(
      issue(
        "timestamp-invalid",
        "lifecycle.startedAt",
        "Timestamps must be ISO-8601 UTC instants.",
      ),
    );
  }

  if (
    lifecycle.completedAt !== null &&
    !isIsoTimestamp(lifecycle.completedAt)
  ) {
    issues.push(
      issue(
        "timestamp-invalid",
        "lifecycle.completedAt",
        "Timestamps must be ISO-8601 UTC instants.",
      ),
    );
  }

  if (
    lifecycle.startedAt !== null &&
    lifecycle.completedAt !== null &&
    isIsoTimestamp(lifecycle.startedAt) &&
    isIsoTimestamp(lifecycle.completedAt) &&
    compareTimestamps(lifecycle.completedAt, lifecycle.startedAt) < 0
  ) {
    issues.push(
      issue(
        "timestamp-order",
        "lifecycle.completedAt",
        "Completion cannot precede the start of the run.",
      ),
    );
  }

  if (!isDurationSource(lifecycle.durationSource)) {
    // An unreadable provenance makes the duration uninterpretable, so it is reported
    // through the duration rules rather than invented as a separate concept.
    issues.push(
      issue(
        "duration-unexpected",
        "lifecycle.durationSource",
        "A duration source must be monotonic, wall-clock or unavailable.",
      ),
    );
  } else if (lifecycle.durationSource === "unavailable") {
    if (lifecycle.durationMs !== null) {
      issues.push(
        issue(
          "duration-unexpected",
          "lifecycle.durationMs",
          "An unavailable duration source must not provide a duration.",
        ),
      );
    }
  } else if (lifecycle.durationMs === null) {
    issues.push(
      issue(
        "duration-missing",
        "lifecycle.durationMs",
        `A ${lifecycle.durationSource} duration source must provide a duration.`,
      ),
    );
  }

  if (lifecycle.durationMs !== null && lifecycle.durationMs < 0) {
    issues.push(
      issue(
        "duration-negative",
        "lifecycle.durationMs",
        "A duration cannot be negative.",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Process facts                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Exit code and termination signal.
 *
 * Mutually exclusive because that is how a process actually ends: a child reaped after a
 * signal has no code, and a child that handled the signal and exited has one. Both being
 * present means one of the two facts was invented.
 */
export function verifyProcess(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const { exitCode, signal } = attempt.process;

  if (exitCode !== null) {
    if (!Number.isInteger(exitCode)) {
      issues.push(
        issue(
          "exit-code-not-integer",
          "process.exitCode",
          "An exit code must be a whole number.",
        ),
      );
    } else if (exitCode < 0 || exitCode > MAX_EXIT_CODE) {
      issues.push(
        issue(
          "exit-code-out-of-range",
          "process.exitCode",
          `An exit code must be between 0 and ${MAX_EXIT_CODE}.`,
        ),
      );
    }
  }

  if (exitCode !== null && signal !== null) {
    issues.push(
      issue(
        "exit-code-and-signal",
        "process.signal",
        "A process has either an exit code or a termination signal, never both.",
      ),
    );
  }

  if (signal !== null && !SIGNAL_PATTERN.test(signal)) {
    issues.push(
      issue(
        "signal-invalid",
        "process.signal",
        "A termination signal must be a signal name.",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Coherence                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Compares the recorded facts against the documented shape of the recorded status.
 *
 * Two kinds of expectation meet here:
 *
 *   - what the *status* pins down, via `requiresStarted` and `requiresExitCode`, which
 *     are tri-states because a four-value union cannot say everything
 *   - what the *start fact* pins down, which is completion: a run that started has a
 *     moment when the caller stopped waiting, and a run that never started has neither
 *     a start nor a completion
 *
 * The second rule is derived rather than declared, which is why `errored` can cover
 * both a refused spawn and a fault after the process existed without needing two
 * shapes.
 */
export function verifyStatusShape(
  attempt: ExecutionAttempt,
  shape: ExecutionStatusShape,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const { lifecycle, process } = attempt;

  if (shape.requiresStarted === "started" && !process.started) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "process.started",
        `A ${attempt.status} attempt must record that the run started.`,
      ),
    );
  }

  if (shape.requiresStarted === "not-started" && process.started) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "process.started",
        `A ${attempt.status} attempt must not record a started run.`,
      ),
    );
  }

  if (process.started && lifecycle.startedAt === null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "lifecycle.startedAt",
        "A started run must record when it started.",
      ),
    );
  }

  if (!process.started && lifecycle.startedAt !== null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "lifecycle.startedAt",
        "A run that never started must not record a start time.",
      ),
    );
  }

  if (process.started && lifecycle.completedAt === null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "lifecycle.completedAt",
        "A started run must record when the caller stopped waiting.",
      ),
    );
  }

  if (!process.started && lifecycle.completedAt !== null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "lifecycle.completedAt",
        "A run that never started must not record a completion time.",
      ),
    );
  }

  if (shape.requiresExitCode === "present" && process.exitCode === null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "process.exitCode",
        `A ${attempt.status} attempt must record the exit code that proved it.`,
      ),
    );
  }

  if (shape.requiresExitCode === "absent" && process.exitCode !== null) {
    issues.push(
      issue(
        "status-shape-mismatch",
        "process.exitCode",
        `A ${attempt.status} attempt must not record an exit code.`,
      ),
    );
  }

  return issues;
}

/**
 * Re-derives the status and compares it with the record.
 *
 * Both the status and the rule are compared. Comparing only the status would let a
 * semantic change slip through — two rules can produce `errored` for entirely different
 * reasons, and the rule is what a maintainer reads first when investigating. The basis
 * is checked separately because it is persisted in the summary and is never re-derived.
 */
export function verifyClassification(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];

  if (!isClassificationBasis(attempt.classification.basis)) {
    issues.push(
      issue(
        "classification-mismatch",
        "classification.basis",
        "A classification must record what its rule was reading.",
      ),
    );
  }

  const reclassified = classifyExecution({
    started: attempt.process.started,
    exitCode: attempt.process.exitCode,
    signal: attempt.process.signal,
    timedOut: attempt.process.timedOut,
    interruptRequested: attempt.process.interruptRequested,
    frameworkOutcome: attempt.frameworkVerdict.outcome,
  });

  if (
    reclassified.status !== attempt.status ||
    reclassified.rule !== attempt.classification.rule
  ) {
    issues.push(
      issue(
        "classification-mismatch",
        "classification",
        "The recorded status does not follow from the recorded process facts.",
      ),
    );
  }

  return issues;
}

/**
 * A failure is present exactly when the status is `errored` or `cancelled`.
 *
 * This is the rule that keeps a failing suite from being reported as a broken tool: a
 * `failed` attempt carries no execution failure, because the failing tests belong to the
 * framework report.
 */
export function verifyFailure(
  attempt: ExecutionAttempt,
  shape: ExecutionStatusShape,
): readonly ExecutionAttemptIssue[] {
  if (shape.failurePresent === (attempt.failure !== null)) {
    return [];
  }

  const expectation = shape.failurePresent ? "must" : "must not";
  return [
    issue(
      "failure-presence-mismatch",
      "failure",
      `A ${attempt.status} attempt ${expectation} carry a failure.`,
    ),
  ];
}

/* -------------------------------------------------------------------------- */
/* Output references                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Output references.
 *
 * Each reference must describe the stream of the slot it occupies, must agree with
 * itself about capture mode and location, and must be bounded. The slot check catches
 * the copy-paste mistake that would otherwise record stderr bytes as stdout.
 */
export function verifyOutput(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  const issues: ExecutionAttemptIssue[] = [];
  const slots: readonly (readonly [string, ExecutionOutputReference | null])[] =
    [
      ["output.standardOutput", attempt.output.standardOutput],
      ["output.standardError", attempt.output.standardError],
    ];

  for (const [path, reference] of slots) {
    if (reference === null) continue;

    const expectedStream = path.endsWith("standardOutput")
      ? "stdout"
      : "stderr";

    if (reference.stream !== expectedStream) {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.stream`,
          `This reference must describe ${expectedStream}.`,
        ),
      );
    }

    if (!(OUTPUT_CAPTURES as readonly string[]).includes(reference.capture)) {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.capture`,
          "A capture mode must be captured, file or discarded.",
        ),
      );
    }

    if (!Number.isInteger(reference.bytes) || reference.bytes < 0) {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.bytes`,
          "An output reference must report a whole, non-negative byte count.",
        ),
      );
    }

    if (reference.capture === "file") {
      if (
        reference.location === null ||
        !ABSOLUTE_PATH.test(reference.location)
      ) {
        issues.push(
          issue(
            "output-reference-invalid",
            `${path}.location`,
            "A file capture must reference an absolute location.",
          ),
        );
      }
    } else if (reference.location !== null) {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.location`,
          "Only a file capture may reference a location.",
        ),
      );
    }

    if (reference.digest !== null && !DIGEST_PATTERN.test(reference.digest)) {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.digest`,
          "An output digest must be a lower-case SHA-256 hex digest.",
        ),
      );
    }

    if (typeof reference.truncated !== "boolean") {
      issues.push(
        issue(
          "output-reference-invalid",
          `${path}.truncated`,
          "The truncation flag must be true or false.",
        ),
      );
    }
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Composite                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Runs every check, in a documented order.
 *
 * The status is validated first and alone, because the shape of the record — and
 * therefore every coherence check — depends on knowing which status is being described.
 * An unreadable status ends verification immediately: reporting shape violations
 * against a status nobody understands would be noise.
 */
export function verifyExecutionAttempt(
  attempt: ExecutionAttempt,
): readonly ExecutionAttemptIssue[] {
  if (!isExecutionStatus(attempt.status)) {
    return Object.freeze([
      issue(
        "status-shape-mismatch",
        "status",
        "The status must be one this build understands.",
      ),
    ]);
  }

  const status: ExecutionStatus = attempt.status;
  const shape = executionStatusShape(status);

  return Object.freeze([
    ...(attempt.contractVersion === EXECUTION_ATTEMPT_CONTRACT_VERSION
      ? []
      : [
          issue(
            "contract-version-unsupported",
            "contractVersion",
            "The attempt contract version is not supported by this build.",
          ),
        ]),
    ...verifyIdentity(attempt),
    ...verifyFramework(attempt),
    ...verifyLocation(attempt),
    ...verifyLifecycle(attempt),
    ...verifyProcess(attempt),
    ...verifyStatusShape(attempt, shape),
    ...verifyClassification(attempt),
    ...verifyFailure(attempt, shape),
    ...verifyOutput(attempt),
  ]);
}
