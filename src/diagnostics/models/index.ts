/**
 * Public surface of the diagnostics model layer.
 *
 * ## What this layer is now
 *
 *   contracts.ts    a bridge: re-exports core's vocabulary, plus the JSON value types that live nowhere else
 *   summarise.ts    counting, and the two decisions that follow from it
 *   <check>.ts      one evidence shape per check family — node-runtime, package-manager, directory, environment,
 *                   qat-configuration, cypress-health, cypress-config
 *
 * What it is *not* any more is a result model. There is no `DoctorResult`, no factory that constructs one, no schema that
 * validates it, and no serialiser that writes it — a check returns a `CheckVerdict`, the runner maps it to core's
 * `CheckOutcome`, and the report is core's `DoctorReport`. Everything this barrel used to publish for that model went with
 * it, which is why the list below is short enough to read in one glance.
 *
 * ## Why the per-check evidence shapes are not exported here
 *
 * Each is the vocabulary of exactly one check family, read by exactly the rules that decide it: `NodeRuntimeFacts` by one
 * rule, `PackageManagerFacts` by one, the two Cypress groups by three between them. A barrel that published all seven would
 * be a list nobody could call a contract — it would say "everything the model layer knows", which is not a promise, and it
 * would turn every new check into an addition to a public surface.
 *
 * A rule imports the shape it reads, from the module that owns it. That import is the dependency, and it is visible in the
 * diff where it belongs.
 *
 * ## Exports are explicit rather than wildcards
 *
 * A barrel of `export *` publishes every helper anyone ever adds, and a public surface that grows by accident cannot be
 * versioned or reasoned about. If something belongs here, it is listed by hand — and the list is short enough that its
 * length is itself a design statement.
 */

/* -------------------------------------------------------------------------- */
/* Vocabulary — the real definitions, from their own home                     */
/* -------------------------------------------------------------------------- */

/**
 * Re-exported from `core/application/checks.js` rather than through `./contracts.js`, so this barrel names the origin
 * directly. The bridge module exists for the files still importing it during migration; new code should not route through a
 * module that is scheduled for deletion.
 */
export {
  CheckSkipReason,
  CheckStatus,
  failedChecks,
  isBlocked,
} from "../../core/application/checks.js";

export type {
  CheckCategory,
  CheckFinding,
  CheckId,
  CheckOutcome,
  CheckSeverity,
  DoctorReport,
} from "../../core/application/checks.js";

/**
 * The one thing this layer still owns: values that survive `JSON.stringify` unchanged.
 *
 * The restriction is the point — evidence that can only be JSON cannot carry a formatter, a live object or a `Buffer` into a
 * report, so no consumer needs a custom encoder and no diff between two reports is spurious.
 */
export type { JsonPrimitive, JsonValue } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Aggregation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Counting, and the run's verdict.
 *
 * `summarise` is the only producer of the counts, and `blocksRun` is the only definition of blocking outside core's
 * `isBlocked` — it adds strict mode to it and never re-derives it. Both are exported because a renderer needs the first and
 * a command needs the second, and neither may compute its own.
 */
export { blocksRun, emptySummary, summarise } from "./summarise.js";

/**
 * The shape `summarise` returns.
 *
 * Declared beside its producer rather than in the shared contract: it is a derived value with exactly one implementation, and
 * putting it in the contract file would invite a second one.
 */
export type { CheckSummary } from "./summarise.js";
