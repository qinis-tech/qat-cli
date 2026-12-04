/**
 * Choosing the interpreter that will run the Cypress CLI.
 *
 * The entry point is a JavaScript file, not a native program. Something has to interpret
 * it, and *which* interpreter is a decision with real consequences: the `node` on a
 * developer's PATH is frequently not the `node` that started this tool, and a version
 * manager can switch it between two runs on the same machine. Preferring the runtime
 * that is already running this tool turns that into a non-problem.
 *
 * This module resolves a runtime and explains itself. It never executes anything to
 * discover a version, never reads the environment directly, and never decides whether
 * the version is *supported* — that is the compatibility policy's job, and mixing the
 * two would make "we cannot find Node" and "your Node is too old" look like one failure.
 */
import type { CypressResolutionHost } from "../cypress-resolution/host.js";

import type {
  CypressNodeRuntime,
  CypressExecutableDiagnostic,
} from "./contracts.js";

/**
 * Marker for a runtime whose version cannot be known without running it.
 *
 * A runtime found on the search path is only stat-ed, never executed, so its version is
 * genuinely unknown at this point. Saying so is better than inventing a value or
 * returning an empty string that later reads as "version ''".
 */
export const UNKNOWN_NODE_VERSION = "unknown";

/**
 * The running process's view of itself.
 *
 * Injected rather than read from globals so a test can present a Windows path, a
 * packaged-binary situation or an Electron host without pretending to be one.
 *
 * `releaseName` and `isElectron` are separate because Electron reports a release name of
 * `node` while not being a plain Node runtime; treating the two as identical hides a
 * whole class of native-module and flag-handling differences until a user hits them.
 */
export interface NodeRuntimeProbe {
  readonly execPath: string;
  readonly releaseName: string;
  readonly version: string;
  readonly isElectron: boolean;
}

/**
 * True when the current process is hosted by Electron.
 *
 * `process.versions` is an open map of runtime name to version, so the key is read with
 * bracket access: it is present in Electron, absent in plain Node, and typed as
 * `string | undefined` either way. Reading it through a helper keeps that single awkward
 * lookup out of the probe literal, where it would otherwise be mistaken for a known field.
 */
function isElectronRuntime(): boolean {
  return typeof process.versions["electron"] === "string";
}

/** The real probe, evaluated once at module load so every call sees a consistent view. */
export const RUNNING_NODE_PROBE: NodeRuntimeProbe = Object.freeze({
  execPath: process.execPath,
  releaseName: process.release.name,
  version: process.version,
  isElectron: isElectronRuntime(),
});

export interface NodeRuntimeResolution {
  readonly runtime: CypressNodeRuntime | null;
  readonly diagnostics: readonly CypressExecutableDiagnostic[];
}

/**
 * True when the running process is a plain Node.js runtime.
 *
 * A packaged single-file binary has no Node to hand on, and Electron's bundled runtime is
 * close enough to be tempting and different enough to be wrong.
 */
function isPlainNode(probe: NodeRuntimeProbe): boolean {
  return probe.releaseName === "node" && !probe.isElectron;
}

/** The executable name to look for, per platform, including a tolerant fallback. */
function searchNames(platform: NodeJS.Platform): readonly string[] {
  return platform === "win32" ? ["node.exe", "node"] : ["node"];
}

/**
 * Resolves the interpreter.
 *
 * Order: the running process, then a Node executable on the search path, then nothing.
 * Each step is a deliberate narrowing rather than a guess, and the middle step is
 * reported as a warning because it makes interpreter selection depend on the caller's
 * environment — legitimate in a packaged build, worth knowing about everywhere else.
 */
export async function resolveNodeRuntime(
  host: CypressResolutionHost,
  probe: NodeRuntimeProbe = RUNNING_NODE_PROBE,
): Promise<NodeRuntimeResolution> {
  const diagnostics: CypressExecutableDiagnostic[] = [];

  // 1. The running process, when it is a plain Node runtime and still exists on disk.
  if (isPlainNode(probe)) {
    const info = await host.stat(probe.execPath);

    if (info !== null && (info.kind === "file" || info.kind === "symlink")) {
      return {
        runtime: Object.freeze({
          path: probe.execPath,
          version: probe.version,
          source: "running-process" as const,
        }),
        diagnostics: Object.freeze([]),
      };
    }

    // A deleted or replaced binary happens during in-place upgrades and in slim
    // container images. The running process keeps working, but its own path can no
    // longer be spawned, so the search path is the honest next step.
    diagnostics.push(
      Object.freeze({
        code: "CYPRESS_NODE_RUNTIME_UNAVAILABLE" as const,
        severity: "warning" as const,
        message:
          "The Node.js runtime that started this tool is no longer present on disk.",
        hint: "Restart the tool, or run it with a Node.js installation that is not mid-upgrade.",
        evidence: Object.freeze([probe.execPath]),
      }),
    );
  } else {
    diagnostics.push(
      Object.freeze({
        code: "CYPRESS_NODE_RUNTIME_UNAVAILABLE" as const,
        severity: "warning" as const,
        message: probe.isElectron
          ? "This tool is running on an Electron runtime, which is not a plain Node.js runtime."
          : "This tool is not running on a Node.js runtime.",
        hint: "Run the tool with Node.js, or keep a Node.js executable on the search path.",
        evidence: Object.freeze([probe.execPath, probe.releaseName]),
      }),
    );
  }

  // 2. A Node executable from the search path. Version deliberately left unknown: it
  //    would require executing it, and resolution does not execute anything.
  for (const name of searchNames(host.platform)) {
    const found = await host.findOnPath(name);

    if (found !== null) {
      return {
        runtime: Object.freeze({
          path: found,
          version: UNKNOWN_NODE_VERSION,
          source: "path" as const,
        }),
        diagnostics: Object.freeze(diagnostics),
      };
    }
  }

  // 3. Nothing. Blocking, because an entry point with no interpreter is not runnable.
  diagnostics.push(
    Object.freeze({
      code: "CYPRESS_NODE_RUNTIME_UNAVAILABLE" as const,
      severity: "blocking" as const,
      message:
        "No Node.js runtime is available to interpret the Cypress entry point.",
      hint: "Install Node.js, or run this tool with Node.js rather than a packaged binary.",
      evidence: Object.freeze([probe.execPath, ...searchNames(host.platform)]),
    }),
  );

  return { runtime: null, diagnostics: Object.freeze(diagnostics) };
}

/**
 * Short, safe description of the chosen interpreter, for logs and report footers.
 *
 * States the source as well as the path, because "the Node we are running on" and "a Node
 * we found somewhere" lead to very different support conversations.
 */
export function describeNodeRuntime(runtime: CypressNodeRuntime): string {
  const version =
    runtime.version === UNKNOWN_NODE_VERSION
      ? "version unknown"
      : runtime.version;
  return `${runtime.path} (${version}, ${runtime.source})`;
}
