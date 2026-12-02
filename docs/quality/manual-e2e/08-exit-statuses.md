# 4.8 — Exit statuses, as a pipeline sees them

|                |                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                             |
| **Applies to** | `dist/cli/index.js`, from anywhere                                                                                    |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                 |
| **Run when**   | Any change to the exit-status mapping, the error categories, or the severity policy                                   |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed; the advisory half needs [4.12](./12-package-manager-disagreement.md) |

**Proves:** the process status distinguishes "the project is blocked" from "the invocation was wrong" from "QAT broke" — and
never spends `1` on any of them.

This is the suite a CI author reads, so it is written as the table rather than as a narrative.

## The contract

| Situation                                                    | Exit | stdout                             | stderr      |
| ------------------------------------------------------------ | ---- | ---------------------------------- | ----------- |
| Healthy project                                              | `0`  | the report                         | empty       |
| Advisory finding, relaxed                                    | `0`  | the report                         | empty       |
| Advisory finding, `--strict`                                 | `2`  | **the same report, byte for byte** | empty       |
| Blocking finding ([4.6](./06-blocked-project.md))            | `2`  | the report                         | empty       |
| Usage error or bad argument ([4.13](./13-option-surface.md)) | `2`  | empty                              | the message |
| A failing test — `qat run`, when it exists                   | `1`  | —                                  | —           |
| Node died before qat decided anything                        | `1`  | —                                  | a stack     |

Two entries share `2` on purpose: an unusable project and an unusable command line are both "your inputs do not make sense".
They remain distinguishable **by stream** — a blocked run still reports on standard output, a usage error has nothing to
report and says so on standard error. A pipeline that needs the finer distinction reads the stream, not the code.

`1` means _a test failed_. Nothing in this command's vocabulary produces it, and a tool that spends it on a missing directory
makes a pipeline unable to tell a bad change from a bad command.

## Commands

```bash
node "$QAT" doctor /tmp/qat-manual >/dev/null 2>&1 ; echo "healthy: $?"
node "$QAT" doctor /nonexistent >/dev/null 2>&1 ; echo "bad argument: $?"
node "$QAT" init /tmp/qat-manual >/dev/null 2>&1 ; echo "already initialised: $?"
```

## Expect

```
healthy: 0
bad argument: 2
already initialised: 0
```

`already initialised: 0` is deliberate: the postcondition — this project has a usable configuration — already holds, and a
provisioning script that runs twice must not fail.

## Then with an advisory finding in place

Set up [4.12](./12-package-manager-disagreement.md)'s quickest case, then:

```bash
printf 'lockfileVersion: 9.0\n' > /tmp/qat-manual/pnpm-lock.yaml
node "$QAT" doctor /tmp/qat-manual ; echo "relaxed: $?"
node "$QAT" doctor /tmp/qat-manual --strict ; echo "strict: $?"
rm /tmp/qat-manual/pnpm-lock.yaml
```

**Expect** `relaxed: 0` and `strict: 2`.

Then remove the advisory and confirm both return to `0`.

## Read for

### 1. Did `1` appear anywhere?

It is the single most useful thing this suite checks. `1` in the sequence above means the binary died rather than answered —
an empty `dist`, an unresolvable import, a broken build. Every other assertion in the manual suite would then be describing a
crash.

### 2. Does `relaxed: 0` hold with an advisory in place?

An advisory condition is advice. A tool that exits non-zero on advice is a tool people pipe through `|| true` — and after
that it exits zero on blockers too, silently. The `0` here is the reason the `2` on blockers is worth anything.

### 3. Does `--strict` move only the status?

```bash
printf 'lockfileVersion: 9.0\n' > /tmp/qat-manual/pnpm-lock.yaml
node "$QAT" doctor /tmp/qat-manual > /tmp/relaxed.txt
node "$QAT" doctor /tmp/qat-manual --strict > /tmp/strict.txt
diff /tmp/relaxed.txt /tmp/strict.txt
rm /tmp/qat-manual/pnpm-lock.yaml
```

**Expect** no differences. Strictness is a property of the **run**, not of a finding: the same words, the same codes, the same
severities, and only the exit status moves. A report that got louder under `--strict` would be two reports, and a consumer
would not know which one it had.

### 4. Is the blocked case `2` and not `0`?

Re-run [4.6](./06-blocked-project.md)'s fixture if you skipped it, and confirm the status while you have both fixtures open.
A blocked project exiting `0` is the defect the whole verdict model was built to prevent, and it presents here as a number
rather than as a sentence.

## Where this comes from

| What you are seeing           | Declared in                                                                                                 |
| ----------------------------- | ----------------------------------------------------------------------------------------------------------- |
| The numbers                   | The shared exit-code contract — derived from the error's **category**, never chosen at the point of failure |
| `2` for a blocked project     | The diagnostics category, applied to a blocking finding                                                     |
| `2` for a bad argument        | The invalid-input category, applied to a usage error                                                        |
| `0` for `already initialised` | The initialisation outcome's own mapping                                                                    |
| `--strict` promoting to `2`   | The run's blocking decision, which folds strictness in before the mapping                                   |

The first row is the one to hold onto: nothing in this list writes a number. If a status looks wrong, the defect is in a
category — which is a much smaller thing to inspect than every place a status is chosen.

## Record

```
4.8 exit statuses — PASS on <OS>, Node <version>, <terminal>.
Output: healthy 0 / bad argument 2 / already initialised 0.
Advisory present: relaxed 0, strict 2; report identical under both (diff empty).
Notes: 1 appeared nowhere. Blocked project re-checked at 2 with its report on stdout.
```

## File a defect when

- `1` appears for any invocation above.
- An advisory condition exits non-zero **without** `--strict`.
- `--strict` does not promote an advisory to `2`.
- The report differs between the relaxed and strict runs.
- A blocked project exits `0`, or a usage error exits `0`.
- A usage error writes anything to standard output, or a blocked run writes anything to standard error.
- The numbers in this file disagree with what your build produced. `docs/` is normative and this file is part of it — the
  disagreement is a defect in whichever is newer, and this is the pairing where that matters most, because a CI job is
  branching on it.

## Next

[4.9 — Nothing written, nothing run](./09-nothing-written-nothing-run.md), which is the last suite that inspects the fixture
rather than the output.
