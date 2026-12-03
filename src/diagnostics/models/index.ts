/**
 * Public surface of the diagnostics model layer.
 *
 * ## What this layer is now
 *
 *   index.ts        this barrel — the list of what the layer offers, written by hand
 *   summarise.ts    counting, and the two decisions that follow from it
 *   verdict.ts      the run's verdict word — derived from the outcomes, never assigned
 *   reconcile.ts    merging the assessment's findings into the engine's outcomes, once
 *   <check>.ts      one evidence shape per check family — node-runtime, package-manager, directory,
 *                   environment, qat-configuration, cypress-health, cypress-config
 *
 * What it is *not* any more is a result model. There is no `DoctorResult`, no factory that constructs one, no schema that
 * validates it, and no serialiser that writes it — a check returns a `CheckVerdict`, the runner maps it to core's
 * `CheckOutcome`, and the report is core's `DoctorReport`. Everything this barrel used to publish for that model went with
 * it, which is why the list below is short enough to read in one glance.
 *
 * Two things the layer no longer owns, not even by re-export:
 *
 *   • the JSON value types, which live in `core/domain/evidence.ts` beside the evidence they describe
 *   • `contracts.ts` itself, which is now a bridge with a deletion order rather than a definition
 *
 * The gate for that second point is a grep, not a memory:
 *
 *     grep -rn "from '\./contracts" src/diagnostics/models
 *
 * When it prints nothing, `contracts.ts` goes, and this barrel loses nothing but a forwarding note.
 *
 * ## Why `blocksRun` and `deriveVerdict` are both here
 *
 * They answer different questions and neither may be re-derived by a caller:
 *
 *   `blocksRun(summary, { strict })`   does anything stop this run?           a boolean
 *   `deriveVerdict({ outcomes })`      which of three words describes it?     the verdict
 *
 * The word is composed *from* the decision, not instead of it: the verdict answers "blocked" only because `blocksRun` did,
 * and adds the one thing a boolean cannot express — the difference between a run with no findings and a run that never
 * established anything. Two definitions of blocking is the defect this layer was rebuilt to remove; two *questions* is what
 * a command and a renderer actually need.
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
 * directly.
 *
 * This is the one place the layer forwards another layer's names, and it is a convenience for the consumers of *this*
 * surface — the command and the renderers — not a second definition. A name with two import paths is a mild version of the
 * defect this layer was rebuilt to remove, so the forwarding earns its keep only while those consumers would otherwise
 * reach into `core` for half their imports.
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
 * Values that survive `JSON.stringify` unchanged — now owned by `core/domain/evidence.ts`.
 *
 * Re-exported from its origin, not through `./contracts.js`: routing new code through a module scheduled for deletion is
 * how bridges become permanent. The restriction is still the point — evidence that can only be JSON cannot carry a
 * formatter, a live object or a `Buffer` into a report, so no consumer needs a custom encoder and no diff between two
 * reports is spurious.
 */
export type { JsonPrimitive, JsonValue } from "../../core/domain/evidence.js";

/* -------------------------------------------------------------------------- */
/* Aggregation                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Counting, and the blocking decision that follows from it.
 *
 * `summarise` is the only producer of the counts, and `blocksRun` is the only definition of blocking outside core's
 * `isBlocked` — it adds strict mode to it and never re-derives it. Both are exported because a renderer needs the first and
 * a command needs the second, and neither may compute its own.
 *
 * `emptySummary` is here for the run that selected no checks at all: a report still owes its renderer a shape, and
 * `undefined` is not one.
 */
export { blocksRun, emptySummary, summarise } from "./summarise.js";

/**
 * The shape `summarise` returns.
 *
 * Declared beside its producer rather than in the shared contract: it is a derived value with exactly one implementation, and
 * putting it in the contract file would invite a second one.
 */
export type { CheckSummary } from "./summarise.js";

/* -------------------------------------------------------------------------- */
/* Verdict                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The verdict word for a completed run: `ready`, `ready-with-warnings` or `blocked`.
 *
 * Exactly one module produces it. The command reads it to choose an exit status, and every renderer reads it to write the
 * `result` line — neither recomputes it, because a verdict that is assigned rather than derived is how a report came to say
 * `ready` while a blocking finding said otherwise and the process exited 2.
 */
export { deriveVerdict } from "./verdict.js";

export type { Verdict } from "./verdict.js";

/**
 * The guard for the invariant the whole command rests on: verdict word, finding list and exit status describe the same run.
 *
 * Asserted where the report is assembled. It throws rather than warns — a divergence is unrecoverable, and continuing would
 * emit output nobody should trust.
 */
export { assertVerdictConsistent } from "./verdict.js";

/**
 * Raised when a recorded verdict contradicts its own outcomes.
 *
 * Carries the code `QAT-DIAG-VERDICT-DIVERGED` so the top-level handler reports it as an internal fault rather than as a
 * project problem. This is a programmer error: the only way to see it is if a future change starts computing the verdict
 * somewhere else.
 */
export { VerdictDivergedError } from "./verdict.js";

/* -------------------------------------------------------------------------- */
/* Reconciliation                                                             */
/* -------------------------------------------------------------------------- */

/**
 * Merges the assessment's findings into the engine's outcomes, once.
 *
 * A run produces findings twice: the assessment describes what the project IS, the engine describes what we LEARNED, and
 * both can report the same condition. The assembly point calls this, and everything downstream — renderer, counts, gates,
 * verdict, exit status — reads only the list it returns. Nothing reads the two inputs again.
 *
 * `promote` and `absorb` are required arguments rather than defaults because a default would be a hidden policy, and a
 * hidden policy is how the two channels drifted apart in the first place.
 */
export { outcomeKey, reconcileFindings } from "./reconcile.js";

/**
 * The shapes reconciliation speaks in.
 *
 * `ReconciliableFinding` is deliberately structural rather than `CheckFinding`: the assessment does not yet emit
 * `CheckFinding`s, and declaring them to be the same would be a lie the reconciler has to maintain. It collapses into
 * `CheckFinding` on the day the assessment does emit one — and the `ignored` list, which records observations that were
 * deliberately not promoted, disappears with it.
 */
export type {
  KeyedOutcome,
  ReconciliableFinding,
  Reconciliation,
} from "./reconcile.js";
