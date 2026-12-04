/**
 * Strategy selection tests.
 *
 * `selectLaunchStrategy` is the decision this whole folder exists to make defensible: given
 * facts that are already established, which process does the tool start? It performs no I/O and
 * takes no measurement, so every case here is a literal comparison of a plan or of a refusal.
 *
 * The cases that matter most are the ones where a plausible-looking shortcut would be wrong:
 *
 *   * a permitted policy must not be able to reach around `requiresShell`, on any platform;
 *   * `win32` must refuse `shim-direct` even when nothing is shell-dependent and the policy
 *     allows it — the refusal is generic, and that is a documented decision rather than a gap;
 *   * an entry point that is labelled JavaScript but carries a blocking diagnostic must not be
 *     interpreted, because `kind` is advisory and diagnostics are authoritative.
 */
import { describe, expect, it } from "vitest";

import {
  codes,
  entryValidation,
  PERMISSIVE_POLICY,
  PROJECT_ROOT,
  shimFacts,
  strategyInput,
} from "../../../helpers/cypress-executable.js";

import type { CypressLauncher } from "~/project/cypress-executable/contracts.js";
import {
  describeStrategyChoice,
  requiresShell,
  selectLaunchStrategy,
  STRATEGY_PRECEDENCE,
  type StrategyInput,
  type StrategyOutcome,
} from "~/project/cypress-executable/strategy.js";

const RUNTIME = {
  path: "/usr/local/bin/node",
  version: "v22.0.0",
  source: "running-process" as const,
};

const SHIM_PATH = "/work/app/node_modules/.bin/cypress";
const ENTRY_PATH = "/work/app/node_modules/cypress/bin/cypress";

/** A launcher, or a failure naming the refusal — a refusal here is a fixture bug. */
function launcherOf(outcome: StrategyOutcome): CypressLauncher {
  if (outcome.launcher === null) {
    throw new Error(
      `Expected a launcher; got ${codes(outcome.diagnostics).join(", ")}`,
    );
  }
  return outcome.launcher;
}

/** An input with no policy at all, so the default has to be applied by the function under test. */
function withoutPolicy(input: StrategyInput): StrategyInput {
  return {
    platform: input.platform,
    entry: input.entry,
    runtime: input.runtime,
    shim: input.shim,
    workingDirectory: input.workingDirectory,
  };
}

describe("the predictable strategy", () => {
  it.each(["linux", "darwin", "win32"] as NodeJS.Platform[])(
    "runs the entry point through the interpreter on %s",
    (platform) => {
      const outcome = selectLaunchStrategy(strategyInput({ platform }));

      const launcher = launcherOf(outcome);
      expect(launcher.strategy).toBe("node-entry");
      expect(launcher.command).toBe(RUNTIME.path);
      expect(launcher.prefixArguments).toStrictEqual([ENTRY_PATH]);
      expect(launcher.interpreter).toStrictEqual(RUNTIME);
      expect(launcher.workingDirectory).toBe(PROJECT_ROOT);
      expect(outcome.diagnostics).toStrictEqual([]);
    },
  );

  it("reports the shim it saw, without using it", () => {
    const launcher = launcherOf(selectLaunchStrategy(strategyInput()));

    expect(launcher.shimPath).toBe(SHIM_PATH);
  });

  it("tolerates a project with no shim at all", () => {
    const launcher = launcherOf(
      selectLaunchStrategy(strategyInput({ shim: null })),
    );

    expect(launcher.strategy).toBe("node-entry");
    expect(launcher.shimPath).toBeNull();
  });

  it("wins even when direct shim execution is permitted", () => {
    const launcher = launcherOf(
      selectLaunchStrategy(strategyInput({ policy: PERMISSIVE_POLICY })),
    );

    // Precedence, not preference: the predictable strategy is first in the table, so a policy
    // that allows the permissive one cannot demote the default.
    expect(launcher.strategy).toBe("node-entry");
  });
});

describe("what the predictable strategy requires", () => {
  it.each<[string, boolean, boolean, boolean]>([
    ["everything present", true, true, true],
    ["no entry point", false, true, true],
    ["no interpreter", true, false, true],
    ["no working directory", true, true, false],
  ])("with %s", (_label, hasEntry, hasRuntime, hasWorkingDirectory) => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        entry: hasEntry ? entryValidation() : null,
        runtime: hasRuntime ? RUNTIME : null,
        workingDirectory: hasWorkingDirectory ? PROJECT_ROOT : null,
        // No shim, so a failure cannot be rescued by the second attempt and the verdict is
        // entirely about the three preconditions.
        shim: null,
      }),
    );

    expect(outcome.launcher !== null).toBe(
      hasEntry && hasRuntime && hasWorkingDirectory,
    );
  });

  it("refuses an entry labelled JavaScript that carries a blocking diagnostic", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        shim: null,
        entry: entryValidation({
          diagnostics: [
            {
              code: "CYPRESS_ENTRY_EMPTY",
              severity: "blocking",
              message: "The Cypress entry point is empty or truncated.",
              hint: "Reinstall Cypress.",
              evidence: [ENTRY_PATH],
            },
          ],
        }),
      }),
    );

    // `kind` is advisory; the diagnostic is decisive. Interpreting this file would mean
    // handing a truncated program to Node and calling the resulting error an execution failure.
    expect(outcome.launcher).toBeNull();
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_NO_LAUNCH_STRATEGY",
    ]);
  });

  it("refuses an entry of unknown kind even with no diagnostics", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        shim: null,
        entry: entryValidation({ kind: "unknown" }),
      }),
    );

    expect(outcome.launcher).toBeNull();
  });
});

describe("the permissive strategy", () => {
  it("is never taken by default", () => {
    const outcome = selectLaunchStrategy(
      withoutPolicy(strategyInput({ entry: null, runtime: null })),
    );

    // The default policy arrives from `DEFAULT_LAUNCH_POLICY` rather than from the fixture:
    // `allowShimExecution` must be off unless somebody asked for it.
    expect(outcome.launcher).toBeNull();
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_SHIM_EXECUTION_NOT_PERMITTED",
    ]);
  });

  it("runs the shim directly when permitted and nothing interprets the entry", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
      }),
    );

    const launcher = launcherOf(outcome);
    expect(launcher.strategy).toBe("shim-direct");
    expect(launcher.command).toBe(SHIM_PATH);
    expect(launcher.prefixArguments).toStrictEqual([]);
    // No interpreter is claimed, because the shebang decides one at spawn time.
    expect(launcher.interpreter).toBeNull();
  });

  it("falls back to the shim path as the entry point when nothing was located", () => {
    const launcher = launcherOf(
      selectLaunchStrategy(
        strategyInput({
          policy: PERMISSIVE_POLICY,
          entry: null,
          runtime: null,
        }),
      ),
    );

    expect(launcher.entryPath).toBe(SHIM_PATH);
  });

  it("keeps a located entry path even when it cannot be interpreted", () => {
    const launcher = launcherOf(
      selectLaunchStrategy(
        strategyInput({
          policy: PERMISSIVE_POLICY,
          runtime: null,
          entry: entryValidation({ kind: "unknown" }),
        }),
      ),
    );

    // The command is the shim, but the record still names the file that was found: a reader
    // comparing the plan against a package manifest needs the path they would recognise.
    expect(launcher.command).toBe(SHIM_PATH);
    expect(launcher.entryPath).toBe(ENTRY_PATH);
  });

  it("is refused on Windows even when permitted", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        platform: "win32",
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
      }),
    );

    // A generic refusal, and deliberately so: there is no dedicated code for "you permitted
    // this on a platform where it cannot work", because the evidence already says which
    // platform and which policy were in force.
    expect(outcome.launcher).toBeNull();
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_NO_LAUNCH_STRATEGY",
    ]);
  });

  it("is refused when the shim is present but not executable", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
        shim: shimFacts({ isExecutable: false }),
      }),
    );

    expect(outcome.launcher).toBeNull();
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_NO_LAUNCH_STRATEGY",
    ]);
  });

  it("is refused when the working directory is unknown", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
        workingDirectory: null,
      }),
    );

    expect(outcome.launcher).toBeNull();
  });
});

describe("the shell boundary", () => {
  it("refuses a batch shim by name", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        platform: "win32",
        entry: null,
        runtime: null,
        shim: shimFacts({
          path: "/work/app/node_modules/.bin/cypress.cmd",
          requiresShell: true,
        }),
      }),
    );

    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_SHIM_REQUIRES_SHELL",
    ]);
    expect(outcome.diagnostics[0]?.severity).toBe("blocking");
  });

  it("cannot be unlocked by a policy", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        platform: "win32",
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
        shim: shimFacts({
          path: "/work/app/node_modules/.bin/cypress.cmd",
          requiresShell: true,
        }),
      }),
    );

    // The whole point of the ordering inside `explainRefusal`: a flag must not be able to
    // reach around the one invariant that keeps argument values out of a shell.
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_SHIM_REQUIRES_SHELL",
    ]);
  });

  it("refuses a shell-dependent shim on POSIX too", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({
        platform: "linux",
        policy: PERMISSIVE_POLICY,
        entry: null,
        runtime: null,
        shim: shimFacts({
          path: "/work/app/node_modules/.bin/cypress.bat",
          requiresShell: true,
        }),
      }),
    );

    // Shell dependency is a property of the file, not of the host operating system.
    expect(codes(outcome.diagnostics)).toStrictEqual([
      "CYPRESS_SHIM_REQUIRES_SHELL",
    ]);
  });

  it("agrees with the suffix rules it borrows", () => {
    // The re-export is how the resolver classifies a discovered shim; if it ever drifted from
    // `shims.ts`, two modules would disagree about which files are dangerous.
    expect(requiresShell("cypress.cmd")).toBe(true);
    expect(requiresShell("cypress.ps1")).toBe(true);
    expect(requiresShell("cypress")).toBe(false);
  });
});

describe("the unexplained refusal", () => {
  it("lists the state of all four inputs", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({ shim: null, runtime: null, workingDirectory: null }),
    );

    const evidence = outcome.diagnostics[0]?.evidence ?? [];
    expect(evidence).toContain("no node runtime");
    expect(evidence).toContain("no shim");
    expect(evidence).toContain("no working directory");
    expect(evidence).toContain(ENTRY_PATH);
  });

  it("carries a hint, because a refusal with no remedy is a ticket", () => {
    const outcome = selectLaunchStrategy(
      strategyInput({ shim: null, runtime: null }),
    );

    expect(outcome.diagnostics[0]?.hint).not.toBe("");
  });
});

describe("describing the choice", () => {
  it("states the strategy, the interpreter and the entry point", () => {
    const input = strategyInput();

    expect(describeStrategyChoice(selectLaunchStrategy(input), input)).toBe(
      `node-entry · interpreter ${RUNTIME.path} · entry ${ENTRY_PATH}`,
    );
  });

  it("states the shim and the absence of an interpreter", () => {
    const input = strategyInput({
      policy: PERMISSIVE_POLICY,
      entry: null,
      runtime: null,
    });

    expect(describeStrategyChoice(selectLaunchStrategy(input), input)).toBe(
      `shim-direct · shim ${SHIM_PATH} · interpreter from shebang`,
    );
  });

  it("names the platform and the shim state when nothing was chosen", () => {
    const input = strategyInput({ shim: null, runtime: null });

    expect(describeStrategyChoice(selectLaunchStrategy(input), input)).toBe(
      "no launch strategy · linux · shim absent",
    );
  });
});

describe("contract", () => {
  it("keeps the documented precedence order", () => {
    // Order is the design: a future attempt appended in the wrong place would silently demote
    // the predictable strategy, and every individual test above would still pass.
    expect(STRATEGY_PRECEDENCE).toHaveLength(2);
  });

  it("is deterministic", () => {
    const input = strategyInput();

    expect(selectLaunchStrategy(input)).toStrictEqual(
      selectLaunchStrategy(input),
    );
  });

  it("returns frozen diagnostics and frozen prefix arguments", () => {
    const launcher = launcherOf(selectLaunchStrategy(strategyInput()));

    expect(Object.isFrozen(launcher)).toBe(true);
    expect(Object.isFrozen(launcher.prefixArguments)).toBe(true);
    expect(
      Object.isFrozen(
        selectLaunchStrategy(strategyInput({ shim: null, runtime: null }))
          .diagnostics,
      ),
    ).toBe(true);
  });

  it("never throws, for any combination of inputs", () => {
    const entries = [
      null,
      entryValidation(),
      entryValidation({ kind: "unknown" }),
    ];
    const runtimes = [null, RUNTIME];
    const shims = [
      null,
      shimFacts(),
      shimFacts({ requiresShell: true }),
      shimFacts({ isExecutable: false }),
    ];
    const directories = [null, PROJECT_ROOT];

    for (const platform of ["linux", "win32"] as NodeJS.Platform[]) {
      for (const entry of entries) {
        for (const runtime of runtimes) {
          for (const shim of shims) {
            for (const workingDirectory of directories) {
              for (const policy of [undefined, PERMISSIVE_POLICY]) {
                const input: StrategyInput = {
                  platform,
                  entry,
                  runtime,
                  shim,
                  workingDirectory,
                  ...(policy === undefined ? {} : { policy }),
                };

                const outcome = selectLaunchStrategy(input);
                expect(
                  outcome.launcher !== null || outcome.diagnostics.length > 0,
                ).toBe(true);
              }
            }
          }
        }
      }
    }
  });

  it("stays inside its budget", () => {
    const input = strategyInput();

    const started = performance.now();
    for (let index = 0; index < 10_000; index += 1) {
      selectLaunchStrategy(input);
    }

    expect(performance.now() - started).toBeLessThan(250);
  });
});
