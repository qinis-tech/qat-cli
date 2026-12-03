/**
 * Integration tests for the execution request contract, assembled.
 *
 * This file exists to answer the question a unit test cannot: does the contract behave the same way when it is fed by the
 * real assembly, against a real directory, with the real clock seam — and does describing a run leave any trace?
 *
 * What is *real* here: the composition root, the logger, the in-memory repository, the filesystem, and a temporary project
 * directory containing an actual `cypress.config.ts`. What is not needed: a running Cypress, a database, a network, or a
 * mocked module. The request contract is a pure value transformation, so the only machine fact it consumes is time.
 *
 * The assertions worth reading carefully are the three at the end: a request that is built writes nothing and records
 * nothing, a request that is refused likewise, and a project with no QAT configuration is still a project a run can be
 * described for. Those are the observable form of "invalid input is rejected before the framework launches", and of the
 * distinction between *not configured* and *cannot run*.
 */
import { mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  FIXED_TIMESTAMP,
  issueCodes,
  makeInput,
  resolvedSecrets,
  stagingEnvironment,
  type MakeInputOverrides,
} from "../../helpers/execution-request.js";

import { createApplication } from "~/app/composition.js";
import type { Application } from "~/app/contracts.js";
import type { Clock } from "~/core/application/ports.js";
import { createExecutionRequestBuilder } from "~/execution/application/build.js";
import type { ExecutionRequestOutcome } from "~/execution/domain/contracts.js";
import {
  toCoreExecutionRequest,
  toExecutionMetadata,
} from "~/execution/domain/request.js";

/** The clock handed to the assembly, so the builder and any duration the run later reports share one source. */
const clock: Clock = Object.freeze({
  now: () => new Date(FIXED_TIMESTAMP),
  monotonicMs: () => 0,
});

/** A destination that discards: the assembly always wants somewhere to write, and no test here asserts on log lines. */
const discard = { write: () => undefined };

const CONFIG_FILE = "cypress.config.ts";

let projectRoot: string;
let application: Application;

beforeEach(async () => {
  projectRoot = await mkdtemp(join(tmpdir(), "qat-execution-"));
  await writeFile(
    join(projectRoot, CONFIG_FILE),
    "export default {};\n",
    "utf8",
  );

  application = createApplication({
    clock,
    // `fatal` rather than a fake logger: the assembly must be the real one, and this keeps its output out of the test log
    // without substituting the thing under integration.
    logLevel: "fatal",
    logDestination: discard,
    environment: {},
  });
});

afterEach(async () => {
  await application.dispose();
  await rm(projectRoot, { recursive: true, force: true });
});

/**
 * Builds against the temporary project, with the same clock the application was assembled with.
 *
 * The `user` overrides are merged rather than replaced: a test that wants to vary one option should not silently lose the
 * configuration-file selection, which would turn an assertion about timeouts into an assertion about a project that has
 * no Cypress configuration at all.
 */
function build(overrides: MakeInputOverrides = {}): ExecutionRequestOutcome {
  const input = makeInput({
    projectRoot,
    ...overrides,
    user: {
      cypressConfigFile: join(projectRoot, CONFIG_FILE),
      ...overrides.user,
    },
  });

  return createExecutionRequestBuilder(clock)(input);
}

describe("execution request composition", () => {
  it("builds a request against a real project root using the assembly clock", () => {
    const outcome = build();

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;

    expect(outcome.request.requestedAt).toBe(FIXED_TIMESTAMP);
    expect(outcome.request.projectRoot).toBe(projectRoot);
    expect(outcome.request.cypressConfigFile).toBe(
      join(projectRoot, CONFIG_FILE),
    );
    expect(Object.isFrozen(outcome.request)).toBe(true);
  });

  it("accepts a configuration file that really exists inside that root", async () => {
    // The schema checks shape, not existence — so the test proves the two agree: a path the schema accepts is a path the
    // assembly's own read-only inspector confirms.
    const inspection = await application.files.inspect(
      join(projectRoot, CONFIG_FILE),
    );

    expect(inspection?.isFile).toBe(true);
    expect(build().ok).toBe(true);
  });

  it("builds for a project the assembly has no configuration for", async () => {
    const inspection = await application.configuration.inspect(projectRoot);

    // "Not configured" is a supported state, not a refusal: a run can be described for a project that has never been
    // initialised, which is the difference between *missing configuration* and *cannot run*.
    expect(inspection.state).toBe("missing");
    expect(build().ok).toBe(true);
  });

  it("projects metadata that is safe to persist", () => {
    const resolved = stagingEnvironment({
      variables: { API_URL: "https://staging.example.test" },
      secrets: resolvedSecrets({ API_TOKEN: "super-secret" }),
    });

    const outcome = build({ environment: { id: "staging", resolved } });
    if (!outcome.ok)
      throw new Error(
        `expected a valid request: ${issueCodes(outcome).join(", ")}`,
      );

    const metadata = toExecutionMetadata(outcome.request);
    const serialised = JSON.stringify(metadata);

    expect(metadata.environment.id).toBe("staging");
    expect(metadata.secrets).toStrictEqual({ count: 1, names: ["API_TOKEN"] });
    expect(serialised).not.toContain("super-secret");
    // Round-trip equality is the property a SQLite row and a `--json` document both need from a projection.
    expect(JSON.parse(serialised)).toStrictEqual(metadata);
  });

  it("hands a framework-agnostic request to the shared domain", () => {
    const outcome = build({
      user: { browser: { name: "chrome", channel: "canary" } },
    });
    if (!outcome.ok)
      throw new Error(
        `expected a valid request: ${issueCodes(outcome).join(", ")}`,
      );

    const core = toCoreExecutionRequest(
      outcome.request,
      new AbortController().signal,
    );

    expect(core.executionId).toBe(outcome.request.executionId);
    expect(core.environment).toBe("staging");
    // The documented loss: core models a browser as one string, and the adapter reads the channel from this module.
    expect(core.browser).toBe("chrome");
    expect(core.signal).toBeInstanceOf(AbortSignal);
  });

  it("writes nothing and records nothing when a request is built", async () => {
    expect(build().ok).toBe(true);

    // The only file in the project is the one the test wrote. No probe file, no report directory, no evidence directory —
    // describing a run must not touch the project it describes.
    expect(await readdir(projectRoot)).toStrictEqual([CONFIG_FILE]);
    expect(await application.repository.list({ limit: 10 })).toStrictEqual([]);
  });

  it("writes nothing and records nothing when a request is refused", async () => {
    const refused = build({ user: { timeoutMs: 999 } });

    expect(issueCodes(refused)).toStrictEqual(["timeout-out-of-range"]);
    expect(await readdir(projectRoot)).toStrictEqual([CONFIG_FILE]);
    expect(await application.repository.list({ limit: 10 })).toStrictEqual([]);
  });

  it("is deterministic through the assembly", () => {
    // Two builds from the same clock and the same input must produce identical values: nothing on this path reads a
    // counter, a random identifier or the current time behind the caller's back.
    expect(build()).toStrictEqual(build());
  });
});
