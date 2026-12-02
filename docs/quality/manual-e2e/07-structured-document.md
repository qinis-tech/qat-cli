# 4.7 — The structured document

|                |                                                                                                                                      |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| **Status**     | Normative                                                                                                                            |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                                                 |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                                |
| **Run when**   | Any change to the document's shape, the JSON renderer, or the split between the two streams                                          |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed — `qat.config.json` must exist, so `assessment.configuration` has something to carry |

**Proves:** `--format json` writes one parseable document and nothing else, on standard output, and the document answers "can
this project run?" without being reassembled.

## Commands

```bash
node "$QAT" doctor --format json | jq .assessment.diagnosis.identity
node "$QAT" doctor --format json | jq '.assessment.configuration'
node "$QAT" doctor --format json > /tmp/out.json 2>/tmp/err.txt
wc -c /tmp/err.txt
```

## Expect

**First** — an object with `name`, `packageMetadata` and `declaredWorkspaces`, printed with no preprocessing.

**Second** — an object with `reportsDirectory`, `evidenceDirectory` and `environment`, populated because
[4.4](./04-initialising-a-project.md) created the configuration. `null` or absent here means the resolved configuration did not
travel into the document, and every consumer would have to resolve it again.

**Third and fourth** — `/tmp/err.txt` is **0 bytes**. Not one line, not whitespace: zero.

One document per invocation. Exit `0` for all of them.

## Read for

### 1. Is it one document, and nothing else?

```bash
head -c 1 /tmp/out.json ; echo
tail -c 1 /tmp/out.json | od -An -c
```

The file starts with `{` and ends with a newline. No banner above it, no trailing summary below it, no progress line inside it.
A consumer parsing standard output must never have to find where the document begins.

### 2. Is `verdict` there?

```bash
jq -r '.verdict' /tmp/out.json
```

It must print `ready`, `ready-with-warnings` or `blocked` — and it must be **at the top level**, not something a consumer
derives from `assessment.gates.execute.readiness`.

That derivation is what every consumer would otherwise hard-code, differently, and it is one refactor away from disagreeing
with the exit status. The field exists so that "did this project pass" is one lookup.

### 3. Does the shape answer a question you actually have?

```bash
jq '.assessment.gates' /tmp/out.json
```

Ask whether that tells you whether the project can run. If you have to join two fields to find out, the shape is wrong — and
this is the only place that judgement can be made, because a schema test proves the document is well-formed, not that it is
useful.

### 4. Are the two streams genuinely separate?

```bash
node "$QAT" doctor --format json 2>/dev/null | jq -e . >/dev/null && echo "ok: stdout parses alone"
```

`jq -e` exits non-zero if the document is empty or `null`, so this is an assertion rather than a print. If it fails with
anything redirected away from standard error, the document and the diagnostics have been mixed.

### 5. Does the document carry any values it should not?

The configuration block names paths and an environment; it must carry **no variable values and no secrets**. This is the one
place a manual pass can check redaction on real content, because the fixtures cannot know what your `.npmrc` or CI store holds.

The sharpest version is to run it with [4.11](./11-environment-declarations.md)'s profile in place and grep for the values that
configuration names:

```bash
grep -c 'https://staging.example.test' /tmp/out.json   # expect 0
grep -c 'API_TOKEN' /tmp/out.json                      # expect 0 — the name only if it is a required reference, never a value
```

A hit is the most serious finding this procedure can produce.

## Two probes worth adding

```bash
jq -e '.summary.total == (.report.outcomes | length)' /tmp/out.json >/dev/null \
  && echo "ok: totals reconcile"
```

The aggregation invariant, checked on a real document. The suite asserts it against fixtures; this asserts it against
whatever your machine actually produced.

```bash
node "$QAT" doctor --json | jq -r '.verdict'
```

The program-wide switch, not the command's format. It must produce the same document — [4.13](./13-option-surface.md)
compares the two properly, and this is the cheap version that catches an entirely dead switch.

Neither is required for a pass. Put the result in the notes.

## Where this comes from

| What you are seeing                                         | Declared in                                                                            |
| ----------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| The envelope — `verdict`, `assessment`, `report`, `summary` | The document producer in the output layer, which is the one place the shape is defined |
| `assessment.configuration`                                  | The resolution stage, attached to the assessment once the configuration resolves       |
| One document on standard output                             | `reportResult`, which owns the choice of stream and writes the document alone          |
| The absence of anything on standard error                   | The output port's split: results on stdout, every message on stderr                    |
| Exit `0`                                                    | The verdict, which is `ready` on this project                                          |

## Record

```
4.7 document — PASS on <OS>, Node <version>, <terminal>.
Output: three invocations parsed by jq without preprocessing; err.txt 0 bytes; exit 0.
Top-level keys: verdict, assessment, report, summary.
assessment.configuration: reportsDirectory, evidenceDirectory, environment populated.
Source: staged baseUrl and API_TOKEN are absent from the document (0 matches each).
Notes: summary.total equals the outcome count. `--json` produced the same verdict.
```

## File a defect when

- Standard output contains anything a parser has to skip past.
- Standard error is not empty under `--format json`.
- `verdict` is absent, `null`, or only derivable from the gate.
- `assessment.configuration` is absent on a project that has a `qat.config.json`.
- `summary.total` and the outcome count disagree.
- Any configured value — a URL with a host, a variable value, a secret — appears in the document.
- `--json` and `--format json` disagree. That is [4.13](./13-option-surface.md)'s subject, and it is worth a second look
  here because it presents as a broken document rather than as a broken flag.

Do **not** file: timings differing between two invocations; the `assessment` and `summary` blocks carrying values you did not
ask for; the document being large. All three are correct.

## Next

[4.8 — Exit statuses](./08-exit-statuses.md), which reads the process rather than the document.
