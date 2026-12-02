# 4.6 — A project that is blocked

|                |                                                                                                               |
| -------------- | ------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                     |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                          |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                         |
| **Run when**   | Any change to blocking severity, placement detection, the `QAT-V` codes, or remediation text                  |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed, and [4.5](./05-project-with-warnings.md)'s manifest restored |

**Proves:** a blocking condition names the file, states the status, offers a remedy — **and the remedy works.**

This is [4.5](./05-project-with-warnings.md) one severity higher, and the pair is the point: the same sentence shape, the same
block layout, and a different verdict word because a different layer classified it. Read them back to back.

## Commands

```bash
mv cypress.config.ts cypress/cypress.config.ts
node "$QAT" doctor ; echo "exit=$?"
```

## Expect

```
result     blocked

QAT-V001 error
  A Cypress configuration was found at cypress/cypress.config.ts, where Cypress does not load it.
  at:  cypress/cypress.config.ts
  fix: Move it to the project root as cypress.config.ts.
```

Exit `2`. **Standard error empty.** The output block from [4.4](./04-initialising-a-project.md) still present, because QAT's own
configuration — `qat.config.json` — is untouched by moving Cypress's.

The `config` fact changes, since there is no longer a configuration at the project root. Read what it says rather than
assuming its wording; what matters is that it agrees with the finding below it.

## Read for

### 1. Does `fix:` name something you could do?

`Move it to the project root as cypress.config.ts.` is a one-line fix. `Check your configuration.` is not — it names a
category of problem rather than an action.

The distinction is not stylistic. A remedy is the only part of a finding a reader executes, and an unexecutable one costs
them a search.

### 2. Is `at:` a portable relative path?

```
at:  cypress/cypress.config.ts
```

Forward slashes, project-relative, no drive letter, no `/home/<username>/…`. Two reasons, and both matter:

- a pasted report must not carry a path from somebody's machine;
- a path is the one field a reader will copy into a command, so it has to be the form their shell will accept on every
  platform this tool supports.

An absolute path here is a defect even though the finding is otherwise correct.

### 3. Is it one finding, or two sentences about one placement?

Some conditions produce two findings legitimately — [4.12](./12-package-manager-disagreement.md) has a case where an advisory
and a blocker appear together, and that is the forwarders working as designed. This is not that case: one file, in one wrong
place, is one condition.

Two findings here means one condition is being reported by two layers, which is the collapse the whole diagnostics chain
exists to prevent.

### 4. Is the exit status `2`, and not `1`?

`2` is the diagnostics code — a considered answer about the project. `1` means Node died before the tool decided anything, and
it would make a pipeline unable to tell a bad project from a broken build.

## Follow the fix, and confirm the report clears

This is the strongest assertion in the whole procedure, and the only one that checks a remedy against the product rather than
against your reading of it.

```bash
mv cypress/cypress.config.ts cypress.config.ts
node "$QAT" doctor ; echo "exit=$?"
```

**Expect** `result     ready`, exit `0`, and no `QAT-V001` block.

A remedy that does not work is worse than no remedy, because it has been trusted. If following the instruction leaves the
finding in place, file it — against the remedy, not against the detection.

## Where this comes from

| What you are seeing         | Declared in                                                                              |
| --------------------------- | ---------------------------------------------------------------------------------------- |
| `QAT-V001` and its severity | The validation catalogue — `QAT-V001` is `ConfigurationMisplaced`, severity `error`      |
| The `at:` path              | The detection result, relativised against the project root before it reaches the finding |
| The `fix:` sentence         | The guidance entry for that code                                                         |
| The verdict word            | The execute gate, from the finding's severity — not from the detection layer             |
| Exit `2`                    | The exit-status rule for a blocking diagnostic finding                                   |

## Record

```
4.6 blocked project — PASS on <OS>, Node <version>, <terminal>.
Output:
  result     blocked
  QAT-V001 error
    A Cypress configuration was found at cypress/cypress.config.ts, where Cypress does not load it.
    at:  cypress/cypress.config.ts
    fix: Move it to the project root as cypress.config.ts.
  exit 2, stderr empty, one finding.
Notes: the remediation worked as written; the report cleared to `ready` with exit 0.
```

Confirm the restore:

```bash
test -f cypress.config.ts && test ! -f cypress/cypress.config.ts && echo "ok: restored" || echo "WRONG: fixture damaged"
```

## File a defect when

- `fix:` names nothing executable, or following it does not clear the finding.
- `at:` shows an absolute path, a Windows drive letter, or backslashes on a POSIX host.
- The block has no `at:` or no `fix:` line when the finding has a path and a remedy.
- `result` stays `ready`, or the exit status is `0` — the finding was classified and did not reach the verdict.
- Exit is `1`, or anything is written to standard error.
- Two findings describe the same placement.
- The output block disappears. QAT's configuration was not touched by this move.

Do **not** file: the `config` fact changing; the finding appearing at all; the block appearing before the verdict rather than
after. All three are correct.

## Next

[4.7 — The structured document](./07-structured-document.md), which is the same project read through the other format.
