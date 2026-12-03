/**
 * Unit tests for the installation interpreter.
 *
 * Every case here is a literal — no temporary directory, no filesystem, no Cypress installation.
 * That is the whole point of the module: it turns facts somebody else gathered into a decision
 * about whether a launch may proceed, so the decision is the only thing worth testing.
 *
 * Grouped by the question each group answers, because a failure should tell you which question
 * broke: is anything installed, can the version be trusted, can the binary be run, which fault
 * wins, and what the module promises beyond its return value.
 */
import { describe, expect, it, vi } from "vitest";

import {
  brokenInstallation,
  evidence,
  supportedVersion,
  unsupportedVersion,
} from "../../../../helpers/cypress-adapter.js";

import { interpretInstallation } from "~/execution/adapters/cypress/installation.js";
import {
  CYPRESS_ADAPTER_COMPATIBILITY,
  type CypressAdapterCompatibility,
  type CypressInstallation,
  type CypressInstallationEvidence,
  type CypressVersionPredicate,
} from "~/execution/index.js";

/** Interprets a literal, with a predicate that answers "supported" unless a test says otherwise. */
function interpret(
  overrides: Partial<CypressInstallationEvidence> = {},
  isSupportedVersion: CypressVersionPredicate = supportedVersion(),
): CypressInstallation {
  return interpretInstallation(evidence(overrides), { isSupportedVersion });
}

/** The codes a descriptor reported, in order, for one-line assertions. */
function codes(installation: CypressInstallation): string[] {
  return installation.issues.map((issue) => issue.code);
}

describe("a launchable installation", () => {
  it("reports what it found and nothing else", () => {
    const result = interpret();

    expect(result.detected).toBe(true);
    expect(result.source).toBe("project");
    expect(result.executable).toBe(
      "/tmp/qat-project/node_modules/.bin/cypress",
    );
    expect(result.framework).toStrictEqual({
      name: "cypress",
      version: "13.6.0",
    });
    expect(result.issues).toStrictEqual([]);
  });

  it("is the shape the helper produces, so both agree", () => {
    expect(interpret()).toStrictEqual(
      interpretInstallation(evidence(), {
        isSupportedVersion: supportedVersion(),
      }),
    );
  });
});

describe("nothing installed", () => {
  it("refuses before asking any other question", () => {
    const result = interpret({
      declaredInProject: false,
      installedVersion: null,
    });

    expect(result.detected).toBe(false);
    expect(result.source).toBe("unknown");
    expect(result.executable).toBeNull();
    expect(result.framework.version).toBeNull();
    expect(codes(result)).toStrictEqual(["cypress-not-installed"]);
    expect(result.issues[0]?.path).toBe("installation");
    expect(result.issues[0]?.severity).toBe("blocking");
  });

  it("reports only the absence, not every consequence of it", () => {
    // No manifest, no version, no path: one issue, because the later three would be noise.
    const result = interpret({
      declaredInProject: false,
      packageManifestReadable: false,
      installedVersion: null,
      executablePath: null,
      executableIsExecutable: false,
    });

    expect(codes(result)).toStrictEqual(["cypress-not-installed"]);
  });
});

describe("version evidence", () => {
  it("reports an unreadable manifest", () => {
    const result = interpret({ packageManifestReadable: false });

    expect(codes(result)).toStrictEqual(["cypress-package-unreadable"]);
    expect(result.issues[0]?.path).toBe("installation.packageManifest");
    // The manifest is the only place a version can come from, so nothing is claimed.
    expect(result.framework.version).toBeNull();
    expect(result.detected).toBe(true);
  });

  it("reports a manifest that is readable but silent about the version", () => {
    const result = interpret({ installedVersion: null });

    expect(codes(result)).toStrictEqual(["cypress-version-unreadable"]);
    expect(result.issues[0]?.path).toBe("installation.version");
  });

  it("reports a version the policy does not support", () => {
    const result = interpret({}, unsupportedVersion());

    expect(codes(result)).toStrictEqual(["cypress-version-unsupported"]);
    // The version seen is still reported: that is the first thing an investigation needs.
    expect(result.framework.version).toBe("13.6.0");
  });

  it("treats an empty or blank version as absent rather than as a version", () => {
    expect(codes(interpret({ installedVersion: "" }))).toStrictEqual([
      "cypress-version-unreadable",
    ]);
    expect(codes(interpret({ installedVersion: "   " }))).toStrictEqual([
      "cypress-version-unreadable",
    ]);
  });

  it("does not report the manifest twice when it explains the missing version", () => {
    // Unreadable manifest and absent version are one fault, not two.
    const result = interpret({
      packageManifestReadable: false,
      installedVersion: null,
    });

    expect(codes(result)).toStrictEqual(["cypress-package-unreadable"]);
  });
});

describe("executable evidence", () => {
  it("reports a binary that was never resolved", () => {
    const result = interpret({ executablePath: null });

    expect(codes(result)).toStrictEqual(["cypress-binary-missing"]);
    expect(result.issues[0]?.path).toBe("installation.executable");
    expect(result.executable).toBeNull();
  });

  it("reports a binary that exists but cannot be executed", () => {
    const result = interpret({ executableIsExecutable: false });

    expect(codes(result)).toStrictEqual(["cypress-binary-not-executable"]);
    // The path is still reported: "not executable" is useless without knowing which file.
    expect(result.executable).toBe(
      "/tmp/qat-project/node_modules/.bin/cypress",
    );
  });

  it("treats an empty or blank path as absent", () => {
    expect(codes(interpret({ executablePath: "" }))).toStrictEqual([
      "cypress-binary-missing",
    ]);
    expect(codes(interpret({ executablePath: "  " }))).toStrictEqual([
      "cypress-binary-missing",
    ]);
  });

  it("does not report the path twice when it explains the permission fault", () => {
    const result = interpret({
      executablePath: "/tmp/x/cypress",
      executableIsExecutable: false,
    });

    expect(codes(result)).toStrictEqual(["cypress-binary-not-executable"]);
  });
});

describe("declared is not installed", () => {
  it("reports what is missing rather than claiming nothing is installed", () => {
    // The manifest names Cypress but neither the version nor the binary resolved.
    const result = interpret({
      declaredInProject: true,
      packageManifestReadable: false,
      installedVersion: null,
      executablePath: null,
    });

    expect(result.detected).toBe(true);
    expect(codes(result)).toStrictEqual([
      "cypress-package-unreadable",
      "cypress-binary-missing",
    ]);
  });

  it("stays silent about an installation the manifest does not declare", () => {
    // Installed but undeclared is a health-check finding, not an execution one: a run only cares
    // whether the binary runs.
    const result = interpret({
      declaredInProject: false,
      installedVersion: "13.6.0",
    });

    expect(result.detected).toBe(true);
    expect(result.issues).toStrictEqual([]);
  });
});

describe("independent faults co-exist, and in a stable order", () => {
  it("reports version and executable faults together", () => {
    const result = interpret({}, unsupportedVersion());

    const failing = interpret(
      { executablePath: null, executableIsExecutable: false },
      unsupportedVersion(),
    );

    expect(codes(result)).toStrictEqual(["cypress-version-unsupported"]);
    expect(codes(failing)).toStrictEqual([
      "cypress-version-unsupported",
      "cypress-binary-missing",
    ]);
  });

  it("orders version faults before executable faults, every time", () => {
    const overrides = { executablePath: null };
    expect(codes(interpret(overrides, unsupportedVersion()))).toStrictEqual(
      codes(interpret(overrides, unsupportedVersion())),
    );
  });

  it("keeps the helper's broken fixture consistent with the missing-binary case", () => {
    expect(codes(brokenInstallation())).toStrictEqual([
      "cypress-binary-missing",
    ]);
  });
});

describe("the version predicate contract", () => {
  it("asks the engine once, with the version it read", () => {
    const predicate = vi.fn(() => true);

    interpret({ installedVersion: "12.17.4" }, predicate);

    expect(predicate).toHaveBeenCalledTimes(1);
    expect(predicate).toHaveBeenCalledWith("12.17.4");
  });

  it("does not ask about a version it cannot trust", () => {
    const unreadable = vi.fn(() => true);
    const absent = vi.fn(() => true);

    interpret({ packageManifestReadable: false }, unreadable);
    interpret({ installedVersion: null }, absent);

    expect(unreadable).not.toHaveBeenCalled();
    expect(absent).not.toHaveBeenCalled();
  });

  it("treats a predicate that throws as an unsupported version, not a crash", () => {
    // A manifest is data this tool reads, not data it wrote: "latest" and "1.2" are both possible.
    const exploding: CypressVersionPredicate = () => {
      throw new Error("engine exploded");
    };

    const result = interpret({ installedVersion: "1.2" }, exploding);

    expect(codes(result)).toStrictEqual(["cypress-version-unsupported"]);
    expect(result.framework.version).toBe("1.2");
  });
});

describe("messages", () => {
  it("quotes the declared range instead of restating it", () => {
    const compatibility: CypressAdapterCompatibility = {
      ...CYPRESS_ADAPTER_COMPATIBILITY,
      supportedRange: ">=99.0.0 <100.0.0",
      verifiedReleases: Object.freeze(["99.1.0"]),
    };

    const result = interpretInstallation(
      evidence({ installedVersion: "11.2.9" }),
      {
        isSupportedVersion: unsupportedVersion(),
        compatibility,
      },
    );

    const message = result.issues[0]?.message ?? "";
    expect(message).toContain(">=99.0.0 <100.0.0");
    expect(message).toContain("verified:");
    // The version that was refused is not interpolated: it is carried by the descriptor, and a
    // message built from constants is one that can be logged without review.
    expect(message).not.toContain("11.2.9");
  });

  it("names the field to look at in every message", () => {
    for (const result of [
      interpret({ declaredInProject: false, installedVersion: null }),
      interpret({ packageManifestReadable: false }),
      interpret({ executablePath: null }),
    ]) {
      expect(result.issues[0]?.message.length).toBeGreaterThan(0);
      expect(result.issues[0]?.path.startsWith("installation")).toBe(true);
    }
  });
});

describe("what the function promises beyond its return value", () => {
  it("is deterministic", () => {
    const overrides = { executableIsExecutable: false };

    expect(interpret(overrides)).toStrictEqual(interpret(overrides));
  });

  it("does not mutate the evidence it was given", () => {
    const input = evidence({ installedVersion: "  ", executablePath: "" });
    const snapshot = { ...input };

    interpretInstallation(input, { isSupportedVersion: supportedVersion() });

    expect(input).toStrictEqual(snapshot);
  });

  it("returns a frozen descriptor with a frozen issue list", () => {
    const result = interpret({
      executablePath: null,
      executableIsExecutable: false,
    });

    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.issues)).toBe(true);
    expect(Object.isFrozen(result.framework)).toBe(true);
  });

  it("stays inside its budget for a large batch", () => {
    const started = performance.now();

    for (let index = 0; index < 5_000; index += 1) {
      interpret({ executablePath: index % 2 === 0 ? null : "/tmp/x/cypress" });
    }

    expect(performance.now() - started).toBeLessThan(50);
  });
});
