# 4.2 — Version and unknown input

|                |                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------ |
| **Status**     | Normative                                                                                              |
| **Applies to** | `dist/cli/index.js`, run from anywhere                                                                 |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                  |
| **Run when**   | Any change to the parser, the error rendering, the version resolution or the registered option surface |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and `$QAT` exported                      |

**Proves:** the binary states which version it is, and answers a wrong command line with a suggestion and an exit status
rather than a stack.

Everything here is a _deliberate_ answer. None of it is a crash, which is why the suite begins with the four cases that
prove the difference.

## Commands

```bash
node "$QAT" --version
node "$QAT" docter
node "$QAT" --nope
node "$QAT" init --replace
```

## Expect

**`--version`** — the version from `package.json` on its own line, on **standard output**, standard error empty, exit `0`.

**`docter`** — `QAT1001: Unknown command 'docter'` with `Did you mean 'doctor'?`, on standard error, standard output empty,
exit `2`.

**`--nope`** and **`init --replace`** — a message naming the unknown option, on standard error, standard output empty, exit
`2` for both.

And in all four: **no stack trace**, and exit `1` nowhere. `1` means Node died before the tool decided anything — an empty
build or an unresolvable import — and it is the one outcome that is never a considered answer.

## Read for

### 1. Is the suggestion there, and is it right?

`Command 'docter'` alone tells the reader what went wrong. `Did you mean 'doctor'?` tells them what to type. The second is
the difference between an error and a correction, and it is the whole reason this case exists rather than being folded into
the unknown-option case above it — a mistyped _command_ is a different code path from a mistyped _flag_, and only one of them
can suggest.

### 2. Is `init --replace` absent?

This command is deliberate. The safe writer implements replacement, with a declared intent and a hash of the file being
replaced — and **no command exposes it**, so no command line can destroy a configuration by accident.

If `init --replace` is accepted, something shipped a destructive option without the semantics it needs. That is a defect of
the most serious kind this suite can find, because the damage is a file somebody else wrote.

### 3. Does the error read as a sentence, and stay on the right stream?

Standard output empty; the message on standard error; no `at`, no `node:internal`, no absolute path into a build directory.
The message ends with the value that would have worked, or the supported set — an error that names neither has told the
reader only that they were wrong.

## Two probes worth adding

Cheap, and each catches a class nothing else in the suite does.

```bash
node "$QAT" -V
```

`-V` and `--version` are two spellings of one request. They must print identical text on identical streams — a broken alias
is invisible until somebody's script uses the short form.

```bash
node "$QAT" Doctor
```

The parser is case-sensitive, so this is an unknown command — and it must still suggest. A suggestion path that only fires
on near-misses in the right case is a suggestion path nobody has tested.

Neither is required for a pass. If you run them, put the result in the notes rather than in a "PASS" with no evidence.

## Where this text comes from

| What you are reading        | Declared in                                                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The version string          | `package.json#version`, resolved by walking up to the nearest manifest — so a **stale `dist`** or a copied package layout shows up here and nowhere else |
| The suggestion              | The parser's own near-miss matching; the candidate list is the registered commands                                                                       |
| "unknown option" text       | The parser, for a flag no command declares                                                                                                               |
| `QAT1001` and its rendering | The shared error model — the same code and the same shape every command's usage error produces                                                           |

The last row is the one to keep in mind: `QAT1001` should appear whether the refusal came from the parser, from a command's
own option validation, or from a log level the program does not know. Two codes for one class of mistake would mean a script
had to know which layer refused it.

## Record

```
4.2 version and unknown input — PASS on <OS>, Node <version>, <terminal>.
Output:
  --version   0.1.0, stdout, stderr empty, exit 0
  docter      QAT1001: Unknown command 'docter'. Did you mean 'doctor'? stderr, exit 2
  --nope      unknown option, stderr, exit 2
  init --replace  unknown option, stderr, exit 2
Notes: -V printed the same text; `Doctor` also produced the suggestion. No stack traces anywhere.
```

## File a defect when

- `--version` prints anything other than the manifest's version, or prints it to standard error.
- A wrong command produces no suggestion, or a suggestion that is not a registered command.
- Any of the four writes to standard output, or exits `0`, or exits `1`.
- A stack trace appears in default output — it is noise to the user and an information leak to everyone else.
- `init --replace` is **accepted**. File this immediately; it is the one finding in the suite with a plausible path to data
  loss.

Do **not** file: a different suggested command when two are equally close. Ties are a preference, and the parser's choice
is as defensible as yours — see [Raising a defect](../manual-e2e-testing.md#8-raising-a-defect).

## Next

[4.3 — A supported project](./03-supported-project.md), which is the first suite that reads a real project rather than the
command line.
