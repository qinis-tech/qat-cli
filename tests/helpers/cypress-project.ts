/**
 * Real temporary projects, for the tests that must touch a disk.
 *
 * Most of the resolution behaviour is proved against a literal tree (see
 * `cypress-resolution-host.ts`) because that is fast and platform-independent. This helper
 * exists for the handful of cases where a fake would be the thing under test: symlink
 * containment, pnpm's store layout, an executable bit, a workspace hoist. Those are
 * properties of a filesystem, and pretending otherwise would assert that the fake behaves
 * like a filesystem rather than that the resolver does.
 *
 * Three decisions shape it:
 *
 *  - **Every root is `realpath`-resolved before use.** On macOS a temporary directory lives
 *    under a symlinked `/var`, so a resolver that compares a real path against an unresolved
 *    boundary would refuse a perfectly good project. Handing tests the resolved path keeps
 *    their expectations about *containment* rather than about `TMPDIR`.
 *  - **Cleanup is idempotent and unconditional.** A failing assertion throws out of the test
 *    body, so removal happens in a `finally` and never twice.
 *  - **The shape is data.** Every interesting installation is one option, so a test about
 *    ambiguity is four lines rather than forty lines of `mkdir`.
 */
import {
  chmod,
  mkdir,
  mkdtemp,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** A materialised project, with everything a resolution test needs to name. */
export interface CypressProject {
  /** Absolute, symlink-resolved workspace boundary. Pass this to the resolver as its boundary. */
  readonly workspaceRoot: string;
  /** Absolute, symlink-resolved project root. Equals the workspace root unless `workspace` was set. */
  readonly projectRoot: string;
  /** The module directory Cypress was installed into, when one was created. */
  readonly nodeModulesDirectory: string | null;
  /** The installed package directory, when one was created. */
  readonly packageDirectory: string | null;
  /** The CLI shim, when one was created. */
  readonly executable: string | null;
  /** Removes every directory this helper created. Safe to call more than once. */
  readonly cleanup: () => Promise<void>;
}

export interface CreateCypressProjectOptions {
  /** Version written into the installed package manifest. Omitted means "not installed". */
  readonly version?: string;
  /** Range declared in the project manifest. Omitted means "not declared". */
  readonly range?: string;
  readonly declareIn?: "dependencies" | "devDependencies" | "peerDependencies";
  /** Place the project in `packages/app` and give the root a `workspaces` field. */
  readonly workspace?: boolean;
  /** Install into the workspace root while the project is a member — the hoisted case. */
  readonly hoistToWorkspaceRoot?: boolean;
  /** Install through a `.pnpm` store and symlink `node_modules/cypress` into it. */
  readonly pnpm?: boolean;
  /**
   * Symlink the package to a directory outside the workspace.
   *
   * The one arrangement that separates "resolved" from "resolved somewhere we refuse to
   * trust", and the only way to prove the containment check follows links rather than trusting
   * the path it was given.
   */
  readonly linkOutsideWorkspace?: boolean;
  /** Write a plug-and-play marker and no module directory at all. */
  readonly plugAndPlay?: boolean;
  /** Create the shim without the execute bit. Ignored on Windows, which has no such bit. */
  readonly shimExecutable?: boolean;
  /** Extra files, keyed by path relative to the project root. */
  readonly files?: Readonly<Record<string, string>>;
  /** Extra directories, keyed by path relative to the project root. */
  readonly directories?: readonly string[];
}

/** Writes a manifest, creating its directory if the fixture needs one. */
async function writeJson(path: string, value: unknown): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

/** Writes the platform-appropriate CLI shim and returns its path. */
async function writeShim(
  nodeModules: string,
  executable: boolean,
): Promise<string> {
  const bin = join(nodeModules, ".bin");
  await mkdir(bin, { recursive: true });

  const name = process.platform === "win32" ? "cypress.cmd" : "cypress";
  const path = join(bin, name);
  const content =
    process.platform === "win32"
      ? "@echo off\r\nexit /b 0\r\n"
      : "#!/bin/sh\nexit 0\n";

  await writeFile(path, content, "utf8");
  // Windows has no execute bit; `chmod` there is a no-op rather than an error, and the
  // resolver accepts existence on that platform for exactly this reason.
  await chmod(path, executable ? 0o755 : 0o644);
  return path;
}

/** Installs the package directly into a module directory. */
async function installDirectly(
  nodeModules: string,
  version: string,
): Promise<string> {
  const packageDirectory = join(nodeModules, "cypress");
  await writeJson(join(packageDirectory, "package.json"), {
    name: "cypress",
    version,
  });
  return packageDirectory;
}

/**
 * Installs the package through a pnpm-style store and links it.
 *
 * The real directory lives under `.pnpm`, and `node_modules/cypress` is a symlink into it —
 * which is how pnpm produces a tree whose `realpath` differs from the path a resolution starts
 * from.
 */
async function installThroughStore(
  nodeModules: string,
  version: string,
): Promise<string> {
  const stored = join(
    nodeModules,
    ".pnpm",
    `cypress@${version}`,
    "node_modules",
    "cypress",
  );
  await writeJson(join(stored, "package.json"), { name: "cypress", version });

  const linked = join(nodeModules, "cypress");
  await mkdir(nodeModules, { recursive: true });
  // A junction on Windows, because creating a directory symlink there requires elevation.
  await symlink(
    stored,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  return stored;
}

/** The project manifest, with or without a declaration. */
function projectManifest(
  options: CreateCypressProjectOptions,
): Record<string, unknown> {
  const field = options.declareIn ?? "devDependencies";
  return options.range === undefined
    ? { name: "app", version: "0.0.0", private: true }
    : {
        name: "app",
        version: "0.0.0",
        private: true,
        [field]: { cypress: options.range },
      };
}

/**
 * Materialises a project on disk.
 *
 * Callers are responsible for `cleanup`; `withCypressProject` below does it for them.
 */
export async function createCypressProject(
  options: CreateCypressProjectOptions = {},
): Promise<CypressProject> {
  const roots: string[] = [];
  const created = await realpath(await mkdtemp(join(tmpdir(), "qat-cypress-")));
  roots.push(created);

  const workspaceRoot = created;
  const projectRoot =
    options.workspace === true ? join(created, "packages", "app") : created;

  await mkdir(projectRoot, { recursive: true });

  if (projectRoot !== workspaceRoot) {
    await writeJson(join(workspaceRoot, "package.json"), {
      name: "workspace",
      private: true,
      workspaces: ["packages/*"],
    });
  }

  await writeJson(join(projectRoot, "package.json"), projectManifest(options));

  for (const directory of options.directories ?? []) {
    await mkdir(join(projectRoot, directory), { recursive: true });
  }

  for (const [relative, content] of Object.entries(options.files ?? {})) {
    const path = join(projectRoot, relative);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, content, "utf8");
  }

  let disposed = false;
  const cleanup = async (): Promise<void> => {
    if (disposed) return;
    disposed = true;
    await Promise.all(
      roots.map((root) => rm(root, { recursive: true, force: true })),
    );
  };

  if (options.plugAndPlay === true) {
    await writeFile(
      join(projectRoot, ".pnp.cjs"),
      "// plug-and-play marker\n",
      "utf8",
    );
    return {
      workspaceRoot,
      projectRoot,
      nodeModulesDirectory: null,
      packageDirectory: null,
      executable: null,
      cleanup,
    };
  }

  if (options.version === undefined) {
    // Declared but not installed, or not declared at all: both are real states, and neither
    // should create a module directory that pretends otherwise.
    return {
      workspaceRoot,
      projectRoot,
      nodeModulesDirectory: null,
      packageDirectory: null,
      executable: null,
      cleanup,
    };
  }

  const installRoot =
    options.hoistToWorkspaceRoot === true ? workspaceRoot : projectRoot;
  const nodeModules = join(installRoot, "node_modules");

  if (options.linkOutsideWorkspace === true) {
    const outside = await realpath(
      await mkdtemp(join(tmpdir(), "qat-outside-")),
    );
    roots.push(outside);

    const vendored = join(outside, "cypress");
    await writeJson(join(vendored, "package.json"), {
      name: "cypress",
      version: options.version,
    });

    await mkdir(nodeModules, { recursive: true });
    await symlink(
      vendored,
      join(nodeModules, "cypress"),
      process.platform === "win32" ? "junction" : "dir",
    );

    const executable = await writeShim(
      nodeModules,
      options.shimExecutable !== false,
    );
    return {
      workspaceRoot,
      projectRoot,
      nodeModulesDirectory: nodeModules,
      packageDirectory: vendored,
      executable,
      cleanup,
    };
  }

  const packageDirectory =
    options.pnpm === true
      ? await installThroughStore(nodeModules, options.version)
      : await installDirectly(nodeModules, options.version);

  const executable = await writeShim(
    nodeModules,
    options.shimExecutable !== false,
  );

  return {
    workspaceRoot,
    projectRoot,
    nodeModulesDirectory: nodeModules,
    packageDirectory,
    executable,
    cleanup,
  };
}

/**
 * Runs `body` against a fresh project and removes it afterwards.
 *
 * The `finally` is the point: a failing assertion throws out of `body`, and a suite that
 * leaked a temporary directory per failure would eventually fill a CI runner.
 */
export async function withCypressProject<T>(
  options: CreateCypressProjectOptions,
  body: (project: CypressProject) => Promise<T>,
): Promise<T> {
  const project = await createCypressProject(options);
  try {
    return await body(project);
  } finally {
    await project.cleanup();
  }
}
