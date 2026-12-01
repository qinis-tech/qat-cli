/**
 * Retired model — a bridge, not a definition.
 *
 * This module used to define a complete diagnostic result contract: statuses,
 * severities, categories, `DoctorResult`, `DoctorReport`, skip reasons, a
 * remediation shape and a schema version.
 *
 * Every one of those already exists in `core/application/checks.ts`, written for
 * the same purpose and used by the catalogue, the runner and the orchestrator.
 * Two definitions of one idea do not coexist politely: they produce compile
 * errors that read like nonsense — `CheckOutcome` is not assignable to
 * `DoctorResult`, `CheckStatus.'passed'` is not assignable to
 * `DiagnosticStatus.'PASS'` — and those errors describe a disagreement between
 * two files rather than a mistake in the code that reported them.
 *
 * The two vocabularies also differ in ways that are not cosmetic:
 *
 * | Here (retired)                     | There (in use)                          |
 * | ---------------------------------- | --------------------------------------- |
 * | `PASS / WARN / FAIL / SKIP / ERROR`| `passed / warned / failed / skipped`    |
 * | no equivalent for a crashed check  | a throw becomes `skipped` with a cause  |
 * | `CRITICAL…INFO` impact scale       | `error / warning / information`         |
 * | seven coarse categories            | eight categories, including `package-manager` |
 * | `DoctorReport { results, summary, outcome }` | `DoctorReport { outcomes }`   |
 *
 * ## Where each removed name now lives
 *
 * | Removed here                | Use instead                                        |
 * | --------------------------- | -------------------------------------------------- |
 * | `DiagnosticStatus`          | `CheckStatus`                                       |
 * | `DiagnosticSeverity`        | `CheckSeverity`                                     |
 * | `DiagnosticCategory`        | `CheckCategory`                                     |
 * | `CheckIdentity`             | the `check`/`category` fields on `CheckOutcome`     |
 * | `SkipReason`                | `CheckSkipReason` plus the outcome's `explanation`   |
 * | `DoctorResult`              | `CheckOutcome`                                      |
 * | `DoctorSummary`             | `summarise()` in `./summarise.js`                   |
 * | `DoctorOutcome`             | `blocksRun()` / `isBlocked()`                       |
 * | `DoctorReport`              | `DoctorReport` — `{ outcomes }`, from core          |
 * | `Remediation` (object)      | `CheckFinding.remediation`, which is a string today |
 * | `DIAGNOSTIC_STATUSES`, `DIAGNOSTIC_SEVERITIES`, `DIAGNOSTIC_CATEGORIES` | the `CheckStatus`, `CheckSeverity`, `CheckCategory` constant objects |
 * | `CHECK_ID_PATTERN`          | nothing: `CheckId` is a closed union of dotted slugs (`runtime.node-version`), not `DEP-002` |
 * | `DIAGNOSTIC_SCHEMA_VERSION` | nothing yet: the report carries no version field    |
 *
 * Two rows deserve a sentence each, because each will feel like a loss.
 *
 * **Severity.** The five-level impact scale was invented here and never reached
 * the catalogue, whose checks declare `error`, `warning` or `information` — the
 * vocabulary the product specification names. Keeping both meant every consumer
 * translated between them, and a translation table is a place for two
 * correct-looking answers to disagree.
 *
 * **Remediation.** `CheckFinding.remediation` is a string today. Modelling a
 * structured remedy — summary, steps, command, documentation link — is a good
 * idea, and it belongs in the finding's own type, agreed with the layer that
 * writes those sentences. Declaring a richer shape here would force every check
 * to produce something no renderer can yet accept.
 *
 * ## Why a bridge rather than a deletion
 *
 * A hard delete breaks `factories.ts`, `validate.ts`, `summarise.ts`,
 * `serialise.ts`, `json-schema.ts` and their tests in one commit, in a diff
 * nobody could review. Re-exporting the real vocabulary lets those files be
 * retargeted or removed one at a time, each with a diff small enough to read.
 *
 * ## What to do next
 *
 * 1. Delete `factories.ts`, `validate.ts`, `serialise.ts`, `json-schema.ts` and
 *    their tests. The engine does not import them: the outcome union enforces the
 *    contract at construction, so there is nothing to audit afterwards.
 * 2. Keep `summarise.ts`, retargeted at `CheckOutcome` — a report still owes its
 *    renderer counts, and that is the one thing core does not provide.
 * 3. Point presentation at `CheckOutcome.status` and `isBlocked()` /
 *    `failedChecks()` instead of `summary` and `outcome`.
 * 4. Delete this file. Its remaining job is the two JSON value types below, which
 *    belong beside whatever builds evidence — not in a model that no longer exists.
 */

/* -------------------------------------------------------------------------- */
/* Re-exported vocabulary — the real definitions, not copies                  */
/* -------------------------------------------------------------------------- */

/**
 * Re-exported from `core/application/checks.ts` so that a file still importing
 * them through this path keeps working during the migration.
 *
 * These are re-exports, not aliases: there is exactly one definition of each, and
 * it is the one the catalogue and the engine use. If a shape needs to change, it
 * changes there, and every consumer of this bridge follows automatically.
 */
export {
  CheckSkipReason,
  CheckStatus,
  isBlocked,
  failedChecks,
} from "../../core/application/checks.js";

export type {
  CheckCategory,
  CheckFinding,
  CheckId,
  CheckOutcome,
  CheckSeverity,
  DoctorReport,
} from "../../core/application/checks.js";

/* -------------------------------------------------------------------------- */
/* The one thing this module still owns                                       */
/* -------------------------------------------------------------------------- */

/** Values that survive `JSON.stringify` unchanged and unambiguously. */
export type JsonPrimitive = string | number | boolean | null;

/**
 * Any JSON-representable value.
 *
 * The restriction is the point: evidence that can only be JSON cannot carry a
 * formatter, a live object or a `Buffer` into a report, so no consumer needs a
 * custom encoder and no diff between two reports is spurious — which matters as
 * soon as someone stores two runs and compares them.
 */
export type JsonValue =
  JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };
