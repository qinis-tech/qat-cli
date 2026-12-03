/**
 * Unit tests for the process seam.
 *
 * Two properties make this module worth testing on its own, and neither needs a process: the
 * mapping in is a pure field-by-field translation, and the mapping out reduces a measurement into
 * facts without inventing any. Both are tested here with literals, which is the whole reason the
 * seam exists — `invokeCypress` takes the invoker as an argument, so nothing in this file spawns
 * anything.
 *
 * The plan below is a literal rather than something produced by `buildInvocationPlan`. That is
 * deliberate: this module's contract is `CypressInvocationPlan` as declared, and building one
 * through the planner would make a mapping test depend on the argument-vector policy it is not
 * testing. The plan's shape is fully specified, so the literal is complete rather than partial —
 * no cast appears anywhere in this file.
 */
import { describe, expect, it } from "vitest";

import {
  captureOptions,
  processResult,
  streamCapture,
  stubInvoker,
  throwingInvoker,
} from "../../../../helpers/cypress-adapter.js";

import {
  invokeCypress,
  toOutputReference,
  toProcessRequest,
  toRunFacts,
  type CypressProcessInput,
  type CypressStreamCapture,
} from "~/execution/adapters/cypress/index.js";
import type {
  CypressInvocationPlan,
  CypressProcessResult,
  ExecutionFailureCode,
} from "~/execution/index.js";
import { sha256Hex } from "~/shared/utils/digest.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** A prepared launch, complete and frozen-by-intent. */
const PLAN: CypressInvocationPlan = {
  framework: { name: "cypress", version: "13.6.0" },
  command: "/tmp/qat-project/node_modules/.bin/cypress",
  arguments: [
    "run",
    "--browser",
    "chrome",
    "--spec",
    "cypress/e2e/login.cy.ts",
  ],
  workingDirectory: "/tmp/qat-project",
  environment: { PATH: "/usr/bin", API_TOKEN: "resolved-secret-value" },
  timeout: { overallMs: 900_000, terminationGraceMs: 10_000 },
  fingerprint: "a".repeat(64),
  issues: [],
};

function processInput(
  overrides: Partial<CypressProcessInput> = {},
): CypressProcessInput {
  return {
    plan: PLAN,
    capture: captureOptions(),
    cancellation: new AbortController().signal,
    ...overrides,
  };
}

/** The failure code a measurement produced, for one-line assertions. */
function reportedCode(
  result: CypressProcessResult,
): ExecutionFailureCode | null {
  return toRunFacts(result).reportedFailureCode;
}

/* -------------------------------------------------------------------------- */
/* What the seam asks for                                                      */
/* -------------------------------------------------------------------------- */

describe("the request handed to the approved utility", () => {
  it("carries the plan's command, arguments, root and environment unchanged", () => {
    const request = toProcessRequest(processInput());

    expect(request.command).toBe(PLAN.command);
    expect(request.arguments).toStrictEqual(PLAN.arguments);
    expect(request.workingDirectory).toBe(PLAN.workingDirectory);
    expect(request.environment).toStrictEqual(PLAN.environment);
  });

  it("translates the budget without reinterpreting it", () => {
    const request = toProcessRequest(processInput());

    expect(request.timeoutMs).toBe(900_000);
    expect(request.terminationGraceMs).toBe(10_000);
  });

  it("forwards the caller's cancellation signal by identity", () => {
    // By identity, not by value: a copied signal would be a signal nobody can abort.
    const controller = new AbortController();
    const request = toProcessRequest(
      processInput({ cancellation: controller.signal }),
    );

    expect(request.cancellation).toBe(controller.signal);
  });

  it("forwards the capture policy", () => {
    expect(toProcessRequest(processInput()).capture).toBe("memory");

    const toFile = toProcessRequest(
      processInput({
        capture: captureOptions({ mode: "file", outputDirectory: "/tmp/out" }),
      }),
    );

    expect(toFile.capture).toBe("file");
    expect(toFile.outputDirectory).toBe("/tmp/out");
  });

  it("does not modify the plan it was given", () => {
    const plan: CypressInvocationPlan = {
      ...PLAN,
      arguments: [...PLAN.arguments],
    };
    const snapshot = [...plan.arguments];

    toProcessRequest(processInput({ plan }));

    expect(plan.arguments).toStrictEqual(snapshot);
  });

  it("is a pure translation: the same input yields the same request", () => {
    const input = processInput();

    expect(toProcessRequest(input)).toStrictEqual(toProcessRequest(input));
  });
});

/* -------------------------------------------------------------------------- */
/* What a captured stream becomes                                              */
/* -------------------------------------------------------------------------- */

describe("a captured stream", () => {
  it("is referenced by size and digest when the text was kept", () => {
    const reference = toOutputReference("stdout", streamCapture("hello"));

    expect(reference.stream).toBe("stdout");
    expect(reference.capture).toBe("captured");
    expect(reference.bytes).toBe(5);
    expect(reference.digest).toBe(sha256Hex("hello"));
    expect(reference.location).toBeNull();
  });

  it("treats an empty capture as captured rather than as discarded", () => {
    // A stream that produced nothing is not a stream that was thrown away; the digest of the
    // empty string says exactly that, and `discarded` would say something else.
    const reference = toOutputReference("stderr", streamCapture(""));

    expect(reference.capture).toBe("captured");
    expect(reference.digest).toBe(sha256Hex(""));
    expect(reference.bytes).toBe(0);
  });

  it("references a file without fabricating a digest", () => {
    // Hashing the file here would turn a cheap translation into file I/O, and an invented digest
    // is worse than an absent one.
    const reference = toOutputReference(
      "stdout",
      streamCapture("", {
        text: null,
        location: "/tmp/qat-run/stdout.log",
        bytes: 1_048_576,
      }),
    );

    expect(reference.capture).toBe("file");
    expect(reference.location).toBe("/tmp/qat-run/stdout.log");
    expect(reference.digest).toBeNull();
    expect(reference.bytes).toBe(1_048_576);
  });

  it("distinguishes a discarded stream from one that was never opened", () => {
    const discarded = toOutputReference(
      "stderr",
      streamCapture("", { text: null, location: null }),
    );

    expect(discarded.capture).toBe("discarded");
    expect(discarded.digest).toBeNull();
  });

  it("prefers a digest the utility already computed while writing", () => {
    const supplied = "b".repeat(64);
    const reference = toOutputReference(
      "stdout",
      streamCapture("hello", { digest: supplied }),
    );

    expect(reference.digest).toBe(supplied);
  });

  it("carries the truncation flag through", () => {
    expect(
      toOutputReference("stdout", streamCapture("partial", { truncated: true }))
        .truncated,
    ).toBe(true);
  });

  it("produces a lower-case SHA-256 digest", () => {
    expect(toOutputReference("stdout", streamCapture("hello")).digest).toMatch(
      /^[0-9a-f]{64}$/,
    );
  });

  it("is frozen, so a reference cannot be edited after the fact", () => {
    expect(
      Object.isFrozen(toOutputReference("stdout", streamCapture("hello"))),
    ).toBe(true);
  });

  it("does not modify the capture it was given", () => {
    const captured: CypressStreamCapture = streamCapture("hello");
    const snapshot = { ...captured };

    toOutputReference("stdout", captured);

    expect(captured).toStrictEqual(snapshot);
  });

  it("is deterministic", () => {
    expect(toOutputReference("stdout", streamCapture("hello"))).toStrictEqual(
      toOutputReference("stdout", streamCapture("hello")),
    );
  });
});

/* -------------------------------------------------------------------------- */
/* What a measurement becomes                                                  */
/* -------------------------------------------------------------------------- */

describe("a measurement", () => {
  it("becomes facts for a clean run, with no judgement attached", () => {
    const facts = toRunFacts(processResult());

    expect(facts.started).toBe(true);
    expect(facts.exitCode).toBe(0);
    expect(facts.signal).toBeNull();
    expect(facts.timedOut).toBe(false);
    expect(facts.interruptRequested).toBe(false);
    expect(facts.cause).toBeNull();
    expect(facts.reportedFailureCode).toBeNull();
  });

  it("renames the utility's interrupt flag without changing its meaning", () => {
    expect(
      toRunFacts(processResult({ interrupted: true })).interruptRequested,
    ).toBe(true);
  });

  it("keeps a timeout visible in the facts and claims no failure code for it", () => {
    // Classification derives `timed-out` from the flag; a code here would be a second opinion.
    const facts = toRunFacts(processResult({ timedOut: true, exitCode: null }));

    expect(facts.timedOut).toBe(true);
    expect(facts.exitCode).toBeNull();
    expect(facts.reportedFailureCode).toBeNull();
  });

  it("keeps a signal death visible without converting it into a code", () => {
    const facts = toRunFacts(
      processResult({ exitCode: null, signal: "SIGSEGV", error: null }),
    );

    expect(facts.signal).toBe("SIGSEGV");
    expect(facts.exitCode).toBeNull();
    expect(facts.reportedFailureCode).toBeNull();
  });

  it("never infers a failure from a non-zero exit code", () => {
    // A failing suite is a successful execution; the verdict belongs to the report.
    expect(reportedCode(processResult({ exitCode: 1 }))).toBeNull();
  });

  it("copies the timing verbatim, including its absences", () => {
    const facts = toRunFacts(
      processResult({ startedAt: null, completedAt: null, durationMs: null }),
    );

    expect(facts.timing).toStrictEqual({
      startedAt: null,
      completedAt: null,
      durationMs: null,
    });
  });

  it("does not invent timestamps when a measurement carries only a duration", () => {
    // Exactly what the approved utility reports on its own: a monotonic duration and no wall-clock
    // labels. The seam copies that faithfully — stamping the instants is the invoker's job, because
    // only it knows when the call happened, and a builder that derived them from a duration would be
    // inventing a moment nothing observed.
    const facts = toRunFacts(
      processResult({ startedAt: null, completedAt: null, durationMs: 42 }),
    );

    expect(facts.timing.startedAt).toBeNull();
    expect(facts.timing.completedAt).toBeNull();
    expect(facts.timing.durationMs).toBe(42);
  });

  it("references both streams", () => {
    const facts = toRunFacts(
      processResult({
        standardOutput: streamCapture("out"),
        standardError: streamCapture("err"),
      }),
    );

    expect(facts.standardOutput?.stream).toBe("stdout");
    expect(facts.standardOutput?.digest).toBe(sha256Hex("out"));
    expect(facts.standardError?.stream).toBe("stderr");
    expect(facts.standardError?.digest).toBe(sha256Hex("err"));
  });

  it("reduces a platform error to an identity, never a message", () => {
    const facts = toRunFacts(
      processResult({
        started: false,
        exitCode: null,
        error: { name: "Error", code: "ENOENT" },
      }),
    );

    expect(facts.cause).toStrictEqual({ name: "Error", code: "ENOENT" });
    expect(Object.keys(facts.cause ?? {}).sort()).toStrictEqual([
      "code",
      "name",
    ]);
  });
});

describe("the failure codes this seam can justify", () => {
  it.each([
    ["ENOENT", "EXECUTABLE_NOT_FOUND"],
    ["EACCES", "EXECUTABLE_NOT_EXECUTABLE"],
    ["EPERM", "EXECUTABLE_NOT_EXECUTABLE"],
    ["EAGAIN", "SPAWN_DENIED"],
  ] as const)("maps %s to %s", (errno, expected) => {
    expect(
      reportedCode(
        processResult({
          started: false,
          exitCode: null,
          error: { name: "Error", code: errno },
        }),
      ),
    ).toBe(expected);
  });

  it("falls back to a launch failure for an errno it has no specific story for", () => {
    expect(
      reportedCode(
        processResult({
          started: false,
          exitCode: null,
          error: { name: "Error", code: "EMFILE" },
        }),
      ),
    ).toBe("PROCESS_SPAWN_FAILED");
  });

  it("reports nothing when the process started, even if an error was recorded", () => {
    // An error after a start is a runtime fault whose facts are already present; guessing a code
    // from an errno the seam cannot interpret would be worse than letting the attempt layer decide.
    expect(
      reportedCode(
        processResult({
          started: true,
          exitCode: null,
          error: { name: "Error", code: "EMFILE" },
        }),
      ),
    ).toBeNull();
  });

  it("reports nothing when there was no error at all", () => {
    expect(
      reportedCode(
        processResult({ started: false, exitCode: null, error: null }),
      ),
    ).toBeNull();
  });
});

/* -------------------------------------------------------------------------- */
/* Invocation                                                                  */
/* -------------------------------------------------------------------------- */

describe("invoking through the seam", () => {
  it("calls the invoker exactly once, with the translated request", async () => {
    const stub = stubInvoker();
    const input = processInput();

    await invokeCypress(stub.invoke, input);

    expect(stub.calls).toHaveLength(1);
    expect(stub.calls[0]).toStrictEqual(toProcessRequest(input));
  });

  it("returns the same facts the mapping produces", async () => {
    const result = processResult({
      exitCode: 2,
      standardOutput: streamCapture("partial"),
    });
    const stub = stubInvoker(result);

    const facts = await invokeCypress(stub.invoke, processInput());

    expect(facts).toStrictEqual(toRunFacts(result));
  });

  it("passes the caller's cancellation signal all the way through", async () => {
    const controller = new AbortController();
    const stub = stubInvoker();

    await invokeCypress(
      stub.invoke,
      processInput({ cancellation: controller.signal }),
    );

    expect(stub.calls[0]?.cancellation).toBe(controller.signal);
  });

  it("lets a rejection reach the caller unchanged", async () => {
    // The adapter records that rejection as a refusal. This seam must not swallow it, because
    // swallowing it would produce a measurement nobody took.
    const throwing = throwingInvoker();

    await expect(
      invokeCypress(throwing.invoke, processInput()),
    ).rejects.toThrow("spawn failed");
    expect(throwing.calls).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("what the seam promises beyond its output", () => {
  it("reads no ambient state: the child environment is exactly the plan's", () => {
    process.env["QAT_TEST_AMBIENT_SENTINEL"] = "leak";
    try {
      const request = toProcessRequest(processInput());

      expect(Object.keys(request.environment).sort()).toStrictEqual([
        "API_TOKEN",
        "PATH",
      ]);
      expect(request.environment["QAT_TEST_AMBIENT_SENTINEL"]).toBeUndefined();
    } finally {
      delete process.env["QAT_TEST_AMBIENT_SENTINEL"];
    }
  });

  it("stays inside its budget for a large batch", () => {
    const result = processResult({
      standardOutput: streamCapture("x".repeat(1_000)),
      standardError: streamCapture("y".repeat(1_000)),
    });

    const started = performance.now();
    for (let index = 0; index < 5_000; index += 1) {
      toRunFacts(result);
    }

    expect(performance.now() - started).toBeLessThan(500);
  });
});
