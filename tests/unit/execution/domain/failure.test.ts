/**
 * The failure catalogue.
 *
 * Three kinds of test, in the order they matter:
 *
 *   1. **Security.** A failure is the one place platform text could enter a stored record,
 *      so the sanitisation and the projections are tested as hard as the logic. A leak
 *      here reaches a log line, a report and a ticket.
 *   2. **Precedence.** Which evidence decides the code when several are present. The order
 *      is documented in `resolveFailureCode`, and it is only true if it is pinned.
 *   3. **Policy.** The catalogue's prose, phases and retryability are shipped decisions, so
 *      they are asserted rather than assumed — a hint that loses its text is a failure a
 *      maintainer cannot act on.
 *
 * No clock, no filesystem, no process: every function here is a value in, a value out.
 */
import { describe, expect, it, vi } from "vitest";

import { ExecutionStatus } from "~/core/domain/execution.js";
import {
  CLASSIFICATION_RULES,
  type ClassificationRuleId,
} from "~/execution/domain/classify.js";
import {
  EXECUTION_FAILURE_CATALOGUE,
  EXECUTION_FAILURE_CODES,
  EXECUTION_FAILURE_PHASES,
  createFailure,
  describeFailure,
  isExecutionFailureCode,
  isExecutionFailurePhase,
  resolveFailureCode,
  toExecutionErrorInfo,
  toFailureCause,
  type ExecutionFailureCause,
  type ExecutionFailureCode,
} from "~/execution/domain/failure.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

const cause = (code: string | null, name = "Error"): ExecutionFailureCause => ({
  name,
  code,
});

/** A sentinel that must never survive a trip through any projection. */
const SENTINEL = "super-secret-value-do-not-leak";

/* -------------------------------------------------------------------------- */
/* Catalogue                                                                   */
/* -------------------------------------------------------------------------- */

describe("the catalogue", () => {
  it("defines every code the contract declares, and nothing else", () => {
    expect(Object.keys(EXECUTION_FAILURE_CATALOGUE).sort()).toStrictEqual(
      [...EXECUTION_FAILURE_CODES].sort(),
    );
  });

  it("is frozen", () => {
    expect(Object.isFrozen(EXECUTION_FAILURE_CATALOGUE)).toBe(true);
  });

  it.each([...EXECUTION_FAILURE_CODES])(
    "gives %s a usable definition",
    (code) => {
      const definition = EXECUTION_FAILURE_CATALOGUE[code];

      expect(EXECUTION_FAILURE_PHASES).toContain(definition.phase);
      expect(definition.message.trim().length).toBeGreaterThan(0);
      // A failure without a hint is only marginally better than a bare error, which is the
      // reason the field is not optional in the definition type.
      expect(definition.hint.trim().length).toBeGreaterThan(0);
      expect(typeof definition.retryable).toBe("boolean");
      // Both sentences are rendered verbatim into CLI output.
      expect(definition.message).toBe(definition.message.trim());
      expect(definition.hint).toBe(definition.hint.trim());
    },
  );

  it("keeps configuration and installation faults out of the retry path", () => {
    // Retrying these only burns a CI slot: nothing changes between attempts.
    const notRetryable: ExecutionFailureCode[] = [
      "EXECUTION_NOT_STARTED",
      "EXECUTABLE_NOT_FOUND",
      "EXECUTABLE_NOT_EXECUTABLE",
      "SPAWN_DENIED",
      "PROCESS_SPAWN_FAILED",
      "FRAMEWORK_STARTUP_FAILED",
      "EXIT_CODE_VERDICT_CONFLICT",
    ];

    for (const code of notRetryable) {
      expect(EXECUTION_FAILURE_CATALOGUE[code].retryable).toBe(false);
    }
  });

  it("treats transient and unexplained ends as retryable", () => {
    const retryable: ExecutionFailureCode[] = [
      "PROCESS_EXIT_WITHOUT_CODE",
      "PROCESS_TERMINATED_BY_SIGNAL",
      "DEADLINE_EXCEEDED",
      "INTERRUPTED_BY_CALLER",
      "OUTPUT_CAPTURE_FAILED",
      "REPORT_UNREADABLE",
      // Unexplained ends are more often transient than not, and the record already says
      // that nothing is known.
      "UNKNOWN",
    ];

    for (const code of retryable) {
      expect(EXECUTION_FAILURE_CATALOGUE[code].retryable).toBe(true);
    }
  });

  it("places each phase where a maintainer would look first", () => {
    expect(EXECUTION_FAILURE_CATALOGUE.EXECUTABLE_NOT_FOUND.phase).toBe(
      "spawn",
    );
    expect(EXECUTION_FAILURE_CATALOGUE.DEADLINE_EXCEEDED.phase).toBe("run");
    expect(EXECUTION_FAILURE_CATALOGUE.OUTPUT_CAPTURE_FAILED.phase).toBe(
      "teardown",
    );
    expect(EXECUTION_FAILURE_CATALOGUE.EXIT_CODE_VERDICT_CONFLICT.phase).toBe(
      "classification",
    );
    expect(EXECUTION_FAILURE_CATALOGUE.EXECUTION_NOT_STARTED.phase).toBe(
      "preflight",
    );
  });
});

/* -------------------------------------------------------------------------- */
/* createFailure                                                               */
/* -------------------------------------------------------------------------- */

describe("createFailure", () => {
  it.each([...EXECUTION_FAILURE_CODES])(
    "builds %s from the catalogue",
    (code) => {
      const failure = createFailure(code);
      const definition = EXECUTION_FAILURE_CATALOGUE[code];

      expect(failure).toStrictEqual({
        code,
        phase: definition.phase,
        message: definition.message,
        hint: definition.hint,
        retryable: definition.retryable,
        cause: null,
      });
    },
  );

  it("returns a frozen value", () => {
    expect(Object.isFrozen(createFailure("UNKNOWN"))).toBe(true);
  });

  it("carries the reduced cause it was given, and nothing more", () => {
    const failure = createFailure("EXECUTABLE_NOT_FOUND", cause("ENOENT"));

    expect(failure.cause).toStrictEqual({ name: "Error", code: "ENOENT" });
    expect(Object.keys(failure.cause ?? {}).sort()).toStrictEqual([
      "code",
      "name",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* toFailureCause                                                              */
/* -------------------------------------------------------------------------- */

describe("toFailureCause", () => {
  it("keeps the class name and the errno", () => {
    const error = Object.assign(new TypeError(`spawn failed: ${SENTINEL}`), {
      code: "ENOENT",
      syscall: "spawn /opt/${SENTINEL}/cypress",
      path: `/opt/${SENTINEL}/cypress`,
    });

    const reduced = toFailureCause(error);

    expect(reduced).toStrictEqual({ name: "TypeError", code: "ENOENT" });
    // The whole point: nothing but two identifiers survives, so the message, the syscall
    // and the path — each of which can hold a credential — cannot reach a record.
    expect(Object.keys(reduced ?? {}).sort()).toStrictEqual(["code", "name"]);
    expect(JSON.stringify(reduced)).not.toContain(SENTINEL);
  });

  it.each([
    ["a thrown string", "boom"],
    ["a thrown number", 42],
    ["a thrown boolean", true],
    ["null", null],
    ["undefined", undefined],
  ])("returns null for %s", (_name, thrown) => {
    // A thrown primitive carries its own text; accepting it would smuggle that text in.
    expect(toFailureCause(thrown)).toBeNull();
  });

  it("falls back to a generic name when the error has none", () => {
    expect(toFailureCause({ code: "ENOENT" })).toStrictEqual({
      name: "Error",
      code: "ENOENT",
    });
  });

  it.each([
    ["a name with a space", "Bad Error"],
    ["a name with markup", "<script>"],
    ["a name starting with a digit", "1Error"],
    ["an empty name", ""],
  ])("rejects %s", (_name, name) => {
    expect(toFailureCause({ name, code: null })).toStrictEqual({
      name: "Error",
      code: null,
    });
  });

  it("accepts a 64-character name and rejects 65", () => {
    const name64 = `A${"b".repeat(63)}`;
    const name65 = `A${"b".repeat(64)}`;

    expect(toFailureCause({ name: name64 })?.name).toBe(name64);
    expect(toFailureCause({ name: name65 })?.name).toBe("Error");
  });

  it.each([
    ["a lower-case errno", "enoent"],
    ["a dashed errno", "E-NOENT"],
    ["an empty errno", ""],
    ["a non-string errno", 42],
  ])("rejects %s", (_name, code) => {
    expect(toFailureCause({ code })).toStrictEqual({
      name: "Error",
      code: null,
    });
  });

  it("accepts a 32-character errno and rejects 33", () => {
    expect(toFailureCause({ code: "E".repeat(32) })?.code).toBe("E".repeat(32));
    expect(toFailureCause({ code: "E".repeat(33) })?.code).toBeNull();
  });

  it("returns a frozen value", () => {
    expect(Object.isFrozen(toFailureCause({ code: "ENOENT" }))).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* resolveFailureCode — precedence                                             */
/* -------------------------------------------------------------------------- */

interface ResolutionCase {
  readonly name: string;
  readonly status: ExecutionStatus;
  readonly rule: ClassificationRuleId;
  readonly reportedCode: ExecutionFailureCode | null;
  readonly cause: ExecutionFailureCause | null;
  readonly expected: ExecutionFailureCode | null;
}

describe("resolveFailureCode", () => {
  it.each<ResolutionCase>([
    {
      name: "a successful run carries no execution failure",
      status: ExecutionStatus.Succeeded,
      rule: "clean-exit",
      reportedCode: "OUTPUT_CAPTURE_FAILED",
      cause: cause("ENOENT"),
      // The status decides *whether* a failure exists; nothing else can override that.
      expected: null,
    },
    {
      name: "a failing suite is a successful execution",
      status: ExecutionStatus.Failed,
      rule: "framework-reported-failure",
      reportedCode: "REPORT_UNREADABLE",
      cause: null,
      expected: null,
    },
    {
      name: "a cancellation is always explained",
      status: ExecutionStatus.Cancelled,
      rule: "interrupt-requested",
      reportedCode: null,
      cause: null,
      expected: "INTERRUPTED_BY_CALLER",
    },
    {
      name: "a reported code refines a cancellation",
      status: ExecutionStatus.Cancelled,
      rule: "interrupt-signal",
      reportedCode: "OUTPUT_CAPTURE_FAILED",
      cause: null,
      expected: "OUTPUT_CAPTURE_FAILED",
    },
    {
      name: "the deadline names itself",
      status: ExecutionStatus.Errored,
      rule: "deadline-exceeded",
      reportedCode: null,
      cause: null,
      expected: "DEADLINE_EXCEEDED",
    },
    {
      name: "a verdict conflict names itself",
      status: ExecutionStatus.Errored,
      rule: "verdict-conflict",
      reportedCode: null,
      cause: null,
      expected: "EXIT_CODE_VERDICT_CONFLICT",
    },
    {
      name: "a crash signal names itself",
      status: ExecutionStatus.Errored,
      rule: "terminated-by-signal",
      reportedCode: null,
      cause: null,
      expected: "PROCESS_TERMINATED_BY_SIGNAL",
    },
    {
      name: "an unobserved exit code names itself",
      status: ExecutionStatus.Errored,
      rule: "missing-exit-code",
      reportedCode: null,
      cause: null,
      expected: "PROCESS_EXIT_WITHOUT_CODE",
    },
    {
      name: "an errno outranks the generic never-started code",
      status: ExecutionStatus.Errored,
      rule: "never-started",
      reportedCode: null,
      cause: cause("ENOENT"),
      expected: "EXECUTABLE_NOT_FOUND",
    },
    {
      name: "a permission errno names the executable problem",
      status: ExecutionStatus.Errored,
      rule: "never-started",
      reportedCode: null,
      cause: cause("EACCES"),
      expected: "EXECUTABLE_NOT_EXECUTABLE",
    },
    {
      name: "EPERM is treated as a permission problem too",
      status: ExecutionStatus.Errored,
      rule: "never-started",
      reportedCode: null,
      cause: cause("EPERM"),
      expected: "EXECUTABLE_NOT_EXECUTABLE",
    },
    {
      name: "never-started with nothing else said keeps its own code",
      status: ExecutionStatus.Errored,
      rule: "never-started",
      reportedCode: null,
      cause: null,
      expected: "EXECUTION_NOT_STARTED",
    },
    {
      name: "the rule outranks the errno",
      status: ExecutionStatus.Errored,
      rule: "missing-exit-code",
      reportedCode: null,
      cause: cause("EACCES"),
      // The process ran, so a permission errno is not the story; the missing code is.
      expected: "PROCESS_EXIT_WITHOUT_CODE",
    },
    {
      name: "a reported code outranks the rule",
      status: ExecutionStatus.Errored,
      rule: "verdict-conflict",
      reportedCode: "REPORT_UNREADABLE",
      cause: null,
      expected: "REPORT_UNREADABLE",
    },
    {
      name: "a non-zero exit with no other evidence is honestly unknown",
      status: ExecutionStatus.Errored,
      rule: "unclassified-non-zero-exit",
      reportedCode: null,
      cause: null,
      expected: "UNKNOWN",
    },
    {
      name: "an unrecognised errno does not invent a cause",
      status: ExecutionStatus.Errored,
      rule: "never-started",
      reportedCode: null,
      cause: cause("ETIMEDOUT"),
      expected: "EXECUTION_NOT_STARTED",
    },
  ])(
    "$name",
    ({ status, rule, reportedCode, cause: resolvedCause, expected }) => {
      expect(
        resolveFailureCode({
          status,
          rule,
          reportedCode,
          cause: resolvedCause,
        }),
      ).toBe(expected);
    },
  );

  it("never returns null for an outcome that is not a framework verdict", () => {
    for (const rule of CLASSIFICATION_RULES) {
      for (const status of [
        ExecutionStatus.Errored,
        ExecutionStatus.Cancelled,
      ]) {
        expect(
          resolveFailureCode({ status, rule, reportedCode: null, cause: null }),
        ).not.toBeNull();
      }
    }
  });

  it("always returns null for the two framework verdicts", () => {
    for (const rule of CLASSIFICATION_RULES) {
      for (const code of [null, ...EXECUTION_FAILURE_CODES]) {
        expect(
          resolveFailureCode({
            status: ExecutionStatus.Succeeded,
            rule,
            reportedCode: code,
            cause: cause("ENOENT"),
          }),
        ).toBeNull();
        expect(
          resolveFailureCode({
            status: ExecutionStatus.Failed,
            rule,
            reportedCode: code,
            cause: cause("ENOENT"),
          }),
        ).toBeNull();
      }
    }
  });

  it("returns a code from the closed vocabulary, for every combination", () => {
    const causes: readonly (ExecutionFailureCause | null)[] = [
      null,
      cause("ENOENT"),
      cause("EACCES"),
      cause("ETIMEDOUT"),
      cause(null),
    ];

    /**
     * Every combination whose answer broke one of the two invariants, rather than the
     * first one found.
     *
     * Gathering first is what makes this test legal under `no-conditional-expect` — an
     * assertion inside the loop would vanish the moment its branch stopped being taken —
     * and it is also better diagnostics: one failure lists every bad combination instead
     * of hiding the rest behind the first.
     */
    const violations: string[] = [];
    let combinations = 0;

    for (const status of Object.values(ExecutionStatus)) {
      for (const rule of CLASSIFICATION_RULES) {
        for (const reportedCode of [null, ...EXECUTION_FAILURE_CODES]) {
          for (const resolvedCause of causes) {
            combinations += 1;

            const code = resolveFailureCode({
              status,
              rule,
              reportedCode,
              cause: resolvedCause,
            });
            const isFrameworkVerdict =
              status === ExecutionStatus.Succeeded ||
              status === ExecutionStatus.Failed;

            if (code !== null && !EXECUTION_FAILURE_CODES.includes(code)) {
              violations.push(
                `${status} / ${rule} produced ${code}, which is not in the vocabulary`,
              );
            }

            if ((code === null) !== isFrameworkVerdict) {
              violations.push(
                `${status} / ${rule} / ${reportedCode ?? "no reported code"} expected ` +
                  `${isFrameworkVerdict ? "no failure" : "a failure"} but resolved to ${code ?? "null"}`,
              );
            }
          }
        }
      }
    }

    expect(violations).toStrictEqual([]);
    // 4 statuses × 10 rules × 15 reported codes × 5 causes — exhaustive, not sampled.
    expect(combinations).toBe(3_000);
  });

  it("falls back to UNKNOWN for a status this build does not know", () => {
    // Reachable only from a hand-edited or future-authored record; it must stay visible
    // rather than silently reporting "no failure".
    expect(
      resolveFailureCode({
        status: "exploded" as ExecutionStatus,
        rule: "clean-exit",
        reportedCode: null,
        cause: null,
      }),
    ).toBe("UNKNOWN");
  });
});

/* -------------------------------------------------------------------------- */
/* Projections                                                                 */
/* -------------------------------------------------------------------------- */

describe("toExecutionErrorInfo", () => {
  it("carries exactly the two fields the persisted result has room for", () => {
    const failure = createFailure("DEADLINE_EXCEEDED", cause("ETIMEDOUT"));
    const projected = toExecutionErrorInfo(failure);

    expect(projected).toStrictEqual({
      code: "DEADLINE_EXCEEDED",
      message: failure.message,
    });
    // Guidance is for the person at the terminal, not a fact about a run from last year:
    // keeping `phase`, `hint` and `retryable` out of storage lets their wording improve
    // without a migration.
    expect(Object.keys(projected).sort()).toStrictEqual(["code", "message"]);
  });
});

describe("describeFailure", () => {
  it("renders the code, the phase and the catalogue sentence", () => {
    const failure = createFailure("EXECUTABLE_NOT_FOUND", cause("ENOENT"));

    expect(describeFailure(failure)).toBe(
      `EXECUTABLE_NOT_FOUND (spawn): ${EXECUTION_FAILURE_CATALOGUE.EXECUTABLE_NOT_FOUND.message}`,
    );
  });

  it("never mentions the cause or the hint", () => {
    const failure = createFailure("UNKNOWN", { name: "Error", code: "ENOENT" });
    const description = describeFailure(failure);

    expect(description).not.toContain("ENOENT");
    expect(description).not.toContain(failure.hint ?? "");
  });
});

/* -------------------------------------------------------------------------- */
/* Guards                                                                      */
/* -------------------------------------------------------------------------- */

describe("guards", () => {
  it.each([...EXECUTION_FAILURE_CODES])("accepts the code %s", (code) => {
    expect(isExecutionFailureCode(code)).toBe(true);
  });

  it.each([[""], ["unknown"], ["executable_not_found"], [undefined], [7]])(
    "rejects %s as a code",
    (value) => {
      expect(isExecutionFailureCode(value)).toBe(false);
    },
  );

  it.each([...EXECUTION_FAILURE_PHASES])("accepts the phase %s", (phase) => {
    expect(isExecutionFailurePhase(phase)).toBe(true);
  });

  it.each([[""], ["Spawn"], ["startup"], [null], [0]])(
    "rejects %s as a phase",
    (value) => {
      expect(isExecutionFailurePhase(value)).toBe(false);
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional", () => {
  it("reads no ambient clock", () => {
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("failure handling must not read the system clock");
    });

    try {
      expect(() => createFailure("UNKNOWN")).not.toThrow();
      expect(() =>
        resolveFailureCode({
          status: ExecutionStatus.Errored,
          rule: "never-started",
          reportedCode: null,
          cause: cause("ENOENT"),
        }),
      ).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("is deterministic", () => {
    const first = createFailure("UNKNOWN", cause("ENOENT"));
    const second = createFailure("UNKNOWN", cause("ENOENT"));

    expect(first).toStrictEqual(second);
  });

  it("stays within the performance budget", () => {
    const started = performance.now();

    for (let index = 0; index < 100_000; index += 1) {
      const code = resolveFailureCode({
        status: ExecutionStatus.Errored,
        rule: "never-started",
        reportedCode: null,
        cause: cause("ENOENT"),
      });

      if (code !== null) createFailure(code, cause("ENOENT"));
    }

    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
