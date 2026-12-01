/**
 * Public surface of the doctor renderers.
 *
 * Re-exports only — no functions, no composition, no constants. The convention next door applies here for the same
 * reason it applies to `src/cli/output/index.ts`: barrels are excluded from coverage on the grounds that a barrel
 * contains nothing to measure, and a helper placed here would be invisible to the report.
 *
 * | Sibling | Holds |
 * | --- | --- |
 * | `layout.ts` | Geometry, the status and severity tables, tone painting, wrapping. Internal — see below. |
 * | `findings.ts` | One outcome as lines: header, code, explanation, evidence, remedy. |
 * | `summary.ts` | Counts, the run's verdict, and the "nothing was verified" caveat. |
 * | `json.ts` | The machine-readable document and its schema version. |
 *
 * ## The one colliding name
 *
 * `findings.ts` and `summary.ts` both export `renderOutcome`, because they mean different things by it: the first
 * renders one *outcome* from the catalogue, the second renders the run's *verdict* from its counts. Two exports of
 * one name cannot both leave this folder, so the verdict is re-exported as `renderVerdict` below.
 *
 * That is a rename at the boundary, not a fix. The fix is to rename it at the source, since "outcome" already means
 * something specific and adjacent in this codebase — a `CheckOutcome` — and a function that renders counts should not
 * share a word with one that renders a row.
 */
export { renderJson, DOCTOR_REPORT_SCHEMA_VERSION } from "./json.js";

/**
 * Rendering one outcome.
 *
 * `renderRemediation` and `renderEvidence` are exported alongside it because they are the two blocks with rules of
 * their own — an unwrapped command, a bounded evidence line — and both are cheaper to test directly than through a
 * whole row.
 */
export {
  formatDuration,
  renderEvidence,
  renderOutcome,
  renderRemediation,
} from "./findings.js";

/**
 * Rendering the block that ends a run.
 *
 * `renderVerdict` is the aliased `renderOutcome` described above; it takes the counts and the caller's verdict, not a
 * report, because the report does not carry either.
 */
export {
  renderNothingVerifiedNote,
  renderSummary,
  renderTotals,
  renderOutcome as renderVerdict,
} from "./summary.js";

export type { SummaryInput } from "./summary.js";

/**
 * What is deliberately *not* exported.
 *
 * The layout module stays internal. `createLayout`, `COLUMNS`, `padEnd`, `fit`, `wrapText` and the two presentation
 * tables are the mechanics of one report's presentation; exporting them would make every measurement constant part of
 * the CLI's surface, to be depended on by files with no business knowing how wide a column is. `src/cli/output/streams.ts`
 * imports what it needs from `./doctor/layout.js` directly, which is the one place that legitimately does.
 *
 * Nothing here imports `diagnostics/**` either. Every type these renderers take comes from `core/application/checks`,
 * because that is where the report's shape is published — and if a future export here would need more than that, the
 * answer is a port rather than an import.
 */
