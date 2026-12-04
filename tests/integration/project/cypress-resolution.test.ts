/**
 * Resolution over real trees.
 *
 * The unit suite proves the rules against a literal host. This one proves that the rules survive contact with a
 * filesystem: real `node_modules` directories, a real symlinked store, a real execute bit, a real `realpath` that
 * may differ from the path it was reached by. Those are precisely the properties a fake cannot have, and every one
 * of them is load-bearing somewhere in the module.
 *
 * Two things are still controlled rather than inherited:
 *
 *  - the **environment**, passed explicitly so PATH lookups describe this fixture and not the runner;
 *  - the **compatibility window**, built from the shipped version engine so the boundary the policy describes and
 *    the comparison it performs cannot disagree.
 */
import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { withCypressProject } from "../../helpers/cypress-project.js";

import {
  cypressRuntimeRequirement,
  evaluateVersionRequirement,
  isSatisfied,
} from "~/core/compatibility/index.js";
import {
  blockingCypressDiagnostics,
  createCypressResolver,
  createNodeCypressResolutionHost,
  CYPRESS_RESOLUTION_DIAGNOSTIC_CODES,
  describeCypressResolution,
  isCypressResolved,
  resolveCypressInstallation,
  type CypressCompatibilityPolicy,
  type CypressResolution,
  type CypressResolutionEnvironment,
} from "~/project/cypress-resolution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const created: string[] = [];

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((path) => rm(path, { recursive: true, force: true })),
  );
});

/** The shipped engine, reached the same way the resolver reaches it in production. */
function satisfiesRange(version: string, range: string): boolean {
  const requirement = cypressRuntimeRequirement(range);
  return (
    requirement !== undefined &&
    isSatisfied(evaluateVersionRequirement(requirement, version))
  );
}

/** A window narrow enough to make "below the floor" and "inside it" two separate cases. */
const COMPATIBILITY: CypressCompatibilityPolicy = Object.freeze({
  minimum: "13.0.0",
  maximumExclusive: "15.0.0",
  isSupported: (version: string) => satisfiesRange(version, ">=13.0.0 <15.0.0"),
});

/**
 * An environment with no PATH entries.
 *
 * The default would be the runner's, which means these tests would quietly change behaviour on a machine that
 * happens to have Cypress installed globally — the exact substitution the resolver refuses to make, asserted by a
 * fixture that cannot accidentally supply one.
 */
const NO_PATH: CypressResolutionEnvironment = Object.freeze({});

function codesOf(resolution: CypressResolution): readonly string[] {
  return resolution.diagnostics.map((diagnostic) => diagnostic.code);
}

async function resolve(
  projectRoot: string,
  workspaceRoot: string,
  environment: CypressResolutionEnvironment = NO_PATH,
) {
  return resolveCypressInstallation(projectRoot, {
    host: createNodeCypressResolutionHost(workspaceRoot, environment),
    compatibility: COMPATIBILITY,
    satisfiesRange,
  });
}

/* -------------------------------------------------------------------------- */
/* A healthy tree                                                             */
/* -------------------------------------------------------------------------- */

describe("a project with its own install", () => {
  it("resolves the package, its version and its executable", async () => {
    await withCypressProject(
      { version: "13.15.0", range: "^13.15.0" },
      async (project) => {
        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        expect(resolution.detected).toBe(true);
        expect(resolution.layout).toBe("node_modules");
        expect(resolution.selected?.version).toBe("13.15.0");
        expect(resolution.selected?.source).toBe("direct");
        expect(resolution.selected?.satisfiesDeclaredRange).toBe(true);
        expect(resolution.executable).toMatchObject({ kind: "shim" });
        expect(resolution.executableIsExecutable).toBe(true);
        expect(resolution.diagnostics).toStrictEqual([]);

        // The one question a caller asks before starting a run.
        expect(isCypressResolved(resolution)).toBe(true);
      },
    );
  });

  it("reports the resolved package directory, not the path it was reached by", async () => {
    await withCypressProject(
      { version: "13.15.0", pnpm: true },
      async (project) => {
        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        // Through a symlinked store the two differ, and the resolved one is what a report has to name: the link is a
        // path a reader would follow into a directory that does not contain what the finding describes.
        expect(resolution.layout).toBe("pnpm");
        expect(resolution.selected?.packageRoot).toContain(".pnpm");
        expect(resolution.selected?.packageRoot).toBe(project.packageDirectory);
      },
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Nothing, or something unusable                                             */
/* -------------------------------------------------------------------------- */

describe("a project without a usable install", () => {
  it("reports a declared-but-missing package", async () => {
    await withCypressProject({ range: "^13.15.0" }, async (project) => {
      const resolution = await resolve(
        project.projectRoot,
        project.workspaceRoot,
      );

      expect(resolution.detected).toBe(false);
      expect(resolution.selected).toBeNull();
      expect(codesOf(resolution)).toStrictEqual([
        "CYPRESS_DECLARED_NOT_INSTALLED",
      ]);
      expect(blockingCypressDiagnostics(resolution)).toHaveLength(1);
    });
  });

  it("does not substitute a globally installed copy, and says it ignored one", async () => {
    const bin = await mkdtemp(join(tmpdir(), "qat-global-bin-"));
    created.push(bin);
    for (const name of ["cypress", "cypress.cmd"]) {
      const path = join(bin, name);
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "#!/bin/sh\nexit 0\n");
      await chmod(path, 0o755);
    }

    await withCypressProject({ range: "^13.15.0" }, async (project) => {
      const resolution = await resolve(
        project.projectRoot,
        project.workspaceRoot,
        {
          PATH: bin,
        },
      );

      // Not detected, and never silently resolved to the global copy — the substitution would report a healthy
      // project for every machine that happens to have Cypress somewhere.
      expect(resolution.detected).toBe(false);
      expect(resolution.selected).toBeNull();
      expect(codesOf(resolution)).toContain("CYPRESS_DECLARED_NOT_INSTALLED");

      const ignored = resolution.diagnostics.find(
        (diagnostic) => diagnostic.code === "CYPRESS_GLOBAL_ONLY_INSTALLATION",
      );
      expect(ignored?.severity).toBe("warning");
      expect(ignored?.evidence[0]?.startsWith(bin)).toBe(true);
    });
  });

  it("rejects a package that resolves outside the workspace", async () => {
    await withCypressProject(
      { version: "13.15.0", linkOutsideWorkspace: true },
      async (project) => {
        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        // The link is inside the project and its target is not. Judging containment on the path the walk reached
        // would accept it — which is why the real path is what gets judged.
        expect(resolution.detected).toBe(false);
        expect(codesOf(resolution)).toContain("CYPRESS_OUTSIDE_WORKSPACE");
      },
    );
  });

  it('reports a plug-and-play layout rather than "not installed"', async () => {
    await withCypressProject(
      { range: "^13.15.0", plugAndPlay: true },
      async (project) => {
        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        // A working project whose dependencies are not physically present. "Not installed" would be a false
        // statement about a project that runs.
        expect(resolution.layout).toBe("yarn-pnp");
        expect(codesOf(resolution)).toContain("CYPRESS_UNSUPPORTED_LAYOUT");
      },
    );
  });

  it.skipIf(process.platform === "win32")(
    "reports a shim that exists but cannot be executed",
    async () => {
      await withCypressProject(
        { version: "13.15.0", shimExecutable: false },
        async (project) => {
          const resolution = await resolve(
            project.projectRoot,
            project.workspaceRoot,
          );

          // Still detected: the package is installed and its version is known. What is missing is permission, which
          // is a different remedy from an install.
          expect(resolution.detected).toBe(true);
          expect(resolution.executableIsExecutable).toBe(false);
          expect(codesOf(resolution)).toContain(
            "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
          );
          expect(isCypressResolved(resolution)).toBe(false);
        },
      );
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Workspace hoisting                                                         */
/* -------------------------------------------------------------------------- */

describe("a workspace member", () => {
  it("finds a copy hoisted to the workspace root", async () => {
    await withCypressProject(
      { version: "13.15.0", workspace: true, hoistToWorkspaceRoot: true },
      async (project) => {
        const member = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        expect(member.selected?.source).toBe("workspace");
        expect(member.selected?.version).toBe("13.15.0");

        // Without the boundary the copy is invisible, not rejected: resolution does not search outside the project.
        const alone = await resolve(project.projectRoot, project.projectRoot);
        expect(alone.detected).toBe(false);
      },
    );
  });

  it("reports two reachable versions without blocking, when the nearest satisfies the range", async () => {
    await withCypressProject(
      { version: "13.15.0", range: "^13.15.0", workspace: true },
      async (project) => {
        // A second, older copy at the workspace root: untidy, but the version that will run is the one asked for.
        const hoisted = join(project.workspaceRoot, "node_modules", "cypress");
        await mkdir(hoisted, { recursive: true });
        await writeFile(
          join(hoisted, "package.json"),
          JSON.stringify({ name: "cypress", version: "13.1.0" }),
        );

        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        expect(resolution.candidates).toHaveLength(2);
        expect(
          resolution.candidates.map((candidate) => candidate.source),
        ).toStrictEqual(["direct", "workspace"]);

        const ambiguity = resolution.diagnostics.find(
          (diagnostic) => diagnostic.code === "CYPRESS_AMBIGUOUS_INSTALLATION",
        );
        expect(ambiguity?.severity).toBe("warning");
        expect(ambiguity?.evidence).toHaveLength(2);
        expect(blockingCypressDiagnostics(resolution)).toStrictEqual([]);
      },
    );
  });

  it("blocks when nearest-wins would run a version the project did not ask for", async () => {
    await withCypressProject(
      { version: "13.15.0", range: "^14.0.0", workspace: true },
      async (project) => {
        // The member has 13, the workspace has the 14 the project asked for.
        const hoisted = join(project.workspaceRoot, "node_modules", "cypress");
        await mkdir(hoisted, { recursive: true });
        await writeFile(
          join(hoisted, "package.json"),
          JSON.stringify({ name: "cypress", version: "14.2.0" }),
        );

        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );
        const ambiguity = blockingCypressDiagnostics(resolution).find(
          (diagnostic) => diagnostic.code === "CYPRESS_AMBIGUOUS_INSTALLATION",
        );

        expect(ambiguity).toBeDefined();
        // One finding for one problem: the plain drift diagnostic is suppressed when the ambiguity explains it.
        expect(codesOf(resolution)).not.toContain(
          "CYPRESS_DECLARED_RANGE_UNSATISFIED",
        );
        expect(isCypressResolved(resolution)).toBe(false);
      },
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Composition and contract                                                   */
/* -------------------------------------------------------------------------- */

describe("the composed resolver", () => {
  it("answers the same question the direct call does", async () => {
    await withCypressProject({ version: "13.15.0" }, async (project) => {
      const resolver = createCypressResolver({
        workspaceRoot: project.workspaceRoot,
        compatibility: COMPATIBILITY,
        satisfiesRange,
        host: createNodeCypressResolutionHost(project.workspaceRoot, NO_PATH),
      });

      const viaFactory = await resolver.resolve(project.projectRoot);
      const direct = await resolve(project.projectRoot, project.workspaceRoot);

      // The factory exists to fix the boundary and the machine facts once. If its answer differed from the direct
      // call, one of them would be assembling the question differently.
      expect(viaFactory).toStrictEqual(direct);
    });
  });

  it("returns a frozen result whose every code is catalogued", async () => {
    await withCypressProject(
      { version: "13.15.0", linkOutsideWorkspace: true },
      async (project) => {
        const resolution = await resolve(
          project.projectRoot,
          project.workspaceRoot,
        );

        expect(Object.isFrozen(resolution)).toBe(true);
        expect(Object.isFrozen(resolution.diagnostics)).toBe(true);

        // A code outside the catalogue would be a diagnostic nobody has guidance for, which is how a report ends
        // up saying "something went wrong" with no next step.
        for (const code of codesOf(resolution)) {
          expect(CYPRESS_RESOLUTION_DIAGNOSTIC_CODES).toContain(code);
        }
      },
    );
  });

  it("describes itself in one line that is safe to log", async () => {
    await withCypressProject({ version: "13.15.0" }, async (project) => {
      const summary = describeCypressResolution(
        await resolve(project.projectRoot, project.workspaceRoot),
      );

      expect(summary).toContain("13.15.0");
      expect(summary).toContain("direct");
      expect(summary).toContain("1 candidate");
    });
  });

  it("is deterministic across two readings of one tree", async () => {
    await withCypressProject({ version: "13.15.0" }, async (project) => {
      // A reading of a tree that has not changed must not depend on which call happened first.
      expect(
        await resolve(project.projectRoot, project.workspaceRoot),
      ).toStrictEqual(
        await resolve(project.projectRoot, project.workspaceRoot),
      );
    });
  });

  it("refuses a project root outside the workspace, without touching the tree", async () => {
    await withCypressProject({ version: "13.15.0" }, async (project) => {
      // A boundary that does not contain the project: the caller passed us the wrong thing.
      const elsewhere = join(project.workspaceRoot, "..", "not-the-workspace");

      const resolution = await resolve(project.projectRoot, elsewhere);

      // Nothing was identified, and the only thing said is the boundary failure. A walk performed anyway would
      // have produced a candidate the rest of the pipeline would then have to un-trust.
      expect(resolution.detected).toBe(false);
      expect(resolution.selected).toBeNull();
      expect(resolution.candidates).toStrictEqual([]);
      expect(codesOf(resolution)).toStrictEqual(["CYPRESS_OUTSIDE_WORKSPACE"]);
    });
  });
});
