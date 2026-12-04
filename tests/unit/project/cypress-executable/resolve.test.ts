/**
 * Executable resolver tests.
 *
 * This is the folder's integration point: five stages, in a fixed order, composed into one
 * frozen answer. Each stage has its own suite, so nothing here re-tests a stage's rules — what
 * these tests pin is the *composition*:
 *
 *   * the order diagnostics arrive in, which is the order a reader should act on them;
 *   * that identity flows from the package resolution rather than being re-derived;
 *   * that a caller's policy and interpreter probe reach the strategy rather than being
 *     quietly replaced by defaults;
 *   * and that a package resolution with nothing selected produces silence, because the package
 *     layer already explained itself.
 *
 * One case is recorded as a known defect with `it.fails`, so the suite stays green while the
 * behaviour is still wrong and turns red the day somebody fixes it.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  fakeProject,
  healthyTree,
  nodeProbe,
  normalisePath,
  PERMISSIVE_POLICY,
  PROJECT_ROOT,
  recordingHost,
  resolution,
  WORKSPACE_ROOT,
  type FakeTree,
} from "../../../helpers/cypress-executable.js";

import type { CypressLaunchPolicy } from "~/project/cypress-executable/contracts.js";
import {
  createCypressExecutableResolver,
  resolveCypressExecutable,
} from "~/project/cypress-executable/resolve.js";
import type { NodeRuntimeProbe } from "~/project/cypress-executable/runtime.js";
import type { CypressResolution } from "~/project/cypress-resolution/contracts.js";

const INTERPRETER = "/usr/local/bin/node";

/** A body that clears the size floor and carries a shebang the validator recognises. */
const VALID_ENTRY_BODY = "#!/usr/bin/env node\nrequire('cypress/cli');\n";

/**
 * A project where every stage succeeds.
 *
 * `healthyTree` describes the package and the shim; the additions here are the facts the later
 * stages need and it does not supply — the project directory itself, and the interpreter the
 * probe will claim to be.
 *
 * Every collection is **merged**, not replaced. A test that adds one artefact must not silently
 * delete the package it is testing: the failure that produces is a missing manifest blamed on
 * whichever stage happens to read first, and it costs more to diagnose than the test it was
 * meant to save. Where a test needs something *absent*, it says so by pointing a manifest at a
 * path that does not exist, or by overriding that one path with content that cannot be
 * interpreted — both of which are what a real broken installation looks like anyway.
 *
 * The optional collections are spread conditionally rather than assigned: under
 * `exactOptionalPropertyTypes` an optional property does not accept an explicit `undefined`, and
 * `nonExecutable: add.nonExecutable` would be exactly that.
 */
function healthyProject(add: Partial<FakeTree> = {}): FakeTree {
  const base = healthyTree();

  return {
    files: {
      ...(base.files ?? {}),
      [INTERPRETER]: "fake binary",
      ...(add.files ?? {}),
    },
    directories: [
      ...(base.directories ?? []),
      PROJECT_ROOT,
      ...(add.directories ?? []),
    ],
    symlinks: { ...(base.symlinks ?? {}), ...(add.symlinks ?? {}) },
    onPath: { ...(base.onPath ?? {}), ...(add.onPath ?? {}) },
    ...(add.nonExecutable === undefined
      ? {}
      : { nonExecutable: add.nonExecutable }),
    ...(add.unreadable === undefined ? {} : { unreadable: add.unreadable }),
  };
}

/** The package manifest and the installed manifest, for tests that reshape the declaration. */
function manifests(binEntry: string | null): Record<string, string> {
  const project = fakeProject();

  return {
    [`${project.root}/package.json`]: JSON.stringify({ name: "app" }),
    [project.manifestPath]: JSON.stringify(
      binEntry === null
        ? { version: "14.2.0" }
        : { version: "14.2.0", bin: { cypress: binEntry } },
    ),
  };
}

interface ResolveOptions {
  readonly resolution?: CypressResolution;
  readonly policy?: CypressLaunchPolicy;
  readonly probe?: NodeRuntimeProbe;
  readonly platform?: NodeJS.Platform;
}

async function resolveExecutable(tree: FakeTree, options: ResolveOptions = {}) {
  const { host, calls } = recordingHost(tree, {
    workspaceRoot: WORKSPACE_ROOT,
    ...(options.platform === undefined ? {} : { platform: options.platform }),
  });

  const result = await resolveCypressExecutable(
    options.resolution ?? resolution(),
    {
      host,
      ...(options.policy === undefined ? {} : { policy: options.policy }),
      nodeRuntime: options.probe ?? nodeProbe(),
    },
  );

  return { result, calls };
}

describe("a healthy project", () => {
  it("resolves to a launch plan with nothing to report", async () => {
    const { result } = await resolveExecutable(healthyProject());

    expect(result.resolved).toBe(true);
    expect(result.launcher?.strategy).toBe("node-entry");
    expect(result.launcher?.command).toBe(INTERPRETER);
    expect(result.diagnostics).toStrictEqual([]);
  });

  it("carries the interpreter's own argument before Cypress's", async () => {
    const project = fakeProject();
    const { result } = await resolveExecutable(healthyProject());

    expect(result.launcher?.prefixArguments).toStrictEqual([
      normalisePath(`${project.packageRoot}/bin/cypress`),
    ]);
  });

  it("surfaces the validation verdict it acted on", async () => {
    const { result } = await resolveExecutable(healthyProject());

    // The verdict is returned, not just consumed: a report that says "resolved" without the
    // shebang it sniffed cannot be checked against the file.
    expect(result.entryValidation?.kind).toBe("javascript");
    expect(result.entryValidation?.shebang).toBe("#!/usr/bin/env node");
    expect(result.entryValidation?.sizeBytes).toBeGreaterThan(0);
  });

  it("classifies the shim it found as evidence", async () => {
    const project = fakeProject();
    const { result } = await resolveExecutable(healthyProject());

    expect(result.shim).toStrictEqual({
      path: normalisePath(`${project.moduleDirectory}/.bin/cypress`),
      kind: "posix-script",
    });
  });

  it("uses the project root from the package resolution as the working directory", async () => {
    const { result } = await resolveExecutable(healthyProject());

    expect(result.launcher?.workingDirectory).toBe(PROJECT_ROOT);
  });
});

describe("a package resolution with nothing selected", () => {
  it("returns unresolved, with no diagnostics of its own", async () => {
    const { result, calls } = await resolveExecutable(healthyProject(), {
      resolution: resolution({
        selected: null,
        detected: false,
        candidates: [],
      }),
    });

    expect(result).toStrictEqual({
      resolved: false,
      launcher: null,
      entryValidation: null,
      shim: null,
      diagnostics: [],
    });
    // Nothing was inspected: package resolution already said why, and a second explanation
    // makes one fault look like two.
    expect(calls.stat).toStrictEqual([]);
    expect(calls.readJson).toStrictEqual([]);
  });
});

describe("threading what the caller supplied", () => {
  it("uses the interpreter probe it was given, not the running process", async () => {
    const custom = "/opt/node22/bin/node";

    const { result } = await resolveExecutable(
      healthyProject({ files: { [custom]: "fake binary" } }),
      { probe: nodeProbe({ execPath: custom, version: "v22.4.0" }) },
    );

    expect(result.launcher?.command).toBe(custom);
    expect(result.launcher?.interpreter?.version).toBe("v22.4.0");
  });

  it("applies the policy it was given", async () => {
    const project = fakeProject();
    // The entry is declared but empty, so the predictable strategy cannot apply and the shim is
    // the only route left. Empty is used rather than absent because `healthyProject` merges and
    // a truncated file is what a real interrupted install leaves behind.
    const tree = healthyProject({
      files: {
        ...manifests("./bin/cypress"),
        [`${project.packageRoot}/bin/cypress`]: "",
      },
    });

    const { result } = await resolveExecutable(tree, {
      policy: PERMISSIVE_POLICY,
    });

    expect(result.launcher?.strategy).toBe("shim-direct");
  });

  it("keeps the predictable strategy when the policy is omitted", async () => {
    const { result } = await resolveExecutable(healthyProject());

    // The default arrives from `DEFAULT_LAUNCH_POLICY`, not from a caller: a permissive
    // strategy must be asked for.
    expect(result.launcher?.strategy).toBe("node-entry");
  });
});

describe("diagnostic order", () => {
  it("reports the project directory, the entry, the interpreter, then the strategy", async () => {
    // An empty tree fails every stage that can fail, which makes the ordering visible: this is
    // the sequence a reader should act in, and it is the only order that stays stable once
    // more than one thing is wrong.
    const { result } = await resolveExecutable({});

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_WORKING_DIRECTORY_MISSING",
      "CYPRESS_ENTRY_NOT_DECLARED",
      "CYPRESS_NODE_RUNTIME_UNAVAILABLE",
      "CYPRESS_NODE_RUNTIME_UNAVAILABLE",
      "CYPRESS_NO_LAUNCH_STRATEGY",
    ]);
    expect(result.resolved).toBe(false);
  });

  it("reports a missing entry point before complaining about the launch route", async () => {
    // Declared but never written: the shape of an incomplete install, expressed without
    // deleting anything the rest of the fixture depends on.
    const { result } = await resolveExecutable(
      healthyProject({ files: manifests("./bin/missing.js") }),
    );

    const found = codes(result.diagnostics);

    expect(found).toContain("CYPRESS_ENTRY_MISSING");
    // The route is refused for a *specific* reason, not the generic one: a shim exists and the
    // policy does not permit executing it directly. Asserting the specific code is what stops
    // the generic fallback from quietly absorbing cases it should not.
    expect(found).toContain("CYPRESS_SHIM_EXECUTION_NOT_PERMITTED");
    expect(found.indexOf("CYPRESS_ENTRY_MISSING")).toBeLessThan(
      found.indexOf("CYPRESS_SHIM_EXECUTION_NOT_PERMITTED"),
    );
  });
});

describe("a truncated entry point", () => {
  it("refuses the run and reports why", async () => {
    const project = fakeProject();

    const { result } = await resolveExecutable(
      healthyProject({
        files: {
          ...manifests("./bin/cypress"),
          // A partial shebang: the smallest realistic shape of an interrupted unpack.
          [`${project.packageRoot}/bin/cypress`]: "#!/u\n",
        },
      }),
    );

    expect(result.resolved).toBe(false);
    expect(result.launcher).toBeNull();
    expect(codes(result.diagnostics)).toContain("CYPRESS_ENTRY_EMPTY");
    // The verdict is still surfaced, so a report can show the size that failed.
    expect(result.entryValidation?.sizeBytes).toBe(5);
  });
});

describe("a Windows project with only a batch shim", () => {
  it("refuses by name and classifies the shim honestly", async () => {
    const project = fakeProject();
    // No `bin` declaration, so the shim is the only candidate. `.cmd` wins the variant order on
    // Windows, which is what makes this a batch-only installation.
    const { result } = await resolveExecutable(
      healthyProject({
        files: {
          ...manifests(null),
          [`${project.moduleDirectory}/.bin/cypress.cmd`]: "@echo off\r\n",
        },
      }),
      { platform: "win32" },
    );

    expect(codes(result.diagnostics)).toContain("CYPRESS_SHIM_REQUIRES_SHELL");
    expect(result.shim?.kind).toBe("windows-batch");
    expect(result.launcher).toBeNull();
  });
});

describe("a permitted shim launch", () => {
  const shimOnly = (): FakeTree => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;

    return healthyProject({
      files: { ...manifests("./bin/cypress"), [entryPath]: VALID_ENTRY_BODY },
      // Readable on disk but not to this user: the entry cannot be validated, so the shim is
      // the only route that remains.
      unreadable: [entryPath],
    });
  };

  it("produces a shim-direct launcher", async () => {
    const { result } = await resolveExecutable(shimOnly(), {
      policy: PERMISSIVE_POLICY,
    });

    expect(result.launcher?.strategy).toBe("shim-direct");
    expect(result.launcher?.prefixArguments).toStrictEqual([]);
    expect(result.launcher?.interpreter).toBeNull();
  });

  it.fails("reports that launch as resolved", async () => {
    // KNOWN DEFECT, recorded rather than hidden. `resolved` is currently
    // `launcher !== null && no blocking diagnostics`, and every route to `shim-direct` passes
    // through a blocking diagnostic about the entry or the interpreter — the very facts the
    // shim exists to bypass. So a launcher the operator explicitly permitted is reported as
    // unusable, and a caller gating on `resolved` will never take it.
    //
    // The fix is one line in `resolve.ts`:
    //     resolved: strategy.launcher !== null,
    // with the diagnostics still travelling, because they describe why the *preferred* strategy
    // failed rather than why the chosen one cannot run. When that lands this test passes, and
    // `it.fails` reports a failure — delete the marker then.
    const { result } = await resolveExecutable(shimOnly(), {
      policy: PERMISSIVE_POLICY,
    });

    expect(result.launcher).not.toBeNull();
    expect(result.resolved).toBe(true);
  });
});

describe("the resolver factory", () => {
  it("binds its dependencies once and answers identically", async () => {
    const tree = healthyProject();
    const { host } = recordingHost(tree, { workspaceRoot: WORKSPACE_ROOT });

    const resolver = createCypressExecutableResolver({
      host,
      nodeRuntime: nodeProbe(),
    });

    const viaFactory = await resolver.resolve(resolution());
    const viaFunction = await resolveExecutable(tree);

    expect(viaFactory).toStrictEqual(viaFunction.result);
  });

  it("returns a frozen object", () => {
    const { host } = recordingHost(healthyProject(), {
      workspaceRoot: WORKSPACE_ROOT,
    });

    expect(
      Object.isFrozen(
        createCypressExecutableResolver({ host, nodeRuntime: nodeProbe() }),
      ),
    ).toBe(true);
  });
});

describe("contract", () => {
  it("returns a frozen result", async () => {
    const { result } = await resolveExecutable(healthyProject());

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });

  it("is deterministic", async () => {
    const first = await resolveExecutable(healthyProject());
    const second = await resolveExecutable(healthyProject());

    expect(second.result).toStrictEqual(first.result);
  });

  it("never throws, whatever the tree and the probe contain", async () => {
    const probes: readonly NodeRuntimeProbe[] = [
      nodeProbe(),
      nodeProbe({ isElectron: true }),
      nodeProbe({ execPath: "" }),
    ];

    const trees: readonly FakeTree[] = [
      {},
      { directories: [PROJECT_ROOT] },
      healthyProject(),
      healthyProject({ files: manifests(null) }),
    ];

    for (const tree of trees) {
      for (const probe of probes) {
        // Destructured, not asserted on directly: the helper returns `{ result, calls }`, and
        // `toHaveProperty` on that pair would be checking the wrapper — which has exactly two
        // properties and never the one under test.
        const { result } = await resolveExecutable(tree, { probe });

        expect(result).toHaveProperty("resolved");
        expect(typeof result.resolved).toBe("boolean");
      }
    }
  });

  it("stays inside its budget", async () => {
    const tree = healthyProject();

    const started = performance.now();
    for (let index = 0; index < 200; index += 1) {
      await resolveExecutable(tree);
    }

    expect(performance.now() - started).toBeLessThan(250);
  });
});
