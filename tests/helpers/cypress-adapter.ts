/**
 * Fixtures for the Cypress adapter suite.
 *
 * Three rules shape this file, and each of them exists because of a mistake that is easy to
 * make once and expensive to make twice.
 *
 * 1. **Fixtures describe facts, not expectations.** Every default here is a *healthy* installation
 *    and a *clean* run, so a test that reads well states only the difference it cares about. A
 *    fixture that bakes in an assertion (`expectExitZero`) turns every later test into a
 *    negotiation with the helper.
 *
 * 2. **Nothing here hand-builds a request.** `CypressExecutionRequest` is produced by the request
 *    pipeline, which applies defaults, validates and seals it. A literal in a test helper would be
 *    a second description of that shape, and the day a field is added the helper would compile
 *    while describing a request no builder can produce. Suites pass the request they built; this
 *    file composes the *inputs* around it.
 *
 * 3. **Every stub records what it was given.** An adapter test that only asserts on the returned
 *    observation cannot tell whether the plan it received was the plan the caller passed. The
 *    recorded `calls` array is the assertion surface for everything the seam is supposed to
 *    forward untouched.
 *
 * `interpretInstallation` is imported from the adapter package rather than from the module
 * surface. That is not a shortcut around the boundary: the surface's exclusion note names the
 * adapter barrel as the way tests reach an adapter's internals, and the interpreter is exactly
 * that — a pure function the port wraps, not a shape another module names.
 */
import { interpretInstallation } from "~/execution/adapters/cypress/index.js";
import {
  createCypressAdapter,
  CYPRESS_ADAPTER_COMPATIBILITY,
} from "~/execution/index.js";
import type {
  CypressAdapter,
  CypressAdapterCompatibility,
  CypressAdapterIssue,
  CypressCaptureOptions,
  CypressExecutionRequest,
  CypressInstallation,
  CypressInstallationEvidence,
  CypressInvocationPlan,
  CypressPlanOptions,
  CypressProcessInvoker,
  CypressProcessRequest,
  CypressProcessResult,
  CypressRunInput,
  CypressStreamCapture,
  CypressVersionPredicate,
  ExecutionLineage,
} from "~/execution/index.js";

/* -------------------------------------------------------------------------- */
/* Installation evidence                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Evidence for an installation that can be launched.
 *
 * The version is one the shipped policy supports, so a test that does not mention compatibility
 * never has to think about it — and a test that does mention it narrows the range rather than
 * editing these values.
 */
export function evidence(
  overrides: Partial<CypressInstallationEvidence> = {},
): CypressInstallationEvidence {
  return {
    declaredInProject: true,
    packageManifestReadable: true,
    installedVersion: "13.6.0",
    executablePath: "/tmp/qat-project/node_modules/.bin/cypress",
    executableIsExecutable: true,
    ...overrides,
  };
}

/**
 * A predicate that answers "supported" for everything.
 *
 * Stands in for the shared version engine in tests that are about interpretation, argument
 * building or process forwarding rather than about ranges. It is a *stub*, deliberately: a test
 * that cares whether 12.x is supported should narrow a real compatibility range and let the
 * engine answer, which is what `makeAdapter` below arranges.
 */
export function supportedVersion(): CypressVersionPredicate {
  return () => true;
}

/** A predicate that answers "unsupported" for everything, for the one branch that blocks. */
export function unsupportedVersion(): CypressVersionPredicate {
  return () => false;
}

/**
 * A launchable descriptor, built through the real interpreter.
 *
 * Constructed by calling `interpretInstallation` rather than by writing an object literal: the
 * descriptor carries the issue list and the detection flag the interpreter derives, and a literal
 * here could drift from it while still type-checking.
 */
export function installation(
  overrides: Partial<CypressInstallationEvidence> = {},
  isSupportedVersion: CypressVersionPredicate = supportedVersion(),
): CypressInstallation {
  return interpretInstallation(evidence(overrides), { isSupportedVersion });
}

/** A descriptor that must be refused before planning, e.g. a missing binary. */
export function brokenInstallation(): CypressInstallation {
  return installation({ executablePath: null });
}

/* -------------------------------------------------------------------------- */
/* Planning                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The ambient environment planning is given.
 *
 * One entry, because the allow-list is what the planner tests are about: anything else a test
 * supplies is an abundance that makes the "does not inherit credentials" assertion harder to read.
 */
export const AMBIENT: Readonly<Record<string, string>> = Object.freeze({
  PATH: "/usr/local/bin:/usr/bin",
});

/**
 * Plan options for a run that selects no specs, so the argument vector stays short and every
 * expectation is about the flag under test.
 */
export function planOptions(
  overrides: Partial<CypressPlanOptions> = {},
): CypressPlanOptions {
  return {
    ambientEnvironment: AMBIENT,
    specPatterns: [],
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* Process measurement                                                         */
/* -------------------------------------------------------------------------- */

/**
 * One captured stream.
 *
 * `digest` is `null` by default because the real seam computes it from the text; a fixture that
 * pre-computed one would let a broken `toOutputReference` pass by matching a value the test wrote
 * itself.
 */
export function streamCapture(
  text: string,
  overrides: Partial<CypressStreamCapture> = {},
): CypressStreamCapture {
  return {
    bytes: new TextEncoder().encode(text).length,
    text,
    location: null,
    truncated: false,
    digest: null,
    ...overrides,
  };
}

/**
 * A measurement for a run that started, finished cleanly and produced no output.
 *
 * The instants are present because a real measurement has them: the invoker stamps them around the
 * call, since the approved utility reports a monotonic duration and no wall-clock labels. They are
 * deliberately *not* derived from `durationMs` — the duration is monotonic and the labels are wall
 * clock, so the two need not agree to the millisecond, and a fixture that forced them to would hide
 * the reason `durationSource` exists.
 */
export function processResult(
  overrides: Partial<CypressProcessResult> = {},
): CypressProcessResult {
  return {
    started: true,
    exitCode: 0,
    signal: null,
    timedOut: false,
    interrupted: false,
    startedAt: "2026-12-03T05:00:01.000Z",
    completedAt: "2026-12-03T05:00:02.500Z",
    durationMs: 1_500,
    standardOutput: streamCapture(""),
    standardError: streamCapture(""),
    error: null,
    ...overrides,
  };
}

/**
 * An invoker that answers with a measurement and records every request it received.
 *
 * Not `async` with nothing to await: the port only requires a promise, and an `async` wrapper
 * around a synchronous return is the kind of decoration a linter is right to reject. Returning a
 * resolved promise says exactly what happens.
 */
export function stubInvoker(result: CypressProcessResult = processResult()): {
  readonly invoke: CypressProcessInvoker;
  readonly calls: CypressProcessRequest[];
} {
  const calls: CypressProcessRequest[] = [];

  return {
    invoke: (request) => {
      calls.push(request);
      return Promise.resolve(result);
    },
    calls,
  };
}

/**
 * An invoker that rejects, for the branch where the utility reports a lifecycle event instead of
 * a result. The error is an ordinary `Error` on purpose: the adapter must reduce whatever it is
 * given to a class name and an errno, and a bespoke error class would hide a reduction that does
 * too much.
 */
export function throwingInvoker(message = "spawn failed"): {
  readonly invoke: CypressProcessInvoker;
  readonly calls: CypressProcessRequest[];
} {
  const calls: CypressProcessRequest[] = [];

  return {
    invoke: (request) => {
      calls.push(request);
      return Promise.reject(new Error(message));
    },
    calls,
  };
}

/* -------------------------------------------------------------------------- */
/* Run input and adapter                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The shapes a caller may ask for when choosing a capture policy.
 *
 * Written out rather than `Partial<CypressCaptureOptions>`, because a partial of that union is
 * `{ mode?: "memory" } | { mode?: "file"; outputDirectory?: string }` — and the second member is
 * precisely the state the union exists to prevent: a file capture with nowhere to write. Narrowing
 * here keeps the illegal combination unrepresentable in the fixture as well as in the product.
 */
type CaptureOverrides =
  | { readonly mode?: "memory" }
  | { readonly mode: "file"; readonly outputDirectory: string };

/**
 * Retain output in memory and reference it; the cheap default for a unit test.
 *
 * Returns a fresh object rather than one with unused fields set to `null`: the memory branch has no
 * directory to name, and a `null` there is a value the contract now says cannot exist.
 */
export function captureOptions(
  overrides: CaptureOverrides = {},
): CypressCaptureOptions {
  return overrides.mode === "file"
    ? { mode: "file", outputDirectory: overrides.outputDirectory }
    : { mode: "memory" };
}

/** A first attempt with no predecessor, which is what most tests describe. */
export function firstAttempt(): ExecutionLineage {
  return { attempt: 1, parentExecutionId: null };
}

/**
 * Everything `run` is given, composed around a request the suite built.
 *
 * The request and the plan arrive as arguments rather than being produced here: both are values
 * the pipeline owns, and this helper's job is to add the three inputs that belong to the caller —
 * capture policy, retry lineage and cancellation.
 */
export function runInput(
  request: CypressExecutionRequest,
  plan: CypressInvocationPlan,
  overrides: Partial<CypressRunInput> = {},
): CypressRunInput {
  return {
    request,
    plan,
    capture: captureOptions(),
    lineage: firstAttempt(),
    cancellation: new AbortController().signal,
    ...overrides,
  };
}

/**
 * An adapter wired to a stub invoker.
 *
 * The returned object exposes the recorded calls and the compatibility declaration it was built
 * with, so a test can assert on forwarding and on policy without reaching back into `deps`.
 *
 * `isSupportedVersion` defaults to `supportedVersion()`, which is truthful here: an adapter unit
 * test is about forwarding and observation, and range behaviour belongs to the interpreter's own
 * tests. A test that wants the unsupported branch supplies `unsupportedVersion()` or narrows a
 * real range through `compatibility`.
 *
 * The stub is always constructed, and its calls are only returned when it is the invoker actually
 * used. That keeps the return type free of an optional array — and free of the cast that an
 * "optional stub" would otherwise need to hand over a non-null `invoke`.
 */
export function makeAdapter(
  overrides: {
    readonly invoke?: CypressProcessInvoker;
    readonly isSupportedVersion?: CypressVersionPredicate;
    readonly compatibility?: CypressAdapterCompatibility;
  } = {},
): {
  readonly adapter: CypressAdapter;
  readonly calls: CypressProcessRequest[];
  readonly compatibility: CypressAdapterCompatibility;
} {
  const stub = stubInvoker();
  const compatibility =
    overrides.compatibility ?? CYPRESS_ADAPTER_COMPATIBILITY;

  const adapter = createCypressAdapter({
    invoke: overrides.invoke ?? stub.invoke,
    isSupportedVersion: overrides.isSupportedVersion ?? supportedVersion(),
    compatibility,
  });

  return {
    adapter,
    calls: overrides.invoke === undefined ? stub.calls : [],
    compatibility,
  };
}

/* -------------------------------------------------------------------------- */
/* Issues                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One blocking issue, for asserting on a refusal's issue list.
 *
 * The code is a parameter rather than a default because an assertion about *which* reason was
 * reported is the point of most refusal tests; a fixture that always said "not installed" would
 * quietly make them all pass.
 *
 * The hint has a usable default and stays overridable. It is required by the contract, and a fixture
 * that supplied `""` would satisfy the type while giving a reader nothing — the failure mode the
 * field was added to prevent.
 */
export function blockingIssue(
  code: CypressAdapterIssue["code"] = "cypress-binary-missing",
  hint = "Reinstall Cypress so its executable is present, then run the command again.",
): CypressAdapterIssue {
  return {
    code,
    severity: "blocking",
    path: "installation.executable",
    message: "Cypress is installed but its executable could not be resolved.",
    hint,
  };
}
