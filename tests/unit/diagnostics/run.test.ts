/**
 * The catalogue, run against evidence a test constructs.
 *
 * No filesystem anywhere. Every fact is a literal, which is what lets the skipped cases be arranged at all — on disk
 * they need a failure in another layer, which is a slow and indirect way to test a rule that is one `if`.
 *
 * ## The scenario inventory is enforced, not described
 *
 * `CASES` is keyed by the identifiers the catalogue declares. The first case asserts the two sets are equal, so a
 * scenario declared without a fixture fails here, and a fixture for a scenario nobody declared fails too. That is the
 * traceability KPI made mechanical: the register cannot claim a case that does not exist.
 *
 * ## Fact groups are built by factories, never by literals in a spread
 *
 * `runtimeFacts` and `managerFacts` exist because a spread that replaces a whole group silently drops members the type
 * requires: `{ ...facts, runtime: { nodeVersion } }` compiled, and then the comparison read `required.range` from
 * `undefined`. A spread's result is never checked field-by-field, so nothing catches it — a factory is where the
 * required members live, and an override can replace them but never omit them.
 *
 * The configuration group has the same property for a different reason: its two members were decided from one capture of
 * one file, so `decided()` takes both. A fixture that supplied only the location would compile into a validity verdict
 * nobody made.
 *
 * ## The environment group is a verdict read twice, and the group is not the selection
 *
 * `EnvironmentFacts` carries the *decided inspection* — one resolution of one profile — plus the two things a
 * classification needs and the inspection cannot know: whether the operation requires an environment at all, and which
 * profiles exist. There is deliberately no `selected` member: the inspection carries the selection *and* its origin,
 * so a second copy could only disagree with it.
 *
 * Two checks read that one group, and the second declares the first as its precondition. That is why every ENV-001 case
 * below uses a `profile-valid` inspection: if the profile check failed, the runner would skip the variables check and
 * the case would assert a skip rather than the presence verdict it is named for.
 *
 * ## The configuration group is a state machine, and the discriminant matters
 *
 * `CheckFacts.configuration` is a `ConfigInspection` — six `state` values — not the loader's `kind`-keyed outcome.
 * That distinction is load-bearing at runtime as well as in the type system: the rule switches on `inspection.state`,
 * so a fixture carrying `kind` instead matches no case, falls through, and makes `evaluate` return `undefined`. The
 * runner then reports `Cannot read properties of undefined` from inside itself, which names the runner rather than the
 * fixture. Every fixture below therefore carries `state`, and the fixtures are named for the state they produce.
 */
import { describe, expect, it } from "vitest";

import type { EnvironmentInspection } from "~/config/environment/index.js";
import type { ConfigInspection } from "~/config/index.js";
import {
  CheckId,
  CheckSeverity,
  CheckSkipReason,
  CheckStatus,
  HealthCode,
  failedChecks,
  isBlocked,
  outcomeOf,
} from "~/core/application/checks.js";
import type { CheckOutcome } from "~/core/application/checks.js";
import {
  DetectionStatus,
  DiagnosticCode,
  DiagnosticSeverity,
  PackageMetadataStatus,
  type DiagnosticFinding,
} from "~/core/application/diagnostics.js";
import {
  OperationReadiness,
  QatOperation,
  ValidationCode,
  type OperationGate,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import {
  CHECKS,
  runChecks,
  type CheckFacts,
  type CypressConfigurationFacts,
  type EnvironmentFacts,
  type OutputFacts,
  type PackageManagerFacts,
  type RuntimeFacts,
} from "~/diagnostics/checks/index.js";
import type {
  ConfigDiscovery,
  ConfigValidation,
  ConfigValidationGapCause,
} from "~/project/cypress-config/index.js";

type AnyCode = DiagnosticCode | ValidationCode;

const CONFIG_PATH = "/project/qat.config.json";

/** The Cypress configuration file the doctor is reporting on. */
const CONFIG_FILE = "cypress.config.ts";

/** A finding as an assessment's gate would hold it. */
function problem(
  code: AnyCode,
  severity: DiagnosticSeverity = DiagnosticSeverity.Error,
): DiagnosticFinding<AnyCode> {
  return {
    code,
    severity,
    explanation: `${code} applies.`,
    remediation: "Correct it.",
  };
}

/**
 * What an outcome says, as one string.
 *
 * So a case asserts the status and the code in **one** comparison. A test that checks the code inside an `if` asserts
 * nothing on the branch it skips, and `failed` without its code is a weaker claim than the case intends.
 */
function fingerprint(outcome: CheckOutcome | undefined): string {
  if (outcome === undefined) return "not reported";

  if (
    outcome.status === CheckStatus.Passed ||
    outcome.status === CheckStatus.Skipped
  )
    return outcome.status;

  return `${outcome.status} ${outcome.finding.code}`;
}

/** The same string the outcome should produce, so the two can be compared directly. */
function expected(status: CheckStatus, code: string | undefined): string {
  if (status === CheckStatus.Passed || status === CheckStatus.Skipped)
    return status;

  return `${status} ${code ?? "(no code stated)"}`;
}

interface AssessmentSpec {
  readonly detection?: DetectionStatus;
  readonly packageMetadata?: PackageMetadataStatus;
  readonly blocking?: readonly DiagnosticFinding<AnyCode>[];
  readonly warnings?: readonly DiagnosticFinding<AnyCode>[];
}

/**
 * An assessment built from a value.
 *
 * Deliberately not a mock of the validation layer: the checks read five fields and two gate lists, and a literal that
 * spells those out is a better specification of what a check depends on than a stub that hides them.
 *
 * `outcomes` is present and empty on purpose. It is a required member of the assessment, and these fixtures model the
 * *gates* a check reads rather than the evidence behind them — the dimension that matters here is "does the check read
 * `gates[operation].blocking` and `gates[operation].warnings`", which an empty outcome list states plainly. A check that
 * inspected outcomes instead of gates would find none of them and report the wrong status, which the scenario assertions
 * below catch as a wrong verdict rather than as a missing field.
 */
function assessment(spec: AssessmentSpec = {}): ProjectAssessment {
  const blocking = spec.blocking ?? [];
  const warnings = spec.warnings ?? [];
  const detection = spec.detection ?? DetectionStatus.Detected;
  const packageMetadata = spec.packageMetadata ?? PackageMetadataStatus.Present;

  const gated =
    blocking.length > 0
      ? OperationReadiness.Blocked
      : warnings.length > 0
        ? OperationReadiness.ReadyWithWarnings
        : OperationReadiness.Ready;

  const gate = (operation: QatOperation): OperationGate => ({
    operation,
    // Inspection is never blocked: reporting the blockers is what it is for. Its readiness copies the execute verdict
    // unless that verdict is `blocked`, in which case an inspection is merely something to report.
    readiness:
      gated === OperationReadiness.Blocked && operation === QatOperation.Inspect
        ? OperationReadiness.ReadyWithWarnings
        : gated,
    blocking,
    warnings,
  });

  return {
    diagnosis: {
      identity: {
        root: "/project",
        name: "demo",
        packageMetadata,
        declaredWorkspaces: [],
      },
      framework: {
        declaration: { section: "devDependencies", range: "^13.15.0" },
        configurationsFound: ["cypress.config.ts"],
        unsupportedConfigurations: [],
        binaryAvailable: undefined,
      },
      detection,
      compatibility: "consistent",
      findings: [],
    },
    findings: [],
    requirements: [],
    gates: {
      [QatOperation.Inspect]: gate(QatOperation.Inspect),
      [QatOperation.Execute]: gate(QatOperation.Execute),
    },
    outcomes: [],
  };
}

/* ─────────────────────────────────────────────────────────────────────────────
 * QAT configuration verdicts
 *
 * One constant per state the inspection can report. The discriminant is `state`; there is no `kind`, and a fixture that
 * grew one would be silently unmatched by the rule rather than rejected here.
 * ───────────────────────────────────────────────────────────────────────────── */

/** No file at the project root. A supported state: the documented defaults apply. */
const ABSENT: ConfigInspection = { state: "missing", searchedAt: CONFIG_PATH };

/** Parsed, version-checked, valid and resolved. */
const LOADED: ConfigInspection = {
  state: "valid",
  path: CONFIG_PATH,
  version: 1,
  config: { reports: "results/reports", evidence: "results/evidence" },
};

const CONFIG_UNREADABLE: ConfigInspection = {
  state: "inaccessible",
  path: CONFIG_PATH,
  code: "EACCES",
};

const CONFIG_TOO_LARGE: ConfigInspection = {
  state: "inaccessible",
  path: CONFIG_PATH,
  code: "TOO_LARGE",
};

const CONFIG_MALFORMED: ConfigInspection = {
  state: "malformed",
  path: CONFIG_PATH,
  line: 4,
  column: 1,
};

const CONFIG_VERSION_UNSUPPORTED: ConfigInspection = {
  state: "version-unsupported",
  path: CONFIG_PATH,
  declared: 7,
  supported: [1],
};

/**
 * Four schema failures, differing only in which field was rejected.
 *
 * Four fixtures rather than one, because the *field* decides the code: the rule picks the primary reason from the issue
 * paths, so a fixture naming a different field would assert a different code without changing its own name.
 */
const CONFIG_VERSION_INVALID: ConfigInspection = {
  state: "schema-invalid",
  path: CONFIG_PATH,
  version: -1,
  issues: [
    { path: ["schemaVersion"], code: "invalid_type", message: "Required" },
  ],
};

const CONFIG_FIELD_REJECTED: ConfigInspection = {
  state: "schema-invalid",
  path: CONFIG_PATH,
  version: 1,
  issues: [
    {
      path: ["environments"],
      code: "unrecognized_keys",
      message: "Unrecognised key.",
    },
  ],
};

const CONFIG_OUTPUT_REJECTED: ConfigInspection = {
  state: "schema-invalid",
  path: CONFIG_PATH,
  version: 1,
  issues: [
    {
      path: ["output", "reports"],
      code: "custom",
      message: "Must be relative to the project root.",
    },
  ],
};

const CONFIG_FRAMEWORK_REJECTED: ConfigInspection = {
  state: "schema-invalid",
  path: CONFIG_PATH,
  version: 1,
  issues: [
    {
      path: ["framework"],
      code: "invalid_enum_value",
      message: "Unsupported framework.",
    },
  ],
};

/**
 * The range this build declares, as a fixture.
 *
 * Shared by every runtime case, so a scenario varies exactly one thing. Both bounds are complete
 * `MAJOR.MINOR.PATCH` tuples, and that is a requirement rather than a preference: the range grammar refuses partial
 * versions instead of completing them, so a fixture written `>=24.0.0 <25` is an *unreadable* policy and every runtime
 * case would report indeterminate without ever comparing a version.
 */
const DECLARED = {
  range: ">=24.0.0 <25.0.0",
  origin: "package.json#engines.node",
} as const;

/**
 * Runtime evidence with the requirement always present.
 *
 * A constructor rather than object literals, because `required` is the field whose omission produced
 * `Cannot read properties of undefined (reading 'range')` from inside the comparison: each case replaced the whole
 * `runtime` group in a spread and silently dropped it, and nothing caught it because a spread's result is never
 * checked field-by-field against the type it satisfies.
 */
function runtimeFacts(overrides: Partial<RuntimeFacts> = {}): RuntimeFacts {
  return { nodeVersion: "v24.4.0", required: DECLARED, ...overrides };
}

/**
 * Package-manager evidence, in the shape the catalogue reads.
 *
 * The group is a discriminated selection plus three independent facts, so a literal is easy to write incompletely and
 * the compiler's complaint arrives three errors down from the fixture that caused it. The factory makes the healthy
 * default explicit and lets a case vary exactly one rung.
 */
function managerFacts(
  overrides: Partial<PackageManagerFacts> = {},
): PackageManagerFacts {
  return {
    selection: { status: "identified", name: "npm", declared: true },
    lockfiles: ["package-lock.json"],
    executable: { resolved: true },
    installState: "installed",
    ...overrides,
  };
}

/* ─────────────────────────────────────────────────────────────────────────────
 * Environment verdicts
 *
 * The inspection is a closed union, so each fixture names the state it produces. `selectedEnvironment` covers the two
 * states a *healthy* profile can be in — valid, with its references examined — and the rest are one-off literals.
 *
 * The provenance of every fixture is `configuration-default`, which is the ordinary case: a project that declared a
 * `defaultEnvironment` and did not pass `--env`. The two cases that need a different origin say so, because the origin
 * is what distinguishes "a person asked for a profile that is not there" from "the file points at one that is not
 * there".
 * ───────────────────────────────────────────────────────────────────────────── */

/** The `profile-valid` member, and the two arrays every reference fixture is shaped from. */
type ProfileValid = Extract<EnvironmentInspection, { state: "profile-valid" }>;
type VariableFact = ProfileValid["variables"][number];
type PathFact = ProfileValid["paths"][number];

/** A usable profile, with the references a case wants examined. */
function selectedEnvironment(
  variables: readonly VariableFact[] = [],
  paths: readonly PathFact[] = [
    { reason: "ENV_PATH_RESOLVED", field: "fixtures.directory" },
  ],
): EnvironmentFacts {
  return {
    inspection: {
      state: "profile-valid",
      origin: "configuration-default",
      name: "staging",
      variables,
      paths,
    },
    // A doctor run describes the project; it is not about to execute anything, so an environment is not *required*.
    requiredForOperation: false,
    declared: ["staging"],
  };
}

/** Nothing was supplied anywhere. A supported state, and the commonest project shape in the ecosystem. */
const NO_SELECTION: EnvironmentFacts = {
  inspection: { state: "not-selected", origin: "none" },
  requiredForOperation: false,
  declared: ["staging"],
};

/** Something was supplied and it is unusable as written. */
const UNUSABLE_SELECTION: EnvironmentFacts = {
  inspection: { state: "selection-invalid", origin: "explicit-cli", raw: "" },
  requiredForOperation: false,
  declared: ["staging"],
};

/** A person asked for a profile no file declares. */
const UNKNOWN_PROFILE: EnvironmentFacts = {
  inspection: {
    state: "profile-not-found",
    origin: "explicit-cli",
    name: "production",
    available: ["staging"],
  },
  requiredForOperation: false,
  declared: ["staging"],
};

/** The file's own default points at a profile no file declares — a different owner, and a different code. */
const DANGLING_DEFAULT: EnvironmentFacts = {
  inspection: {
    state: "profile-not-found",
    origin: "configuration-default",
    name: "staging",
    available: ["development"],
  },
  requiredForOperation: false,
  declared: ["development"],
};

/** Declared, and the schema rejected it. Field paths only; a rejected base URL can carry credentials. */
const INVALID_PROFILE: EnvironmentFacts = {
  inspection: {
    state: "profile-invalid",
    origin: "configuration-default",
    name: "staging",
    issues: [
      {
        path: "baseUrl",
        code: "invalid_string",
        expected: "an absolute URL",
      },
    ],
  },
  requiredForOperation: false,
  declared: ["staging"],
};

/* ─────────────────────────────────────────────────────────────────────────────
 * Cypress configuration verdicts
 *
 * One constant per reason the location and validation verdicts can carry, named after the scenario that uses it. A
 * fixture is then a fact set plus one of these, which is the same shape the doc's traceability table has.
 * ───────────────────────────────────────────────────────────────────────────── */

/** Exactly one supported configuration, and it is a regular readable file. */
const LOCATED: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_FOUND",
  outcome: "pass",
  file: CONFIG_FILE,
  format: "executable",
  sizeBytes: 512,
};

const MISSING: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_MISSING",
  outcome: "fail",
  context: "cypress-evidenced",
};

const AMBIGUOUS: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_AMBIGUOUS",
  outcome: "fail",
  files: ["cypress.config.js", CONFIG_FILE],
};

const UNSUPPORTED_NAME: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_UNSUPPORTED_NAME",
  outcome: "fail",
  files: ["cypress.config.yaml"],
};

const MISPLACED: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_MISPLACED",
  outcome: "warning",
  // An array, like every other multi-file reason. A project mid-migration can hold more than one stale copy, and the
  // singular form would have to change the day it does.
  files: [`cypress/${CONFIG_FILE}`],
};

const PATH_OCCUPIED: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_PATH_OCCUPIED",
  outcome: "fail",
  paths: [CONFIG_FILE],
};

const NOT_A_FILE: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_NOT_A_FILE",
  outcome: "fail",
  file: CONFIG_FILE,
};

const OUTSIDE_PROJECT: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_OUTSIDE_PROJECT",
  outcome: "fail",
  file: CONFIG_FILE,
  resolvedPath: "/shared/cypress.config.ts",
  projectRoot: "/project",
};

const UNREADABLE: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_UNREADABLE",
  outcome: "fail",
  file: CONFIG_FILE,
  cause: "permissions",
};

const EMPTY: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_EMPTY",
  outcome: "fail",
  file: CONFIG_FILE,
};

const LEGACY: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_LEGACY_FORMAT",
  outcome: "warning",
  file: "cypress.json",
  sizeBytes: 120,
};

const NOT_INSPECTED: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_NOT_INSPECTED",
  outcome: "indeterminate",
  file: CONFIG_FILE,
};

const NOT_APPLICABLE: ConfigDiscovery = {
  reason: "CYPRESS_CONFIG_NOT_APPLICABLE",
  outcome: "skipped",
  detail: "No Cypress configuration is expected in this project.",
};

/** A mechanism spoke and was satisfied. */
const VALIDATED_JSON: ConfigValidation = {
  reason: "CYPRESS_CONFIG_VALIDATED",
  outcome: "pass",
  file: "cypress.json",
  tier: "T1-json",
};

const VALIDATED_LOADER: ConfigValidation = {
  reason: "CYPRESS_CONFIG_VALIDATED",
  outcome: "pass",
  file: CONFIG_FILE,
  tier: "T2-cypress",
  durationMs: 812,
};

const INVALID_SYNTAX: ConfigValidation = {
  reason: "CYPRESS_CONFIG_INVALID",
  outcome: "fail",
  file: "cypress.json",
  tier: "T1-json",
  failure: { kind: "syntax", message: "Unexpected token }", line: 4 },
};

const INVALID_SHAPE: ConfigValidation = {
  reason: "CYPRESS_CONFIG_INVALID",
  outcome: "fail",
  file: "cypress.json",
  tier: "T1-json",
  failure: { kind: "shape", message: "The configuration must be an object." },
};

const INVALID_LOAD: ConfigValidation = {
  reason: "CYPRESS_CONFIG_INVALID",
  outcome: "fail",
  file: CONFIG_FILE,
  tier: "T2-cypress",
  failure: { kind: "load", message: "defineConfig is not a function" },
  durationMs: 640,
};

/**
 * A gap, by cause.
 *
 * One code covers all six, so the case names the cause rather than a code — which is exactly the distinction the
 * guidance entry makes in prose.
 */
function gap(cause: ConfigValidationGapCause): ConfigValidation {
  return {
    reason: "CYPRESS_CONFIG_NOT_VALIDATED",
    outcome: "indeterminate",
    file: CONFIG_FILE,
    tier: "T0-text",
    cause,
  };
}

/** The verdict a gatherer produces when nothing was located and validity was never asked. */
const VALIDATION_SKIPPED: ConfigValidation = {
  reason: "CYPRESS_CONFIG_SKIPPED",
  outcome: "skipped",
  prerequisite: "CFG-003",
  detail:
    "The configuration could not be located, so there is nothing to validate.",
};

/**
 * The decided configuration pair.
 *
 * Both members, always: they were decided from one capture of one file, so a fixture that supplied only the location
 * would let a check report a validity verdict about a file it never located.
 */
function decided(
  location: ConfigDiscovery,
  validation: ConfigValidation = VALIDATED_LOADER,
): CypressConfigurationFacts {
  return { location, validation };
}

/**
 * Each fact group named once, and non-optional, so a fact set that omits one can be written without setting a property
 * to `undefined` — which `exactOptionalPropertyTypes` forbids and rightly so: absent and present-and-undefined are
 * different states.
 */
const RUNTIME: RuntimeFacts = runtimeFacts();
const MANAGER: PackageManagerFacts = managerFacts();
const ENVIRONMENT: EnvironmentFacts = selectedEnvironment([
  { reason: "ENV_VARIABLE_PRESENT", name: "API_TOKEN" },
]);
const OUTPUT: OutputFacts = {
  reports: { path: "results/reports", state: "writable", reason: "DIR_OK" },
  evidence: { path: "results/evidence", state: "writable", reason: "DIR_OK" },
};
const CYPRESS_CONFIGURATION: CypressConfigurationFacts = decided(LOCATED);

/** A project that passes every check, and varies one thing per scenario. */
const HEALTHY: CheckFacts = {
  runtime: RUNTIME,
  packageManager: MANAGER,
  assessment: assessment(),
  configuration: ABSENT,
  environment: ENVIRONMENT,
  output: OUTPUT,
  cypressConfiguration: CYPRESS_CONFIGURATION,
};

/**
 * The same facts with the assessment withheld.
 *
 * Written out rather than spread-and-deleted, because there is no way to remove a property from a spread that the type
 * system will accept — and because naming the groups that remain is the clearest statement of what this fixture is: a
 * caller that gathered everything except the project evidence.
 */
const WITHOUT_ASSESSMENT: CheckFacts = {
  runtime: RUNTIME,
  packageManager: MANAGER,
  configuration: ABSENT,
  environment: ENVIRONMENT,
  output: OUTPUT,
  cypressConfiguration: CYPRESS_CONFIGURATION,
};

/** One named assessment per project shape a check distinguishes. */
const NOTHING_IDENTIFIED = assessment({
  detection: DetectionStatus.NotDetected,
  packageMetadata: PackageMetadataStatus.Absent,
  blocking: [problem(DiagnosticCode.FrameworkNotDetected)],
  warnings: [
    problem(DiagnosticCode.ManifestMissing, DiagnosticSeverity.Warning),
  ],
});

const MANIFEST_UNREADABLE = assessment({
  detection: DetectionStatus.Invalid,
  packageMetadata: PackageMetadataStatus.Unreadable,
  blocking: [problem(DiagnosticCode.ManifestUnreadable)],
});

const NO_MANIFEST = assessment({
  packageMetadata: PackageMetadataStatus.Absent,
  warnings: [
    problem(DiagnosticCode.ManifestMissing, DiagnosticSeverity.Warning),
  ],
});

const INCOMPLETE_MANIFEST = assessment({
  packageMetadata: PackageMetadataStatus.Incomplete,
  warnings: [
    problem(DiagnosticCode.ManifestIncomplete, DiagnosticSeverity.Warning),
  ],
});

function withBlocking(
  ...findings: DiagnosticFinding<AnyCode>[]
): ProjectAssessment {
  return assessment({ blocking: findings });
}

function withWarnings(
  ...findings: DiagnosticFinding<AnyCode>[]
): ProjectAssessment {
  return assessment({ warnings: findings });
}

/** A fixture by identifier, or a failure naming the identifier that has none. */
function caseOf(scenario: string): Case {
  const entry = CASES[scenario];

  if (entry === undefined) {
    const message = `No fixture for ${scenario}.`;
    throw new Error(message);
  }

  return entry;
}

describe("the scenario inventory", () => {
  it("covers exactly the scenarios the catalogue links", () => {
    const declared = CHECKS.flatMap((check) => check.scenarios).sort();

    // Both directions. A scenario with no fixture is a claim; a fixture with no scenario is a case nothing asked for.
    expect(Object.keys(CASES).sort()).toStrictEqual(declared);
  });
});

describe("a healthy project", () => {
  it("passes every check, and reports each one", () => {
    const report = runChecks(HEALTHY);

    expect(report.outcomes).toHaveLength(CHECKS.length);
    expect(
      report.outcomes.every((outcome) => outcome.status === CheckStatus.Passed),
    ).toBe(true);
    expect(isBlocked(report)).toBe(false);
    expect(failedChecks(report)).toStrictEqual([]);
  });

  it("reports the outcomes in catalogue order", () => {
    // The report is a plan: a reader fixing it top to bottom fixes causes before consequences.
    expect(
      runChecks(HEALTHY).outcomes.map((outcome) => outcome.check),
    ).toStrictEqual(CHECKS.map((check) => check.id));
  });
});

describe("every declared scenario", () => {
  // The scenario name reaches the title through `%s`, so the first parameter is unused in the body and carries the `_`
  // prefix the lint rules require. The second is used, so it has no prefix.
  it.each(Object.entries(CASES))("%s", (_scenario, expectation) => {
    const outcome = outcomeOf(runChecks(expectation.facts), expectation.check);

    // One comparison per case, carrying the status and the code together. `QAT-V002` reaching the wrong check would
    // pass a status-only assertion, which is why the code is part of the fingerprint rather than an optional extra.
    expect(fingerprint(outcome)).toBe(
      expected(expectation.status, expectation.code),
    );
  });
});

describe("skipping", () => {
  it("skips a dependant rather than reporting its consequence as a second problem", () => {
    // A project with no configuration: recognition passes, the location check fails, and the four checks that depend on
    // it — directly or through one another — must not add their own voices to the report.
    const report = runChecks({
      ...HEALTHY,
      cypressConfiguration: decided(MISSING, VALIDATION_SKIPPED),
    });

    expect([
      fingerprint(outcomeOf(report, CheckId.CypressConfigurationValidatable)),
      fingerprint(outcomeOf(report, CheckId.CypressLayoutDriveable)),
      fingerprint(outcomeOf(report, CheckId.CypressInstalled)),
      fingerprint(outcomeOf(report, CheckId.CypressVersionSupported)),
    ]).toStrictEqual([
      CheckStatus.Skipped,
      CheckStatus.Skipped,
      CheckStatus.Skipped,
      CheckStatus.Skipped,
    ]);

    // Configuration itself failed rather than skipping, so the number of failures is one and not five.
    expect(failedChecks(report).map((outcome) => outcome.check)).toStrictEqual([
      CheckId.CypressConfigurationLocated,
    ]);
  });

  it("says which check stopped it, rather than only that it did not run", () => {
    const report = runChecks({
      ...HEALTHY,
      cypressConfiguration: decided(MISSING, VALIDATION_SKIPPED),
    });

    const outcome = outcomeOf(report, CheckId.CypressInstalled);

    // "Skipped" alone is the least useful word in a report. The sentence names the gate that was not passed.
    expect(outcome).toMatchObject({
      status: CheckStatus.Skipped,
      reason: CheckSkipReason.PreconditionFailed,
      explanation: expect.stringContaining(
        CheckId.CypressConfigurationLocated,
      ) as string,
    });
  });

  it("skips the environment variable check when the profile itself is unusable", () => {
    // The environment pair's precondition, exercised directly. A reference inside a profile that failed the schema
    // belongs to a document nobody parsed, so presence is not a fact about the project — the skip names the cause
    // rather than reporting a missing variable against a profile the reader has already been told to fix.
    const report = runChecks({ ...HEALTHY, environment: INVALID_PROFILE });

    expect([
      fingerprint(outcomeOf(report, CheckId.EnvironmentResolvable)),
      fingerprint(outcomeOf(report, CheckId.EnvironmentVariablesPresent)),
    ]).toStrictEqual([
      `${CheckStatus.Failed} ${HealthCode.EnvironmentProfileInvalid}`,
      CheckStatus.Skipped,
    ]);

    // One failure, not two: the consequence is not reported as a problem in its own right.
    expect(failedChecks(report).map((outcome) => outcome.check)).toStrictEqual([
      CheckId.EnvironmentResolvable,
    ]);
  });

  it("distinguishes missing evidence from a failed precondition", () => {
    // Nothing gathered the assessment. That is a defect in the assembly rather than a fact about the project, and the
    // reason says so — a maintainer debugging the tool needs a different answer from a user reading the report.
    const report = runChecks(WITHOUT_ASSESSMENT);

    expect(outcomeOf(report, CheckId.ProjectRecognised)).toMatchObject({
      status: CheckStatus.Skipped,
      reason: CheckSkipReason.InputUnavailable,
      explanation: expect.stringContaining("assessment") as string,
    });
  });

  it("runs the checks whose evidence is present, and skips only the ones that need what is not", () => {
    const report = runChecks(WITHOUT_ASSESSMENT);

    // Runtime and package manager read none of the withheld evidence, so withholding it must not silence them.
    expect([
      fingerprint(outcomeOf(report, CheckId.NodeVersion)),
      fingerprint(outcomeOf(report, CheckId.PackageManager)),
      fingerprint(outcomeOf(report, CheckId.ProjectRecognised)),
    ]).toStrictEqual([
      CheckStatus.Passed,
      CheckStatus.Passed,
      CheckStatus.Skipped,
    ]);
  });

  it("never blocks on a skipped check alone", () => {
    const report = runChecks(WITHOUT_ASSESSMENT);

    // A skip is a consequence of something else — here, of a defect in the assembly rather than of the project.
    // Neither is a reason to refuse a run: a report that blocks on what it could not check is one nobody can act on.
    expect(isBlocked(report)).toBe(false);
    expect(failedChecks(report)).toStrictEqual([]);
  });
});

describe("boundaries", () => {
  it("accepts the inclusive floor and refuses the version below it", () => {
    // A pair, because one case at the floor cannot tell `>=` from `>`. The version arrives as `process.version` reports
    // it, with a leading `v`, which is also what the parser has to tolerate.
    const atFloor = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v24.0.0" }),
    });
    const belowFloor = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v23.11.0" }),
    });

    expect([
      fingerprint(outcomeOf(atFloor, CheckId.NodeVersion)),
      fingerprint(outcomeOf(belowFloor, CheckId.NodeVersion)),
    ]).toStrictEqual([
      CheckStatus.Passed,
      `${CheckStatus.Failed} ${HealthCode.RuntimeUnsupported}`,
    ]);
  });

  it("accepts the top of the range and refuses the exclusive ceiling", () => {
    const atTop = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v24.999.999" }),
    });
    const atCeiling = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v25.0.0" }),
    });

    expect([
      fingerprint(outcomeOf(atTop, CheckId.NodeVersion)),
      fingerprint(outcomeOf(atCeiling, CheckId.NodeVersion)),
    ]).toStrictEqual([
      CheckStatus.Passed,
      `${CheckStatus.Failed} ${HealthCode.RuntimeUnsupported}`,
    ]);
  });

  it("warns on a runtime it cannot read, rather than assuming it is fine", () => {
    const report = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v-next" }),
    });

    // "I could not read the version" is neither a pass nor a failure. Treating it as supported blesses a runtime we
    // never measured; treating it as unsupported refuses work on the strength of an unanswered question. It warns,
    // which is visible and does not block — and it carries its own code, because the reader's next step differs from
    // the step for a measured mismatch.
    expect(outcomeOf(report, CheckId.NodeVersion)).toMatchObject({
      status: CheckStatus.Warned,
      finding: { code: HealthCode.RuntimeUnknown },
    });
    expect(isBlocked(report)).toBe(false);
  });

  it("distinguishes one unwritable directory from both", () => {
    const reportsOnly = runChecks({
      ...HEALTHY,
      output: {
        ...OUTPUT,
        reports: {
          path: "out/reports",
          state: "unwritable",
          reason: "DIR_NOT_WRITABLE",
        },
      },
    });

    expect([
      fingerprint(outcomeOf(reportsOnly, CheckId.ReportsWritable)),
      fingerprint(outcomeOf(reportsOnly, CheckId.EvidenceWritable)),
    ]).toStrictEqual([
      `${CheckStatus.Failed} ${HealthCode.OutputUnwritable}`,
      CheckStatus.Passed,
    ]);

    // One code, two directories: each finding names the path its own check probed, so a reader is never sent to fix a
    // directory that is fine.
    expect(outcomeOf(reportsOnly, CheckId.ReportsWritable)).toMatchObject({
      finding: { path: "out/reports" },
    });
  });
});

describe("the package-manager ladder", () => {
  it("reports the first applicable rung, not every rung that could be reached", () => {
    // A manager whose binary is missing *and* whose dependencies were never installed. Both are true, and only the
    // first is useful: telling someone to install dependencies with a tool they do not have is advice they cannot act
    // on. The ladder order is the fix order.
    const report = runChecks({
      ...HEALTHY,
      packageManager: managerFacts({
        executable: { resolved: false },
        installState: "absent",
      }),
    });

    expect(outcomeOf(report, CheckId.PackageManager)).toMatchObject({
      finding: { code: HealthCode.PackageManagerExecutableMissing },
    });
  });

  it("does not report a version it chose not to read", () => {
    // `not-probed` means nobody asked, or the platform needs a shell we refuse to enable. It is not a defect, and
    // reporting it as "unverified" would teach readers to ignore the code that does matter.
    const report = runChecks({
      ...HEALTHY,
      packageManager: managerFacts({
        executable: { resolved: true, reason: "not-probed" },
        required: {
          range: ">=9.1.0 <10.0.0",
          origin: "package.json#engines.npm",
        },
      }),
    });

    expect(outcomeOf(report, CheckId.PackageManager)?.status).toBe(
      CheckStatus.Passed,
    );
  });
});

describe("the environment pair", () => {
  it("reports a profile problem on the profile check and never on the variables check", () => {
    // One condition, one row. The variables check skips rather than repeating the failure, which is the whole reason
    // the pair is two identifiers with a precondition between them.
    const report = runChecks({ ...HEALTHY, environment: UNKNOWN_PROFILE });

    expect(outcomeOf(report, CheckId.EnvironmentVariablesPresent)?.status).toBe(
      CheckStatus.Skipped,
    );
  });

  it("separates an unusable selection from an undeclared profile", () => {
    // Both are failures and they are not the same failure: the first quotes what the caller typed, the second lists
    // what exists. A single code would have to pick one message for both.
    const unusable = runChecks({ ...HEALTHY, environment: UNUSABLE_SELECTION });
    const undeclared = runChecks({ ...HEALTHY, environment: UNKNOWN_PROFILE });

    expect([
      fingerprint(outcomeOf(unusable, CheckId.EnvironmentResolvable)),
      fingerprint(outcomeOf(undeclared, CheckId.EnvironmentResolvable)),
    ]).toStrictEqual([
      `${CheckStatus.Failed} ${HealthCode.EnvironmentSelectionInvalid}`,
      `${CheckStatus.Failed} ${HealthCode.EnvironmentUndeclared}`,
    ]);
  });

  it("distinguishes a dangling default from a request for something absent", () => {
    // Same inspection state, different origin. A person naming something is fixed by changing the command; a file
    // naming something is fixed by changing a committed default — and it strands *every* command, not one.
    const report = runChecks({ ...HEALTHY, environment: DANGLING_DEFAULT });

    expect(outcomeOf(report, CheckId.EnvironmentResolvable)).toMatchObject({
      status: CheckStatus.Failed,
      finding: { code: HealthCode.EnvironmentReferenceDangling },
    });
  });

  it("does not block on a project that selected no environment", () => {
    // The commonest shape in the ecosystem, and a supported state: the documented defaults apply. A doctor that failed
    // — or warned — here would be read as noise about a project that is fine.
    const report = runChecks({ ...HEALTHY, environment: NO_SELECTION });

    expect([
      fingerprint(outcomeOf(report, CheckId.EnvironmentResolvable)),
      fingerprint(outcomeOf(report, CheckId.EnvironmentVariablesPresent)),
    ]).toStrictEqual([CheckStatus.Passed, CheckStatus.Passed]);
    expect(isBlocked(report)).toBe(false);
  });

  it("treats a required variable and an unstated one at different weights", () => {
    // The conditional-severity rule, asserted where it is decided. The profile states the requirement, so the check
    // does not have to infer it — and the two outcomes are a blocking failure and an advisory warning, not two
    // strengths of one verdict.
    const required = runChecks({
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_MISSING",
          name: "API_TOKEN",
          requirement: "required",
        },
      ]),
    });

    const unstated = runChecks({
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_MISSING",
          name: "API_TOKEN",
          requirement: "unspecified",
        },
      ]),
    });

    expect([
      fingerprint(outcomeOf(required, CheckId.EnvironmentVariablesPresent)),
      fingerprint(outcomeOf(unstated, CheckId.EnvironmentVariablesPresent)),
      isBlocked(required),
      isBlocked(unstated),
    ]).toStrictEqual([
      `${CheckStatus.Failed} ${HealthCode.EnvironmentVariableMissing}`,
      `${CheckStatus.Warned} ${HealthCode.EnvironmentVariableMissingUnconfirmed}`,
      true,
      false,
    ]);
  });

  it("reports nothing for a variable the profile marked optional and did not get", () => {
    // The absence of a finding is the assertion. An optional variable that is missing is the documented default;
    // reporting it would teach readers that the environment check produces noise.
    const report = runChecks({
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_MISSING",
          name: "OPTIONAL_FLAG",
          requirement: "optional",
        },
      ]),
    });

    expect(outcomeOf(report, CheckId.EnvironmentVariablesPresent)?.status).toBe(
      CheckStatus.Passed,
    );
  });
});

describe("the severity rule", () => {
  it.each(
    CHECKS.filter((check) => check.severity === CheckSeverity.Warning).flatMap(
      (check) =>
        check.scenarios.map((scenario) => [scenario, check.id] as const),
    ),
  )("%s never fails a run", (scenario, check) => {
    // The invariant the runner relies on: `failed` is reserved for error-severity checks. Driven from the same
    // fixtures the inventory uses, so an advisory check that grew a `fail` branch is caught by the case that already
    // exists for it rather than by a new one nobody writes.
    expect(
      fingerprint(outcomeOf(runChecks(caseOf(scenario).facts), check)),
    ).not.toBe(CheckStatus.Failed);
  });

  it("blocks on a failed error check, and lists it once", () => {
    const report = runChecks({
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v23.11.0" }),
    });

    expect(isBlocked(report)).toBe(true);
    expect(failedChecks(report).map((outcome) => outcome.check)).toStrictEqual([
      CheckId.NodeVersion,
    ]);
  });
});

describe("non-functional behaviour", () => {
  it("is deterministic: the same facts produce a deeply equal report", () => {
    expect(runChecks(HEALTHY)).toStrictEqual(runChecks(HEALTHY));
  });

  it("does not mutate the facts it was given", () => {
    const facts = structuredClone(HEALTHY);
    const before = structuredClone(facts);

    runChecks(facts);

    // A runner that defaulted by assignment would corrupt the evidence a second consumer reads — and the corruption
    // would be invisible, because the report is correct.
    expect(facts).toStrictEqual(before);
  });
});

interface Case {
  readonly check: CheckId;
  readonly facts: CheckFacts;
  readonly status: CheckStatus;
  /** Stated for every outcome that carries a finding, so the case names the condition and not only the verdict. */
  readonly code?: string;
}

/**
 * One fixture per scenario the catalogue links. Keys are the identifiers, verbatim.
 *
 * Grouped by category, in the catalogue's order, so a reader can see which conditions each check distinguishes without
 * following a reference.
 *
 * The package-manager group is ordered as the ladder is ordered — identification, agreement, tooling, version,
 * installation — because that is the order in which a rung becomes reachable. Reading down the list is reading the
 * check. The configuration groups are the same idea across two checks: readability first, then the validity that can
 * only be asked once a document was obtained.
 *
 * The environment groups follow the same shape: the profile first, then the references inside it. Every variables case
 * uses a `profile-valid` inspection, because a failing profile would make the runner skip the variables check and the
 * case would assert a skip instead of the presence verdict it is named for.
 */
const CASES: Record<string, Case> = {
  // runtime compatibility — what QAT itself requires
  "runtime.node-version.supported": {
    check: CheckId.NodeVersion,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "runtime.node-version.below-floor": {
    check: CheckId.NodeVersion,
    facts: { ...HEALTHY, runtime: runtimeFacts({ nodeVersion: "v23.11.0" }) },
    status: CheckStatus.Failed,
    code: HealthCode.RuntimeUnsupported,
  },
  "runtime.node-version.above-ceiling": {
    check: CheckId.NodeVersion,
    facts: { ...HEALTHY, runtime: runtimeFacts({ nodeVersion: "v25.0.0" }) },
    status: CheckStatus.Failed,
    code: HealthCode.RuntimeUnsupported,
  },
  "runtime.node-version.between-lines": {
    check: CheckId.NodeVersion,
    // A declared policy with a gap: 24.4.0 is inside the span but matches neither alternative. Distinct from "too old"
    // and "too new" because neither upgrade nor downgrade is the answer — the reader has to move onto a supported line.
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({
        required: {
          range: "<24.0.0 || >=26.0.0",
          origin: "package.json#engines.node",
        },
      }),
    },
    status: CheckStatus.Failed,
    code: HealthCode.RuntimeUnsupported,
  },
  "runtime.node-version.pre-release": {
    check: CheckId.NodeVersion,
    // A release candidate does not inherit the stable line's support: no comparator names a pre-release of 24.0.0.
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({ nodeVersion: "v24.0.0-rc.1" }),
    },
    status: CheckStatus.Failed,
    code: HealthCode.RuntimeUnsupported,
  },
  "runtime.node-version.version-unreadable": {
    check: CheckId.NodeVersion,
    facts: { ...HEALTHY, runtime: runtimeFacts({ nodeVersion: "v-next" }) },
    status: CheckStatus.Warned,
    code: HealthCode.RuntimeUnknown,
  },
  "runtime.node-version.policy-unreadable": {
    check: CheckId.NodeVersion,
    // The empty range is exactly what a broken installation produces. Reported, never replaced with a default.
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({
        required: { range: "", origin: "package.json#engines.node" },
      }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.RuntimeUnknown,
  },

  // runtime compatibility — what the project's framework requires
  "cypress.runtime-supported.satisfied": {
    check: CheckId.CypressRuntimeSupported,
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({
        frameworkRequired: {
          range: ">=22.0.0 <25.0.0",
          origin: "cypress runtime requirement",
        },
      }),
    },
    status: CheckStatus.Passed,
  },
  "cypress.runtime-supported.unsatisfied": {
    check: CheckId.CypressRuntimeSupported,
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({
        frameworkRequired: {
          range: ">=22.0.0 <24.0.0",
          origin: "cypress runtime requirement",
        },
      }),
    },
    // Advisory, so `warned` and not `failed`: the runner reserves `failed` for error-severity checks, and a
    // dependency's metadata must not veto a run over a bound QAT neither controls nor verifies.
    status: CheckStatus.Warned,
    code: HealthCode.FrameworkRuntimeUnsupported,
  },
  "cypress.runtime-supported.not-declared": {
    check: CheckId.CypressRuntimeSupported,
    facts: HEALTHY,
    // Nothing declared means nothing to violate. A warning here would fabricate an advisory from an absence, which is
    // how people learn to ignore advisories.
    status: CheckStatus.Passed,
  },
  "cypress.runtime-supported.version-unreadable": {
    check: CheckId.CypressRuntimeSupported,
    facts: {
      ...HEALTHY,
      runtime: runtimeFacts({
        nodeVersion: "v-next",
        frameworkRequired: {
          range: ">=22.0.0 <25.0.0",
          origin: "cypress runtime requirement",
        },
      }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.FrameworkRuntimeUnsupported,
  },

  // package manager — identification
  "environment.package-manager.declared": {
    check: CheckId.PackageManager,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "environment.package-manager.inferred": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        selection: { status: "identified", name: "npm", declared: false },
      }),
    },
    // Inferred from a lockfile is a pass: the evidence is weaker than a declaration, but the answer is the same one a
    // reader needs.
    status: CheckStatus.Passed,
  },
  "environment.package-manager.none": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        selection: { status: "undeclared" },
        lockfiles: [],
        installState: "unknown",
      }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerUnknown,
  },
  "environment.package-manager.declaration-invalid": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        selection: {
          status: "undeclared",
          declaration: { raw: "npm", problem: "missing-version" },
        },
        lockfiles: [],
        installState: "unknown",
      }),
    },
    // Distinct from `none`: the project tried to declare its tool, so the message quotes what the reader wrote and the
    // fix is one field rather than a decision.
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerDeclarationInvalid,
  },
  "environment.package-manager.unsupported": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        selection: { status: "unsupported", name: "bun" },
        lockfiles: ["bun.lockb"],
      }),
    },
    // Identified, not unidentified. Saying "no manager found" to a Bun user sends them looking for a file that is
    // present.
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerUnsupported,
  },

  // package manager — agreement
  "environment.package-manager.conflicting": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        selection: {
          status: "conflicting",
          managers: ["npm", "pnpm"],
          lockfiles: ["package-lock.json", "pnpm-lock.yaml"],
        },
        lockfiles: ["package-lock.json", "pnpm-lock.yaml"],
      }),
    },
    // Reported before anything about the tool, because with two candidates "is pnpm installed" is true and irrelevant.
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerConflicting,
  },

  // package manager — tooling
  "environment.package-manager.executable-missing": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({ executable: { resolved: false } }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerExecutableMissing,
  },

  // package manager — version
  "environment.package-manager.version-mismatch": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        executable: { resolved: true, version: "9.0.9" },
        required: {
          range: ">=9.1.0 <10.0.0",
          origin: "package.json#engines.npm",
        },
      }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerVersionMismatch,
  },
  "environment.package-manager.version-unverified": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        executable: { resolved: true, reason: "timeout" },
        required: {
          range: ">=9.1.0 <10.0.0",
          origin: "package.json#engines.npm",
        },
      }),
    },
    // A version was expected and the binary would not answer. Reported rather than passed: an unread comparison is not
    // an agreement.
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerVersionUnverified,
  },

  // package manager — installation
  "environment.package-manager.not-installed": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({ installState: "absent" }),
    },
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerNotInstalled,
  },
  "environment.package-manager.foreign-install": {
    check: CheckId.PackageManager,
    facts: {
      ...HEALTHY,
      packageManager: managerFacts({
        installState: "foreign",
        foreignMarker: {
          marker: "node_modules/.package-lock.json",
          createdBy: "npm",
        },
      }),
    },
    // Everything looks installed, so this is the case that would otherwise surface much later as a resolution error
    // naming a package nobody edited.
    status: CheckStatus.Warned,
    code: HealthCode.PackageManagerForeignInstall,
  },

  // project structure
  "project.recognised.detected": {
    check: CheckId.ProjectRecognised,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "project.recognised.nothing-identifying-cypress": {
    check: CheckId.ProjectRecognised,
    facts: { ...HEALTHY, assessment: NOTHING_IDENTIFIED },
    status: CheckStatus.Failed,
    code: DiagnosticCode.FrameworkNotDetected,
  },
  "project.recognised.manifest-unreadable": {
    check: CheckId.ProjectRecognised,
    facts: { ...HEALTHY, assessment: MANIFEST_UNREADABLE },
    status: CheckStatus.Failed,
    code: DiagnosticCode.ManifestUnreadable,
  },
  "project.package-metadata.present": {
    check: CheckId.PackageMetadata,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "project.package-metadata.missing": {
    check: CheckId.PackageMetadata,
    facts: { ...HEALTHY, assessment: NO_MANIFEST },
    status: CheckStatus.Warned,
    code: DiagnosticCode.ManifestMissing,
  },
  "project.package-metadata.incomplete": {
    check: CheckId.PackageMetadata,
    facts: { ...HEALTHY, assessment: INCOMPLETE_MANIFEST },
    status: CheckStatus.Warned,
    code: DiagnosticCode.ManifestIncomplete,
  },

  // cypress configuration — location
  //
  // Thirteen reasons, each with its own remedy, which is why they are thirteen cases and not one "configuration
  // problem". The code is part of every expectation: with no evidence bag on a finding, the code *is* the detail.
  "cypress.configuration-located.found": {
    check: CheckId.CypressConfigurationLocated,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "cypress.configuration-located.missing": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(MISSING, VALIDATION_SKIPPED),
    },
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationMissing,
  },
  "cypress.configuration-located.ambiguous": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(AMBIGUOUS, VALIDATION_SKIPPED),
    },
    // Two files is an error, not a warning: Cypress refuses to start, so a warning would contradict the tool.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationAmbiguous,
  },
  "cypress.configuration-located.unsupported-name": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(UNSUPPORTED_NAME, VALIDATION_SKIPPED),
    },
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationUnsupportedFormat,
  },
  "cypress.configuration-located.misplaced": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(MISPLACED, VALIDATION_SKIPPED),
    },
    // Advisory: the fix is to move a file, and a project mid-migration still runs.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationMisplaced,
  },
  "cypress.configuration-located.path-occupied": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(PATH_OCCUPIED, VALIDATION_SKIPPED),
    },
    // The one fact that turns a baffling "no configuration found" into something a reader can act on.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationPathNotAFile,
  },
  "cypress.configuration-located.not-a-file": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(NOT_A_FILE, VALIDATION_SKIPPED),
    },
    // A different filesystem situation from the case above and the same code, because both end in "put a regular file
    // there".
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationPathNotAFile,
  },
  "cypress.configuration-located.outside-project": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(OUTSIDE_PROJECT, VALIDATION_SKIPPED),
    },
    // A boundary, not a preference: a file outside the project does not describe this project.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationOutsideProject,
  },
  "cypress.configuration-located.unreadable": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(UNREADABLE, VALIDATION_SKIPPED),
    },
    // Not "missing": the file is there, so telling the reader to create one would be actively misleading.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationUnreadable,
  },
  "cypress.configuration-located.empty": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(EMPTY, VALIDATION_SKIPPED),
    },
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationEmpty,
  },
  "cypress.configuration-located.legacy-format": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LEGACY, VALIDATION_SKIPPED),
    },
    // Detected, readable and valid for its era. Failing it would fail a project that runs today.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationLegacyFormat,
  },
  "cypress.configuration-located.not-inspected": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(NOT_INSPECTED, VALIDATION_SKIPPED),
    },
    // A question we could not answer: never a pass, because silence must not read as consent.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationNotInspected,
  },
  "cypress.configuration-located.not-applicable": {
    check: CheckId.CypressConfigurationLocated,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(NOT_APPLICABLE, VALIDATION_SKIPPED),
    },
    // Normally unreachable — the precondition skips a non-Cypress project first — and asserted anyway, because a runner
    // that could not skip must still get a pass rather than a finding about a file nobody expected.
    status: CheckStatus.Passed,
  },

  // cypress configuration — validity
  //
  // Two codes and eleven cases: one per terminal outcome, plus one per gap cause. The gaps are the interesting half —
  // "not validated" is a legitimate result and would otherwise be the branch nobody proves.
  "cypress.configuration-validatable.validated-json": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, VALIDATED_JSON),
    },
    // A parser is definitive about syntax, so this is a pass with the strongest available authority behind it.
    status: CheckStatus.Passed,
  },
  "cypress.configuration-validatable.validated-loader": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, VALIDATED_LOADER),
    },
    status: CheckStatus.Passed,
  },
  "cypress.configuration-validatable.invalid-syntax": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, INVALID_SYNTAX),
    },
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationInvalid,
  },
  "cypress.configuration-validatable.invalid-shape": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, INVALID_SHAPE),
    },
    // A shape problem is not a syntax problem: the file parses and is still unusable, and the remedy is different.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationInvalid,
  },
  "cypress.configuration-validatable.invalid-load": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, INVALID_LOAD),
    },
    // The only case where the authority is the project's own loader rather than a parser.
    status: CheckStatus.Failed,
    code: HealthCode.CypressConfigurationInvalid,
  },
  "cypress.configuration-validatable.not-validated-deep-disabled": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, gap("deep-validation-disabled")),
    },
    // A warning rather than a pass, even though deep validation being off is the default: a green check would claim a
    // verification that never ran.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },
  "cypress.configuration-validatable.not-validated-deep-unavailable": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(
        LOCATED,
        gap("deep-validation-unavailable"),
      ),
    },
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },
  "cypress.configuration-validatable.not-validated-probe-timeout": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, gap("probe-timeout")),
    },
    // An exhausted budget proves nothing about the file. Reporting it as invalid would blame the user for our own bound.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },
  "cypress.configuration-validatable.not-validated-undecodable": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, gap("undecodable-text")),
    },
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },
  "cypress.configuration-validatable.not-validated-size-budget": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(LOCATED, gap("size-budget-exceeded")),
    },
    // Nothing was read at all, so no tier spoke — which is why this gap carries `none` rather than `T0-text`.
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },
  "cypress.configuration-validatable.not-validated-text-sanity": {
    check: CheckId.CypressConfigurationValidatable,
    facts: {
      ...HEALTHY,
      cypressConfiguration: decided(
        LOCATED,
        gap("text-sanity-not-established"),
      ),
    },
    status: CheckStatus.Warned,
    code: HealthCode.CypressConfigurationUnverified,
  },

  // cypress layout
  "cypress.layout-driveable.supported": {
    check: CheckId.CypressLayoutDriveable,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "cypress.layout-driveable.no-recognisable-location": {
    check: CheckId.CypressLayoutDriveable,
    facts: {
      ...HEALTHY,
      assessment: withBlocking(problem(ValidationCode.LayoutUnsupported)),
    },
    status: CheckStatus.Failed,
    code: ValidationCode.LayoutUnsupported,
  },
  "cypress.layout-driveable.component-only": {
    check: CheckId.CypressLayoutDriveable,
    facts: {
      ...HEALTHY,
      assessment: withBlocking(problem(ValidationCode.LayoutUnsupported)),
    },
    status: CheckStatus.Failed,
    code: ValidationCode.LayoutUnsupported,
  },

  // cypress installation
  "cypress.installed.installed": {
    check: CheckId.CypressInstalled,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "cypress.installed.declared-not-installed": {
    check: CheckId.CypressInstalled,
    facts: {
      ...HEALTHY,
      assessment: withBlocking(problem(DiagnosticCode.DependencyNotInstalled)),
    },
    status: CheckStatus.Failed,
    code: DiagnosticCode.DependencyNotInstalled,
  },
  "cypress.installed.not-declared-not-installed": {
    check: CheckId.CypressInstalled,
    facts: {
      ...HEALTHY,
      assessment: withBlocking(problem(DiagnosticCode.DependencyNotInstalled)),
    },
    status: CheckStatus.Failed,
    code: DiagnosticCode.DependencyNotInstalled,
  },
  "cypress.version-supported.in-range": {
    check: CheckId.CypressVersionSupported,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "cypress.version-supported.below-floor": {
    check: CheckId.CypressVersionSupported,
    facts: {
      ...HEALTHY,
      assessment: withBlocking(problem(ValidationCode.VersionBelowSupported)),
    },
    status: CheckStatus.Failed,
    code: ValidationCode.VersionBelowSupported,
  },
  "cypress.version-supported.above-known-good": {
    check: CheckId.CypressVersionSupported,
    // A warning, so it arrives in the gate's `warnings` list — the half a check that searched only `blocking` would
    // never see, and the case that catches it.
    facts: {
      ...HEALTHY,
      assessment: withWarnings(
        problem(
          ValidationCode.VersionAboveKnownGood,
          DiagnosticSeverity.Warning,
        ),
      ),
    },
    status: CheckStatus.Warned,
    code: ValidationCode.VersionAboveKnownGood,
  },

  // qat configuration — readability
  //
  // Seven cases for one question: can the document be obtained at all? The last two are the boundary this check exists
  // to respect — a document that was read is readable, whatever the schema thinks of it — and they are asserted rather
  // than trusted, because "the file was obtained" and "the file is good" are the two claims most likely to collapse
  // into each other during a refactor.
  "qat.configuration-loadable.absent": {
    check: CheckId.QatConfigurationLoadable,
    facts: HEALTHY,
    // A pass. Absence is a supported state where the documented defaults apply; whether a *command* may proceed
    // without a configuration is that command's preflight, not a health question.
    status: CheckStatus.Passed,
  },
  "qat.configuration-loadable.loaded": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: LOADED },
    status: CheckStatus.Passed,
  },
  "qat.configuration-loadable.unreadable": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: CONFIG_UNREADABLE },
    // Not "missing": the file is there, so telling the reader to create one would send them to overwrite something.
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationUnreadable,
  },
  "qat.configuration-loadable.not-json": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: CONFIG_MALFORMED },
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationNotJson,
  },
  "qat.configuration-loadable.too-large": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: CONFIG_TOO_LARGE },
    // Its own code, not a generic read failure: "the file is bigger than we read" is something the reader can shrink.
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationTooLarge,
  },
  "qat.configuration-loadable.schema-invalid-is-still-readable": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: CONFIG_FIELD_REJECTED },
    // The bytes arrived and became a document. Whether that document is one we support is the validity check's
    // question, and answering it here as well would report one condition on two rows.
    status: CheckStatus.Passed,
  },
  "qat.configuration-loadable.version-unsupported-is-still-readable": {
    check: CheckId.QatConfigurationLoadable,
    facts: { ...HEALTHY, configuration: CONFIG_VERSION_UNSUPPORTED },
    status: CheckStatus.Passed,
  },

  // qat configuration — validity
  //
  // Eight cases for the second question, and the eighth is the interesting one: a document that could not be read has
  // nothing to validate, so the runner *skips* this check with a named cause rather than letting it invent a verdict
  // about bytes nobody parsed.
  "qat.configuration-valid.valid": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: LOADED },
    status: CheckStatus.Passed,
  },
  "qat.configuration-valid.absent-nothing-to-validate": {
    check: CheckId.QatConfigurationValid,
    facts: HEALTHY,
    // A pass, not a skip: the precondition held — discovery found nothing and said so — and there is genuinely nothing
    // wrong here.
    status: CheckStatus.Passed,
  },
  "qat.configuration-valid.version-unsupported": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_VERSION_UNSUPPORTED },
    // Reported alone, with no field complaints: there is nothing meaningful to say about the fields of a document
    // whose version we cannot interpret.
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationVersionUnsupported,
  },
  "qat.configuration-valid.version-invalid": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_VERSION_INVALID },
    // Distinct from the case above: `"1"` is a typo with a one-character fix, while `7` means the reader is on the
    // wrong release of QAT.
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationVersionInvalid,
  },
  "qat.configuration-valid.field-rejected": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_FIELD_REJECTED },
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationSchemaInvalid,
  },
  "qat.configuration-valid.output-path-rejected": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_OUTPUT_REJECTED },
    // The fix is a shape rather than a value: a relative path that stays inside the project.
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationOutputPathInvalid,
  },
  "qat.configuration-valid.framework-rejected": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_FRAMEWORK_REJECTED },
    status: CheckStatus.Failed,
    code: HealthCode.ConfigurationFrameworkUnsupported,
  },
  "qat.configuration-valid.skipped-when-unreadable": {
    check: CheckId.QatConfigurationValid,
    facts: { ...HEALTHY, configuration: CONFIG_UNREADABLE },
    // The whole reason the pair is two identifiers rather than one: no verdict is possible, so none is claimed, and the
    // cause is already reported by the check that failed.
    status: CheckStatus.Skipped,
  },

  // environment profiles — the profile itself (ENV-002)
  //
  // Seven states, four of which reach different codes. The first two are passes for different reasons: one because
  // nothing needed doing, one because what was selected is usable.
  "qat.environment-resolvable.none-selected": {
    check: CheckId.EnvironmentResolvable,
    facts: { ...HEALTHY, environment: NO_SELECTION },
    // A pass. Most projects have no environment-specific settings, and the documented behaviour for a run with no
    // selection is to use the defaults.
    status: CheckStatus.Passed,
  },
  "qat.environment-resolvable.declared": {
    check: CheckId.EnvironmentResolvable,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "qat.environment-resolvable.undeclared": {
    check: CheckId.EnvironmentResolvable,
    facts: { ...HEALTHY, environment: UNKNOWN_PROFILE },
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentUndeclared,
  },
  "qat.environment-resolvable.selection-unusable": {
    check: CheckId.EnvironmentResolvable,
    facts: { ...HEALTHY, environment: UNUSABLE_SELECTION },
    // Reported rather than replaced. Falling through to the default when the flag is present but empty is how a run
    // ends up against an environment nobody chose.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentSelectionInvalid,
  },
  "qat.environment-resolvable.default-dangling": {
    check: CheckId.EnvironmentResolvable,
    facts: { ...HEALTHY, environment: DANGLING_DEFAULT },
    // The configuration points at a profile that does not exist. A different owner and a different code from the
    // explicit case above, because the fix is to a committed default rather than to an invocation.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentReferenceDangling,
  },
  "qat.environment-resolvable.profile-invalid": {
    check: CheckId.EnvironmentResolvable,
    facts: { ...HEALTHY, environment: INVALID_PROFILE },
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentProfileInvalid,
  },
  "qat.environment-resolvable.paths-unusable": {
    check: CheckId.EnvironmentResolvable,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment(
        [],
        [
          {
            reason: "ENV_PATH_OUTSIDE_PROJECT",
            field: "fixtures.directory",
            declared: "../../shared/fixtures",
          },
        ],
      ),
    },
    // The profile is valid; a path it declares is not usable. A shape problem, not a value problem.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentPathInvalid,
  },

  // environment profiles — the references inside it (ENV-001)
  //
  // Every case uses a usable profile, because a failing one would make the runner skip this check and the case would
  // assert a skip rather than the presence verdict it is named for. Two of the eight are passes and the rest are the
  // four shapes of variable problem at the two weights the catalogue allows.
  "qat.environment-variables-present.all-present": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "qat.environment-variables-present.none-declared": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([], []),
    },
    // A profile that references no variables has nothing to be missing. Silence here is correct, not incomplete.
    status: CheckStatus.Passed,
  },
  "qat.environment-variables-present.required-missing": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_MISSING",
          name: "API_TOKEN",
          requirement: "required",
        },
      ]),
    },
    // Blocking, because the profile stated the need: not meeting a stated requirement is a defect.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentVariableMissing,
  },
  "qat.environment-variables-present.unspecified-missing": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_MISSING",
          name: "API_TOKEN",
          requirement: "unspecified",
        },
      ]),
    },
    // Advisory, because QAT cannot establish the requirement. The honest answer is "I could not decide", which is
    // neither a pass nor a failure — and it must not block.
    status: CheckStatus.Warned,
    code: HealthCode.EnvironmentVariableMissingUnconfirmed,
  },
  "qat.environment-variables-present.blank-required": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_VARIABLE_BLANK",
          name: "API_TOKEN",
          requirement: "required",
        },
      ]),
    },
    // Distinct from missing: `export API_TOKEN=` is a deliberate act in some pipelines and an inheritance accident in
    // others, and telling a reader "it is not set" when they can see it in their shell costs the check its credibility.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentVariableBlank,
  },
  "qat.environment-variables-present.source-unapproved": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        {
          reason: "ENV_REFERENCE_SOURCE_NOT_APPROVED",
          name: "API_TOKEN",
          source: "file",
        },
      ]),
    },
    // Blocking: a reference whose source QAT will not read is a declaration it will never honour, so the run that
    // follows fails on a variable that looks declared.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentVariableSourceUnapproved,
  },
  "qat.environment-variables-present.name-unusable": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        { reason: "ENV_REFERENCE_NAME_INVALID", name: "api-token" },
      ]),
    },
    // The variable may well be set and QAT still cannot deliver it. A name it cannot pass faithfully is refused rather
    // than silently altered.
    status: CheckStatus.Failed,
    code: HealthCode.EnvironmentVariableNameInvalid,
  },
  "qat.environment-variables-present.unverified": {
    check: CheckId.EnvironmentVariablesPresent,
    facts: {
      ...HEALTHY,
      environment: selectedEnvironment([
        { reason: "ENV_VARIABLE_UNVERIFIABLE", name: "API_TOKEN" },
      ]),
    },
    // "I could not look" and "it is not set" lead a reader to different places. Never a pass, because silence must not
    // read as consent; never a failure, because a question we could not answer must not block work we can still do.
    status: CheckStatus.Warned,
    code: HealthCode.EnvironmentVariableUnverifiable,
  },

  // output permissions
  //
  // Four outcomes per directory, and the middle two are the point: "writable but outside the project" and "we could
  // not establish it" are neither passes nor failures, so each needed its own code and its own state. A boolean could
  // not hold either, which is why the three-way `OutputState` replaced it.
  //
  // The two directory cases are separate entries even where the fixtures look similar, because the identifiers are
  // what a reader quotes in a bug report — a `reports-writable` scenario failing is a report *file* problem, and the
  // path on the finding is what turns that into something the reader can act on.
  "output.reports-writable.writable": {
    check: CheckId.ReportsWritable,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "output.reports-writable.writable-outside-project": {
    check: CheckId.ReportsWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        reports: {
          path: "../shared/reports",
          state: "writable",
          reason: "DIR_OUTSIDE_PROJECT",
        },
      },
    },
    // A warning, not a failure. Files will be written there, which is what the run needs — but a checkout will not
    // contain them, and an artefact-collection step that walks the project root will miss them.
    status: CheckStatus.Warned,
    code: HealthCode.OutputWriteOutsideProject,
  },
  "output.reports-writable.unverified": {
    check: CheckId.ReportsWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        reports: {
          path: "results/reports",
          state: "unverified",
          reason: "DIR_PROBE_TIMED_OUT",
        },
      },
    },
    // "I could not establish it" is a warning by construction. A pass would claim a verification that never ran; a
    // failure would refuse work on the strength of an unanswered question.
    status: CheckStatus.Warned,
    code: HealthCode.OutputUnverified,
  },
  "output.reports-writable.unwritable": {
    check: CheckId.ReportsWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        reports: {
          path: "out/reports",
          state: "unwritable",
          reason: "DIR_NOT_WRITABLE",
        },
      },
    },
    status: CheckStatus.Failed,
    code: HealthCode.OutputUnwritable,
  },
  "output.evidence-writable.writable": {
    check: CheckId.EvidenceWritable,
    facts: HEALTHY,
    status: CheckStatus.Passed,
  },
  "output.evidence-writable.writable-outside-project": {
    check: CheckId.EvidenceWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        evidence: {
          path: "../shared/evidence",
          state: "writable",
          reason: "DIR_OUTSIDE_PROJECT",
        },
      },
    },
    status: CheckStatus.Warned,
    code: HealthCode.OutputWriteOutsideProject,
  },
  "output.evidence-writable.unverified": {
    check: CheckId.EvidenceWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        evidence: {
          path: "results/evidence",
          state: "unverified",
          reason: "DIR_UNVERIFIED",
        },
      },
    },
    // A different reason from the reports case — probe forbidden by policy rather than timed out — and the same
    // warning, which is the point: two ways of not knowing lead to one sentence about not knowing.
    status: CheckStatus.Warned,
    code: HealthCode.OutputUnverified,
  },
  "output.evidence-writable.unwritable": {
    check: CheckId.EvidenceWritable,
    facts: {
      ...HEALTHY,
      output: {
        ...OUTPUT,
        evidence: {
          path: "out/evidence",
          state: "unwritable",
          reason: "DIR_READ_ONLY_FILESYSTEM",
        },
      },
    },
    // A specific reason rather than the generic one: unauthorised, unmounted, and out of space all reach the same
    // code, and only the evidence differs. That is deliberate — the code names the condition, the reason names the
    // cause, and a code per errno would fill the catalogue with rows that differ in one clause.
    status: CheckStatus.Failed,
    code: HealthCode.OutputUnwritable,
  },
};
