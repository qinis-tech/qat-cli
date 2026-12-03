# 4.2 — Version and unknown input

|                |                                                                                                                                               |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                                     |
| **Applies to** | `dist/cli/index.js`, run from anywhere                                                                                                        |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                                         |
| **Run when**   | Any change to the parser, the error rendering, the version resolution, the registered option surface, or a command's **argument declaration** |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and `$QAT` exported                                                             |

**Proves:** the binary states which version it is, and answers a wrong command line with a suggestion, a named cause and an
exit status rather than a stack.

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

One more status to rule out, because it has happened: **the internal-defect status must not appear for any of these.** A
usage mistake that reaches the catch-all handler has escaped the shared error model, and the status a caller sees then
describes a defect in the tool rather than a mistake on their command line. Two statuses for one class of failure is exactly
what a script cannot branch on.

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

### 4. Does each refusal name the thing that was actually wrong?

Exit `2` is the status for every usage mistake, so the status alone distinguishes nothing. **Read the sentence**, and check
it against the symptom:

| The message says                            | It means                                                 | Where to look                                                                |
| ------------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `Unknown command '<word>'`                  | the first word is not a registered command               | the command registry; the suggestion names the candidate                     |
| `unknown option '<flag>'`                   | a flag no command declares                               | that command's option declaration, or the program's                          |
| `too many arguments for '<command>'`        | the command declares fewer positionals than you supplied | **the argument declaration** — this is a missing capability, not a bad value |
| `Unknown output format`, `Unknown category` | the command's own validation refused a value             | its `options.ts`, and the catalogue the value is checked against             |

The third row is the one that misleads. `too many arguments` contains no path, no flag and no value — because the argument
never reached the handler. It reads like a mistyped input and is a **missing declaration**, which is why a form that
`--help` advertises can be rejected this way while looking, from the exit code alone, like an ordinary refusal.

Which is the trap to avoid here: `qat init /tmp/project --replace` exits `2`, and you cannot tell from the status whether
`--replace` was refused or the directory was. **Run the form in the Commands block** — `init --replace`, no positional — so
the flag is the only thing wrong with the line.

## Three probes worth adding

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

```bash
node "$QAT" doctor --format yaml ; echo "exit=$?"
```

A refusal from a **command's own validation** rather than from the parser. It must carry the same `QAT1001` code and the
same status as the two parser refusals above; the shared error model is the claim, and this is the probe that tests it from
the other side. (What the message says about the value is [4.13](./13-option-surface.md)'s subject.)

None of the three is required for a pass. If you run them, put the result in the notes rather than in a "PASS" with no
evidence.

## Where this text comes from

| What you are reading        | Declared in                                                                                                                                              |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The version string          | `package.json#version`, resolved by walking up to the nearest manifest — so a **stale `dist`** or a copied package layout shows up here and nowhere else |
| The suggestion              | The parser's own near-miss matching; the candidate list is the registered commands                                                                       |
| "unknown option" text       | The parser, for a flag no command declares                                                                                                               |
| "too many arguments" text   | The parser, from the command's `arguments` declaration — an absent one produces it for every positional the user supplies                                |
| `QAT1001` and its rendering | The shared error model — the same code and the same shape every command's usage error produces                                                           |

The last row is the one to keep in mind: `QAT1001` should appear whether the refusal came from the parser, from a command's
own option validation, or from a log level the program does not know. Two codes for one class of mistake would mean a script
had to know which layer refused it — and the historical version of this defect was worse than two codes: a private marker
the mapper had never seen, which reported a mistyped flag as an internal defect and a different status with it.

## Record

```
4.2 version and unknown input — PASS on <OS>, Node <version>, <terminal>.
Output:
  --version       0.1.0, stdout, stderr empty, exit 0
  docter          error: QAT1001: Unknown command 'docter'.  Did you mean 'doctor'?  stderr, stdout empty, exit 2
  --nope          error: QAT1001: unknown option '--nope'.  stderr, stdout empty, exit 2
  init --replace  error: QAT1001: unknown option '--replace'.  stderr, stdout empty, exit 2
Notes: -V printed identical text on identical streams; `Doctor` also suggested. No stack traces; no exit 1; no internal-defect
status anywhere. `doctor --format yaml` carried the same QAT1001 code.
```

Quote the **code and the message**, not just the status. `exit 2` is true of a correct refusal and of a refusal for the
wrong reason — the sentence is the part that distinguishes them.

## File a defect when

- `--version` prints anything other than the manifest's version, or prints it to standard error.
- A wrong command produces no suggestion, or a suggestion that is not a registered command.
- Any of the four writes to standard output, or exits `0`, or exits `1`.
- A stack trace appears in default output — it is noise to the user and an information leak to everyone else.
- A usage mistake produces a status other than the usage status — in particular the internal-defect status. The error has
  escaped the shared model, and the code a script matches on is now lying about what happened.
- A refusal names something other than the thing that was wrong: a path when the flag was at fault, or `too many arguments`
  for a form `--help` advertises (which is [4.1](./01-startup-and-help.md)'s finding as well as this one).
- `init --replace` is **accepted**. File this immediately; it is the one finding in the suite with a plausible path to data
  loss.

Do **not** file: a different suggested command when two are equally close. Ties are a preference, and the parser's choice
is as defensible as yours — see [Raising a defect](../manual-e2e-testing.md#8-raising-a-defect).

## Next

[4.3 — A supported project](./03-supported-project.md), which is the first suite that reads a real project rather than the
command line.
