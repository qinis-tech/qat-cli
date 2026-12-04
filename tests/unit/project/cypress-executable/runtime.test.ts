/**
 * Interpreter resolution tests.
 *
 * `resolveNodeRuntime` answers one question — what will interpret the Cypress entry point —
 * and it answers it from two facts only: what the running process says about itself, and
 * whether a Node executable can be found on the search path. It never executes anything to
 * learn a version, and it never decides whether a version is *supported*; that is the
 * compatibility policy's subject and is tested where the policy lives.
 *
 * The tests are organised by the three outcomes rather than by the three code paths, because
 * the outcome is what a caller reads: the runtime that started us, a runtime we had to go and
 * find, or none at all. The cases that separate those outcomes are the interesting ones —
 * Electron reporting a release name of `node`, an interpreter deleted mid-upgrade, a
 * directory sitting where the binary used to be.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  nodeProbe,
  normalisePath,
  recordingHost,
  type FakeTree,
} from "../../../helpers/cypress-executable.js";

import {
  describeNodeRuntime,
  resolveNodeRuntime,
  RUNNING_NODE_PROBE,
  UNKNOWN_NODE_VERSION,
  type NodeRuntimeProbe,
} from "~/project/cypress-executable/runtime.js";

/** A tree where the running interpreter exists and nothing else does. */
const INTERPRETER = "/usr/local/bin/node";

async function resolve(
  tree: FakeTree,
  options: {
    readonly probe?: NodeRuntimeProbe;
    readonly platform?: NodeJS.Platform;
  } = {},
) {
  const { host, calls } = recordingHost(tree, {
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  });

  const result = await resolveNodeRuntime(host, options.probe ?? nodeProbe());

  return { result, calls };
}

/** Severities in the order they were produced, for asserting warning-before-blocking. */
function severitiesOf(result: {
  diagnostics: readonly { severity: string }[];
}) {
  return result.diagnostics.map((diagnostic) => diagnostic.severity);
}

describe("the interpreter that started the tool", () => {
  it("is used as-is when it is a plain Node runtime that still exists", async () => {
    const { result, calls } = await resolve({
      files: { [INTERPRETER]: "fake binary" },
    });

    expect(result.runtime).toStrictEqual({
      path: INTERPRETER,
      version: "v22.0.0",
      source: "running-process",
    });
    expect(result.diagnostics).toStrictEqual([]);
    // No search path was consulted: the answer was already known, and looking further would
    // invite a second answer.
    expect(calls.findOnPath).toStrictEqual([]);
    expect(calls.stat).toStrictEqual([normalisePath(INTERPRETER)]);
  });

  it("accepts a symlinked interpreter", async () => {
    // A version manager's shim is a link. Its own size and permissions describe the link, but
    // its file-ness is what this check asks about, and a link to a file is a file.
    const { result } = await resolve({
      symlinks: { [INTERPRETER]: "/opt/node/versions/22/bin/node" },
    });

    expect(result.runtime?.source).toBe("running-process");
    expect(result.diagnostics).toStrictEqual([]);
  });

  it("is not consulted when the host is not a plain Node runtime", async () => {
    const { result, calls } = await resolve(
      {
        files: { [INTERPRETER]: "fake binary" },
        onPath: { node: "/usr/bin/node" },
      },
      { probe: nodeProbe({ isElectron: true }) },
    );

    // Even though the file exists, a non-Node host must not hand its own binary on.
    expect(result.runtime?.source).toBe("path");
    expect(calls.stat).toStrictEqual([]);
  });
});

describe("falling back to the search path", () => {
  it("warns and searches when the interpreter has been removed", async () => {
    const { result, calls } = await resolve({
      onPath: { node: "/usr/bin/node" },
    });

    expect(result.runtime).toStrictEqual({
      path: "/usr/bin/node",
      version: UNKNOWN_NODE_VERSION,
      source: "path",
    });
    expect(severitiesOf(result)).toStrictEqual(["warning"]);
    expect(result.diagnostics[0]?.message).toContain(
      "no longer present on disk",
    );
    expect(result.diagnostics[0]?.evidence.map(normalisePath)).toContain(
      normalisePath(INTERPRETER),
    );
    expect(calls.findOnPath).toStrictEqual(["node"]);
  });

  it("warns and searches when the interpreter's path is now a directory", async () => {
    const { result } = await resolve({
      directories: [INTERPRETER],
      onPath: { node: "/usr/bin/node" },
    });

    expect(result.runtime?.source).toBe("path");
    expect(result.diagnostics[0]?.message).toContain(
      "no longer present on disk",
    );
  });

  it("leaves the fallback version unknown rather than inventing one", async () => {
    const { result } = await resolve({ onPath: { node: "/usr/bin/node" } });

    // Determining it would mean executing the binary, which resolution does not do.
    expect(result.runtime?.version).toBe(UNKNOWN_NODE_VERSION);
  });
});

describe("a host that is not a plain Node runtime", () => {
  it("names Electron as the reason", async () => {
    const { result } = await resolve(
      { onPath: { node: "/usr/bin/node" } },
      { probe: nodeProbe({ isElectron: true }) },
    );

    // Electron reports a release name of `node`, so the flag is the only way to tell. Getting
    // this wrong means native modules and flags behave differently on a host nobody can see.
    expect(result.diagnostics[0]?.message).toContain("Electron");
    expect(result.diagnostics[0]?.evidence.map(normalisePath)).toContain(
      normalisePath(INTERPRETER),
    );
    expect(result.runtime?.source).toBe("path");
  });

  it("names a packaged binary as the reason", async () => {
    const { result } = await resolve(
      { onPath: { node: "/usr/bin/node" } },
      { probe: nodeProbe({ releaseName: "bun" }) },
    );

    expect(result.diagnostics[0]?.message).toContain(
      "not running on a Node.js runtime",
    );
    expect(result.diagnostics[0]?.evidence).toContain("bun");
  });
});

describe("the search path", () => {
  it("looks for one name on POSIX", async () => {
    const { calls } = await resolve(
      {},
      { probe: nodeProbe({ isElectron: true }) },
    );

    expect(calls.findOnPath).toStrictEqual(["node"]);
  });

  it("tries node.exe before node on Windows", async () => {
    const { result, calls } = await resolve(
      { onPath: { "node.exe": "/c/Program Files/node/node.exe" } },
      { probe: nodeProbe({ isElectron: true }), platform: "win32" },
    );

    expect(calls.findOnPath).toStrictEqual(["node.exe"]);
    expect(result.runtime?.path).toBe("/c/Program Files/node/node.exe");
  });

  it("still accepts an extensionless node on Windows", async () => {
    const { result, calls } = await resolve(
      { onPath: { node: "/c/tools/node" } },
      { probe: nodeProbe({ isElectron: true }), platform: "win32" },
    );

    // The second spelling is a fallback, not a preference: it is tried only when the first
    // finds nothing, which is why both appear in the call log here.
    expect(calls.findOnPath).toStrictEqual(["node.exe", "node"]);
    expect(result.runtime?.path).toBe("/c/tools/node");
  });
});

describe("no runtime at all", () => {
  it("refuses with one blocking diagnostic after the warning", async () => {
    const { result } = await resolve({});

    expect(result.runtime).toBeNull();
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_NODE_RUNTIME_UNAVAILABLE",
      "CYPRESS_NODE_RUNTIME_UNAVAILABLE",
    ]);
    // Warning first, because it explains why the search happened at all.
    expect(severitiesOf(result)).toStrictEqual(["warning", "blocking"]);

    const blocking = result.diagnostics[1];
    expect(blocking?.message).toContain("No Node.js runtime is available");
    expect(blocking?.hint).not.toBe("");
    expect(blocking?.evidence.map(normalisePath)).toContain(
      normalisePath(INTERPRETER),
    );
  });

  it("refuses immediately when the host is not Node and nothing is on the path", async () => {
    const { result } = await resolve(
      {},
      { probe: nodeProbe({ isElectron: true }) },
    );

    expect(result.runtime).toBeNull();
    expect(severitiesOf(result)).toStrictEqual(["warning", "blocking"]);
  });
});

describe("contract", () => {
  it("never throws, for any probe against any tree", async () => {
    const probes: readonly NodeRuntimeProbe[] = [
      nodeProbe(),
      nodeProbe({ isElectron: true }),
      nodeProbe({ releaseName: "bun" }),
      nodeProbe({ execPath: "" }),
    ];

    const trees: readonly FakeTree[] = [
      {},
      { files: { [INTERPRETER]: "fake" } },
      { directories: [INTERPRETER] },
      { symlinks: { [INTERPRETER]: "/opt/node/bin/node" } },
      { onPath: { node: "/usr/bin/node" } },
    ];

    for (const probe of probes) {
      for (const tree of trees) {
        await expect(resolve(tree, { probe })).resolves.toHaveProperty(
          "result",
        );
      }
    }
  });

  it("is deterministic", async () => {
    const tree: FakeTree = { files: { [INTERPRETER]: "fake" } };

    const first = await resolve(tree);
    const second = await resolve(tree);

    expect(second.result).toStrictEqual(first.result);
  });

  it("consults nothing but a stat and the search path", async () => {
    const { calls } = await resolve({ onPath: { node: "/usr/bin/node" } });

    // No manifest read, no header sniff, no link following: resolution asks two questions and
    // a call in any of those collections would mean a third had crept in.
    expect(calls.readJson).toStrictEqual([]);
    expect(calls.readHead).toStrictEqual([]);
    expect(calls.realPath).toStrictEqual([]);
  });

  it("reads no ambient environment of its own", async () => {
    const original = process.env;
    process.env = new Proxy(
      {},
      {
        get: () => {
          throw new Error(
            "runtime resolution must not read the ambient environment",
          );
        },
      },
    );

    try {
      const { result } = await resolve({ files: { [INTERPRETER]: "fake" } });
      expect(result.runtime?.source).toBe("running-process");
    } finally {
      process.env = original;
    }
  });

  it("stays inside its budget", async () => {
    const tree: FakeTree = { files: { [INTERPRETER]: "fake" } };

    const started = performance.now();
    for (let index = 0; index < 1_000; index += 1) {
      await resolve(tree);
    }

    expect(performance.now() - started).toBeLessThan(250);
  });
});

describe("the running probe", () => {
  it("is frozen, so a caller cannot rewrite what the process is", () => {
    expect(Object.isFrozen(RUNNING_NODE_PROBE)).toBe(true);
  });

  it("describes the host it was evaluated on", () => {
    expect(RUNNING_NODE_PROBE.execPath).toBe(process.execPath);
    expect(RUNNING_NODE_PROBE.releaseName).toBe(process.release.name);
    expect(RUNNING_NODE_PROBE.version).toBe(process.version);
    // Asserted against the same expression the module uses, so this documents the rule
    // rather than restating a value that would differ between CI legs.
    expect(RUNNING_NODE_PROBE.isElectron).toBe(
      typeof process.versions["electron"] === "string",
    );
  });
});

describe("describing an interpreter", () => {
  it("names the path, the version and the source, in that order", () => {
    expect(
      describeNodeRuntime({
        path: "/usr/local/bin/node",
        version: "v22.0.0",
        source: "running-process",
      }),
    ).toBe("/usr/local/bin/node (v22.0.0, running-process)");
  });

  it("spells out an unknown version instead of printing the sentinel", () => {
    const described = describeNodeRuntime({
      path: "/usr/bin/node",
      version: UNKNOWN_NODE_VERSION,
      source: "path",
    });

    // A reader should learn that the version is not known, not see the string "unknown"
    // sitting where a version belongs.
    expect(described).toContain("version unknown");
    expect(described).not.toContain(`(${UNKNOWN_NODE_VERSION},`);
  });
});
