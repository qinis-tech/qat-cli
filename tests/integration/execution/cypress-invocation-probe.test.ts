/**
 * Invocation proven against a real child process.
 *
 * Everything else in this folder tests a translation. This file tests the thing the translations
 * exist to protect: what a child process actually receives when the tool launches it.
 *
 * The probe (`tests/fixtures/executable/probe.js`) reports its argv, working directory, interpreter
 * and a presence-only view of its environment, and writes nothing to disk. That combination is what
 * makes the two claims below checkable rather than merely stated:
 *
 *   * **Arguments are data.** A tag containing `&`, `|`, `$(…)` or backticks arrives verbatim, and a
 *     payload built to create a file when interpreted as shell syntax creates nothing. Without the
 *     canary, a quoting bug is invisible until it is a security report.
 *   * **Standard input is closed.** A child that waits for end-of-file sees it, so no run can hang
 *     waiting for an answer nobody was going to send.
 *
 * The second half goes through the Cypress process seam, where the contract deliberately trades text
 * for a digest — which is why the verbatim-argument assertion lives one layer down and this half
 * asserts what the seam is actually allowed to expose: the facts, the exit code, and the failure code
 * that a real errno produces.
 */
import { access, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

import { isApplicationError } from "~/core/errors/application-error.js";
import { ErrorCode } from "~/core/errors/index.js";
import { runProcess } from "~/core/process/index.js";
import type {
  CypressProcessInvoker,
  CypressProcessResult,
  CypressStreamCapture,
} from "~/execution/adapters/cypress/process-adapter.js";
import { invokeCypress } from "~/execution/adapters/cypress/process-adapter.js";
import type { CypressInvocationPlan } from "~/execution/index.js";

/**
 * The probe, located relative to this file rather than to the working directory.
 *
 * `vitest` runs with the repository as its cwd today, but a suite that depends on that is a suite
 * that breaks the first time someone runs it from a subdirectory or under a different runner.
 */
const PROBE = fileURLToPath(
  new URL("../../fixtures/executable/probe.js", import.meta.url),
);

/** Bounds every spawn in this file, so a hang is a failure rather than a stuck CI job. */
const SPAWN_TIMEOUT_MS = 10_000;

const created: string[] = [];

afterEach(async () => {
  await Promise.all(
    created.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

async function projectDirectory(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "qat-probe-"));
  created.push(root);
  return root;
}

interface ProbeReport {
  readonly argv: readonly string[];
  readonly cwd: string;
  readonly script: string | null;
  readonly execPath: string;
  readonly platform: string;
  readonly nodeVersion: string;
  readonly pid: number;
  readonly stdinIsTTY: boolean;
  readonly environment: Readonly<Record<string, boolean>>;
}

/** Runs the probe through the approved process utility. */
async function runProbe(
  args: readonly string[],
  options: {
    readonly cwd?: string;
    readonly env?: Record<string, string>;
  } = {},
) {
  return runProcess({
    executable: process.execPath,
    args: [PROBE, ...args],
    timeoutMs: SPAWN_TIMEOUT_MS,
    ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
    ...(options.env === undefined ? {} : { env: options.env }),
  });
}

function reportOf(stdout: string): ProbeReport {
  // One JSON line, by construction: the probe writes nothing else to stdout, so a parse failure here
  // means the fixture or the capture changed rather than that the assertion was wrong.
  return JSON.parse(stdout.trim()) as ProbeReport;
}

/**
 * Every character group here means something to a shell.
 *
 * Backticks are literal inside a double-quoted string, so the entry that needs them does not need an
 * escape — and the stray quote characters that would otherwise live here are omitted, because each
 * one costs a reader a moment of counting to be sure the string is what it looks like.
 */
const HOSTILE_ARGUMENTS = [
  "--tag",
  "x & echo pwned",
  "--spec",
  "cypress/e2e/a $(id).cy.ts",
  "--group",
  "`id`; | > < --not-a-flag",
] as const;

describe("what a child process actually receives", () => {
  it("delivers every argument verbatim, with no shell interpretation", async () => {
    const result = await runProbe(HOSTILE_ARGUMENTS);
    const report = reportOf(result.stdout);

    // The whole test. Every character group in `HOSTILE_ARGUMENTS` would mean something to a shell,
    // so byte-for-byte equality after a round trip through a real process is the strongest statement
    // this file can make about argument handling.
    expect(report.argv).toStrictEqual([...HOSTILE_ARGUMENTS]);
  });

  it("creates nothing, even when the arguments are written as shell commands", async () => {
    const root = await projectDirectory();
    const canary = join(root, "canary");

    // Backticks cannot appear unescaped inside a template literal, so this one is concatenated.
    const backticked = "`touch " + canary + "`";

    await runProbe([
      "--tag",
      `; touch ${canary}`,
      "--spec",
      `$(touch ${canary})`,
      backticked,
      `&& touch ${canary}`,
    ]);

    // Four syntaxes, one outcome: if any part of the chain were a shell, one of them would have
    // produced the file. This is the only assertion in the file that proves a *negative*, and the
    // only one that would still fail in a world where the arguments were shell-quoted correctly by
    // luck.
    await expect(access(canary)).rejects.toThrow();
  });

  it("starts in the project directory it was given", async () => {
    const root = await projectDirectory();

    const result = await runProbe([], { cwd: root });
    const report = reportOf(result.stdout);

    // Compared against the *resolved* directory: on macOS the temporary root is `/var/folders/...`,
    // which is a symlink to `/private/var/...`, and a child reports where it really is.
    expect(report.cwd).toBe(await realpath(root));
  });

  it("runs under the interpreter the tool is running on", async () => {
    const result = await runProbe([]);
    const report = reportOf(result.stdout);

    expect(report.execPath).toBe(process.execPath);
    expect(report.nodeVersion).toBe(process.version);
  });

  it("reports a non-terminal standard input", async () => {
    const result = await runProbe([]);

    expect(reportOf(result.stdout).stdinIsTTY).toBe(false);
  });

  it("closes standard input, so a child waiting for end-of-file is not left hanging", async () => {
    // A regression guard rather than a nicety: with a pipe left open, this child blocked until the
    // timeout ended it, and the failure read as "the process timed out" rather than "nobody closed
    // stdin". The assertion is that the child reaches its own `end` handler at all.
    const result = await runProcess({
      executable: process.execPath,
      args: [
        "-e",
        "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write('eof'))",
      ],
      timeoutMs: SPAWN_TIMEOUT_MS,
    });

    expect(result.stdout).toBe("eof");
  });

  it("reports the exit code the child chose", async () => {
    const result = await runProbe([], { env: { PROBE_EXIT_CODE: "7" } });

    // A non-zero exit is data, not an exception — the central contract of the utility.
    expect(result.exitCode).toBe(7);
  });

  it("passes the environment it was given, merged over its own", async () => {
    const result = await runProbe([], {
      env: {
        PROBE_ENV_KEYS: "QAT_PROBE_OVERRIDE,PATH",
        QAT_PROBE_OVERRIDE: "yes",
      },
    });

    const presence = reportOf(result.stdout).environment;
    expect(presence["QAT_PROBE_OVERRIDE"]).toBe(true);
    expect(presence["PATH"]).toBe(true);
  });

  it("preserves a trailing newline rather than trimming it", async () => {
    const result = await runProcess({
      executable: process.execPath,
      args: ["-e", "process.stdout.write('line\\n')"],
      timeoutMs: SPAWN_TIMEOUT_MS,
    });

    // Trimming would change what a parser sees, and a report reader is a parser.
    expect(result.stdout).toBe("line\n");
  });
});

/* -------------------------------------------------------------------------- */
/* Through the Cypress process seam                                            */
/* -------------------------------------------------------------------------- */

const EMPTY_CAPTURE: CypressStreamCapture = Object.freeze({
  bytes: 0,
  text: null,
  location: null,
  truncated: false,
  digest: null,
});

function captureOf(text: string): CypressStreamCapture {
  return {
    bytes: new TextEncoder().encode(text).length,
    text,
    location: null,
    truncated: false,
    digest: null,
  };
}

/**
 * A real invoker, mirroring the one composition builds.
 *
 * The probe file stands in for the Cypress entry point, so the seam sees exactly what it would see in
 * production: a command, an argument vector whose first element is the script, a working directory and
 * a complete environment. If `createProcessInvoker` is ever exported from the composition root, this
 * local copy should be replaced by it.
 */
const realInvoker: CypressProcessInvoker = async (request) => {
  const startedAt = new Date();

  try {
    const result = await runProcess({
      executable: request.command,
      args: [...request.arguments],
      cwd: request.workingDirectory,
      env: request.environment,
      timeoutMs: request.timeoutMs,
      signal: request.cancellation,
    });

    return {
      started: true,
      exitCode: result.exitCode,
      signal: null,
      timedOut: false,
      interrupted: false,
      startedAt: startedAt.toISOString(),
      completedAt: new Date().toISOString(),
      durationMs: result.durationMs,
      standardOutput: captureOf(result.stdout),
      standardError: captureOf(result.stderr),
      error: null,
    } satisfies CypressProcessResult;
  } catch (error) {
    // Only the "never started" case is translated; anything else is a defect and is rethrown, because
    // turning a timeout into a launch failure would describe a process that did exist.
    if (
      !isApplicationError(error) ||
      error.code !== ErrorCode.processExecutableNotFound
    ) {
      throw error;
    }

    return {
      started: false,
      exitCode: null,
      signal: null,
      timedOut: false,
      interrupted: false,
      startedAt: null,
      completedAt: null,
      durationMs: null,
      standardOutput: EMPTY_CAPTURE,
      standardError: EMPTY_CAPTURE,
      error: { name: "ProcessExecutionError", code: "ENOENT" },
    };
  }
};

/** A plan shaped like a real one, with the probe standing in for the framework's CLI. */
function planFor(
  workingDirectory: string,
  environment: Record<string, string>,
): CypressInvocationPlan {
  return {
    framework: { name: "cypress", version: "14.2.0" },
    command: process.execPath,
    arguments: [PROBE],
    workingDirectory,
    environment,
    timeout: Object.freeze({
      overallMs: SPAWN_TIMEOUT_MS,
      terminationGraceMs: 1_000,
    }),
    fingerprint: "0".repeat(64),
    issues: [],
  };
}

describe("the Cypress process seam over a real spawn", () => {
  it("reduces the launch to facts and a reference, never to text", async () => {
    const root = await projectDirectory();

    const facts = await invokeCypress(realInvoker, {
      plan: planFor(root, { PATH: process.env["PATH"] ?? "" }),
      capture: { mode: "memory" },
      cancellation: new AbortController().signal,
    });

    expect(facts.started).toBe(true);
    expect(facts.exitCode).toBe(0);
    expect(facts.reportedFailureCode).toBeNull();
    expect(facts.cause).toBeNull();

    // The seam's whole point: a size and a digest, not the transcript. That is why the
    // verbatim-argument assertion in this file goes through the utility rather than through here.
    expect(facts.standardOutput?.capture).toBe("captured");
    expect(facts.standardOutput?.bytes).toBeGreaterThan(0);
    expect(facts.standardOutput?.digest).toMatch(/^[0-9a-f]{64}$/);
    expect(facts.standardOutput?.location).toBeNull();
  });

  it("records both instants and a monotonic duration", async () => {
    const root = await projectDirectory();

    const facts = await invokeCypress(realInvoker, {
      plan: planFor(root, { PATH: process.env["PATH"] ?? "" }),
      capture: { mode: "memory" },
      cancellation: new AbortController().signal,
    });

    expect(facts.timing.startedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(facts.timing.completedAt).toMatch(/^\d{4}-\d{2}-\d{2}T.*Z$/);
    expect(facts.timing.durationMs).toBeGreaterThanOrEqual(0);
  });

  it("carries a non-zero exit through as a fact", async () => {
    const root = await projectDirectory();

    const facts = await invokeCypress(realInvoker, {
      plan: planFor(root, {
        PATH: process.env["PATH"] ?? "",
        PROBE_EXIT_CODE: "7",
      }),
      capture: { mode: "memory" },
      cancellation: new AbortController().signal,
    });

    expect(facts.exitCode).toBe(7);
    // A failing child is a result, not an infrastructure failure: nothing is reported here.
    expect(facts.reportedFailureCode).toBeNull();
  });

  it("turns a real missing-executable errno into a launch failure", async () => {
    const root = await projectDirectory();

    const facts = await invokeCypress(realInvoker, {
      plan: {
        ...planFor(root, { PATH: process.env["PATH"] ?? "" }),
        command: join(root, "definitely-not-a-binary"),
      },
      capture: { mode: "memory" },
      cancellation: new AbortController().signal,
    });

    expect(facts.started).toBe(false);
    expect(facts.exitCode).toBeNull();
    expect(facts.cause).toStrictEqual({
      name: "ProcessExecutionError",
      code: "ENOENT",
    });
    // The distinction only this layer can make: "you have not installed it" rather than "something
    // went wrong", which is what the attempt record needs in order to be actionable.
    expect(facts.reportedFailureCode).toBe("EXECUTABLE_NOT_FOUND");
  });
});
