/**
 * What this layer decides, as opposed to what it observes.
 *
 * Three answers, each with exactly one home: the axis the gates divide on, how a
 * validation condition becomes a check status, and which Cypress majors QAT will drive.
 */

import { CheckStatus } from "../../core/application/checks.js";

/**
 * The questions an assessment answers, in the order a report presents them.
 *
 * Ordered here rather than derived from the union upstream: gate output is a map,
 * map order is insertion order, and insertion order must not depend on which
 * requirement happened to be evaluated first. A stable order is what makes two
 * reports diffable and a snapshot test worth writing.
 */
export const ASSESSMENT_OPERATIONS = Object.freeze([
  "inspect",
  "execute",
] as const);

/**
 * How a condition found by this layer becomes a status in the report.
 *
 * Total over the two severities that can be promoted, and **deliberately has no
 * `information` entry**. An observation does not assert anything about the
 * project, so it must not become an outcome that a count, a gate or a verdict can
 * read. Leaving the key out means a caller that has not already excluded
 * observations fails to compile; a `information: null` entry plus a fallback
 * would have let one through as a warning, which is the quiet version of the same
 * mistake.
 *
 * `failed` is only ever reached by an `error` condition, which is the catalogue's
 * rule and the reason a gate needs no severity logic of its own.
 */
export const PROMOTED_STATUS: Readonly<
  Record<"error" | "warning", CheckStatus>
> = Object.freeze({
  error: CheckStatus.Failed,
  warning: CheckStatus.Warned,
});

/**
 * What versions QAT will drive.
 *
 * ## Two numbers, two questions
 *
 * `minimumSupportedMajor` equals the configuration-format floor today and is **restated rather than
 * imported**. One is a fact about a file format: `cypress.config.*` arrived in Cypress 10, so an installation
 * older than that cannot read the file that identified the project. The other is a decision about what this
 * tool supports. They coincide now and will not stay coincident, and a single constant serving both would make
 * the next change to either look like a change to the other.
 *
 * `knownGoodMaximumMajor` is a warning boundary, not a limit. Above it the tool has not been written against
 * that major, and a warning serves the user better than a refusal — a refusal would turn every new Cypress
 * release into an outage.
 *
 * ## Relationship to the adapter's supported range
 *
 * The adapter in `execution/adapters/cypress/compatibility.ts` owns the range QAT *executes* against; this
 * policy owns what the validation layer will *drive*. They answer different questions and both answers belong
 * to a release decision rather than to a rule, so they live in their respective layers and are held in step by
 * the compatibility contract test — the moment one of them moves alone, that test is what notices. If the two
 * ever need to differ, this is the file that records why.
 */
export const CYPRESS_VERSION_POLICY = {
  /** Oldest major that will be driven. Below it, validation refuses. */
  minimumSupportedMajor: 10,
  /** Newest major written against. Above it, validation warns and proceeds. */
  knownGoodMaximumMajor: 13,
} as const;
