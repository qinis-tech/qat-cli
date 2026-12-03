import { describe, expect, it, vi } from "vitest";

import {
  outcomeKey,
  reconcileFindings,
  type ReconciliableFinding,
  type Reconciliation,
} from "../../../../src/diagnostics/models/reconcile.js";

/**
 * The outcome shape these tests reconcile.
 *
 * Structural, not the real `CheckOutcome`: reconciliation is generic over anything carrying an identity, and using a
 * three-field stand-in keeps every assertion about *this module's* behaviour rather than about the catalogue's shape. If a
 * test here had to construct a full outcome, the interesting assertions would be buried in fixture noise.
 */
interface TestOutcome {
  readonly code?: string;
  readonly check: string;
  readonly status: string;
  readonly path?: string;
  readonly absorbed?: boolean;
}

function outcome(
  overrides: Partial<TestOutcome> & Pick<TestOutcome, "check">,
): TestOutcome {
  return { status: "failed", ...overrides };
}

function finding(
  overrides: Partial<ReconciliableFinding> & Pick<ReconciliableFinding, "code">,
): ReconciliableFinding {
  return {
    severity: "error",
    explanation: `${overrides.code} found something.`,
    ...overrides,
  };
}

/** Builds a promoted outcome, and records the call so a test can assert it was *not* made. */
function makePromote() {
  return vi.fn((subject: ReconciliableFinding): TestOutcome => ({
    code: subject.code,
    check: `assessment.${subject.code}`,
    status: "failed",
    ...(subject.path === undefined || subject.path === null
      ? {}
      : { path: subject.path }),
  }));
}

/**
 * Merges a finding into the outcome that already carries its code, and records the call.
 *
 * The marker it appends is what lets the folding tests prove which path was taken — and it is deliberately *not*
 * idempotent, which is why the stability test below uses its own merge.
 */
function makeAbsorb() {
  return vi.fn(
    (target: TestOutcome, subject: ReconciliableFinding): TestOutcome => ({
      ...target,
      absorbed: true,
      ...(subject.path === undefined || subject.path === null
        ? {}
        : { path: subject.path }),
    }),
  );
}

/**
 * A merge that fills in missing evidence and nothing else.
 *
 * Idempotent by construction, which is the shape a real `absorb` has: it exists to supply the `path` or explanation the
 * outcome lacked, not to record that it ran. A merge that appends a marker makes the outcome list depend on how many
 * passes have happened, and that is the caller's choice rather than something reconciliation can police.
 */
function makeIdempotentAbsorb() {
  return vi.fn(
    (target: TestOutcome, subject: ReconciliableFinding): TestOutcome => ({
      ...target,
      ...(target.path !== undefined ||
      subject.path === undefined ||
      subject.path === null
        ? {}
        : { path: subject.path }),
    }),
  );
}

function reconcile(
  outcomes: readonly TestOutcome[],
  findings: readonly ReconciliableFinding[],
): Reconciliation<TestOutcome> {
  return reconcileFindings({
    outcomes,
    findings,
    promote: makePromote(),
    absorb: makeAbsorb(),
  });
}

const codes = (
  result: Reconciliation<TestOutcome>,
): readonly (string | undefined)[] =>
  result.outcomes.map((entry) => entry.code);

// ---------------------------------------------------------------------------
// Identity
// ---------------------------------------------------------------------------

describe("outcomeKey", () => {
  it("uses the catalogue code when there is one", () => {
    expect(
      outcomeKey({ code: "QAT-H001", check: "runtime.node-version" }),
    ).toBe("QAT-H001");
  });

  it("falls back to the check identifier", () => {
    expect(outcomeKey({ check: "runtime.node-version" })).toBe(
      "runtime.node-version",
    );
  });

  it("refuses an outcome with no identity at all", () => {
    // A finding nobody can name is a producer defect. Throwing keeps it in the build log rather than in a report that
    // merely looks slightly long.
    expect(() => outcomeKey({})).toThrow(/QAT-DIAG-OUTCOME-UNKEYED/);
  });

  it("refuses a blank code rather than falling back to the check identifier", () => {
    // Deliberate: `''` is *supplied and wrong*, not absent, and the same distinction the option parser makes. A silent
    // fallback here would merge two different findings under one identity.
    expect(() =>
      outcomeKey({ code: "", check: "runtime.node-version" }),
    ).toThrow(/QAT-DIAG-OUTCOME-UNKEYED/);
  });
});

// ---------------------------------------------------------------------------
// The canonical list
// ---------------------------------------------------------------------------

describe("reconcileFindings — building the canonical list", () => {
  it("returns the outcomes unchanged when there is nothing to reconcile", () => {
    const result = reconcile(
      [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      [],
    );

    expect(result.outcomes).toHaveLength(1);
    expect(result.folded).toStrictEqual([]);
    expect(result.promoted).toStrictEqual([]);
    expect(result.ignored).toStrictEqual([]);
  });

  it("returns empty lists for an empty run", () => {
    const result = reconcile([], []);

    expect(result.outcomes).toStrictEqual([]);
    expect(result.folded).toStrictEqual([]);
    expect(result.promoted).toStrictEqual([]);
    expect(result.ignored).toStrictEqual([]);
  });

  it("keeps the first outcome when two share a code", () => {
    const first = outcome({
      code: "QAT-H001",
      check: "runtime.node-version",
      status: "failed",
    });
    const second = outcome({
      code: "QAT-H001",
      check: "runtime.duplicate",
      status: "warned",
    });

    const result = reconcile([first, second], []);

    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toBe(first);
    expect(result.outcomes[0]?.status).toBe("failed");
  });

  it("preserves the order of the outcomes it is given", () => {
    const result = reconcile(
      [
        outcome({ code: "QAT-D002", check: "cypress.configuration-located" }),
        outcome({ code: "QAT-H001", check: "runtime.node-version" }),
      ],
      [],
    );

    expect(codes(result)).toStrictEqual(["QAT-D002", "QAT-H001"]);
  });
});

// ---------------------------------------------------------------------------
// Folding
// ---------------------------------------------------------------------------

describe("reconcileFindings — folding", () => {
  it("absorbs a finding whose code an outcome already carries", () => {
    const absorb = makeAbsorb();
    const promote = makePromote();
    const existing = outcome({
      code: "QAT-H001",
      check: "runtime.node-version",
    });

    const result = reconcileFindings({
      outcomes: [existing],
      findings: [finding({ code: "QAT-H001", path: "package.json" })],
      promote,
      absorb,
    });

    expect(result.outcomes).toHaveLength(1);
    expect(result.folded).toStrictEqual(["QAT-H001"]);
    expect(result.promoted).toStrictEqual([]);
    expect(promote).not.toHaveBeenCalled();
    expect(absorb).toHaveBeenCalledWith(
      existing,
      expect.objectContaining({ code: "QAT-H001" }),
    );
  });

  it("takes the missing evidence from the finding and keeps the outcome identity", () => {
    const absorb = makeAbsorb();

    const result = reconcileFindings({
      outcomes: [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      findings: [finding({ code: "QAT-H001", path: "package.json" })],
      promote: makePromote(),
      absorb,
    });

    expect(result.outcomes[0]).toMatchObject({
      code: "QAT-H001",
      check: "runtime.node-version",
      path: "package.json",
      absorbed: true,
    });
  });

  it("folds without moving the outcome — the guarantee the map iteration relies on", () => {
    // The implementation builds the list from `Map` insertion order, and `set()` on an existing key replaces the value
    // without relocating it. If that ever stopped being true this test fails rather than a review noticing.
    const result = reconcile(
      [
        outcome({ code: "QAT-H001", check: "runtime.node-version" }),
        outcome({ code: "QAT-D002", check: "cypress.configuration-located" }),
      ],
      [finding({ code: "QAT-H001" })],
    );

    expect(codes(result)).toStrictEqual(["QAT-H001", "QAT-D002"]);
  });
});

// ---------------------------------------------------------------------------
// Promotion
// ---------------------------------------------------------------------------

describe("reconcileFindings — promotion", () => {
  it("promotes a finding the engine never produced", () => {
    const promote = makePromote();

    const result = reconcileFindings({
      outcomes: [],
      findings: [
        finding({ code: "QAT-V001", path: "cypress/cypress.config.ts" }),
      ],
      promote,
      absorb: makeAbsorb(),
    });

    expect(result.promoted).toStrictEqual(["QAT-V001"]);
    expect(result.folded).toStrictEqual([]);
    expect(result.outcomes).toHaveLength(1);
    expect(result.outcomes[0]).toMatchObject({
      code: "QAT-V001",
      check: "assessment.QAT-V001",
      path: "cypress/cypress.config.ts",
    });
  });

  it("appends promotions after the outcomes, in finding order", () => {
    const result = reconcile(
      [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      [finding({ code: "QAT-V001" }), finding({ code: "QAT-D002" })],
    );

    expect(codes(result)).toStrictEqual(["QAT-H001", "QAT-V001", "QAT-D002"]);
  });

  it("promotes a warning as readily as an error", () => {
    const result = reconcile(
      [],
      [finding({ code: "QAT-D010", severity: "warning" })],
    );

    expect(result.promoted).toStrictEqual(["QAT-D010"]);
  });
});

// ---------------------------------------------------------------------------
// Ignoring
// ---------------------------------------------------------------------------

describe("reconcileFindings — observations", () => {
  it("leaves an information-level finding out of the list", () => {
    const promote = makePromote();

    const result = reconcileFindings({
      outcomes: [],
      findings: [finding({ code: "QAT-D011", severity: "information" })],
      promote,
      absorb: makeAbsorb(),
    });

    expect(result.ignored).toStrictEqual(["QAT-D011"]);
    expect(result.promoted).toStrictEqual([]);
    expect(result.outcomes).toStrictEqual([]);
    expect(promote).not.toHaveBeenCalled();
  });

  it("ignores an observation even when an outcome carries its code", () => {
    // Not a merge opportunity: an observation is not a finding, so it must not reach `absorb` and must not be recorded as
    // folded. One rule, applied before the lookup.
    const absorb = makeAbsorb();

    const result = reconcileFindings({
      outcomes: [
        outcome({ code: "QAT-D011", check: "cypress.layout-driveable" }),
      ],
      findings: [finding({ code: "QAT-D011", severity: "information" })],
      promote: makePromote(),
      absorb,
    });

    expect(result.ignored).toStrictEqual(["QAT-D011"]);
    expect(result.folded).toStrictEqual([]);
    expect(absorb).not.toHaveBeenCalled();
    expect(result.outcomes).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// The defect this module exists for
// ---------------------------------------------------------------------------

describe("reconcileFindings — one line per condition", () => {
  it("reports a condition that reached both channels exactly once", () => {
    // The shape of the original defect: validation said QAT-D001 was an error, the engine said QAT-D001 had failed, and
    // the report printed both and counted one.
    const result = reconcile(
      [
        outcome({ code: "QAT-D001", check: "project.recognised" }),
        outcome({ code: "QAT-H001", check: "runtime.node-version" }),
      ],
      [
        finding({ code: "QAT-D001" }),
        finding({ code: "QAT-D010", severity: "warning" }),
      ],
    );

    expect(codes(result)).toStrictEqual(["QAT-D001", "QAT-H001", "QAT-D010"]);
    expect(result.folded).toStrictEqual(["QAT-D001"]);
    expect(result.promoted).toStrictEqual(["QAT-D010"]);
  });

  it("leaves no code appearing twice", () => {
    const result = reconcile(
      [outcome({ code: "QAT-V001", check: "cypress.configuration-located" })],
      [finding({ code: "QAT-V001" }), finding({ code: "QAT-V001" })],
    );

    const seen = result.outcomes.map((entry) => entry.code);
    expect(new Set(seen).size).toBe(seen.length);
    expect(result.outcomes).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Properties
// ---------------------------------------------------------------------------

describe("reconcileFindings — properties", () => {
  it("is stable over its own outcomes when absorb is idempotent", () => {
    // What this module actually guarantees. It calls `absorb` again on a second pass and trusts it to be a merge rather
    // than an append; with a merge that only fills in missing evidence, the list comes back identical.
    const absorb = makeIdempotentAbsorb();
    const findings = [
      finding({ code: "QAT-V001", path: "cypress/cypress.config.ts" }),
      finding({ code: "QAT-H001" }),
    ];

    const first = reconcileFindings({
      outcomes: [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      findings,
      promote: makePromote(),
      absorb,
    });

    const second = reconcileFindings({
      outcomes: first.outcomes,
      findings,
      promote: makePromote(),
      absorb,
    });

    expect(second.outcomes).toStrictEqual(first.outcomes);

    // The provenance arrays are per call, not cumulative: a second pass finds the promoted codes already present, so they
    // arrive as `folded`. That is correct — they describe what *this* call did.
    expect(first.promoted).toStrictEqual(["QAT-V001"]);
    expect(second.promoted).toStrictEqual([]);
    expect(second.folded).toStrictEqual(["QAT-V001", "QAT-H001"]);
  });

  it("leaves idempotence to absorb, rather than pretending to enforce it", () => {
    // A merge that appends a marker is not idempotent, and the list reflects that. Pinned as a test because the module's
    // docblock used to read as a guarantee, and a reader deserves to know which layer owns it: reconciliation sequences,
    // the supplied merge decides.
    const findings = [finding({ code: "QAT-V001" })];

    const first = reconcile([], findings);
    const second = reconcile(first.outcomes, findings);

    expect(first.outcomes[0]).not.toHaveProperty("absorbed");
    expect(second.outcomes[0]).toHaveProperty("absorbed", true);
  });

  it("does not mutate the arrays it is given", () => {
    const outcomes = Object.freeze([
      outcome({ code: "QAT-H001", check: "runtime.node-version" }),
    ]);
    const findings = Object.freeze([finding({ code: "QAT-V001" })]);

    const result = reconcile(outcomes, findings);

    expect(outcomes).toHaveLength(1);
    expect(findings).toHaveLength(1);
    expect(result.outcomes).not.toBe(outcomes);
  });

  it("freezes everything it returns", () => {
    const result = reconcile(
      [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      [finding({ code: "QAT-V001" })],
    );

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.outcomes)).toBe(true);
    expect(Object.isFrozen(result.folded)).toBe(true);
    expect(Object.isFrozen(result.promoted)).toBe(true);
    expect(Object.isFrozen(result.ignored)).toBe(true);
  });

  it("is deterministic", () => {
    const build = (): Reconciliation<TestOutcome> =>
      reconcile(
        [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
        [
          finding({ code: "QAT-H001" }),
          finding({ code: "QAT-V001" }),
          finding({ code: "QAT-D011", severity: "information" }),
        ],
      );

    expect(build()).toStrictEqual(build());
  });

  it("calls exactly one of promote or absorb per finding", () => {
    const promote = makePromote();
    const absorb = makeAbsorb();

    reconcileFindings({
      outcomes: [outcome({ code: "QAT-H001", check: "runtime.node-version" })],
      findings: [
        finding({ code: "QAT-H001" }),
        finding({ code: "QAT-V001" }),
        finding({ code: "QAT-D011", severity: "information" }),
      ],
      promote,
      absorb,
    });

    expect(absorb).toHaveBeenCalledTimes(1);
    expect(promote).toHaveBeenCalledTimes(1);
  });
});
