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
 * ## Spec selection
 *
 * `specPatterns` arrives already resolved. `SpecSelection` is the shared, framework-agnostic
 * vocabulary, and this adapter should not be the second place that decides what its members
 * mean — guessing at them would be worse than asking, and a wrong guess is not a cosmetic
 * bug: it turns "run these three specs" into "run everything".
 *
 * If you would rather the adapter own that translation — defensible, since `--spec` is
 * Cypress syntax — add one `toSpecPatterns(selection: SpecSelection)` function here and
 * delete the field. It is a five-line change precisely because the dependency is explicit.
 */
import type { ExecutionMode } from "../../../core/domain/execution.js";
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

/**
 * Windows caps a process command line near 32 KB and POSIX systems near 2 MB. The lower
 * limit is used so a plan that works on one platform is not refused by the operating
 * system on another — and so the refusal happens here, with a message, instead of during
 * a spawn with an errno nobody can act on.
 */
export const MAX_ARGUMENT_BYTES = 30_000;

/**
 * Grace period used when the request does not state one.
 *
 * Mirrors the request contract's documented default so an omitted grace behaves identically
 * to an unstated one. It exists as a constant only because `ExecutionOptions.terminationGraceMs`
 * is optional while the plan must hand the process utility a concrete number.
 *
 * If `domain/defaults.ts` exports this value, import it instead: two copies of a default are
 * two opinions, and the second one is always the stale one. Better still, make the field
 * required once defaults are applied during resolution — a request is documented as fully
 * resolved, and this constant exists only because the type does not yet enforce that.
 */
const DEFAULT_TERMINATION_GRACE_MS = 10_000;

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

/** Everything an invocation needs; a single object so a field can be added without churn. */
export interface CypressInvocationInput {
  readonly request: CypressExecutionRequest;
  readonly installation: CypressInstallation;
  readonly options: CypressPlanOptions;
  /** Specs to run, already resolved from the request's selection. Empty means "all". */
  readonly specPatterns: readonly string[];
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

function blocking(
  code: CypressAdapterIssue["code"],
  path: string,
  message: string,
): CypressAdapterIssue {
  return { code, severity: "blocking", path, message };
}

/** Byte length of an argv, measured the way the operating system measures it. */
function argvByteLength(values: readonly string[]): number {
  return new TextEncoder().encode(values.join("\u0000")).length;
}

/**
 * Does this request want a window?
 *
 * Cypress distinguishes exactly two presentations, and `ExecutionMode` is the shared
 * domain's vocabulary rather than Cypress's, so the comparison is made once, here, on the
 * widened value: if the shared domain ever renames a member, this function is the single
 * line that changes, and no call site has to know a literal.
 *
 * One-directional on purpose. Only an explicitly headless request omits `--headed`;
 * anything else asks for a window. Silently running headless is the failure mode that
 * looks like success, while an unwanted window fails loudly.
 */
function wantsHeadedWindow(mode: ExecutionMode): boolean {
  return `${mode}`.toLowerCase() !== "headless";
}

/**
 * Emits only the settings the request actually chose.
 *
 * `retries=0` and `failFast=false` are the defaults, so they are omitted: writing them would
 * override a project that deliberately configured a retry policy, and the request says nothing
 * about wanting that.
 *
 * `retries` is a required member of `ExecutionOptions`, so it is compared directly. An earlier
 * version defended against `undefined` here because the field reads as `number | undefined` at a
 * call site that widened it — but a guard that can never fire is a claim about the type the
 * compiler does not agree with, and it hides the real question (whether zero means "no opinion",
 * which it does).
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
  const { request, specPatterns } = input;
  const args: string[] = ["run"];
  const issues: CypressAdapterIssue[] = [];

  if (specPatterns.length > 0) {
    args.push("--spec", specPatterns.join(","));
  }

  args.push(
    "--browser",
    request.browser.channel === null
      ? request.browser.name
      : `${request.browser.name}:${request.browser.channel}`,
  );

  if (wantsHeadedWindow(request.mode)) {
    args.push("--headed");
  }

  if (request.cypressConfigFile !== null) {
    args.push("--config-file", request.cypressConfigFile);
  }

  const overrides = configOverrides(request);
  if (overrides !== null) {
    args.push("--config", overrides);
  }

  for (const argument of [...request.arguments].sort((left, right) =>
    left.flag < right.flag ? -1 : left.flag > right.flag ? 1 : 0,
  )) {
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
        // Absence resolves to the contract's default rather than to zero: an immediate
        // forceful stop would truncate the artefacts the run was asked to produce.
        terminationGraceMs:
          request.options.terminationGraceMs ?? DEFAULT_TERMINATION_GRACE_MS,
      }),
      // Names only, never values: the fingerprint has to be printable, and two runs that
      // differ solely in a secret must be indistinguishable to an auditor.
      fingerprint: sha256OfParts([
        installation.executable,
        ...args.arguments,
        request.projectRoot,
        ...Object.keys(env.environment).sort(),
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
