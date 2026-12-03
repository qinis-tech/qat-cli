/**
 * The directory contract `qat init` depends on.
 *
 * This file sits beside the command because the defect it guards was in the *command*, not in the resolver: `init` and
 * `init <dir>` resolved the same directory differently, so one exited `0` with `exists` and the other exited `2`. The
 * fix was to stop resolving in the command at all and hand both inputs to the shared resolver — which means the behaviour
 * `init` now relies on has to be pinned where a reviewer can find it next to the command that relies on it.
 *
 * `tests/unit/project/working-directory.test.ts` covers the resolver as a unit. What is asserted here is narrower and
 * differently motivated: the three inputs `init` supplies, the precedence between them, and the two properties a refusal
 * depends on — a message that names *which* input was wrong, and a result that is already absolute.
 *
 * ## The two properties a caller cannot re-derive
 *
 *   **Provenance.** The returned `source` is what turns "is not a directory" into "the directory named by --cwd is not a
 *   directory". A command that re-derived the origin from its own arguments would be a second opinion about precedence.
 *
 *   **Absoluteness.** Everything downstream — the configuration path, the detection root, the error context — is written
 *   against a resolved path. A command that resolved lazily would leave `./x` reaching the writer.
 *
 * ## What is deliberately absent
 *
 * No assertion about how `initCommand` declares its positional. The command definition's internal shape is not the
 * contract a user sees, and a test that pinned it would break on a refactor that changed nothing observable. The
 * positional's existence is covered by `qat init <dir>` in `tests/e2e/init.test.ts` and by the help text in
 * `tests/e2e/help.test.ts`, which are the two places a change would actually be felt.
 *
 * ## Every path is canonicalised first
 *
 * `scratch()` returns a `realpath`, because a temporary directory is not the directory its own name suggests: on macOS
 * `/var/folders/…` resolves to `/private/var/folders/…`, so a suite that compares against the pre-resolution name passes on
 * Linux and fails there. The same care is why absoluteness is asserted with `isAbsolute` rather than a leading slash.
 */
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { WorkingDirectorySource } from "~/core/application/ports.js";
import { InvalidArgumentError } from "~/core/errors/index.js";
import { resolveWorkingDirectory } from "~/project/working-directory.js";

const created: string[] = [];

/**
 * A throwaway directory, canonicalised.
 *
 * `realpath` rather than the raw `mkdtemp` result: the resolver normalises absolute paths, so a comparison against a
 * symlinked temporary directory would fail on macOS while passing everywhere else.
 */
async function scratch(): Promise<string> {
  const root = await realpath(
    await mkdtemp(join(tmpdir(), "qat-init-resolution-")),
  );

  created.push(root);

  return root;
}

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

/** Runs the resolver and returns the refusal it raised, failing the test if it resolved. */
async function refusal(input: {
  readonly argument?: string;
  readonly option?: string;
  readonly processDirectory: string;
}): Promise<InvalidArgumentError> {
  try {
    await resolveWorkingDirectory(
      {
        ...(input.argument === undefined ? {} : { argument: input.argument }),
        ...(input.option === undefined ? {} : { option: input.option }),
      },
      input.processDirectory,
    );
  } catch (error) {
    if (error instanceof InvalidArgumentError) return error;
    throw error;
  }

  throw new Error("expected the resolver to refuse, and it chose a directory");
}

/* -------------------------------------------------------------------------- */
/* The three inputs init supplies                                            */
/* -------------------------------------------------------------------------- */

describe("the three sources", () => {
  it("prefers the positional argument over the option", async () => {
    const root = await scratch();
    const fromArgument = join(root, "argument");
    const fromOption = join(root, "option");
    await mkdir(fromArgument);
    await mkdir(fromOption);

    const resolved = await resolveWorkingDirectory(
      { argument: fromArgument, option: fromOption },
      root,
    );

    // Precedence is the resolver's, and the command's only job is to supply both inputs. Asserting the *source* as well as
    // the path is what makes this a test of precedence rather than of two equally valid directories.
    expect(resolved.directory).toBe(fromArgument);
    expect(resolved.source).toBe(WorkingDirectorySource.Argument);
  });

  it("uses the option when no positional was given", async () => {
    const root = await scratch();
    const fromOption = join(root, "option");
    await mkdir(fromOption);

    const resolved = await resolveWorkingDirectory(
      { option: fromOption },
      root,
    );

    expect(resolved.directory).toBe(fromOption);
    expect(resolved.source).toBe(WorkingDirectorySource.Option);
  });

  it("falls back to the process directory when neither was given", async () => {
    const root = await scratch();

    const resolved = await resolveWorkingDirectory({}, root);

    expect(resolved.directory).toBe(root);
    expect(resolved.source).toBe(WorkingDirectorySource.Process);
  });
});

/* -------------------------------------------------------------------------- */
/* What both commands must agree on                                          */
/* -------------------------------------------------------------------------- */

describe("the shape of the answer", () => {
  it("resolves a relative argument against the process directory, not against the option", async () => {
    // The distinction that made `init` and `doctor` disagree: a relative positional is relative to where the command was
    // run, and the option is a *candidate directory*, not a base for resolving the other candidate.
    const root = await scratch();
    await mkdir(join(root, "packages", "api"), { recursive: true });

    const resolved = await resolveWorkingDirectory(
      { argument: "./packages/api" },
      root,
    );

    expect(resolved.directory).toBe(join(root, "packages", "api"));
  });

  it("returns an absolute path, so no caller has to resolve it again", async () => {
    const root = await scratch();

    const resolved = await resolveWorkingDirectory({ argument: "." }, root);

    expect(resolved.directory).toBe(root);
    // `isAbsolute`, not a leading slash: the suite runs on three platforms, and one of them spells an absolute path `C:\`.
    expect(isAbsolute(resolved.directory)).toBe(true);
  });

  it("does not ascend: a subdirectory of a project resolves to the subdirectory", async () => {
    // Looking upwards is discovery's decision and it is off by default. A resolver that walked up would make
    // `qat init ./packages/api` initialise the monorepo root instead of the package.
    const root = await scratch();
    await mkdir(join(root, "packages", "api"), { recursive: true });

    const resolved = await resolveWorkingDirectory(
      { argument: "packages/api" },
      root,
    );

    expect(resolved.directory).toBe(join(root, "packages", "api"));
  });

  it("trims the value it accepts", async () => {
    // A trailing space around a pasted path is an artefact almost every time it appears, and preserving it turns a copied
    // command into "is not a directory" — a failure with no workaround. A directory genuinely named with padding is
    // reachable by running the command inside it, which is why trimming is the side of this trade that has an escape.
    //
    // If this fails, `assertUsable` is still returning the value unchanged and `init " ./x"` names a directory nobody has.
    const root = await scratch();
    await mkdir(join(root, "api"));

    const resolved = await resolveWorkingDirectory(
      { argument: "  ./api  " },
      root,
    );

    expect(resolved.directory).toBe(join(root, "api"));
  });
});

/* -------------------------------------------------------------------------- */
/* Refusals                                                                  */
/* -------------------------------------------------------------------------- */

describe("refusals name the input that was wrong", () => {
  it("refuses a path that is not a directory, naming the argument", async () => {
    const root = await scratch();
    const missing = join(root, "not-here");

    const error = await refusal({ argument: missing, processDirectory: root });

    expect(error.message).toContain("named as an argument");
    expect(error.message).toContain(missing);
    expect(error.context["source"]).toBe(WorkingDirectorySource.Argument);
  });

  it("refuses a path that is not a directory, naming the option", async () => {
    // The same condition reported against a different input. Without this case, a resolver that always said "argument"
    // would pass the test above and send a `--cwd` user looking at a flag they never passed.
    const root = await scratch();
    const missing = join(root, "not-here");

    const error = await refusal({ option: missing, processDirectory: root });

    expect(error.message).toContain("--cwd");
    expect(error.context["source"]).toBe(WorkingDirectorySource.Option);
  });

  it("refuses a file where a directory was named", async () => {
    // A *file* at a real path, which is the only setup that exercises the check: a resolver testing `exists` rather than
    // `isDirectory` would accept this and hand a file to the configuration writer.
    const root = await scratch();
    const file = join(root, "api");
    await writeFile(file, "", "utf8");

    const error = await refusal({ argument: file, processDirectory: root });

    expect(error.message).toContain("is not a directory");
    expect(error.message).toContain(file);
  });

  it("treats a blank argument as supplied and invalid, never as absent", async () => {
    // The distinction the option parser makes for every other value: falling back to the process directory here would
    // initialise a project the user did not name.
    const root = await scratch();

    const error = await refusal({ argument: "   ", processDirectory: root });

    expect(error.message).toMatch(/empty or contains only whitespace/);
    expect(error.context["source"]).toBe(WorkingDirectorySource.Argument);
  });

  it("refuses a value containing a null byte, without echoing the byte", async () => {
    const root = await scratch();

    const error = await refusal({
      argument: `packages${"\0"}api`,
      processDirectory: root,
    });

    expect(error.message).toMatch(/null byte/);
    // The offending value is deliberately not interpolated: printing a control character can move the cursor, and the
    // reader needs the diagnosis rather than the bytes.
    expect(error.message).not.toContain("\0");
  });
});
