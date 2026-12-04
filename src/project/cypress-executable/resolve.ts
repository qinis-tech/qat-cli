/**
 * The executable resolver.
 *
 * Five questions, asked in a fixed order, composed into one answer:
 *
 *   is there a project directory to run in?   (working directory)
 *   which file inside the package is the CLI? (entry discovery)
 *   is that file actually a program?          (entry validation)
 *   what will interpret it?                   (node runtime)
 *   therefore how do we start it?             (strategy selection)
 *
 * Each of those lives in its own module with its own tests. This file exists only to ask
 * them in the right order, stop early when an answer makes later questions meaningless, and
 * return one frozen value.
 *
 * Two boundaries are worth stating because they are easy to cross by accident later. This
 * module never starts a process — that is the adapter's job, deliberately one layer further
 * out. And it never re-explains a package-resolution failure: if no Cypress package was
 * found, that was already reported where it was discovered, and repeating it here would
 * teach readers to skim diagnostics.
 */
import type { CypressResolution } from "../cypress-resolution/contracts.js";
import type { CypressResolutionHost } from "../cypress-resolution/host.js";

import {
  DEFAULT_LAUNCH_POLICY,
  type CypressExecutableDiagnostic,
  type CypressExecutableResolution,
  type CypressLaunchPolicy,
} from "./contracts.js";
import { discoverEntry } from "./entry.js";
import {
  RUNNING_NODE_PROBE,
  resolveNodeRuntime,
  type NodeRuntimeProbe,
} from "./runtime.js";
import { classifyShim } from "./shims.js";
import { selectLaunchStrategy, type CypressShimFacts } from "./strategy.js";
import { validateEntry } from "./validate.js";
import { resolveWorkingDirectory } from "./working-directory.js";

/**
 * Everything the resolver needs from the outside world.
 *
 * `host` carries the filesystem surface, the platform and the approved workspace root. The
 * policy and the runtime probe are injectable so a test can present a packaged binary, a
 * permissive policy or a Windows host without owning a Windows machine.
 */
export interface CypressExecutableDependencies {
  readonly host: CypressResolutionHost;
  readonly policy?: CypressLaunchPolicy;
  readonly nodeRuntime?: NodeRuntimeProbe;
}

/** The shape a caller consumes: one function, one argument, one frozen result. */
export interface CypressExecutableResolver {
  resolve(resolution: CypressResolution): Promise<CypressExecutableResolution>;
}

/** A refusal that adds no new information, which is the correct answer when there is nothing to inspect. */
function unresolved(
  diagnostics: readonly CypressExecutableDiagnostic[] = [],
): CypressExecutableResolution {
  return Object.freeze({
    resolved: false,
    launcher: null,
    entryValidation: null,
    shim: null,
    diagnostics: Object.freeze([...diagnostics]),
  });
}

/** Narrows the discovery result into the smallest shape strategy selection needs. */
function toShimFacts(input: {
  readonly shimPath: string | null;
  readonly shimRequiresShell: boolean;
  readonly shimIsExecutable: boolean;
}): CypressShimFacts | null {
  if (input.shimPath === null) return null;

  return Object.freeze({
    path: input.shimPath,
    requiresShell: input.shimRequiresShell,
    isExecutable: input.shimIsExecutable,
  });
}

/**
 * Resolves the executable for a package that has already been identified.
 *
 * The project directory is checked first because it is a single stat that gates everything
 * downstream: there is no point walking into `node_modules` for a project root that does not
 * exist, and "the directory is not there" is a better first message than a chain of
 * consequences from a path nobody can use.
 */
export async function resolveCypressExecutable(
  resolution: CypressResolution,
  dependencies: CypressExecutableDependencies,
): Promise<CypressExecutableResolution> {
  const { host } = dependencies;
  const policy = dependencies.policy ?? DEFAULT_LAUNCH_POLICY;
  const candidate = resolution.selected;

  // Nothing was installed. Package resolution already said so, in more detail than this
  // module could; adding a second explanation would make one fault look like two.
  if (candidate === null) {
    return unresolved();
  }

  // 1. Where the process would run. One stat, and the precondition for everything else.
  const workingDirectory = await resolveWorkingDirectory(
    host,
    resolution.projectRoot,
  );

  // 2. Which file is the CLI. Discovery reads a manifest and, at most, one symlink target.
  const discovery = await discoverEntry(host, {
    packageRoot: candidate.packageRoot,
    manifestPath: candidate.manifestPath,
    moduleDirectory: candidate.moduleDirectory,
  });

  // 3. Whether that file is a program. Skipped when discovery found nothing, so the
  //    validator is never asked to judge a path that does not exist.
  const entryValidation =
    discovery.entryPath === null
      ? null
      : await validateEntry(host, discovery.entryPath, candidate.packageRoot);

  // 4. What interprets it. Independent of the entry, and cheap: two stats at most.
  const nodeRuntime = await resolveNodeRuntime(
    host,
    dependencies.nodeRuntime ?? RUNNING_NODE_PROBE,
  );

  // 5. Which strategy, given all of the above. Pure: it performs no I/O and decides nothing
  //    that has not already been established.
  const strategy = selectLaunchStrategy({
    platform: host.platform,
    policy,
    entry: entryValidation,
    runtime: nodeRuntime.runtime,
    shim: toShimFacts(discovery),
    workingDirectory: workingDirectory.workingDirectory,
  });

  // Diagnostics are gathered in the order they were produced, which is also the order in
  // which a reader should act on them: the working directory, the entry, the interpreter,
  // then the strategy that tied them together.
  const diagnostics: readonly CypressExecutableDiagnostic[] = Object.freeze([
    ...workingDirectory.diagnostics,
    ...discovery.diagnostics,
    ...(entryValidation?.diagnostics ?? []),
    ...nodeRuntime.diagnostics,
    ...strategy.diagnostics,
  ]);

  const blocking = diagnostics.some((entry) => entry.severity === "blocking");

  return Object.freeze({
    resolved: strategy.launcher !== null && !blocking,
    launcher: strategy.launcher,
    entryValidation,
    shim:
      discovery.shimPath === null
        ? null
        : Object.freeze({
            path: discovery.shimPath,
            kind: classifyShim(discovery.shimPath),
          }),
    diagnostics,
  });
}

/**
 * Binds the dependencies once.
 *
 * The composition root calls this a single time and hands the resulting function to every
 * consumer, so the host, the policy and the runtime probe cannot drift between the adapter
 * and the project checks that both want this answer.
 */
export function createCypressExecutableResolver(
  dependencies: CypressExecutableDependencies,
): CypressExecutableResolver {
  return Object.freeze({
    resolve: (resolution: CypressResolution) =>
      resolveCypressExecutable(resolution, dependencies),
  });
}
