# 4.13 — The options it accepts

|                |                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                              |
| **Applies to** | `dist/cli/index.js`, from anywhere                                                                                     |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                  |
| **Run when**   | Any change to the option surface, the parser, or the format resolution                                                 |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and an initialised scratch project for the advisory case |

**Proves:** no option is advertised and wired to nothing.

An option can be listed in `--help`, accepted by the parser, and reach nothing. No automated case can tell "accepted" from
"acted on" unless it asserts the **effect** — that the document changed shape under a format, that the status moved under
`--strict`, that outcomes outside the requested category are skipped rather than run. This suite is where an inert flag is
caught, and it is the only place in the procedure where that can happen.

## Case 1 — the two spellings of one request agree

```bash
node "$QAT" doctor /tmp/qat-manual --json > /tmp/via-switch.json
node "$QAT" doctor /tmp/qat-manual --format json > /tmp/via-format.json
diff <(jq -S 'del(.assessment, .summary)' /tmp/via-switch.json) \
     <(jq -S 'del(.assessment, .summary)' /tmp/via-format.json)
echo "diff exit=$?"
```

**Expect** no differences, `diff exit=0`.

`--json` is the program-wide switch; `--format json` is this command's own. They are the same request and must not be two code
paths with two answers.

**Read for:** whether the two documents list the same checks **in the same order**. `jq -S` sorts object keys and leaves arrays
alone, so this diff also catches a selection that rendered differently under one spelling — which would show up here and
nowhere else.

> **This is the case whose absence let `--json` do nothing for an entire revision.** `--format json` worked; the switch was
> ignored; no step compared them, so the difference was invisible until a pipeline broke.

Requires bash or zsh for `<(...)`. On Windows, write the two files and `diff` them from Git Bash, or compare with
`jq -S … > a.json` and `> b.json`.

## Case 2 — an explicit format wins over the global switch

```bash
node "$QAT" doctor /tmp/qat-manual --json --format pretty | head -3
```

**Expect** the human summary — a labelled `project` line — not a JSON document.

The more specific request wins. The reverse would make `--format pretty --json` silently ignore the format, which is the kind
of surprise that costs an afternoon of reading the wrong output.

## Case 3 — an unknown format is a usage error, and produces no result

```bash
node "$QAT" doctor /tmp/qat-manual --format yaml > /tmp/stdout.txt 2>/tmp/stderr.txt ; echo "exit=$?"
wc -c /tmp/stdout.txt
cat /tmp/stderr.txt
```

**Expect** exit `2`, `0` bytes on standard output, and a message on standard error naming `yaml` alongside the two formats that
would have worked.

An empty result stream is the assertion: the command rejected the invocation, so it has nothing to say on the stream a pipeline
reads.

## Case 4 — an unknown category is refused by name, and a real one is offered

```bash
node "$QAT" doctor /tmp/qat-manual --category dependencies > /tmp/stdout.txt 2>/tmp/stderr.txt ; echo "exit=$?"
wc -c /tmp/stdout.txt
cat /tmp/stderr.txt
```

**Expect** exit `2`, `0` bytes on standard output, `dependencies` quoted back, and at least one _real_ category in the list —
`runtime` is the shortest to check for.

This is the counterpart of [4.1](./01-startup-and-help.md): there the help text is read, here the parser is. If one names eight
categories and the other refuses one of them, the two have drifted.

## Case 5 — options are refused before the directory is read

```bash
node "$QAT" doctor /nonexistent --format yaml ; echo "exit=$?"
```

**Expect** the message about `yaml`, and **not** a message about a directory.

A bad flag must not send the reader to investigate a path. If this says "is not a directory", validation has moved after
resolution — and the ordering case 1 depends on no longer holds either.

## Case 6 — a category selects work rather than hiding it

```bash
node "$QAT" doctor /tmp/qat-manual --category runtime --format json \
  | jq -r '.report.outcomes[] | "\(.status)\t\(.category)\t\(.check)"'
```

**Expect** every non-`skipped` line to say `runtime`, and every `skipped` line to name a check from another category.

**Read for:** the count. It must equal the count with no `--category`, because nothing is omitted — a filtered check is
_skipped_, not dropped:

```bash
node "$QAT" doctor /tmp/qat-manual --format json | jq '.report.outcomes | length'
node "$QAT" doctor /tmp/qat-manual --format json --category runtime | jq '.report.outcomes | length'
```

Two equal numbers. A report that hid what it did not look at could not be audited, and "we did not look" is the fact a reader
most needs to see.

## Case 7 — `--strict` promotes advice to a status, and only under `--strict`

With [4.12](./12-package-manager-disagreement.md)'s advisory in place — a second lockfile is the quickest:

```bash
printf 'lockfileVersion: 9.0\n' > /tmp/qat-manual/pnpm-lock.yaml
node "$QAT" doctor /tmp/qat-manual > /tmp/relaxed.txt ; echo "relaxed: $?"
node "$QAT" doctor /tmp/qat-manual --strict > /tmp/strict.txt ; echo "strict: $?"
diff /tmp/relaxed.txt /tmp/strict.txt ; echo "report diff=$?"
rm /tmp/qat-manual/pnpm-lock.yaml
```

**Expect** `relaxed: 0`, `strict: 2`, and `report diff=0`.

**Read for:** whether the **report** changes under `--strict`. It must not: strictness is a property of the run, not of a
finding — the same words, the same codes, the same severities, and only the exit status moves. A report that got louder under
`--strict` would be two reports, and a consumer would not know which one it had.

## Gap-closing — `--cwd` acts

```bash
cd /tmp
node "$QAT" doctor --cwd /tmp/qat-manual | head -2
```

**Expect**

```
project    demo
root       /tmp/qat-manual
```

`--cwd` is a program-wide option, which puts it in exactly the class this suite exists for: accepted by the parser, ignored by
the handler, invisible unless you assert its effect. The `root` line is that effect.

## The case this suite does **not** have

`--env` is forwarded to the run, and there is no manual step that proves the report changes because of it. Every other option
here has one.

If you can construct the observation — a configuration declaring two profiles, `--env` naming the one that is _not_ the default,
and an `env` line or a finding that moves — add it here. If the report is identical either way, that is worth knowing too: it
means the flag reaches the run and the report simply does not reflect it yet, which is a documented limitation rather than an
inert flag.

Record whichever you find. An option nobody can demonstrate the effect of is an option nobody has tested, and this is the suite
where that judgement belongs.

## A note on the counts in this file

The opening paragraph of this suite in earlier revisions claimed four refusals and two equivalences. There are seven cases: three
refusals, one equivalence, three behaviours. Fix the count or the cases — a suite that miscounts itself stops being read as a
description of the product.

## Restore the scratch project

```bash
rm -f /tmp/qat-manual/pnpm-lock.yaml /tmp/qat-manual/bun.lockb
git -C /tmp/qat-manual status 2>/dev/null || ls -A /tmp/qat-manual
```

## Record

```
4.13 options — PASS on <OS>, Node <version>, <terminal>.
Output:
  1  --json and --format json      diff empty, exit 0
  2  --json --format pretty        human summary printed, not JSON
  3  --format yaml                 exit 2, stdout 0 bytes, names yaml and both formats
  4  --category dependencies       exit 2, stdout 0 bytes, names the eight real categories
  5  /nonexistent --format yaml    complained about the format, not the directory
  6  --category runtime            15 skipped in other categories, non-skipped all runtime, total unchanged (16 = 16)
  7  --strict                      relaxed 0 → strict 2; report diff empty
  cwd --cwd /tmp/qat-manual        root line showed /tmp/qat-manual
Notes: the three refusals produced byte-identical standard output (empty) and differ only on standard error.
--env: <what you observed, or that no observation was possible>
```

## File a defect when

- The two spellings produce different documents, in content **or** in order.
- `--json --format pretty` prints JSON.
- A refusal writes anything to standard output, exits `0`, or exits `1`.
- A refusal's message does not name the value that would have worked, or the supported set.
- `--category <one>` changes the outcome count.
- The report differs between relaxed and strict runs.
- `--cwd` does not move the `root` line.
- An option is accepted and demonstrably changes nothing — the defect class this suite exists for, and the one every exit status
  can be right about.

Do **not** file: an explicit format overriding the switch; a filtered check appearing as `skipped`; the refusals sharing exit
`2`. All three are the contract.

## Back to the index

[Manual end-to-end testing](../manual-e2e-testing.md) — the preconditions every suite assumes, the known-behaviour table, and how
to record a pass.
