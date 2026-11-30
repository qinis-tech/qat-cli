/**
 * Zod schemas for the diagnostic result contract.
 *
 * These schemas describe SHAPE: field presence, types, closed sets, pattern and
 * numeric bounds. They deliberately do NOT describe cross-field meaning —
 * "a SKIP must have a reason", "a FAIL must show its working", "the summary must
 * match the results" — because those require looking at several fields at once
 * and are enforced in `validate.ts`.
 *
 * Keeping the split strict matters: a rule defined in two places will eventually
 * be defined in two different ways, and the schema is also the source from which
 * the public JSON Schema is derived, so a semantic rule placed here would leak
 * into a contract that external consumers cannot express.
 *
 * Three decisions worth knowing before reading:
 *
 *   • Every object is strict. An unknown field is a typo or a version skew, and
 *     both should fail loudly rather than be silently dropped.
 *
 *   • `schemaVersion` has a lower bound but NO upper bound here. Rejecting a
 *     future version is a compatibility decision, not a shape decision, and
 *     `validate.ts` needs to report it as `unsupported-version` with a helpful
 *     message instead of a generic range error.
 *
 *   • JSON values are described with Zod's own JSON schema rather than a
 *     hand-rolled recursive union. The recursion was both verbose and impossible
 *     to annotate accurately — its inferred output widened to a symbol-keyed
 *     record — so we use the schema the library provides for exactly this case.
 */

import { z } from "zod";

import {
  CHECK_ID_PATTERN,
  DIAGNOSTIC_CATEGORIES,
  DIAGNOSTIC_SEVERITIES,
  DIAGNOSTIC_STATUSES,
} from "./contracts.js";
import type { DoctorReport, DoctorResult } from "./contracts.js";
import { MESSAGE_MAX_LENGTH } from "./factories.js";

/* -------------------------------------------------------------------------- */
/* Stable identifiers for generated / published schemas                       */
/* -------------------------------------------------------------------------- */

/** `$id` used when these schemas are exported as JSON Schema. */
export const DOCTOR_RESULT_SCHEMA_ID = "qat.doctor.result/v1";
export const DOCTOR_REPORT_SCHEMA_ID = "qat.doctor.report/v1";

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

// Results are printed, stored and shared. These caps keep a single finding, and
// a whole report, small enough to be readable and to survive a column with a
// practical size limit — without truncating anything a user actually needs.
export const MAX_EVIDENCE_ENTRIES = 64;
export const MAX_EVIDENCE_KEY_LENGTH = 64;
export const MAX_METADATA_ENTRIES = 32;
export const MAX_REMEDIATION_STEPS = 10;
export const MAX_REMEDIATION_TEXT_LENGTH = 1_000;
export const MAX_RESULTS = 5_000;
export const MAX_IDENTIFIER_LENGTH = 128;

/* -------------------------------------------------------------------------- */
/* Closed sets                                                                */
/* -------------------------------------------------------------------------- */

// Derived from the contract's tuples so a new status or severity is a one-line
// change there, and cannot be added to the union and forgotten here.
export const diagnosticStatusSchema = z.enum(DIAGNOSTIC_STATUSES);
export const diagnosticSeveritySchema = z.enum(DIAGNOSTIC_SEVERITIES);
export const diagnosticCategorySchema = z.enum(DIAGNOSTIC_CATEGORIES);
export const doctorOutcomeSchema = z.enum(["healthy", "warnings", "blocked"]);

/**
 * A catalogue-issued check identity.
 *
 * The pattern is imported from the contract rather than written out again, so
 * `DEP-002`, `DEP-002-CYPRESS` and `CFG-001` are accepted by exactly one rule.
 */
export const checkIdSchema = z
  .string()
  .min(1)
  .max(MAX_IDENTIFIER_LENGTH)
  .regex(CHECK_ID_PATTERN, "checkId must look like DEP-002 or DEP-002-CYPRESS");

/**
 * ISO 8601 instant. `offset: true` because results may arrive from storage or
 * another producer that wrote `+00:00` instead of `Z`; both mean the same thing
 * and neither should be rejected.
 */
export const timestampSchema = z.iso.datetime({ offset: true });

/** Schema version: positive integer, forward compatibility decided elsewhere. */
export const schemaVersionSchema = z.number().int().min(1);

/* -------------------------------------------------------------------------- */
/* JSON value types                                                           */
/* -------------------------------------------------------------------------- */

export const jsonPrimitiveSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.null(),
]);

/**
 * Anything JSON-representable.
 *
 * Evidence and metadata are restricted to JSON so a result can be printed,
 * stored and diffed with no custom encoder — and so a class instance, a Buffer
 * or a function cannot smuggle formatting, state or a secret-bearing object into
 * the output.
 *
 * Using the library's JSON schema instead of a recursive union keeps the type
 * honest: the hand-rolled version had to be annotated, and the annotation could
 * not describe what Zod actually inferred (arrays and records widen in ways that
 * do not line up with a deeply readonly `JsonValue`). The built-in schema has the
 * same meaning with none of that friction.
 */
export const jsonValueSchema = z.json();

/**
 * What the check observed.
 *
 * `z.record` takes an explicit key schema and a value schema. Bounding the key
 * length and entry count means a runaway evidence object fails at the boundary
 * instead of bloating every future report. Values are not inspected here for
 * secrets — that is `sanitise.ts`'s job, performed at construction.
 */
export const diagnosticEvidenceSchema = z
  .record(z.string().min(1).max(MAX_EVIDENCE_KEY_LENGTH), jsonValueSchema)
  .refine((entries) => Object.keys(entries).length <= MAX_EVIDENCE_ENTRIES, {
    message: `evidence must contain at most ${MAX_EVIDENCE_ENTRIES} entries`,
  });

/** Small, primitive, sanitised annotations used for grouping and filtering. */
export const diagnosticMetadataSchema = z
  .record(z.string().min(1).max(MAX_EVIDENCE_KEY_LENGTH), jsonPrimitiveSchema)
  .refine((entries) => Object.keys(entries).length <= MAX_METADATA_ENTRIES, {
    message: `metadata must contain at most ${MAX_METADATA_ENTRIES} entries`,
  });

/* -------------------------------------------------------------------------- */
/* Supporting models                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Why a check did not run.
 *
 * Modelled as a discriminated union on `kind` rather than "reason: string" plus
 * a boolean, so that `prerequisite-failed` can carry the prerequisite ID that
 * consumers and the terminal formatter need, and so the set of legitimate
 * reasons is closed.
 */
export const skipReasonSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("prerequisite-failed"),
      prerequisite: checkIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("not-applicable"),
      reason: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    })
    .strict(),
  z
    .object({
      kind: z.literal("unable-to-evaluate"),
      reason: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    })
    .strict(),
  z
    .object({
      kind: z.literal("filtered"),
      by: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    })
    .strict(),
  z
    .object({
      kind: z.literal("disabled"),
      by: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    })
    .strict(),
]);

/**
 * Structure so terminal output, JSON and documentation render the same guidance.
 *
 * `documentation` is a plain string rather than a URL schema: it may be a
 * relative path inside the docs site, a versioned URL, or an anchor, and a URL
 * check would reject the relative form for no benefit.
 */
export const remediationSchema = z
  .object({
    summary: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    steps: z
      .array(z.string().min(1).max(MAX_REMEDIATION_TEXT_LENGTH))
      .max(MAX_REMEDIATION_STEPS)
      .optional(),
    command: z.string().min(1).max(MAX_REMEDIATION_TEXT_LENGTH).optional(),
    documentation: z
      .string()
      .min(1)
      .max(MAX_REMEDIATION_TEXT_LENGTH)
      .optional(),
  })
  .strict();

/* -------------------------------------------------------------------------- */
/* Result                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * The complete outcome of one check.
 *
 * Note what is NOT constrained here: `blocking` is a plain boolean, because
 * whether a finding blocks is policy, not shape — and a status/severity
 * combination that merely *looks* inconsistent may be perfectly valid (an
 * advisory failure, a warning that CI treats strictly). The cross-field rules
 * that do hold unconditionally live in `validate.ts`.
 */
export const doctorResultSchema = z
  .object({
    checkId: checkIdSchema,
    checkName: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    category: diagnosticCategorySchema,

    status: diagnosticStatusSchema,
    severity: diagnosticSeveritySchema,
    blocking: z.boolean(),

    message: z.string().min(1).max(MESSAGE_MAX_LENGTH),
    explanation: z.string().min(1).max(8_000).optional(),
    evidence: diagnosticEvidenceSchema.optional(),
    remediation: remediationSchema.optional(),
    skip: skipReasonSchema.optional(),

    durationMs: z.number().int().nonnegative(),
    executedAt: timestampSchema,
    schemaVersion: schemaVersionSchema,

    metadata: diagnosticMetadataSchema.optional(),
  })
  .strict();

/* -------------------------------------------------------------------------- */
/* Report                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Builds the count record for a closed set without restating its members.
 *
 * `z.record(z.enum(...), …)` would make every key optional, and a summary with
 * three of five buckets present is exactly the reporting bug this model exists
 * to prevent. Constructing the object shape from the tuple keeps the keys
 * required, exhaustive and impossible to forget — at the cost of one contained
 * cast, which is cheaper than five lines that drift.
 */
function countsBy<T extends string>(values: readonly T[]) {
  const countSchema = z.number().int().nonnegative();
  const shape = Object.fromEntries(
    values.map((value) => [value, countSchema]),
  ) as Record<T, typeof countSchema>;

  return z.object(shape).strict();
}

/**
 * Counts derived from the results.
 *
 * Shape only: whether the numbers are *correct* is checked in `validate.ts` by
 * recomputing them from the results, because a schema cannot see both sides.
 */
export const doctorSummarySchema = z
  .object({
    total: z.number().int().nonnegative(),
    byStatus: countsBy(DIAGNOSTIC_STATUSES),
    bySeverity: countsBy(DIAGNOSTIC_SEVERITIES),
    blocking: z.number().int().nonnegative(),
  })
  .strict();

/**
 * The aggregate report.
 *
 * `results` is bounded but allowed to be empty: a run whose category filter
 * matched nothing is a legitimate, healthy report, and rejecting it would force
 * callers to invent a fake result.
 */
export const doctorReportSchema = z
  .object({
    schemaVersion: schemaVersionSchema,
    sessionId: z.string().min(1).max(MAX_IDENTIFIER_LENGTH),
    qatVersion: z.string().min(1).max(MAX_IDENTIFIER_LENGTH),
    startedAt: timestampSchema,
    finishedAt: timestampSchema,
    durationMs: z.number().int().nonnegative(),
    results: z.array(doctorResultSchema).max(MAX_RESULTS),
    summary: doctorSummarySchema,
    outcome: doctorOutcomeSchema,
  })
  .strict();

/* -------------------------------------------------------------------------- */
/* Compile-time agreement with the TypeScript contract                        */
/* -------------------------------------------------------------------------- */

type Expect<T extends true> = T;
type IsNever<T> = [T] extends [never] ? true : false;

/** Contract fields the schema does not know about — a field someone forgot. */
type MissingFromResultSchema = Exclude<
  keyof DoctorResult,
  keyof z.infer<typeof doctorResultSchema>
>;
/** Schema fields the contract never promises — an undocumented addition. */
type ExtraInResultSchema = Exclude<
  keyof z.infer<typeof doctorResultSchema>,
  keyof DoctorResult
>;
/** The same two questions, asked of the report. */
type MissingFromReportSchema = Exclude<
  keyof DoctorReport,
  keyof z.infer<typeof doctorReportSchema>
>;
type ExtraInReportSchema = Exclude<
  keyof z.infer<typeof doctorReportSchema>,
  keyof DoctorReport
>;

/**
 * Key-set agreement between schema and contract, asserted per direction.
 *
 * These catch the failure mode a human actually introduces: a field added to
 * `DoctorResult` and forgotten in the schema — which the strict object would
 * then reject at runtime as an unknown key — or a field added to the schema that
 * nobody documented as part of the contract.
 *
 * Two separate aliases rather than one combined union, because `Exclude` yields
 * `never` when the sets already agree, and a written union of two `never`s is
 * reported by the linter as a duplicated constituent. Asserting each direction
 * on its own says exactly what it means and, when it fails, tells you which
 * direction broke.
 *
 * Whole-object assignability is deliberately NOT asserted here. Zod's inferred
 * output differs from a deeply-readonly, `exactOptionalPropertyTypes`-aware
 * contract in representation only: `z.record` widens index types, and optional
 * properties are inferred as `T | undefined` rather than `T`. A structural
 * `extends` cannot distinguish that from a real mistake, so it fails for reasons
 * that say nothing about correctness — and reports only an opaque `false`.
 *
 * The field-level guarantee is enforced where it is load-bearing instead:
 * `validate.ts` passes `parsed.data` to a `DoctorResult`-typed function, so a
 * genuine divergence fails to compile at the boundary that consumes it, right
 * next to the code that would be wrong.
 */
export type ResultDeclaresEveryContractField = Expect<
  IsNever<MissingFromResultSchema>
>;
export type ResultAddsNoUndocumentedField = Expect<
  IsNever<ExtraInResultSchema>
>;
export type ReportDeclaresEveryContractField = Expect<
  IsNever<MissingFromReportSchema>
>;
export type ReportAddsNoUndocumentedField = Expect<
  IsNever<ExtraInReportSchema>
>;

/**
 * Diagnostic only, never an assertion.
 *
 * Hover `ResultFieldMismatch` to see which field *names* disagree in type
 * between the schema's output and the contract; it resolves to `never` when they
 * agree. A failing assertion tells you that something is wrong; this tells you
 * where — the difference between a five-minute fix and an afternoon of bisecting
 * types.
 *
 * `undefined` is stripped before comparing, because Zod models an optional
 * property as `T | undefined` while the contract models it as `T`. That is a
 * representation difference, not a mismatch.
 */
export type ResultFieldMismatch = {
  [K in keyof DoctorResult]: K extends keyof z.infer<typeof doctorResultSchema>
    ? Exclude<
        z.infer<typeof doctorResultSchema>[K],
        undefined
      > extends DoctorResult[K]
      ? never
      : K
    : K;
}[keyof DoctorResult];

export type ReportFieldMismatch = {
  [K in keyof DoctorReport]: K extends keyof z.infer<typeof doctorReportSchema>
    ? Exclude<
        z.infer<typeof doctorReportSchema>[K],
        undefined
      > extends DoctorReport[K]
      ? never
      : K
    : K;
}[keyof DoctorReport];

/* -------------------------------------------------------------------------- */
/* Inferred types for consumers that only need the schema                     */
/* -------------------------------------------------------------------------- */

export type DoctorResultFromSchema = z.infer<typeof doctorResultSchema>;
export type DoctorReportFromSchema = z.infer<typeof doctorReportSchema>;
export type DoctorSummaryFromSchema = z.infer<typeof doctorSummarySchema>;
export type SkipReasonFromSchema = z.infer<typeof skipReasonSchema>;
export type RemediationFromSchema = z.infer<typeof remediationSchema>;
