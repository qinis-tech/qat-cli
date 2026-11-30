/**
 * Public surface of the diagnostic result model.
 *
 *   contracts.ts    types and closed sets. Import anywhere; no behaviour.
 *   factories.ts    the ONLY way to construct a result. Invariants enforced here.
 *   validate.ts     inspection for data from outside (JSON, storage, fixtures).
 *   summarise.ts    counting and the run verdict. One producer of each.
 *   serialise.ts    deterministic, redacted, ordered JSON. Bytes, not writes.
 *   schema.ts       Zod shape validation for the runtime boundary.
 *   json-schema.ts  the published, language-independent contract.
 *   sanitise.ts     deliberately NOT re-exported — see the note below.
 *
 * Exports are explicit rather than `export *`: a barrel of wildcards publishes
 * every helper anyone ever adds, and a public surface that grows by accident
 * cannot be versioned or reasoned about. If something belongs in the contract,
 * it is listed here by hand.
 */

// Imported locally as well as re-exported below. An `export … from` statement
// publishes a name to consumers without creating a binding in this module, and
// the deprecated alias at the bottom needs one.
import type { DoctorResult } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Contract: types, closed sets, constants                                    */
/* -------------------------------------------------------------------------- */

export type {
  CheckId,
  CheckIdentity,
  DiagnosticCategory,
  DiagnosticEvidence,
  DiagnosticMetadata,
  DiagnosticSeverity,
  DiagnosticStatus,
  DoctorOutcome,
  DoctorReport,
  DoctorResult,
  DoctorSummary,
  JsonPrimitive,
  JsonValue,
  Remediation,
  SkipReason,
} from "./contracts.js";

export {
  CHECK_ID_PATTERN,
  DIAGNOSTIC_CATEGORIES,
  DIAGNOSTIC_SCHEMA_VERSION,
  DIAGNOSTIC_SEVERITIES,
  DIAGNOSTIC_STATUSES,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Construction                                                               */
/* -------------------------------------------------------------------------- */

export {
  errorFromThrown,
  fail,
  MESSAGE_MAX_LENGTH,
  pass,
  skip,
  warn,
} from "./factories.js";

export type {
  ErrorInput,
  FailInput,
  PassInput,
  SkipInput,
  WarnInput,
} from "./factories.js";

/* -------------------------------------------------------------------------- */
/* Validation of external data                                                */
/* -------------------------------------------------------------------------- */

export { MAX_ISSUES, validateReport, validateResult } from "./validate.js";

export type {
  ValidationCode,
  ValidationIssue,
  ValidationResult,
} from "./validate.js";

/* -------------------------------------------------------------------------- */
/* Aggregation                                                                */
/* -------------------------------------------------------------------------- */

export {
  compareResults,
  emptySummary,
  orderResults,
  outcomeOf,
  summarise,
} from "./summarise.js";

/* -------------------------------------------------------------------------- */
/* Serialisation                                                              */
/* -------------------------------------------------------------------------- */

export {
  byteLength,
  normaliseReport,
  serialise,
  toSerialisableReport,
  toSerialisableResult,
  toSerialisableSummary,
} from "./serialise.js";

export type { SerialiseOptions } from "./serialise.js";

/* -------------------------------------------------------------------------- */
/* Runtime and published schemas                                              */
/* -------------------------------------------------------------------------- */

// Exported for the two callers that legitimately need a shape check without
// constructing a result: the runner (rejecting a rule's output) and tooling that
// ingests reports produced elsewhere. Rule authors should use the factories.
export { doctorReportSchema, doctorResultSchema } from "./schema.js";

export type {
  DoctorReportFromSchema,
  DoctorResultFromSchema,
  DoctorSummaryFromSchema,
  RemediationFromSchema,
  SkipReasonFromSchema,
} from "./schema.js";

export {
  DIAGNOSTIC_JSON_SCHEMAS,
  DIAGNOSTIC_SCHEMA_FILE_NAMES,
  doctorReportJsonSchema,
  doctorResultJsonSchema,
} from "./json-schema.js";

/* -------------------------------------------------------------------------- */
/* Migration                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * @deprecated Use `DoctorResult`.
 *
 * Temporary alias so existing rules, formatters and tests keep compiling while
 * they migrate one at a time. Renaming across twenty files in a single commit
 * turns a one-day contract change into an unreviewable merge conflict.
 *
 * Delete this — and nothing else — once no module imports the old name.
 */
export type DiagnosticFinding = DoctorResult;
