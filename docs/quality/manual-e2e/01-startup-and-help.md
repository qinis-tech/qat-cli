# 4.1 — Startup and help

|                |                                                                                            |
| -------------- | ------------------------------------------------------------------------------------------ |
| **Status**     | Normative                                                                                  |
| **Applies to** | `dist/cli/index.js`, run from anywhere                                                     |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                      |
| **Run when**   | Any change to the option surface, the command registry, the help text, or the category set |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and `$QAT` exported          |

**Proves:** a reader can find the command they want and the filter they need, from `--help` alone.

This is the one suite whose subject is the tool's _self-description_. Everything else checks behaviour; this checks whether
the behaviour is discoverable, and whether the words that describe it are the words the code actually honours.

## Commands

```bash
node "$QAT" --help
node "$QAT" doctor --help
node "$QAT" init --help
```

## Expect

**`--help`** — a command list containing `doctor` **and** `init`, each with a summary beside its name, then the global
options: `-V, --version`, `--cwd`, `--log-level`, `--json`, `--debug`, `-h, --help`. Exit `0`.

**`doctor --help`** — a usage line naming `[directory]`, the option list, and an `Examples:` block. Exit `0`.

**`init --help`** — the same shape, with its own usage and examples. Exit `0`.

Nothing on standard error, in any of the three.

## Read for

Four things, in increasing order of how easy they are to miss.

### 1. Does the command list tell you which command you want?

Not "does it name them" — does the _summary_ distinguish them. `doctor` reports; `init` writes. A list of names with no
summaries sends the reader to `man`, or to guess.

### 2. Could you paste an example and run it?

The `Examples:` block is the fastest documentation the tool has. An example is worth keeping only if it is valid: one that
names a flag that no longer exists is worse than no example, because it has been trusted.

### 3. Are the categories in `--category` the eight the catalogue declares?

This is the assertion the whole suite exists for, and it is invisible everywhere else.

The description must name exactly:

```
runtime · package-manager · project-structure · cypress-installation
cypress-configuration · qat-configuration · environment-profiles · output-permissions
```

A name that reads plausibly and exists nowhere — `dependencies`, `filesystem`, `ci` — is the defect this step exists to
catch. The JSON document shows only _outcomes_, so a help text promising a filter that selects nothing looks exactly like a
working one when you inspect the output rather than the help. **The eight names have drifted once already**, which is why
this is a numbered step rather than a note.

Two further readings of the same line:

- **Order.** The names appear in the catalogue's declaration order, not alphabetically. That is deliberate — it is the order
  a report reads in — so a sorted list is a change worth noticing rather than a tidy-up.
- **Completeness both ways.** A missing name is the failure above; an _extra_ name is the same defect from the other side,
  and `--category` will refuse it.

### 4. Does `--format` state its default without supplying it?

`(default: pretty)` must be visible in the description. Whether it is _stated_ or _supplied_ is not something you can see
here — [4.13](./13-option-surface.md) is where you find out, because a supplied default is what makes the program-wide
`--json` switch unreachable while `--help` goes on advertising it.

## Where this text comes from

Useful when you find a defect and need to know what to edit, and useful for judging whether the text can be right:

| What you are reading                | Declared in                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| Command summaries                   | `src/cli/commands/*/contract.ts` — `DOCTOR_SUMMARY`, the `init` definition                 |
| Option descriptions and the default | `src/cli/commands/doctor/contract.ts` — `DOCTOR_OPTIONS`                                   |
| The category list                   | Derived from `CheckCategory`, so a wrong name here means a wrong import, not a wrong array |
| Global options                      | `src/cli/program.ts`                                                                       |

A defect in any of these is a defect in a _declaration_, which means it is fixable in one place and testable without a
terminal — the [help suite](../../development/testing-standards.md) already asserts that help renders the registered
summary, so a wording change is normally caught there. What it cannot catch is a name that is _registered_ and wrong, which
is this step.

## Record

```
4.1 startup and help — PASS on <OS>, Node <version>, <terminal>.
Output: command list names doctor and init, each with a summary; doctor --help lists the eight categories in
declaration order and an Examples: block; all three exit 0, stderr empty.
Notes: <a name you would have expected and did not see, or a wording that sent you to the wrong command>
```

A `PASS` with no quoted output is a claim. Quote the category line at minimum — it is the one line this suite exists for.

## File a defect when

- A category name in the description is not one of the eight, or one of the eight is missing.
- A category name reads plausibly and `qat doctor --category <that name>` refuses it — the two disagree, and the help text
  is the one that lied.
- An example cannot be pasted and run.
- A command has no summary, or its summary does not distinguish it from its neighbour.
- Help exits non-zero, or writes anything to standard error.

Do **not** file: wording preferences with no effect on what a reader would do next. Those belong in a discussion — see
[Raising a defect](../manual-e2e-testing.md#8-raising-a-defect).

## Next

[4.2 — Version and unknown input](./02-version-and-unknown-input.md), which checks what the binary says when the command line is
wrong rather than absent.
