# ADR-0047: Launch the Cypress CLI through the running Node.js runtime instead of the platform shim

Date: 2026-12-03

## Status

Accepted

## Context

A package manager writes three different things into `node_modules/.bin` depending on the host.

On POSIX it writes a symlink whose target is a JavaScript file opening with `#!/usr/bin/env node`. On
Windows it writes four siblings: `cypress.cmd` (a batch file), `cypress.ps1`, an extensionless file
containing a POSIX shell script, and, on some installs, nothing executable at all. Only the batch and
PowerShell files can be started by the platform, and only through a command interpreter.

Three properties matter when starting that CLI, and the shim satisfies at most one of them.

**Argument fidelity.** Cypress receives specification filters, group names and tags that come from a
command line, a configuration file and a profile, and may contain `&`, `|`, `$()`, backticks or
quotes. A shell reinterprets all of them. Node.js documented this as an injection class in its 2024
security releases for exactly the `.bat`/`.cmd` case: on Windows the arguments of a batch file are not
safely quotable, and the mitigation offered upstream was to stop spawning batch files without a shell
— which is to say, to stop spawning them the way the shim requires.

**Interpreter determinism.** `#!/usr/bin/env node` resolves through `PATH`. On a machine with a
version manager, or inside a container built from a different base image, the `node` first on `PATH`
is frequently not the process running this tool. Two interpreters that differ by a major version
produce different module-resolution behaviour, different flag handling and different native-ABI
expectations, and the difference is invisible in the output.

**Platform portability.** The execute bit is real information on POSIX and does not exist on Windows.
Archives extracted onto mounted volumes, CI images with `noexec`, and some container layers lose it;
the same tree then runs in one environment and not in another, with no diagnosis beyond `EACCES`.

A fourth fact sits behind all three: the tool already runs on a Node.js runtime, and no run needs a
second one. Where the tool has been packaged as a single-file binary, that is a state to detect and
report rather than to paper over.

Prior decisions constrain the answer. A request resolves its project root once and hands it on; the
executable resolver inspects content rather than trusting a path; and nothing in this tool executes a
package to learn anything about it.

## Decision

We will start the CLI as an argument vector — the Node.js runtime that is running this tool, then the
package's declared JavaScript entry point, then Cypress's own arguments — and we will never involve a
command shell on any platform. Direct execution of the platform shim is retained only as an explicitly
enabled policy (`allowShimExecution`, off by default, POSIX only); a batch or PowerShell shim is
refused by name, and no policy flag can enable it.

## Consequences

**Easier**

- Argument values are data on every platform. There is no quoting rule anywhere in the launch path, so
  there is no quoting rule to get wrong, and the property can be proven by passing `$(touch …)` as a
  tag and asserting no file appears.
- One launch path for three platforms. Windows is not a special case; it is the same case with a
  different shim on disk that we happen to ignore.
- No dependence on the execute bit or on shebang resolution. Permission failures on mounted volumes
  and in containers stop being launch failures.
- The interpreter is the one already running. A run cannot silently inherit a different Node from the
  caller's `PATH`.
- The chosen strategy, entry point and interpreter are recorded on the invocation plan, so "what
  actually started" is answerable from an audit record rather than from a reproduction attempt.

**Harder**

- We now depend on the package declaring a usable JavaScript entry point. An installation that ships
  only a native launcher, or whose manifest omits `bin`, cannot be started by this tool at all — a
  limitation the shim-based approach did not have.
- Resolving and validating the entry is our code: manifest parsing, containment against the package
  root after following links, a header sniff, a size floor. That is materially more than one `spawn`.
- We bypass whatever the package manager's shim does beyond invoking Node. Today that is nothing on
  npm, pnpm and yarn, but it is an implementation detail we now depend on and they have not promised.
- A packaged single-file build has no Node to hand on. That branch exists, warns, and falls back to
  the search path — an extra failure mode that would not exist if we simply ran the shim.
- Interpreter selection is tied to the tool's runtime, so a project whose Cypress does not support that
  Node version inherits the mismatch. The compatibility check has to carry weight it did not carry
  before.
- The policy-gated shim path is rarely exercised in practice, which means it is the least-tested branch
  in the folder while simultaneously being the one an operator reaches for during an incident.

**Neutral**

- The shim is still inspected, and still reported as evidence — we look at it, we do not run it. Its
  presence and its suffix remain useful facts about an installation.
- `.bin` conventions remain part of discovery on POSIX, where an absent `bin` declaration can be
  recovered from the shim's own symlink target.
- The process utility gains no new responsibility; it was already argv-based, and this decision keeps
  it that way rather than making it the one place a command string could appear.

## Options considered

| Option                                                                    | Why not                                                                                                                                                                               |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Execute `node_modules/.bin/cypress` directly on every platform            | Requires a shell on Windows, where the file is a batch script — the exact case that makes argument values unquotable. Rejected as unsafe rather than as inconvenient.                 |
| Execute the shim on POSIX, and the `.cmd` through a shell only on Windows | Two launch paths, and the second one is the compromised one. Divergent behaviour on the platform with the weakest test coverage.                                                      |
| Parse the shebang and launch the interpreter it names                     | The shebang frequently names `/usr/bin/env node`, which is the `PATH` lookup we are trying to avoid. It also makes the interpreter a property of the file rather than of the process. |
| Delegate to `npx` or `pnpm exec`                                          | A second resolver for a package this tool has already resolved, plus a second install surface and a second exit-code vocabulary. It also reintroduces interactive prompting.          |
| Fall back to a globally installed Cypress when no local entry resolves    | A run must belong to the project. A global binary would run someone else's tests, and the failure would look like a passing suite.                                                    |

## References

- Node.js 2024 security releases, on argument injection through `.bat` and `.cmd` files on Windows.
- [`docs/architecture/cypress-executable.md`](../cypress-executable.md) — the strategy table, the
  diagnostic catalogue and the invariants this record establishes.
- [`docs/architecture/package-managers.md`](../package-managers.md) — what each package manager writes
  into `.bin`, and why that is evidence rather than an entry point.
- ADR-0045 — keep the Cypress adapter a pure interpreter with one I/O seam.
