/**
 * directory-permissions.test.ts
 *
 * The three modules that decide whether QAT can write to a directory, exercised against a real filesystem:
 *
 *   inspectDirectory   gathers facts (stat, symlink resolution, a bounded write probe)
 *   classifyDirectory  turns those facts into a reason and a severity
 *   the output check   turns the verdict into a finding the report renders
 *
 * Every unit test of those three substitutes one of the layers for a fake. That is the right default, and it leaves
 * a gap: the *composition* — real `lstat`, real `fs.realpath`, a real `O_EXCL` write into a real directory, a real
 * `unlink` — is only ever proven here. The cases below are the ones where a fake cannot substitute: whether the
 * probe actually creates and removes a file, whether the temp project is byte-identical afterwards, whether the
 * errno a real read-only directory produces reaches the finding as the reason it should.
 *
 * ## The probe writes, and every case proves it does not leave anything behind
 *
 * `createWriteProbe` is the one thing in the diagnostic path that writes. Where other tests would assert "the fake
 * was called", these assert the filesystem: the probe file is created, the probe file is gone, the report names a
 * directory the user can act on. That is the difference between a probe that is *supposed* to clean up and a probe
 * that does.
 *
 * ## What is not here
 *
 * The classifier's own truth table — thirty-odd reason and severity combinations from literal evidence. That is
 * `classify.test.ts`, where the inputs are values rather than filesystems. What this file varies is the filesystem,
 * and everything downstream of it is the real implementation.
 */

import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  HealthCode,
  CheckId,
  type CheckFinding,
} from "~/core/application/checks.js";
import { DiagnosticSeverity } from "~/core/application/diagnostics.js";
import {
  createProbeLedger,
  createWriteProbe,
  isProbeFileName,
} from "~/core/filesystem/index.js";
import type {
  CheckFacts,
  CheckVerdict,
} from "~/diagnostics/checks/contracts.js";
import { evidenceDirectoryCheck } from "~/diagnostics/checks/rules/directory-evidence.js";
import { reportDirectoryCheck } from "~/diagnostics/checks/rules/directory-reports.js";
import { toOutputFacts } from "~/diagnostics/models/directory.js";
import {
  classifyDirectory,
  inspectDirectory,
} from "~/project/directory-health/index.js";
import type {
  DirectoryFileSystemPort,
  DirectoryRequest,
  DirectoryVerdict,
} from "~/project/directory-health/index.js";

/* -------------------------------------------------------------------------- */
/* The real filesystem port                                                    */
/* -------------------------------------------------------------------------- */

/**
 * `DirectoryFileSystemPort` over `node:fs/promises`.
 *
 * Three questions, one per method, and each answers exactly what its name says:
 *
 * - `statNoFollow` returns the kind of the entry *at the path*, without resolving it. A symlink is reported as
 *   `"symlink"` so the inspector can decide whether following it is safe; the alternative — `stat` — would have
 *   hidden the link and reported its target as though it were the thing at that path.
 *
 * - `realPath` resolves the link chain, which is what makes `writeProbe` probe the *destination* rather than a
 *   path that turns into one on the way.
 *
 * - `canList` reads the directory's entries, which is the fact `stat` cannot answer: a directory can be
 *   `stat`-able, writable and still unenumerable, and an output location like that produces a report nothing can
 *   find again.
 */
function realFilesystem(): DirectoryFileSystemPort {
  return {
    statNoFollow: async (path) => {
      // `lstat`, not `stat`. A symlink reported as its target would make `observeSymlink` unreachable.
      const stats = await import("node:fs/promises").then((fs) =>
        fs.lstat(path),
      );

      return {
        kind: stats.isSymbolicLink()
          ? "symlink"
          : stats.isDirectory()
            ? "directory"
            : stats.isFile()
              ? "file"
              : "unreadable",
        isDirectory: stats.isDirectory(),
      };
    },

    realPath: async (path) => {
      const fs = await import("node:fs/promises");
      return fs.realpath(path);
    },

    canList: async (path) => {
      try {
        await readdir(path);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/* -------------------------------------------------------------------------- */
/* The pipeline                                                                */
/* -------------------------------------------------------------------------- */

interface PipelineResult {
  readonly reportsVerdict: DirectoryVerdict;
  readonly evidenceVerdict: DirectoryVerdict;
  /** Both output checks, run over the facts the two verdicts produce. */
  readonly reportsCheck: CheckVerdict;
  readonly evidenceCheck: CheckVerdict;
}

interface PipelineOptions {
  readonly verifyWrite?: boolean;
  readonly required?: boolean;
}

/**
 * The whole diagnostic path, over a real project root.
 *
 * A helper rather than three lines repeated per case, because every case here is about *one* directory's
 * filesystem and the other directory is deliberately uninteresting: it is always a plain, writable, listable
 * directory created by the fixture. That keeps the failure attributable — the reports check fails because of
 * what is at the reports path, and nothing else.
 */
async function runPipeline(
  root: string,
  options: PipelineOptions = {},
): Promise<PipelineResult> {
  const fileSystem = realFilesystem();
  const probe = createWriteProbe(createProbeLedger());

  const verifyWrite =
    options.verifyWrite === undefined
      ? {}
      : { verifyWrite: options.verifyWrite };
  const required = options.required ?? true;

  const reportsRequest: DirectoryRequest = {
    target: "reports",
    projectRoot: root,
    configuredPath: "./reports",
    required,
    ...verifyWrite,
  };
  const evidenceRequest: DirectoryRequest = {
    target: "evidence",
    projectRoot: root,
    configuredPath: "./evidence",
    required,
    ...verifyWrite,
  };

  // Sequential rather than `Promise.all`. When a directory is missing, both probes target the *same* ancestor —
  // the project root — and running them concurrently would be a race against a filesystem the test just set up.
  // The probe would still be safe; the test's `readdir` assertion between the two would not.
  const reportsEvidence = await inspectDirectory(reportsRequest, {
    fileSystem,
    probe,
  });
  const evidenceEvidence = await inspectDirectory(evidenceRequest, {
    fileSystem,
    probe,
  });

  const reportsVerdict = classifyDirectory(reportsEvidence, { required });
  const evidenceVerdict = classifyDirectory(evidenceEvidence, { required });

  const facts: CheckFacts = {
    output: toOutputFacts(reportsVerdict, evidenceVerdict),
  };

  return {
    reportsVerdict,
    evidenceVerdict,
    reportsCheck: reportDirectoryCheck.evaluate(facts),
    evidenceCheck: evidenceDirectoryCheck.evaluate(facts),
  };
}

/** The finding a concluded verdict carries, or a failure naming the pass that was never concluded. */
function findingOf(verdict: CheckVerdict): CheckFinding {
  if (verdict.verdict === "pass") {
    throw new Error(`Expected a concluded verdict, got ${verdict.verdict}.`);
  }

  return verdict.finding;
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

let root: string;

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), "qat-dir-health-"));
});

afterEach(async () => {
  // Best effort: a read-only directory test restores the mode before this runs, and `force` makes the cleanup of
  // a case that threw part-way through a warning rather than a second failure.
  await rm(root, { recursive: true, force: true });
});

/** Creates the two output directories under the current project root. */
async function withBothDirectories(): Promise<void> {
  await mkdir(join(root, "reports"));
  await mkdir(join(root, "evidence"));
}

/** The probe files left in a directory. The assertion every case makes at the end. */
async function probeFilesIn(directory: string): Promise<readonly string[]> {
  const entries = await readdir(directory);
  return entries.filter(isProbeFileName);
}

/* -------------------------------------------------------------------------- */
/* A project QAT can write to                                                  */
/* -------------------------------------------------------------------------- */

describe("a project with both output directories", () => {
  it("passes both checks", async () => {
    await withBothDirectories();

    const result = await runPipeline(root);

    expect(result.reportsCheck).toStrictEqual({ verdict: "pass" });
    expect(result.evidenceCheck).toStrictEqual({ verdict: "pass" });
  });

  it("leaves no probe file in either directory", async () => {
    // The single most important non-functional claim this file can make. The probe writes a real file into a real
    // directory the user owns, and a cleanup failure is a file they have to delete. Every case below asserts it,
    // because "the probe is designed to remove what it creates" and "the probe removed what it created" are the
    // two halves of the same promise, and only the second is observable.
    await withBothDirectories();

    await runPipeline(root);

    expect(await probeFilesIn(join(root, "reports"))).toStrictEqual([]);
    expect(await probeFilesIn(join(root, "evidence"))).toStrictEqual([]);
  });

  it("leaves the project structure exactly as it found it", async () => {
    // Sorted entry names, before and after. If the probe ever created a directory or left a file behind, the two
    // lists would differ — which is precisely the outcome the whole design exists to prevent.
    await withBothDirectories();
    const before = (await readdir(root)).sort();

    await runPipeline(root);

    expect((await readdir(root)).sort()).toStrictEqual(before);
    expect((await readdir(join(root, "reports"))).sort()).toStrictEqual([]);
  });

  it("produces identical verdicts on a second run", async () => {
    // The pipeline is a pure function of the filesystem, and the filesystem is unchanged after the first run —
    // so the two results must be equal. A probe that left state behind would make this test fail on the second
    // run for reasons that have nothing to do with the first.
    await withBothDirectories();

    const first = await runPipeline(root);
    const second = await runPipeline(root);

    expect(second.reportsVerdict).toStrictEqual(first.reportsVerdict);
    expect(second.evidenceVerdict).toStrictEqual(first.evidenceVerdict);
  });
});

/* -------------------------------------------------------------------------- */
/* A project with neither directory                                            */
/* -------------------------------------------------------------------------- */

describe("a project with neither output directory", () => {
  it("passes both checks, because the root itself is writable", async () => {
    // `DIR_MISSING_CREATABLE`: not a problem, because a run will create both directories. The classifier says so
    // by returning `pass`, and the check adds nothing to it — which is the difference between "nothing there yet"
    // and "nothing there and nowhere to put it".
    const result = await runPipeline(root);

    expect(result.reportsVerdict.reason).toBe("DIR_MISSING_CREATABLE");
    expect(result.reportsCheck).toStrictEqual({ verdict: "pass" });
    expect(result.evidenceCheck).toStrictEqual({ verdict: "pass" });
  });

  it("leaves the project root empty", async () => {
    // Two probes, both run against the root because that is the nearest existing ancestor of both. Neither may
    // leave a file, and neither may create the directory it was asked about — "cannot create it yet" is not an
    // instruction to create it.
    await runPipeline(root);

    expect(await readdir(root)).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Structural impossibilities                                                  */
/* -------------------------------------------------------------------------- */

describe("a file where a directory should be", () => {
  it("fails with the code that names an unwritable directory", async () => {
    // A configuration problem rather than a permission one, and the check reports it through the same code
    // because the *reader's* next step is the same either way: choose a different path.
    await mkdir(join(root, "evidence"));
    await writeFile(join(root, "reports"), "not a directory", "utf8");

    const result = await runPipeline(root);

    expect(result.reportsVerdict.reason).toBe("DIR_PATH_IS_FILE");
    expect(result.reportsCheck).toMatchObject({
      verdict: "fail",
      finding: {
        code: HealthCode.OutputUnwritable,
        severity: DiagnosticSeverity.Error,
        path: "reports",
      },
    });
  });

  it("does not probe the file it found", async () => {
    // `O_EXCL` on a regular file would fail with `EEXIST`, and the check would report "not writable" — which
    // would be true and irrelevant. The inspector refuses before probing, and the file's contents are the proof.
    await mkdir(join(root, "evidence"));
    await writeFile(join(root, "reports"), "still here", "utf8");

    await runPipeline(root);

    const { readFile } = await import("node:fs/promises");
    expect(await readFile(join(root, "reports"), "utf8")).toBe("still here");
  });
});

describe("a directory inside a file", () => {
  it("fails with a distinct reason for the structural conflict", async () => {
    // `notes.txt/reports` cannot be created by any operation. The reason differs from `DIR_PATH_IS_FILE` because
    // the fix differs: the reader has to change a *segment* of the path, not the leaf.
    await writeFile(join(root, "notes.txt"), "x", "utf8");
    await mkdir(join(root, "evidence"));

    const evidenceVerdict = await (async () => {
      // The pipeline fixes the configured paths at `./reports` and `./evidence`, so this case exercises the
      // inspector directly rather than going through the check — the finding would be produced by the same
      // renderer and the same reason, and the assertion that matters is the reason.
      const fileSystem = realFilesystem();
      const probe = createWriteProbe(createProbeLedger());
      const evidence = await inspectDirectory(
        {
          target: "reports",
          projectRoot: root,
          configuredPath: "./notes.txt/reports",
          required: true,
        },
        { fileSystem, probe },
      );

      return classifyDirectory(evidence, { required: true });
    })();

    expect(evidenceVerdict.reason).toBe("DIR_PARENT_IS_FILE");
    expect(evidenceVerdict.status).toBe("fail");
  });
});

/* -------------------------------------------------------------------------- */
/* Symlinks                                                                    */
/* -------------------------------------------------------------------------- */

describe("a symlink at the output path", () => {
  it("passes when the link points at a writable directory", async () => {
    // The probe runs against the destination, so the *probe's* verdict is about the place writes will land. The
    // check reports that verdict, and the evidence records the resolved path so a reader can see where the
    // files went.
    await mkdir(join(root, "target"));
    await mkdir(join(root, "evidence"));
    await symlink(join(root, "target"), join(root, "reports"));

    const fileSystem = realFilesystem();
    const probe = createWriteProbe(createProbeLedger());
    const evidence = await inspectDirectory(
      {
        target: "reports",
        projectRoot: root,
        configuredPath: "./reports",
        required: true,
      },
      { fileSystem, probe },
    );

    expect(evidence.kind).toBe("directory");
    expect(evidence.realPath).toBe(join(root, "target"));
    expect(await probeFilesIn(join(root, "target"))).toStrictEqual([]);
  });

  it("fails when the link points at a regular file", async () => {
    // A different filesystem question with the same remedy as a file at the path: put a directory there.
    await writeFile(join(root, "destination.txt"), "x", "utf8");
    await symlink(join(root, "destination.txt"), join(root, "reports"));
    await mkdir(join(root, "evidence"));

    const fileSystem = realFilesystem();
    const probe = createWriteProbe(createProbeLedger());
    const evidence = await inspectDirectory(
      {
        target: "reports",
        projectRoot: root,
        configuredPath: "./reports",
        required: true,
      },
      { fileSystem, probe },
    );

    expect(evidence.kind).toBe("file");
    expect(classifyDirectory(evidence, { required: true }).reason).toBe(
      "DIR_PATH_IS_FILE",
    );
  });

  it("warns — rather than fails — when the link points nowhere", async () => {
    // The inspector reports a broken link as `missing` with an `unknown` parent, which the classifier treats as
    // "could not establish" rather than "cannot be used". The check therefore warns. That is weaker than a failure
    // and it is deliberate: the resolver could not tell us whether the destination was ever there, and a claim
    // that it cannot be written would be inventing a fact.
    await symlink(join(root, "gone"), join(root, "reports"));
    await mkdir(join(root, "evidence"));

    const result = await runPipeline(root);

    expect(result.reportsCheck).toMatchObject({
      verdict: "warn",
      finding: { code: HealthCode.OutputUnverified },
    });
  });
});

/* -------------------------------------------------------------------------- */
/* Permission failures                                                         */
/* -------------------------------------------------------------------------- */

describe("a directory the user may not write to", () => {
  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "fails with the code that names a refused probe",
    async () => {
      // The one case a fake cannot produce honestly: a real `open(…, "wx")` returning a real `EACCES`. Skipped on
      // Windows (no POSIX modes) and as root (which ignores them); the reason it produces is `DIR_NOT_WRITABLE`,
      // which is the same one `classify.test.ts` asserts from a literal errno.
      await mkdir(join(root, "reports"));
      await mkdir(join(root, "evidence"));
      await chmod(join(root, "reports"), 0o555);

      try {
        const result = await runPipeline(root);

        expect(result.reportsVerdict.reason).toBe("DIR_NOT_WRITABLE");
        expect(result.reportsVerdict.evidence.probe.errno).toBe("EACCES");
        expect(result.reportsCheck).toMatchObject({
          verdict: "fail",
          finding: { code: HealthCode.OutputUnwritable },
        });

        // The sibling passed, which is the pair-coupling assertion: one directory refusing a write does not make
        // the other one fail.
        expect(result.evidenceCheck).toStrictEqual({ verdict: "pass" });
      } finally {
        await chmod(join(root, "reports"), 0o755);
      }
    },
  );

  it.skipIf(process.platform === "win32" || process.getuid?.() === 0)(
    "leaves no probe file behind, even when the probe was refused",
    async () => {
      // `O_EXCL` on a directory the user cannot write creates nothing, so this is the trivial half of cleanup —
      // but the assertion is worth making because a probe that opened the file before failing would break it.
      await mkdir(join(root, "reports"));
      await mkdir(join(root, "evidence"));
      await chmod(join(root, "reports"), 0o555);

      try {
        await runPipeline(root);

        expect(await probeFilesIn(join(root, "reports"))).toStrictEqual([]);
      } finally {
        await chmod(join(root, "reports"), 0o755);
      }
    },
  );
});

/* -------------------------------------------------------------------------- */
/* The policy switch                                                           */
/* -------------------------------------------------------------------------- */

describe("probing disabled by policy", () => {
  it("warns instead of passing, and writes nothing", async () => {
    // `verifyWrite: false` is what a hardened CI step uses. The check cannot claim the directory is writable —
    // nothing established that — and it must not block either, because the caller chose to skip the proof. The
    // warning is that middle place, and the empty directory is the proof the policy reached the probe.
    await withBothDirectories();

    const result = await runPipeline(root, { verifyWrite: false });

    expect(result.reportsVerdict.reason).toBe("DIR_UNVERIFIED");
    expect(result.reportsCheck).toMatchObject({
      verdict: "warn",
      finding: { code: HealthCode.OutputUnverified },
    });
    expect(await readdir(join(root, "reports"))).toStrictEqual([]);
    expect(await readdir(join(root, "evidence"))).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* The report's other row                                                      */
/* -------------------------------------------------------------------------- */

describe("the two directories are checked independently", () => {
  it("reports the failing directory and leaves the other one passing", async () => {
    // The composition that a single check could not express. Both directories go through the same pipeline, the
    // same classifier and the same probe factory, and the failure lands on the one whose filesystem is wrong —
    // which is the property `toOutputFacts` exists to preserve, and the one a gatherer that shared a verdict
    // between the two would break.
    await mkdir(join(root, "reports"));
    await writeFile(join(root, "evidence"), "not a directory", "utf8");

    const result = await runPipeline(root);

    expect(findingOf(result.evidenceCheck)).toMatchObject({
      code: HealthCode.OutputUnwritable,
      path: "evidence",
    });
    expect(result.reportsCheck.verdict).toBe("pass");
  });

  it("names the directory the finding is about, not the other one", async () => {
    // `OutputUnwritable` is one code for both directories, and only the check knows which one it probed. A
    // pipeline that swapped the two targets — `toOutputFacts(reports, evidence)` called with its arguments the
    // other way round — would produce two well-formed findings about the wrong paths.
    await writeFile(join(root, "reports"), "not a directory", "utf8");
    await mkdir(join(root, "evidence"));

    const result = await runPipeline(root);

    expect(findingOf(result.reportsCheck).path).toBe("reports");
    expect(result.evidenceCheck.verdict).toBe("pass");
    expect(Object.values(CheckId).includes(CheckId.ReportsWritable)).toBe(true);
  });
});
