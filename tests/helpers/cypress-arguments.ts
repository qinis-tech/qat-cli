/**
 * Fixtures for the Cypress argument module.
 *
 * Two decisions shape this file.
 *
 * **A request literal, not the request pipeline.** These tests are about turning a
 * validated request into an argument vector. Building the request through
 * `buildExecutionRequest` would drag a clock, a configuration projection and an
 * environment resolution into every argument assertion, so a failure in any of them would
 * look like a failure in argument construction. The request is therefore assembled here
 * from the fields the builder actually reads — and the annotated `const` is what keeps
 * that honest: a field added to `CypressExecutionRequest` breaks this file until the
 * fixture supplies it.
 *
 * **Small named entry points, not one clever one.** Most tests want three things: the
 * argv (assert order and content), the diagnostics (assert a refusal), or the whole vector
 * (assert roles and byte length). `argvFor` and `codesFor` therefore refuse loudly when
 * the build did not go the way the caller assumed, instead of returning an empty array that
 * makes a broken test look like a passing one.
 */
import { ExecutionMode } from "../../src/core/domain/execution.js";
import type {
  CypressArgumentBuildInput,
  CypressArgumentBuildOutcome,
  CypressArgumentVector,
} from "../../src/execution/adapters/cypress/arguments/index.js";
import {
  buildCypressArgumentVector,
  toArgv,
} from "../../src/execution/adapters/cypress/arguments/index.js";
import type {
  CypressArgument,
  CypressExecutionRequest,
} from "../../src/execution/domain/contracts.js";
import { EXECUTION_REQUEST_CONTRACT_VERSION } from "../../src/execution/domain/contracts.js";

type SpecSelection = CypressExecutionRequest["specSelection"];

/* -------------------------------------------------------------------------- */
/* Spec selections                                                            */
/* -------------------------------------------------------------------------- */

/**
 * The four shapes the shared vocabulary allows.
 *
 * Named constructors rather than inline object literals so a test reads as an intention —
 * `specSelection: specs("a.cy.ts", "b.cy.ts")` — and so a change to the union's member
 * names surfaces here once instead of in every test that spelled them out.
 */
const noSelection: SpecSelection = { kind: "all" };

export const allSpecs: SpecSelection = noSelection;

export function suite(name: string): SpecSelection {
  const selection: SpecSelection = { kind: "suite", suite: name };
  return selection;
}

export function spec(pattern: string): SpecSelection {
  const selection: SpecSelection = { kind: "spec", specPattern: pattern };
  return selection;
}

export function specs(...patterns: readonly string[]): SpecSelection {
  const selection: SpecSelection = { kind: "specs", specPatterns: patterns };
  return selection;
}

/* -------------------------------------------------------------------------- */
/* Approved extras                                                            */
/* -------------------------------------------------------------------------- */

/**
 * One approved extra, as the request carries it.
 *
 * `source` is `user` because that is the provenance an extra arrives with when it came from
 * a command line — the only place one can come from.
 */
export function extra(
  flag: CypressArgument["flag"],
  value: string | null = null,
): CypressArgument {
  const argument: CypressArgument = { flag, value, source: "user" };
  return argument;
}

/**
 * An extra the policy is expected to refuse.
 *
 * Reserved and unknown flags are refused *by name*, so testing that refusal requires a flag
 * the type does not admit. The single cast here is confined to fixtures: production code
 * never has a reason to widen a flag, which is why the assertion lives in a test helper
 * rather than in the builder.
 */
export function rawExtra(
  flag: string,
  value: string | null = null,
): CypressArgument {
  const argument: CypressArgument = {
    flag: flag as CypressArgument["flag"],
    value,
    source: "user",
  };
  return argument;
}

/* -------------------------------------------------------------------------- */
/* The request                                                                */
/* -------------------------------------------------------------------------- */

export interface CypressArgumentFixtureOverrides {
  readonly mode?: CypressExecutionRequest["mode"];
  readonly browser?: { readonly name: string; readonly channel: string | null };
  readonly specSelection?: SpecSelection;
  readonly options?: Partial<CypressExecutionRequest["options"]>;
  readonly cypressConfigFile?: string | null;
  readonly arguments?: readonly CypressArgument[];
  readonly resolvedEnvironment?: CypressExecutionRequest["resolvedEnvironment"];
}

/** Options that express no opinion, so `--config` must not appear in a default argv. */
function fixtureOptions(
  overrides: Partial<CypressExecutionRequest["options"]> | undefined,
): CypressExecutionRequest["options"] {
  const options: CypressExecutionRequest["options"] = {
    timeoutMs: 900_000,
    retries: 0,
    failFast: false,
    collectEvidence: false,
    terminationGraceMs: 10_000,
    ...overrides,
  };
  return options;
}

/**
 * Every option's origin, in the ordinary case: the caller stated each one.
 *
 * Written out rather than generated, because the point of provenance in a fixture is that a
 * test can override one entry and see the difference; a generated map would hide the shape
 * the type is checking.
 */
function fixtureProvenance(): CypressExecutionRequest["provenance"] {
  const provenance: CypressExecutionRequest["provenance"] = {
    environment: "user",
    resolvedEnvironment: "user",
    mode: "user",
    browser: "user",
    specSelection: "user",
    cypressConfigFile: "user",
    arguments: "user",
    options: "user",
  };
  return provenance;
}

/**
 * A valid execution request, with only the fields argument construction depends on.
 *
 * Defaults describe the ordinary case: a headless Electron run, no selection beyond the
 * project's own configuration, no configuration-file override, no extras, and options that
 * express no opinion. Anything a test cares about is passed explicitly, which keeps each
 * assertion about one decision.
 *
 * Identifiers and instants are written as plain literals. `ExecutionId`, `IsoTimestamp` and
 * `EnvironmentId` are string aliases in the shared vocabulary, so an annotated `const`
 * checks these values without an assertion — and would still reject a non-string if that
 * ever changed.
 */
export function cypressRequest(
  overrides: CypressArgumentFixtureOverrides = {},
): CypressExecutionRequest {
  const request: CypressExecutionRequest = {
    contractVersion: EXECUTION_REQUEST_CONTRACT_VERSION,
    executionId: "run-20261203-0500",
    requestedAt: "2026-12-03T05:00:00.000Z",
    projectRoot: "/work/app",
    environment: "staging",
    resolvedEnvironment: overrides.resolvedEnvironment ?? null,
    mode: overrides.mode ?? ExecutionMode.Headless,
    browser: overrides.browser ?? { name: "electron", channel: null },
    specSelection: overrides.specSelection ?? noSelection,
    options: fixtureOptions(overrides.options),
    cypressConfigFile: overrides.cypressConfigFile ?? null,
    arguments: overrides.arguments ?? [],
    provenance: fixtureProvenance(),
  };
  return request;
}

/* -------------------------------------------------------------------------- */
/* Building                                                                   */
/* -------------------------------------------------------------------------- */

export interface CypressArgumentBuildContext {
  /** Whether the run records to the dashboard. Absent today, so it defaults to `false`. */
  readonly recording?: boolean;
  readonly recordKeyAvailable?: boolean;
}

/**
 * The builder's input, from a fixture request plus build context.
 *
 * The optional fields are spread conditionally rather than assigned as
 * `context.recording ?? undefined`. Under `exactOptionalPropertyTypes` an optional property
 * means "may be absent", not "may hold undefined", and writing the latter would put a value
 * into the builder that its own type says cannot exist — the exact distinction this
 * codebase relies on to keep `undefined` from meaning two different things.
 */
export function buildInput(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): CypressArgumentBuildInput {
  const input: CypressArgumentBuildInput = {
    request: cypressRequest(overrides),
    ...(context.recording === undefined
      ? {}
      : { recording: context.recording }),
    ...(context.recordKeyAvailable === undefined
      ? {}
      : { recordKeyAvailable: context.recordKeyAvailable }),
  };
  return input;
}

/** The raw outcome, for tests that assert on refusal shape rather than on codes. */
export function outcomeFor(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): CypressArgumentBuildOutcome {
  const outcome = buildCypressArgumentVector(buildInput(overrides, context));
  return outcome;
}

/** The sealed vector. Throws when the build was refused, so a broken fixture cannot pass. */
export function vectorFor(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): CypressArgumentVector {
  const outcome = outcomeFor(overrides, context);

  if (!outcome.ok) {
    throw new Error(
      `expected a built vector but the request was refused: ${outcome.diagnostics
        .map((diagnostic) => diagnostic.code)
        .join(", ")}`,
    );
  }

  return outcome.vector;
}

/** The discrete argv. Throws when the build was refused. */
export function argvFor(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): readonly string[] {
  const vector = vectorFor(overrides, context);
  return toArgv(vector);
}

/**
 * Every diagnostic code, refused or not.
 *
 * Warnings accompany a successful build, so this deliberately reads both shapes: a test that
 * asks "which codes came out of this?" should not have to know in advance whether the build
 * succeeded.
 */
export function codesFor(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): readonly string[] {
  const outcome = outcomeFor(overrides, context);

  return outcome.ok
    ? outcome.vector.diagnostics.map((diagnostic) => diagnostic.code)
    : outcome.diagnostics.map((diagnostic) => diagnostic.code);
}

/** True when the request is refused, for the many `expect(...).toBe(true)` cases. */
export function isRefused(
  overrides: CypressArgumentFixtureOverrides = {},
  context: CypressArgumentBuildContext = {},
): boolean {
  const outcome = outcomeFor(overrides, context);
  return !outcome.ok;
}

/**
 * The value that follows `flag` in an argv, or `null`.
 *
 * Ordering assertions read better as "the value after `--spec` is exactly …" than as a
 * whole-array comparison that fails on an unrelated token. Returns `null` when the flag is
 * absent, so a missing flag cannot silently match an empty string.
 */
export function valueAfter(
  argv: readonly string[],
  flag: string,
): string | null {
  const index = argv.indexOf(flag);
  return index === -1 ? null : (argv[index + 1] ?? null);
}
