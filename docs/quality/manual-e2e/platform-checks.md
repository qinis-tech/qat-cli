# Platform checks

|                |                                                                                                                                                                                             |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                                                                                   |
| **Applies to** | The compiled binary on every supported operating system                                                                                                                                     |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                                                                                       |
| **Companion**  | [continuous-integration.md](../../development/continuous-integration.md), [4.10](../manual-e2e/10-terminal-control-and-colour.md), [4.12](../manual-e2e/12-package-manager-disagreement.md) |

Every suite in [`manual-e2e/`](./) runs on the host you are on. This file is what to _vary_ while running them, and why.

It exists because the automated suite neutralises exactly these differences in order to be reproducible, and because the CI
matrix runs one shell, one code page and one `PATH`. What is left is the class of defect no captured string can express: a
character that renders as mojibake, a path a shell mangles before the tool ever sees it, an executable that cannot be spawned
on one platform by design.

## Cross-platform — do these on every OS

| Check                                                                                   | Why                                                                                                                                                                                                                        |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run the whole procedure on the **lowest** and the **highest** supported Node major      | CI deliberately runs the OS matrix on a _single_ Node version, so the ends of the declared range are only ever exercised by hand. Every suite assumes §3.1's runtime, and a pass on one major says nothing about the other |
| A project under a path containing a space                                               | The oldest quoting bug there is. It fails on one platform before it fails on the others, and it is a realistic path for many users                                                                                         |
| A project under a path containing a character outside ASCII                             | Confirms nothing breaks on a path the tool did not choose                                                                                                                                                                  |
| A terminal narrower than 90 columns                                                     | The report is not wrapped by the tool, so the terminal wraps it. Confirm a wrapped line is still readable and still greppable                                                                                              |
| One suite run from a directory **other than** the project, with the path as an argument | Confirms the positional argument is respected rather than the working directory being assumed. [4.13](../manual-e2e/13-option-surface.md) has the `--cwd` half of this                                                     |
| A redirect of standard output to a file, then inspect the file                          | A file is not a terminal, and a colour or line-ending decision that keys on `isTTY` alone gets this right by accident                                                                                                      |

## Windows

| Check                                                                                                            | Why                                                                                                                                                                                                                      |
| ---------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Run in `cmd.exe` with the default code page (`chcp`, often 850 or 437)                                           | A tick, an em dash or an arrow renders as mojibake there. The output is ASCII by design, and this is how you confirm it stayed that way                                                                                  |
| A project under `C:\Users\…\My Projects\demo`                                                                    | A path with a space fails here before it fails anywhere else                                                                                                                                                             |
| `qat doctor` **and** `qat init` from Git Bash as well as from `cmd.exe`                                          | Two shells, two quoting rules, one argument — and `init` writes a file, so a mangled argument is a file in the wrong place                                                                                               |
| Redirect with `>` and confirm the file has no stray carriage returns                                             | Output written with `\r\n` in one place and `\n` in another produces a file that looks right and diffs badly                                                                                                             |
| Run [4.12](../manual-e2e/12-package-manager-disagreement.md) and note which managers `where npm pnpm yarn` finds | `PATHEXT` decides what runs here, and a `.cmd` shim cannot be spawned without a shell — so a declared version is compared only when the shim is not the thing found. **Silence from `QAT-H015` is correct, not missing** |
| Run [4.13](../manual-e2e/13-option-surface.md) here as well                                                      | A format refusal and a category refusal are the two commands most likely to differ between shells, because both take a value                                                                                             |
| Open the file `init` wrote in Notepad                                                                            | One field per line, two-space indentation, a trailing newline. A JSON file written with `\n` opens correctly; one with mixed endings does not                                                                            |
| Check a lockfile whose name differs only in case, on this volume                                                 | Windows volumes are case-insensitive by default. What `readdir` returns and what the tool matches are two different questions, and only one of them is a deliberate decision                                             |

## Linux

| Check                                                                                                           | Why                                                                                                                                                                 |
| --------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A host with pnpm installed **as well as** npm, running [4.12](../manual-e2e/12-package-manager-disagreement.md) | `PATH` order decides which binary a located tool is, and a host with both is where a `PATH`-only locator can be seen working correctly                              |
| [4.10](../manual-e2e/10-terminal-control-and-colour.md) with `FORCE_COLOR=1` and with `NO_COLOR=1`              | These are the two inputs a CI run never exercises, and both are one environment variable away from being wrong                                                      |
| A project on a `noexec` mount                                                                                   | The install still works; the hooks do not. Confirm the tool behaves normally, because a binary invoked through `node` is unaffected while a `prepare` script is not |
| A file whose permissions forbid reading, as the `qat.config.json`                                               | Confirms an unreadable file and a missing file produce different words. On a host running as `root` this check is meaningless — note which you are                  |

## macOS

Expected to work and not exercised in CI, so this is where a manual pass has the most to find.

| Check                                                                 | Why                                                                                                                                                                                                                                         |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| The `root` line after running from a directory under `/var/folders/…` | A process started there reports its working directory as `/private/var/folders/…`. The `root` line may differ from the path you typed when the directory came from the process rather than an argument — that is the platform, not the tool |
| A lockfile whose name differs only in case                            | The default volume is case-insensitive. Same question as the Windows row, and the answer has to be the same on both                                                                                                                         |
| A path containing a non-ASCII character                               | Normalisation differs between APFS and the Linux filesystems CI uses, and a path echoed back from a different normalisation form looks like a bug to whoever reads it                                                                       |
| `qat init` and then `git status` in the scratch project               | Confirms exactly one file was added. macOS is the platform where nobody expects a stray `.DS_Store` to be attributable to this tool                                                                                                         |

## What a platform finding needs

A finding from this file is only reproducible if the note carries the environment. Record:

- operating system **and version**;
- Node version, and which major you were exercising;
- the shell and the terminal — `cmd.exe`, Windows Terminal, Git Bash, iTerm, GNOME Terminal;
- the code page, on Windows;
- which package managers were on `PATH`;
- a screenshot if the defect is visual. Mojibake is not expressible in text — pasting it is what destroyed the evidence.

## Record

```
Platform — PASS on Windows 11 24H2, Node 24.4.0 (highest major) and 24.0.0 (lowest), Windows Terminal,
code page 850, cmd.exe and Git Bash. PATH tools: npm 10.8.2 (pnpm absent).
Output: no `^[` and no `M-` sequences in either shell; cmd.exe rendered every line; the redirected file had no
stray CR; where npm pnpm yarn found only npm; QAT-H015 silent, as expected.
Notes: a project path containing a space worked in both shells. Notepad showed one field per line, two-space indent.
```

A `PASS` with no environment in it is not a pass — it is a claim that cannot be checked.

## File a defect when

- The output differs between two shells **on the same host**, for the same invocation.
- A character the tool composed renders as mojibake, or a `M-` sequence appears inside a sentence rather than in a path.
- A path containing a space causes a different project to be inspected, or a file to be written in the wrong place.
- A redirected file carries escape sequences or mixed line endings.
- The same project reports differently on two hosts **and** the `PATH` notes differ. That pair is the explanation, not a defect.
- An option behaves differently between shells — this is the class [4.13](../manual-e2e/13-option-surface.md) exists for.
- The `root` line disagrees with the directory you passed, on any platform, for a reason other than the macOS
  `/private` prefix.

Do **not** file: the macOS `/private` prefix; silence from `QAT-H015` on Windows; a lockfile comparison that does not happen
because the project declared no bound. All three are recorded in the index's
[known behaviour](../manual-e2e-testing.md#6-known-behaviour-that-is-not-a-defect) table.

## Back to the index

[Manual end-to-end testing](../manual-e2e-testing.md) — preconditions, the suites, the known-behaviour table, and how to record
a pass.
