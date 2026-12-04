#!/usr/bin/env node
/**
 * Invocation probe: a JavaScript entry point that reports what a child process was
 * actually given.
 *
 * It exists so the executable-resolution and process-seam tests can prove that a launch
 * happened the way the plan said — without a real Cypress installation, without a shell,
 * and without a temporary project containing an executable file.
 *
 * What it reports, and why each field earns its place:
 *
 *   argv          The argument vector arrived verbatim. A tag containing `&`, `|` or
 *                 `$(id)` is data here, not syntax, because nothing in the chain is a
 *                 shell. Nothing else can demonstrate that: a quoting bug is invisible
 *                 until a value is hostile, and by then it is a security defect rather
 *                 than a failing test.
 *   script        Which file was interpreted, so a test asserts the resolved entry point
 *                 rather than the shim that pointed at it.
 *   execPath      Which interpreter ran it, so "the same Node that started the tool" is
 *                 observable instead of merely intended.
 *   cwd           The working directory is the project root the plan named. Cypress
 *                 resolves its configuration, plugins and spec pattern relative to this,
 *                 so the wrong cwd is a silent pass against the wrong project.
 *   environment   A presence-only map for the variables a test asked about. Never values:
 *                 the assertion is "the unrelated credential was not inherited", and a
 *                 fixture that printed values would need a redaction pass to be safe in
 *                 a log file or a CI transcript.
 *
 * ## Controls
 *
 * All of them arrive through the environment rather than argv, deliberately: argv belongs
 * to the test, and putting the probe's own switches in it would place them in the middle
 * of the exact vector under assertion.
 *
 *   PROBE_EXIT_CODE     Exit status to report, 0-255. Default 0.
 *   PROBE_STDERR        Text to write to stderr before reporting.
 *   PROBE_FILLER_BYTES  Write this many `x` to stderr, for capture and truncation tests.
 *   PROBE_DELAY_MS      Wait this long before reporting, for timeout and cancellation tests.
 *   PROBE_SIGNAL        Terminate the process with this signal after reporting, for the
 *                       signal-death path. The report is flushed first, so a test can
 *                       still read what arrived before the process was killed.
 *   PROBE_ENV_KEYS      Comma-separated names to report presence for, e.g. `PATH,MY_TOKEN`.
 *
 * ## Guarantees
 *
 * No imports, so the file runs unchanged under CommonJS and ESM — a fixture that failed
 * for a module-system reason would fail for a reason unrelated to what is being tested.
 *
 * No filesystem writes of any kind. The "no shell" assertions depend on this process being
 * incapable of causing a side effect; a fixture that wrote something would make those
 * assertions ambiguous exactly where they matter most.
 *
 * One JSON line on stdout and nothing else, so a test can parse the transcript without
 * guessing which line is the payload. Filler and error text go to stderr, which is where a
 * framework would put them too.
 */

/**
 * Reads a non-negative integer from the environment, bounded.
 *
 * Invalid input falls back to zero rather than throwing: a probe that crashed on a
 * mis-typed fixture control would look exactly like a probe that the system under test
 * failed to launch, which is the one confusion this file must not create.
 */
function boundedCount(raw, maximum) {
  if (typeof raw !== "string" || raw.length === 0) return 0;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0) return 0;

  return Math.min(parsed, maximum);
}

/**
 * Reads the exit status the test asked for.
 *
 * Out-of-range values become 2 rather than 0: a fixture asked to exit with 300 has a
 * mistake in it, and reporting success would hide that behind a green test.
 */
function exitCodeOf(raw) {
  if (typeof raw !== "string" || raw.length === 0) return 0;

  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 255) return 2;

  return parsed;
}

/** Presence, never values. An absent name reports `false` rather than being omitted. */
function presenceOf(raw) {
  if (typeof raw !== "string" || raw.length === 0) return {};

  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);

  const presence = {};
  for (const name of names) {
    presence[name] = process.env[name] !== undefined;
  }

  return presence;
}

const payload = {
  argv: process.argv.slice(2),
  script: process.argv[1] ?? null,
  cwd: process.cwd(),
  execPath: process.execPath,
  platform: process.platform,
  nodeVersion: process.version,
  pid: process.pid,
  stdinIsTTY: process.stdin.isTTY === true,
  environment: presenceOf(process.env["PROBE_ENV_KEYS"]),
};

const fillerBytes = boundedCount(process.env["PROBE_FILLER_BYTES"], 1_000_000);
if (fillerBytes > 0) {
  process.stderr.write("x".repeat(fillerBytes));
}

const stderrText = process.env["PROBE_STDERR"];
if (typeof stderrText === "string" && stderrText.length > 0) {
  process.stderr.write(stderrText);
}

const signal = process.env["PROBE_SIGNAL"];
const delayMs = boundedCount(process.env["PROBE_DELAY_MS"], 60_000);

/**
 * Reports and, if asked, dies.
 *
 * `process.exitCode` rather than `process.exit()`: setting the code lets Node finish
 * flushing stdout before it exits, which is what makes the report readable in every case.
 * An explicit exit call would race the pipe and produce a truncated payload on a slow or
 * loaded machine — a flake with no obvious cause.
 *
 * The signal is raised from the write callback, so the report is on the pipe before the
 * process is killed. A test that reads a signal death still gets the facts that preceded it.
 */
function report() {
  process.exitCode = exitCodeOf(process.env["PROBE_EXIT_CODE"]);

  process.stdout.write(`${JSON.stringify(payload)}\n`, () => {
    if (typeof signal === "string" && signal.length > 0) {
      process.kill(process.pid, signal);
    }
  });
}

if (delayMs > 0) {
  setTimeout(report, delayMs);
} else {
  report();
}