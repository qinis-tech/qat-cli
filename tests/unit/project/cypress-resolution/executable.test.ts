/**
 * Locating the CLI entry point.
 *
 * Every case here is a tree shape: which files exist under `.bin`, whether the one that exists can be launched,
 * and whether the package declares a fallback. The host is literal, so the same suite runs identically on a
 * machine with no Cypress and on one with several.
 *
 * The Windows branch is exercised by passing the platform rather than by running on Windows — the same reason the
 * resolver's containment check takes a platform. Without that, half of this file would only execute on the runner
 * that happens to be Windows.
 */
import { join, parse } from "node:path";

import { describe, expect, it } from "vitest";

import {
  resolveExecutable,
  type CypressPackageCandidate,
} from "../../../../src/project/cypress-resolution/index.js";
import {
  fakeHost,
  type FakeTree,
} from "../../../helpers/cypress-resolution-host.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const WORKSPACE = join(parse(process.cwd()).root, "fixtures", "workspace");
const ROOT = join(WORKSPACE, "packages", "app");
const MODULES = join(ROOT, "node_modules");
const PACKAGE_ROOT = join(MODULES, "cypress");
const PACKAGE_MANIFEST = join(PACKAGE_ROOT, "package.json");
const BIN = join(MODULES, ".bin");
const SHIM = join(BIN, "cypress");

/** A candidate as discovery would hand one over, minus whatever a test varies. */
function candidate(
  overrides: Partial<CypressPackageCandidate> = {},
): CypressPackageCandidate {
  return {
    packageRoot: PACKAGE_ROOT,
    manifestPath: PACKAGE_MANIFEST,
    version: "13.15.0",
    source: "direct",
    moduleDirectory: MODULES,
    satisfiesDeclaredRange: true,
    binEntry: null,
    ...overrides,
  };
}

interface RunOptions {
  readonly platform?: NodeJS.Platform;
  readonly files?: FakeTree["files"];
  /** Paths the current user may execute — the only way a POSIX shim is launchable. */
  readonly executables?: readonly string[];
  readonly directories?: readonly string[];
  /** The `bin` entry discovery carried on the candidate. */
  readonly binEntry?: string | null;
}

async function run(options: RunOptions = {}) {
  const { host, calls } = fakeHost(
    WORKSPACE,
    {
      files: options.files ?? {},
      executables: options.executables ?? [],
      directories: options.directories ?? [],
    },
    options.platform ?? "linux",
  );

  const resolution = await resolveExecutable(
    host,
    candidate({ binEntry: options.binEntry ?? null }),
  );

  return { resolution, calls };
}

/* -------------------------------------------------------------------------- */
/* The shim                                                                   */
/* -------------------------------------------------------------------------- */

describe("resolveExecutable — the shim", () => {
  it("uses the POSIX shim when it exists and can be executed", async () => {
    const { resolution } = await run({ executables: [SHIM] });

    expect(resolution.executable).toStrictEqual({
      path: SHIM,
      kind: "shim",
      variant: "",
    });
    expect(resolution.executableIsExecutable).toBe(true);
    expect(resolution.diagnostics).toStrictEqual([]);
  });

  it("prefers the shim to a declared bin entry", async () => {
    // The shim is what a user runs, so it is what this tool runs — the declaration is a fallback for when the link
    // has been pruned, not an alternative.
    const { resolution } = await run({
      executables: [SHIM],
      files: {
        [join(PACKAGE_ROOT, "bin", "cypress")]: "#!/usr/bin/env node\n",
      },
      binEntry: "bin/cypress",
    });

    expect(resolution.executable?.kind).toBe("shim");
  });

  it("ignores a directory occupying the shim name", async () => {
    // A directory is not launchable, so the search continues rather than failing on the first match. Without this,
    // a stray `node_modules/.bin/cypress` folder would report "executable missing" with no indication why.
    const { resolution } = await run({
      directories: [SHIM],
      binEntry: "bin/cypress",
      files: { [join(PACKAGE_ROOT, "bin", "cypress")]: "" },
      executables: [join(PACKAGE_ROOT, "bin", "cypress")],
    });

    expect(resolution.executable).toMatchObject({ kind: "bin-entry" });
  });

  it("reports a shim that exists but cannot be executed", async () => {
    const { resolution } = await run({ files: { [SHIM]: "#!/bin/sh\n" } });

    expect(resolution.executable).toBeNull();
    expect(resolution.executableIsExecutable).toBe(false);
    expect(resolution.diagnostics).toStrictEqual([
      expect.objectContaining({
        code: "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
        severity: "blocking",
        evidence: [SHIM],
      }),
    ]);
  });

  it("falls through to a working bin entry when the shim is only a permission problem", async () => {
    // The two problems are independent. A shim the user cannot execute does not make a runnable entry point
    // unrunnable, and reporting a permission error while a usable command exists would be advice to fix the wrong
    // thing.
    const declared = join(PACKAGE_ROOT, "bin", "cypress");
    const { resolution } = await run({
      files: { [SHIM]: "#!/bin/sh\n", [declared]: "" },
      executables: [declared],
      binEntry: "bin/cypress",
    });

    expect(resolution.executable).toStrictEqual({
      path: declared,
      kind: "bin-entry",
      variant: "",
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Windows shim variants                                                     */
/* -------------------------------------------------------------------------- */

describe("resolveExecutable — Windows variants", () => {
  it("prefers the .cmd wrapper to the extension-less shell script", async () => {
    // npm writes `cypress`, `cypress.cmd` and `cypress.ps1` side by side on Windows. The extension-less one is a
    // POSIX script that the platform cannot start, so picking it would trade a clear answer for a spawn failure.
    const { resolution } = await run({
      platform: "win32",
      files: { [SHIM]: "#!/bin/sh\n", [`${SHIM}.cmd`]: "@echo off\r\n" },
    });

    expect(resolution.executable).toStrictEqual({
      path: `${SHIM}.cmd`,
      kind: "shim",
      variant: ".cmd",
    });
  });

  it("accepts an .exe and a .ps1 when that is what exists", async () => {
    const asExe = await run({
      platform: "win32",
      files: { [`${SHIM}.exe`]: "" },
    });
    const asShell = await run({
      platform: "win32",
      files: { [`${SHIM}.ps1`]: "" },
    });

    expect(asExe.resolution.executable).toMatchObject({ variant: ".exe" });
    expect(asShell.resolution.executable).toMatchObject({ variant: ".ps1" });
  });

  it("falls back to the extension-less entry when it is the only one", async () => {
    // Last resort rather than never: if the wrappers were pruned, the file that remains is still the entry point,
    // and the platform decides whether it can start.
    const { resolution } = await run({
      platform: "win32",
      files: { [SHIM]: "" },
    });

    expect(resolution.executable).toStrictEqual({
      path: SHIM,
      kind: "shim",
      variant: "",
    });
  });

  it("accepts a linked shim, because Windows has no execute bit", async () => {
    // Package managers routinely link the shim. On POSIX the link is only usable if its target is executable; on
    // Windows existence is the whole test, and treating a junction as "not a file" would refuse every linked
    // install.
    const { resolution } = await run({ platform: "win32" }); // shim absent...
    const linked = await (async () => {
      const { host } = fakeHost(
        WORKSPACE,
        { realPaths: { [SHIM]: join(MODULES, "cypress", "bin", "cypress") } },
        "win32",
      );
      return resolveExecutable(host, candidate());
    })();

    expect(resolution.diagnostics[0]?.code).toBe("CYPRESS_EXECUTABLE_MISSING");
    expect(linked.executable).toStrictEqual({
      path: SHIM,
      kind: "shim",
      variant: "",
    });
  });

  it("does not use a .cmd wrapper on POSIX", async () => {
    // The variant list is platform-specific, so a Windows wrapper file is invisible here — using it would produce
    // a spawn failure on the one platform where the file cannot run.
    const { resolution } = await run({
      files: { [`${SHIM}.cmd`]: "@echo off\r\n" },
    });

    expect(resolution.executable).toBeNull();
    expect(resolution.diagnostics[0]?.code).toBe("CYPRESS_EXECUTABLE_MISSING");
  });
});

/* -------------------------------------------------------------------------- */
/* The declared fallback                                                      */
/* -------------------------------------------------------------------------- */

describe("resolveExecutable — the declared fallback", () => {
  it("resolves the bin entry when the shim has been pruned", async () => {
    const declared = join(PACKAGE_ROOT, "bin", "cypress");
    const { resolution } = await run({
      files: { [declared]: "#!/usr/bin/env node\n" },
      executables: [declared],
      binEntry: "bin/cypress",
    });

    expect(resolution.executable).toStrictEqual({
      path: declared,
      kind: "bin-entry",
      variant: "",
    });
  });

  it("reports a declared entry that is not on disk as missing, not as unexecutable", async () => {
    // The declaration names a file nobody created. That is an installation problem, and telling the reader about
    // permissions would send them to a `chmod` that cannot help.
    const { resolution } = await run({ binEntry: "bin/cypress" });

    expect(resolution.diagnostics[0]?.code).toBe("CYPRESS_EXECUTABLE_MISSING");
  });

  it.each([
    ["a parent traversal", "../escape/cypress"],
    ["an absolute path", "/usr/local/bin/cypress"],
    ["a nested traversal", "bin/../../escape/cypress"],
  ])(
    "refuses a bin entry that leaves the package: %s",
    async (_label, binEntry) => {
      // A manifest is only as trustworthy as the tree it sits in. Without the containment check, a tampered
      // dependency could name any file on the host and this tool would launch it as Cypress.
      const { resolution } = await run({
        binEntry,
        files: { [join(MODULES, "escape", "cypress")]: "" },
        executables: [join(MODULES, "escape", "cypress")],
      });

      expect(resolution.executable).toBeNull();
      expect(resolution.diagnostics[0]?.code).toBe(
        "CYPRESS_EXECUTABLE_MISSING",
      );
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Refusals                                                                   */
/* -------------------------------------------------------------------------- */

describe("resolveExecutable — refusals", () => {
  it("reports a missing executable with both directories as evidence", async () => {
    const { resolution } = await run();

    expect(resolution.executable).toBeNull();
    expect(resolution.executableIsExecutable).toBe(false);
    expect(resolution.diagnostics).toHaveLength(1);
    expect(resolution.diagnostics[0]).toMatchObject({
      code: "CYPRESS_EXECUTABLE_MISSING",
      severity: "blocking",
      // The module directory is where a shim should have been, the package directory is where a declaration would
      // point. Naming both is what lets a reader check the two places the file could be.
      evidence: [MODULES, PACKAGE_ROOT],
    });
  });

  it("reports the shim rather than the declaration when both are unexecutable", async () => {
    // The shim is preferred in every other respect, so it is also the file named first when neither works: it is
    // the one a user would try to run.
    const declared = join(PACKAGE_ROOT, "bin", "cypress");
    const { resolution } = await run({
      files: { [SHIM]: "", [declared]: "" },
      binEntry: "bin/cypress",
    });

    expect(resolution.diagnostics[0]).toMatchObject({
      code: "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
      evidence: [SHIM],
    });
  });

  it("never reports success without a path", async () => {
    // The invariant a caller relies on: `executableIsExecutable` is true only when there is something to launch.
    for (const option of [
      {},
      { files: { [SHIM]: "" } },
      { binEntry: "bin/cypress" },
      { platform: "win32" as const },
    ]) {
      const { resolution } = await run(option);

      expect(resolution.executableIsExecutable).toBe(
        resolution.executable !== null,
      );
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Contract and cost                                                          */
/* -------------------------------------------------------------------------- */

describe("resolveExecutable — contract", () => {
  it("returns frozen parts", async () => {
    const { resolution } = await run({ executables: [SHIM] });

    expect(Object.isFrozen(resolution)).toBe(true);
    expect(Object.isFrozen(resolution.executable)).toBe(true);
    expect(Object.isFrozen(resolution.diagnostics)).toBe(true);
  });

  it("returns an equal value for equal input", async () => {
    const first = await run({ executables: [SHIM] });
    const second = await run({ executables: [SHIM] });

    expect(second.resolution).toStrictEqual(first.resolution);
  });

  it("reads no manifest — the bin entry arrives on the candidate", async () => {
    // The property the candidate field bought: one parse per manifest in the whole resolution, so a second read
    // here would be a second place that knows what a `bin` declaration looks like.
    const { calls } = await run({ binEntry: "bin/cypress" });

    expect(calls.readJson).toStrictEqual([]);
  });

  it("only ever stats paths inside the module directory or the package", async () => {
    // No PATH lookup, no probe of a global installation: this module answers "where is this package's entry
    // point", not "which cypress is on this machine".
    const { calls } = await run({ binEntry: "bin/cypress" });

    expect(calls.findOnPath).toStrictEqual([]);

    for (const path of calls.stat) {
      expect(
        path === SHIM ||
          path.startsWith(`${BIN}`) ||
          path.startsWith(`${PACKAGE_ROOT}`),
      ).toBe(true);
    }
  });
});
