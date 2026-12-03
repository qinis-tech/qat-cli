import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterAll, describe, expect, it } from "vitest";

import {
  temporaryProject,
  temporaryWarningProject,
  temporaryWorkspaceMember,
} from "./fixtures.js";
import {
  qat,
  removeTemporaryDirectories,
  snapshot,
  temporaryDirectory,
} from "./harness.js";

import {
  OUTPUT_DEFAULTS,
  SecretSource,
  SUPPORTED_CONFIG_VERSION,
} from "~/config/schema/index.js";
import { CheckCategory } from "~/core/application/checks.js";
import { ExitCode } from "~/core/errors/index.js";
import { CHECKS } from "~/diagnostics/checks/rules.js";

/**
 * The one command, from the outside.
 *
 * One file for one command's observable surface: what it reports, what it exits with, what the machine-readable document
 * contains, and which options it accepts. A reader asking "what does `doctor` do" should not have to join three files.
 *
 * ## Two sections, from two layers
 *
 * The report is the assessment's summary and findings (`QAT-D`, `QAT-V`), followed by the catalogue's outcomes (`QAT-H` on
 * the checks that produced a finding). They are two layers on purpose: the assessment answers "is this directory usable at
 * all", the catalogue answers "are the conditions a run depends on actually met", and either can block. The exit status is
 * the union.
 *
 * ## What this file asserts about the machine, and what it refuses to
 *
 * One check reads the *real* interpreter and compares it with `engines.node`. So on a build whose declared range excludes
 * the Node running the suite, a clean project legally reports `QAT-H001` and exits non-zero — and an assertion that it does
 * not would be asserting the range, from a file about the command.
 *
 * The gate makes that sharper than it used to be: `readiness` is now decided from the project's shape **and** the checks'
 * outcomes, so a clean fixture's verdict is no longer knowable from this file's fixtures alone. Every case therefore
 * asserts the printed verdict *agrees with the document's own verdict*, and asserts the assessment's findings lists
 * separately and strictly. That holds on every interpreter, which is the point.
 *
 * If these cases look surprising, the thing to look at is `package.json#engines.node` — not this file. The compatibility
 * suites and the contract test over the engine range own that decision.
 *
 * ## What changed shape, and why the assertions look different
 *
 * The command reports a project rather than describing one, so a project condition is no longer an error. Findings are
 * printed on standard output with their codes, and the exit status carries the failure. `stderr` is therefore clean for
 * every project condition — asserted deliberately, because it is what lets a caller distinguish "this command found
 * something to say" from "this command broke".
 */
afterAll(removeTemporaryDirectories);

/** The three words a verdict can be. Asserted as a closed set so the field cannot become "some string". */
const VERDICTS: readonly string[] = ["ready", "ready-with-warnings", "blocked"];

/** The `--json` document `doctor` writes, narrowed to the fields these assertions read. */
interface DoctorDocument {
  /** The run's verdict, printed from the execute gate and derived by the same function that decides the exit status. */
  verdict?: string;
  assessment?: {
    diagnosis?: {
      identity?: {
        name?: string;
        packageMetadata?: string;
        declaredWorkspaces?: string[];
      };
      framework?: {
        declaration?: { section?: string; range?: string };
        installation?: { version?: string; source?: string };
        configuration?: string;
      };
      detection?: string;
      compatibility?: string;
    };
    findings?: readonly DoctorFinding[];
    gates?: {
      execute?: {
        readiness?: string;
        blocking?: readonly DoctorFinding[];
        warnings?: readonly DoctorFinding[];
      };
    };
    configuration?: {
      reportsDirectory?: { source?: string; absolute?: string };
      evidenceDirectory?: { source?: string; absolute?: string };
      frameworkConfigFile?: { absolute?: string };
      environment?: { origin?: string; name?: string };
    };
  };
  report?: { outcomes?: readonly CheckOutcome[] };
  summary?: {
    total?: number;
    byStatus?: Readonly<Record<string, number>>;
    bySeverity?: Readonly<Record<string, number>>;
    byCategory?: Readonly<Record<string, number>>;
    blocking?: number;
  };
}

interface DoctorFinding {
  readonly code?: string;
  readonly severity?: string;
  readonly path?: string;
}

/** One catalogue outcome, as the document carries it. */
interface CheckOutcome {
  readonly check?: string;
  readonly category?: string;
  readonly severity?: string;
  readonly status?: string;
  readonly finding?: { readonly code?: string };
}

/**
 * The value printed beside a label.
 *
 * Named `valueOfLabel` rather than `valueOf`, which it was: `valueOf` already means something on every object in the
 * language, so a module-level function by that name reads as a mistake and is invisible in a search for its own call
 * sites.
 *
 * The value begins one column past the wider of the label and the column width. Kept in step with the presenter by the unit
 * suite, which pins the format with literal strings — this file reads values rather than re-asserting spacing.
 *
 * The trailing space is part of the match, not decoration. `find` returns the *first* matching line, and `config` appears
 * twice: once in the summary for the framework's configuration file, and once in the output block for its anchored path.
 * Matching on the bare label would also make any label that is a prefix of another silently return the wrong line, which is
 * the kind of failure that reads as a presenter bug.
 */
function valueOfLabel(stdout: string, label: string): string | undefined {
  const line = stdout
    .split("\n")
    .find((candidate) => candidate.startsWith(`${label} `));

  return line === undefined
    ? undefined
    : line.slice(Math.max(label.length, 10) + 1).trim();
}

function parseDocument(stdout: string): DoctorDocument {
  // `JSON.parse` returns `any`; routing it through `unknown` keeps the cast honest and keeps an untyped value from
  // travelling any further than this function.
  const parsed: unknown = JSON.parse(stdout);

  return parsed as DoctorDocument;
}

/** A configuration requiring nothing beyond the two fields with no default. */
function minimalConfig(): string {
  return JSON.stringify({
    version: SUPPORTED_CONFIG_VERSION,
    framework: "cypress",
  });
}

/** The catalogue's outcomes, whatever the report carries. */
function outcomesOf(document: DoctorDocument): readonly CheckOutcome[] {
  return document.report?.outcomes ?? [];
}

/**
 * The exit status the two layers imply.
 *
 * `blocked` is read from the gate's `readiness`, which is the one field that already reconciles the project's shape with
 * the checks' outcomes — a gate blocked by a failed check can have an empty `blocking` list, so a function that counted
 * findings would miss it.
 *
 * `warned` is read from the **outcomes only**, and that asymmetry is deliberate: the command applies strictness through
 * `blocksRun`, which reads the run's report and therefore the catalogue's outcomes. An assessment warning (`QAT-D010`, say)
 * is advice about the project and never fails a strict run, so counting the gate's `warnings` here would make this function
 * disagree with the command on exactly the fixtures strict mode exists for.
 *
 * Stating the contract as a function is what keeps this file about the command rather than about the interpreter: every case
 * compares the process against this, so none of them encodes a runtime verdict.
 */
function impliedExitCode(
  document: DoctorDocument,
  options: { readonly strict?: boolean } = {},
): ExitCode {
  const blocked = document.assessment?.gates?.execute?.readiness === "blocked";

  const warned = outcomesOf(document).some(
    (outcome) => outcome.status === "warned",
  );

  const refused = blocked || (options.strict === true && warned);

  return refused ? ExitCode.InvalidInput : ExitCode.Success;
}

/** The file a spec would create if anything imported it. Checked in two places — see the case that uses it. */
const EXECUTION_MARKER = "qat-executed-a-test.txt";

describe("doctor", () => {
  describe("the report", () => {
    it("reports a supported project and exits according to the report", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--json"]);
      const document = parseDocument(result.stdout);

      // Labelled lines in the summary, read by label rather than by substring.
      const human = await qat(["doctor", root]);

      expect(valueOfLabel(human.stdout, "project")).toBe("demo");
      expect(valueOfLabel(human.stdout, "root")).toBe(root);
      expect(valueOfLabel(human.stdout, "package")).toBe("present");
      expect(valueOfLabel(human.stdout, "framework")).toBe(
        "cypress 13.15.0 (project install)",
      );
      expect(valueOfLabel(human.stdout, "declared")).toBe(
        "devDependencies (^13.15.0)",
      );
      expect(valueOfLabel(human.stdout, "config")).toBe("cypress.config.ts");
      expect(valueOfLabel(human.stdout, "detection")).toBe("detected");
      expect(valueOfLabel(human.stdout, "compatibility")).toBe("consistent");

      // The assessment found nothing to block or advise about — asserted on the *lists*, which are a property of the
      // project and hold on every interpreter.
      expect(document.assessment?.gates?.execute?.blocking).toStrictEqual([]);
      expect(document.assessment?.gates?.execute?.warnings).toStrictEqual([]);

      // The printed verdict is compared with the document's, not with a literal: the gate also judges the interpreter,
      // so `ready` here would be an assertion about `engines.node` rather than about the command.
      expect(valueOfLabel(human.stdout, "result")).toBe(document.verdict);
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("reports a project with warnings, and keeps the assessment's verdict separate from the checks'", async () => {
      const root = await temporaryWarningProject();

      // Two runs of one fixture: the document for the facts, the human form for the line. Reading a label off a `--json`
      // run is what the previous version of this test did, and it returned undefined because JSON has no labelled lines.
      const human = await qat(["doctor", root]);
      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // A warning is advice, not a failure — asserted on the *assessment*, which is the layer that decides it.
      expect(document.assessment?.gates?.execute?.blocking).toStrictEqual([]);
      expect(
        document.assessment?.gates?.execute?.warnings?.map((f) => f.code),
      ).toStrictEqual(["QAT-D010"]);

      // And the human summary prints what the gate concluded, rather than recomputing it.
      expect(valueOfLabel(human.stdout, "result")).toBe(document.verdict);
      expect(human.stdout).toContain("QAT-D010 warning");
      expect(human.exitCode).toBe(impliedExitCode(document));
    });

    it("reports a workspace member with a hoisted install as undeclared in the package itself", async () => {
      const { member } = await temporaryWorkspaceMember();

      const result = await qat(["doctor", member, "--json"]);
      const document = parseDocument(result.stdout);

      // The version came from three directories up; the declaration came from nowhere. Both are true, and neither line
      // could be produced by the other.
      expect(
        document.assessment?.diagnosis?.framework?.installation,
      ).toMatchObject({
        version: "13.15.0",
        source: "workspace",
      });
      expect(
        document.assessment?.diagnosis?.framework?.declaration,
      ).toBeUndefined();
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("writes nothing to standard error when it reports", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);

      // A successful command that also logs to stderr makes a pipeline's error output noise.
      expect(result.stderr).toBe("");
    });
  });

  describe("the health checks", () => {
    it("accounts for every check the catalogue declares", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);

      // The summary counts every check, whether it ran or skipped. A report that omitted the ones that did not run could
      // not be audited, and "we did not look" is the fact a reader most needs to be able to see.
      expect(valueOfLabel(result.stdout, "checks")).toContain(
        `${CHECKS.length} checks`,
      );
    });

    it("prints a block only for a check that produced a finding", async () => {
      const root = await temporaryProject();

      const human = await qat(["doctor", root]);
      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      /**
       * The codes the catalogue concluded on.
       *
       * A check's block is headed by the *diagnostic code* and the status — `QAT-H001 failed` — not by the check's
       * identifier, which is what the skipped blocks carry. Comparing identifiers to printed lines was comparing two
       * different vocabularies.
       */
      const concluded = outcomesOf(document)
        .filter(
          (outcome) =>
            outcome.status === "failed" || outcome.status === "warned",
        )
        .map((outcome) => outcome.finding?.code)
        .filter((code): code is string => code !== undefined)
        .sort();

      /**
       * The same codes, as printed.
       *
       * Matched against `failed|warned` specifically, which is what separates a check block from an assessment finding:
       * the latter is headed `QAT-D002 error`, with a severity rather than a status. Those two words are the whole
       * distinction, and they are also why this assertion cannot be satisfied by the other section's output.
       */
      const printed = human.stdout
        .split("\n")
        .map((line) => /^(QAT-[A-Z]\d{3}) (?:failed|warned)$/.exec(line.trim()))
        .filter((match): match is RegExpExecArray => match !== null)
        .map((match) => match[1] ?? "")
        .sort();

      // The property every other case leans on, stated as an equality rather than as an absence: a satisfied condition is
      // counted and not printed. Asserting "no QAT-H001" would be asserting the range; asserting this holds on any
      // interpreter.
      expect(printed).toStrictEqual(concluded);
    });

    it("names the interpreter this process is actually running", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);

      /**
       * The runtime verdict, as printed.
       *
       * Empty when the check passed — a satisfied condition prints nothing — and the sentence naming the detected version
       * when it did not. Collected rather than branched on, so the assertions below always execute: an `expect` inside an
       * `if` is an assertion that a whole class of run never performs, which is the failure mode this rule exists to
       * prevent.
       */
      const mismatch =
        result.stdout
          .split("\n")
          .find((line) => line.includes("is running, and QAT supports")) ?? "";

      // The summary is present whatever the verdict, so this half is unconditional.
      expect(result.stdout).toContain(`${CHECKS.length} checks`);

      // And this is the half with teeth: when the check reported a mismatch it must name the interpreter running it, and
      // when it reported none the sentence is absent and the disjunction holds. A check comparing against a spawned
      // `node`, a cached value or a default would name something else and fail here — on either kind of machine, which is
      // the point of stating it as one expression.
      expect(
        mismatch === "" ||
          mismatch.includes(`Node ${process.versions.node} is running`),
      ).toBe(true);
    });

    it("keeps its outcome identifiers to the catalogue's own", async () => {
      const root = await temporaryProject();

      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );
      const declared = new Set<string>(CHECKS.map((check) => check.id));

      // Whatever the machine's runtime turns out to be, the report may only speak about checks that exist. An invented
      // identifier would be a finding nobody can look up.
      for (const outcome of outcomesOf(document)) {
        expect(declared.has(outcome.check ?? "")).toBe(true);
      }
    });

    it("counts exactly the outcomes it reports", async () => {
      const root = await temporaryProject();

      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // The arithmetic a consumer trusts: one outcome per check, and a summary that agrees with them. Asserted as an
      // identity rather than against a number, because the number depends on how much evidence this build gathers.
      expect(document.summary?.total).toBe(outcomesOf(document).length);
      expect(document.summary?.total).toBe(CHECKS.length);
    });

    it("says nothing about a check that did not apply, beyond naming it as skipped", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);

      // A skip prints its identifier and a sentence, never a code: there is no finding to carry one. That is what keeps a
      // partially gathered run honest — the reader can see which questions were not asked without being told something is
      // wrong.
      for (const line of result.stdout
        .split("\n")
        .filter((candidate) => candidate.endsWith("skipped"))) {
        expect(line).not.toContain("QAT-");
      }
    });
  });

  describe("the configuration it found", () => {
    it("says nothing about a configuration that is where Cypress expects it", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);
      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // A located, readable module configuration is a satisfied condition and produces no finding, so the assessment
      // contributes no finding block at all. The catalogue's section may still hold the runtime's own verdict, which is a
      // different question — which is why the printed verdict is compared with the document's rather than with a word.
      expect(result.stdout).not.toContain("QAT-D");
      expect(result.stdout).not.toContain("QAT-C");
      expect(valueOfLabel(result.stdout, "result")).toBe(document.verdict);
    });

    it("reports a Cypress project with no configuration file", async () => {
      const root = await temporaryProject({ configured: false });

      const result = await qat(["doctor", root]);

      // Declared but unconfigured: the project is identifiable as Cypress and cannot start. One condition, one status —
      // and this one blocks whatever the interpreter is, because it is a finding on the gate rather than a check outcome.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(valueOfLabel(result.stdout, "result")).toBe("blocked");

      /**
       * `QAT-D002`, from the assessment.
       *
       * Two facts in the remedy matter, and both are asserted against the remedy *line* rather than against the whole
       * output — a `toContain` on all of stdout would pass even if "Create cypress.config.ts" appeared in an unrelated
       * finding's sentence.
       *
       * It names both common extensions, because naming only `.ts` sends a JavaScript project looking for a toolchain it
       * does not need. And it names the directory, because the evidence that chose this branch is "Cypress is installed
       * *here*" — a remedy that said "for Cypress" without saying where was correct and unhelpful, and this pins the
       * improvement so a future reordering of `configurationRemedy` shows up as a failure rather than as a quieter
       * message nobody notices.
       */
      const remedy =
        result.stdout
          .split("\n")
          .find((line) => line.includes("Create cypress.config.ts")) ?? "";

      expect(result.stdout).toContain("QAT-D002 error");
      expect(remedy).toContain("cypress.config.js");
      expect(remedy).toContain(root);
      expect(result.stderr).toBe("");
    });
  });

  describe("where the run would write", () => {
    it("prints the anchored output locations and the environment", async () => {
      const root = await temporaryProject({
        extra: { "qat.config.json": minimalConfig() },
      });

      const result = await qat(["doctor", root, "--json"]);
      const document = parseDocument(result.stdout);

      // The visible consequence of defaulting and anchoring: the reader wrote nothing, and the report says where the run
      // will land. Absolute, and inside the project — never beside the process.
      const human = await qat(["doctor", root]);

      expect(valueOfLabel(human.stdout, "reports")).toBe(
        join(root, OUTPUT_DEFAULTS.reports),
      );
      expect(valueOfLabel(human.stdout, "evidence")).toBe(
        join(root, OUTPUT_DEFAULTS.evidence),
      );
      expect(valueOfLabel(human.stdout, "env")).toContain("none selected");
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("keeps a path the configuration chose", async () => {
      const root = await temporaryProject({
        extra: {
          "qat.config.json": JSON.stringify({
            version: SUPPORTED_CONFIG_VERSION,
            framework: "cypress",
            output: { reports: "artifacts/runs", evidence: "artifacts/proof" },
          }),
        },
      });

      const result = await qat(["doctor", root]);

      expect(valueOfLabel(result.stdout, "reports")).toBe(
        join(root, "artifacts/runs"),
      );
      expect(valueOfLabel(result.stdout, "evidence")).toBe(
        join(root, "artifacts/proof"),
      );
    });

    it("names the environment the configuration selected", async () => {
      const root = await temporaryProject({
        extra: {
          "qat.config.json": JSON.stringify({
            version: SUPPORTED_CONFIG_VERSION,
            framework: "cypress",
            defaultEnvironment: "staging",
            environments: {
              staging: {
                baseUrl: "https://staging.example.test",
                variables: { API_URL: "https://staging.example.test/api" },
                secrets: {
                  API_TOKEN: {
                    from: SecretSource.Environment,
                    name: "QAT_STAGING_API_TOKEN",
                  },
                },
              },
            },
          }),
        },
      });

      const result = await qat(["doctor", root, "--json"]);
      const document = parseDocument(result.stdout);

      // The origin is in the sentence on purpose: an operator who never named an environment should be able to see that
      // the tool took them at their word, rather than assuming it inferred one.
      expect(document.assessment?.configuration?.environment).toMatchObject({
        origin: "configured",
        name: "staging",
      });
      expect(valueOfLabel((await qat(["doctor", root])).stdout, "env")).toBe(
        "staging (from defaultEnvironment)",
      );

      // The report names the environment and stops there. A profile is a committed file that may name credentials; a
      // report that reproduced it would put those names into every log line and pasted issue by default.
      expect(result.stdout).not.toContain("QAT_STAGING_API_TOKEN");
      expect(result.stdout).not.toContain("https://staging.example.test");
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("says nothing about output when the project has no configuration", async () => {
      const root = await temporaryDirectory();

      const result = await qat(["doctor", root]);

      // Not "nowhere", not a placeholder. A project with no configuration has no output location, and inventing one would
      // tell a reader their reports are going somewhere they are not.
      expect(valueOfLabel(result.stdout, "reports")).toBeUndefined();
      expect(valueOfLabel(result.stdout, "evidence")).toBeUndefined();
      expect(result.stderr).toBe("");
    });

    it("says nothing about output when the configuration cannot be read", async () => {
      const root = await temporaryProject({
        extra: {
          "qat.config.json": JSON.stringify({
            version: 2,
            framework: "cypress",
          }),
        },
      });

      const result = await qat(["doctor", root]);

      // Current behaviour, recorded rather than endorsed. An unusable configuration produces no output block, so the
      // report is indistinguishable from a project that was never initialised — unless the configuration checks report it,
      // which is what the catalogue is for. This case exists to make that change a decision rather than an accident.
      expect(valueOfLabel(result.stdout, "reports")).toBeUndefined();
      expect(result.stdout).not.toContain("QAT-C002");
    });
  });

  describe("a blocking condition", () => {
    it("names it, its file and its fix, and reports the failure on standard output", async () => {
      const root = await temporaryProject({
        configured: false,
        extra: { "cypress/cypress.config.ts": "export default {};\n" },
      });

      const result = await qat(["doctor", root]);

      // The case the previous design could not describe: a Cypress project QAT cannot drive, reported rather than thrown.
      // The status still says the command failed, because a caller checking `$?` is entitled to know.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(valueOfLabel(result.stdout, "result")).toBe("blocked");

      // The placement facts doing their job: the explanation says the file exists and is one directory away, rather than
      // telling the reader to create one that is already there.
      expect(result.stdout).toContain("QAT-D002 error");
      expect(result.stdout).toContain("but not where Cypress looks");
      expect(result.stdout).toContain("Move cypress/cypress.config.ts");

      // Two conditions, both true, and neither redundant: one says the project has no configuration it can load, the
      // other says where the configuration it does have is sitting.
      expect(result.stdout).toContain("QAT-V001 error");
      expect(result.stdout).toContain("at:  cypress/cypress.config.ts");
      expect(result.stdout).toContain(
        "fix: Move it to the project root as cypress.config.ts.",
      );

      // The failure *is* the report. Nothing was thrown for a project condition, so standard error stays clean — which is
      // what lets a caller separate "found something to say" from "broke".
      expect(result.stderr).toBe("");
    });

    it("reports a directory that is not a project, with a remedy", async () => {
      const root = await temporaryDirectory();

      const result = await qat(["doctor", root]);

      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(valueOfLabel(result.stdout, "detection")).toBe("not-detected");
      expect(result.stdout).toContain("QAT-D001 error");

      // The remedy here is "you are in the wrong directory, or this project needs Cypress added" — distinct from the
      // remedy for `QAT-D002` (configuration missing), which names `cypress.config.ts`.
      expect(result.stdout).toContain(
        "Run this command in the directory that contains your Cypress tests",
      );
      expect(result.stdout).toContain(
        "add Cypress and a Cypress configuration",
      );

      expect(result.stderr).toBe("");
    });

    it("names a legacy configuration format and the upgrade it needs", async () => {
      const root = await temporaryProject({
        configured: false,
        extra: { "cypress.json": "{}" },
      });

      const result = await qat(["doctor", root]);

      // A Cypress project QAT cannot drive. The remedy is an upgrade, and telling its owner they are in the wrong
      // directory would send them looking for something that is already there.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(result.stdout).toContain("QAT-D004 error");
      expect(result.stdout).toContain("cypress.json");
      expect(result.stdout).toContain(
        "Move the settings into cypress.config.ts",
      );
      expect(result.stdout).toContain(
        "keep the configuration format that release reads",
      );
    });
  });

  describe("the structured document", () => {
    it("emits the assessment itself, for a project that is ready", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--json"]);

      // The published shape of the report, not a presentation of it: a consumer reads the same contract the command read,
      // so a field added to the assessment appears without the document changing.
      const document = parseDocument(result.stdout);

      expect(document.assessment?.diagnosis?.identity?.name).toBe("demo");
      expect(document.assessment?.diagnosis?.detection).toBe("detected");
      expect(document.assessment?.diagnosis?.compatibility).toBe("consistent");
      expect(
        document.assessment?.diagnosis?.framework?.declaration,
      ).toStrictEqual({
        section: "devDependencies",
        range: "^13.15.0",
      });
      expect(
        document.assessment?.diagnosis?.framework?.installation,
      ).toMatchObject({
        version: "13.15.0",
        source: "project",
      });

      // The assessment found nothing to block or advise. `readiness` is deliberately not asserted against a literal: it
      // also reflects the checks, and the checks read this machine.
      expect(document.assessment?.gates?.execute?.blocking).toStrictEqual([]);
      expect(document.verdict).toBe(
        document.assessment?.gates?.execute?.readiness,
      );
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("carries the verdict the exit status is derived from", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--json"]);
      const document = parseDocument(result.stdout);

      // The field a consumer usually wants, and the reason it exists: without it, answering "did this pass" means knowing
      // that readiness lives on the execute gate — and every consumer hard-codes that knowledge slightly differently.
      expect(document.verdict).toBeDefined();
      expect(VERDICTS).toContain(document.verdict);

      // The name of this case promises a derivation, so it asserts one. A verdict that appeared in the document but was
      // not the value the status came from would satisfy every other assertion in this file and be useless to a consumer.
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("carries the catalogue's outcomes and their counts", async () => {
      const root = await temporaryProject();

      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // Two sections, and they are the same data the terminal section was rendered from: one outcome per check, and a
      // summary derived from them by the single aggregator. A consumer that counted for itself would be the third place
      // the totals lived.
      expect(outcomesOf(document)).toHaveLength(CHECKS.length);
      expect(document.summary?.total).toBe(CHECKS.length);
      expect(
        Object.keys(document.summary?.byStatus ?? {}).sort(),
      ).toStrictEqual(["failed", "passed", "skipped", "warned"]);
    });

    it("carries the resolved configuration, so a consumer need not resolve it again", async () => {
      const root = await temporaryProject({
        extra: { "qat.config.json": minimalConfig() },
      });

      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // A consumer reading the document gets the same anchors the command printed, from the same resolution — one read of
      // one tree, not two.
      expect(
        document.assessment?.configuration?.reportsDirectory?.absolute,
      ).toBe(join(root, OUTPUT_DEFAULTS.reports));
      expect(document.assessment?.configuration?.reportsDirectory?.source).toBe(
        OUTPUT_DEFAULTS.reports,
      );
      expect(document.assessment?.configuration?.environment?.origin).toBe(
        "none",
      );
    });

    it("omits the configuration when the project has none", async () => {
      const root = await temporaryDirectory();

      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // Absent, not `null` and not a defaulted object: a consumer can tell "not known" from "the usual place".
      expect(document.assessment?.configuration).toBeUndefined();
    });

    it("carries the blocking conditions, and exits two", async () => {
      const root = await temporaryProject({
        configured: false,
        extra: { "cypress/cypress.config.ts": "export default {};\n" },
      });

      const result = await qat(["doctor", root, "--json"]);

      expect(result.exitCode).toBe(ExitCode.InvalidInput);

      const document = parseDocument(result.stdout);
      const blocking = document.assessment?.gates?.execute?.blocking ?? [];

      // Two conditions, both true: no configuration was found, and one exists where Cypress does not load it.
      //
      // The order is the requirement table's, not the filesystem's: the forwarded diagnosis finding comes first, then the
      // condition validation added. Pinned exactly, because a report whose findings moved would be a different report even
      // though every code was present.
      expect(blocking.map((finding) => finding.code)).toStrictEqual([
        "QAT-D002",
        "QAT-V001",
      ]);
      expect(document.assessment?.gates?.execute?.readiness).toBe("blocked");
      expect(document.verdict).toBe("blocked");
    });

    it("carries warnings separately from blockers", async () => {
      const root = await temporaryWarningProject();

      const result = await qat(["doctor", root, "--json"]);
      const document = parseDocument(result.stdout);

      // Asserted on the gate, which is the layer that classifies: a warning is not a blocker here or anywhere downstream.
      expect(document.assessment?.gates?.execute?.blocking).toStrictEqual([]);
      expect(
        document.assessment?.gates?.execute?.warnings?.map((f) => f.code),
      ).toStrictEqual(["QAT-D010"]);
      expect(result.exitCode).toBe(impliedExitCode(document));
    });

    it("writes the document to standard output and nothing to standard error", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--json"]);

      // A consumer parsing stdout must not have to strip a log line, and a pipeline collecting stderr must not receive a
      // copy of what it is already reading.
      expect(() => JSON.parse(result.stdout)).not.toThrow();
      expect(result.stderr).toBe("");
    });
  });

  describe("the options it accepts", () => {
    it("treats --format json exactly as --json", async () => {
      const root = await temporaryProject();

      const viaFormat = parseDocument(
        (await qat(["doctor", root, "--format", "json"])).stdout,
      );
      const viaSwitch = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // Two spellings of one request must not be two code paths with two answers.
      expect(viaFormat.assessment?.diagnosis?.identity?.name).toBe(
        viaSwitch.assessment?.diagnosis?.identity?.name,
      );
      expect(
        outcomesOf(viaFormat).map((outcome) => outcome.check),
      ).toStrictEqual(outcomesOf(viaSwitch).map((outcome) => outcome.check));
    });

    it("lets an explicit --format override the global --json switch", async () => {
      const root = await temporaryProject();

      const result = await qat([
        "doctor",
        root,
        "--json",
        "--format",
        "pretty",
      ]);

      // The more specific request wins. The reverse would make `--format pretty --json` silently ignore the format, which
      // is the kind of surprise that costs an afternoon of reading the wrong output.
      expect(() => JSON.parse(result.stdout)).toThrow();
      expect(result.stdout).toContain("checks");
    });

    it("refuses an unknown format as a usage error, on standard error and nowhere else", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--format", "yaml"]);

      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      // No result was produced, so the result stream is empty.
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain("yaml");
      expect(result.stderr).toContain("json");
    });

    it("refuses a category the catalogue does not declare, and names one that it does", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root, "--category", "dependencies"]);

      // `dependencies` is the plausible-looking name the command used to advertise. It must be refused, and the refusal
      // must list real ones — otherwise `--help` and the parser have drifted apart again without anyone noticing.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(result.stderr).toContain("dependencies");
      expect(result.stderr).toContain(CheckCategory.Runtime);
      expect(result.stdout).toBe("");
    });

    it("validates options before it reads a directory", async () => {
      const result = await qat([
        "doctor",
        join(tmpdir(), "qat-absent-a1b2"),
        "--format",
        "yaml",
      ]);

      // Ordering, stated as an observation: a bad flag is refused without the directory ever being resolved, so the
      // message is about the flag rather than about a path the reader would then go and investigate instead.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(result.stderr).toContain("yaml");
      expect(result.stderr).not.toContain("is not a directory");
    });

    it("runs only the category it was asked for, and reports the rest as skipped", async () => {
      const root = await temporaryProject();

      const outcomes = outcomesOf(
        parseDocument(
          (
            await qat([
              "doctor",
              root,
              "--json",
              "--category",
              CheckCategory.Runtime,
            ])
          ).stdout,
        ),
      );

      const ran = outcomes.filter((outcome) => outcome.status !== "skipped");
      const filtered = outcomes.filter(
        (outcome) => outcome.status === "skipped",
      );

      // Asserted on the offending items rather than with `every`, so a failure shows which outcome disagreed rather than
      // that some unnamed outcome did. Two collections rather than one branch: an `expect` inside an `if` is an assertion a
      // whole class of run never performs.
      expect(
        ran.filter((outcome) => outcome.category !== CheckCategory.Runtime),
      ).toStrictEqual([]);
      expect(
        filtered.filter((outcome) => outcome.check === undefined),
      ).toStrictEqual([]);

      // Both halves have to be non-empty, or the case passes by having nothing to examine: one line proves the category
      // selected work, the other proves it deselected some — a filter that silently ran everything would pass the
      // assertions above.
      expect(ran.length).toBeGreaterThan(0);
      expect(filtered.length).toBeGreaterThan(0);
    });

    it("turns a warning into a refusal under --strict, and only under --strict", async () => {
      const root = await temporaryWarningProject();

      const relaxed = await qat(["doctor", root]);
      const strict = await qat(["doctor", root, "--strict"]);
      const document = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // The fixture's warning is the thing strict mode promotes, so its presence is part of the setup rather than the
      // result.
      expect(
        outcomesOf(document).some((outcome) => outcome.status === "warned"),
      ).toBe(true);

      expect(relaxed.exitCode).toBe(impliedExitCode(document));
      expect(strict.exitCode).toBe(impliedExitCode(document, { strict: true }));
      expect(strict.exitCode).toBe(ExitCode.InvalidInput);
    });
  });

  describe("what it does not do", () => {
    it("does not modify the project it inspects", async () => {
      const root = await temporaryProject({
        extra: { "qat.config.json": minimalConfig() },
      });
      const before = await snapshot(root);

      await qat(["doctor", root]);

      // A detection command that repaired something on the way past would be a different command with a different name,
      // and the repair would happen on the machine where nobody expected it. This now also covers the output probe: it
      // wrote a file, verified it, and removed it — so the snapshot is the evidence that the probe cleaned up after itself.
      expect(await snapshot(root)).toStrictEqual(before);
    });

    it("creates no output directory, even though it names one", async () => {
      const root = await temporaryProject({
        extra: { "qat.config.json": minimalConfig() },
      });

      const result = await qat(["doctor", root]);

      expect(valueOfLabel(result.stdout, "reports")).toBe(
        join(root, OUTPUT_DEFAULTS.reports),
      );

      // Asked of the filesystem directly, not of a snapshot: the directory the report just named must not exist. A
      // snapshot comparison would also pass if the directory had never existed for an unrelated reason, which is the shape
      // of assertion that proves nothing.
      await expect(stat(join(root, OUTPUT_DEFAULTS.reports))).rejects.toThrow();
      await expect(
        stat(join(root, OUTPUT_DEFAULTS.evidence)),
      ).rejects.toThrow();
    });

    it("does not need an executable Cypress, and so cannot have run one", async () => {
      const root = await temporaryProject();

      const result = await qat(["doctor", root]);

      // The fixture's installed package declares no binary and none exists on disk, so anything that tried to invoke
      // Cypress would fail rather than quietly succeed. The absence of that message is the observable form of "it did
      // not".
      expect(result.stdout).not.toContain("executable could not be invoked");
    });

    it("does not execute the project's tests", async () => {
      const root = await temporaryProject({
        extra: {
          // A spec whose only effect would be felt if anything ever imported it. The path is relative to whatever process
          // imported it, which is why the marker is looked for in two places below.
          "cypress/e2e/harmless.cy.ts": [
            'import { writeFileSync } from "node:fs";',
            `writeFileSync("${EXECUTION_MARKER}", "the doctor ran a spec");`,
            'describe("nothing", () => { it("is never executed by the doctor", () => {}); });',
            "",
          ].join("\n"),
        },
      });

      await qat(["doctor", root]);

      // Two locations, because a relative write lands wherever the process was started. The harness runs the binary from
      // the repository root, so checking only inside the project would pass even if a spec had run — the marker would be
      // sitting beside the test runner instead. This is the case that has to be right: "the doctor ran a spec" is the one
      // promise nothing else in the suite can observe.
      await expect(stat(join(root, EXECUTION_MARKER))).rejects.toThrow();
      await expect(
        stat(join(process.cwd(), EXECUTION_MARKER)),
      ).rejects.toThrow();
    });

    it("reports the same findings twice for an unchanged project", async () => {
      const root = await temporaryProject();

      const first = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );
      const second = parseDocument(
        (await qat(["doctor", root, "--json"])).stdout,
      );

      // Compared as findings rather than as bytes: the document carries timings that legitimately differ between runs, and
      // a byte comparison would either fail for that reason or be loosened until it proved nothing.
      expect(
        second.report?.outcomes?.map((outcome) => [
          outcome.check,
          outcome.status,
        ]),
      ).toStrictEqual(
        first.report?.outcomes?.map((outcome) => [
          outcome.check,
          outcome.status,
        ]),
      );
    });

    it("writes an invalid directory to standard error, because that is an argument defect", async () => {
      const result = await qat([
        "doctor",
        join(tmpdir(), "qat-absent-directory-7f3a"),
      ]);

      // The one thing the command still throws for. A directory that does not exist is not a property of a project, so it
      // is an error rather than a finding — and it never reaches the assessment.
      expect(result.exitCode).toBe(ExitCode.InvalidInput);
      expect(result.stderr).toContain("QAT1001");
      expect(result.stderr).toContain("is not a directory");
    });
  });
});
