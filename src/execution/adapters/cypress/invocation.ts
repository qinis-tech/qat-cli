/**
 * Building the invocation.
 *
 * Pure functions only: given a validated request, a usable installation and the caller's
 * environment, produce exactly what the process will be told. Nothing here reads a file,
 * spawns a process, consults `process.env` or asks the clock, so every branch is reachable
 * from a literal fixture.
 *
 * Two responsibilities live here, and deliberately only two:
 *
 *   1. **The child environment.** Which variables exist, where each comes from, and what
 *      must never be inherited.
 *   2. **The plan.** Command, argument order, working directory, timeout, fingerprint and a
 *      description that is safe to print.
 *
 * Argument construction is *not* here. It lives in `./arguments`, which owns the
 * field-to-flag mapping, the value grammars and the framework conflicts. This file composes
 * that output with the environment rather than restating it — one owner per decision, which
 * is the only way "one flag, one source of truth" stays true as the surface grows.
 *
 * The selection is the one place where "compose" still means "hand over": the request carries
 * a framework-agnostic selection, and only the layer that owns that vocabulary can turn it
 * into patterns. Those patterns arrive on `options` and are forwarded unchanged, so the
 * adapter never re-opens a question somebody else already answered.
 *
 * Sensitive values still travel in the environment and never in the argument vector: a
 * process argument list is readable by other users on the host (`ps`, `/proc`, crash
 * reports), an environment block is not. So the resolved base URL and every secret enter
 * through the environment, and the plan's fingerprint records variable *names* only.
 */
import { sha256OfParts, shortDigest } from "../../../shared/utils/digest.js";
import type {
  CypressAdapterIssue,
  CypressAdapterIssueSeverity,
  CypressInstallation,
  CypressInvocationPlan,
  CypressPlanOptions,
  CypressPlanOutcome,
} from "../../application/ports.js";
import { isCypressInstallationUsable } from "../../application/ports.js";
import {
  assertNever,
  type CypressExecutionRequest,
} from "../../domain/contracts.js";
import { EXECUTION_DEFAULTS } from "../../domain/defaults.js";

import type {
  CypressArgumentDiagnostic,
  CypressArgumentSeverity,
} from "./arguments/index.js";
import { buildCypressArgumentVector, toArgv } from "./arguments/index.js";

/**
 * The command-line ceiling is owned by the argument builder, which is where it is enforced.
 * Re-exported so existing callers of this module keep working without a second copy of the
 * number drifting away from the one that actually refuses an over-long invocation.
 */
export { MAX_ARGUMENT_BYTES } from "./arguments/index.js";

/**
 * Ambient variables a child legitimately needs.
 *
 * Everything else is dropped. Inheriting the parent environment wholesale would hand a
 * third-party test runner — and anything it uploads when recording is enabled — the
 * credentials that happen to be in the caller's shell. `Path` is listed alongside `PATH`
 * because Windows spells it either way.
 */
export const AMBIENT_PASSTHROUGH = Object.freeze([
  "PATH",
  "Path",
  "HOME",
  "TMPDIR",
  "TMP",
  "TEMP",
  "LANG",
  "LC_ALL",
  "TZ",
  "CI",
  "TERM",
  "SHELL",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "SystemRoot",
  "ComSpec",
  "PATHEXT",
  "NUMBER_OF_PROCESSORS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy",
] as const);

/**
 * Everything an invocation needs; a single object so a field can be added without churn.
 *
 * `options.specPatterns` is the authority for what runs. The request's selection is a
 * framework-agnostic description and this module does not interpret it; it forwards the
 * resolved patterns, which is the only arrangement in which "which specs ran?" has one answer.
 * `options` also carries the ambient environment, because planning must never read
 * `process.env` itself.
 */
export interface CypressInvocationInput {
  readonly request: CypressExecutionRequest;
  readonly installation: CypressInstallation;
  readonly options: CypressPlanOptions;
}

/** Arguments and any issues found while building them. */
export interface CypressArgumentConstruction {
  readonly arguments: readonly string[];
  readonly issues: readonly CypressAdapterIssue[];
}

/** Environment and any issues found while building it. */
export interface CypressEnvironmentConstruction {
  readonly environment: Readonly<Record<string, string>>;
  readonly issues: readonly CypressAdapterIssue[];
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A blocking issue, with the remedy attached.
 *
 * Every issue carries a hint because a reader who is told what is wrong but not what to do
 * next will file a ticket instead of fixing it. The hint is a constant string, so it is as
 * safe to log as the message.
 */
function blocking(
  code: CypressAdapterIssue["code"],
  path: string,
  message: string,
  hint: string,
): CypressAdapterIssue {
  return { code, severity: "blocking", path, message, hint };
}

/**
 * Deterministic code-unit ordering.
 *
 * Deliberately not `localeCompare`. Locale-aware collation is host-dependent — a Turkish or
 * German locale orders some strings differently from an English one — and this ordering feeds
 * the plan fingerprint, so a locale change would silently change the identity of an unchanged
 * run. Code-unit comparison has one order everywhere, which is the property an auditor needs.
 * Passed explicitly to `sort` rather than relying on the default, because a bare `sort()`
 * compares string representations and is a standing hazard when the element type ever stops
 * being a string.
 */
function byCodeUnit(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/**
 * Maps the builder's severity onto the port's.
 *
 * The two catalogues spell the non-blocking level differently — `warning` where a person reads
 * the message, `advisory` where a machine decides whether to continue — and that difference is
 * real rather than cosmetic: a warning is advice, an advisory issue is a recorded fact that
 * does not stop the run. The switch is exhaustive on purpose, so a third level added to the
 * builder becomes a compile error here instead of a silently coerced one.
 */
function toAdapterSeverity(
  severity: CypressArgumentSeverity,
): CypressAdapterIssueSeverity {
  switch (severity) {
    case "blocking":
      return "blocking";
    case "warning":
      return "advisory";
    default:
      return assertNever(severity);
  }
}

/**
 * Maps an argument diagnostic's code onto the port's coarse argument class.
 *
 * The argument module keeps one code per rule, because its tests and documentation assert them
 * by name. The port carries the *class* of refusal instead of reproducing nineteen names, and
 * for a good reason: reproducing them would either duplicate that catalogue in a second place
 * or make the port import an adapter implementation folder. The actionable detail — which
 * browser families were acceptable, which flag was rejected — survives in the message, the
 * path and the hint, which is where a reader looks first anyway.
 *
 * Only the size refusal earns a code of its own, because it is the one an operator can act on
 * by changing how a run is invoked rather than what it selects.
 */
function toAdapterCode(
  code: CypressArgumentDiagnostic["code"],
): CypressAdapterIssue["code"] {
  return code === "CYPRESS_ARGUMENTS_TOO_LARGE"
    ? "cypress-arguments-too-large"
    : "cypress-arguments-invalid";
}

/**
 * Carries an argument diagnostic into the adapter's issue vocabulary.
 *
 * Evidence is folded into the message rather than dropped: it is the part that answers "so
 * which values are allowed?" — and it is a constant list, so it is as safe to log as the
 * message itself.
 */
function toAdapterIssue(
  diagnostic: CypressArgumentDiagnostic,
): CypressAdapterIssue {
  return {
    code: toAdapterCode(diagnostic.code),
    severity: toAdapterSeverity(diagnostic.severity),
    path: diagnostic.path,
    message:
      diagnostic.evidence.length === 0
        ? diagnostic.message
        : `${diagnostic.message} (${diagnostic.evidence.join(", ")})`,
    hint: diagnostic.hint,
  };
}

/* -------------------------------------------------------------------------- */
/* Arguments                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * The argument vector, delegated to its owner.
 *
 * The resolved patterns are forwarded from `options`, because that is where the layer which
 * owns the selection vocabulary left them. Passing them here rather than letting the builder
 * read the request's selection keeps one source for "what runs" — and the failure mode of
 * getting it wrong is the quiet one: a full suite instead of the three files that were asked
 * for, reported as a pass.
 *
 * Recording is not requested: neither `--record` nor the reporter flags are part of the request
 * vocabulary yet, and because both are reserved upstream nobody can half-enable them by passing
 * a raw flag. A capability appears in this call when the request learns to describe it — one
 * line, in one place.
 */
export function buildCypressArguments(
  input: CypressInvocationInput,
): CypressArgumentConstruction {
  const built = buildCypressArgumentVector({
    request: input.request,
    specPatterns: input.options.specPatterns,
  });

  if (!built.ok) {
    return {
      arguments: Object.freeze([]),
      issues: Object.freeze(built.diagnostics.map(toAdapterIssue)),
    };
  }

  return {
    arguments: toArgv(built.vector),
    // Warnings survive into a successful construction; they inform without preventing.
    issues: Object.freeze(built.vector.diagnostics.map(toAdapterIssue)),
  };
}

/* -------------------------------------------------------------------------- */
/* Environment                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Builds the child environment.
 *
 * Four layers, applied in this order: the ambient allow-list, the resolved non-secret
 * variables, the resolved secrets, then the values this tool derives. Derived values go last
 * so a project profile can never redefine the run identity it is part of.
 *
 * The resulting object contains plaintext secret material. It exists only long enough to reach
 * the process utility and must never be logged, serialised or embedded in an error message —
 * `describeInvocationPlan` is the only supported way to talk about a plan.
 *
 * Every key is treated as data rather than as an identifier: the environment is a record, so a
 * dotted name would be a property access on a type that has no such property, and the two
 * Windows spellings of the search path are the standing proof of why.
 */
export function buildCypressEnvironment(
  input: CypressInvocationInput,
): CypressEnvironmentConstruction {
  const { request, options } = input;
  const environment: Record<string, string> = {};
  const issues: CypressAdapterIssue[] = [];
  const resolved = request.resolvedEnvironment;

  // Whether a search path was carried is tracked while copying rather than read back from the
  // finished record: the flag is the fact we care about, and reading it back would mean
  // interrogating a map for something the loop already knew.
  let carriedSearchPath = false;

  for (const name of AMBIENT_PASSTHROUGH) {
    const value = options.ambientEnvironment[name];
    if (typeof value === "string" && value.length > 0) {
      environment[name] = value;
      if (name === "PATH" || name === "Path") {
        carriedSearchPath = true;
      }
    }
  }

  if (!carriedSearchPath) {
    issues.push(
      blocking(
        "cypress-environment-incomplete",
        "environment.PATH",
        "The child process would start without a search path, which no supported platform resolves reliably.",
        "Run the tool from a shell that provides a search path, or pass one in the ambient environment.",
      ),
    );
  }

  // Non-secret variables first: a record, so a duplicate was already collapsed where the
  // profile was read and cannot reappear here.
  const variables: Readonly<Record<string, string>> = resolved?.variables ?? {};
  for (const [name, value] of Object.entries(variables)) {
    environment[name] = value;
  }

  // The one legitimate caller of the container's escape hatch, exactly as its documentation
  // requires: secrets become environment entries and nothing else.
  const secretEntries: readonly (readonly [string, string])[] =
    resolved?.secrets.entriesForFramework() ?? [];
  for (const [name, value] of secretEntries) {
    environment[name] = value;
  }

  // The resolved target travels as configuration, not as an argument, because a URL can carry
  // a host name or token that must not appear in `ps`.
  const baseUrl = resolved?.baseUrl ?? null;
  if (baseUrl !== null) {
    environment["CYPRESS_baseUrl"] = baseUrl;
  }

  // Non-secret run identity, so a spec can assert which run it belongs to.
  environment["QAT_RUN_ID"] = request.executionId;
  environment["QAT_ENVIRONMENT"] = request.environment;

  return {
    environment: Object.freeze(environment),
    issues: Object.freeze(issues),
  };
}

/* -------------------------------------------------------------------------- */
/* The plan                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Plans an invocation, or explains why it cannot be planned.
 *
 * Refuses before constructing anything when the installation is not launchable: there is no
 * point building an argument vector for an executable that cannot be run, and the
 * installation's own issues are the useful answer.
 *
 * The second clause of the guard looks redundant and is not: `isCypressInstallationUsable` is a
 * plain boolean, so it cannot narrow `installation.executable` out of `string | null` for the
 * plan below. If that predicate ever becomes a type predicate, this clause goes away and the
 * compiler will say so.
 */
export function buildInvocationPlan(
  input: CypressInvocationInput,
): CypressPlanOutcome {
  const { request, installation } = input;

  if (
    !isCypressInstallationUsable(installation) ||
    installation.executable === null
  ) {
    return { ok: false, issues: installation.issues };
  }

  const args = buildCypressArguments(input);
  const env = buildCypressEnvironment(input);
  const issues = [...args.issues, ...env.issues];

  if (issues.some((issue) => issue.severity === "blocking")) {
    return { ok: false, issues: Object.freeze(issues) };
  }

  return {
    ok: true,
    plan: Object.freeze({
      framework: installation.framework,
      command: installation.executable,
      arguments: args.arguments,
      workingDirectory: request.projectRoot,
      environment: env.environment,
      timeout: Object.freeze({
        overallMs: request.options.timeoutMs,
        // A concrete number is required because the process utility escalates with it.
        // Absence resolves to the contract's own documented default rather than to zero: an
        // immediate forceful stop would truncate the artefacts the run was asked to produce.
        // Read from the shared table under `options`, where that table keeps it — two copies of
        // a default are two opinions, and the second one is always the stale one.
        terminationGraceMs:
          request.options.terminationGraceMs ??
          EXECUTION_DEFAULTS.options.terminationGraceMs,
      }),
      // Argument tokens contribute as written, and variable *names* contribute instead of
      // values: the fingerprint has to be printable, and two runs that differ solely in a
      // secret must be indistinguishable to an auditor. Names are sorted with the explicit
      // comparator so the same variable set fingerprints identically regardless of insertion
      // order. Nothing sensitive is emitted as an argument, which is what makes including the
      // argv here safe.
      fingerprint: sha256OfParts([
        installation.executable,
        ...args.arguments,
        request.projectRoot,
        ...Object.keys(env.environment).sort(byCodeUnit),
      ]),
      issues: Object.freeze(issues),
    }),
  };
}

/**
 * A safe one-line description of a plan: flags, counts and a short fingerprint.
 *
 * Deliberately value-free. Argument *values* would look harmless in most cases and would be a
 * leak in the one case that matters, so the rule is absolute rather than case by case — and a
 * reader who needs the exact command line has the fingerprint instead.
 */
export function describeInvocationPlan(plan: CypressInvocationPlan): string {
  const flags = plan.arguments.filter(
    (argument) => argument === "run" || argument.startsWith("--"),
  );

  return [
    `cypress ${plan.framework.version ?? "version unknown"}`,
    plan.command,
    flags.join(" "),
    `${Object.keys(plan.environment).length} environment variable(s)`,
    `fingerprint ${shortDigest(plan.fingerprint)}`,
  ].join(" · ");
}
