/**
 * Entry-point validation tests.
 *
 * `validateEntry` decides whether a located file is a program this tool is willing to
 * interpret. Every case here corresponds to a real failure from the field — a truncated
 * unpack, a permissions problem, a replaced file, a container with a stale mount — so the
 * assertions are about which *reason* is reported, not merely that something was refused.
 *
 * Three invariants shape the file:
 *
 *   * `kind` is advisory and `diagnostics` are authoritative. A truncated `.js` file is
 *     still labelled JavaScript, and the refusal comes from the size check. Tests that care
 *     about size therefore use a `.js` name so the content verdict stays out of the way, and
 *     one test deliberately does not, to pin the pairing.
 *   * The header is read from the *target* of a link, never from the link, and never from
 *     anywhere but the first `HEAD_BYTES` bytes. Both are asserted through the recorded call
 *     log rather than inferred from the result.
 *   * A fixture that validates a path it never placed is a bug in the fixture, not a case.
 *     `validate()` throws when that happens unless the test says absence is the point — the
 *     two failure modes are otherwise indistinguishable, because a mis-keyed tree produces
 *     exactly the same `CYPRESS_ENTRY_MISSING` as a genuine missing file.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  fakeProject,
  json,
  normalisePath,
  recordingHost,
  type FakeTree,
} from "../../../helpers/cypress-executable.js";

import {
  HEAD_BYTES,
  MINIMUM_ENTRY_BYTES,
  validateEntry,
} from "~/project/cypress-executable/validate.js";
import type { CypressResolutionHost } from "~/project/cypress-resolution/host.js";

const ENTRY_SUFFIX = "/bin/cypress";
const NODE_SHEBANG = "#!/usr/bin/env node";

/** A body long enough to clear `MINIMUM_ENTRY_BYTES` on its own. */
const VALID_BODY = `${NODE_SHEBANG}\nrequire('cypress/cli');\n`;

interface ValidateOptions {
  readonly entryPath?: string;
  /** Wraps the fixture host, for the one case a literal tree cannot express. */
  readonly wrapHost?: (host: CypressResolutionHost) => CypressResolutionHost;
  /**
   * Declares that the validated path is deliberately absent from the tree.
   *
   * Without it, a fixture that writes `cypress.bin` while the helper validates
   * `bin/cypress` produces the same `CYPRESS_ENTRY_MISSING` as a test that meant to check
   * absence — and the second looks like a passing assertion about the first.
   */
  readonly allowMissing?: boolean;
}

async function validate(tree: FakeTree, options: ValidateOptions = {}) {
  const project = fakeProject();
  const { host, calls } = recordingHost(tree);
  const entryPath =
    options.entryPath ?? `${project.packageRoot}${ENTRY_SUFFIX}`;

  // Optional indexing rather than `?? {}` followed by a lookup: the fallback object was
  // only ever there to make the lookup legal, and `?.[` says "this may be absent" without
  // allocating a temporary to say it.
  const placed =
    tree.files?.[entryPath] !== undefined ||
    tree.symlinks?.[entryPath] !== undefined ||
    tree.directories?.includes(entryPath) === true;

  if (!placed && options.allowMissing !== true) {
    throw new Error(
      `Fixture bug: ${entryPath} is not in the tree. Pass { entryPath } to validate the ` +
        `file you placed, or { allowMissing: true } if absence is the point of the test.`,
    );
  }

  // Optional call and nullish fallback, which is exactly what the ternary said in more
  // words: `wrapHost` either exists and returns a host, or it does not exist and the
  // fixture host is used unchanged.
  const effective = options.wrapHost?.(host) ?? host;
  const result = await validateEntry(effective, entryPath, project.packageRoot);

  return { result, calls, project, entryPath };
}

/** Byte length, matching how the validator measures a size. */
function bytesOf(content: string): number {
  return new TextEncoder().encode(content).length;
}

describe("a launchable entry point", () => {
  it("accepts a JavaScript file that opens with a node shebang", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await validate({ files: { [entryPath]: VALID_BODY } });

    expect(result.kind).toBe("javascript");
    expect(result.shebang).toBe(NODE_SHEBANG);
    expect(result.sizeBytes).toBe(bytesOf(VALID_BODY));
    expect(result.diagnostics).toStrictEqual([]);
  });

  it("accepts an extensionless file on the strength of its shebang", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;

    const { result } = await validate(
      { files: { [entryPath]: VALID_BODY } },
      { entryPath },
    );

    // No `.js` suffix anywhere: only the shebang makes this JavaScript.
    expect(result.kind).toBe("javascript");
    expect(codes(result.diagnostics)).toStrictEqual([]);
  });

  it("accepts an extensionless file on the strength of a module marker", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;
    const content = "module.exports = require('./cli');\n";

    const { result } = await validate(
      { files: { [entryPath]: content } },
      { entryPath },
    );

    expect(result.kind).toBe("javascript");
    expect(result.shebang).toBeNull();
  });

  it("reports the declared path, not the target, for a linked entry", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;
    const realEntry = `${project.packageRoot}/lib/cli.js`;

    const { result, calls } = await validate({
      files: { [realEntry]: VALID_BODY },
      symlinks: { [entryPath]: realEntry },
    });

    expect(normalisePath(result.path)).toBe(normalisePath(entryPath));
    expect(result.sizeBytes).toBe(bytesOf(VALID_BODY));
    // The header was read from the target: a link's own "size" is the length of its target
    // string, and sniffing through the link path would leave the size and the content
    // describing two different files.
    expect(calls.readHead).toStrictEqual([normalisePath(realEntry)]);
  });
});

describe("containment", () => {
  it("refuses a path outside the package before touching the filesystem", async () => {
    const outside = "/work/app/other/cypress";

    const { result, calls } = await validate(
      { files: { [outside]: VALID_BODY } },
      { entryPath: outside },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
    ]);
    expect(result.kind).toBe("unknown");
    expect(result.sizeBytes).toBe(0);
    expect(calls.stat).toStrictEqual([]);
  });

  it("refuses an empty path", async () => {
    const { result } = await validate(
      {},
      { entryPath: "", allowMissing: true },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
    ]);
  });

  it("refuses a link that resolves outside the package", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await validate({
      files: { "/opt/vendored/cli.js": VALID_BODY },
      symlinks: { [entryPath]: "/opt/vendored/cli.js" },
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_OUTSIDE_PACKAGE",
    ]);
    expect(result.diagnostics[0]?.evidence.map(normalisePath)).toContain(
      normalisePath("/opt/vendored/cli.js"),
    );
  });
});

describe("existence and file kind", () => {
  it("reports a missing entry point", async () => {
    const { result } = await validate(
      { directories: [] },
      { allowMissing: true },
    );

    expect(codes(result.diagnostics)).toStrictEqual(["CYPRESS_ENTRY_MISSING"]);
    expect(result.kind).toBe("unknown");
  });

  it("reports a directory as not a file, naming the kind it found", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await validate({ directories: [entryPath] });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_A_FILE",
    ]);
    expect(result.diagnostics[0]?.evidence).toContain("directory");
  });

  it("reports a link that resolves to a directory as not a file", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;
    const directory = `${project.packageRoot}/lib`;

    const { result } = await validate({
      directories: [directory],
      symlinks: { [entryPath]: directory },
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_A_FILE",
    ]);
  });

  it("reports an entry point that cannot be read", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    const { result } = await validate({
      files: { [entryPath]: VALID_BODY },
      unreadable: [entryPath],
    });

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_UNREADABLE",
    ]);
    // The size was measured before the read was attempted, so the report keeps it.
    expect(result.sizeBytes).toBe(bytesOf(VALID_BODY));
    expect(result.shebang).toBeNull();
  });

  it("reports a broken link without throwing", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    // The literal tree cannot express "resolves to null", so the one host member that
    // answers that question is overridden for this case alone.
    const { result } = await validate(
      { symlinks: { [entryPath]: "/work/app/nowhere.js" } },
      {
        wrapHost: (host) => ({
          ...host,
          realPath: () => Promise.resolve(null),
        }),
      },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_UNREADABLE",
    ]);
    expect(result.diagnostics[0]?.message).toContain("symbolic link");
  });
});

describe("size", () => {
  it("refuses a truncated file for its size alone when the extension claims JavaScript", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress.js`;

    const { result } = await validate(
      { files: { [entryPath]: "#!/u\n" } },
      { entryPath },
    );

    expect(codes(result.diagnostics)).toStrictEqual(["CYPRESS_ENTRY_EMPTY"]);
    expect(result.sizeBytes).toBe(5);
    // The extension is a fact and `kind` is advisory: the refusal is the size.
    expect(result.kind).toBe("javascript");
    // The sniff still reports what it saw, even though the file is refused.
    expect(result.shebang).toBe("#!/u");
  });

  it("reports both faults for a truncated file whose name says nothing", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;

    // No extension and a partial shebang: neither shortcut fires, so the content verdict
    // joins the size one. This is the pairing that the `.js` case above isolates away.
    const { result } = await validate(
      { files: { [entryPath]: "#!/u\n" } },
      { entryPath },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_EMPTY",
      "CYPRESS_ENTRY_NOT_JAVASCRIPT",
    ]);
  });

  it("accepts a file of exactly the minimum size when its content is a marker", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;
    // Eight bytes, and a marker in them: the smallest file that is both long enough and
    // recognisable, which is the boundary this test exists to pin.
    const content = "require(";

    expect(bytesOf(content)).toBe(MINIMUM_ENTRY_BYTES);
    const { result } = await validate({ files: { [entryPath]: content } });

    expect(codes(result.diagnostics)).toStrictEqual([]);
    expect(result.kind).toBe("javascript");
  });

  it("refuses a file one byte below the minimum", async () => {
    const project = fakeProject();
    // A `.js` name, so the size verdict is the only one under test.
    const entryPath = `${project.packageRoot}/bin/cypress.js`;

    const { result } = await validate(
      { files: { [entryPath]: "abcdefg" } },
      { entryPath },
    );

    expect(bytesOf("abcdefg")).toBe(MINIMUM_ENTRY_BYTES - 1);
    expect(codes(result.diagnostics)).toStrictEqual(["CYPRESS_ENTRY_EMPTY"]);
  });

  it("reports size and content faults together, in that order", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;

    // No extension, no markers, and too short: two independent findings, both reported.
    const { result } = await validate(
      { files: { [entryPath]: "abc" } },
      { entryPath },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_EMPTY",
      "CYPRESS_ENTRY_NOT_JAVASCRIPT",
    ]);
    expect(result.kind).toBe("unknown");
  });
});

describe("content sniffing", () => {
  it("refuses binary content even when the extension claims JavaScript", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress.js`;
    const content = "#!/usr/bin/env node\n\u0000\u0001binary";

    const { result } = await validate(
      { files: { [entryPath]: content } },
      { entryPath },
    );

    // The NUL byte is decisive ahead of every other signal, including the `.js` suffix and
    // the shebang that a real entry would have.
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_JAVASCRIPT",
    ]);
    expect(result.diagnostics[0]?.evidence).toContain("binary content");
  });

  it("refuses plain text under an unsupported extension", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress.bin`;
    const content = "this is not a program, it is padding";

    // The tree key and the validated path must be the same path: `validate` defaults to
    // `<packageRoot>/bin/cypress`, so a fixture that writes `cypress.bin` has to say so.
    const { result } = await validate(
      { files: { [entryPath]: content } },
      { entryPath },
    );

    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_JAVASCRIPT",
    ]);
    expect(result.diagnostics[0]?.evidence).toContain(
      `first ${HEAD_BYTES} bytes inspected`,
    );
  });

  it("strips a byte-order mark before looking for a shebang", async () => {
    const project = fakeProject();
    // No extension: the shebang is the only signal, and a BOM in front of it would hide it.
    const entryPath = `${project.packageRoot}/bin/cypress`;
    const content = `\uFEFF${NODE_SHEBANG}\nrequire('cypress/cli');\n`;

    const { result } = await validate(
      { files: { [entryPath]: content } },
      { entryPath },
    );

    expect(result.kind).toBe("javascript");
    expect(result.shebang).toBe(NODE_SHEBANG);
  });

  it("accepts the plain node shebang", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}/bin/cypress`;
    const content = "#!/usr/bin/node\n";

    const { result } = await validate(
      { files: { [entryPath]: content } },
      { entryPath },
    );

    expect(result.kind).toBe("javascript");
    expect(result.shebang).toBe("#!/usr/bin/node");
  });
});

describe("the sniff window", () => {
  /** An extensionless entry, so only the marker position can make it JavaScript. */
  const MARKER = "require(";

  const buildEntry = (padding: number): FakeTree => {
    const project = fakeProject();
    return {
      files: {
        [`${project.packageRoot}/bin/cypress`]: `${"a".repeat(padding)}${MARKER}${"b".repeat(20)}`,
      },
    };
  };

  it("finds a marker that ends exactly at the window boundary", async () => {
    // The marker occupies bytes padding..padding+7; with padding 504 it ends at 511, the
    // last byte of the window.
    const { result } = await validate(buildEntry(HEAD_BYTES - MARKER.length), {
      entryPath: `${fakeProject().packageRoot}/bin/cypress`,
    });

    expect(result.kind).toBe("javascript");
  });

  it("misses a marker that begins one byte later", async () => {
    // The marker is now split by the window: "require" fits, "(" falls outside. The
    // boundary made visible — the window is exact, not "roughly the first half kilobyte".
    const { result } = await validate(
      buildEntry(HEAD_BYTES - MARKER.length + 1),
      { entryPath: `${fakeProject().packageRoot}/bin/cypress` },
    );

    expect(result.kind).toBe("unknown");
    expect(codes(result.diagnostics)).toStrictEqual([
      "CYPRESS_ENTRY_NOT_JAVASCRIPT",
    ]);
  });

  it("reads no more than the window, whatever the file size", async () => {
    const { calls } = await validate(buildEntry(0), {
      entryPath: `${fakeProject().packageRoot}/bin/cypress`,
    });

    // One header read, on the entry itself — no second pass, no whole-file read.
    expect(calls.readHead).toHaveLength(1);
  });
});

describe("contract", () => {
  it("is deterministic", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;
    const tree: FakeTree = { files: { [entryPath]: VALID_BODY } };

    const first = await validate(tree);
    const second = await validate(tree);

    expect(second.result).toStrictEqual(first.result);
  });

  it("returns a frozen verdict with frozen diagnostics", async () => {
    const { result } = await validate(
      { directories: [] },
      { allowMissing: true },
    );

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.diagnostics)).toBe(true);
  });

  it("never throws, whatever the tree contains", async () => {
    const project = fakeProject();
    const entryPath = `${project.packageRoot}${ENTRY_SUFFIX}`;

    // `allowMissing` here because absence is one of the things being endured: the point of
    // the loop is that the validator returns a verdict for every tree, including one where
    // the file it was pointed at does not exist.
    for (const tree of [
      {},
      { files: { [entryPath]: "" } },
      { files: { [entryPath]: "null" } },
      { files: { [entryPath]: json({ not: "a program" }) } },
      { symlinks: { [entryPath]: "" } },
      {
        files: {
          [entryPath]: "\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000\u0000",
        },
      },
    ] satisfies FakeTree[]) {
      await expect(
        validate(tree, { allowMissing: true }),
      ).resolves.toHaveProperty("result");
    }
  });
});
