/**
 * Everything the CLI writes to the user.
 *
 * Two streams with two jobs, and the asymmetry is deliberate: standard output carries a command's *result*, standard
 * error carries everything else. A command that failed has no result, so its explanation must not appear where a
 * consumer is reading results — and a successful command must write nothing at all to standard error, or a pipeline's
 * error output becomes noise.
 *
 * Nothing here knows about colour, width or the terminal. That is a rendering decision taken elsewhere, and getting it
 * wrong here would bake an escape code into a `--json` consumer's input.
 *
 * ## The surface, and who calls it
 *
 * | Export | Writes to | Called by |
 * | --- | --- | --- |
 * | `reportResult` | standard output | A command that produced something |
 * | `reportError` | standard error | The entry point, once, after a failure |
 * | `reportLines` | nothing | A command, to build the assessment block |
 * | `doctorReportLines` | nothing | A command, to build the outcome block |
 * | `exitCodeFor` | nothing | A command, to decide the status it returns |
 * | `renderOutcome` | nothing | The doctor's report renderer, one outcome at a time |
 * | `renderSummary` | nothing | The doctor's report renderer, for the closing block |
 * | `renderVerdict` | nothing | The doctor's report renderer, for the verdict line alone |
 * | `renderJson` | nothing | The doctor's report renderer, for `--format json` |
 *
 * All but the first two are pure: they take a value and return lines, a document or a status. That is what lets the
 * shape of a report be tested without launching a CLI.
 *
 * ## Why this file contains no logic
 *
 * A barrel that also holds a function is a function nothing measures — `src/**\/index.ts` is excluded from coverage on
 * the grounds that a barrel contains nothing to measure, and a helper placed here would be invisible to the report
 * without anyone noticing. It is also the file least likely to be read closely: an import list looks like plumbing, so
 * a mistake in it survives review that would catch the same mistake one file over.
 */
export { doctorReportLines, exitCodeFor, reportLines } from "./diagnostics.js";

export { reportError } from "./messages.js";
export { reportResult } from "./report.js";

/**
 * The doctor renderers.
 *
 * Re-exported from the folder's own barrel, which is where the one name collision is resolved: `findings.ts` and
 * `summary.ts` both export a `renderOutcome`, and the folder renames the second to `renderVerdict` on the way out. That
 * rename is visible here rather than hidden, because a caller asking for "the outcome renderer" and receiving the
 * counts line is the kind of mistake this list is supposed to prevent.
 *
 * `renderJson` is the machine-readable half. It is deliberately *not* named `renderReport` or similar: there is one
 * JSON producer for this command, and giving it a generic name would invite a second one.
 */
export {
  DOCTOR_REPORT_SCHEMA_VERSION,
  renderJson,
  renderOutcome,
  renderSummary,
  renderVerdict,
} from "./doctor/index.js";

export type { SummaryInput } from "./doctor/index.js";

/**
 * What is deliberately *not* exported.
 *
 * The layout module — `createLayout`, `resolveColourPreference`, `COLUMNS`, `padEnd`, `fit`, `wrapText` and the two
 * presentation tables — stays inside `./doctor/`. Those are the mechanics of one report's presentation, and promoting
 * them here would make every measurement constant part of the CLI's surface, to be depended on by files with no
 * business knowing how wide a column is. `./streams.ts` imports what it needs from `./doctor/layout.js` directly, which
 * is the one place that legitimately does.
 */
