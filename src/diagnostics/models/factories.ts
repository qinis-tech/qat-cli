/**
 * Factories for every diagnostic result.
 *
 * These are the ONLY supported way to create a `DoctorResult`. Every factory
 * funnels through one private `finalise()` step that applies the contract's
 * invariants, so an invalid result cannot exist in the process — there is no
 * "remember to add the evidence" rule for rule authors to forget, and no
 * defensive branch anywhere downstream.
 *
 * Usage:
 *
 *   pass({ ...identity, severity: 'INFO', message: '…', durationMs: 3 })
 *   warn({ ...identity, severity: 'MEDIUM', message: '…', durationMs: 4 })
 *   fail({ ...identity, severity: 'CRITICAL', message: '…', explanation: '…', evidence: { … }, durationMs: 5 })
 *   skip({ ...identity, severity: 'INFO', message: '…', skip: { kind: 'prerequisite-failed', prerequisite: 'DEP-003' }, durationMs: 0 })
 *   errorFromThrown({ ...identity, durationMs: 7, error })
 *
 * Two rules of thumb for rule authors:
 *
 *   • Severity is not chosen here in spirit — it comes from the diagnostic
 *     catalogue. The factory takes it as input rather than defaulting it, so a
 *     missing catalogue entry is a compile error at the call site instead of a
 *     quietly invented severity.
 *
 *   • If you are about to report that something *failed*, ask what you observed.
 *     If the answer is "nothing", this is not a failure: it is a skip with
 *     `unable-to-evaluate`, or it is an ERROR because the check broke.
 *
 * Compatibility note: this module is written for `exactOptionalPropertyTypes`.
 * That setting makes `{ explanation: undefined }` a DIFFERENT type from `{}` —
 * the first claims the property exists with no value, which the contract forbids.
 * Every optional field is therefore added with a conditional spread so an absent
 * value is genuinely absent from the published object.
 */

import { CHECK_ID_PATTERN, DIAGNOSTIC_SCHEMA_VERSION } from "./contracts.js";
import type {
  CheckIdentity,
  DiagnosticEvidence,
  DiagnosticMetadata,
  DiagnosticSeverity,
  DoctorResult,
  Remediation,
  SkipReason,
} from "./contracts.js";
import { redactText, sanitiseEvidence, sanitiseMetadata } from "./sanitise.js";

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Upper bound for `message`. Summaries must stay readable and results must stay
 * storable; anything longer belongs in `explanation`, which is not truncated.
 */
export const MESSAGE_MAX_LENGTH = 500;

/** Prefix for contract violations. These are OUR bugs, never the user's problem. */
const CONTRACT_ERROR_PREFIX = "QAT-DIAG-CONTRACT";

/* -------------------------------------------------------------------------- */
/* Factory inputs                                                             */
/* -------------------------------------------------------------------------- */

/** Fields shared by every finding-producing factory. */
interface FindingInput extends CheckIdentity {
  /** From the catalogue. Never a literal chosen at the call site. */
  readonly severity: DiagnosticSeverity;
  /** One line, safe for a summary table. Newlines are collapsed. */
  readonly message: string;
  /** Fuller reasoning. Required for FAIL, recommended for WARN. */
  readonly explanation?: string;
  /** The observed basis. Strongly recommended for FAIL — see below. */
  readonly evidence?: DiagnosticEvidence;
  /** What to do about it. */
  readonly remediation?: Remediation;
  /** Small, sanitised annotations such as an error or policy code. */
  readonly metadata?: DiagnosticMetadata;
  /** Wall-clock cost. Rounded to whole milliseconds. */
  readonly durationMs: number;
  /** Defaults to now. Always normalised to ISO 8601 UTC. */
  readonly executedAt?: string;
}

/** A check ran and the condition holds. Never use this for "we could not check". */
export type PassInput = FindingInput;

/**
 * A check ran, found a problem, and the operation can continue.
 *
 * `blocking` is not settable: a warning never blocks on its own. When CI wants
 * warnings to fail the build, that is strict mode — a decision the REPORT makes
 * about all findings, not a per-finding flag. Keeping it out of here is what
 * stops "blocking" from meaning two things.
 */
export type WarnInput = FindingInput;

/**
 * A check ran and found a problem that stops the operation.
 *
 * `blocking` defaults to `true` and may be set to `false` for an advisory
 * failure (e.g. a detected version newer than the tested maximum: it *is* an
 * unsupported state, but it does not stop the run). The override is explicit on
 * purpose — a policy that wants a non-blocking failure should say so in code a
 * reviewer can see, not have it inferred from severity.
 */
export type FailInput = FindingInput & { readonly blocking?: boolean };

/**
 * A check did not run, and here is why.
 *
 * `skip` is mandatory: "skipped" without a reason is indistinguishable from
 * "never implemented", and it is the status most capable of hiding a real
 * problem.
 */
export type SkipInput = FindingInput & { readonly skip: SkipReason };

/**
 * A check itself failed.
 *
 * Severity is restricted by the type to CRITICAL or HIGH: a check that crashed
 * leaves the project's health UNKNOWN, and unknown is never a low-priority
 * state. `blocking` is always true for the same reason.
 */
export interface ErrorInput extends CheckIdentity {
  readonly durationMs: number;
  readonly error: unknown;
  readonly severity?: Extract<DiagnosticSeverity, "CRITICAL" | "HIGH">;
  readonly executedAt?: string;
}

/* -------------------------------------------------------------------------- */
/* Factories                                                                  */
/* -------------------------------------------------------------------------- */

export function pass(input: PassInput): DoctorResult {
  return finalise({ ...input, status: "PASS", blocking: false });
}

export function warn(input: WarnInput): DoctorResult {
  return finalise({ ...input, status: "WARN", blocking: false });
}

export function fail(input: FailInput): DoctorResult {
  return finalise({
    ...input,
    status: "FAIL",
    blocking: input.blocking ?? true,
  });
}

export function skip(input: SkipInput): DoctorResult {
  return finalise({ ...input, status: "SKIP", blocking: false });
}

/**
 * Converts an unexpected check failure into a result.
 *
 * This is the difference between "your project is broken" and "the doctor is
 * broken": status ERROR, an error code in metadata so identical defects group
 * together across reports, and an explanation that says plainly that the absence
 * of a finding is not evidence of health.
 *
 * Two deliberate omissions:
 *   • NO STACK TRACE. Results are printed, persisted and pasted into issue
 *     trackers; a stack carries absolute paths and internals. It goes to the
 *     diagnostic log on stderr, where it belongs.
 *   • NO ERROR MESSAGE VERBATIM. Messages from arbitrary thrown values can
 *     contain paths, arguments or payloads. We keep the code and a stable
 *     description; the detail is logged.
 */
export function errorFromThrown(input: ErrorInput): DoctorResult {
  // This factory is called precisely when something has already gone wrong, so
  // it must not depend on anything working. Any failure inside it — a throwing
  // getter on the thrown value, a hostile object, an exhausted heap — falls back
  // to a minimal result that still satisfies the contract.
  try {
    return finalise({
      checkId: input.checkId,
      checkName: input.checkName,
      category: input.category,
      status: "ERROR",
      severity: input.severity ?? "HIGH",
      blocking: true,
      message: "The check could not complete.",
      explanation:
        "QAT encountered an unexpected error while running this check. " +
        "No finding was produced, and that is not evidence that the project is healthy. " +
        "Re-run with diagnostic logging for the underlying detail.",
      durationMs: input.durationMs,
      executedAt: input.executedAt,
      metadata: { errorCode: errorCodeOf(input.error) },
    });
  } catch {
    return bareErrorResult(input);
  }
}

/* -------------------------------------------------------------------------- */
/* Finalisation                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Everything a factory may set; `finalise` owns the rest.
 *
 * The optional members are explicitly `| undefined` — unlike the public contract
 * — because a draft is allowed to carry "no value" through from a factory's
 * input. Only the final, published object decides how absence is represented.
 */
interface DraftResult extends CheckIdentity {
  readonly status: DoctorResult["status"];
  readonly severity: DiagnosticSeverity;
  readonly blocking: boolean;
  readonly message: string;
  readonly explanation?: string | undefined;
  readonly evidence?: DiagnosticEvidence | undefined;
  readonly remediation?: Remediation | undefined;
  readonly skip?: SkipReason | undefined;
  readonly durationMs: number;
  readonly executedAt?: string | undefined;
  readonly metadata?: DiagnosticMetadata | undefined;
}

/**
 * Applies the contract to a draft and returns a frozen result.
 *
 * Normalisation happens before assertion: durations are rounded, timestamps are
 * canonicalised, messages are reduced to one line, and every string leaving the
 * model passes through the redactor. Then the invariants are checked and a
 * violation throws — because a violation can only be a defect in our own code,
 * and failing loudly at the construction site is how it gets fixed once instead
 * of being silently rendered to a user as a strange-looking finding.
 *
 * Optional fields use the `condition ? {} : { key: value }` spread instead of
 * assigning `undefined`. Under `exactOptionalPropertyTypes` those are different
 * things, and the difference is published: an absent `evidence` key means "no
 * basis was recorded", while `"evidence": null` would assert there was none.
 */
function finalise(draft: DraftResult): DoctorResult {
  const result: DoctorResult = Object.freeze({
    checkId: draft.checkId,
    checkName: redactText(draft.checkName),
    category: draft.category,
    status: draft.status,
    severity: draft.severity,
    blocking: draft.blocking,
    // One line: a multi-line message breaks every summary table and log line.
    message: truncate(
      redactText(collapseWhitespace(draft.message)),
      MESSAGE_MAX_LENGTH,
    ),
    durationMs: normaliseDuration(draft.durationMs),
    executedAt: normaliseTimestamp(draft.executedAt),
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    ...(draft.explanation === undefined
      ? {}
      : { explanation: redactText(draft.explanation) }),
    ...(draft.evidence === undefined
      ? {}
      : { evidence: sanitiseEvidence(draft.evidence) }),
    ...(draft.remediation === undefined
      ? {}
      : { remediation: freezeRemediation(draft.remediation) }),
    ...(draft.skip === undefined ? {} : { skip: draft.skip }),
    ...(draft.metadata === undefined
      ? {}
      : { metadata: sanitiseMetadata(draft.metadata) }),
  });

  assertInvariants(result);
  return result;
}

/**
 * Last-resort result used when even `finalise` cannot run.
 *
 * Built from literals only, so it cannot itself throw. It still satisfies every
 * invariant, which is the whole point: the fallback path must not be the one
 * place that emits a malformed result.
 */
function bareErrorResult(input: ErrorInput): DoctorResult {
  return Object.freeze({
    checkId: input.checkId,
    checkName: input.checkName,
    category: input.category,
    status: "ERROR",
    severity: "HIGH",
    blocking: true,
    message: "The check could not complete.",
    explanation:
      "QAT failed while reporting this check. Treat its status as unknown.",
    durationMs: 0,
    executedAt: new Date().toISOString(),
    schemaVersion: DIAGNOSTIC_SCHEMA_VERSION,
    metadata: { errorCode: "QAT-DIAG-UNEXPECTED" },
  });
}

/* -------------------------------------------------------------------------- */
/* Normalisers                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Durations come from monotonic clocks and are often fractional; results are
 * persisted, so whole milliseconds are the contract. Rejecting the bad values
 * before rounding keeps `NaN` and `Infinity` out of every downstream sum.
 */
function normaliseDuration(value: number): number {
  if (!Number.isFinite(value) || value < 0) {
    throw contractViolation(
      "durationMs must be a finite, non-negative number",
      { value },
    );
  }

  return Math.round(value);
}

/**
 * Canonicalises a timestamp so two results written at the same instant compare
 * equal regardless of how the caller formatted it.
 */
function normaliseTimestamp(value: string | undefined): string {
  if (value === undefined) return new Date().toISOString();

  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw contractViolation("executedAt must be a valid ISO 8601 instant", {
      value,
    });
  }

  return parsed.toISOString();
}

function collapseWhitespace(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

/**
 * Remediation is rendered verbatim, so it is frozen to keep the result truly
 * immutable and redacted because it frequently quotes paths and commands.
 */
function freezeRemediation(remediation: Remediation): Remediation {
  return Object.freeze({
    summary: redactText(remediation.summary),
    ...(remediation.steps === undefined
      ? {}
      : { steps: Object.freeze(remediation.steps.map(redactText)) }),
    ...(remediation.command === undefined
      ? {}
      : { command: redactText(remediation.command) }),
    // Documentation links are ours, but a link can carry a query string; the
    // redactor is cheap and this value is published.
    ...(remediation.documentation === undefined
      ? {}
      : { documentation: redactText(remediation.documentation) }),
  });
}

/**
 * Extracts a stable code from a thrown value.
 *
 * Duck-typed rather than `instanceof`: the thrown value may come from a
 * different module instance, a bundled dependency or a test double, and the only
 * thing we actually need is the code string.
 *
 * No assertions are used here on purpose. `typeof x === 'object'` plus `'code' in x`
 * narrows an `unknown` to an object that has a `code` property, and the
 * `typeof` guard on that property narrows it to `string` — so the compiler
 * already knows what we know, and a cast would only silence that.
 *
 * If a hostile object throws from a `code` getter, the caller
 * (`errorFromThrown`) catches it and falls back to `bareErrorResult`, so this
 * function is free to stay readable.
 */
function errorCodeOf(error: unknown): string {
  if (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    typeof error.code === "string"
  ) {
    return error.code;
  }

  return "QAT-DIAG-UNEXPECTED";
}

/* -------------------------------------------------------------------------- */
/* Invariants                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * The contract invariants, checked in one readable place.
 *
 * These are assertions about OUR output, so they throw: a violated invariant is
 * a programming error at the construction site, and a stack pointing at the rule
 * that produced it is far more useful than a malformed finding rendered to a
 * user. Data arriving from outside (JSON, storage) is validated instead of
 * thrown on — see `validate.ts`.
 */
function assertInvariants(result: DoctorResult): void {
  // 1. Stable identity.
  if (!CHECK_ID_PATTERN.test(result.checkId)) {
    throw contractViolation("checkId does not match CHECK_ID_PATTERN", {
      checkId: result.checkId,
    });
  }

  if (result.checkName.trim() === "") {
    throw contractViolation("checkName must not be empty", {
      checkId: result.checkId,
    });
  }

  if (result.message.trim() === "") {
    throw contractViolation("message must not be empty", {
      checkId: result.checkId,
    });
  }

  // 2. A skip always explains itself.
  if ((result.status === "SKIP") !== (result.skip !== undefined)) {
    throw contractViolation(
      "skip must be present if and only if status is SKIP",
      {
        checkId: result.checkId,
        status: result.status,
      },
    );
  }

  // 3. A failure must show its working.
  if (
    result.status === "FAIL" &&
    result.evidence === undefined &&
    result.explanation === undefined
  ) {
    throw contractViolation("a FAIL must carry evidence or an explanation", {
      checkId: result.checkId,
    });
  }

  // 4. Errors must be groupable, not anonymous. `metadata` is a record, so the
  // key is read with bracket notation — the project forbids property access on
  // index signatures precisely so that optional keys like this are visible.
  if (
    result.status === "ERROR" &&
    typeof result.metadata?.["errorCode"] !== "string"
  ) {
    throw contractViolation("an ERROR must carry metadata.errorCode", {
      checkId: result.checkId,
    });
  }

  // 5. Nothing that found no problem may block.
  if (
    (result.status === "PASS" || result.status === "SKIP") &&
    result.blocking
  ) {
    throw contractViolation("PASS and SKIP must never be blocking", {
      checkId: result.checkId,
      status: result.status,
    });
  }

  // The remaining invariants are guaranteed by the normalisers and the closed
  // types above, but the cheap checks stay: they cost nothing and catch a
  // hand-built result that bypassed the factories through a cast.
  if (!Number.isInteger(result.durationMs) || result.durationMs < 0) {
    throw contractViolation("durationMs must be a non-negative integer", {
      checkId: result.checkId,
    });
  }

  if (Number.isNaN(new Date(result.executedAt).getTime())) {
    throw contractViolation("executedAt must be a valid instant", {
      checkId: result.checkId,
    });
  }
}

function contractViolation(
  reason: string,
  context: Record<string, unknown>,
): Error {
  return new Error(
    `${CONTRACT_ERROR_PREFIX}: ${reason} ${JSON.stringify(context)}`,
  );
}
