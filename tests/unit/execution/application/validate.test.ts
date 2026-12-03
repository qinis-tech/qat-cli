/**
 * Unit tests for the execution request schema.
 *
 * One rule per `describe`, each exercised at its boundaries rather than at a comfortable middle: a length that is exactly
 * the limit and one that is one past it, a grace equal to the budget and a grace one millisecond shorter. The composite
 * is tested last and separately, because its job is not more rules but a *stable order* — the thing a user experiences
 * when they fix three problems and re-run.
 *
 * Everything here works on a candidate, never a sealed request: validation's whole purpose is to run before sealing, and a
 * candidate is the only value that can hold the faults these tests need.
 */
import { describe, expect, it } from "vitest";

import {
  makeCandidate,
  resolvedSecrets,
  specificationPatterns,
  stagingEnvironment,
} from "../../../helpers/execution-request.js";

import { ExecutionMode } from "~/core/domain/execution.js";
import type {
  CypressArgumentCandidate,
  ExecutionRequestCandidate,
} from "~/execution/application/contracts.js";
import {
  validateArguments,
  validateCypressConfigurationFile,
  validateEnvironment,
  validateEnvironmentVariables,
  validateExecutionCandidate,
  validateExecutionShape,
  validateIdentity,
  validateOptions,
  validateProjectRoot,
  validateSpecSelection,
} from "~/execution/application/validate.js";
import type { ExecutionRequestIssue } from "~/execution/domain/contracts.js";
import { EXECUTION_LIMITS } from "~/execution/domain/policy.js";

/** A candidate built by the real resolver, then adjusted — the only way to hold a value the schema must refuse. */
function candidateWith(
  overrides: Partial<ExecutionRequestCandidate> = {},
): ExecutionRequestCandidate {
  return { ...makeCandidate(), ...overrides };
}

function codes(issues: readonly ExecutionRequestIssue[]): readonly string[] {
  return issues.map((issue) => issue.code);
}

/** A path of exactly `length` characters, absolute, with no ambiguous segment. */
function pathOfLength(length: number): string {
  return `/${"a".repeat(length - 1)}`;
}

/** Argument candidates, with the origin left at its common value so it never distracts an assertion. */
function argument(
  flag: string,
  value: string | null = null,
): CypressArgumentCandidate {
  return { flag, value, source: "user" };
}

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

describe("validateIdentity", () => {
  it("accepts the resolved default candidate", () => {
    expect(validateIdentity(makeCandidate())).toStrictEqual([]);
  });

  it.each<[string, string]>([
    ["", "execution-id-invalid"],
    ["short", "execution-id-invalid"],
    ["-run-20261203", "execution-id-invalid"],
    ["run 20261203", "execution-id-invalid"],
    ["run/20261203", "execution-id-invalid"],
    ["r".repeat(EXECUTION_LIMITS.maxRunIdLength + 1), "execution-id-invalid"],
  ])("refuses the execution id %j", (executionId, code) => {
    expect(
      codes(validateIdentity(candidateWith({ executionId }))),
    ).toStrictEqual([code]);
  });

  it.each([
    "r".repeat(EXECUTION_LIMITS.minRunIdLength),
    "r".repeat(EXECUTION_LIMITS.maxRunIdLength),
    "run-20261203-0500",
  ])("accepts the execution id %j", (executionId) => {
    expect(validateIdentity(candidateWith({ executionId }))).toStrictEqual([]);
  });

  it.each([
    ["yesterday"],
    ["2026-12-03"],
    ["2026-12-03T05:00:00.000+02:00"],
    ["2026-12-03 05:00:00.000Z"],
  ])("refuses the timestamp %j", (requestedAt) => {
    expect(
      codes(validateIdentity(candidateWith({ requestedAt }))),
    ).toStrictEqual(["requested-at-invalid"]);
  });

  it("reports both identity faults at once", () => {
    expect(
      codes(
        validateIdentity(
          candidateWith({ executionId: "", requestedAt: "soon" }),
        ),
      ),
    ).toStrictEqual(["execution-id-invalid", "requested-at-invalid"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Project root                                                                */
/* -------------------------------------------------------------------------- */

describe("validateProjectRoot", () => {
  it.each(["/tmp/qat-project", "/", "/srv/checkout"])(
    "accepts %j",
    (projectRoot) => {
      expect(validateProjectRoot(candidateWith({ projectRoot }))).toStrictEqual(
        [],
      );
    },
  );

  it.each(["", "qat-project", "./qat-project", "C:/checkout"])(
    "refuses the relative root %j",
    (projectRoot) => {
      expect(
        codes(validateProjectRoot(candidateWith({ projectRoot }))),
      ).toStrictEqual(["project-root-not-absolute"]);
    },
  );

  it.each([
    ["/tmp//qat", "a repeated separator"],
    ["/tmp\\qat", "a backslash"],
    ["/tmp/\0qat", "a NUL byte"],
    ["/tmp/../qat", "a parent segment"],
    ["/tmp/./qat", "a current-directory segment"],
  ])("refuses %j because it contains %s", (projectRoot) => {
    expect(
      codes(validateProjectRoot(candidateWith({ projectRoot }))),
    ).toStrictEqual(["project-root-unsafe"]);
  });

  it("accepts a root at exactly the length limit and refuses one character more", () => {
    expect(
      validateProjectRoot(
        candidateWith({
          projectRoot: pathOfLength(EXECUTION_LIMITS.maxPathLength),
        }),
      ),
    ).toStrictEqual([]);
    expect(
      codes(
        validateProjectRoot(
          candidateWith({
            projectRoot: pathOfLength(EXECUTION_LIMITS.maxPathLength + 1),
          }),
        ),
      ),
    ).toStrictEqual(["project-root-unsafe"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Environment                                                                 */
/* -------------------------------------------------------------------------- */

describe("validateEnvironment", () => {
  it("accepts the resolved default candidate", () => {
    expect(validateEnvironment(makeCandidate())).toStrictEqual([]);
  });

  it("refuses a missing environment", () => {
    expect(
      codes(validateEnvironment(candidateWith({ environment: "" }))),
    ).toStrictEqual(["environment-missing"]);
  });

  it.each([
    ["1staging"],
    ["staging env"],
    ["staging--eu"],
    ["staging/eu"],
    ["a".repeat(EXECUTION_LIMITS.maxTokenLength + 1)],
  ])("refuses the environment name %j", (environment) => {
    expect(
      codes(validateEnvironment(candidateWith({ environment }))),
    ).toStrictEqual(["environment-id-invalid"]);
  });

  it.each(["a-b", "a_b", "a".repeat(EXECUTION_LIMITS.maxTokenLength)])(
    "accepts the environment name %j",
    (environment) => {
      expect(validateEnvironment(candidateWith({ environment }))).toStrictEqual(
        [],
      );
    },
  );

  it.each([
    ["https://staging.example.test"],
    ["http://localhost:8080/app?q=1"],
  ])("accepts the base URL %j", (baseUrl) => {
    const candidate = candidateWith({
      resolvedEnvironment: stagingEnvironment({ baseUrl }),
    });

    expect(validateEnvironment(candidate)).toStrictEqual([]);
  });

  it.each([["ftp://example.test"], ["not-a-url"], ["//example.test"]])(
    "refuses the base URL %j",
    (baseUrl) => {
      const candidate = candidateWith({
        resolvedEnvironment: stagingEnvironment({ baseUrl }),
      });

      expect(codes(validateEnvironment(candidate))).toStrictEqual([
        "environment-base-url-invalid",
      ]);
    },
  );

  it.each([["https://user:pass@example.test"], ["https://user@example.test"]])(
    "refuses credentials embedded in %j",
    (baseUrl) => {
      const candidate = candidateWith({
        resolvedEnvironment: stagingEnvironment({ baseUrl }),
      });

      expect(codes(validateEnvironment(candidate))).toStrictEqual([
        "environment-base-url-has-credentials",
      ]);
    },
  );

  it("checks nothing about a base URL when no environment was resolved", () => {
    expect(
      validateEnvironment(candidateWith({ resolvedEnvironment: null })),
    ).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Mode and browser                                                            */
/* -------------------------------------------------------------------------- */

describe("validateExecutionShape", () => {
  it("accepts the resolved default candidate", () => {
    expect(validateExecutionShape(makeCandidate())).toStrictEqual([]);
  });

  it.each(["headed", "HEADLESS", "visible", ""])(
    "refuses the mode %j",
    (mode) => {
      expect(
        codes(validateExecutionShape(candidateWith({ mode }))),
      ).toStrictEqual(["mode-invalid"]);
    },
  );

  it("names the modes this domain actually uses", () => {
    const [issue] = validateExecutionShape(candidateWith({ mode: "headed" }));

    // The message is built from `EXECUTION_MODES`, so it cannot drift into saying "headed" — a word this vocabulary does
    // not contain, and one a user would reasonably try next.
    expect(issue?.message).toContain(ExecutionMode.Headless);
    expect(issue?.message).toContain(ExecutionMode.Interactive);
  });

  it.each([
    [{ name: "" }],
    [{ name: "chrome beta" }],
    [{ name: "a".repeat(EXECUTION_LIMITS.maxTokenLength + 1) }],
  ])("refuses the browser %j", (browser) => {
    expect(
      codes(
        validateExecutionShape(
          candidateWith({ browser: { ...browser, channel: null } }),
        ),
      ),
    ).toStrictEqual(["browser-name-invalid"]);
  });

  it("refuses a channel on Electron", () => {
    expect(
      codes(
        validateExecutionShape(
          candidateWith({ browser: { name: "electron", channel: "canary" } }),
        ),
      ),
    ).toStrictEqual(["browser-channel-not-supported"]);
  });

  it("accepts a channel on a browser that has them", () => {
    expect(
      validateExecutionShape(
        candidateWith({ browser: { name: "chrome", channel: "canary" } }),
      ),
    ).toStrictEqual([]);
  });

  it("refuses a malformed channel before asking whether the browser supports one", () => {
    const issues = validateExecutionShape(
      candidateWith({
        browser: { name: "electron", channel: "not a channel" },
      }),
    );

    expect(codes(issues)).toStrictEqual(["browser-channel-invalid"]);
  });

  it("reports the mode and the browser in one pass", () => {
    const issues = validateExecutionShape(
      candidateWith({ mode: "headed", browser: { name: "", channel: null } }),
    );

    expect(codes(issues)).toStrictEqual([
      "mode-invalid",
      "browser-name-invalid",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* Specification selection                                                     */
/* -------------------------------------------------------------------------- */

describe("validateSpecSelection", () => {
  it('accepts the default "all" selection without inspecting anything', () => {
    expect(validateSpecSelection(makeCandidate())).toStrictEqual([]);
  });

  it.each([
    [{ kind: "suite", suite: "smoke" }],
    [{ kind: "spec", specPattern: "cypress/e2e/login.cy.ts" }],
    [{ kind: "spec", specPattern: "cypress/e2e/**/*.cy.ts" }],
    [{ kind: "specs", specPatterns: specificationPatterns(3) }],
  ] as const)("accepts %j", (specSelection) => {
    expect(
      validateSpecSelection(candidateWith({ specSelection })),
    ).toStrictEqual([]);
  });

  it.each([
    [{ kind: "spec", specPattern: "../secrets.cy.ts" }],
    [{ kind: "spec", specPattern: "/etc/passwd" }],
    [{ kind: "spec", specPattern: "C:/e2e/login.cy.ts" }],
    [{ kind: "spec", specPattern: "cypress/e2e/{a,b}.cy.ts" }],
    [{ kind: "spec", specPattern: "cypress/e2e/a**/b.cy.ts" }],
    [{ kind: "spec", specPattern: "cypress/e2e/login.cy.ts; rm -rf /" }],
    [{ kind: "spec", specPattern: "" }],
    [{ kind: "suite", suite: ".." }],
  ] as const)("refuses %j", (specSelection) => {
    expect(
      codes(validateSpecSelection(candidateWith({ specSelection }))),
    ).toStrictEqual(["specification-invalid"]);
  });

  it("refuses a list selection with nothing in it", () => {
    expect(
      codes(
        validateSpecSelection(
          candidateWith({ specSelection: { kind: "specs", specPatterns: [] } }),
        ),
      ),
    ).toStrictEqual(["specification-selection-empty"]);
  });

  it("accepts exactly the selection limit and refuses one more", () => {
    const atLimit = {
      kind: "specs",
      specPatterns: specificationPatterns(EXECUTION_LIMITS.maxSpecifications),
    } as const;
    const overLimit = {
      kind: "specs",
      specPatterns: specificationPatterns(
        EXECUTION_LIMITS.maxSpecifications + 1,
      ),
    } as const;

    expect(
      validateSpecSelection(candidateWith({ specSelection: atLimit })),
    ).toStrictEqual([]);
    expect(
      codes(validateSpecSelection(candidateWith({ specSelection: overLimit }))),
    ).toStrictEqual(["specification-count-exceeded"]);
  });

  it("refuses a repeated selector", () => {
    const issues = validateSpecSelection(
      candidateWith({
        specSelection: {
          kind: "specs",
          specPatterns: ["cypress/e2e/login.cy.ts", "cypress/e2e/login.cy.ts"],
        },
      }),
    );

    expect(codes(issues)).toStrictEqual(["specification-duplicate"]);
    expect(issues[0]?.path).toBe("specSelection.specPatterns[1]");
  });

  it("accepts a selector at the length limit and refuses one character more", () => {
    const atLimit = "a".repeat(EXECUTION_LIMITS.maxPathLength);
    const overLimit = "a".repeat(EXECUTION_LIMITS.maxPathLength + 1);

    expect(
      validateSpecSelection(
        candidateWith({
          specSelection: { kind: "spec", specPattern: atLimit },
        }),
      ),
    ).toStrictEqual([]);
    expect(
      codes(
        validateSpecSelection(
          candidateWith({
            specSelection: { kind: "spec", specPattern: overLimit },
          }),
        ),
      ),
    ).toStrictEqual(["specification-invalid"]);
  });
});

/* -------------------------------------------------------------------------- */
/* Cypress configuration file                                                  */
/* -------------------------------------------------------------------------- */

describe("validateCypressConfigurationFile", () => {
  it("accepts no override at all", () => {
    expect(
      validateCypressConfigurationFile(
        candidateWith({ cypressConfigFile: null }),
      ),
    ).toStrictEqual([]);
  });

  it("accepts a file inside the project with a loadable extension", () => {
    expect(
      validateCypressConfigurationFile(
        candidateWith({
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
        }),
      ),
    ).toStrictEqual([]);
  });

  it("accepts a root written with a trailing separator", () => {
    expect(
      validateCypressConfigurationFile(
        candidateWith({
          projectRoot: "/tmp/qat-project/",
          cypressConfigFile: "/tmp/qat-project/cypress.config.ts",
        }),
      ),
    ).toStrictEqual([]);
  });

  it("refuses a relative path", () => {
    expect(
      codes(
        validateCypressConfigurationFile(
          candidateWith({ cypressConfigFile: "cypress.config.ts" }),
        ),
      ),
    ).toStrictEqual(["cypress-config-file-not-absolute"]);
  });

  it("refuses a file outside the project root", () => {
    expect(
      codes(
        validateCypressConfigurationFile(
          candidateWith({ cypressConfigFile: "/etc/cypress.config.ts" }),
        ),
      ),
    ).toStrictEqual(["cypress-config-file-outside-project"]);
  });

  it("refuses a prefix that merely resembles the root", () => {
    // `/tmp/qat-project-other` starts with the root's characters but is not inside it. The check appends a separator for
    // exactly this reason.
    expect(
      codes(
        validateCypressConfigurationFile(
          candidateWith({
            cypressConfigFile: "/tmp/qat-project-other/cypress.config.ts",
          }),
        ),
      ),
    ).toStrictEqual(["cypress-config-file-outside-project"]);
  });

  it.each([["yaml"], ["json5"], ["toml"]])(
    "refuses a .%s file",
    (extension) => {
      expect(
        codes(
          validateCypressConfigurationFile(
            candidateWith({
              cypressConfigFile: `/tmp/qat-project/cypress.config.${extension}`,
            }),
          ),
        ),
      ).toStrictEqual(["cypress-config-file-extension"]);
    },
  );

  it("skips the check when the project root itself was refused", () => {
    // A prefix check against an untrustworthy root would report a second, misleading failure.
    expect(
      validateCypressConfigurationFile(
        candidateWith({
          projectRoot: "relative",
          cypressConfigFile: "/etc/cypress.config.ts",
        }),
      ),
    ).toStrictEqual([]);
  });
});

/* -------------------------------------------------------------------------- */
/* Arguments                                                                   */
/* -------------------------------------------------------------------------- */

describe("validateArguments", () => {
  it("accepts no arguments and a well-formed pair", () => {
    expect(validateArguments(makeCandidate())).toStrictEqual([]);
    expect(
      validateArguments(
        candidateWith({
          arguments: [argument("--tag", "smoke"), argument("--parallel")],
        }),
      ),
    ).toStrictEqual([]);
  });

  it("refuses a flag that was never approved", () => {
    expect(
      codes(
        validateArguments(candidateWith({ arguments: [argument("--dev")] })),
      ),
    ).toStrictEqual(["argument-unknown"]);
  });

  it("refuses a reserved flag that reached the candidate by another route", () => {
    // Pairing rejects these, but the schema is the schema: a candidate assembled by a future transport must not be able
    // to bypass the allow-list by skipping the parser.
    expect(
      codes(
        validateArguments(
          candidateWith({ arguments: [argument("--spec", "cypress/e2e")] }),
        ),
      ),
    ).toStrictEqual(["argument-reserved"]);
  });

  it("refuses a valued flag without a value, and a switch with one", () => {
    expect(
      codes(
        validateArguments(candidateWith({ arguments: [argument("--tag")] })),
      ),
    ).toStrictEqual(["argument-value-missing"]);
    expect(
      codes(
        validateArguments(
          candidateWith({ arguments: [argument("--parallel", "true")] }),
        ),
      ),
    ).toStrictEqual(["argument-value-unexpected"]);
  });

  it.each([["has;semicolon"], ['has"quote'], ["has space".repeat(40)]])(
    "refuses the value %j",
    (value) => {
      expect(
        codes(
          validateArguments(
            candidateWith({ arguments: [argument("--tag", value)] }),
          ),
        ),
      ).toStrictEqual(["argument-value-invalid"]);
    },
  );

  it("accepts a value at the pattern limit and refuses one character more", () => {
    expect(
      validateArguments(
        candidateWith({ arguments: [argument("--group", "a".repeat(64))] }),
      ),
    ).toStrictEqual([]);
    expect(
      codes(
        validateArguments(
          candidateWith({ arguments: [argument("--group", "a".repeat(65))] }),
        ),
      ),
    ).toStrictEqual(["argument-value-invalid"]);
  });

  it("refuses a repeated flag", () => {
    expect(
      codes(
        validateArguments(
          candidateWith({
            arguments: [argument("--tag", "smoke"), argument("--tag", "ci")],
          }),
        ),
      ),
    ).toStrictEqual(["argument-duplicate"]);
  });

  it("refuses more arguments than the limit allows", () => {
    const tooMany = Array.from(
      { length: EXECUTION_LIMITS.maxArguments + 1 },
      () => argument("--parallel"),
    );

    expect(
      codes(validateArguments(candidateWith({ arguments: tooMany }))),
    ).toContain("argument-count-exceeded");
  });
});

/* -------------------------------------------------------------------------- */
/* Options                                                                     */
/* -------------------------------------------------------------------------- */

describe("validateOptions", () => {
  it("accepts the resolved default candidate", () => {
    expect(validateOptions(makeCandidate())).toStrictEqual([]);
  });

  it.each<[number, readonly string[]]>([
    [EXECUTION_LIMITS.minTimeoutMs, []],
    [EXECUTION_LIMITS.maxTimeoutMs, []],
    [EXECUTION_LIMITS.minTimeoutMs - 1, ["timeout-out-of-range"]],
    [EXECUTION_LIMITS.maxTimeoutMs + 1, ["timeout-out-of-range"]],
    [1_500.5, ["timeout-out-of-range"]],
  ])("judges the budget %i as %j", (timeoutMs, expected) => {
    // The grace is shortened with the budget so that only the field under test can produce an issue.
    const issues = validateOptions(
      candidateWith({
        options: {
          timeoutMs,
          terminationGraceMs: 0,
          retries: 0,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    expect(codes(issues)).toStrictEqual([...expected]);
  });

  it.each<[number, readonly string[]]>([
    [0, []],
    [EXECUTION_LIMITS.maxTerminationGraceMs, []],
    [
      EXECUTION_LIMITS.maxTerminationGraceMs + 1,
      ["termination-grace-out-of-range"],
    ],
    [-1, ["termination-grace-out-of-range"]],
  ])("judges the grace %i as %j", (terminationGraceMs, expected) => {
    const issues = validateOptions(
      candidateWith({
        options: {
          timeoutMs: 900_000,
          terminationGraceMs,
          retries: 0,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    expect(codes(issues)).toStrictEqual([...expected]);
  });

  it("refuses a grace equal to the budget", () => {
    const issues = validateOptions(
      candidateWith({
        options: {
          timeoutMs: 30_000,
          terminationGraceMs: 30_000,
          retries: 0,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    // Equal is refused, not merely greater: a grace that consumes the whole budget leaves nothing to run.
    expect(codes(issues)).toStrictEqual(["termination-grace-exceeds-timeout"]);
  });

  it("does not judge the grace against a budget that is itself invalid", () => {
    const issues = validateOptions(
      candidateWith({
        options: {
          timeoutMs: 1,
          terminationGraceMs: 5_000,
          retries: 0,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    // One fault, not two: the comparison would be meaningless, and a second message would blame the grace for a problem
    // in the budget.
    expect(codes(issues)).toStrictEqual(["timeout-out-of-range"]);
  });

  it.each<[number, readonly string[]]>([
    [0, []],
    [EXECUTION_LIMITS.maxRetries, []],
    [EXECUTION_LIMITS.maxRetries + 1, ["retries-out-of-range"]],
    [-1, ["retries-out-of-range"]],
    [1.5, ["retries-out-of-range"]],
  ])("judges retries %i as %j", (retries, expected) => {
    const issues = validateOptions(
      candidateWith({
        options: {
          timeoutMs: 900_000,
          terminationGraceMs: 0,
          retries,
          failFast: false,
          collectEvidence: false,
        },
      }),
    );

    expect(codes(issues)).toStrictEqual([...expected]);
  });
});

/* -------------------------------------------------------------------------- */
/* Environment variables                                                       */
/* -------------------------------------------------------------------------- */

describe("validateEnvironmentVariables", () => {
  it("accepts no variables and no resolved environment", () => {
    expect(validateEnvironmentVariables(makeCandidate())).toStrictEqual([]);
    expect(
      validateEnvironmentVariables(
        candidateWith({ resolvedEnvironment: null }),
      ),
    ).toStrictEqual([]);
  });

  it("accepts well-formed names from both sources", () => {
    const candidate = candidateWith({
      resolvedEnvironment: stagingEnvironment({
        variables: { API_URL: "https://staging.example.test", REGION: "eu" },
        secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
      }),
    });

    expect(validateEnvironmentVariables(candidate)).toStrictEqual([]);
  });

  it.each([
    ["api-url"],
    ["1VAR"],
    ["API URL"],
    ["A".repeat(EXECUTION_LIMITS.maxEnvironmentVariableNameLength + 1)],
  ])("refuses the variable name %j", (name) => {
    const candidate = candidateWith({
      resolvedEnvironment: stagingEnvironment({
        variables: { [name]: "value" },
      }),
    });

    expect(codes(validateEnvironmentVariables(candidate))).toStrictEqual([
      "environment-variable-name-invalid",
    ]);
  });

  it("refuses a variable in the reserved namespace", () => {
    const candidate = candidateWith({
      resolvedEnvironment: stagingEnvironment({
        variables: { CYPRESS_baseUrl: "https://x.test" },
      }),
    });

    expect(codes(validateEnvironmentVariables(candidate))).toStrictEqual([
      "environment-variable-reserved",
    ]);
  });

  it("refuses a name declared as both a variable and a secret", () => {
    // The case a record cannot prevent: each source is keyed, so the collision is only visible across them — and the
    // adapter would set the variable twice, with the last write winning silently.
    const candidate = candidateWith({
      resolvedEnvironment: stagingEnvironment({
        variables: { API_TOKEN: "plain" },
        secrets: resolvedSecrets({ API_TOKEN: "secret" }),
      }),
    });

    expect(codes(validateEnvironmentVariables(candidate))).toStrictEqual([
      "environment-variable-duplicate",
    ]);
  });

  it("accepts exactly the limit and refuses one more", () => {
    const atLimit = Object.fromEntries(
      Array.from(
        { length: EXECUTION_LIMITS.maxEnvironmentVariables },
        (_, index) => [`VAR_${index}`, "x"],
      ),
    );
    const overLimit = { ...atLimit, ONE_TOO_MANY: "x" };

    expect(
      validateEnvironmentVariables(
        candidateWith({
          resolvedEnvironment: stagingEnvironment({ variables: atLimit }),
        }),
      ),
    ).toStrictEqual([]);
    expect(
      codes(
        validateEnvironmentVariables(
          candidateWith({
            resolvedEnvironment: stagingEnvironment({ variables: overLimit }),
          }),
        ),
      ),
    ).toStrictEqual(["environment-variable-count-exceeded"]);
  });

  it("counts variables and secrets together", () => {
    const variables = Object.fromEntries(
      Array.from(
        { length: EXECUTION_LIMITS.maxEnvironmentVariables },
        (_, index) => [`VAR_${index}`, "x"],
      ),
    );
    const secrets = resolvedSecrets({ API_TOKEN: "super-secret" });

    expect(
      codes(
        validateEnvironmentVariables(
          candidateWith({
            resolvedEnvironment: stagingEnvironment({ variables, secrets }),
          }),
        ),
      ),
    ).toStrictEqual(["environment-variable-count-exceeded"]);
  });
});

/* -------------------------------------------------------------------------- */
/* The composite                                                               */
/* -------------------------------------------------------------------------- */

describe("validateExecutionCandidate", () => {
  it("accepts the resolved default candidate", () => {
    expect(validateExecutionCandidate(makeCandidate())).toStrictEqual([]);
  });

  it("reports every fault, in the documented order", () => {
    const broken = candidateWith({
      executionId: "short",
      projectRoot: "/tmp//qat",
      environment: "",
      mode: "headed",
      specSelection: { kind: "specs", specPatterns: [] },
      cypressConfigFile: "cypress.config.ts",
      arguments: [argument("--dev")],
      options: {
        timeoutMs: 999,
        terminationGraceMs: 1_000,
        retries: 42,
        failFast: false,
        collectEvidence: false,
      },
      resolvedEnvironment: stagingEnvironment({
        variables: { "bad-name": "x" },
      }),
    });

    expect(codes(validateExecutionCandidate(broken))).toStrictEqual([
      "execution-id-invalid",
      "project-root-unsafe",
      "environment-missing",
      "mode-invalid",
      "specification-selection-empty",
      "cypress-config-file-not-absolute",
      "argument-unknown",
      "timeout-out-of-range",
      "retries-out-of-range",
      "environment-variable-name-invalid",
    ]);
  });

  it("returns a frozen array", () => {
    expect(Object.isFrozen(validateExecutionCandidate(makeCandidate()))).toBe(
      true,
    );
    expect(
      Object.isFrozen(
        validateExecutionCandidate(candidateWith({ executionId: "" })),
      ),
    ).toBe(true);
  });

  it("is deterministic for the same candidate", () => {
    const broken = candidateWith({ executionId: "", mode: "headed" });

    expect(validateExecutionCandidate(broken)).toStrictEqual(
      validateExecutionCandidate(broken),
    );
  });
});
