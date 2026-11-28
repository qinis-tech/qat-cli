/**
 * classify.test.ts
 *
 * The classifier is one question with three inputs — what the inspector saw, what the probe concluded, and
 * whether the invoking operation needs the directory — and one output, a verdict with a reason, a status and a
 * severity. Every case below is a row from that table.
 *
 * Two shapes are worth knowing before reading:
 *
 * - **`kind` is `ResolvedDirectoryKind`, not `DirectoryKind`.** A symlink is not a state the classifier can be
 *   handed, because inspection resolves it before building evidence and reports what it points at. The four
 *   kinds here — `missing | directory | file | unreadable` — are the closed set, which is what makes the
 *   classifier's switch exhaustive and the test's cases complete.
 *
 * - **The verdict echoes its evidence.** No case asserts a value that was not handed in, because the classifier
 *   is not allowed to invent one — a caller who serialises a verdict gets back the exact snapshot the decision
 *   was made from, which is what makes "why did the doctor say that?" answerable from the report alone.
 */

import { describe, expect, it } from "vitest";

import type { ProbeLeftover } from "../../../../src/core/filesystem/probe-ledger.js";
import {
  classifyDirectory,
  isBlocking,
} from "../../../../src/project/directory-health/classify.js";
import type {
  DirectoryEvidence,
  DirectoryReason,
  DirectoryStatus,
  DirectorySeverity,
  ProbeEvidence,
  ResolvedDirectoryKind,
} from "../../../../src/project/directory-health/contracts.js";

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A directory evidence snapshot, in its healthy state.
 *
 * Overrides are `Partial<DirectoryEvidence>` rather than a builder with methods, because every case varies
 * one field and the type already enumerates the fields — a builder would be a third name for the same shape.
 */
function evidence(
  overrides: Partial<DirectoryEvidence> = {},
): DirectoryEvidence {
  return {
    target: "reports",
    configuredPath: "./reports",
    resolvedPath: "/project/reports",
    displayPath: "reports",
    kind: "directory",
    parent: "exists-writable",
    probe: { outcome: "writable" },
    ...overrides,
  };
}

/** A probe that ran and was refused, with the errno it reported. */
function notWritable(errno?: string): ProbeEvidence {
  return errno === undefined
    ? { outcome: "not-writable" }
    : { outcome: "not-writable", errno };
}

/** A leftover as the probe ledger would report one. */
const LEFTOVER: ProbeLeftover = {
  path: "/project/reports/.qat-probe-0123456789abcdef.tmp",
  reason: "syscall-failed",
  errno: "EACCES",
};

/* -------------------------------------------------------------------------- */
/* Directory exists, probe succeeded                                           */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the directory is usable", () => {
  it("reports DIR_OK for a writable directory with nothing to mention", () => {
    const verdict = classifyDirectory(evidence(), { required: true });

    expect(verdict.reason).toBe<DirectoryReason>("DIR_OK");
    expect(verdict.status).toBe<DirectoryStatus>("pass");
    expect(verdict.severity).toBe<DirectorySeverity>("information");
  });

  it("keeps DIR_OK a pass even when the directory is required, because nothing is wrong", () => {
    // The requirement changes the *consequence* of a failure, never the meaning of a pass. A classifier that
    // elevated a healthy directory because something needed it would be reporting the caller's requirement
    // rather than the filesystem's state.
    expect(
      classifyDirectory(evidence(), { required: true }).status,
    ).toBe<DirectoryStatus>("pass");
    expect(
      classifyDirectory(evidence(), { required: false }).status,
    ).toBe<DirectoryStatus>("pass");
  });

  it("reports DIR_OUTSIDE_PROJECT when the path escapes the project root", () => {
    // Advisory, and still a pass: writes will succeed there — the finding is that a checkout will not contain
    // them. Blocking a run that is going to work would be wrong, and saying nothing would hide a real surprise.
    const verdict = classifyDirectory(
      evidence({ displayPath: "../shared/reports" }),
      { required: true },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_OUTSIDE_PROJECT");
    expect(verdict.status).toBe<DirectoryStatus>("pass");
    expect(verdict.severity).toBe<DirectorySeverity>("warning");
  });

  it("recognises the bare `..` form, not only a `../` prefix", () => {
    // The two cases a path can escape by. `..` on its own is the parent of the project root, and a check that
    // only looked for the prefix would miss it.
    const verdict = classifyDirectory(evidence({ displayPath: ".." }), {
      required: false,
    });

    expect(verdict.reason).toBe<DirectoryReason>("DIR_OUTSIDE_PROJECT");
  });

  it.each(["reports", "reports/sub", "reports..named"])(
    "does not treat %s as escaping the project",
    (displayPath) => {
      // `reports..named` is the interesting one: a naive `includes("..")` would flag it, and the classifier
      // uses a prefix match against the path shape rather than a substring search.
      expect(
        classifyDirectory(evidence({ displayPath }), { required: false })
          .reason,
      ).toBe<DirectoryReason>("DIR_OK");
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Directory exists, probe refused                                             */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the probe was refused", () => {
  it.each([
    ["EACCES", "DIR_NOT_WRITABLE"],
    ["EPERM", "DIR_NOT_WRITABLE"],
    ["EROFS", "DIR_READ_ONLY_FILESYSTEM"],
    ["ENOSPC", "DIR_NO_SPACE"],
    ["EDQUOT", "DIR_QUOTA_EXCEEDED"],
    ["EMFILE", "DIR_TOO_MANY_OPEN_FILES"],
    ["ENFILE", "DIR_TOO_MANY_OPEN_FILES"],
    ["ENOTDIR", "DIR_PARENT_IS_FILE"],
    ["EISDIR", "DIR_PATH_IS_FILE"],
    ["ETIMEDOUT", "DIR_PROBE_TIMED_OUT"],
    ["ENOENT", "DIR_UNVERIFIED"],
  ] as const)("maps %s to %s", (errno, expected) => {
    // The errno table is the answer to "why does this matter", and each entry ends in a different instruction:
    // change permissions, mount read-write, free space, raise a quota, close files, replace a file. A classifier
    // that collapsed them into one "not writable" would be technically true and practically useless.
    expect(
      classifyDirectory(evidence({ probe: notWritable(errno) }), {
        required: true,
      }).reason,
    ).toBe<DirectoryReason>(expected);
  });

  it("falls back to DIR_NOT_WRITABLE for an errno it does not recognise", () => {
    // `EUNKNOWN` and anything the table has not met. Vague, and never wrong: the probe was refused, and the
    // classifier says so without inventing a cause.
    expect(
      classifyDirectory(evidence({ probe: notWritable("EUNKNOWN") }), {
        required: true,
      }).reason,
    ).toBe<DirectoryReason>("DIR_NOT_WRITABLE");
  });

  it("falls back to DIR_NOT_WRITABLE when the probe reported no errno at all", () => {
    expect(
      classifyDirectory(evidence({ probe: notWritable() }), { required: true })
        .reason,
    ).toBe<DirectoryReason>("DIR_NOT_WRITABLE");
  });
});

/* -------------------------------------------------------------------------- */
/* Directory exists, probe could not decide                                    */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the probe could not decide", () => {
  it("reports DIR_UNVERIFIED when the probe was skipped by policy", () => {
    // Never a pass: a directory nobody probed is not a directory proven writable. Never a failure: refusing a
    // run on the strength of a check the caller chose not to run would make the policy a footgun.
    const verdict = classifyDirectory(
      evidence({ probe: { outcome: "skipped", errno: "policy-disabled" } }),
      { required: true },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_UNVERIFIED");
    expect(verdict.status).toBe<DirectoryStatus>("indeterminate");
    expect(verdict.severity).toBe<DirectorySeverity>("warning");
  });

  it("reports DIR_PROBE_NAME_COLLISION when every random name was taken", () => {
    // Distinct from "not writable": the probe wrote nothing, so the directory may be perfectly usable — but a
    // directory where three random UUIDs were all occupied is not behaving, and the outcome is a failure the
    // user can act on rather than a pass.
    const verdict = classifyDirectory(
      evidence({ probe: { outcome: "name-collision" } }),
      { required: true },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_PROBE_NAME_COLLISION");
    expect(verdict.status).toBe<DirectoryStatus>("fail");
  });
});

/* -------------------------------------------------------------------------- */
/* Path is missing                                                             */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the path does not exist", () => {
  it("reports DIR_PARENT_IS_FILE when a path segment is a regular file", () => {
    // A structural impossibility, not a permission problem: no invocation can ever succeed, so it is Error
    // whether or not anything needed the directory.
    const verdict = classifyDirectory(
      evidence({
        kind: "missing",
        parent: "is-file",
        probe: { outcome: "skipped" },
      }),
      { required: false },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_PARENT_IS_FILE");
    expect(verdict.status).toBe<DirectoryStatus>("fail");
    expect(verdict.severity).toBe<DirectorySeverity>("error");
  });

  it("reports DIR_MISSING_CREATABLE when the nearest existing ancestor is writable", () => {
    // A supported state, not a problem: a run will create the directory. The information severity says "worth
    // knowing, nothing to do", which is exactly what this is.
    const verdict = classifyDirectory(
      evidence({ kind: "missing", parent: "exists-writable" }),
      { required: true },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_MISSING_CREATABLE");
    expect(verdict.status).toBe<DirectoryStatus>("pass");
    expect(verdict.severity).toBe<DirectorySeverity>("information");
  });

  it.each([
    ["EACCES", "DIR_MISSING_PARENT_UNWRITABLE"],
    ["EPERM", "DIR_MISSING_PARENT_UNWRITABLE"],
    ["EROFS", "DIR_READ_ONLY_FILESYSTEM"],
    ["ENOSPC", "DIR_NO_SPACE"],
    ["EDQUOT", "DIR_QUOTA_EXCEEDED"],
    ["EMFILE", "DIR_TOO_MANY_OPEN_FILES"],
  ] as const)("maps a %s ancestor failure to %s", (errno, expected) => {
    // The ancestor is the directory whose writability decides whether this one can be created, so its
    // failure is classified the same way a direct probe failure would be. Only the storage-wide conditions
    // survive as themselves; the rest collapse to "parent unwritable", because "the directory you asked for
    // is not writable" would be wrong about a directory that does not exist yet.
    expect(
      classifyDirectory(
        evidence({
          kind: "missing",
          parent: "exists-not-writable",
          probe: notWritable(errno),
        }),
        { required: true },
      ).reason,
    ).toBe<DirectoryReason>(expected);
  });

  it("reports DIR_UNVERIFIED when the ancestor could not be located", () => {
    // `parent: "unknown"` is the inspector declining to guess — a path whose walk hit the filesystem root, or
    // an ancestor it could not inspect. Reporting a directory the inspector could not reason about as broken
    // would be inventing a fact.
    const verdict = classifyDirectory(
      evidence({
        kind: "missing",
        parent: "unknown",
        probe: { outcome: "skipped" },
      }),
      { required: true },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_UNVERIFIED");
  });

  it("reports DIR_UNVERIFIED when the missing path was never probed", () => {
    // Same outcome for a different cause: the probe was disabled, so nothing established that the directory
    // could be created or that it could not. Skipping the probe is skipping the answer, not getting a pass.
    expect(
      classifyDirectory(
        evidence({
          kind: "missing",
          parent: "exists-not-writable",
          probe: { outcome: "skipped", errno: "policy" },
        }),
        { required: true },
      ).reason,
    ).toBe<DirectoryReason>("DIR_UNVERIFIED");
  });
});

/* -------------------------------------------------------------------------- */
/* Structural impossibilities                                                  */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the path cannot be what was asked", () => {
  it("reports DIR_PATH_IS_FILE for a regular file at the configured path", () => {
    const verdict = classifyDirectory(
      evidence({ kind: "file", probe: { outcome: "skipped" } }),
      { required: false },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_PATH_IS_FILE");
    expect(verdict.severity).toBe<DirectorySeverity>("error");
  });

  it("reports DIR_NOT_READABLE for a directory that cannot be inspected", () => {
    const verdict = classifyDirectory(
      evidence({ kind: "unreadable", probe: { outcome: "skipped" } }),
      { required: false },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_NOT_READABLE");
    expect(verdict.severity).toBe<DirectorySeverity>("error");
  });

  it.each<[ResolvedDirectoryKind]>([["file"], ["unreadable"]])(
    "reports %s as an error regardless of requirement",
    (kind) => {
      // Structural impossibilities do not become advisory because nothing happened to need the directory. No
      // invocation can succeed with a file at the configured path, and "nothing needed reports today" does not
      // make that any less true.
      expect(
        classifyDirectory(evidence({ kind, probe: { outcome: "skipped" } }), {
          required: false,
        }).severity,
      ).toBe<DirectorySeverity>("error");
    },
  );
});

/* -------------------------------------------------------------------------- */
/* Leftovers outrank everything                                                */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the probe left a file behind", () => {
  it("reports DIR_PROBE_LEFTOVER whatever else is true", () => {
    // QAT's own debris in somebody's repository. Reported before the state of the directory, because the one
    // fact the user has to act on is the file they now own — and it is loud regardless of whether anything
    // required the directory, because debris is not a requirement question.
    const verdict = classifyDirectory(
      evidence({
        kind: "file",
        probe: { outcome: "writable" },
        leftovers: [LEFTOVER],
      }),
      { required: false },
    );

    expect(verdict.reason).toBe<DirectoryReason>("DIR_PROBE_LEFTOVER");
    expect(verdict.status).toBe<DirectoryStatus>("fail");
    expect(verdict.severity).toBe<DirectorySeverity>("error");
  });

  it("reports DIR_PROBE_LEFTOVER even when the directory itself is fine", () => {
    // `DIR_OK` would be the classification on the probe outcome alone. The leftover guard is what stops a
    // green check hiding the file the sweep could not remove.
    expect(
      classifyDirectory(evidence({ leftovers: [LEFTOVER] }), { required: true })
        .reason,
    ).toBe<DirectoryReason>("DIR_PROBE_LEFTOVER");
  });

  it("reports DIR_PROBE_LEFTOVER when the probe outcome says so, even without a leftover list", () => {
    // The defensive branch. A gatherer that set `outcome: "left-behind"` and then dropped the paths would be
    // inconsistent evidence — but reporting it as `DIR_PROBE_LEFTOVER` is still the safe direction, because
    // the alternative is a `DIR_OK` that hides the debris.
    expect(
      classifyDirectory(evidence({ probe: { outcome: "left-behind" } }), {
        required: false,
      }).reason,
    ).toBe<DirectoryReason>("DIR_PROBE_LEFTOVER");
  });
});

/* -------------------------------------------------------------------------- */
/* Severity                                                                    */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — severity", () => {
  it.each<[DirectoryReason, boolean, DirectorySeverity]>([
    // error-when-required: blocks the operation that needed the directory, advises the one that did not.
    ["DIR_NOT_WRITABLE", true, "error"],
    ["DIR_NOT_WRITABLE", false, "warning"],
    ["DIR_READ_ONLY_FILESYSTEM", true, "error"],
    ["DIR_READ_ONLY_FILESYSTEM", false, "warning"],
    ["DIR_NO_SPACE", true, "error"],
    ["DIR_NO_SPACE", false, "warning"],
    ["DIR_QUOTA_EXCEEDED", true, "error"],
    ["DIR_QUOTA_EXCEEDED", false, "warning"],
    ["DIR_TOO_MANY_OPEN_FILES", true, "error"],
    ["DIR_TOO_MANY_OPEN_FILES", false, "warning"],
    ["DIR_MISSING_PARENT_UNWRITABLE", true, "error"],
    ["DIR_MISSING_PARENT_UNWRITABLE", false, "warning"],
    ["DIR_PROBE_NAME_COLLISION", true, "error"],
    ["DIR_PROBE_NAME_COLLISION", false, "warning"],
    // error-always: structural impossibilities and QAT's own debris. Nothing makes them advisory.
    ["DIR_PATH_IS_FILE", true, "error"],
    ["DIR_PATH_IS_FILE", false, "error"],
    ["DIR_PARENT_IS_FILE", true, "error"],
    ["DIR_PARENT_IS_FILE", false, "error"],
    ["DIR_NOT_READABLE", true, "error"],
    ["DIR_NOT_READABLE", false, "error"],
    ["DIR_PROBE_LEFTOVER", true, "error"],
    ["DIR_PROBE_LEFTOVER", false, "error"],
    // warning-always: states the caller is told about but which must not stop anything.
    ["DIR_PROBE_TIMED_OUT", true, "warning"],
    ["DIR_PROBE_TIMED_OUT", false, "warning"],
    ["DIR_UNVERIFIED", true, "warning"],
    ["DIR_UNVERIFIED", false, "warning"],
    ["DIR_OUTSIDE_PROJECT", true, "warning"],
    ["DIR_OUTSIDE_PROJECT", false, "warning"],
    // information: nothing to act on.
    ["DIR_OK", true, "information"],
    ["DIR_OK", false, "information"],
    ["DIR_MISSING_CREATABLE", true, "information"],
    ["DIR_MISSING_CREATABLE", false, "information"],
  ])("classifies %s as %s when required=%s", (reason, required, severity) => {
    // Driven through `classifyDirectory` rather than calling any internal policy table: the table is a
    // constant, and asserting its contents would pin a data structure rather than a behaviour. What is
    // asserted here is that a given reason reaches a given severity with a given requirement — the actual
    // question a caller has.
    const verdict = classifyDirectory(evidenceFor(reason), { required });

    expect(verdict.reason).toBe<DirectoryReason>(reason);
    expect(verdict.severity).toBe<DirectorySeverity>(severity);
  });
});

/* -------------------------------------------------------------------------- */
/* The verdict                                                                 */
/* -------------------------------------------------------------------------- */

describe("classifyDirectory — the verdict", () => {
  it("echoes the evidence it was given, by identity", () => {
    // Not a copy. The verdict is a decision *about* a snapshot, and a caller who serialises the verdict gets
    // the exact evidence the decision was made from — which is what makes "why did the doctor say that?"
    // answerable from the report alone.
    const input = evidence();
    const verdict = classifyDirectory(input, { required: true });

    expect(verdict.evidence).toBe(input);
  });

  it("echoes the requirement, so a stored verdict explains its own severity", () => {
    // A finding needs to say *why* it was an error rather than a warning. Reconstructing that from the current
    // invocation would be wrong for a report being read the next day.
    expect(classifyDirectory(evidence(), { required: true }).required).toBe(
      true,
    );
    expect(classifyDirectory(evidence(), { required: false }).required).toBe(
      false,
    );
  });

  it("echoes the target, so a report knows which directory the verdict is about", () => {
    // `reports` and `evidence` produce structurally identical evidence. The target is the only field that
    // distinguishes them, and every renderer keys off it.
    expect(
      classifyDirectory(evidence({ target: "evidence" }), { required: true })
        .target,
    ).toBe<"evidence">("evidence");
  });

  it("is frozen, so a consumer cannot rewrite a decision it received", () => {
    // The verdict travels into a diagnostic session and may be serialised minutes later. A caller mutating
    // the severity in place would change what the report says it concluded, and nothing would catch it.
    expect(
      Object.isFrozen(classifyDirectory(evidence(), { required: true })),
    ).toBe(true);
  });
});

/* -------------------------------------------------------------------------- */
/* isBlocking                                                                  */
/* -------------------------------------------------------------------------- */

describe("isBlocking", () => {
  it("is true for a failed error, which is what makes a run refuse to start", () => {
    // The pair the whole severity policy exists for. `DIR_NOT_WRITABLE` required is the canonical example:
    // the operation needs the directory, and the directory cannot be written.
    const verdict = classifyDirectory(
      evidence({ probe: notWritable("EACCES") }),
      { required: true },
    );

    expect(verdict.status).toBe<DirectoryStatus>("fail");
    expect(verdict.severity).toBe<DirectorySeverity>("error");
    expect(isBlocking(verdict)).toBe(true);
  });

  it("is false for a failed warning, so an advisory failure never stops anything", () => {
    // The other half of the same pair. A directory a doctor run merely asked about produces the same probe
    // failure at a lower weight, and blocking on it would be refusing work over advice.
    const verdict = classifyDirectory(
      evidence({ probe: notWritable("EACCES") }),
      { required: false },
    );

    expect(verdict.status).toBe<DirectoryStatus>("fail");
    expect(verdict.severity).toBe<DirectorySeverity>("warning");
    expect(isBlocking(verdict)).toBe(false);
  });

  it("is false for a pass that carries a warning", () => {
    // `DIR_OUTSIDE_PROJECT` is the case: usable, and worth mentioning. A boolean test of "blocking" that
    // looked at severity alone would refuse a run over a working directory.
    const verdict = classifyDirectory(
      evidence({ displayPath: "../shared/reports" }),
      { required: true },
    );

    expect(verdict.status).toBe<DirectoryStatus>("pass");
    expect(verdict.severity).toBe<DirectorySeverity>("warning");
    expect(isBlocking(verdict)).toBe(false);
  });

  it("is false for an indeterminate verdict", () => {
    // "I could not establish it" cannot block: a question we failed to answer must not refuse work we can
    // still perform. It also cannot pass — the status is what says so.
    expect(
      isBlocking(
        classifyDirectory(evidence({ probe: { outcome: "skipped" } }), {
          required: true,
        }),
      ),
    ).toBe(false);
  });

  it("is false for every information-severity outcome", () => {
    // Both of the pass-with-nothing-to-say reasons. A block here would make the doctor refuse to run on a
    // project with no problems at all.
    expect(isBlocking(classifyDirectory(evidence(), { required: true }))).toBe(
      false,
    );
    expect(
      isBlocking(
        classifyDirectory(evidence({ kind: "missing" }), { required: true }),
      ),
    ).toBe(false);
  });
});

/* -------------------------------------------------------------------------- */
/* Non-functional                                                              */
/* -------------------------------------------------------------------------- */

describe("non-functional behaviour", () => {
  it("is deterministic: the same inputs produce a deeply equal verdict", () => {
    // A test that runs the classifier twice cannot fail differently between the two runs, and a report
    // serialised twice must not differ. Nothing in the implementation reads a clock, a random source or the
    // environment, so this should be trivially true — which is the point of asserting it.
    const input = evidence({ probe: notWritable("ENOSPC") });

    expect(classifyDirectory(input, { required: true })).toStrictEqual(
      classifyDirectory(input, { required: true }),
    );
  });

  it("does not mutate the evidence it was given", () => {
    // Deep-cloned before and after, because the classifier's contract is to *read* a snapshot. A verdict that
    // wrote to its input — normalising a path, defaulting a probe — would corrupt the evidence a second
    // consumer reads, and the corruption would be invisible because the first verdict was correct.
    const input = structuredClone(
      evidence({ probe: notWritable("EACCES"), leftovers: [LEFTOVER] }),
    );
    const before = structuredClone(input);

    classifyDirectory(input, { required: true });

    expect(input).toStrictEqual(before);
  });

  it("is total: every combination of kind and probe outcome reaches a verdict", () => {
    // A partial function here would leave `evaluate` returning `undefined`, which the runner would report as a
    // defect in itself rather than in the fixture. This asserts the classifier always answers.
    const kinds: readonly ResolvedDirectoryKind[] = [
      "missing",
      "directory",
      "file",
      "unreadable",
    ];
    const probes: readonly ProbeEvidence[] = [
      { outcome: "writable" },
      notWritable("EACCES"),
      { outcome: "skipped" },
      { outcome: "name-collision" },
    ];
    const parents: readonly DirectoryEvidence["parent"][] = [
      "exists-writable",
      "exists-not-writable",
      "is-file",
      "unknown",
    ];

    for (const kind of kinds) {
      for (const probe of probes) {
        for (const parent of parents) {
          const verdict = classifyDirectory(evidence({ kind, probe, parent }), {
            required: true,
          });

          expect(verdict.reason).toBeTruthy();
          expect(verdict.status).toBeTruthy();
          expect(verdict.severity).toBeTruthy();
        }
      }
    }
  });
});

/* -------------------------------------------------------------------------- */
/* Fixtures for the severity table                                             */
/* -------------------------------------------------------------------------- */

/**
 * The evidence that produces a given reason.
 *
 * Every branch of `decideReason` needs its own input shape, and spelling them out at each `.each` row would
 * bury the severity table under seventeen near-identical field sets. This maps a reason to the snapshot the
 * classifier produces it from, so the severity case reads as one table of three columns.
 */
function evidenceFor(reason: DirectoryReason): DirectoryEvidence {
  switch (reason) {
    case "DIR_OK":
      return evidence();

    case "DIR_OUTSIDE_PROJECT":
      return evidence({ displayPath: "../shared/reports" });

    case "DIR_PATH_IS_FILE":
      return evidence({ kind: "file", probe: { outcome: "skipped" } });

    case "DIR_NOT_READABLE":
      return evidence({ kind: "unreadable", probe: { outcome: "skipped" } });

    case "DIR_PARENT_IS_FILE":
      return evidence({
        kind: "missing",
        parent: "is-file",
        probe: { outcome: "skipped" },
      });

    case "DIR_MISSING_CREATABLE":
      return evidence({ kind: "missing", parent: "exists-writable" });

    case "DIR_MISSING_PARENT_UNWRITABLE":
      return evidence({
        kind: "missing",
        parent: "exists-not-writable",
        probe: notWritable("EACCES"),
      });

    case "DIR_READ_ONLY_FILESYSTEM":
      return evidence({ probe: notWritable("EROFS") });

    case "DIR_NO_SPACE":
      return evidence({ probe: notWritable("ENOSPC") });

    case "DIR_QUOTA_EXCEEDED":
      return evidence({ probe: notWritable("EDQUOT") });

    case "DIR_TOO_MANY_OPEN_FILES":
      return evidence({ probe: notWritable("EMFILE") });

    case "DIR_NOT_WRITABLE":
      return evidence({ probe: notWritable("EACCES") });

    case "DIR_PROBE_NAME_COLLISION":
      return evidence({ probe: { outcome: "name-collision" } });

    case "DIR_PROBE_TIMED_OUT":
      return evidence({ probe: notWritable("ETIMEDOUT") });

    case "DIR_UNVERIFIED":
      return evidence({ probe: { outcome: "skipped" } });

    case "DIR_PROBE_LEFTOVER":
      return evidence({ leftovers: [LEFTOVER] });
  }
}
