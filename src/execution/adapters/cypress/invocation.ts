/**
 * Building the invocation.
 *
 * Pure functions only: given a validated request, a usable installation and the caller's
 * environment, produce exactly what the process will be told. Nothing here reads a file,
 * spawns a process, consults `process.env` or asks the clock, so every branch is reachable
 * from a literal fixture.
 *
 * Three principles drive every line:
 *
 *   1. **One owner per decision.** Every Cypress flag below is derived from a typed
 *      request field, which is why those same flags are refused as raw input upstream.
 *   2. **Sensitive values travel in the environment, never the argument vector.** A
 *      process argument list is readable by other users on the host (`ps`, `/proc`, crash
 *      reports); an environment block is not. So the resolved base URL and every secret
 *      enter through the environment.
 *   3. **Defaults are emitted only where the request chose one.** Re-emitting a default as
 *      an override would silently beat the project's own Cypress configuration; omitting
 *      it leaves that configuration in charge.
 *
 * ## Vocabulary boundary
 *
 * The shared domain names *intent*: `ExecutionMode.Headless` and `ExecutionMode.Interactive`.
 * Cypress names a *flag*: `--headed`. Those are not the same language, and this file is the
 * only place that knows the second spelling. That is deliberate — renaming the domain member
 * must not ripple into an argument vector, and Cypress renaming its flag must not ripple into
 * the domain.
 *
 * ## Spec selection
 *
 * `specPatterns` is read from the plan options, where it arrives already resolved.
 * `SpecSelection` is the shared, framework-agnostic vocabulary, and this adapter should not
 * be the second place that decides what its members mean — guessing at them would be worse
 * than asking, and a wrong guess is not a cosmetic bug: it turns "run these three specs"
 * into "run everything".
 */
import { ExecutionMode } from "../../../core/domain/execution.js";
import { sha256OfParts, shortDigest } from "../../../shared/utils/digest.js";
import type {
  CypressAdapterIssue,
  CypressInstallation,
  CypressInvocationPlan,
  CypressPlanOptions,
  CypressPlanOutcome,
} from "../../application/ports.js";
import { isCypressInstallationUsable } from "../../application/ports.js";
import type { CypressExecutionRequest } from "../../domain/contracts.js";
import { assertNever } from "../../domain/contracts.js";
import { EXECUTION_DEFAULTS } from "../../domain/defaults.js";

/**
 * Windows caps a process command line near 32 KB and POSIX systems near 2 MB. The lower
 * limit is used so a plan that works on one platform is not refused by the operating
 * system on another — and so the refusal happens here, with a message, instead of during
 * a spawn with an errno nobody can act on.
 */
export const MAX_ARGUMENT_BYTES = 30_000;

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
 * `specPatterns` lives only on `options`, not here as well. Two fields for one fact is one
 * field too many: whichever one a call site forgot to populate would silently win, and the
 * symptom would be a run against every spec.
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

/** Byte length of an argv, measured the way the operating system measures it. */
function argvByteLength(values: readonly string[]): number {
  return new TextEncoder().encode(values.join("\u0000")).length;
}

/**
 * Does this request want a visible browser window?
 *
 * The shared union is mapped exhaustively to a boolean, and the Cypress flag is applied at
 * the call site. Two inferior alternatives are worth naming: widening the mode to `string`
 * compiles even after the domain renames a member, and comparing against the *flag* spelling
 * (`"headed"`) does not compile at all — because this vocabulary never contained it. A
 * switch over the union fails the build the moment a third mode appears, which is the only
 * one of the three that is a conversation rather than an incident.
 */
function wantsHeadedWindow(mode: ExecutionMode): boolean {
  switch (mode) {
    case ExecutionMode.Interactive:
      return true;
    case ExecutionMode.Headless:
      return false;
    default:
      return assertNever(mode);
  }
}

/**
 * Emits only the settings the request actually chose.
 *
 * `retries=0` and `failFast=false` are the defaults, so they are omitted: writing them would
 * override a project that deliberately configured a retry policy, and the request says nothing
 * about wanting that.
 *
 * `retries` is a required member of the request's options, so it is compared directly. An
 * earlier version defended against `undefined` here because the field read as
 * `number | undefined` at a call site that widened it — but a guard that can never fire is a
 * claim about the type the compiler does not agree with, and it hides the real question
 * (whether zero means "no opinion", which it does).
 */
function configOverrides(request: CypressExecutionRequest): string | null {
  const overrides: string[] = [];

  if (request.options.retries !== 0) {
    overrides.push(`retries=${request.options.retries}`);
  }

  if (request.options.failFast) {
    overrides.push("failFast=true");
  }

  return overrides.length === 0 ? null : overrides.join(",");
}

/**
 * Deterministic code-unit ordering.
 *
 * Deliberately not `localeCompare`. Locale-aware collation is host-dependent — a Turkish
 * or German locale orders some strings differently from an English one — and this ordering
 * feeds the plan fingerprint, so a locale change would silently change the identity of an
 * unchanged run. Code-unit comparison has one order everywhere, which is the property an
 * auditor needs. Passed explicitly to `sort` rather than relying on the default, because a
 * bare `sort()` compares string representations and is a standing hazard when the element
 * type ever stops being a string.
 */
function byCodeUnit(left: string, right: string): number {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

/** Orders approved extras by flag, using the same deterministic comparison. */
function byFlag(
  left: { readonly flag: string },
  right: { readonly flag: string },
): number {
  return byCodeUnit(left.flag, right.flag);
}

/**
 * Builds the argument vector.
 *
 * The sequence is fixed and stable, so two identical requests produce byte-identical
 * arguments — which is what makes the plan fingerprint meaningful and test expectations
 * readable. Approved extras are sorted for the same reason: an argument vector must not
 * change merely because two flags were typed in a different order.
 *
 * Note what is absent: `--record` and the reporter flags. Neither is part of the request
 * vocabulary yet, and because both are reserved upstream, nobody can half-enable them by
 * passing the raw flag. A capability appears here when the request learns to describe it.
 */
export function buildCypressArguments(
  input: CypressInvocationInput,
): CypressArgumentConstruction {
  const { request, options } = input;
  const args: string[] = ["run"];
  const issues: CypressAdapterIssue[] = [];

  if (options.specPatterns.length > 0) {
    args.push("--spec", options.specPatterns.join(","));
  }

  args.push(
    "--browser",
    request.browser.channel === null
      ? request.browser.name
      : `${request.browser.name}:${request.browser.channel}`,
  );

  if (wantsHeadedWindow(request.mode)) {
    // The only line in the codebase that knows Cypress spells "interactive" as `--headed`.
    args.push("--headed");
  }

  if (request.cypressConfigFile !== null) {
    args.push("--config-file", request.cypressConfigFile);
  }

  const overrides = configOverrides(request);
  if (overrides !== null) {
    args.push("--config", overrides);
  }

  for (const argument of [...request.arguments].sort(byFlag)) {
    args.push(argument.flag);
    if (argument.value !== null) {
      args.push(argument.value);
    }
  }

  if (argvByteLength(args) > MAX_ARGUMENT_BYTES) {
    issues.push(
      blocking(
        "cypress-arguments-too-large",
        "arguments",
        "The resulting command line is too long for an operating-system process limit; reduce the specification set.",
        "Reduce the number of specifications, or split the run across several invocations.",
      ),
    );
  }

  return { arguments: Object.freeze(args), issues: Object.freeze(issues) };
}

/**
 * Builds the child environment.
 *
 * Four layers, applied in this order: the ambient allow-list, the resolved non-secret
 * variables, the resolved secrets, then the values this tool derives. Derived values go
 * last so a project profile can never redefine the run identity it is part of.
 *
 * The resulting object contains plaintext secret material. It exists only long enough to
 * reach the process utility and must never be logged, serialised or embedded in an error
 * message — `describeInvocationPlan` is the only supported way to talk about a plan.
 *
 * Every key is treated as data rather than as an identifier: the environment is a record, so
 * a dotted name would be a property access on a type that has no such property, and the two
 * Windows spellings of the search path are the standing proof of why.
 */
export function buildCypressEnvironment(
  input: CypressInvocationInput,
): CypressEnvironmentConstruction {
  const { request, options } = input;
  const environment: Record<string, string> = {};
  const issues: CypressAdapterIssue[] = [];
  const resolved = request.resolvedEnvironment;

  // Whether a search path was carried is tracked while copying rather than read back from
  // the finished record: the flag is the fact we care about, and reading it back would mean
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

  // The one legitimate caller of the container's escape hatch, exactly as its
  // documentation requires: secrets become environment entries and nothing else.
  const secretEntries: readonly (readonly [string, string])[] =
    resolved?.secrets.entriesForFramework() ?? [];
  for (const [name, value] of secretEntries) {
    environment[name] = value;
  }

  // The resolved target travels as configuration, not as an argument, because a URL can
  // carry a host name or token that must not appear in `ps`.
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

/**
 * Plans an invocation, or explains why it cannot be planned.
 *
 * Refuses before constructing anything when the installation is not launchable: there is
 * no point building an argument vector for an executable that cannot be run, and the
 * installation's own issues are the useful answer.
 *
 * The second clause of the guard looks redundant and is not: `isCypressInstallationUsable`
 * is a plain boolean, so it cannot narrow `installation.executable` out of `string | null`
 * for the plan below. If that predicate ever becomes a type predicate, this clause goes away
 * and the compiler will say so.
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
        // Absence resolves to the contract's own documented default rather than to zero:
        // an immediate forceful stop would truncate the artefacts the run was asked to
        // produce. Read from the shared table, under `options` where the table keeps it —
        // two copies of a default are two opinions, and the second one is always the stale
        // one.
        terminationGraceMs:
          request.options.terminationGraceMs ??
          EXECUTION_DEFAULTS.options.terminationGraceMs,
      }),
      // Names only, never values: the fingerprint has to be printable, and two runs that
      // differ solely in a secret must be indistinguishable to an auditor. Sorted with the
      // explicit comparator so two runs with the same variable *set* fingerprint identically
      // regardless of insertion order.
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
 * Deliberately value-free. Argument *values* would look harmless in most cases and would
 * be a leak in the one case that matters, so the rule is absolute rather than case by
 * case — and a reader who needs the exact command line has the fingerprint instead.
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
