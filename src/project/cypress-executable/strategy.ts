/**
 * Strategy selection: turning resolved facts into one launch plan.
 *
 * By the time this module runs, every question has already been answered elsewhere. The
 * entry point has been found and sniffed, the interpreter has been chosen, the working
 * directory has been verified, and the platform shim has been located. What remains is
 * the decision itself: in what order do those facts add up to a way to start a process?
 *
 * That decision lives here, alone, and performs no I/O. It is a precedence table written
 * as code — two attempts in a fixed order — so the answer to "how does this start on that
 * platform?" is one short file rather than a set of conditionals spread across a resolver,
 * an adapter and a test helper.
 *
 * The rule that shapes everything below: nothing is ever started through a shell. A batch
 * shim is refused rather than executed, because a shell turns argument *values* into
 * syntax, and no amount of quoting makes that safe for arbitrary user input.
 */
import type { AbsolutePath } from "../../core/domain/primitives.js";

import type {
  CypressEntryValidation,
  CypressExecutableDiagnostic,
  CypressLaunchPolicy,
  CypressLaunchStrategy,
  CypressLauncher,
  CypressNodeRuntime,
} from "./contracts.js";
import { DEFAULT_LAUNCH_POLICY } from "./contracts.js";

/**
 * The shim facts as discovered, restated in the smallest shape this module needs.
 *
 * `requiresShell` is carried rather than re-derived from the path so that the one place
 * that knows which suffixes are shell-dependent stays the one place that knows it.
 */
export interface CypressShimFacts {
  readonly path: AbsolutePath;
  readonly requiresShell: boolean;
  readonly isExecutable: boolean;
}

/**
 * Everything strategy selection is allowed to look at.
 *
 * All of these may be `null` or partial: this module's job is to cope with whatever the
 * upstream stages produced, including nothing at all, and to say so in one place.
 *
 * `policy` is optional here and only here. It is resolved against the default the moment
 * the decision starts, so no attempt or explanation below ever has to ask whether a policy
 * was supplied — a question that has exactly one right answer and would otherwise be asked
 * in five places.
 */
export interface StrategyInput {
  readonly platform: NodeJS.Platform;
  readonly policy?: CypressLaunchPolicy;
  readonly entry: CypressEntryValidation | null;
  readonly runtime: CypressNodeRuntime | null;
  readonly shim: CypressShimFacts | null;
  readonly workingDirectory: AbsolutePath | null;
}

/**
 * The same input with the policy resolved.
 *
 * Internal on purpose: callers may omit a policy, but every function that *decides* something
 * receives one. The type difference is the whole mechanism — it is impossible to reach a
 * decision with an unresolved policy because the compiler will not hand one over.
 */
type ResolvedStrategyInput = Omit<StrategyInput, "policy"> & {
  readonly policy: CypressLaunchPolicy;
};

export interface StrategyOutcome {
  readonly launcher: CypressLauncher | null;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/** A single attempt in the precedence table: returns a plan, or `null` to try the next one. */
type StrategyAttempt = (input: ResolvedStrategyInput) => CypressLauncher | null;

/**
 * True when the entry point may be interpreted.
 *
 * Written as guard clauses rather than one long conjunction: each test reads as its own
 * reason, and the narrowing is explicit, so the boolean result and the type predicate say
 * the same thing instead of relying on a reader to infer one from the other.
 *
 * The `kind` field is advisory — the authoritative signal is the absence of blocking
 * diagnostics — but both are checked, because a validator that reported `unknown` while
 * emitting no diagnostic would be a validator bug this function refuses to inherit.
 */
function entryIsInterpretable(
  entry: CypressEntryValidation | null,
): entry is CypressEntryValidation {
  if (entry === null) return false;
  if (entry.kind !== "javascript") return false;
  return !entry.diagnostics.some(
    (diagnostic) => diagnostic.severity === "blocking",
  );
}

/**
 * Attempt one: the running interpreter runs the package entry point.
 *
 * This is the answer for every supported installation on every platform. It needs no
 * execute bit, resolves no shebang, and never involves a shell — the argument vector is
 * handed straight to the operating system, so a tag containing `&` stays a tag.
 *
 * It is also why Windows support is not a separate code path: npm installs a `.cmd` shim
 * there because that is what a *shell* needs, and this strategy simply does not want one.
 */
const attemptNodeEntry: StrategyAttempt = (input) => {
  const { entry, runtime, workingDirectory, platform, shim } = input;

  if (!entryIsInterpretable(entry)) return null;
  if (runtime === null) return null;
  if (workingDirectory === null) return null;

  return Object.freeze({
    strategy: "node-entry" satisfies CypressLaunchStrategy,
    command: runtime.path,
    // The interpreter's own argument, then Cypress's: one array, no command string.
    prefixArguments: Object.freeze([entry.path]),
    entryPath: entry.path,
    shimPath: shim?.path ?? null,
    interpreter: runtime,
    workingDirectory,
    platform,
    diagnostics: Object.freeze([]),
  });
};

/**
 * Attempt two: execute the POSIX shim directly.
 *
 * Only reachable when an operator has explicitly permitted it, because it gives up the one
 * property this module exists to guarantee: with a shim, the interpreter is whatever the
 * shebang resolves to, which is the caller's `PATH` rather than the runtime that started
 * this tool.
 *
 * Windows is excluded twice — by platform and by `requiresShell` — because a batch shim can
 * only be run by a shell, and a policy flag must not be able to reach around that.
 */
const attemptShimDirect: StrategyAttempt = (input) => {
  const { platform, policy, entry, shim, workingDirectory } = input;

  if (!policy.allowShimExecution) return null;
  if (platform === "win32") return null;
  if (shim === null) return null;
  if (shim.requiresShell) return null;
  if (!shim.isExecutable) return null;
  if (workingDirectory === null) return null;

  return Object.freeze({
    strategy: "shim-direct" satisfies CypressLaunchStrategy,
    command: shim.path,
    prefixArguments: Object.freeze([]),
    entryPath: entry?.path ?? shim.path,
    shimPath: shim.path,
    interpreter: null,
    workingDirectory,
    platform,
    diagnostics: Object.freeze([]),
  });
};

/**
 * The precedence table.
 *
 * Order is the whole design. The predictable strategy is tried first; the permissive one is
 * a fallback an operator has to ask for. Adding a strategy means adding an entry here and
 * nothing else — which is the point of expressing this as data rather than as nested `if`s.
 */
export const STRATEGY_PRECEDENCE: readonly StrategyAttempt[] = Object.freeze([
  attemptNodeEntry,
  attemptShimDirect,
]);

/**
 * Explains why no strategy applied.
 *
 * Only one reason is produced, and only when it is the *specific* reason. Every other
 * refusal — a missing entry point, an unresolvable interpreter, an unusable working
 * directory — was already reported by the stage that discovered it. Repeating those here
 * would turn one fault into four messages and teach users to skim diagnostics.
 *
 * The shim cases live inside a single `shim !== null` block rather than being repeated in
 * two conditions. That keeps the narrowing in one place and means the evidence can quote
 * `shim.path` without a second guard.
 */
function explainRefusal(
  input: ResolvedStrategyInput,
): readonly CypressExecutableDiagnostic[] {
  const { platform, policy, shim, entry, runtime, workingDirectory } = input;

  if (shim !== null) {
    if (shim.requiresShell) {
      return Object.freeze([
        Object.freeze({
          code: "CYPRESS_SHIM_REQUIRES_SHELL" as const,
          severity: "blocking" as const,
          message:
            "The only available Cypress launcher is a batch shim, which would require a command shell.",
          hint: "Reinstall Cypress so the package entry point is present; batch shims are never executed.",
          evidence: Object.freeze([shim.path, platform]),
        }),
      ]);
    }

    if (!policy.allowShimExecution && !entryIsInterpretable(entry)) {
      return Object.freeze([
        Object.freeze({
          code: "CYPRESS_SHIM_EXECUTION_NOT_PERMITTED" as const,
          severity: "blocking" as const,
          message:
            "Direct shim execution is disabled by policy and no usable entry point and interpreter pair was found.",
          hint: "Provide a Node.js runtime so the package entry point can be interpreted.",
          evidence: Object.freeze([shim.path, "allowShimExecution=false"]),
        }),
      ]);
    }
  }

  // Nothing above applied, which means the gap is genuinely unexplained here. Say so, and
  // include the state of all four inputs so the message is diagnosable without a debugger.
  return Object.freeze([
    Object.freeze({
      code: "CYPRESS_NO_LAUNCH_STRATEGY" as const,
      severity: "blocking" as const,
      message:
        "No supported way to start the local Cypress installation was found.",
      hint: "Run the project checks to see which part of the installation is incomplete.",
      evidence: Object.freeze([
        entry === null ? "no entry point" : entry.path,
        runtime === null ? "no node runtime" : runtime.path,
        shim?.path ?? "no shim",
        workingDirectory ?? "no working directory",
      ]),
    }),
  ]);
}

/**
 * Selects a launch strategy.
 *
 * Pure and total: every combination of inputs returns either a plan or a blocking
 * diagnostic, and nothing throws. The caller has already gathered the facts; this function
 * only ranks them.
 *
 * This is the only place a default policy is applied. Everything downstream receives a
 * policy that exists, so "off by default" is stated once and cannot be reinterpreted.
 */
export function selectLaunchStrategy(input: StrategyInput): StrategyOutcome {
  const resolved: ResolvedStrategyInput = {
    ...input,
    policy: input.policy ?? DEFAULT_LAUNCH_POLICY,
  };

  for (const attempt of STRATEGY_PRECEDENCE) {
    const launcher = attempt(resolved);
    if (launcher !== null) {
      return { launcher, diagnostics: Object.freeze([]) };
    }
  }

  return { launcher: null, diagnostics: explainRefusal(resolved) };
}

/**
 * A short, safe sentence describing what the decision was based on.
 *
 * Intended for `--dry-run` output and for report footers, where a reader wants to know why
 * this strategy won without reading a plan object.
 */
export function describeStrategyChoice(
  outcome: StrategyOutcome,
  input: StrategyInput,
): string {
  const { launcher } = outcome;

  if (launcher === null) {
    return `no launch strategy · ${input.platform} · shim ${input.shim?.path ?? "absent"}`;
  }

  switch (launcher.strategy) {
    case "node-entry":
      return `node-entry · interpreter ${launcher.interpreter?.path ?? "unknown"} · entry ${launcher.entryPath}`;
    case "shim-direct":
      return `shim-direct · shim ${launcher.shimPath ?? "unknown"} · interpreter from shebang`;
    default:
      // Unreachable while the strategy union has two members, and a compile error the
      // moment it has three.
      return "unknown strategy";
  }
}

/**
 * Re-exported so the resolver can build `CypressShimFacts` from one import.
 *
 * Declared in `export…from` form rather than bound locally and re-exported: there is no
 * local use, and a local binding would suggest there is.
 */
export { requiresShell } from "./shims.js";
