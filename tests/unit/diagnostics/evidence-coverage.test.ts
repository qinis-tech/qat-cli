/**
 * The coverage assertion: does every check's evidence have a producer?
 *
 * This is the check that turns twelve user-visible skips into one startup failure. The failure it prevents is specific
 * and has happened: a catalogue where every rule compiles, every rule has a scenario, every scenario has a fixture — and
 * the doctor reports `ready` over a project nobody examined, because the facts the checks declared a need for were never
 * collected. None of the individual tests can see that, because each of them supplies the evidence by hand.
 *
 * ## Both directions, not just the loud one
 *
 * The obvious failure is a check whose evidence nobody produces. The quieter one is the opposite: a producer registered
 * for a group no check requires — a cost paid on every run, and usually the first symptom that a check was deleted and
 * its collector left behind.
 *
 * Only the first is an error. The second is worth a line in a review, not a refusal to start, so this file asserts the
 * refusal for one direction and explicitly does *not* demand it for the other.
 *
 * ## The field name, and why this file is written in the catalogue's
 *
 * The assertion used to read `requiresEvidence` while every entry in `CHECKS` declares `requires`. Handed the real
 * catalogue it found no requirements, refused nothing, and reported a completely unwired assembly as covered — the one
 * failure mode a coverage guard must not have, because it occupies the place where the guard would go.
 *
 * The accessor now reads the catalogue's field first and keeps the engine's as a fallback, so every fixture below is
 * written with `requires`: the suite exercises the path the product takes. One case pins the fallback, because a second
 * member accepted by a signature and supplied by nobody is the kind of thing that later gets "tidied" into a behaviour
 * change.
 *
 * The collapse is still owed — one name for one idea, in a change that touches the fourteen rules and the planner
 * together. This file does not depend on when that happens, which is the point of pinning both.
 *
 * ## Why the fixtures build a map from a list
 *
 * The assertion takes `ReadonlyMap<EvidenceKey, EvidenceCollector>`, not a bare set of group names. A fixture that listed
 * groups would have to fabricate a collector body at every call site; `producing(...)` does it once, so each case reads as
 * the statement it is making ("these groups are produced") rather than as plumbing.
 *
 * One consequence is worth being explicit about: a group the assembly produces **without** a collector — the runtime
 * reading, the project's own assessment — must still appear in this map, as an entry whose collector returns the value the
 * gatherer already holds. A caller that omitted them would see every check reading `runtime` reported as uncovered on the
 * first run, which is a false failure at startup and exactly the kind that gets an assertion commented out.
 */
import { describe, expect, it } from "vitest";

import { FactGroup } from "~/diagnostics/checks/contracts.js";
import {
  assertEvidenceCoverage,
  EvidenceCoverageError,
  type EvidenceCollector,
  type EvidenceKey,
} from "~/diagnostics/engine/evidence/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The minimum an assertion needs from a check.
 *
 * `requires` is the catalogue's field and the one every fixture here uses, because that is what `CHECKS` entries carry and
 * therefore the path the product takes. `requiresEvidence` is the engine's older name, kept by the accessor as a fallback
 * and pinned by one case at the end of the gap block.
 */
interface CheckUnderTest {
  readonly id: string;
  /** The catalogue's name. Primary, and what every fixture below declares. */
  readonly requires?: readonly FactGroup[];
  /** The engine's name. Accepted for a caller that models a check without a `CheckDefinition`. */
  readonly requiresEvidence?: readonly FactGroup[];
}

const RUNTIME_CHECK: CheckUnderTest = {
  id: "runtime.node-version",
  requires: [FactGroup.Runtime],
};

const OUTPUT_CHECK: CheckUnderTest = {
  id: "output.reports-writable",
  requires: [FactGroup.Output],
};

const ENVIRONMENT_CHECK: CheckUnderTest = {
  id: "qat.environment-variables-present",
  requires: [FactGroup.Environment],
};

/** Declares nothing; exists so the "requires nothing" cases have a subject. */
const NO_EVIDENCE_CHECK: CheckUnderTest = { id: "project.recognised" };

/**
 * A collector map that claims to produce the named groups.
 *
 * The collector bodies return `undefined`: nothing here executes a collector, and a body that pretended to gather a real
 * fact would be a fixture asserting something about a module this suite does not test. What matters is the map's *keys*.
 */
function producing(
  ...groups: readonly FactGroup[]
): ReadonlyMap<EvidenceKey, EvidenceCollector<unknown>> {
  return new Map(
    groups.map(
      (group) =>
        [
          group,
          { key: group, collect: () => Promise.resolve(undefined) },
        ] as const,
    ),
  );
}

/** Runs the assertion and returns the error it threw, or `undefined` when it did not. */
function coverageError(
  checks: readonly CheckUnderTest[],
  produced: readonly FactGroup[],
): EvidenceCoverageError | undefined {
  try {
    assertEvidenceCoverage(checks, producing(...produced));

    return undefined;
  } catch (error) {
    if (error instanceof EvidenceCoverageError) return error;

    throw error;
  }
}

/* -------------------------------------------------------------------------- */
/* A wired assembly                                                           */
/* -------------------------------------------------------------------------- */

describe("a fully wired assembly", () => {
  it("passes when every declared group has a producer", () => {
    expect(() =>
      assertEvidenceCoverage(
        [RUNTIME_CHECK, OUTPUT_CHECK, ENVIRONMENT_CHECK],
        producing(FactGroup.Runtime, FactGroup.Output, FactGroup.Environment),
      ),
    ).not.toThrow();
  });

  it("passes when a producer supplies more than any check asked for", () => {
    // Coverage is a property of *requirements*, not of inventory. A collector registered for a group the current
    // catalogue no longer reads is a cost, not an error — refusing to start over it would make deleting a check a
    // breaking change for the assembly.
    expect(
      coverageError(
        [RUNTIME_CHECK],
        [FactGroup.Runtime, FactGroup.Output, FactGroup.Environment],
      ),
    ).toBeUndefined();
  });

  it("passes for an empty registry", () => {
    // A run with no checks asks for no evidence. The assertion must not require the assembly to be interesting, or it
    // would refuse to start a build whose catalogue is still being assembled.
    expect(coverageError([], [])).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* A gap                                                                      */
/* -------------------------------------------------------------------------- */

describe("a group no producer supplies", () => {
  it("refuses to start", () => {
    expect(() => assertEvidenceCoverage([RUNTIME_CHECK], producing())).toThrow(
      EvidenceCoverageError,
    );
  });

  it("names the group, because that is what is missing", () => {
    const error = coverageError([RUNTIME_CHECK], []);

    expect(error?.message).toContain(FactGroup.Runtime);
  });

  it("names the checks, because they are who will silently skip", () => {
    // The group alone says what to build. The checks say what stops working if nobody builds it — and without them the
    // reader has a missing collector and no way to know whether it matters.
    const error = coverageError([RUNTIME_CHECK], []);

    expect(error?.message).toContain(RUNTIME_CHECK.id);
  });

  it("carries the code a top-level handler can branch on", () => {
    // This is a programmer error, not a command failure. The code is what lets the CLI report "QAT is misassembled"
    // rather than blaming the project it was pointed at.
    expect(coverageError([RUNTIME_CHECK], [])?.code).toBe(
      "QAT-DIAG-EVIDENCE-UNCOVERED",
    );
  });

  it("reports every gap at once rather than the first", () => {
    // One build should reveal the whole wiring job. Failing one group at a time turns a five-minute fix into five
    // rebuilds, and the second gap is exactly the one somebody forgets after fixing the first.
    const error = coverageError(
      [RUNTIME_CHECK, OUTPUT_CHECK, ENVIRONMENT_CHECK],
      [],
    );

    expect(error?.message).toContain(FactGroup.Runtime);
    expect(error?.message).toContain(FactGroup.Output);
    expect(error?.message).toContain(FactGroup.Environment);
  });

  it("lists every check that reads one missing group", () => {
    const secondOutputCheck: CheckUnderTest = {
      id: "output.evidence-writable",
      requires: [FactGroup.Output],
    };

    const error = coverageError([OUTPUT_CHECK, secondOutputCheck], []);

    // Both, in one entry for the group: one collector serves both, and splitting them into two entries would suggest two
    // fixes.
    expect(error?.message).toContain(OUTPUT_CHECK.id);
    expect(error?.message).toContain(secondOutputCheck.id);
  });

  it("does not blame a check that needs nothing", () => {
    const error = coverageError([NO_EVIDENCE_CHECK, RUNTIME_CHECK], []);

    // The runtime check is the reason for the refusal; the evidence-free one must not appear in the message, or a reader
    // goes looking for a requirement that does not exist.
    expect(error?.message).not.toContain(NO_EVIDENCE_CHECK.id);
  });

  it("does not report a group that is produced but unread", () => {
    // The control for the case above. Without it, a checker that reported *every* group it knows about would pass all the
    // assertions here — and refuse to start on a project whose catalogue had simply been trimmed.
    expect(
      coverageError([NO_EVIDENCE_CHECK], [FactGroup.Output]),
    ).toBeUndefined();
  });

  it("sees a requirement declared under the catalogue's own field name", () => {
    // The regression this file was red for. `CHECKS` entries declare `requires`; the guard read `requiresEvidence`, found
    // nothing, and reported a completely unwired assembly as covered.
    //
    // Asserted on the message rather than on "it threw", because a guard that throws for the wrong reason is no better
    // than one that does not throw: the name is what a reader acts on.
    const error = coverageError(
      [{ id: "runtime.node-version", requires: [FactGroup.Runtime] }],
      [],
    );

    expect(error?.message).toContain(FactGroup.Runtime);
    expect(error?.message).toContain("runtime.node-version");
  });

  it("still accepts the engine's field name, for a caller with no definition", () => {
    // The fallback, pinned so it cannot be removed by accident: a future caller may model a two-line check without a
    // `CheckDefinition`, and it should not have to know which vocabulary the catalogue happens to use today.
    //
    // This case is deleted in the same change that collapses the two names.
    expect(
      coverageError(
        [
          {
            id: "environment.package-manager",
            requiresEvidence: [FactGroup.PackageManager],
          },
        ],
        [],
      )?.message,
    ).toContain(FactGroup.PackageManager);
  });
});

/* -------------------------------------------------------------------------- */
/* Requirements that are not a gap                                            */
/* -------------------------------------------------------------------------- */

describe("checks that declare no evidence", () => {
  it("are ignored, whether the property is absent or empty", () => {
    // `requires` is optional on the definition, and an explicit empty list is a different shape for the same statement.
    // A checker that treated the two differently would be reading a distinction the catalogue does not make.
    expect(
      coverageError(
        [
          { id: "project.recognised" },
          { id: "project.package-metadata", requires: [] },
        ],
        [],
      ),
    ).toBeUndefined();
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                             */
/* -------------------------------------------------------------------------- */

describe("non-functional behaviour", () => {
  it("produces the same message twice", () => {
    // The message ends up in a CI log. Two runs of one build reporting the same defect should be comparable, which means
    // the groups and the checks within each must be ordered by something stable rather than by iteration order.
    const checks = [OUTPUT_CHECK, RUNTIME_CHECK, ENVIRONMENT_CHECK];

    const first = coverageError(checks, [])?.message;
    const second = coverageError(checks, [])?.message;

    expect(second).toBe(first);
  });

  it("does not modify the checks it was given", () => {
    const checks = Object.freeze([RUNTIME_CHECK, OUTPUT_CHECK]);
    const before = structuredClone(checks);

    coverageError(checks, []);

    // A checker that sorted the registry in place would reorder the catalogue for whoever runs next — and the catalogue's
    // order is the order a report reads in.
    expect(checks).toStrictEqual(before);
  });

  it("does not modify the collector map it was given", () => {
    const collectors = producing(FactGroup.Runtime);
    const before = [...collectors.keys()];

    assertEvidenceCoverage([RUNTIME_CHECK], collectors);

    // A map is mutable, unlike a frozen object, so this is the one input where "did it stay put" is a real question. A
    // checker that deleted entries as it matched them would leave the orchestrator with a collector map it could no
    // longer gather from.
    expect([...collectors.keys()]).toStrictEqual(before);
  });

  it("is synchronous", () => {
    // No I/O, no clock: it reads two collections and compares them. Declaring it async would invite a caller to await a
    // refusal that already happened.
    expect(() => assertEvidenceCoverage([], producing())).not.toBeInstanceOf(
      Promise,
    );
  });
});
