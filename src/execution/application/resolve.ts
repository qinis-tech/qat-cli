/**
 * Precedence resolution.
 *
 * Turns loose input into a complete candidate: every option is chosen, every default
 * applied, nothing yet judged. The order is fixed and documented —
 *
 *     user option  >  selected environment profile  >  resolved configuration  >  default
 *
 * — and the winner is recorded per option so a run can always be explained afterwards.
 * Four rules keep that explanation trustworthy:
 *
 *   • **Only omissions are defaulted.** A supplied `0`, `false` or `false`-like value
 *     is a decision and is carried through untouched.
 *   • **Selections are replaced, never merged.** One source wins outright, so re-running
 *     is reproducible from the recorded provenance.
 *   • **Resolved things are carried, not recomputed.** The environment arrives already
 *     reduced to one profile, with its variables and redacting secret container; passing
 *     it through keeps exactly one redaction path in the tool.
 *   • **Decisions are owned, not aliased.** An option the resolver chose — the browser, the
 *     selection — is copied into the candidate, because a candidate that shared structure
 *     with a module-level default would read as a value and behave as a view. A resolution
 *     is the opposite case and is still passed through by reference; the distinction is
 *     deliberate rather than inconsistent.
 *
 * Pure by construction: no clock read, no filesystem, no `process.env`. Time arrives as
 * an argument, which is what makes the whole pipeline deterministic under test.
 */
import type { SpecSelection } from "../../core/domain/execution.js";
import type {
  ExecutionRequestIssue,
  ExecutionRequestProvenance,
  OptionSource,
} from "../domain/contracts.js";
import { EXECUTION_DEFAULTS } from "../domain/defaults.js";
import {
  APPROVED_CYPRESS_ARGUMENTS,
  RESERVED_FLAG_OWNERS,
  isApprovedCypressFlag,
  isFlagToken,
  isReservedCypressFlag,
} from "../domain/policy.js";
import type { ReservedCypressFlag } from "../domain/policy.js";

import type {
  CypressArgumentCandidate,
  ExecutionRequestCandidate,
  ExecutionRequestInput,
  ExecutionResolution,
  ResolvedExecutionOptions,
} from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Choosing a value                                                            */
/* -------------------------------------------------------------------------- */

/** A winning value together with the layer that supplied it. */
interface Chosen<T> {
  readonly value: T;
  readonly source: OptionSource;
}

/**
 * Precedence ranking, highest first.
 *
 * Declared as data so `combineSources` cannot disagree with the documentation, and so
 * the ranking can be asserted directly in a test. `environment-profile` never wins an
 * execution option — it ranks here because it *is* the origin of the environment
 * fields, and one ordered list is easier to reason about than two partial ones.
 */
const SOURCE_PRECEDENCE: readonly OptionSource[] = [
  "user",
  "environment-profile",
  "configuration",
  "default",
];

/**
 * Picks the first supplied value and reports which layer won.
 *
 * `supplied` is compared against `undefined` only: user options are optional by type,
 * so `null` never reaches this function from that side, and treating a genuine `0` or
 * `false` as "absent" is exactly the falsy-coalescing bug this helper exists to
 * prevent.
 */
function chooseOption<T>(
  supplied: T | undefined,
  configured: T | null,
  fallback: T,
): Chosen<T> {
  if (supplied !== undefined) {
    return { value: supplied, source: "user" };
  }

  if (configured !== null) {
    return { value: configured, source: "configuration" };
  }

  return { value: fallback, source: "default" };
}

/**
 * Reduces several per-field origins into the single origin of a compound option.
 *
 * The `options` key covers five fields, so it has to report where the *strongest*
 * contributing value came from — otherwise "retries came from the default but the user
 * asked for `failFast`" would be recorded as `default` and would blame the wrong layer
 * the first time somebody reads the record to explain a run.
 */
function combineSources(...sources: readonly OptionSource[]): OptionSource {
  return sources.reduce<OptionSource>(
    (winner, candidate) =>
      SOURCE_PRECEDENCE.indexOf(candidate) < SOURCE_PRECEDENCE.indexOf(winner)
        ? candidate
        : winner,
    "default",
  );
}

/* -------------------------------------------------------------------------- */
/* Pairing approved arguments                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Describes a reserved flag as an action rather than as an internal field name.
 *
 * `--key` is the reason this exists: its owner is `resolvedEnvironment`, which no user
 * can set, so a message telling them to "use the resolvedEnvironment option" would be
 * technically accurate and practically useless.
 */
function describeReservedFlag(flag: ReservedCypressFlag): string {
  return RESERVED_FLAG_OWNERS[flag] === "resolvedEnvironment"
    ? `${flag} is a credential; declare it as a secret in the selected environment.`
    : `${flag} is derived from the "${RESERVED_FLAG_OWNERS[flag]}" option and cannot be passed directly.`;
}

/**
 * The index of the last token a refused flag is allowed to consume.
 *
 * A refused flag may still have been written with a value. Skipping that value keeps one
 * mistake to one issue: the token after `--spec` belongs to the flag that was just
 * refused, and re-reporting it as "a value belonging to no flag" sends the reader looking
 * for an argument they never wrote. Whether an *unknown* flag takes a value cannot be
 * known here, and a bounded guess is still better than a second, wrong error.
 */
function skipTrailingValue(tokens: readonly string[], index: number): number {
  const next = tokens[index + 1];
  return next !== undefined && !isFlagToken(next) ? index + 1 : index;
}

/**
 * Pairs a raw argv slice with the approved argument policy.
 *
 * Structural work only — flag, value, origin — because this is the one stage that knows
 * where a flag ended and its value began. Value *shape* is checked by the schema
 * afterwards; splitting the two keeps this function small and each failure reported
 * exactly once.
 *
 * The token stream is consumed explicitly (`index` is advanced by two for a flag with a
 * value), so a switch such as `--parallel` can never swallow the next flag as its value
 * — the failure mode that turns `--parallel --tag smoke` into a run with no tags.
 */
export function pairApprovedArguments(
  tokens: readonly string[],
  source: OptionSource,
): {
  readonly arguments: readonly CypressArgumentCandidate[];
  readonly issues: readonly ExecutionRequestIssue[];
} {
  const paired: CypressArgumentCandidate[] = [];
  const issues: ExecutionRequestIssue[] = [];
  const seen = new Set<string>();

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? "";
    const path = `arguments[${index}]`;

    if (!isFlagToken(token)) {
      issues.push({
        code: "argument-not-a-flag",
        path,
        message:
          "Expected a flag such as --tag; a value must follow the flag it belongs to.",
        source,
      });
      continue;
    }

    if (token.includes("=")) {
      issues.push({
        code: "argument-inline-value",
        path,
        message:
          "Pass the value as the following token instead of writing --flag=value.",
        source,
      });
      continue;
    }

    if (isReservedCypressFlag(token)) {
      issues.push({
        code: "argument-reserved",
        path,
        message: describeReservedFlag(token),
        source,
      });
      // `--spec cypress/e2e/login.cy.ts` is one mistake, not two: the path belongs to the flag just refused.
      index = skipTrailingValue(tokens, index);
      continue;
    }

    if (!isApprovedCypressFlag(token)) {
      issues.push({
        code: "argument-unknown",
        path,
        message: `${token} is not an approved Cypress flag.`,
        source,
      });
      index = skipTrailingValue(tokens, index);
      continue;
    }

    if (seen.has(token)) {
      issues.push({
        code: "argument-duplicate",
        path,
        message: `${token} was supplied more than once.`,
        source,
      });
    }
    seen.add(token);

    const policy = APPROVED_CYPRESS_ARGUMENTS[token];

    if (!policy.requiresValue) {
      const next = tokens[index + 1];
      if (next !== undefined && !isFlagToken(next)) {
        issues.push({
          code: "argument-value-unexpected",
          path,
          message: `${token} does not accept a value; remove the following token.`,
          source,
        });
        index += 1;
      }
      paired.push({ flag: token, value: null, source });
      continue;
    }

    const next = tokens[index + 1];
    if (next === undefined || isFlagToken(next)) {
      issues.push({
        code: "argument-value-missing",
        path,
        message: `${token} requires a value.`,
        source,
      });
      continue;
    }

    paired.push({ flag: token, value: next, source });
    index += 1;
  }

  return { arguments: paired, issues };
}

/* -------------------------------------------------------------------------- */
/* Resolution                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Copies a selection so the candidate owns its patterns.
 *
 * Exhaustive rather than a spread: `{ ...selection }` compiles, but spreading a union
 * starts widening the moment a member gains an optional field, and `specPatterns` needs
 * copying anyway — otherwise the candidate would alias the frozen empty array in the
 * defaults table.
 */
function copySelection(selection: SpecSelection): SpecSelection {
  switch (selection.kind) {
    case "all":
      return { kind: "all" };
    case "suite":
      return { kind: "suite", suite: selection.suite };
    case "spec":
      return { kind: "spec", specPattern: selection.specPattern };
    case "specs":
      return { kind: "specs", specPatterns: [...selection.specPatterns] };
  }
}

/**
 * Resolves every option from loose input to a complete candidate.
 *
 * `requestedAt` is passed in rather than read here: the caller owns time, tests own
 * determinism, and this function stays a value transformation.
 */
export function resolveExecutionCandidate(
  input: ExecutionRequestInput,
  requestedAt: string,
): ExecutionResolution {
  const { user, configuration } = input;

  const mode = chooseOption(
    user.mode,
    configuration.mode,
    EXECUTION_DEFAULTS.mode,
  );

  /**
   * Typed and normalised explicitly: a user supplying only a browser name leaves
   * `channel` undefined, while the contract requires an explicit `null`. Folding that
   * difference here keeps `undefined` out of the candidate, where it would be
   * indistinguishable from "not provided".
   */
  const browser = chooseOption<{
    readonly name: string;
    readonly channel: string | null;
  }>(
    user.browser === undefined
      ? undefined
      : { name: user.browser.name, channel: user.browser.channel ?? null },
    configuration.browser,
    EXECUTION_DEFAULTS.browser,
  );

  const cypressConfigFile = chooseOption(
    user.cypressConfigFile,
    configuration.cypressConfigFile,
    EXECUTION_DEFAULTS.cypressConfigFile,
  );

  const argumentTokens = chooseOption(
    user.arguments,
    configuration.arguments,
    EXECUTION_DEFAULTS.arguments,
  );

  const timeoutMs = chooseOption(
    user.timeoutMs,
    configuration.timeoutMs,
    EXECUTION_DEFAULTS.options.timeoutMs,
  );
  const terminationGraceMs = chooseOption(
    user.terminationGraceMs,
    configuration.terminationGraceMs,
    EXECUTION_DEFAULTS.options.terminationGraceMs,
  );
  const retries = chooseOption(
    user.retries,
    configuration.retries,
    EXECUTION_DEFAULTS.options.retries,
  );
  const failFast = chooseOption(
    user.failFast,
    configuration.failFast,
    EXECUTION_DEFAULTS.options.failFast,
  );
  const collectEvidence = chooseOption(
    user.collectEvidence,
    configuration.collectEvidence,
    EXECUTION_DEFAULTS.options.collectEvidence,
  );

  /**
   * The selection is a run decision, never a configuration default: there is
   * deliberately no `configuration.specSelection` to fall back to, so the only layers
   * that can decide are the user and the contract default.
   */
  const specSelection = chooseOption(
    user.specSelection,
    null,
    EXECUTION_DEFAULTS.specSelection,
  );

  const paired = pairApprovedArguments(
    argumentTokens.value,
    argumentTokens.source,
  );

  const options: ResolvedExecutionOptions = {
    timeoutMs: timeoutMs.value,
    terminationGraceMs: terminationGraceMs.value,
    retries: retries.value,
    failFast: failFast.value,
    collectEvidence: collectEvidence.value,
  };

  /**
   * Typed explicitly so completeness is enforced: a new option key cannot be added to
   * the contract without every request having to record its origin.
   *
   * Both environment keys are recorded as `environment-profile` because the origin of
   * those values *is* the selected profile. Which layer picked that profile — a flag or
   * the configured default — is already reported by the environment resolver, and
   * inferring it again here would only be a guess dressed up as provenance.
   */
  const provenance: ExecutionRequestProvenance = {
    environment: "environment-profile",
    resolvedEnvironment: "environment-profile",
    mode: mode.source,
    browser: browser.source,
    specSelection: specSelection.source,
    cypressConfigFile: cypressConfigFile.source,
    arguments: argumentTokens.source,
    options: combineSources(
      timeoutMs.source,
      terminationGraceMs.source,
      retries.source,
      failFast.source,
      collectEvidence.source,
    ),
  };

  /**
   * Also typed explicitly, so the candidate cannot quietly drift from the request shape
   * the schema validates. An environment id that was never reported becomes `''`, which
   * the schema turns into `environment-missing` rather than a throw.
   *
   * Two fields are copied rather than referenced — the browser and the selection — because
   * both are *decisions this function made* and either could otherwise be the very object
   * the defaults table exports. `resolvedEnvironment` is the opposite case and stays a
   * reference: it is a resolution produced upstream, and copying it would let this module
   * drift from what the environment layer actually decided.
   */
  const candidate: ExecutionRequestCandidate = {
    executionId: input.executionId,
    requestedAt,
    projectRoot: input.projectRoot,
    environment: input.environment.id ?? "",
    resolvedEnvironment: input.environment.resolved,
    mode: mode.value,
    browser: { name: browser.value.name, channel: browser.value.channel },
    specSelection: copySelection(specSelection.value),
    options,
    cypressConfigFile: cypressConfigFile.value,
    arguments: paired.arguments,
    provenance,
  };

  return { candidate, issues: paired.issues };
}
