# 4.4 — Initialising that project

|                |                                                                                                          |
| -------------- | -------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                     |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                    |
| **Run when**   | Any change to initialisation, the safe writer, the generated document, the defaults, or the output block |
| **Requires**   | [4.3](./03-supported-project.md) passed on the same scratch project, which leaves it **uninitialised**   |

**Proves:** `init` writes two fields and nothing else, is safe to run twice, and the report gains an output block that names
where a run would write.

## Setup

```bash
cd /tmp/qat-manual
test -f qat.config.json && echo "WRONG: delete it and re-run 4.3" || echo "ok: uninitialised"
```

Do not run this before [4.3](./03-supported-project.md). The report gains a third block only once a configuration resolves,
so running `init` first makes 4.3's nine-line expectation impossible to meet — and you will spend ten minutes deciding
whether the extra block is a defect.

## Commands

```bash
node "$QAT" init ; echo "exit=$?"
cat qat.config.json
node "$QAT" doctor ; echo "exit=$?"
node "$QAT" init ; echo "exit=$?"
```

## Expect

### The first `init`

A `created` line naming the **absolute** path — `/tmp/qat-manual/qat.config.json`, not the relative argument you typed — exit
`0`, standard error empty.

### The file

```json
{
  "version": 1,
  "framework": "cypress"
}
```

Two fields. Two-space indentation. A trailing newline. Nothing else — no output paths, no environment, no placeholder
comments. `cat` is enough; `cat -A` shows the line endings if you want to be sure.

### The second `doctor`

Thirteen lines: the eight facts from [4.3](./03-supported-project.md), a blank line, three lines of output block, then the
verdict — which has moved from ninth to last:

```
project    demo
root       /tmp/qat-manual
package    present
framework  cypress 13.15.0 (project install)
declared   devDependencies (^13.15.0)
config     cypress.config.ts
detection  detected
compatibility consistent

reports    /tmp/qat-manual/results/reports
evidence   /tmp/qat-manual/results/evidence
env        none selected; declare one, or set defaultEnvironment
result     ready
```

Exit `0`, standard error empty.

### The second `init`

An `exists` line naming the same path, exit `0`, standard error empty — and a file whose bytes are unchanged.

## Read for

Four things, none of which the suite can judge.

### 1. Does the file look like something a person wrote?

Two fields and a trailing newline. A scaffold that filled in every default would freeze today's values into a decision nobody
made — the defaults would then be indistinguishable from choices — and one that scaffolded an example environment would be
inventing a target nobody chose.

The restraint is the feature. Ask: would you be surprised to find this file in a pull request?

### 2. Does the `env` line read as guidance or as a complaint?

```
env        none selected; declare one, or set defaultEnvironment
```

This is the one line in the report that prevents a failed run six steps later, and it is the only sentence here that is
_advice_ rather than a fact. It has to be worth reading: an instruction for a state the reader can fix, not a reproach for a
project that is fine.

[4.11](./11-environment-declarations.md) exercises the other three wordings this line can take.

### 3. Are the output paths obviously _inside the project_?

```
reports    /tmp/qat-manual/results/reports
evidence   /tmp/qat-manual/results/evidence
```

A reader should not have to compare prefixes to work that out. Both are absolute — because a writer needs an absolute path and
a reader needs to see where files will land — and both are under the project root, which is the property that matters.

`results/` does **not** exist yet. The report names the directory; nothing creates it. That distinction is the whole of the
lazy-creation policy, and [4.9](./09-nothing-written-nothing-run.md) is where you confirm it.

### 4. Does "nothing was changed" read as success?

The second `init` exits `0` deliberately: a provisioning script that runs twice must not fail, because the postcondition —
this project has a usable configuration — already holds. But the exit status is silent in a terminal, so **the wording is the
only thing carrying it**. `exists` has to read as "already done" rather than as "blocked".

### The evidence, rather than the claim

```bash
sha256sum qat.config.json
node "$QAT" init >/dev/null
sha256sum qat.config.json
```

Identical hashes. That is the difference between "does not replace" as a claim and as a fact, and it is worth doing once per
pass.

## Where this comes from

| What you are seeing              | Declared in                                                                                 |
| -------------------------------- | ------------------------------------------------------------------------------------------- |
| The two fields                   | The generator, which emits only what has no default                                         |
| The `created` / `exists` wording | The initialisation service's outcome, rendered by the output layer                          |
| The output block's position      | The report renderer — between the facts and the verdict, so causes read before consequences |
| The paths                        | The configuration resolver's defaults, anchored against the project root                    |

The third row is worth noticing: `result` moving to last is not cosmetic. The block is part of the summary, and a verdict
printed above it would be a conclusion before the evidence.

## Record

```
4.4 initialisation — PASS on <OS>, Node <version>, <terminal>.
Output:
  created    /tmp/qat-manual/qat.config.json
File: { "version": 1, "framework": "cypress" }, two-space indent, trailing newline.
Second doctor: thirteen lines, output block between compatibility and result, exit 0, stderr empty.
Second run:
  exists     /tmp/qat-manual/qat.config.json   exit 0
Notes: sha256sum identical across the second run. reports/evidence named by doctor, results/ not created.
```

## File a defect when

- The file contains anything beyond `version` and `framework`, or has no trailing newline, or is not two-space indented.
- `created` names a relative path, or a path that is not the project root you passed.
- The second run exits non-zero, or its wording reads as a failure rather than as a completed state.
- The second run changes a byte of the file.
- The output block is missing on the second `doctor`, appears before `compatibility`, or appears on the _first_ `doctor` of
  [4.3](./03-supported-project.md).
- `results/` exists after either command.
- A `.tmp` file is left beside the configuration on a run that completed normally.

Do **not** file: exit `0` on `exists`; the absence of example content in the generated file; the two-field minimum. All three
are recorded in [known behaviour](../manual-e2e-testing.md#6-known-behaviour-that-is-not-a-defect).

## Next

[4.5 — A project with warnings](./05-project-with-warnings.md), which removes a file rather than adding one.
