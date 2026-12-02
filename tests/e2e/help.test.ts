import { describe, expect, it } from "vitest";

import { qat } from "./harness.js";

import {
  DOCTOR_COMMAND_NAME,
  DOCTOR_SUMMARY,
} from "~/cli/commands/doctor/contract.js";
import { ExitCode } from "~/core/errors/index.js";

/**
 * What the tool says about itself, and whether it says it well enough to use.
 *
 * No fixtures: help is a property of the binary, not of a project.
 *
 * Summaries are compared against the contract's own constants rather than against sentences copied here. This test's
 * subject is "help renders what the registry declares", not "the summary says these words" — and a copied sentence is
 * how this file came to fail on a reword that was completely correct. The wording is asserted in `contract.ts`, where a
 * change to it is a change somebody reviews.
 */
describe("help", () => {
  it("lists every registered command in global help", async () => {
    const result = await qat(["--help"]);

    expect(result.exitCode).toBe(ExitCode.Success);
    expect(result.stdout).toContain(DOCTOR_COMMAND_NAME);

    // `toContain("")` is true for every string, so a summary that lost its words would pass the assertion below
    // silently — and an empty summary is exactly the kind of regression a build produces without complaint. The length
    // guard is what makes the comparison an assertion rather than a tautology.
    expect(DOCTOR_SUMMARY.length).toBeGreaterThan(0);

    // The summary, not only the name: a command list without a description tells a user nothing about which command they
    // want.
    expect(result.stdout).toContain(DOCTOR_SUMMARY);
  });

  it("describes a command, its arguments and its examples", async () => {
    const result = await qat(["doctor", "--help"]);

    expect(result.exitCode).toBe(ExitCode.Success);
    expect(result.stdout).toContain("Usage:");
    expect(result.stdout).toContain("[directory]");
    expect(result.stdout).toContain("Examples:");
    expect(result.stdout).toContain("qat doctor ./packages/api");
  });

  it("exits zero for help, because the user asked for something and got it", async () => {
    // A distinct case from the global help above: this exercises the path where a subcommand prints its own help and the
    // parser throws to stop further work.
    const result = await qat(["doctor", "--help"]);

    expect(result.exitCode).toBe(ExitCode.Success);
  });
});
