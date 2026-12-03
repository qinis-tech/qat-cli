/**
 * Lifecycle shape and timing.
 *
 * Two things are under test and they fail differently, so they are tested separately:
 *
 *   1. **Timing** — which of the two clocks produced a duration, and what happens when
 *      the wall clock is not trustworthy. These are ordinary value tests.
 *   2. **Status shapes** — the documented table the verifier and the architecture
 *      document both read. These are contract tests over data: a missing entry or an
 *      empty transition is a documentation defect, not a runtime one.
 *
 * There is no clock to fake. `buildLifecycle` receives measurements and returns a value,
 * which is the reason the module is testable at all — a builder that read the time would
 * need a fake here and would still be the wrong design.
 */
import { describe, expect, it, vi } from "vitest";

import { ExecutionStatus } from "~/core/domain/execution.js";
import {
  DURATION_SOURCES,
  EXECUTION_STATUS_SHAPES,
  buildLifecycle,
  describeExecutionStatus,
  executionStatusShape,
  hasMeasuredDuration,
  isDurationSource,
  type DurationSource,
  type ExecutionLifecycle,
  type ExecutionLifecycleInput,
  type ExecutionStatusShape,
} from "~/execution/domain/lifecycle.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/** The instant the request was built. Inherited, never derived here. */
const REQUESTED_AT = "2026-12-03T05:00:00.000Z";
/** The instant the process started. */
const STARTED_AT = "2026-12-03T05:00:01.000Z";
/** The instant the caller stopped waiting: 119 s after the start. */
const COMPLETED_AT = "2026-12-03T05:02:00.000Z";

const timing = (
  overrides: Partial<ExecutionLifecycleInput> = {},
): ExecutionLifecycleInput => ({
  requestedAt: REQUESTED_AT,
  startedAt: STARTED_AT,
  completedAt: COMPLETED_AT,
  durationMs: null,
  ...overrides,
});

/* -------------------------------------------------------------------------- */
/* Duration provenance                                                         */
/* -------------------------------------------------------------------------- */

describe("duration provenance", () => {
  it("prefers a measured duration and labels it monotonic", () => {
    const lifecycle = buildLifecycle(timing({ durationMs: 118_500 }));

    expect(lifecycle).toMatchObject({
      durationMs: 118_500,
      durationSource: "monotonic",
    });
  });

  it("keeps a measurement even when the timestamps suggest something else", () => {
    // The wall-clock difference is 119 s; the measured value wins because a wall clock
    // can step and a monotonic reading cannot. This is the whole reason two clocks exist.
    const lifecycle = buildLifecycle(timing({ durationMs: 90_000 }));

    expect(lifecycle.durationMs).toBe(90_000);
    expect(lifecycle.durationSource).toBe("monotonic");
  });

  it("treats a duration of zero as a measurement, not as missing", () => {
    const lifecycle = buildLifecycle(timing({ durationMs: 0 }));

    expect(lifecycle.durationMs).toBe(0);
    expect(lifecycle.durationSource).toBe("monotonic");
    expect(hasMeasuredDuration(lifecycle)).toBe(true);
  });

  it("derives a duration from the timestamps when nothing was measured", () => {
    const lifecycle = buildLifecycle(timing({ durationMs: null }));

    expect(lifecycle.durationMs).toBe(119_000);
    expect(lifecycle.durationSource).toBe("wall-clock");
  });

  it("derives zero for two equal instants", () => {
    const lifecycle = buildLifecycle(
      timing({
        startedAt: STARTED_AT,
        completedAt: STARTED_AT,
        durationMs: null,
      }),
    );

    expect(lifecycle.durationMs).toBe(0);
    expect(lifecycle.durationSource).toBe("wall-clock");
  });

  it("reports no duration at all when a run never started", () => {
    const lifecycle = buildLifecycle(
      timing({ startedAt: null, completedAt: null, durationMs: null }),
    );

    expect(lifecycle.durationMs).toBeNull();
    expect(lifecycle.durationSource).toBe("unavailable");
  });

  it("reports no duration when only the start is known", () => {
    // A start with no end is a run still in flight, or one whose end was never observed.
    // Deriving from one timestamp would be invention.
    const lifecycle = buildLifecycle(
      timing({ startedAt: STARTED_AT, completedAt: null, durationMs: null }),
    );

    expect(lifecycle.durationMs).toBeNull();
    expect(lifecycle.durationSource).toBe("unavailable");
  });

  it("reports no duration when only the completion is known", () => {
    const lifecycle = buildLifecycle(
      timing({ startedAt: null, completedAt: COMPLETED_AT, durationMs: null }),
    );

    expect(lifecycle.durationMs).toBeNull();
    expect(lifecycle.durationSource).toBe("unavailable");
  });

  it("passes the request timestamp through untouched", () => {
    const lifecycle = buildLifecycle(
      timing({ requestedAt: "2026-01-01T00:00:00.000Z", durationMs: 5 }),
    );

    expect(lifecycle.requestedAt).toBe("2026-01-01T00:00:00.000Z");
  });
});

/* -------------------------------------------------------------------------- */
/* Clock skew and defective input                                              */
/* -------------------------------------------------------------------------- */

describe("clock skew and defective input", () => {
  it("clamps a completion that precedes its start", () => {
    // A host clock that stepped backwards mid-run. The measured duration is still
    // correct, and the two timestamps must not contradict each other in a stored record.
    const lifecycle = buildLifecycle(
      timing({
        startedAt: COMPLETED_AT,
        completedAt: STARTED_AT,
        durationMs: 119_000,
      }),
    );

    expect(lifecycle.completedAt).toBe(COMPLETED_AT);
    expect(lifecycle.durationMs).toBe(119_000);
  });

  it("clamps to a zero-length window when nothing was measured either", () => {
    const lifecycle = buildLifecycle(
      timing({
        startedAt: COMPLETED_AT,
        completedAt: STARTED_AT,
        durationMs: null,
      }),
    );

    expect(lifecycle.completedAt).toBe(COMPLETED_AT);
    expect(lifecycle.durationMs).toBe(0);
    expect(lifecycle.durationSource).toBe("wall-clock");
  });

  it("does not mutate the input it clamped", () => {
    const input = timing({ startedAt: COMPLETED_AT, completedAt: STARTED_AT });

    buildLifecycle(input);

    expect(input.startedAt).toBe(COMPLETED_AT);
    expect(input.completedAt).toBe(STARTED_AT);
  });

  it("keeps a negative measurement rather than laundering it", () => {
    // A monotonic clock cannot run backwards, so a negative value is a defect in the
    // caller. Recording it as given is what lets the verifier report `duration-negative`;
    // replacing it with a wall-clock estimate would hide the defect behind plausible data.
    const lifecycle = buildLifecycle(timing({ durationMs: -1 }));

    expect(lifecycle.durationMs).toBe(-1);
    expect(lifecycle.durationSource).toBe("monotonic");
  });

  it("does not invent a duration from unparseable timestamps", () => {
    // Known soft spot, asserted so a change to it is a deliberate one: the builder does
    // not validate timestamps — the verifier owns `timestamp-invalid` — so the derived
    // arithmetic simply has nothing to work with.
    const lifecycle = buildLifecycle(
      timing({
        startedAt: "not-an-instant",
        completedAt: "also-not-one",
        durationMs: null,
      }),
    );

    expect(lifecycle.durationSource).toBe("wall-clock");
    expect(Number.isNaN(lifecycle.durationMs)).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* Totality and immutability                                                   */
/* -------------------------------------------------------------------------- */

describe("totality and immutability", () => {
  it("returns a frozen value in every branch", () => {
    const lifecycles: ExecutionLifecycle[] = [
      buildLifecycle(timing({ durationMs: 1 })),
      buildLifecycle(timing({ durationMs: null })),
      buildLifecycle(
        timing({ startedAt: null, completedAt: null, durationMs: null }),
      ),
    ];

    for (const lifecycle of lifecycles) {
      expect(Object.isFrozen(lifecycle)).toBe(true);
    }
  });

  it("never throws for any combination of absent values", () => {
    for (const startedAt of [STARTED_AT, null]) {
      for (const completedAt of [COMPLETED_AT, null]) {
        for (const durationMs of [null, 0, 119_000]) {
          expect(() =>
            buildLifecycle(timing({ startedAt, completedAt, durationMs })),
          ).not.toThrow();
        }
      }
    }
  });

  it("is deterministic", () => {
    const input = timing({ durationMs: null });

    expect(buildLifecycle(input)).toStrictEqual(buildLifecycle(input));
  });

  it("reads no ambient clock", () => {
    // The whole point of receiving measurements: this function must be reproducible from
    // its arguments alone, so a call to `Date.now()` here would be a defect.
    const spy = vi.spyOn(Date, "now").mockImplementation(() => {
      throw new Error("buildLifecycle must not read the system clock");
    });

    try {
      expect(() => buildLifecycle(timing({ durationMs: 42 }))).not.toThrow();
    } finally {
      spy.mockRestore();
    }
  });

  it("stays within the performance budget", () => {
    const input = timing({ durationMs: null });

    const started = performance.now();
    for (let index = 0; index < 100_000; index += 1) {
      buildLifecycle(input);
    }
    const elapsed = performance.now() - started;

    expect(elapsed).toBeLessThan(1_000);
  });
});

/* -------------------------------------------------------------------------- */
/* hasMeasuredDuration                                                         */
/* -------------------------------------------------------------------------- */

describe("hasMeasuredDuration", () => {
  it.each<[string, ExecutionLifecycle, boolean]>([
    [
      "a monotonic measurement",
      {
        requestedAt: REQUESTED_AT,
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
        durationMs: 1,
        durationSource: "monotonic",
      },
      true,
    ],
    [
      "a wall-clock derivation",
      {
        requestedAt: REQUESTED_AT,
        startedAt: STARTED_AT,
        completedAt: COMPLETED_AT,
        durationMs: 0,
        durationSource: "wall-clock",
      },
      true,
    ],
    [
      "an unavailable duration",
      {
        requestedAt: REQUESTED_AT,
        startedAt: null,
        completedAt: null,
        durationMs: null,
        durationSource: "unavailable",
      },
      false,
    ],
    [
      "an unavailable source that somehow carries a number",
      {
        requestedAt: REQUESTED_AT,
        startedAt: null,
        completedAt: null,
        durationMs: 5,
        durationSource: "unavailable",
      },
      false,
    ],
  ])("answers %s", (_name, lifecycle, expected) => {
    expect(hasMeasuredDuration(lifecycle)).toBe(expected);
  });

  it("agrees with the builder for every branch it can produce", () => {
    expect(hasMeasuredDuration(buildLifecycle(timing({ durationMs: 5 })))).toBe(
      true,
    );
    expect(
      hasMeasuredDuration(buildLifecycle(timing({ durationMs: null }))),
    ).toBe(true);
    expect(
      hasMeasuredDuration(
        buildLifecycle(
          timing({ startedAt: null, completedAt: null, durationMs: null }),
        ),
      ),
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Guard                                                                       */
/* -------------------------------------------------------------------------- */

describe("isDurationSource", () => {
  it.each([...DURATION_SOURCES])("accepts %s", (source) => {
    expect(isDurationSource(source)).toBe(true);
  });

  it.each([
    [""],
    ["Monotonic"],
    ["wallclock"],
    ["wall_clock"],
    [undefined],
    [0],
  ])("rejects %s", (value) => {
    expect(isDurationSource(value)).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Status shapes                                                               */
/* -------------------------------------------------------------------------- */

/**
 * The documented shape of each status, restated here so a change to the table has to be
 * a change to this list too. The table is rendered into the architecture document and
 * read by the verifier, so it is a contract, not an implementation detail.
 */
interface ShapeCase {
  readonly status: ExecutionStatus;
  readonly requiresStarted: false | "started" | "not-started";
  readonly completed: boolean;
  readonly requiresExitCode: false | "present" | "absent";
  readonly failurePresent: boolean;
}

const SHAPE_CASES: readonly ShapeCase[] = [
  {
    status: ExecutionStatus.Succeeded,
    requiresStarted: "started",
    completed: true,
    requiresExitCode: "present",
    failurePresent: false,
  },
  {
    status: ExecutionStatus.Failed,
    requiresStarted: "started",
    completed: true,
    requiresExitCode: "present",
    failurePresent: false,
  },
  {
    status: ExecutionStatus.Errored,
    // Unconstrained: this status covers a refused spawn *and* a fault after the process
    // existed, which differ in whether anything started at all.
    requiresStarted: false,
    completed: false,
    requiresExitCode: false,
    failurePresent: true,
  },
  {
    status: ExecutionStatus.Cancelled,
    requiresStarted: "started",
    completed: true,
    requiresExitCode: false,
    failurePresent: true,
  },
];

describe("status shapes", () => {
  it("documents every status the domain defines, and nothing else", () => {
    expect(Object.keys(EXECUTION_STATUS_SHAPES).sort()).toStrictEqual(
      Object.values(ExecutionStatus).sort(),
    );
  });

  it.each<ShapeCase>(SHAPE_CASES)("documents $status", (expected) => {
    const shape = executionStatusShape(expected.status);

    expect(shape.requiresStarted).toBe(expected.requiresStarted);
    expect(shape.completed).toBe(expected.completed);
    expect(shape.requiresExitCode).toBe(expected.requiresExitCode);
    expect(shape.failurePresent).toBe(expected.failurePresent);
  });

  it("gives every status a description and a transition", () => {
    for (const status of Object.values(ExecutionStatus)) {
      const shape = executionStatusShape(status);

      expect(shape.description.trim().length).toBeGreaterThan(0);
      expect(shape.transition.trim().length).toBeGreaterThan(0);
      // Rendered into reports and the architecture document; stray padding shows up there.
      expect(shape.description).toBe(shape.description.trim());
      expect(shape.transition).toBe(shape.transition.trim());
    }
  });

  it("keeps the two tri-states inside their documented vocabularies", () => {
    for (const status of Object.values(ExecutionStatus)) {
      const shape: ExecutionStatusShape = executionStatusShape(status);

      expect([false, "started", "not-started"]).toContain(
        shape.requiresStarted,
      );
      expect([false, "present", "absent"]).toContain(shape.requiresExitCode);
    }
  });

  it("carries a failure for exactly the outcomes that are not framework verdicts", () => {
    // A failing suite is a successful execution: its detail belongs to the report, so
    // `failed` must not demand a failure object.
    expect(executionStatusShape(ExecutionStatus.Succeeded).failurePresent).toBe(
      false,
    );
    expect(executionStatusShape(ExecutionStatus.Failed).failurePresent).toBe(
      false,
    );
    expect(executionStatusShape(ExecutionStatus.Errored).failurePresent).toBe(
      true,
    );
    expect(executionStatusShape(ExecutionStatus.Cancelled).failurePresent).toBe(
      true,
    );
  });
});

/* -------------------------------------------------------------------------- */
/* Accessors                                                                   */
/* -------------------------------------------------------------------------- */

describe("accessors", () => {
  it("returns the table's own object rather than a copy", () => {
    // Identity is deliberate: the verifier and the report read the same entry, so a
    // divergence between them is impossible rather than merely unlikely.
    for (const status of Object.values(ExecutionStatus)) {
      expect(executionStatusShape(status)).toBe(
        EXECUTION_STATUS_SHAPES[status],
      );
    }
  });

  it("describes a status with the table's own sentence", () => {
    for (const status of Object.values(ExecutionStatus)) {
      expect(describeExecutionStatus(status)).toBe(
        EXECUTION_STATUS_SHAPES[status].description,
      );
    }
  });

  it("exposes a frozen table", () => {
    expect(Object.isFrozen(EXECUTION_STATUS_SHAPES)).toBe(true);
  });

  it("declares exactly the three duration sources the design names", () => {
    const expected: readonly DurationSource[] = [
      "monotonic",
      "wall-clock",
      "unavailable",
    ];

    expect([...DURATION_SOURCES]).toStrictEqual([...expected]);
  });
});
