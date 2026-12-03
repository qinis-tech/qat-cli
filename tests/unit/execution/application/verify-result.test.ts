/**
 * Attempt invariants.
 *
 * The verifier exists to catch records the *types* cannot: a status that does not follow
 * from its own process facts, a `succeeded` run with no exit code, a failure attached to a
 * failing suite. Testing it therefore means deliberately building incoherent attempts,
 * which is why the fixture is allowed to lie — every cast below is the point of the test,
 * not an escape from the types.
 *
 * The first group is the most important: a valid attempt, for each of the four statuses,
 * must verify with **zero** issues. Everything after it is a single broken invariant.
 */
import { describe, expect, it, vi } from "vitest";

import { ExecutionStatus } from "~/core/domain/execution.js";
import {
  verifyClassification,
  verifyExecutionAttempt,
  verifyIdentity,
  verifyOutput,
  verifyStatusShape,
} from "~/execution/application/verify-result.js";
import {
  classifyExecution,
  type ClassificationBasis,
} from "~/execution/domain/classify.js";
import { createFailure } from "~/execution/domain/failure.js";
import { executionStatusShape } from "~/execution/domain/lifecycle.js";
import {
  EXECUTION_ATTEMPT_CONTRACT_VERSION,
  type ExecutionAttempt,
  type ExecutionAttemptIssueCode,
  type ExecutionOutputReference,
} from "~/execution/domain/result.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const REQUESTED_AT = "2026-12-03T05:00:00.000Z";
const STARTED_AT = "2026-12-03T05:00:01.000Z";
const COMPLETED_AT = "2026-12-03T05:02:00.000Z";

interface AttemptOverrides {
  readonly contractVersion?: number;
  readonly executionId?: string;
  readonly lineage?: Partial<ExecutionAttempt["lineage"]>;
  readonly framework?: Partial<ExecutionAttempt["framework"]>;
  readonly projectRoot?: string;
  readonly environment?: Partial<ExecutionAttempt["environment"]>;
  readonly browser?: Partial<ExecutionAttempt["browser"]>;
  readonly mode?: ExecutionAttempt["mode"];
  readonly lifecycle?: ExecutionAttempt["lifecycle"];
  readonly process?: Partial<ExecutionAttempt["process"]>;
  readonly frameworkVerdict?: Partial<ExecutionAttempt["frameworkVerdict"]>;
  readonly status?: ExecutionAttempt["status"];
  readonly classification?: ExecutionAttempt["classification"];
  readonly output?: Partial<ExecutionAttempt["output"]>;
  readonly failure?: ExecutionAttempt["failure"];
}

/**
 * Builds an attempt, deriving the status and classification from the facts it was given.
 *
 * Deriving rather than defaulting is what keeps most tests honest: change `process.exitCode`
 * and the recorded status follows, so a test that means to break *one* invariant does not
 * accidentally break three. The two fields a test can still override are exactly the ones a
 * corrupted record would get wrong.
 */
function attempt(overrides: AttemptOverrides = {}): ExecutionAttempt {
  const process = {
    started: true,
    exitCode: 0 as number | null,
    signal: null as string | null,
    timedOut: false,
    interruptRequested: false,
    ...overrides.process,
  };

  const frameworkVerdict = {
    outcome: "passed" as "passed" | "failed" | "unknown",
    source: "report" as "report" | "reporter-event" | "none",
    ...overrides.frameworkVerdict,
  };

  const classification =
    overrides.classification ??
    classifyExecution({
      started: process.started,
      exitCode: process.exitCode,
      signal: process.signal,
      timedOut: process.timedOut,
      interruptRequested: process.interruptRequested,
      frameworkOutcome: frameworkVerdict.outcome,
    });

  // A failure is present exactly when the status demands one, so a test that changes the
  // facts gets a coherent record without having to remember this rule.
  const failure =
    overrides.failure !== undefined
      ? overrides.failure
      : executionStatusShape(classification.status).failurePresent
        ? createFailure("UNKNOWN")
        : null;

  return {
    // Casts, not escapes: the verifier is the thing under test, so the fixture must be
    // able to express what the types forbid.
    contractVersion: (overrides.contractVersion ??
      EXECUTION_ATTEMPT_CONTRACT_VERSION) as ExecutionAttempt["contractVersion"],
    executionId: overrides.executionId ?? "4f2a9c1e5d",
    lineage: { attempt: 1, parentExecutionId: null, ...overrides.lineage },
    framework: { name: "cypress", version: "14.2.0", ...overrides.framework },
    projectRoot: overrides.projectRoot ?? "/projects/shop",
    environment: {
      id: "staging",
      baseUrl: "https://staging.example.test",
      ...overrides.environment,
    },
    browser: { name: "chrome", channel: "canary", ...overrides.browser },
    mode: overrides.mode ?? "headless",
    lifecycle: overrides.lifecycle ?? {
      requestedAt: REQUESTED_AT,
      startedAt: STARTED_AT,
      completedAt: COMPLETED_AT,
      durationMs: 119_000,
      durationSource: "monotonic",
    },
    process,
    frameworkVerdict,
    status: overrides.status ?? classification.status,
    classification,
    output: { standardOutput: null, standardError: null, ...overrides.output },
    failure,
  };
}

const codesFor = (
  overrides: AttemptOverrides = {},
): ExecutionAttemptIssueCode[] =>
  verifyExecutionAttempt(attempt(overrides)).map((issue) => issue.code);

const pathsFor = (overrides: AttemptOverrides = {}): string[] =>
  verifyExecutionAttempt(attempt(overrides)).map((issue) => issue.path);

/* -------------------------------------------------------------------------- */
/* What the recorder produces                                                  */
/* -------------------------------------------------------------------------- */

describe("a coherent attempt", () => {
  it("verifies with no issues at all", () => {
    expect(verifyExecutionAttempt(attempt())).toStrictEqual([]);
  });

  it.each<[string, AttemptOverrides]>([
    ["succeeded", {}],
    [
      "failed",
      { process: { exitCode: 1 }, frameworkVerdict: { outcome: "failed" } },
    ],
    [
      "errored, never started",
      {
        process: { started: false, exitCode: null },
        frameworkVerdict: { outcome: "unknown", source: "none" },
        lifecycle: {
          requestedAt: REQUESTED_AT,
          startedAt: null,
          completedAt: null,
          durationMs: null,
          durationSource: "unavailable",
        },
      },
    ],
    [
      "errored, started and stopped",
      {
        process: { exitCode: null },
        frameworkVerdict: { outcome: "unknown", source: "none" },
      },
    ],
    [
      "cancelled",
      {
        process: { exitCode: null, interruptRequested: true },
        frameworkVerdict: { outcome: "unknown", source: "none" },
      },
    ],
  ])("accepts a %s attempt", (_name, overrides) => {
    expect(codesFor(overrides)).toStrictEqual([]);
  });

  it("accepts an errored attempt that started and then finished", () => {
    // The case a naive "errored means no completion timestamp" rule would reject: the run
    // began, so it has both ends, and it still produced no trustworthy verdict.
    const codes = codesFor({
      process: { exitCode: null },
      frameworkVerdict: { outcome: "unknown" },
    });

    expect(codes).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

describe("identity", () => {
  it.each([
    ["an empty id", ""],
    ["a blank id", "   "],
    ["an oversized id", "a".repeat(201)],
  ])("reports %s", (_name, executionId) => {
    expect(codesFor({ executionId })).toStrictEqual(["execution-id-invalid"]);
  });

  it("accepts an opaque identifier", () => {
    // Proof that the verifier does not parse identifiers: `primitives.ts` documents them as
    // opaque, and a pattern here would turn an implementation detail into a contract.
    expect(codesFor({ executionId: "run/2026:12:03#1" })).toStrictEqual([]);
  });

  it.each([[0], [-1], [1.5], [Number.NaN]])(
    "reports an unusable attempt number (%s) without blaming a retry",
    (value) => {
      // NaN and 1.5 both satisfy `> 1`, which is exactly how the old rule produced a
      // second, wrong message about a missing predecessor.
      expect(codesFor({ lineage: { attempt: value } })).toStrictEqual([
        "lineage-attempt-invalid",
      ]);
    },
  );

  it("requires a predecessor on a retry", () => {
    expect(
      codesFor({ lineage: { attempt: 2, parentExecutionId: null } }),
    ).toStrictEqual(["lineage-parent-missing"]);
  });

  it("forbids a predecessor on a first attempt", () => {
    expect(
      codesFor({ lineage: { attempt: 1, parentExecutionId: "9c1e4f2a8b" } }),
    ).toStrictEqual(["lineage-parent-unexpected"]);
  });

  it("refuses an attempt that names itself as its predecessor", () => {
    const codes = codesFor({
      executionId: "4f2a9c1e5d",
      lineage: { attempt: 2, parentExecutionId: "4f2a9c1e5d" },
    });

    expect(codes).toStrictEqual(["parent-execution-self-reference"]);
  });

  it("checks the predecessor's own presence", () => {
    expect(
      pathsFor({ lineage: { attempt: 2, parentExecutionId: "" } }),
    ).toContain("lineage.parentExecutionId");
  });

  it("reports only identity problems when asked about identity alone", () => {
    // The granular functions are unit-test seams: each must be answerable in isolation.
    const broken = attempt({
      executionId: "",
      lineage: { attempt: 0 },
      framework: { version: "not-a-version" },
      mode: "headed" as never,
    });

    expect(verifyIdentity(broken).map((issue) => issue.code)).toStrictEqual([
      "execution-id-invalid",
      "lineage-attempt-invalid",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Framework                                                                   */
/* -------------------------------------------------------------------------- */

describe("framework", () => {
  it("reports a framework this build cannot interpret", () => {
    expect(
      codesFor({ framework: { name: "playwright" as never } }),
    ).toStrictEqual(["framework-name-invalid"]);
  });

  it.each([["14"], ["14.2"], ["v14.2.0"], ["14.2.0.1"]])(
    "reports the malformed version %s",
    (version) => {
      expect(codesFor({ framework: { version } })).toStrictEqual([
        "framework-version-invalid",
      ]);
    },
  );

  it("accepts an unreadable version as null", () => {
    expect(codesFor({ framework: { version: null } })).toStrictEqual([]);
  });

  it("reports an unknown verdict outcome", () => {
    expect(
      codesFor({
        frameworkVerdict: { outcome: "maybe" as never },
      }),
    ).toContain("framework-verdict-invalid");
  });

  it("reports an unknown verdict source", () => {
    expect(
      pathsFor({
        frameworkVerdict: { source: "stdout" as never },
      }),
    ).toStrictEqual(["frameworkVerdict.source"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Location                                                                    */
/* -------------------------------------------------------------------------- */

describe("location", () => {
  it.each([["projects/shop"], ["./shop"], [""]])(
    "reports the relative root %s",
    (projectRoot) => {
      expect(codesFor({ projectRoot })).toStrictEqual(["project-root-invalid"]);
    },
  );

  it("accepts a Windows absolute root", () => {
    // The tool is tested on an OS matrix, so "absolute" cannot mean "starts with a slash".
    expect(codesFor({ projectRoot: "C:\\projects\\shop" })).toStrictEqual([]);
  });

  it("reports a NUL byte in the root", () => {
    expect(codesFor({ projectRoot: "/projects/\0shop" })).toStrictEqual([
      "project-root-invalid",
    ]);
  });

  it("reports an empty environment identifier", () => {
    expect(codesFor({ environment: { id: "" } })).toStrictEqual([
      "environment-id-invalid",
    ]);
  });

  it("reports the mode spelling the domain does not use", () => {
    // "headed" is the vocabulary this layer used before the core union settled on
    // "interactive"; the message names the two values it does accept.
    const issues = verifyExecutionAttempt(attempt({ mode: "headed" as never }));

    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("mode-invalid");
    expect(issues[0]?.message).toContain("headless");
    expect(issues[0]?.message).toContain("interactive");
  });

  it.each([["not-a-url"], ["https://user:pass@host"], ["https://:token@host"]])(
    "reports the stored base URL %s",
    (baseUrl) => {
      expect(codesFor({ environment: { baseUrl } })).toStrictEqual([
        "environment-base-url-has-credentials",
      ]);
    },
  );

  it("accepts a non-http absolute base URL, because this check owns credentials only", () => {
    // The http(s) restriction belongs to request validation. Repeating it here would give
    // one rule two homes, and a future local `file://` target would fail in the wrong layer.
    expect(
      codesFor({ environment: { baseUrl: "ftp://files.example.test" } }),
    ).toStrictEqual([]);
  });

  it("accepts a null base URL", () => {
    expect(codesFor({ environment: { baseUrl: null } })).toStrictEqual([]);
  });

  it("does not mistake credentials in a query string for userinfo", () => {
    expect(
      codesFor({
        environment: { baseUrl: "https://host.test/?next=https://u:p@other" },
      }),
    ).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Lifecycle                                                                   */
/* -------------------------------------------------------------------------- */

describe("lifecycle", () => {
  it.each([
    ["not-an-instant"],
    ["2026-02-30T00:00:00.000Z"],
    ["2026-12-03T05:00:01Z"],
  ])("reports the malformed request timestamp %s", (requestedAt) => {
    expect(
      codesFor({ lifecycle: { ...attempt().lifecycle, requestedAt } }),
    ).toContain("timestamp-invalid");
  });

  it("reports a completion that precedes the start", () => {
    const codes = codesFor({
      lifecycle: {
        requestedAt: REQUESTED_AT,
        startedAt: COMPLETED_AT,
        completedAt: STARTED_AT,
        durationMs: 119_000,
        durationSource: "monotonic",
      },
    });

    expect(codes).toStrictEqual(["timestamp-order"]);
  });

  it("reports a negative duration", () => {
    expect(
      codesFor({
        lifecycle: {
          ...attempt().lifecycle,
          durationMs: -1,
          durationSource: "monotonic",
        },
      }),
    ).toStrictEqual(["duration-negative"]);
  });

  it.each([["monotonic"], ["wall-clock"]] as const)(
    "reports a %s source with no duration",
    (durationSource) => {
      expect(
        codesFor({
          lifecycle: {
            ...attempt().lifecycle,
            durationMs: null,
            durationSource,
          },
        }),
      ).toStrictEqual(["duration-missing"]);
    },
  );

  it("reports a duration attached to an unavailable source", () => {
    expect(
      codesFor({
        lifecycle: {
          ...attempt().lifecycle,
          durationMs: 5,
          durationSource: "unavailable",
        },
      }),
    ).toStrictEqual(["duration-unexpected"]);
  });

  it("reports a duration source this build does not know", () => {
    expect(
      pathsFor({
        lifecycle: {
          ...attempt().lifecycle,
          durationSource: "cpu-clock" as never,
        },
      }),
    ).toStrictEqual(["lifecycle.durationSource"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Process facts                                                               */
/* -------------------------------------------------------------------------- */

describe("process facts", () => {
  it("reports a fractional exit code exactly once", () => {
    // One fault, one instruction: the previous version emitted both "not an integer" and
    // "out of range" for the same value.
    expect(codesFor({ process: { exitCode: 1.5 } })).toStrictEqual([
      "exit-code-not-integer",
    ]);
  });

  it.each([[0], [255]])("accepts the boundary exit code %s", (exitCode) => {
    expect(
      codesFor({
        process: { exitCode },
        frameworkVerdict: { outcome: "failed" },
      }),
    ).toStrictEqual([]);
  });

  it.each([[-1], [256]])(
    "reports the out-of-range exit code %s",
    (exitCode) => {
      expect(codesFor({ process: { exitCode } })).toStrictEqual([
        "exit-code-out-of-range",
      ]);
    },
  );

  it("reports an exit code and a signal together", () => {
    expect(
      codesFor({ process: { exitCode: 0, signal: "SIGTERM" } }),
    ).toStrictEqual(["exit-code-and-signal"]);
  });

  it.each([["sigkill"], ["KILL"], ["SIG"]])(
    "reports the malformed signal %s",
    (signal) => {
      expect(codesFor({ process: { exitCode: null, signal } })).toStrictEqual([
        "signal-invalid",
      ]);
    },
  );

  it.each([["SIGKILL"], ["SIGTERM"], ["SIGRTMIN"]])(
    "accepts the signal %s",
    (signal) => {
      expect(
        codesFor({
          process: { exitCode: null, signal },
          frameworkVerdict: { outcome: "unknown" },
        }),
      ).toStrictEqual([]);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Coherence                                                                   */
/* -------------------------------------------------------------------------- */

describe("coherence", () => {
  it("refuses a started attempt with no start timestamp", () => {
    expect(
      codesFor({ lifecycle: { ...attempt().lifecycle, startedAt: null } }),
    ).toStrictEqual(["status-shape-mismatch"]);
  });

  it("refuses a started attempt with no completion timestamp", () => {
    // The case that made a tri-state shape necessary: `errored` alone cannot pin this,
    // because it covers both a refused spawn and a fault after the process existed.
    const codes = codesFor({
      process: { exitCode: null },
      frameworkVerdict: { outcome: "unknown" },
      lifecycle: {
        requestedAt: REQUESTED_AT,
        startedAt: STARTED_AT,
        completedAt: null,
        durationMs: null,
        durationSource: "unavailable",
      },
    });

    expect(codes).toStrictEqual(["status-shape-mismatch"]);
    expect(
      pathsFor({
        process: { exitCode: null },
        frameworkVerdict: { outcome: "unknown" },
        lifecycle: {
          requestedAt: REQUESTED_AT,
          startedAt: STARTED_AT,
          completedAt: null,
          durationMs: null,
          durationSource: "unavailable",
        },
      }),
    ).toStrictEqual(["lifecycle.completedAt"]);
  });

  it("refuses a run that never started but carries a completion time", () => {
    expect(
      pathsFor({
        process: { started: false, exitCode: null },
        frameworkVerdict: { outcome: "unknown" },
        lifecycle: {
          requestedAt: REQUESTED_AT,
          startedAt: null,
          completedAt: COMPLETED_AT,
          durationMs: null,
          durationSource: "unavailable",
        },
      }),
    ).toContain("lifecycle.completedAt");
  });

  it("requires a started process for a succeeded status", () => {
    const issues = verifyStatusShape(
      attempt({ process: { started: false, exitCode: 0 } }),
      executionStatusShape(ExecutionStatus.Succeeded),
    );

    expect(issues.map((issue) => issue.path)).toContain("process.started");
  });

  it("requires an exit code for a succeeded status", () => {
    const issues = verifyStatusShape(
      attempt({ process: { exitCode: null } }),
      executionStatusShape(ExecutionStatus.Succeeded),
    );

    expect(issues.map((issue) => issue.path)).toContain("process.exitCode");
  });

  it("refuses a recorded status that does not follow from the facts", () => {
    expect(codesFor({ status: ExecutionStatus.Failed })).toStrictEqual([
      "classification-mismatch",
    ]);
  });

  it("refuses a recorded rule that does not follow from the facts", () => {
    expect(
      codesFor({
        classification: {
          status: ExecutionStatus.Succeeded,
          rule: "framework-reported-failure",
          basis: "framework-report",
        },
      }),
    ).toStrictEqual(["classification-mismatch"]);
  });

  it("refuses a basis this build does not know", () => {
    const issues = verifyExecutionAttempt(
      attempt({
        classification: {
          status: ExecutionStatus.Succeeded,
          rule: "clean-exit",
          basis: "guess" as ClassificationBasis,
        },
      }),
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.path).toBe("classification.basis");
  });

  it("refuses a failure attached to a failing suite", () => {
    expect(
      codesFor({
        process: { exitCode: 1 },
        frameworkVerdict: { outcome: "failed" },
        failure: createFailure("UNKNOWN"),
      }),
    ).toStrictEqual(["failure-presence-mismatch"]);
  });

  it("refuses an infrastructure outcome with no failure", () => {
    // A never-started attempt: both ends of the lifecycle are absent, so the missing
    // failure is the only contradiction. Leaving the default timestamps in place would
    // add two genuine shape issues — one per field — and bury the one under test.
    expect(
      codesFor({
        process: { started: false, exitCode: null },
        frameworkVerdict: { outcome: "unknown" },
        lifecycle: {
          requestedAt: REQUESTED_AT,
          startedAt: null,
          completedAt: null,
          durationMs: null,
          durationSource: "unavailable",
        },
        failure: null,
      }),
    ).toStrictEqual(["failure-presence-mismatch"]);
  });

  it("re-derives rather than trusting, so a hand-edited record cannot pass", () => {
    // Built by hand with a status and rule that look plausible together but do not follow
    // from the facts: exactly what an edited row or a buggy adapter would produce.
    const forged = attempt({ process: { exitCode: 137 } });

    expect(verifyClassification(forged)).toStrictEqual([]);
    expect(
      verifyClassification({
        ...forged,
        status: ExecutionStatus.Succeeded,
        classification: {
          status: ExecutionStatus.Succeeded,
          rule: "clean-exit",
          basis: "exit-code",
        },
      }).map((issue) => issue.code),
    ).toStrictEqual(["classification-mismatch"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Output references                                                           */
/* -------------------------------------------------------------------------- */

const reference = (
  overrides: Partial<ExecutionOutputReference> = {},
): ExecutionOutputReference => ({
  stream: "stdout",
  capture: "captured",
  bytes: 1_024,
  digest: "a".repeat(64),
  location: null,
  truncated: false,
  ...overrides,
});

describe("output references", () => {
  it("accepts a coherent captured stream", () => {
    expect(
      verifyOutput(attempt({ output: { standardOutput: reference() } })),
    ).toStrictEqual([]);
  });

  it("accepts a file capture with an absolute location", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({
              capture: "file",
              location: "/tmp/qat-run/stdout.log",
            }),
          },
        }),
      ),
    ).toStrictEqual([]);
  });

  it("refuses a reference in the wrong slot", () => {
    // The copy-paste bug: stderr bytes recorded under stdout.
    expect(
      verifyOutput(
        attempt({ output: { standardError: reference({ stream: "stdout" }) } }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardError.stream"]);
  });

  it("refuses an unknown capture mode", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({ capture: "buffered" as never }),
          },
        }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.capture"]);
  });

  it.each([[-1], [1.5]])("refuses the byte count %s", (bytes) => {
    expect(
      verifyOutput(
        attempt({ output: { standardOutput: reference({ bytes }) } }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.bytes"]);
  });

  it("refuses a file capture with no location", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({ capture: "file", location: null }),
          },
        }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.location"]);
  });

  it("refuses a file capture with a relative location", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({
              capture: "file",
              location: "logs/stdout.log",
            }),
          },
        }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.location"]);
  });

  it("refuses a location on a capture that did not go to a file", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({ location: "/tmp/stdout.log" }),
          },
        }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.location"]);
  });

  it.each([
    ["a".repeat(63)],
    ["a".repeat(65)],
    ["A".repeat(64)],
    ["g".repeat(64)],
  ])("refuses the digest %s", (digest) => {
    expect(
      verifyOutput(
        attempt({ output: { standardOutput: reference({ digest }) } }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.digest"]);
  });

  it("accepts a null digest, meaning nothing was hashed", () => {
    expect(
      verifyOutput(
        attempt({ output: { standardOutput: reference({ digest: null }) } }),
      ),
    ).toStrictEqual([]);
  });

  it("refuses a truncation flag that is not a boolean", () => {
    expect(
      verifyOutput(
        attempt({
          output: {
            standardOutput: reference({
              truncated: "yes" as unknown as boolean,
            }),
          },
        }),
      ).map((issue) => issue.path),
    ).toStrictEqual(["output.standardOutput.truncated"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Envelope                                                                    */
/* -------------------------------------------------------------------------- */

describe("envelope", () => {
  it("reports an unsupported contract version", () => {
    expect(codesFor({ contractVersion: 2 })).toStrictEqual([
      "contract-version-unsupported",
    ]);
  });

  it("stops at an unreadable status instead of guessing a shape", () => {
    // Every coherence check depends on knowing which status is described, so there is
    // nothing useful to say past this point.
    const issues = verifyExecutionAttempt(
      attempt({ status: "exploded" as never }),
    );

    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe("status-shape-mismatch");
    expect(issues[0]?.path).toBe("status");
  });

  it("reports every independent fault in one pass, in the verifier's documented order", () => {
    const codes = codesFor({
      executionId: "",
      mode: "headed" as never,
      environment: { baseUrl: "https://user:pass@host" },
      framework: { version: "nope" },
    });

    // Order follows the composite: identity → framework → location, and within location
    // the root, the environment id, the mode and then the target. Pinned so reordering a
    // check is a deliberate change rather than a surprise in a report.
    expect(codes).toStrictEqual([
      "execution-id-invalid",
      "framework-version-invalid",
      "mode-invalid",
      "environment-base-url-has-credentials",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional", () => {
  it("returns a frozen array", () => {
    expect(
      Object.isFrozen(verifyExecutionAttempt(attempt({ executionId: "" }))),
    ).toBe(true);
  });

  it("gives every issue a code, a path and a message", () => {
    const issues = verifyExecutionAttempt(
      attempt({
        executionId: "",
        projectRoot: "relative",
        lifecycle: { ...attempt().lifecycle, durationMs: -1 },
      }),
    );

    expect(issues.length).toBeGreaterThan(0);
    for (const issue of issues) {
      expect(issue.code.length).toBeGreaterThan(0);
      expect(issue.path.length).toBeGreaterThan(0);
      expect(issue.message.trim().length).toBeGreaterThan(0);
    }
  });

  it("is deterministic and order-stable", () => {
    const broken: AttemptOverrides = {
      executionId: "",
      mode: "headed" as never,
    };

    expect(codesFor(broken)).toStrictEqual(codesFor(broken));
  });

  it("reads no ambient clock", () => {
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("verification must not read the system clock");
    });

    try {
      expect(() => verifyExecutionAttempt(attempt())).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("stays within the performance budget", () => {
    const candidate = attempt();

    const started = performance.now();
    for (let index = 0; index < 10_000; index += 1) {
      verifyExecutionAttempt(candidate);
    }
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(1_000);
  });
});
