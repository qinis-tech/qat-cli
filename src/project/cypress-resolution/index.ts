/**
 * Cypress resolution — the public surface.
 *
 * This is the only module allowed to answer "which Cypress belongs to this project?".
 * The barrel is ordered from outermost to innermost so the reading order matches the
 * call order:
 *
 *   resolve     the one entry point callers use
 *   ambiguity   nearest-wins, and the diagnostics that explain the choice
 *   package     what is on disk, and what the project asked for
 *   executable  which file would actually be launched
 *   workspace   which boundary the project belongs to, when nobody names one
 *   context     the boundary the search is allowed to touch
 *   host        the narrow filesystem and PATH surface used to look
 *   contracts   the vocabulary every layer above speaks
 *
 * Everything is re-exported rather than cherry-picked: the modules are cohesive and
 * their exports are already minimal, so a curated list would only add a second place
 * to forget when a diagnostic is added.
 *
 * The one thing composed here rather than re-exported is the resolver itself: it is the
 * only place in this module that names an implementation (the Node host), and it exists
 * so that composition can bind the boundary and the machine facts once instead of at
 * every call site.
 *
 * `workspace` sits directly above `context` because that is the order the two are used in:
 * a boundary is either named or derived, and only then is it turned into a plan. Keeping
 * the derivation below `resolve` would hide the fact that a resolver can be handed a
 * boundary it did not choose.
 */
export * from "./contracts.js";
export * from "./host.js";
export * from "./workspace.js";
export * from "./context.js";
export * from "./package.js";
export * from "./executable.js";
export * from "./ambiguity.js";
export * from "./resolve.js";

import type {
  AbsolutePath,
  CypressCompatibilityPolicy,
  CypressResolution,
} from "./contracts.js";
import {
  createNodeCypressResolutionHost,
  type CypressResolutionEnvironment,
  type CypressResolutionHost,
} from "./host.js";
import { resolveCypressInstallation } from "./resolve.js";

/**
 * Everything a caller must supply once, at composition time.
 *
 * `workspaceRoot` is the approved outer boundary. It is given here rather than per call
 * because a process has one, and letting it vary would allow the same project to resolve
 * differently depending on who asked.
 *
 * `compatibility` and `satisfiesRange` are supplied rather than read from here for the
 * same reason: this module knows how to find a version, not which versions a build is
 * willing to drive, and the one place that answers the second question is the place that
 * should answer it for every consumer.
 */
export interface CypressResolverOptions {
  readonly workspaceRoot: AbsolutePath;
  readonly compatibility: CypressCompatibilityPolicy;
  readonly satisfiesRange: (version: string, range: string) => boolean;
  /**
   * Defaults to the ambient environment; injectable so tests can pin PATH.
   *
   * Consulted only when no `host` is supplied — a supplied host already carries its own
   * environment snapshot, and honouring both would let one resolver hold two answers
   * about the same machine.
   */
  readonly environment?: CypressResolutionEnvironment;
  /**
   * A pre-built host, when assembly has already decided which machine facts to bind.
   *
   * The composition root supplies this so that PATH resolution goes through the one seam
   * that owns it, rather than a second PATH lookup living inside this factory. Absent, the
   * Node host is built here — which is what tests and the health layer rely on.
   */
  readonly host?: CypressResolutionHost;
}

/** The composed resolver: one call in, one resolution out. */
export interface CypressResolver {
  resolve(projectRoot: AbsolutePath): Promise<CypressResolution>;
}

/**
 * Composes a resolver.
 *
 * The host is built once — or accepted already built — so its environment snapshot is
 * taken once. A caller that assembled these pieces itself could take two snapshots of
 * PATH in one process and get two answers for one project, which is the ambiguity this
 * factory exists to remove.
 *
 * Nothing is cached beyond the host: a resolution is a reading of a tree, and a reading
 * that remembered its previous answer would describe the project as it was when the
 * process started rather than as it is now. Callers that need one reading to serve
 * several consumers hold the promise themselves.
 *
 * Note what this factory does *not* do: derive a boundary. A resolver built here is bound
 * to the boundary it was given, for its whole lifetime — which is the point of composing
 * it once. Callers that need the tree to choose the boundary ask detection, which derives
 * one per project and hands the resolver a host built around it.
 */
export function createCypressResolver(
  options: CypressResolverOptions,
): CypressResolver {
  const host =
    options.host ??
    createNodeCypressResolutionHost(options.workspaceRoot, options.environment);

  return Object.freeze({
    resolve: (projectRoot: AbsolutePath) =>
      resolveCypressInstallation(projectRoot, {
        host,
        compatibility: options.compatibility,
        satisfiesRange: options.satisfiesRange,
      }),
  });
}
