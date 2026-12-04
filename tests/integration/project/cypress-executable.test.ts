/**
 * Executable resolution against a real filesystem.
 *
 * The unit suites drive every stage through a literal tree, which is fast and pins behaviour
 * precisely — but a fake host cannot prove three things, and this file exists for those three:
 *
 *   1. **Containment through a real symlink.** `realPath` on a real link into a real directory is
 *      the only way to show that a package pointing outside its own tree is refused, because the
 *      whole point is that the *filesystem* resolves the path, not the caller's string handling.
 *   2. **Real mode bits.** A `.js` entry without the execute bit is perfectly launchable through an
 *      interpreter, and a shim without it is not directly launchable. Those are facts about inodes.
 *   3. **A workspace that is itself a link.** On macOS every temporary directory lives under `/var`,
 *      which is a symlink to `/private/var`; containment has to survive that, and a literal tree can
 *      only imitate it.
 *
 * Everything is materialised under `mkdtemp`, so nothing here touches the repository or runs a
 * project's own scripts. The interpreter is the Node binary running the suite, which is present by
 * construction on every platform.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { nodeProbe } from "../../helpers/cypress-executable.js";

import { resolveCypressExecutable } from "~/project/cypress-executable/resolve.js";
import { resolveWorkingDirectory } from "~/project/cypress-executable/working-directory.js";
import type { CypressResolution } from "~/project/cypress-resolution/contracts.js";
import { createNodeCypressResolutionHost } from "~/project/cypress-resolution/host.js";

const ENTRY_BODY = "#!/usr/bin/env node\nrequire('cypress/cli');\n";

/** Every tree created by a test, removed afterwards even when the test failed. */
const created: string[] = [];

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

interface ProjectLayout {
  /** The approved workspace boundary: the temporary root itself. */
  readonly root: string;
  readonly app: string;
  readonly moduleDirectory: string;
  readonly packageRoot: string;
  readonly entryPath: string;
  readonly shimPath: string;
}

interface ProjectOptions {
  /** What the installed package declares. `null` omits the field entirely. */
  readonly binDeclaration?: string | Record<string, string> | null;
  /** Entry file contents, or `null` to leave the file unwritten. */
  readonly entryBody?: string | null;
  /** POSIX mode for the entry file. Ignored on Windows, which has no mode bits. */
  readonly entryMode?: number;
  readonly shim?: "symlink" | "none" | "unexecutable";
}

/**
 * Writes a project that looks like a real install.
 *
 * The shim is a *relative* symlink, as npm creates it, rather than an absolute one: an absolute
 * link would let a broken containment check pass, because the target string happens to sit inside
 * the package root already.
 */
async function materialise(
  options: ProjectOptions = {},
): Promise<ProjectLayout> {
  const {
    binDeclaration = { cypress: "./bin/cypress" },
    entryBody = ENTRY_BODY,
    entryMode = 0o755,
    shim = "symlink",
  } = options;

  const root = await mkdtemp(join(tmpdir(), "qat-exec-"));
  created.push(root);

  const app = join(root, "app");
  const moduleDirectory = join(app, "node_modules");
  const packageRoot = join(moduleDirectory, "cypress");
  const entryPath = join(packageRoot, "bin", "cypress");
  const shimPath = join(moduleDirectory, ".bin", "cypress");

  await mkdir(join(packageRoot, "bin"), { recursive: true });
  await mkdir(join(moduleDirectory, ".bin"), { recursive: true });

  await writeFile(
    join(app, "package.json"),
    JSON.stringify({ name: "app", devDependencies: { cypress: "^14.0.0" } }),
  );

  await writeFile(
    join(packageRoot, "package.json"),
    JSON.stringify({
      name: "cypress",
      version: "14.2.0",
      ...(binDeclaration === null ? {} : { bin: binDeclaration }),
    }),
  );

  if (entryBody !== null) {
    await writeFile(
      entryPath,
      entryBody,
      process.platform === "win32" ? {} : { mode: entryMode },
    );
  }

  if (shim === "symlink") {
    await symlink(
      "../cypress/bin/cypress",
      shimPath,
      process.platform === "win32" ? "file" : undefined,
    );
  } else if (shim === "unexecutable") {
    await writeFile(shimPath, "#!/bin/sh\n", { mode: 0o644 });
  }

  return { root, app, moduleDirectory, packageRoot, entryPath, shimPath };
}

/** A resolution that points at the materialised tree, with the real paths on disk. */
function resolutionFor(
  project: ProjectLayout,
  binEntry: string | null = "./bin/cypress",
): CypressResolution {
  const selected = {
    packageRoot: project.packageRoot,
    manifestPath: join(project.packageRoot, "package.json"),
    version: "14.2.0",
    source: "direct" as const,
    moduleDirectory: project.moduleDirectory,
    satisfiesDeclaredRange: true,
    binEntry,
  };

  return {
    detected: true,
    layout: "node_modules",
    projectRoot: project.app,
    workspaceRoot: project.root,
    declaredRange: "^14.0.0",
    declaredRangeField: "devDependencies",
    manifestReadable: true,
    selected,
    candidates: [selected],
    executable: null,
    executableIsExecutable: false,
    diagnostics: [],
  };
}

/**
 * Resolution through the real host, with an empty environment so PATH cannot influence results.
 *
 * `binEntry` is tested against `undefined` rather than coalesced: `null` is a meaningful value here
 * — "the package declares no entry point" — and `options.binEntry ?? "./bin/cypress"` silently
 * replaced it with the default, which made two of the cases below pass for the wrong reason.
 */
async function resolveReal(
  project: ProjectLayout,
  options: { readonly binEntry?: string | null } = {},
) {
  const host = createNodeCypressResolutionHost(project.root, {});
  const binEntry =
    options.binEntry === undefined ? "./bin/cypress" : options.binEntry;

  return resolveCypressExecutable(resolutionFor(project, binEntry), {
    host,
    // The binary running this suite: present on every platform, and the same one the resolver
    // would choose in production when the tool is run under Node.
    nodeRuntime: nodeProbe({
      execPath: process.execPath,
      version: process.version,
    }),
  });
}

/** Every path under a directory, sorted, for before-and-after comparison. */
async function listing(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true });
  return entries.map(String).sort();
}

const codesOf = (resolution: { diagnostics: readonly { code: string }[] }) =>
  resolution.diagnostics.map((diagnostic) => diagnostic.code);

const runningAsRoot =
  process.platform !== "win32" &&
  typeof process.getuid === "function" &&
  process.getuid() === 0;

describe("a project created on disk", () => {
  it("resolves the declared entry through the running interpreter", async () => {
    const project = await materialise();

    const resolution = await resolveReal(project);

    expect(resolution.resolved).toBe(true);
    expect(resolution.launcher?.strategy).toBe("node-entry");
    expect(resolution.launcher?.command).toBe(process.execPath);
    expect(resolution.launcher?.workingDirectory).toBe(project.app);
    expect(resolution.diagnostics).toStrictEqual([]);
  });

  it("reports the size and shebang it actually measured", async () => {
    const project = await materialise();

    const resolution = await resolveReal(project);

    expect(resolution.entryValidation?.shebang).toBe("#!/usr/bin/env node");
    expect(resolution.entryValidation?.sizeBytes).toBe(
      new TextEncoder().encode(ENTRY_BODY).length,
    );
    expect(resolution.entryValidation?.kind).toBe("javascript");
  });

  it("refuses a declared file that was never written", async () => {
    const project = await materialise({ entryBody: null });

    const resolution = await resolveReal(project);

    expect(resolution.resolved).toBe(false);
    expect(codesOf(resolution)).toContain("CYPRESS_ENTRY_MISSING");
  });

  it("refuses a directory sitting where the entry point should be", async () => {
    const project = await materialise({ entryBody: null });
    await mkdir(project.entryPath, { recursive: true });

    const resolution = await resolveReal(project);

    expect(codesOf(resolution)).toContain("CYPRESS_ENTRY_NOT_A_FILE");
  });

  it("leaves the project exactly as it found it", async () => {
    const project = await materialise();
    const before = await listing(project.root);

    await resolveReal(project);

    // Resolution is read-only. An integration test is the only place this can be checked against a
    // real tree, and a stray write here would be invisible to every unit suite.
    expect(await listing(project.root)).toStrictEqual(before);
  });

  it("is deterministic across two runs over the same tree", async () => {
    const project = await materialise();

    const first = await resolveReal(project);
    const second = await resolveReal(project);

    expect(second).toStrictEqual(first);
  });
});

describe.runIf(process.platform !== "win32")(
  "POSIX links and mode bits",
  () => {
    it("discovers a real shim symlink and classifies it", async () => {
      const project = await materialise();

      const resolution = await resolveReal(project);

      expect(resolution.shim?.kind).toBe("posix-script");
      expect(resolution.shim?.path.endsWith(".bin/cypress")).toBe(true);
    });

    it("resolves an entry that carries no execute bit, because an interpreter needs none", async () => {
      const project = await materialise({ entryMode: 0o644 });

      const mode = await stat(project.entryPath);
      const resolution = await resolveReal(project);

      // Two assertions that together mean something: the fixture really has no execute bit, and the
      // launch does not care. The mode is a fact about an inode; the strategy reads the file.
      expect(mode.mode & 0o111).toBe(0);
      expect(resolution.resolved).toBe(true);
      expect(resolution.launcher?.strategy).toBe("node-entry");
      expect(resolution.launcher?.interpreter).not.toBeNull();
    });

    it("reports a shim without the execute bit as evidence, without refusing the launch", async () => {
      const project = await materialise({ shim: "unexecutable" });

      const resolution = await resolveReal(project);

      // The entry resolves, so the launch is fine; the shim's mode would matter only to a strategy
      // that executed it directly, which is exactly the strategy that is off by default.
      expect(resolution.launcher?.strategy).toBe("node-entry");
      expect(resolution.shim).not.toBeNull();
    });

    it("refuses a shim that links outside the package", async () => {
      const project = await materialise({ binDeclaration: null, shim: "none" });
      const outside = join(project.root, "outside");
      await mkdir(outside, { recursive: true });
      await writeFile(join(outside, "cli.js"), ENTRY_BODY);

      // Three levels up from `.bin/` lands at the temporary root, outside the package boundary.
      await symlink("../../../outside/cli.js", project.shimPath);

      const resolution = await resolveReal(project, { binEntry: null });

      // Real `realpath` is what catches this. A string-only containment check would have accepted the
      // link's target text, which never mentions the package root at all.
      expect(resolution.resolved).toBe(false);
      expect(codesOf(resolution)).toContain("CYPRESS_ENTRY_NOT_DECLARED");
    });

    it("resolves through a package-manager store symlink", async () => {
      const project = await materialise({ binDeclaration: null, shim: "none" });
      const store = join(
        project.moduleDirectory,
        ".pnpm",
        "cypress@14.2.0",
        "node_modules",
        "cypress",
      );

      await mkdir(join(store, "bin"), { recursive: true });
      await writeFile(
        join(store, "package.json"),
        JSON.stringify({ name: "cypress", version: "14.2.0" }),
      );
      await writeFile(join(store, "bin", "cypress"), ENTRY_BODY, {
        mode: 0o755,
      });
      await symlink(join(store, "bin", "cypress"), project.shimPath);

      const host = createNodeCypressResolutionHost(project.root, {});
      const resolution = await resolveCypressExecutable(
        {
          ...resolutionFor(project, null),
          selected: {
            packageRoot: store,
            manifestPath: join(store, "package.json"),
            version: "14.2.0",
            source: "direct",
            moduleDirectory: project.moduleDirectory,
            satisfiesDeclaredRange: true,
            binEntry: null,
          },
        },
        { host, nodeRuntime: nodeProbe({ execPath: process.execPath }) },
      );

      expect(resolution.resolved).toBe(true);
      expect(resolution.launcher?.strategy).toBe("node-entry");
    });

    it.skipIf(runningAsRoot)(
      "refuses an entry point this user cannot read",
      async () => {
        const project = await materialise();
        await chmod(project.entryPath, 0o000);

        const resolution = await resolveReal(project);

        // Root ignores the mode, so the case is skipped there rather than asserted into a lie.
        expect(codesOf(resolution)).toContain("CYPRESS_ENTRY_UNREADABLE");
      },
    );

    it("accepts a project root reached through a directory symlink", async () => {
      const project = await materialise();
      const link = join(project.root, "linked-app");
      await symlink("app", link);

      const host = createNodeCypressResolutionHost(project.root, {});
      const result = await resolveWorkingDirectory(host, link);

      // Containment is judged on resolved paths, so a link inside the workspace is fine — and this is
      // the shape macOS gives every temporary directory under `/var`.
      expect(result.diagnostics).toStrictEqual([]);
      expect(result.changedBySymlink).toBe(true);
    });
  },
);

describe.runIf(process.platform === "win32")("Windows shims", () => {
  it("classifies a batch-only installation and refuses it", async () => {
    const project = await materialise({ binDeclaration: null, shim: "none" });
    await writeFile(
      join(project.moduleDirectory, ".bin", "cypress.cmd"),
      "@echo off\r\n",
    );

    const resolution = await resolveReal(project, { binEntry: null });

    expect(resolution.shim?.kind).toBe("windows-batch");
    expect(codesOf(resolution)).toContain("CYPRESS_SHIM_REQUIRES_SHELL");
    expect(resolution.launcher).toBeNull();
  });
});
