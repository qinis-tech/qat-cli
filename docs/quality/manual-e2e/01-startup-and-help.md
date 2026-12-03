# 4.1 — Startup and help

|                |                                                                                                                                  |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                        |
| **Applies to** | `dist/cli/index.js`, run from anywhere                                                                                           |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                            |
| **Run when**   | Any change to the option surface, the command registry, the help text, a command's **argument declaration**, or the category set |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), and `$QAT` exported                                                |

**Proves:** a reader can find the command they want and the filter they need from `--help` alone — and that every form the
help advertises is a form the parser accepts.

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

**`init --help`** — a usage line naming `[directory]`, its own option list, and an `Examples:` block. Exit `0`.

Nothing on standard error, in any of the three.

## Read for

Five things, in increasing order of how easy they are to miss.

### 1. Does the command list tell you which command you want?

Not "does it name them" — does the _summary_ distinguish them. `doctor` reports; `init` writes. A list of names with no
summaries sends the reader to `man`, or to guess.

### 2. Could you paste an example and run it?

The `Examples:` block is the fastest documentation the tool has. An example is worth keeping only if it is valid: one that
names a flag that no longer exists is worse than no example, because it has been trusted.

This is not hypothetical. `qat init ./packages/api` was advertised in `init`'s own `Examples:` block for as long as the
command declared no positional argument, so the invocation failed with

```
error: too many arguments for 'init'. Expected 0 arguments but got 1.
```

before the handler ran. The help text was describing a product that did not exist, and the example was the evidence —
sitting in the same file as the defect, and visible without running anything.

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

One thing that will look like a contradiction and is not: the **refusal** for an unknown category lists the same eight names
**alphabetically**, because someone scanning for the name they mistyped is reading a different document for a different
purpose. Two renderings of one set, each in the order its reader needs. If you find the help text sorted as well, one of the
two lost its intent — worth noting in the pass notes even though nothing is broken.

### 4. Does `init --help` show the positional it accepts?

The usage line must name `[directory]`, and it must be spelled the same way `doctor`'s is. A positional is only real if the
command **declares** it: the handler reading `args['directory']` is necessary but not sufficient, because the parser rejects
the extra word before the handler is called.

The failure mode is specific and worth recognising, because it looks like a resolution bug and is not:

```
$ qat init /tmp/somewhere
error: too many arguments for 'init'. Expected 0 arguments but got 1.
```

Nothing about directories, nothing about the project — the argument never arrived. If this is what you see, the defect is a
missing declaration, not a wrong path.

Read the same for `doctor`, whose positional is the reference implementation: both commands must accept a directory the same
way, since both resolve it through the same shared resolver.

### 5. Does `--format` state its default without supplying it?

`(default: pretty)` must be visible in the description. Whether it is _stated_ or _supplied_ is not something you can see
here — [4.13](./13-option-surface.md) is where you find out, because a supplied default is what makes the program-wide
`--json` switch unreachable while `--help` goes on advertising it.

## Where this text comes from

Useful when you find a defect and need to know what to edit, and useful for judging whether the text can be right:

| What you are reading                | Declared in                                                                                |
| ----------------------------------- | ------------------------------------------------------------------------------------------ |
| Command summaries                   | `src/cli/commands/*/contract.ts` — `DOCTOR_SUMMARY`, the `init` definition                 |
| Option descriptions and the default | `src/cli/commands/doctor/contract.ts` — `DOCTOR_OPTIONS`                                   |
| The positional argument             | The `arguments` declaration in each command's definition — `doctor`'s contract, `init.ts`  |
| The category list                   | Derived from `CheckCategory`, so a wrong name here means a wrong import, not a wrong array |
| Global options                      | `src/cli/program.ts`                                                                       |

A defect in any of these is a defect in a _declaration_, which means it is fixable in one place and testable without a
terminal — the [help suite](../../development/testing-standards.md) already asserts that help renders the registered
summary, so a wording change is normally caught there. Two things it cannot catch, and this step does:

- a name that is _registered_ and wrong (a category the catalogue never declared);
- a capability that is _documented_ and not _declared_ (an example or a `[directory]` the parser has never heard of).

The second is why `tests/unit/cli/commands/init/resolution.test.ts` asserts the argument declaration directly: it is the
only assertion in the suite that fails when the help text and the parser disagree, and it fails in twenty milliseconds
instead of after a subprocess.

## Record

```
4.1 startup and help — PASS on <OS>, Node <version>, <terminal>.
Output: command list names doctor and init, each with a summary.
  doctor --help: usage names [directory]; --category lists the eight in declaration order; Examples: block present.
  init --help:   usage names [directory]; Examples: block present; `qat init <dir>` accepted.
All three exit 0, stderr empty.
Notes: <a name you would have expected and did not see, or a wording that sent you to the wrong command>
```

A `PASS` with no quoted output is a claim. Quote two lines at minimum:

- the **category line** — the one line this suite exists for;
- the **`init` usage line** — the one that fails when a positional is documented but not declared.

## File a defect when

- A category name in the description is not one of the eight, or one of the eight is missing.
- A category name reads plausibly and `qat doctor --category <that name>` refuses it — the two disagree, and the help text
  is the one that lied.
- An example cannot be pasted and run.
- A usage line omits a positional the command accepts, or advertises one it does not — including the specific symptom
  `too many arguments for '<command>'`.
- Help advertises a default the parser supplies rather than states — observable at [4.13](./13-option-surface.md) as a
  `--json` switch that changes nothing.
- A command has no summary, or its summary does not distinguish it from its neighbour.
- Help exits non-zero, or writes anything to standard error.

Do **not** file: wording preferences with no effect on what a reader would do next, or the two orderings in item 3 while
they are doing their separate jobs. Those belong in a discussion — see
[Raising a defect](../manual-e2e-testing.md#8-raising-a-defect).

## Next

[4.2 — Version and unknown input](./02-version-and-unknown-input.md), which checks what the binary says when the command line
is wrong rather than absent.
