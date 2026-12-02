# 4.5 — A project with warnings

|                |                                                                                                      |
| -------------- | ---------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                            |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                 |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                |
| **Run when**   | Any change to warning wording, severity classification, the `QAT-D` codes, or the verdict vocabulary |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed — the project has a configuration                    |

**Proves:** an advisory condition reads as advice, changes the verdict word, and still exits `0`.

This is the suite where the two axes the whole model is built on become visible at once: the **status** moves from `ready` to
`ready-with-warnings`, while the **severity** of the finding is `warning` — and neither of them is the exit status, which
stays `0`.

## Why the manifest, and why moved rather than deleted

One deletion, one condition. Removing `package.json` produces exactly one finding and changes no other part of the report,
which makes it the cleanest way to isolate "advisory" from "blocking" without touching the configuration that
[4.4](./04-initialising-a-project.md) just wrote.

Moved, not deleted, because the next two suites need it back. A suite that leaves the fixture damaged turns every step after
it into a puzzle.

## Commands

```bash
mv package.json package.json.bak
node "$QAT" doctor ; echo "exit=$?"
mv package.json.bak package.json
```

## Expect

```
result     ready-with-warnings

QAT-D010 warning
  <a sentence naming package.json>
  fix: <a next step you could take>
```

Exit `0`. Standard error empty. The rest of the report — the eight facts and the output block from
[4.4](./04-initialising-a-project.md) — unchanged.

## Read for

### 1. Does the warning read as advice rather than as an error?

This is the whole of the suite. Read the block as somebody who has just cloned a repository and wants to know whether to keep
going:

- Does it say what is missing, or does it say the project is broken?
- Would you read past it?
- Does the `fix:` name something you could actually do?

If the answer to the second is no, the wording is wrong — because **the exit status is `0`**, and the wording is the only
thing telling the reader this is survivable. A pipeline cannot see a warning; a person can, and only if the sentence earns it.

### 2. Is it exactly one finding?

Two findings for one deletion is what you would see if the layers double-reported. The manifest is gone, and the lockfile
that used to sit beside it — `package-lock.json` — is still there, so the package-manager check still identifies npm and stays
quiet. That is the check working: one condition, one row.

If a `QAT-H002` appears here, the package-manager check has started depending on the manifest rather than on the lockfile, and
that is a defect in [4.12](./12-package-manager-disagreement.md)'s subject rather than in this one.

### 3. Did the verdict move, and the severity stay where it belongs?

```
result     ready-with-warnings     ← the status axis
QAT-D010 warning                   ← the severity of the finding
```

A `warning` severity does not make a `failed` status, and an advisory condition does not make a blocking verdict. If `result`
says `blocked`, severity and status have been conflated somewhere — the defect the three-axis model exists to prevent.

### 4. Does `--strict` change only the status?

Optional here, and covered in full by [4.8](./08-exit-statuses.md). If you run it:

```bash
mv package.json package.json.bak
node "$QAT" doctor --strict ; echo "strict: $?"
mv package.json.bak package.json
```

The **report must be byte-identical** and only the exit status should move to `2`. A report that got louder under `--strict`
would be two reports, and a consumer would not know which one it had.

## Where this comes from

| What you are seeing         | Declared in                                                                                                                          |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| `QAT-D010` and its severity | The detection catalogue — `QAT-D010` is `ManifestMissing`, and its severity is declared once, not chosen where the finding is raised |
| The verdict word            | The execute gate, which reads the finding's severity rather than its own opinion                                                     |
| Exit `0`                    | The exit-status rule: an advisory finding does not block                                                                             |
| The `fix:` sentence         | The guidance entry for that code                                                                                                     |

## Record

```
4.5 warnings — PASS on <OS>, Node <version>, <terminal>.
Output:
  result     ready-with-warnings
  QAT-D010 warning
    <the sentence>
    fix: <the remedy>
  exit 0, stderr empty, one finding.
Notes: reads as advice; I would have read past it. `--strict` moved the status to 2 and left the report unchanged.
Manifest restored: git status / ls shows package.json present.
```

Confirm the restore before moving on:

```bash
test -f package.json && echo "ok: restored" || echo "WRONG: manifest still missing"
```

## File a defect when

- `result` stays `ready`. The condition was found and did not reach the verdict.
- `result` says `blocked`. Severity and status have been conflated.
- More than one finding appears for one deletion.
- A `QAT-H002` appears — the package-manager check has started reading the manifest.
- The warning reads as a failure, or the `fix:` names nothing doable.
- Exit is anything other than `0`.
- Anything is written to standard error.

Do **not** file: the absence of a `specs` or `manager` line; the presence of the output block (the configuration exists); the
finding appearing at all. All three are correct.

## Next

[4.6 — A project that is blocked](./06-blocked-project.md), which is the same shape one severity higher — and is the pair
this suite exists to contrast with.
