<div align="center">

# QAT

**Quality Automation Toolkit**

_A green build is a claim. QAT is about whether you can believe it._

[![status](https://img.shields.io/badge/status-pre--alpha-orange?style=flat-square)](#status)
[![node](https://img.shields.io/badge/node-%E2%89%A524-339933?style=flat-square&logo=node.js&logoColor=white)](#requirements)
[![license](https://img.shields.io/badge/license-Apache%20License%202.0-blue)](LICENSE)
[![types](https://img.shields.io/badge/types-TypeScript-3178c6?style=flat-square)](tsconfig.json)

</div>

---

## The premise

Your team already has automated tests. They run in CI. They go green, mostly.

The part nobody solved is what happens _after_ that. What does a red build actually mean — broken code, a missing
dependency, a flaky spec, a browser that never started, or a runner that ran out of disk? Which of the two hundred
failures this week are the same failure? Where is the screenshot for the one that matters? Is this suite getting slower,
or is it getting less reliable?

QAT is a CLI that sits on top of the tools you already use and answers those questions. It does not run your tests
differently. It makes the _result_ of running them into evidence you can act on.

The first question it answers is the one everything else depends on: **is this project one QAT can run at all?** That is
what `qat doctor` does. `qat init` is the step before it: it writes the one file a project needs to be configured, and
nothing else.

```console
$ qat doctor
project    demo
root       /repo/packages/api
package    present
framework  cypress 13.15.0 (project install)
declared   devDependencies (^13.15.0)
config     cypress.config.ts
detection  detected
compatibility consistent
result     ready-with-warnings
…                                   ← one block per check that found something, then a count
$ echo $?
0
```

`ready-with-warnings` is the honest answer today, and it is worth reading as the premise in miniature: the project is
sound, but most of the health checks are not wired yet, so the tool verified four of sixteen things and refuses to call
that "ready". The verdict distinguishes a project with no findings from a run that never established anything — see
[Status](#status) for what is still missing.

Once a project has a `qat.config.json`, the report gains a block saying where a run would write and which environment it
would use — the decisions that are otherwise invisible in a file the reader deliberately left empty.

```console
$ qat doctor
…
reports    /repo/packages/api/results/reports
evidence   /repo/packages/api/results/evidence
env        staging (from defaultEnvironment)
result     ready-with-warnings
```

Those three lines are the whole of the configuration's visible effect, and each one can be absent: a project with no
configuration prints none of them, and one that declares no environments says so in words rather than guessing.

When something blocks a run, the reason is printed with a code, the file it concerns, and what to do about it — and the
exit status carries the failure.

```console
$ qat doctor ./legacy
…
result     blocked

QAT-V001 error
  A Cypress configuration was found at cypress/cypress.config.ts, where Cypress does not load it.
  at:  cypress/cypress.config.ts
  fix: Move it to the project root as cypress.config.ts.

$ echo $?
2
```

The report is the failure message. Nothing is written to standard error for a project condition, which is what lets a
pipeline tell "this command found something to say" from "this command broke" without parsing prose.

`qat init` writes that configuration, and never touches a file it did not create:

```console
$ qat init
created    /repo/packages/api/qat.config.json
root       /repo/packages/api

Edit the file to change the framework or add environments, then run `qat doctor`.

$ qat init
exists     /repo/packages/api/qat.config.json
root       /repo/packages/api

Nothing was changed. Delete the file first if you want a fresh one.
```

Both exit `0`, and the second one changed nothing — a provisioning script that runs twice must not fail on the second
pass. The file it writes is two fields: the configuration version, and the framework. Everything else has a documented
default, and copying a default into the file would turn today's value into tomorrow's decision.

> `qat doctor` and `qat init` are real. `qat run` is next and is not written yet — see [Status](#status).

---

## What QAT is, and what it deliberately is not

| QAT is                                               | QAT is not                  |
| ---------------------------------------------------- | --------------------------- |
| An engineering layer over your existing test tools   | Another test framework      |
| A stable, documented exit-code and result contract   | Another assertion library   |
| Structured evidence you can query, diff and archive  | A browser automation engine |
| A diagnostics tool for the failures you already have | A test management system    |
| Cypress-native first, framework-agnostic by design   | A hosted service            |

Cypress, Playwright, Selenium and Vitest are good at what they do. Rebuilding them would be a way to lose. The gap is
everything _around_ a test run: consistent exit codes, portable results, history, and diagnostics that turn a red build
into a fix.

---

## Status

**Pre-alpha.** The engineering foundation is in place and the first two user-facing commands work; the product is not
finished, and the package is not published.

| Area                                                                 | State                                           |
| -------------------------------------------------------------------- | ----------------------------------------------- |
| Domain contracts, error model, exit-code mapping                     | Built                                           |
| Structured logging, safe filesystem utilities                        | Built                                           |
| Package metadata and Cypress project detection                       | Built                                           |
| Diagnostics, validation and per-operation readiness                  | Built                                           |
| Configuration schema, defaults and path resolution                   | Built                                           |
| Environment profiles, including secret references                    | Built                                           |
| Environment selection, approved overrides, secret resolution         | Built — no command yet                          |
| CLI entry point, `qat doctor`, `qat init`, exit-status contract      | Built                                           |
| `qat doctor` option surface: categories, strict mode, JSON document  | Built — strict unexercised (see below)          |
| Safe configuration writing — create-only, backed up if ever replaced | Built                                           |
| Lint, format, type, test and decision-record gates                   | Built                                           |
| Continuous integration, git hooks, publication safeguards            | Built                                           |
| Architecture decision records                                        | Built — indexed and checked by `npm run verify` |
| **Evidence collection for eleven of the sixteen checks**             | **Not built**                                   |
| Cypress adapter and `qat run`                                        | Not started                                     |
| Reports, history, diff and `qat diagnose`                            | Not started                                     |

This table is updated as work lands. If it says "Built", there is code and a test behind it.

**The one row that changes what the tool is worth today.** Eleven of the sixteen checks read evidence that composition
does not yet collect, so they plan as `skipped` and the verdict rests on four checks. Three consequences, all visible in
the output above and all the tool being honest rather than broken:

- a clean project reports `ready-with-warnings` rather than `ready`, because "ready" requires that nothing was left
  unestablished;
- the report can derive `reports` and `evidence` paths from a configuration while the configuration checks report that
  no configuration evidence was gathered — the same gap seen from the other side;
- `--strict` cannot be exercised, because the advisory it exists to promote comes from one of the skipped checks.

Closing that gap is the next piece of work; until then the verdict is small, and it says so.

---

## The exit-code contract

This is the smallest part of QAT and the one that matters most, because it is the only part a CI job can read.

| Code  | Meaning                                                                  |
| ----- | ------------------------------------------------------------------------ |
| `0`   | The command completed and nothing blocked it                             |
| `1`   | The tests ran and some failed                                            |
| `2`   | The command or its inputs were wrong — arguments, project, configuration |
| `3`   | The environment or infrastructure prevented the run                      |
| `4`   | An unexpected internal error                                             |
| `130` | Interrupted                                                              |

**`1` means your code is broken.** Nothing else may mean that.

`0` says "nothing blocked this", not "everything passed": a run that reports warnings, or that could not establish
something, still exits `0` — advice is not a failure, and a tool that exits non-zero on advice is a tool people pipe
through `|| true`, after which it exits zero on blockers too. `--strict` is how a CI job says it wants advice to block.

Most CLIs spend `1` on every failure, which makes a configuration typo indistinguishable from a failing test. A pipeline
cannot tell "your change is bad" from "our tool is bad", so a human has to read the log — which is where the time goes.
QAT refuses that trade, and a test asserts that no application error can ever produce `1`.

Both commands already honour it in the direction that matters most: a project that cannot be run exits `2`, a
configuration that cannot be written exits `2`, and a configuration that is already there exits `0` because the
postcondition holds — and all of them write **nothing to standard error**, because the report _is_ the failure message. A
pipeline can therefore separate "this command found something to say" from "this command broke" without parsing prose.

Full contract and rationale: [error model](docs/architecture/error-model.md).

---

## Command surface

| Command        | Purpose                                                           | State     |
| -------------- | ----------------------------------------------------------------- | --------- |
| `qat doctor`   | Report what QAT can see about a project, and what blocks a run    | **Built** |
| `qat init`     | Write the project's configuration, without touching anything else | **Built** |
| `qat run`      | Execute a suite through the detected framework                    | Next      |
| `qat report`   | Render a structured result as HTML, JSON or JUnit                 | Planned   |
| `qat history`  | Previous runs, and what changed between them                      | Planned   |
| `qat diff`     | Compare two runs: new failures, fixed failures, timing drift      | Planned   |
| `qat diagnose` | Turn a failure into something explainable                         | Planned   |

Framework-agnostic by design, Cypress-native first: the Cypress adapter is the reference implementation, and everything
above it is meant to be unaware that Cypress exists.

Both commands take a positional directory and a global `--cwd`, and both accept `--json`. `qat doctor` additionally takes:

| Option                        | Purpose                                                                                       |
| ----------------------------- | --------------------------------------------------------------------------------------------- |
| `-c, --category <name...>`    | Limit the run to one or more of the eight declared categories. Repeatable; commas accepted    |
| `--strict`                    | Treat warnings as blocking. The recommended setting in CI                                     |
| `-f, --format <pretty\|json>` | Output format. Overrides `--json` when the two disagree                                       |
| `--no-color`                  | Disable colour. `NO_COLOR` is honoured as well, and colour is never used when output is piped |

A category the catalogue does not declare is refused **by name**, with the valid set listed in the same message — so
`--category dependencies` fails immediately instead of quietly selecting nothing. And `qat doctor --json` emits the
assessment itself — the same contract the command read — so a consumer is never parsing a presentation of it.

---

## Architecture, in one screen

Five layers. Dependencies point one way, downward.

```
   cli ──────────────► application ──────────────► domain
   arguments,          use cases,                  types and
   output,             ports only                  pure logic
   exit codes
        │
        └── composition root: the only place that constructs an implementation

   execution/adapters/cypress · persistence · reporting · evidence
   project · config · init · core/filesystem · core/process · core/logging · core/errors
        └── implement a port, import domain and leaves
```

The domain imports nothing, so nothing leaks into the vocabulary. The application names capabilities rather than
implementations, so a framework can be added without editing what exists. The CLI is the only place that knows both.

One consequence worth knowing, because it shaped the first command: **detecting a project and deciding whether it may be
run are separate questions.** A directory with no framework configuration is perfectly describable and not runnable, and
a tool that can only answer the second has to refuse to answer the first — which is exactly when a reader most needs it.

A second consequence: **the CLI may not import an implementation.** A `qat doctor` handler that could reach the
diagnostics engine directly could run part of a diagnostic and print a report that never happened, so the dependency is
forbidden by lint rather than by review, and the command's own documentation says what it may and may not do.

Full matrix, prohibited edges, and what is enforced by lint versus by review:
[module boundaries](docs/architecture/module-boundaries.md).

---

## Engineering standards

Every one of these is a real document with a real job, not a placeholder.

| Document                                                                  | Covers                                                                     |
| ------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| [Module boundaries](docs/architecture/module-boundaries.md)               | Layers, permitted and prohibited dependencies, the composition root        |
| [Error model](docs/architecture/error-model.md)                           | Codes, categories, recoverability, exit-code mapping                       |
| [Project discovery](docs/architecture/project-discovery.md)               | Which project a command is working on, and when a condition blocks a run   |
| [Validation](docs/architecture/validation.md)                             | Per-operation readiness, the rule table, the supported-layout policy       |
| [Configuration format](docs/architecture/configuration-format.md)         | The file a project commits: fields, paths, and what to keep out of it      |
| [Configuration precedence](docs/architecture/configuration-precedence.md) | The five levels a value can arrive from, and which one wins                |
| [Environment profiles](docs/architecture/environment-profiles.md)         | A named environment, and why a secret is a reference rather than a value   |
| [Environment resolution](docs/architecture/environment-resolution.md)     | Selecting an environment, the one approved override, and secret redaction  |
| [Configuration defaults](docs/architecture/configuration-defaults.md)     | Every optional field, its default or its explicit refusal to have one      |
| [Path resolution](docs/architecture/path-resolution.md)                   | Why a configured path is anchored, never resolved, and what that rules out |
| [Decision records](docs/architecture/adr/adr-index.md)                    | Why the architecture looks the way it does                                 |
| [Code standards](docs/development/code-standards.md)                      | Lint rules, severity policy, suppression rules, formatting                 |
| [Testing standards](docs/development/testing-standards.md)                | Layout, naming, coverage rules, and why no threshold is enforced yet       |
| [CLI commands](docs/development/cli-commands.md)                          | The command contract, argument conventions, how help is generated          |
| [CLI output](docs/development/cli-output.md)                              | Streams, the report shape, and what a `--json` consumer receives           |
| [The `doctor` command, for users](docs/cli/doctor.md)                     | Options, output, exit codes and the findings you are most likely to meet   |
| [The `doctor` command, for maintainers](docs/development/cli-doctor.md)   | Where each rule lives, what the command may never do, and how it is tested |
| [Logging](docs/development/logging.md)                                    | Levels, correlation, redaction, and the output/log split                   |
| [Continuous integration](docs/development/continuous-integration.md)      | Jobs, required checks, the Node policy                                     |
| [Git hooks](docs/development/git-hooks.md)                                | What runs locally, and why it is a courtesy rather than a gate             |
| [Repository hygiene](docs/development/repository-hygiene.md)              | What enters git, what ships to npm, secret protection                      |
| [Commit convention](docs/engineering/commit-convention.md)                | Message format, types, scopes, release mapping                             |
| [Manual end-to-end testing](docs/quality/manual-e2e-testing.md)           | What a human checks that the suite cannot, and how to check it twice       |

A recurring theme in all of them: a rule that nothing checks is a suggestion. Where a rule can be a lint error, it is
one.

---

## Requirements

- **Node.js 24 LTS or later** — `engines.node: ">=24.0.0"`
- **npm 10 or later**

Windows and Linux are supported and both are exercised in CI. macOS is expected to work and is not currently tested.

`engines` is a **warning**, not a gate: `npm ci` succeeds and prints a warning nobody reads, and the tool then behaves
subtly differently on a runtime it does not support. `qat doctor` reports that as a blocking finding rather than a
stack trace — and if it does, believe it before you believe any other output on this page.

---

## Development

```bash
git clone https://github.com/qinis-tech/qat-cli.git
cd qat-cli
npm ci
npm run build
npm run verify
```

`npm run verify` is the definition of a green build. It runs formatting, linting, type checking, the decision-record
index check and the test suite, in that order.

| Command                           | Purpose                                    |
| --------------------------------- | ------------------------------------------ |
| `npm run verify`                  | Everything CI runs, locally                |
| `npm test`                        | Unit, integration and contract tests       |
| `npm run test:e2e`                | The compiled binary, against real fixtures |
| `npm run test:coverage`           | Tests with a coverage report               |
| `npm run test:watch`              | Watch mode                                 |
| `npm run build`                   | Compile to `dist/`                         |
| `npm run lint` / `npm run format` | ESLint, Prettier                           |
| `npm run adr:new -- "…"`          | Start a decision record                    |
| `npm run adr:index`               | Regenerate the decision-record index       |

Contribution workflow, review expectations and merge strategy: [CONTRIBUTING.md](CONTRIBUTING.md).

---

## Design principles

**Fail with a code, not a sentence.** Every expected failure has a permanent identifier, a category and, usually,
something the reader can do about it.

**Report, then refuse.** A command that can describe a condition does so, and lets the exit status carry the failure.
Throwing for something the user can see and fix loses the description, and a report cannot be built out of an exception.

**Never write what you were not asked to write** — with one bounded exception. Proving that an output directory can be
written to means writing to it, because every cheap alternative (mode bits, `access(…, W_OK)`) is confidently wrong under
ACLs, on read-only mounts and when a quota is already exhausted. The probe is one file, `O_CREAT | O_EXCL`, owner-only,
sixty-four bytes, bounded at two seconds, and its removal is verified rather than assumed; a file that survives cleanup is
reported with the path to delete. `qat init` creates one file and only when that path is free, never replaces a
configuration it did not generate, and never creates an output directory for a run that has not happened. The check
before the write is advice; the write itself is the guarantee. See [safe writes](docs/architecture/safe-writes.md).

**Defaults fill blanks, and never close a gap somebody filled.** `false`, `0` and `""` are values a person typed. Every
default has one authority and one published reason, and a field with no default says so out loud.

**Anchor, never resolve.** A configured path is measured from the project root, never from the working directory. The
difference is one function call and it is the difference between a run that can be reproduced and one that cannot.

**One approved override, not a merge.** Exactly one setting may arrive from outside the committed file, and the type
that describes it has one field. A general merge would decide, per run and unreviewed, which keys matter.

**Secrets are named, never stored.** An environment profile says which variable holds a credential. The schema refuses a
`value` beside that name, and the resolved value is carried in a container that redacts itself when serialised.

**One decision, one record.** Architectural choices go in an ADR at the moment they are made. Records are immutable once
accepted; a reversal supersedes rather than edits, so the reasoning survives.

**Typed at the boundaries.** Anything untrusted — framework output, configuration files, JUnit XML — is parsed behind a
typed boundary. `any` is a lint error for a reason.

**Nothing fails silently.** A log write that breaks cannot take down a command; a test that asserts nothing fails lint;
a rule that only exists in a document is labelled as such — including, above, the rule that most of the checks are not
wired yet.

**A command translates; it does not decide.** The CLI validates its own arguments, calls one application service, renders
the result and returns one exit code. It holds no diagnostic logic, no presentation policy and no error handling — which
is why what it does can be tested without a project and what the application does can be tested without a terminal.

**Boring where it counts.** Exit codes, file writes and error classification are deliberately unclever, because those are
the parts a pipeline depends on at 3am.

---

## Security

Report vulnerabilities privately via the process in [SECURITY.md](SECURITY.md). Do not open a public issue.

Two things worth knowing: log context accepts primitives only, so a caller cannot accidentally log a whole response body;
and the published package is controlled by an allowlist, verified before every release.

A project's configuration is a committed file, so it is published the moment it is pushed. Three consequences are built
into the schema rather than left to review: an environment profile names the variable a secret comes from instead of
holding the secret, a secret reference that carries a `value` is refused rather than committed, and a profile's target
URL may not contain a username or password — because a credential in a URL that is committed, logged and quoted in
reports keeps working until somebody rotates it, and then fails with a message about the host.

---

## License

[Apache](LICENSE).
