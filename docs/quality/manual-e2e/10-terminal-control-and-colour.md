# 4.10 — Terminal control and colour

|                |                                                                                                                       |
| -------------- | --------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                             |
| **Applies to** | `dist/cli/index.js`, from a real terminal **and** from a pipe                                                         |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                 |
| **Run when**   | Any change to the presenter, the sanitiser, the colour policy or the output port                                      |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed, and a scratch project that produces findings of more than one status |

**Proves:** nothing decorative reaches a pipe, and nothing informative depends on colour.

Two claims, and they are independent: escape sequences must not appear in machine-visible output, and the text must remain
readable when colour is removed. A tool can satisfy the first and fail the second.

## Commands

```bash
node "$QAT" doctor | cat -v
node "$QAT" init | cat -v
```

`cat -v` renders an escape character as `^[`, so a clean run has none. It also renders non-ASCII bytes as `M-` sequences,
which is a second reading of the same output — see "Read for" below.

## Expect

**No `^[` anywhere**, in either command. Nothing else is required of the text: paths and values you supplied can be anything.

`init` is included because it is the other command that writes to a terminal, and a sanitiser wired into one presenter and not
the other is exactly the kind of defect that survives a release.

## The capability decision has four inputs

A pipe exercises one of them. The other three are one environment variable or one flag away from being wrong, and none of them
appears in CI.

| Situation               | Command                                                                                   | Expect                                                                                       |
| ----------------------- | ----------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Real terminal           | `node "$QAT" doctor`                                                                      | colour, if the terminal supports it                                                          |
| Piped                   | `node "$QAT" doctor \| cat -v`                                                            | no `^[` anywhere                                                                             |
| Colour forced off a TTY | `FORCE_COLOR=1 node "$QAT" doctor \| cat -v`                                              | escapes appear — which proves the switch is honoured rather than the pipe having silenced it |
| Explicitly disabled     | `node "$QAT" doctor --no-color \| cat -v`, then `NO_COLOR=1 node "$QAT" doctor \| cat -v` | no `^[` in either                                                                            |

The third row is the important one. Without it, a build that ignores `FORCE_COLOR` entirely and a build that correctly
disables colour in a pipe look identical — and the second is a much better failure than the first, but you would not know
which you had.

What matters here is not the precedence between the four; it is that **each one alone changes the outcome.** An input that
cannot be observed independently is an input nobody has tested.

## Read for

### 1. Does the word carry the meaning?

Run this in a **real terminal** with `--no-color`, on a project whose checks produce more than one status:

```bash
node "$QAT" doctor --no-color
```

Every status must be distinguishable from the text alone. The summary line is the easiest place to check, because it spells
them:

```
checks     16 checks, 1 passed, 0 warned, 2 failed, 13 skipped
```

If you cannot tell failed from warned from skipped without colour, the report fails in every CI log — and a report that only
works in colour is a report that works nowhere that matters.

### 2. Is non-ASCII confined to what you supplied?

`cat -v` shows a non-ASCII byte as `M-…`. The report's own words are ASCII by design, because a console on a legacy code page
turns anything else into mojibake.

So: `M-` sequences are acceptable only where the bytes came from a path or a value you supplied. A `M-` inside a sentence the
tool composed is a defect — the platform file's code-page rows exist for exactly this, and this is the cheaper way to see it on
any host.

### 3. Does the sanitising happen for `init` as well?

A `created` line names a path, and a path can contain anything a filesystem allows. Run `init` from a directory whose name
contains a control character if you can produce one; the line must not carry the byte through.

### 4. Does a redirect behave like a pipe?

```bash
node "$QAT" doctor > /tmp/out.txt
grep -c $'\x1b' /tmp/out.txt     # expect 0
```

A file is not a terminal either, and a colour decision that keys on `isTTY` alone gets this right by accident. The check is
worth thirty seconds because the failure — escapes in a saved report — is discovered by whoever opens the file later.

## Where this comes from

| What you are seeing           | Declared in                                                                                                         |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| The absence of escapes        | The sanitiser in the output layer, applied to human lines and to error text, and deliberately _not_ applied to JSON |
| Colour appearing or not       | The layout's capability decision, from the terminal, `FORCE_COLOR`, `NO_COLOR` and `--no-color`                     |
| Status words in the summary   | The summary renderer, which spells each status rather than relying on a symbol or a colour                          |
| `init`'s line being clean too | The same output port, which is why there is one presenter layer rather than two                                     |

## Record

```
4.10 terminal control — PASS on <OS>, <terminal>, code page <n>.
Output: no ^[ on a pipe or a redirect, either command; FORCE_COLOR=1 produced escapes; --no-color and NO_COLOR produced none.
Notes: the status words distinguish all five states without colour. Non-ASCII appeared only in the project path.
```

## File a defect when

- Any `^[` appears in piped or redirected output, for either command.
- `FORCE_COLOR=1` produces no escapes — the capability switch is not being honoured.
- `NO_COLOR=1` or `--no-color` produces escapes.
- A status cannot be told from another without colour.
- A `M-` sequence appears inside a sentence the tool composed, rather than in a path or value you supplied.
- `init`'s output is decorated differently from `doctor`'s.

Do **not** file: colour appearing in a real terminal; the exact shade or which ANSI code is used; a symbol you would have
chosen differently. Those are preferences — see [Raising a defect](../manual-e2e-testing.md#8-raising-a-defect).

## Next

[4.11 — A project that declares environments](./11-environment-declarations.md), which is the first suite that rewrites the
configuration rather than the project around it.
