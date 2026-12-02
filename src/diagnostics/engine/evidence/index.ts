/**
 * The evidence layer: what a check may read, and how it is obtained before any check runs.
 *
 * ## Two modules, one import path
 *
 *   keys.ts     the closed set of evidence keys, and the guard for the boundaries where one arrives as a string
 *   gather.ts   collecting exactly what a plan requires, once, bounded, with failures captured rather than thrown
 *
 * The barrel exists for one specific reason: `EvidenceKey` is part of the **check contract**. `CheckMetadata` declares
 * `requiresEvidence`, so every rule file and the registry both need the type — and without this file they would each
 * reach into `engine/evidence/keys.js`, which would make a folder that was meant to be an implementation detail into a
 * path rules depend on directly. One import path is also one place to change if the folder is ever reorganised.
 *
 * ## Exports are explicit rather than wildcards
 *
 * `export *` would publish `GatherInput`, `EvidenceLogger` and `CollectionTimedOut` along with everything else, and a
 * public surface that grows by accident cannot be reasoned about. Each name below is a decision:
 *
 *   **Exported** because something outside this folder needs it to state a contract.
 *   **Not exported** because it is an argument shape, an internal signal, or a detail of how collection is implemented.
 *
 * ## What a key is, in one line
 *
 * A key names one **gathered fact set** — not a category, which groups rows in a report, and not a check identifier,
 * which names a question. The mapping to both is many-to-many, which is why neither can be derived from the other. The
 * full argument is at the top of `keys.ts`, and it is worth reading before adding a key.
 */

/* -------------------------------------------------------------------------- */
/* Keys — the vocabulary a check contract is written in                       */
/* -------------------------------------------------------------------------- */

/**
 * The evidence a check may declare it reads.
 *
 * Exported as a type and as a value, because both are needed and they answer different questions: the type constrains
 * `CheckMetadata.requiresEvidence`, and the array gives the plan a canonical order to collect in. A `Set` built from a
 * different list would be a second source of truth — which is exactly what the array is frozen against.
 */
export { EVIDENCE_KEYS } from "./keys.js";
export type { EvidenceKey } from "./keys.js";

/**
 * Narrows a string to a key.
 *
 * For the two boundaries where a key arrives as data rather than as a literal — a check registered from configuration, a
 * stored report being replayed. Everywhere else the union does the work: calling this defensively inside the program
 * would hide a typo the compiler would have caught, which is a strictly worse trade.
 */
export { isEvidenceKey } from "./keys.js";

/* -------------------------------------------------------------------------- */
/* Collection                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Collects every slice the plan declared, once each, in canonical order.
 *
 * Never throws. A collector that rejects, and one that never settles, both come back as entries in the result, because
 * the orchestrator's next move is the same either way: skip the dependents and report the gap. Exceptions here would
 * abort a run that could still answer most of its questions.
 */
export { gatherEvidence } from "./gather.js";

/**
 * Refuses to start when a registered check reads evidence no collector provides.
 *
 * Called once, at composition. This is the line that turns twelve user-visible "evidence not gathered" skips into one
 * startup failure in CI — a defect in the assembly reported where the assembly is, rather than as a clean bill of health
 * for a project nobody examined.
 */
export { assertEvidenceCoverage } from "./gather.js";

/**
 * Raised when coverage is incomplete.
 *
 * Exported because it is a programmer error rather than a command failure, and the top-level handler has to be able to
 * say so instead of blaming the project. Carries the code `QAT-DIAG-EVIDENCE-UNCOVERED`.
 */
export { EvidenceCoverageError } from "./gather.js";

/**
 * What one slice produced.
 *
 * The orchestrator narrows on `ok` for every check it runs, so the shape has to be nameable outside this folder. Its
 * failure members are deliberately not collapsed: `no-collector`, `failed` and `timed-out` all become the same
 * `input-unavailable` skip, but they are three different sentences in the report and three different codes in the log.
 */
export type { Gathered } from "./gather.js";

/**
 * One slice of gathered facts, and the function that produces it.
 *
 * Composition builds a `Map` of these and hands it to the orchestrator; the registry asserts coverage against the same
 * map. Named here because a structural literal at the composition site would give the checker nothing to check.
 */
export type { EvidenceCollector } from "./gather.js";

/**
 * The default per-slice bound, exported because it is a documented number rather than an implementation detail.
 *
 * It appears in the budget discussion in `docs/architecture/diagnostic-orchestration.md` and in a test that pins the
 * default, and a number quoted in prose has to be quotable from the code that enforces it. Collection happens before the
 * loop, so nothing else bounds it — a slice that waited forever would hold the entire run with no per-check timeout to
 * rescue it.
 */
export { DEFAULT_COLLECTION_TIMEOUT_MS } from "./gather.js";

/* -------------------------------------------------------------------------- */
/* Deliberately not exported                                                  */
/* -------------------------------------------------------------------------- */

/**
 * `GatherInput` — the argument shape of `gatherEvidence`.
 *
 * Callers pass an object literal and TypeScript checks it structurally. Publishing the interface would make every new
 * parameter of `gatherEvidence` a change to a shared surface, and the shape has exactly one function it describes.
 *
 * `EvidenceLogger` — the narrow logger port.
 *
 * The application's logger satisfies it without adapting, so nothing outside needs to name it. A caller that wants a
 * fake logger can write one that satisfies the parameter; naming the type would invite a second declaration of the same
 * two fields.
 *
 * `CollectionTimedOut` — the internal signal that separates a bound from a rejection.
 *
 * It never escapes `gather.ts`: by the time a caller sees anything, a timeout is an entry in the `Gathered` map with
 * `kind: "timed-out"`. Exporting the class would invite a caller to catch it, which is a catch that can never fire.
 */
