/**
 * The handler's decisions, with the presenters and the writer mocked.
 *
 * This file is one layer closer to the cause than the e2e suite, and it exists because of what that suite cost: six red cases
 * and twenty-three seconds to report that a field was missing from a document. Here the assertion is on the object the
 * handler *hands over*, so a stale build, a second registered module or a serialiser quirk cannot hide it.
 *
 * What is mocked, and why:
 *
 *   `output/diagnostics.js`  the presenters. They have their own suites and are pure functions of the assessment; leaving them
 *                            real would drag every shape `reportLines` reads into this fixture for no gain.
 *   `output/report.js`       the writer. Capturing what it was given is the whole point — `renderResult` is asserted byte for
 *                            byte in its own suite, so repeating that here would test it twice and this file not at all.
 *
 * What is real: `parseDoctorOptions`, `exitCodeForDoctorRun`, and the application service as a fake. Validation and the status
 * rule are the two decisions this command makes, so mocking them would leave nothing under test.
 *
 * The e2e suite remains the place that asserts the bytes that reach a terminal and a pipe. This one asserts the choices.
 *
 * ## No stub is `async`
 *
 * Every fake here returns a promise it already has, so it says `Promise.resolve(...)` rather than wearing an `async` keyword
 * it does not use. The keyword is not decoration: `async () => { throw }` rejects, while `() => { throw }` throws
 * synchronously — two different failures a caller would have to handle differently. A failing stub therefore uses
 * `Promise.reject`, which is what the real dependency does.
 *
 * ## Every type is derived from the port
 *
 * `Application`, `DoctorRun`, `RunResult`, `ResolvedWorkingDirectory` — none is restated by hand. A change to any of the two
 * members this command reaches fails on the alias at the top of this file, rather than inside a fake that nobody re-reads.
 * That is how the missing `source` in a resolver result was caught: the arrow was annotated, so an incomplete object failed to
 * compile instead of being silently accepted.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { CommandContext } from "~/cli/contracts.js";
import type { CommandResult, ReportPresentation } from "~/cli/output/report.js";
import type { ProjectDiagnosis } from "~/core/application/diagnostics.js";
import {
  OperationReadiness,
  QatOperation,
  type OperationGate,
  type ProjectAssessment,
} from "~/core/application/validation.js";
import { ExitCode, InvalidArgumentError } from "~/core/errors/index.js";
import { summarise } from "~/diagnostics/models/summarise.js";

/* -------------------------------------------------------------------------- */
/* Mocks                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * What the handler published.
 *
 * Hoisted because `vi.mock`'s factory runs before this module's imports, so a plain top-level `const` would be in its temporal
 * dead zone. The annotation is erased at compile time, so the hoisted value is a bare array and the type only constrains the
 * pushes.
 *
 * The second member is a **format**, not a `json` boolean. The handler used to compute one and the assertions here used to
 * compare `{ json: true }`, which meant this file agreed with the handler about a polarity rather than about an answer — and
 * both were wrong in the same direction, so neither noticed.
 */
const { published } = vi.hoisted(() => ({
  published: [] as { result: CommandResult; options: ReportPresentation }[],
}));

vi.mock("~/cli/output/diagnostics.js", () => ({
  // Fixed lines, distinguishable by origin so the concatenation order can be asserted: the summary block first, then the
  // catalogue's.
  reportLines: () => ["summary from the assessment"],
  doctorReportLines: () => ["outcomes from the catalogue"],
}));

vi.mock("~/cli/output/report.js", () => ({
  reportResult: (result: CommandResult, options: ReportPresentation): void => {
    published.push({ result, options });
  },
}));

// Imported after the mocks so the handler receives them. A static import would be hoisted above `vi.mock` and the mocks would
// never apply — which is the one ordering rule this file has to get right.
const { runDoctorCommand } = await import("~/cli/commands/doctor/handler.js");

/**
 * One recorder, cleared before every case.
 *
 * A file-level `beforeEach` rather than a per-suite reset: a shared array means a case that published *twice* could satisfy the
 * next case's `onlyPublished()` assertion, and the suite would go green while the handler emitted two documents.
 */
beforeEach(() => {
  published.length = 0;
});

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

const ROOT = "/project";

type Application = CommandContext["application"];
type DoctorRun = Application["doctor"]["run"];
type RunResult = Awaited<ReturnType<DoctorRun>>;
type ResolveWorkingDirectory =
  Application["discovery"]["resolveWorkingDirectory"];
type ResolvedWorkingDirectory = Awaited<ReturnType<ResolveWorkingDirectory>>;

/**
 * The two members this command reaches.
 *
 * Named rather than `Pick<Application, "discovery" | "doctor">`: `Pick` would demand all four discovery operations and the whole
 * doctor surface. A fake implements what is used, and that is the property worth encoding — a command that starts reaching for a
 * third member fails here.
 */
interface PartialApplication {
  readonly discovery: {
    readonly resolveWorkingDirectory: ResolveWorkingDirectory;
  };
  readonly doctor: { readonly run: DoctorRun };
}

/**
 * Presents a partial as the full port.
 *
 * The assertion lands on a **parameter**, not on an object literal, which is both what the lint rule asks for and the honest
 * description of the value. An annotation cannot be used instead — the port is thirteen members and this is two — and
 * `satisfies` fails for the same reason. Putting the cast in a function of its own also gives it somewhere to be explained.
 */
function asApplication(partial: PartialApplication): Application {
  return partial as unknown as Application;
}

function diagnosis(): ProjectDiagnosis {
  return {
    identity: {
      root: ROOT,
      name: "demo",
      packageMetadata: "present",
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

/** An assessment whose two gates carry the readiness a case asks for. */
function assessment(readiness: OperationReadiness): ProjectAssessment {
  const gate = (operation: QatOperation): OperationGate => ({
    operation,
    readiness,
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
 * A finished run.
 *
 * `summary` comes from the real aggregator rather than a hand-built literal: a summary shape that grew a member would fail to
 * compile in one place — `summarise` — instead of in every fixture that tried to guess it.
 */
function runResult(
  options: {
    readonly readiness?: OperationReadiness;
    readonly blocking?: boolean;
  } = {},
): RunResult {
  return {
    assessment: assessment(options.readiness ?? OperationReadiness.Ready),
    report: { outcomes: [] },
    summary: summarise([]),
    blocking: options.blocking ?? false,
  };
}

/**
 * A run that records the request it was given.
 *
 * Typed as the port's own member rather than cast at each call site: `run: recorder(requests)` reads as one thing, where
 * `run: stub as DoctorRun` reads as a fixture apologising for itself.
 */
function recorder(requests: unknown[]): DoctorRun {
  return (request) => {
    requests.push(request);
    return Promise.resolve(runResult());
  };
}

/**
 * The context, with an application that implements the two members this command touches.
 *
 * Both assertions are on identifiers, never on literals: `asApplication(…)` for the partial port, and `built as
 * CommandContext` for the assembled context — whose `arguments` member is a union that a literal cannot satisfy directly under
 * `exactOptionalPropertyTypes`.
 *
 * If `tests/unit/cli/fake-application.ts` already provides this, use it instead — it will be maintained by whoever changes the
 * port, which is exactly where that knowledge belongs.
 */
function context(
  options: {
    readonly directory?: string;
    readonly cwd?: string;
    readonly json?: boolean;
    readonly commandOptions?: Readonly<Record<string, unknown>>;
    readonly run?: DoctorRun;
    readonly order?: string[];
  } = {},
): CommandContext {
  const order = options.order;

  /**
   * The resolver, annotated with the port's own signature.
   *
   * The annotation is what caught a missing `source` in an earlier draft: an inferred arrow returned `{ directory }` and
   * compiled happily until it was assigned.
   *
   * `source` is reported as `"argument"` in both branches because it is the only member this fixture needs and the only one it
   * can vouch for: every case below reaches the resolver through the positional directory, and the command reads
   * `resolved.directory` and nothing else. The other members of `WorkingDirectorySource` describe paths that came from a
   * global option or the working directory — distinctions the real resolver owns and this suite has no way to exercise.
   */
  const resolveWorkingDirectory: ResolveWorkingDirectory = (candidates) => {
    order?.push("resolve");

    const resolution: ResolvedWorkingDirectory = {
      directory: candidates.argument ?? ROOT,
      source: "argument",
    };

    return Promise.resolve(resolution);
  };

  const run: DoctorRun =
    options.run ??
    (() => {
      order?.push("run");
      return Promise.resolve(runResult());
    });

  const application = asApplication({
    discovery: { resolveWorkingDirectory },
    doctor: { run },
  });

  const built = {
    application,
    arguments:
      options.directory === undefined ? {} : { directory: options.directory },
    options: {
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      ...(options.json === undefined ? {} : { json: options.json }),
    },
    commandOptions: options.commandOptions ?? {},
    signal: new AbortController().signal,
  };

  return built as CommandContext;
}

/** The single call the handler made to the writer, failing loudly when it made none. */
function onlyPublished(): {
  result: CommandResult;
  options: ReportPresentation;
} {
  const [call] = published;

  if (call === undefined) throw new Error("the handler published nothing");

  return call;
}

/**
 * The document as the shape this suite asserts on.
 *
 * `CommandResult.document` is `unknown` because the port cannot know every command's shape. Narrowing it once, here, keeps the
 * assertions below readable and the cast in one place — with the members derived from the run result, so the narrowing cannot
 * describe a shape the port does not produce.
 */
interface DoctorDocument {
  readonly verdict: OperationReadiness;
  readonly assessment: RunResult["assessment"];
  readonly report: RunResult["report"];
  readonly summary: RunResult["summary"];
}

function documentOf(): DoctorDocument {
  return onlyPublished().result.document as DoctorDocument;
}

/* -------------------------------------------------------------------------- */
/* The document                                                               */
/* -------------------------------------------------------------------------- */

describe("the document it publishes", () => {
  it("publishes exactly four fields", async () => {
    const run = runResult({
      readiness: OperationReadiness.Blocked,
      blocking: true,
    });

    await runDoctorCommand(context({ run: () => Promise.resolve(run) }));

    // A list, not membership. This is the assertion the e2e suite could not make: it saw three keys and could not tell
    // "absent" from "wrong" for the fourth.
    expect(Object.keys(documentOf())).toStrictEqual([
      "verdict",
      "assessment",
      "report",
      "summary",
    ]);
  });

  it("carries the verdict the execute gate concluded", async () => {
    const run = runResult({
      readiness: OperationReadiness.Blocked,
      blocking: true,
    });

    await runDoctorCommand(context({ run: () => Promise.resolve(run) }));

    expect(documentOf().verdict).toBe(OperationReadiness.Blocked);
  });

  it("carries the run's own assessment, report and summary, not copies", async () => {
    const run = runResult();

    await runDoctorCommand(context({ run: () => Promise.resolve(run) }));

    // Identity, not deep equality: a copy would satisfy `toStrictEqual` and still let the document and the exit status describe
    // two different values the moment either was transformed.
    expect(documentOf().assessment).toBe(run.assessment);
    expect(documentOf().report).toBe(run.report);
    expect(documentOf().summary).toBe(run.summary);
  });

  it("concatenates the two presenter outputs in order", async () => {
    await runDoctorCommand(context());

    // The summary block describes the project, the outcomes describe the checks — a reader works down the first and then the
    // second, and the reverse order would put consequences above causes.
    expect(onlyPublished().result.lines).toStrictEqual([
      "summary from the assessment",
      "outcomes from the catalogue",
    ]);
  });
});

/* -------------------------------------------------------------------------- */
/* The options                                                                */
/* -------------------------------------------------------------------------- */

describe("the options it forwards", () => {
  it("passes the resolved directory, the categories and the strictness", async () => {
    const requests: unknown[] = [];

    await runDoctorCommand(
      context({
        directory: "/elsewhere",
        commandOptions: {
          category: ["runtime", "cypress-installation"],
          strict: true,
        },
        run: recorder(requests),
      }),
    );

    expect(requests).toStrictEqual([
      expect.objectContaining({
        root: "/elsewhere",
        categories: ["runtime", "cypress-installation"],
        strict: true,
      }),
    ]);
  });

  it("forwards a selected environment instead of validating and dropping it", async () => {
    // The regression this case exists for: `--env` was read, validated and then never reached the run, so the flag appeared to
    // work and the report described an environment nobody selected.
    const requests: unknown[] = [];

    await runDoctorCommand(
      context({ commandOptions: { env: "staging" }, run: recorder(requests) }),
    );

    expect(requests).toStrictEqual([
      expect.objectContaining({ environment: "staging" }),
    ]);
  });

  it("forwards the cancellation signal it was given", async () => {
    const requests: unknown[] = [];
    const controller = new AbortController();
    const base = context({ run: recorder(requests) });

    await runDoctorCommand({ ...base, signal: controller.signal });

    // Forwarded as given, so a cancelled run still answers with what it established rather than being abandoned.
    expect(requests[0]).toMatchObject({ signal: controller.signal });
  });
});

/* -------------------------------------------------------------------------- */
/* The format decision                                                        */
/* -------------------------------------------------------------------------- */

describe("the format it renders", () => {
  it("renders pretty when nothing named a format", async () => {
    await runDoctorCommand(context());

    // The two ways a format can arrive are both silent here, so the default is the resolver's answer and not a fallthrough in
    // this file.
    expect(onlyPublished().options).toStrictEqual({ format: "pretty" });
  });

  it("takes the program-wide switch when no format was named", async () => {
    // The case whose absence let `--json` do nothing for an entire revision. `--json` is the *program* switch, so it never
    // reaches `commandOptions` — it has to be forwarded into the resolver as an input, and this is the only assertion that
    // notices whether it was.
    await runDoctorCommand(context({ json: true }));

    expect(onlyPublished().options).toStrictEqual({ format: "json" });
  });

  it("lets an explicit format override the program-wide switch", async () => {
    await runDoctorCommand(
      context({ json: true, commandOptions: { format: "pretty" } }),
    );

    // The more specific request wins. The reverse would make `--format pretty --json` silently ignore the format.
    expect(onlyPublished().options).toStrictEqual({ format: "pretty" });
  });

  it("takes the decision from the validated value, not the raw string", async () => {
    await runDoctorCommand(context({ commandOptions: { format: "json" } }));

    // `parseDoctorOptions` is the only module that knows the accepted spellings; a second reading of the raw string would let an
    // accepted alias render pretty while the parser had already said json.
    expect(onlyPublished().options).toStrictEqual({ format: "json" });
  });
});

/* -------------------------------------------------------------------------- */
/* The order                                                                  */
/* -------------------------------------------------------------------------- */

describe("the order it obeys", () => {
  it("resolves the directory before it runs anything", async () => {
    const order: string[] = [];

    await runDoctorCommand(context({ order }));

    // Reading a project before deciding which project was named is how a health check runs against the wrong one.
    expect(order).toStrictEqual(["resolve", "run"]);
  });

  it("refuses a bad option without resolving or running anything", async () => {
    const order: string[] = [];
    const root = context({ order, commandOptions: { format: "yaml" } });

    // A mistyped flag must fail instantly rather than after a diagnostic run the user then has to repeat.
    await expect(runDoctorCommand(root)).rejects.toThrow();

    expect(order).toStrictEqual([]);
    expect(published).toHaveLength(0);
  });

  it("refuses a flag given a value nobody can interpret", async () => {
    const order: string[] = [];
    const root = context({ order, commandOptions: { strict: "maybe" } });

    // `--strict` takes no value, so `--strict=maybe` is a typo rather than a preference — and it is caught before the run.
    //
    // The rejection comes from `readStrict` inside `parseDoctorOptions`, not from this file: the handler forwards a string
    // untouched precisely so the module that owns the accepted spellings is the one that refuses it. The assertion is on the
    // base class rather than the concrete error, because what matters here is the *category* — the bootstrap derives the exit
    // status from it, and a second class for the same mistake is a second status for it.
    await expect(runDoctorCommand(root)).rejects.toBeInstanceOf(
      InvalidArgumentError,
    );
    expect(order).toStrictEqual([]);
  });

  it("publishes nothing before the run has finished", async () => {
    let publishedDuringRun = -1;

    const run: DoctorRun = () => {
      // Captured *inside* the run: anything the handler wrote before the report existed would appear here.
      publishedDuringRun = published.length;
      return Promise.resolve(runResult());
    };

    await runDoctorCommand(context({ run }));

    expect(publishedDuringRun).toBe(0);
    expect(published).toHaveLength(1);
  });
});

/* -------------------------------------------------------------------------- */
/* The status                                                                 */
/* -------------------------------------------------------------------------- */

describe("the status it returns", () => {
  it("succeeds for a ready run", async () => {
    expect(await runDoctorCommand(context())).toBe(ExitCode.Success);
  });

  it("succeeds for a run with warnings, because advice is not a failure", async () => {
    const run = runResult({ readiness: OperationReadiness.ReadyWithWarnings });

    expect(
      await runDoctorCommand(context({ run: () => Promise.resolve(run) })),
    ).toBe(ExitCode.Success);
  });

  it("refuses a blocked run", async () => {
    const run = runResult({
      readiness: OperationReadiness.Blocked,
      blocking: true,
    });

    expect(
      await runDoctorCommand(context({ run: () => Promise.resolve(run) })),
    ).toBe(ExitCode.InvalidInput);
  });

  it("refuses warnings the caller asked to treat as blocking", async () => {
    // Strictness arrives already applied in `blocking`; the verdict is unchanged, which is what keeps the report identical under
    // `--strict` while the status moves.
    const run = runResult({
      readiness: OperationReadiness.ReadyWithWarnings,
      blocking: true,
    });

    expect(
      await runDoctorCommand(context({ run: () => Promise.resolve(run) })),
    ).toBe(ExitCode.InvalidInput);
  });

  it("reports a verdict that contradicts the decision as an internal defect", async () => {
    // Two layers disagreeing about whether the project may run: neither answer can be trusted, so neither is given. This is the
    // one inconsistency the command is uniquely placed to see.
    const run = runResult({
      readiness: OperationReadiness.Blocked,
      blocking: false,
    });

    expect(
      await runDoctorCommand(context({ run: () => Promise.resolve(run) })),
    ).toBe(ExitCode.Internal);
  });
});

/* -------------------------------------------------------------------------- */
/* Failure handling                                                           */
/* -------------------------------------------------------------------------- */

describe("a failure it does not catch", () => {
  it("propagates an application error rather than rendering or rebadging it", async () => {
    // `Promise.reject` rather than `async` plus `throw`: the real dependency fails from an awaited call, so a stub that throws
    // synchronously would be exercising a shape the handler will never meet.
    const run: DoctorRun = () => Promise.reject(new Error("EACCES"));

    // A command that adjudicated its own errors would be a command whose exit behaviour drifts from every other command's. The
    // bootstrap maps the category and renders it, once, for all of them.
    await expect(runDoctorCommand(context({ run }))).rejects.toThrow("EACCES");
    expect(published).toHaveLength(0);
  });
});
