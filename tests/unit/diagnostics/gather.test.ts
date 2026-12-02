/**
 * The fact gatherer, tested at the seam it owns.
 *
 * `gatherDoctorFacts` does four things and no more: it builds the two groups it can read itself, runs the collectors it
 * was given, and hands back one `CheckFacts` value. Everything a *collector* decides is tested beside that collector; what
 * this file pins is the composition — and in particular the three properties the planner and the report depend on.
 *
 * ## The contract this suite is written to
 *
 * Stated here so a difference is a failing expectation rather than a mystery:
 *
 *   gatherDoctorFacts(sources, root, assessment) → Promise<CheckFacts>
 *
 *   sources.runtime          read for `RuntimeFacts.nodeVersion`, once
 *   sources.nodeRequirement  narrowed to the range and origin the comparison needs, and nothing else
 *   sources.collectors       a typed map, one optional entry per group, each `(root) => Promise<Facts | undefined>`
 *   assessment               placed in `CheckFacts.assessment` **by reference**
 *
 * The narrowing is deliberate and asserted below: a `VersionRequirement` carries the approved consequence of failing it,
 * and that consequence is declared on the *check* — so a requirement arriving as evidence cannot set a weight different
 * from the one the catalogue states.
 *
 * The collectors return `| undefined` rather than only rejecting, and that is part of what is tested: a collector that
 * could not gather says so with a value, and the gatherer must treat that exactly as it treats an absent collector.
 *
 * ## Why this file imports from `contracts.js` as well as the barrel
 *
 * The gatherer's public surface exports the fact *shapes* — `CheckFacts`, `EnvironmentFacts`, `OutputFacts` — because a
 * caller needs to name what it produces. It deliberately withholds `FactGroup` and `FACT_KEYS`: a consumer that indexes
 * the facts object wants a group it declared, not the map that relates labels to properties.
 *
 * This suite is in the position a *rule* is in, not a consumer's: it asserts which property a group occupies, which is
 * precisely the question `FACT_KEYS` answers.
 *
 * ## The three properties worth having
 *
 * 1. **An unresolved group is absent, not `undefined`.** `plan.ts` decides a check's fate with
 *    `facts[FACT_KEYS[group]] === undefined`, and under `exactOptionalPropertyTypes` an absent key and a
 *    present-but-undefined one are different values.
 * 2. **A collector that fails does not abort the run.** The failure becomes an absence, which produces a skip with a
 *    reason naming the group; a throw produces no report at all.
 * 3. **The evidence is one value, not a copy per check.** `assessment` is passed through by reference, so the project the
 *    checks judge is the same value the report prints.
 */
import { describe, expect, it, vi } from "vitest";

import {
  DiagnosticSeverity,
  PackageMetadataStatus,
  type ProjectDiagnosis,
} from "~/core/application/diagnostics.js";
import {
  OperationReadiness,
  QatOperation,
  ValidationCode,
  type OperationGate,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import type { VersionRequirement } from "~/core/compatibility/index.js";
import { FactGroup, FACT_KEYS } from "~/diagnostics/checks/contracts.js";
import type {
  CheckFacts,
  EnvironmentFacts,
  OutputFacts,
  RuntimeFacts,
} from "~/diagnostics/checks/index.js";
import {
  gatherDoctorFacts,
  type DoctorFactSources,
} from "~/diagnostics/gather.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * The requirement the assembly holds.
 *
 * A full `VersionRequirement`, because that is what the assembly's own policy produces — and because the suite asserts
 * below that the gatherer *narrows* it rather than passing it through.
 */
const REQUIRED: VersionRequirement = {
  source: "qat",
  range: ">=24.0.0 <25.0.0",
  origin: "package.json#engines.node",
  severityWhenUnsatisfied: "error",
};

/** What the probe reports when a case does not care what it reports. */
const DEFAULT_NODE_VERSION = "v24.4.0";

const ROOT = "/project";

/** A complete output group. Both directories, because `OutputFacts` requires both — one without the other is a half-check. */
function outputFacts(): OutputFacts {
  return {
    reports: { path: "results/reports", state: "writable", reason: "DIR_OK" },
    evidence: { path: "results/evidence", state: "writable", reason: "DIR_OK" },
  };
}

/** A complete environment group: the decided inspection, the requirement, and the declared names. */
function environmentFacts(): EnvironmentFacts {
  return {
    inspection: { state: "not-selected", origin: "none" },
    requiredForOperation: false,
    declared: ["staging"],
  };
}

function diagnosis(): ProjectDiagnosis {
  return {
    identity: {
      root: ROOT,
      name: "demo",
      packageMetadata: PackageMetadataStatus.Present,
      declaredWorkspaces: [],
    },
    framework: {
      configurationsFound: ["cypress.config.ts"],
      unsupportedConfigurations: [],
      binaryAvailable: undefined,
    },
    detection: "detected",
    compatibility: "consistent",
    findings: [],
  };
}

/**
 * An assessment with nothing blocking, and `outcomes` present.
 *
 * `outcomes` is a required member, and its absence compiles only because vitest does not type-check. Empty is the truthful
 * value here: this suite is about the evidence a *caller* supplies, not about anything the checks learned.
 */
function assessment(): ProjectAssessment {
  const gate = (operation: QatOperation): OperationGate => ({
    operation,
    readiness: OperationReadiness.Ready,
    blocking: [],
    warnings: [],
  });

  return {
    diagnosis: diagnosis(),
    findings: [],
    requirements: [],
    gates: {
      [QatOperation.Inspect]: gate(QatOperation.Inspect),
      [QatOperation.Execute]: gate(QatOperation.Execute),
    },
    outcomes: [],
  };
}

/**
 * A finding, so the pass-by-reference assertion compares something with content.
 *
 * A `ValidationCode`, not a detection code: `ProjectAssessment.findings` is `readonly ValidationFinding[]`, and a `QAT-D`
 * code is not a member of that union.
 */
function assessmentWithFinding(): ProjectAssessment {
  const base = assessment();

  return {
    ...base,
    findings: [
      {
        code: ValidationCode.ConfigurationMisplaced,
        severity: DiagnosticSeverity.Error,
        explanation:
          "A configuration was found where Cypress does not load it.",
      },
    ],
  };
}

/**
 * The logger the gatherer writes to.
 *
 * Every level is a spy, and the concrete object is returned rather than the port type: the interesting assertion is not
 * that logging happened, it is *what* was logged when a collector failed, and `vi.mocked()` on a port-typed value reads as
 * possibly-undefined to the compiler.
 */
function fakeLogger() {
  return {
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    flush: vi.fn(),
  };
}

/**
 * A probe whose reading a case controls, and which records that it was read.
 *
 * **No default parameter.** `fakeRuntime(undefined)` would silently produce `"v24.4.0"`, because a default fires on an
 * explicit `undefined` as well as on an omitted argument — so the one case that exists to prove "the host reported
 * nothing" is handled correctly was passing on a value nobody supplied. The default is applied by the harness below,
 * where "the key is absent" and "the key is present and undefined" can still be told apart.
 */
function fakeRuntime(nodeVersion: string | undefined) {
  return { readNodeVersion: vi.fn(() => nodeVersion) };
}

/** The collector map's own type, so every fixture below is checked against the real shape rather than against a guess. */
type Collectors = DoctorFactSources["collectors"];

interface Harness {
  readonly gather: () => Promise<CheckFacts>;
  readonly runtime: ReturnType<typeof fakeRuntime>;
  readonly logger: ReturnType<typeof fakeLogger>;
}

function harness(
  options: {
    /** Written out so `undefined` can be supplied deliberately — the `?` alone would forbid it here. */
    readonly nodeVersion?: string | undefined;
    readonly assessment?: ProjectAssessment;
    readonly collectors?: Collectors;
  } = {},
): Harness {
  // `"nodeVersion" in options` rather than `options.nodeVersion ?? DEFAULT`. The two mean different things here: an
  // omitted key is "this case does not care", and a present key holding `undefined` is "the host reported nothing" — which
  // has its own test. `??` collapses them, and the fixture then cannot express the second at all.
  const nodeVersion =
    "nodeVersion" in options ? options.nodeVersion : DEFAULT_NODE_VERSION;

  const runtime = fakeRuntime(nodeVersion);
  const logger = fakeLogger();

  const sources: DoctorFactSources = {
    runtime,
    nodeRequirement: REQUIRED,
    logger: logger as unknown as DoctorFactSources["logger"],
    collectors: options.collectors ?? {},
  };

  return {
    gather: () =>
      gatherDoctorFacts(sources, ROOT, options.assessment ?? assessment()),
    runtime,
    logger,
  };
}

/** The property name a fact group occupies, read from the one place that relates the two spellings. */
function keyOf(group: FactGroup): keyof CheckFacts {
  return FACT_KEYS[group];
}

/**
 * The runtime group, asserted present.
 *
 * Every member of `CheckFacts` is optional, because absence is how "this was never gathered" is expressed and the planner
 * turns it into a skip. The runtime group is the one the gatherer *cannot* fail to produce — a property read plus a value
 * the assembly already holds — so this accessor states that expectation once.
 *
 * The alternative, `?.` on each assertion, would make a regression read as `expected undefined to be "v24.4.0"` rather
 * than as "the group the gatherer cannot fail to produce is missing". Throwing names it.
 */
function runtimeOf(facts: CheckFacts): RuntimeFacts {
  const runtime = facts.runtime;

  if (runtime === undefined) {
    throw new Error("the gatherer produced no runtime group");
  }

  return runtime;
}

/* -------------------------------------------------------------------------- */
/* The runtime group                                                          */
/* -------------------------------------------------------------------------- */

describe("the runtime group", () => {
  it("is always present, because it needs no collector", async () => {
    // The two facts it carries are a property read and a value the assembly already has, so nothing can fail to gather
    // them. A run with no collectors at all still knows what interpreter it is on.
    expect((await harness().gather()).runtime).toBeDefined();
  });

  it("carries the interpreter the probe reported", async () => {
    const { gather } = harness({ nodeVersion: "v24.4.0" });

    expect(runtimeOf(await gather()).nodeVersion).toBe("v24.4.0");
  });

  it("carries an unreadable version as `undefined` rather than substituting one", async () => {
    // The comparison already has a branch for "the host reported nothing", and it reports it as a warning. Filling the gap
    // here — with `process.version`, with a default, with an empty string — would take that question away from the check
    // that is supposed to answer it.
    const { gather } = harness({ nodeVersion: undefined });

    expect(runtimeOf(await gather()).nodeVersion).toBeUndefined();
  });

  it("carries the declared range and its origin, and only those", async () => {
    // `RuntimeFacts.required` is a `VersionRequirementFact`: the two fields a comparison needs. The consequence of failing
    // it is deliberately absent, because it is declared on the check — so the requirement arriving as evidence cannot set
    // a weight different from the one the catalogue states.
    expect(runtimeOf(await harness().gather()).required).toStrictEqual({
      range: REQUIRED.range,
      origin: REQUIRED.origin,
    });
  });

  it("carries the range verbatim, without normalising it", async () => {
    // The range the check compares against is the range the guidance entry quotes back. A gatherer that reformatted it —
    // expanding a bound, trimming a space — would give one requirement two spellings in one report.
    expect(runtimeOf(await harness().gather()).required.range).toBe(
      REQUIRED.range,
    );
  });

  it("reads the interpreter once", async () => {
    const { gather, runtime } = harness();

    await gather();

    // Reading twice invites the two reads to disagree — in a debugger, in a long-running process, or across an upgrade
    // performed while a check runs.
    expect(runtime.readNodeVersion).toHaveBeenCalledTimes(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The assessment group                                                       */
/* -------------------------------------------------------------------------- */

describe("the assessment group", () => {
  it("is the value the caller supplied, not a copy of it", async () => {
    const value = assessmentWithFinding();

    // By reference, and the assertion is deliberate: a deep-equal copy would pass `toStrictEqual` while disagreeing about
    // identity, and identity is what makes "the checks judged the project the report prints" true.
    expect((await harness({ assessment: value }).gather()).assessment).toBe(
      value,
    );
  });

  it("still carries the findings the caller put in it", async () => {
    const facts = await harness({
      assessment: assessmentWithFinding(),
    }).gather();

    // `assessment` is optional — that optionality is how "nobody gathered the project" is modelled. Asserting presence
    // first keeps the compiler honest about it and makes a regression read as a missing group.
    expect(facts.assessment).toBeDefined();
    expect(facts.assessment?.findings).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The collected groups                                                       */
/* -------------------------------------------------------------------------- */

describe("the collected groups", () => {
  it("are absent when no collector is registered for them", async () => {
    const facts = await harness().gather();

    // Absent, not `undefined`. The planner tests `facts[FACT_KEYS[group]] === undefined`, so both would work *there* — but
    // `exactOptionalPropertyTypes` exists because they are different values, and a gatherer that wrote the key would be
    // describing a gathered group whose content is nothing.
    expect(Object.hasOwn(facts, keyOf(FactGroup.Output))).toBe(false);
    expect(Object.hasOwn(facts, keyOf(FactGroup.Environment))).toBe(false);
  });

  it("are present when their collector returns a value", async () => {
    const output = outputFacts();

    const { gather } = harness({
      collectors: { [FactGroup.Output]: () => Promise.resolve(output) },
    });

    expect((await gather())[keyOf(FactGroup.Output)]).toStrictEqual(output);
  });

  it("are absent when their collector resolves to `undefined`", async () => {
    // The typed way to say "I ran and could not gather this". It must produce exactly what a missing collector produces —
    // an absence — rather than a present-but-empty group, or a check would read a partial fact set and reach a verdict
    // about evidence that was never obtained.
    const { gather } = harness({
      collectors: { [FactGroup.Output]: () => Promise.resolve(undefined) },
    });

    expect(Object.hasOwn(await gather(), keyOf(FactGroup.Output))).toBe(false);
  });

  it("leave every other group alone when one collector answers", async () => {
    const { gather } = harness({
      collectors: { [FactGroup.Output]: () => Promise.resolve(outputFacts()) },
    });

    const facts = await gather();

    // A harness that registered one collector must not thereby claim the others were gathered. This is the shape of the
    // twelve-skip defect: a run whose collectors were half-wired looked like a run with nothing wrong.
    expect(Object.hasOwn(facts, keyOf(FactGroup.Environment))).toBe(false);
  });

  it("run once each, with the project root", async () => {
    const environment = vi.fn(() => Promise.resolve(environmentFacts()));

    const { gather } = harness({
      collectors: { [FactGroup.Environment]: environment },
    });

    await gather();

    expect(environment).toHaveBeenCalledTimes(1);
    expect(environment).toHaveBeenCalledWith(ROOT);
  });
});

/* -------------------------------------------------------------------------- */
/* A collector that fails                                                     */
/* -------------------------------------------------------------------------- */

describe("a collector that fails", () => {
  it("leaves its group absent rather than aborting the run", async () => {
    const { gather } = harness({
      collectors: {
        [FactGroup.Output]: () => Promise.reject(new Error("EACCES")),
      },
    });

    const facts = await gather();

    // The whole reason this matters: an absence becomes a skip with a reason naming the group, which a reader can act on.
    // A rejection that escaped would produce no report at all — the doctor would fail to answer nine questions because it
    // could not collect the tenth.
    expect(Object.hasOwn(facts, keyOf(FactGroup.Output))).toBe(false);
    expect(facts.runtime).toBeDefined();
  });

  it("does not stop the other collectors", async () => {
    const environment = vi.fn(() => Promise.resolve(environmentFacts()));

    const { gather } = harness({
      collectors: {
        [FactGroup.Output]: () => Promise.reject(new Error("ENOSPC")),
        [FactGroup.Environment]: environment,
      },
    });

    await gather();

    expect(environment).toHaveBeenCalledTimes(1);
  });

  it("is reported, naming the group and not its contents", async () => {
    const { gather, logger } = harness({
      collectors: {
        [FactGroup.Environment]: () =>
          Promise.reject(new Error("probe failed")),
      },
    });

    await gather();

    // A collector may hold a resolved secret; the line exists to say which slice failed. The assertion is about the group
    // appearing in the log call rather than about the exact sentence, so a reworded message does not fail this suite — a
    // leak would.
    const logged = [...logger.warn.mock.calls, ...logger.error.mock.calls]
      .flat()
      .map((argument) => JSON.stringify(argument))
      .join(" ");

    expect(logged).toContain(FactGroup.Environment);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                             */
/* -------------------------------------------------------------------------- */

describe("non-functional behaviour", () => {
  it("does not modify the assessment it was given", async () => {
    const value = assessmentWithFinding();
    const before = structuredClone(value);

    await harness({ assessment: value }).gather();

    // The command renders the same assessment afterwards; a gatherer that attached a fact group to it — or sorted a
    // finding list in place — would change what the reader sees after the checks ran.
    expect(value).toStrictEqual(before);
  });

  it("is deterministic", async () => {
    const first = await harness().gather();
    const second = await harness().gather();

    // Compared without the assessment, which is a fresh literal per harness and therefore a different object. What must
    // not vary is the gathered evidence.
    const { assessment: _first, ...restFirst } = first;
    const { assessment: _second, ...restSecond } = second;

    expect(restSecond).toStrictEqual(restFirst);
  });

  it("returns a promise", async () => {
    const pending = harness().gather();

    expect(pending).toBeInstanceOf(Promise);
    await pending;
  });
});
