/**
 * Bridge — not a definition, and not long for this world.
 *
 * Every diagnostic name below is defined once, in `core/application/checks.ts`,
 * and used by the catalogue, the runner, the orchestrator and the presentation
 * layer. This module re-exports those definitions so that the model files in
 * this folder can be retargeted one at a time; it holds no shape of its own and
 * must never grow one.
 *
 * Two vocabularies for one idea produce compile errors that describe a
 * disagreement between files rather than a mistake in the code that reported
 * them — `CheckStatus.'passed'` is not assignable to a second, retired
 * `DiagnosticStatus.'PASS'`. One definition removes that class of error
 * entirely, which is why nothing here is aliased or wrapped.
 *
 * Two deliberate absences, each worth a sentence because each looks like a loss:
 *
 *  • **No five-level impact scale.** Checks declare `error`, `warning` or
 *    `information` — the vocabulary the product specification names. A second
 *    scale meant every consumer carried a translation table, and a translation
 *    table is a place for two correct-looking answers to disagree.
 *
 *  • **No structured remediation.** `CheckFinding.remediation` is a string
 *    today. Where a richer shape is worth having, it belongs in the finding's
 *    own type, agreed with the layer that writes those sentences — not declared
 *    here, forcing checks to produce something no renderer accepts yet.
 *
 * The JSON value types have moved to `core/domain/evidence.ts`, beside the
 * evidence they describe, and are re-exported here only until the last importer
 * follows them.
 *
 * @deprecated Import from `core/application/checks.js` (and
 * `core/domain/evidence.js` for the JSON types). This module is deleted once no
 * file under `src/diagnostics/models/` imports it — check with:
 *
 *     grep -rn "from '\./contracts" src/diagnostics/models
 */

/* -------------------------------------------------------------------------- */
/* Re-exported vocabulary — the real definitions, not copies                  */
/* -------------------------------------------------------------------------- */

/**
 * @deprecated Import from `core/application/checks.js`.
 *
 * Re-exports, not aliases: each name has exactly one definition, and it is the
 * one the catalogue and the engine use. If a shape changes, it changes there
 * and every consumer of this bridge follows automatically.
 */
export {
  CheckSkipReason,
  CheckStatus,
  failedChecks,
  isBlocked,
} from "../../core/application/checks.js";

/** @deprecated Import these types from `core/application/checks.js`. */
export type {
  CheckCategory,
  CheckFinding,
  CheckId,
  CheckOutcome,
  CheckSeverity,
  DoctorReport,
} from "../../core/application/checks.js";

/* -------------------------------------------------------------------------- */
/* Moved, not owned                                                           */
/* -------------------------------------------------------------------------- */

/**
 * @deprecated Import from `core/domain/evidence.js`.
 *
 * Kept as a re-export rather than a copy so there is still exactly one
 * definition; a second copy is how evidence encoders start disagreeing about
 * whether `undefined` is legal.
 */
export type { JsonPrimitive, JsonValue } from "../../core/domain/evidence.js";
