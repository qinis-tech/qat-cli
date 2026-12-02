# 4.3 — A supported project, before initialisation

|                |                                                                                                                   |
| -------------- | ----------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                         |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                              |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                             |
| **Run when**   | Any change to defaults, path resolution, the summary block, or the labels in it                                   |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and a scratch project **with no `qat.config.json`** |

**Proves:** a healthy project describes itself in nine aligned lines, ends in `ready`, writes nothing, and says nothing on
standard error.

This is the suite that sets the baseline every later one is compared against. It is also the only one where the _absence_ of
an output block is the assertion, so it must be run before [4.4](./04-initialising-a-project.md) — see §9 of the index.

## Setup

```bash
cd /tmp/qat-manual
test -f qat.config.json && echo "WRONG: delete it first" || echo "ok: uninitialised"
```

If the file is there, remove it. [4.4](./04-initialising-a-project.md) creates it, and this suite is about the state before
that.

## Commands

```bash
node "$QAT" doctor ; echo "exit=$?"
```

## Expect

Nine lines, exactly these labels, in this order:

```
project    demo
root       /tmp/qat-manual
package    present
framework  cypress 13.15.0 (project install)
declared   devDependencies (^13.15.0)
config     cypress.config.ts
detection  detected
compatibility consistent
result     ready
```

Exit `0`. **Nothing on standard error.** **No `reports`, `evidence` or `env` line** — those appear only when a configuration
resolves, which is [4.4](./04-initialising-a-project.md).

Values will differ on your host: the project name comes from the manifest, `root` from the directory you passed, and
`framework` from the installed package. What must not differ is the _shape_.

## Read for

### 1. Alignment

The values should sit in one column whatever the label's length. In the output above the value begins at index 11 — ten
columns of label plus one space — for every label of ten characters or fewer.

`compatibility` is thirteen characters, so its value begins at index 14 instead. That is the documented behaviour of a
computed pad, and it is the reason adding a longer label cannot misalign the eight beside it.

**A column that steps in by one is the kind of defect nobody reports and everybody notices.** It is invisible in a captured
string that the suite compares line by line, and it is the main reason this step is manual.

### 2. Reachability of `ready`

That `ready` is achievable at all on a project with no `qat.config.json` and a lockfile it never opens. Configuration is
optional; a project that has never been initialised is in a supported state, and the report should say so rather than
nagging.

### 3. The interpreter is part of the verdict — read the failure correctly

If this prints `result     blocked` with a `QAT-H001` finding naming the running Node version, **the tool is right and the
host is wrong**. §3.1 requires Node 24 or later; the runtime check compares the interpreter against the range
`package.json#engines.node` declares, and an unsupported runtime is a blocking finding by policy.

Confirm before going further:

```bash
node --version
```

A pass run on an unsupported runtime proves nothing about a supported one — every later suite that expects exit `0` will
fail for a reason unrelated to what it is testing. Fix the runtime, not the report.

### 4. If it says `ready-with-warnings` and the finding is a `QAT-H` code

Check [§3.4's lockfile](../manual-e2e-testing.md#34-the-projects-to-test-against) before filing anything. Without a lockfile
and without a `packageManager` field, the package-manager check reports `QAT-H002` and the verdict becomes
`ready-with-warnings` — the check working, and the fixture wrong.

### 5. What is deliberately _not_ here

No `specs` line, no `manager` line. Both facts about a project's shape moved to the assessment when it took over correctness
facts, and restoring them is a contract change rather than a missing line. It is recorded in the index's
[known behaviour](../manual-e2e-testing.md#6-known-behaviour-that-is-not-a-defect) table for exactly this reason.

## Record

```
4.3 supported project — PASS on <OS>, Node <version>, <terminal>.
PATH tools: npm <version> (pnpm absent).
Output:
  project    demo
  root       /tmp/qat-manual
  package    present
  framework  cypress 13.15.0 (project install)
  declared   devDependencies (^13.15.0)
  config     cypress.config.ts
  detection  detected
  compatibility consistent
  result     ready
exit 0, stderr empty, no output block.
Notes: values aligned to column 11; `compatibility` to column 14. No specs or manager line, as recorded.
```

## File a defect when

- A label is missing, duplicated, or in a different order.
- The value column steps in by one for any label of ten characters or fewer.
- An output block (`reports`, `evidence`, `env`) appears on a project with no `qat.config.json`.
- `result` says `ready` while a finding above it says `failed`, or while the exit status is non-zero. That contradiction is
  the one the three-axis model exists to prevent, and it is a defect in whichever of the three is wrong.
- Anything at all is written to standard error.
- Exit is anything but `0` — after §3.1 has been satisfied.

Do **not** file: `ready-with-warnings` caused by the missing lockfile, `blocked` caused by an out-of-range runtime, or the
absent `specs`/`manager` lines. All three are recorded and all three are correct.

## Next

[4.4 — Initialising that project](./04-initialising-a-project.md), which adds the configuration file and the output block this
suite deliberately does not show.
