/**
 * Choosing between candidates.
 *
 * The rule under test is one sentence — nearest wins, and losing candidates are explained rather than
 * discarded — but the interesting part is *when* that choice stops being a choice. These cases separate three
 * situations that look alike from the outside:
 *
 *  - several copies that agree, which is noise in the tree and not a problem;
 *  - several copies that disagree, where nearest-wins still produces a defensible answer and says so;
 *  - several copies that disagree in the one way that changes behaviour, where picking the nearest would run a
 *    version the project did not ask for while a satisfying copy sits further up.
 */
import { dirname, join, parse } from "node:path";

import { describe, expect, it } from "vitest";

import {
  describeCandidate,
  selectCandidate,
  type CypressCandidateSource,
  type CypressPackageCandidate,
  type DeclaredRange,
} from "../../../../src/project/cypress-resolution/index.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const ROOT = join(parse(process.cwd()).root, "fixtures");
const PROJECT = join(ROOT, "workspace", "packages", "app");
const DIRECT_ROOT = join(PROJECT, "node_modules", "cypress");
const HOSTED_ROOT = join(
  ROOT,
  "workspace",
  "packages",
  "node_modules",
  "cypress",
);
const WORKSPACE_ROOT = join(ROOT, "workspace", "node_modules", "cypress");

const DECLARED: DeclaredRange = { range: "^14.0.0", field: "devDependencies" };

/** A candidate as discovery would record one, with the source derived from which directory it came from. */
function candidate(input: {
  readonly version: string | null;
  readonly source?: CypressCandidateSource;
  readonly packageRoot?: string;
  readonly satisfiesDeclaredRange?: boolean | null;
}): CypressPackageCandidate {
  const packageRoot = input.packageRoot ?? DIRECT_ROOT;

  return Object.freeze({
    packageRoot,
    manifestPath: join(packageRoot, "package.json"),
    version: input.version,
    source: input.source ?? "direct",
    moduleDirectory: dirname(packageRoot),
    satisfiesDeclaredRange: input.satisfiesDeclaredRange ?? null,
    binEntry: null,
  });
}

const codesOf = (diagnostics: readonly { readonly code: string }[]) =>
  diagnostics.map((diagnostic) => diagnostic.code);

/* -------------------------------------------------------------------------- */
/* describeCandidate                                                          */
/* -------------------------------------------------------------------------- */

describe("describeCandidate", () => {
  it("names the path, the version and the source", () => {
    // Three facts, because two installations can differ in any one of them and a reader has to tell them apart
    // without opening a terminal.
    expect(
      describeCandidate(candidate({ version: "13.15.0", source: "direct" })),
    ).toBe(`${DIRECT_ROOT} (13.15.0, direct)`);
  });

  it('says "version unknown" rather than printing nothing', () => {
    // A package whose version could not be read is still a candidate, and a bare `()` in a diagnostic reads like a
    // formatting bug rather than a fact.
    expect(
      describeCandidate(
        candidate({
          version: null,
          source: "hoisted",
          packageRoot: HOSTED_ROOT,
        }),
      ),
    ).toBe(`${HOSTED_ROOT} (version unknown, hoisted)`);
  });
});

/* -------------------------------------------------------------------------- */
/* Nothing to choose                                                          */
/* -------------------------------------------------------------------------- */

describe("selectCandidate — nothing to choose", () => {
  it("selects nothing when given nothing", () => {
    expect(selectCandidate([], DECLARED)).toStrictEqual({
      selected: null,
      diagnostics: [],
    });
  });

  it("is silent when the only candidate satisfies the declared range", () => {
    const only = candidate({ version: "14.2.0", satisfiesDeclaredRange: true });

    expect(selectCandidate([only], DECLARED)).toStrictEqual({
      selected: only,
      diagnostics: [],
    });
  });

  it("reports drift when the only candidate does not satisfy the range", () => {
    const only = candidate({
      version: "13.0.0",
      satisfiesDeclaredRange: false,
    });
    const { diagnostics } = selectCandidate([only], DECLARED);

    expect(codesOf(diagnostics)).toStrictEqual([
      "CYPRESS_DECLARED_RANGE_UNSATISFIED",
    ]);
    // Blocking: the project asked for something this install cannot provide, and no alternative exists.
    expect(diagnostics[0]).toMatchObject({
      severity: "blocking",
      evidence: [describeCandidate(only)],
    });
  });

  it("warns when the project declares nothing at all", () => {
    const only = candidate({
      version: "13.15.0",
      satisfiesDeclaredRange: null,
    });
    const { selected, diagnostics } = selectCandidate([only], null);

    expect(selected).toBe(only);
    expect(codesOf(diagnostics)).toStrictEqual([
      "CYPRESS_INSTALLED_NOT_DECLARED",
    ]);
    // A warning, not a blocker: the project runs on this machine today, and the next clean install is the risk.
    expect(diagnostics[0]?.severity).toBe("warning");
  });
});

/* -------------------------------------------------------------------------- */
/* Nearest wins                                                               */
/* -------------------------------------------------------------------------- */

describe("selectCandidate — nearest wins", () => {
  it("selects the first candidate and keeps the order it was given", () => {
    const nearest = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: true,
    });
    const hosted = candidate({
      version: "13.1.0",
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: false,
    });

    const { selected } = selectCandidate([nearest, hosted], DECLARED);

    // Identity, not equality: re-sorting or re-building the winner would make the selection a second decision
    // rather than a reading of the order discovery produced.
    expect(selected).toBe(nearest);
  });

  it("warns about several copies without blocking when the nearest already satisfies the range", () => {
    const nearest = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: true,
    });
    const hosted = candidate({
      version: "13.1.0",
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: false,
    });

    const { diagnostics } = selectCandidate([nearest, hosted], DECLARED);

    expect(codesOf(diagnostics)).toStrictEqual([
      "CYPRESS_AMBIGUOUS_INSTALLATION",
    ]);
    expect(diagnostics[0]?.severity).toBe("warning");
    // Every candidate appears, so the reader can see which copy won and which did not.
    expect(diagnostics[0]?.evidence).toStrictEqual([
      describeCandidate(nearest),
      describeCandidate(hosted),
    ]);
  });

  it("does not call two copies of one version ambiguous", () => {
    // The same package hoisted and installed locally is a redundant tree, not a choice. Warning about it would
    // make the diagnostic fire on installs that are merely untidy.
    const direct = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: true,
    });
    const hosted = candidate({
      version: "14.2.0",
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: true,
    });

    expect(
      selectCandidate([direct, hosted], DECLARED).diagnostics,
    ).toStrictEqual([]);
  });

  it("does not count an unreadable version as a second version", () => {
    // `null` is the absence of information, not a version that disagrees. Counting it would report ambiguity
    // between a package and a package whose manifest could not be read.
    const direct = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: true,
    });
    const broken = candidate({
      version: null,
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: null,
    });

    expect(
      selectCandidate([direct, broken], DECLARED).diagnostics,
    ).toStrictEqual([]);
  });

  it("reports both an ambiguity and an undeclared install when nothing is declared", () => {
    // Two independent facts, both true: the project pins nothing, and two different versions are reachable. One
    // finding would have to drop one of them.
    const direct = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: null,
    });
    const hosted = candidate({
      version: "13.1.0",
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: null,
    });

    expect(
      codesOf(selectCandidate([direct, hosted], null).diagnostics),
    ).toStrictEqual([
      "CYPRESS_AMBIGUOUS_INSTALLATION",
      "CYPRESS_INSTALLED_NOT_DECLARED",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* When the choice stops being a choice                                       */
/* -------------------------------------------------------------------------- */

describe("selectCandidate — ambiguity that changes behaviour", () => {
  it("blocks when the nearest copy cannot satisfy the range but a further copy can", () => {
    // The only case where nearest-wins is not merely untidy: the project asked for 14, the member has 13, and the
    // workspace has 14. Running the nearest copy would ignore what was asked for.
    const nearest = candidate({
      version: "13.1.0",
      satisfiesDeclaredRange: false,
    });
    const satisfying = candidate({
      version: "14.2.0",
      source: "workspace",
      packageRoot: WORKSPACE_ROOT,
      satisfiesDeclaredRange: true,
    });

    const { selected, diagnostics } = selectCandidate(
      [nearest, satisfying],
      DECLARED,
    );

    expect(selected).toBe(nearest);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]).toMatchObject({
      code: "CYPRESS_AMBIGUOUS_INSTALLATION",
      severity: "blocking",
      evidence: [describeCandidate(nearest), describeCandidate(satisfying)],
    });
  });

  it("does not also report plain drift when a satisfying alternative exists", () => {
    // The ambiguity message already names both paths and both versions. A second, weaker finding about the same
    // range would be one problem reported twice, and the weaker one would be read first.
    const nearest = candidate({
      version: "13.1.0",
      satisfiesDeclaredRange: false,
    });
    const satisfying = candidate({
      version: "14.2.0",
      source: "hoisted",
      packageRoot: HOSTED_ROOT,
      satisfiesDeclaredRange: true,
    });

    expect(
      codesOf(selectCandidate([nearest, satisfying], DECLARED).diagnostics),
    ).toStrictEqual(["CYPRESS_AMBIGUOUS_INSTALLATION"]);
  });

  it("stays a warning when the nearest copy satisfies the range and a further one does not", () => {
    // The mirror image, and deliberately not symmetric in severity: the version that will run is the one the
    // project asked for, so the stray copy is untidiness rather than a decision gone wrong.
    const nearest = candidate({
      version: "14.2.0",
      satisfiesDeclaredRange: true,
    });
    const stray = candidate({
      version: "13.1.0",
      source: "workspace",
      packageRoot: WORKSPACE_ROOT,
      satisfiesDeclaredRange: false,
    });

    const { diagnostics } = selectCandidate([nearest, stray], DECLARED);

    expect(diagnostics[0]?.severity).toBe("warning");
  });
});

/* -------------------------------------------------------------------------- */
/* Contract and cost                                                          */
/* -------------------------------------------------------------------------- */

describe("selectCandidate — contract", () => {
  it("returns frozen diagnostics and leaves the input list untouched", () => {
    const candidates = Object.freeze([
      candidate({ version: "13.1.0", satisfiesDeclaredRange: false }),
      candidate({
        version: "14.2.0",
        source: "hoisted",
        packageRoot: HOSTED_ROOT,
        satisfiesDeclaredRange: true,
      }),
    ]);

    const { diagnostics } = selectCandidate(candidates, DECLARED);

    expect(Object.isFrozen(diagnostics)).toBe(true);
    expect(Object.isFrozen(diagnostics[0])).toBe(true);
    expect(Object.isFrozen(diagnostics[0]?.evidence)).toBe(true);
    // Selection reads the order it was given; re-sorting the caller's list would make discovery's order
    // meaningless and the "nearest" claim untestable.
    expect(candidates.map((entry) => entry.version)).toStrictEqual([
      "13.1.0",
      "14.2.0",
    ]);
  });

  it("is deterministic", () => {
    const candidates = [
      candidate({ version: "13.1.0", satisfiesDeclaredRange: false }),
      candidate({
        version: "14.2.0",
        source: "hoisted",
        packageRoot: HOSTED_ROOT,
        satisfiesDeclaredRange: true,
      }),
    ];

    expect(selectCandidate(candidates, DECLARED)).toStrictEqual(
      selectCandidate(candidates, DECLARED),
    );
  });

  it("needs no filesystem, host or clock", () => {
    // Purity is the property that makes this rule cheap to test and impossible to disagree with a reading of the
    // tree: it decides from values it was handed, and from nothing else.
    expect(selectCandidate([candidate({ version: null })], null)).toMatchObject(
      {
        selected: expect.objectContaining({ version: null }),
      },
    );
  });
});
