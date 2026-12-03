/**
 * Fixtures for the execution request pipeline.
 *
 * Two rules keep this file honest, and both come from the layer barrels:
 *
 *   • **Public surface through the barrel, test seams through the file.** The builder is imported from
 *     `src/execution/index.js`, because that is how production code reaches it. The resolver is imported from
 *     `application/resolve.js` directly, because it is a stage seam the barrel deliberately does not publish — the same
 *     distinction the barrel's own comments draw.
 *   • **A fixture must be able to produce an *invalid* input.** A helper that only ever builds the happy path turns every
 *     negative test into hand-written object literals, and those drift from the contract the moment a field is renamed.
 *     Every `make*` function here takes overrides and applies none of its own cleverness to them.
 *
 * Nothing here asserts. These are values and small functions; the assertions live in the test files, which keeps a
 * failure's stack trace pointing at the test that made the claim rather than at a helper.
 */
import type { Clock } from "../../src/core/application/ports.js";
import type { ResolvedExecutionEnvironment } from "../../src/core/domain/execution.js";
import { BaseUrlSource } from "../../src/core/domain/execution.js";
import { ResolvedSecrets } from "../../src/core/domain/secret-values.js";
import type {
  ExecutionConfigurationValues,
  ExecutionRequestCandidate,
  ExecutionRequestInput,
  ExecutionUserOptions,
} from "../../src/execution/application/contracts.js";
import { resolveExecutionCandidate } from "../../src/execution/application/resolve.js";
import type {
  CypressExecutionRequest,
  ExecutionRequestOutcome,
} from "../../src/execution/domain/contracts.js";
import { buildExecutionRequest } from "../../src/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Time                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * The instant every fixture is stamped with.
 *
 * Exported so an assertion can quote it rather than recompute it, and fixed so two builds from the same input differ in
 * nothing at all — which is what makes a determinism assertion a single `toEqual`.
 */
export const FIXED_TIMESTAMP = "2026-12-03T05:00:00.000Z";

/**
 * A clock that never moves.
 *
 * Both members are present because `Clock` is one port with two readings and a one-member fake is not a `Clock`. The
 * builder reads `now()` and never `monotonicMs()`, so the second returns `0` — a test that needs real durations supplies
 * its own clock rather than persuading this one to pretend.
 */
export const fixedClock: Clock = Object.freeze({
  now: () => new Date(FIXED_TIMESTAMP),
  monotonicMs: () => 0,
});

/**
 * A clock that returns an unusable instant.
 *
 * Exists so "the clock is broken" is a one-line test instead of an unreachable branch. The builder must answer with a
 * `requested-at-invalid` issue and must not throw; a provider that threw here would make the refusal path untestable
 * through the public entry point.
 */
export const brokenClock: Clock = Object.freeze({
  now: () => new Date(Number.NaN),
  monotonicMs: () => 0,
});

/* -------------------------------------------------------------------------- */
/* Environment                                                                 */
/* -------------------------------------------------------------------------- */

/** Resolved secrets from a plain record, so a fixture reads like the profile it stands in for. */
export function resolvedSecrets(
  entries: Readonly<Record<string, string>>,
): ResolvedSecrets {
  return ResolvedSecrets.from(Object.entries(entries));
}

/**
 * A resolved environment profile with a real target.
 *
 * `Configuration` as the source rather than `None`, because the common case is a project that selected a profile — and a
 * fixture that starts from `None` makes every test spell out a source it does not care about.
 */
export function stagingEnvironment(
  overrides: Partial<ResolvedExecutionEnvironment> = {},
): ResolvedExecutionEnvironment {
  return {
    baseUrl: "https://staging.example.test",
    baseUrlSource: BaseUrlSource.Configuration,
    variables: {},
    secrets: ResolvedSecrets.empty(),
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Selections                                                                  */
/* -------------------------------------------------------------------------- */

/** `count` plausible spec selectors, for the cardinality boundaries. */
export function specificationPatterns(
  count: number,
  prefix = "cypress/e2e/spec",
): readonly string[] {
  return Array.from(
    { length: count },
    (_, index) => `${prefix}-${index}.cy.ts`,
  );
}

/* -------------------------------------------------------------------------- */
/* Input                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Overrides for `makeInput`.
 *
 * `configuration` is partial because that is how it is used — a test names the one field it cares about and leaves the
 * rest unprovided, which is exactly the state a real project is often in. `environment` is whole rather than partial,
 * because "no profile was resolved" (`resolved: null`) is a case worth expressing explicitly and a `??` fallback would
 * silently replace it with the staging fixture.
 */
export interface MakeInputOverrides {
  readonly executionId?: string;
  readonly projectRoot?: string;
  readonly user?: ExecutionUserOptions;
  readonly configuration?: Partial<ExecutionConfigurationValues>;
  readonly environment?: ExecutionRequestInput["environment"];
}

/**
 * A minimal input that resolves to a valid request.
 *
 * Every user option is omitted, so a test that asserts defaults is asserting the real table rather than a fixture's
 * opinion of it. Pass `user` to override; pass `configuration` to exercise the second precedence layer.
 */
export function makeInput(
  overrides: MakeInputOverrides = {},
): ExecutionRequestInput {
  return {
    executionId: overrides.executionId ?? "run-20261203-0500",
    projectRoot: overrides.projectRoot ?? "/tmp/qat-project",
    user: overrides.user ?? {},
    configuration: {
      mode: null,
      browser: null,
      cypressConfigFile: null,
      arguments: null,
      timeoutMs: null,
      terminationGraceMs: null,
      retries: null,
      failFast: null,
      collectEvidence: null,
      ...overrides.configuration,
    },
    environment: overrides.environment ?? {
      id: "staging",
      resolved: stagingEnvironment(),
    },
  };
}

/**
 * A candidate, produced by the real resolver.
 *
 * Validation tests need a candidate, and there are two ways to get one: hand-build the shape (which drifts from the
 * contract the moment a field is renamed) or run the resolver (which cannot drift, because it is the code under test one
 * stage earlier). This is the second.
 *
 * Resolution issues are ignored on purpose: a malformed flag list is a candidate with fewer arguments, and a validation
 * test that passes `arguments: ['--dev']` wants to observe the schema refusing it, not to be stopped at the fixture.
 */
export function makeCandidate(
  overrides: MakeInputOverrides = {},
): ExecutionRequestCandidate {
  return resolveExecutionCandidate(makeInput(overrides), FIXED_TIMESTAMP)
    .candidate;
}

/* -------------------------------------------------------------------------- */
/* Building                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Runs the pipeline with the fixed clock.
 *
 * The clock is a parameter rather than a closed-over constant so the broken-clock case is one argument away, and so a test
 * that supplies its own can control `requestedAt` without touching this helper.
 */
export function build(
  input: ExecutionRequestInput,
  clock: Clock = fixedClock,
): ExecutionRequestOutcome {
  return buildExecutionRequest(input, { clock });
}

/**
 * The sealed request, or a failure that names every refusal.
 *
 * For positive tests only. Throwing with the codes and paths in the message means a fixture that silently stopped being
 * valid shows up as "expected a valid request, received `timeout-out-of-range at options.timeoutMs`" rather than as a
 * confusing `undefined` three assertions later.
 */
export function buildOrFail(
  input: ExecutionRequestInput,
  clock: Clock = fixedClock,
): CypressExecutionRequest {
  const outcome = build(input, clock);

  if (outcome.ok) return outcome.request;

  const detail = outcome.issues
    .map((issue) => `${issue.code} at ${issue.path}`)
    .join("; ");

  throw new Error(`Expected a valid execution request, received: ${detail}`);
}

/** The issue codes of a refusal, in the order the schema produced them. */
export function issueCodes(
  outcome: ExecutionRequestOutcome,
): readonly string[] {
  return outcome.ok ? [] : outcome.issues.map((issue) => issue.code);
}
