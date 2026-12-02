# Manual end-to-end testing

|                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Applies to** | The compiled binary, `dist/cli/index.js`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Suites**     | [`manual-e2e/`](./manual-e2e/) — one file per scenario, listed in §4                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| **Companion**  | [testing-architecture.md](testing-architecture.md), [doctor.md](../cli/doctor.md), [cli-doctor.md](../development/cli-doctor.md), [cli-output.md](../development/cli-output.md), [cli-commands.md](../development/cli-commands.md), [testing-standards.md](../development/testing-standards.md), [environment-profiles.md](../architecture/environment-profiles.md), [environment-resolution.md](../architecture/environment-resolution.md), [package-managers.md](../architecture/package-managers.md) |

What a human checks that the automated suite cannot, and how to check it the same way twice.

This file holds the parts every suite shares: why the procedure exists, when to run it, the preconditions, the known-behaviour
table, how to record a result, and what will mislead you. The scenarios themselves are one file each in
[`manual-e2e/`](./manual-e2e/), because they age at different rates — a wording change sends a reviewer to five of them, and a
single long document makes that five full reads.

## 1. Why this exists when there is an end-to-end suite

The suite asserts **facts**: exit statuses, which stream a line went to, which finding codes appear, whether the tree changed. It
runs the same binary a person runs, and it would catch a command that stopped failing or a report that lost a finding.

It cannot judge whether the report **reads well**. It cannot tell you whether _"A directory occupies cypress.config.ts, so no
configuration file can exist under that name."_ is a sentence somebody can act on at 2am, whether a remedy names a command
that exists, or whether the whole block is legible in a real terminal rather than in a captured string. Those are the questions
this procedure answers, and they are the ones that decide whether the tool is useful.

It also cannot judge a reassurance. `already-initialised`, `nothing was changed`, `env none selected; declare one, or set
defaultEnvironment` — each is a sentence whose job is to stop somebody worrying, and whether it does that is not a property a
string comparison can express.

It catches a class of defect the suite is blind to by construction: **anything platform-specific that the CI matrix does not
run.** A legacy Windows code page, a terminal that wraps at 80 columns, a path with a space in it that a shell mangles before
the tool ever sees it.

And it catches a class the suite deliberately neutralises: **the report depends on the machine.** The package-manager check
reads `PATH` and asks nothing of a tool it did not find, so the same project reports differently on a host with pnpm installed
and on one without. §3.5 records which tools were present, because otherwise a reviewer cannot tell the two apart.

## 2. When to run this

Not on every pull request — the suite already runs there, and a checklist applied to every diff stops being applied to any.

| Trigger                                                     | Suites                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| A release candidate                                         | All, on at least Windows and Linux, plus [platform checks](./manual-e2e/platform-checks.md)                                                                                                                                                                                                                                                   |
| Any change to wording, labels or ordering                   | [03](./manual-e2e/03-supported-project.md), [04](./manual-e2e/04-initialising-a-project.md), [05](./manual-e2e/05-project-with-warnings.md), [06](./manual-e2e/06-blocked-project.md), [07](./manual-e2e/07-structured-document.md), [11](./manual-e2e/11-environment-declarations.md), [12](./manual-e2e/12-package-manager-disagreement.md) |
| Any change to the exit-status mapping                       | [08](./manual-e2e/08-exit-statuses.md), [13](./manual-e2e/13-option-surface.md)                                                                                                                                                                                                                                                               |
| Any change to defaults, path resolution or the output block | [03](./manual-e2e/03-supported-project.md), [04](./manual-e2e/04-initialising-a-project.md), [07](./manual-e2e/07-structured-document.md)                                                                                                                                                                                                     |
| Any change to environment profiles, or to the `env` line    | [04](./manual-e2e/04-initialising-a-project.md), [11](./manual-e2e/11-environment-declarations.md)                                                                                                                                                                                                                                            |
| Any change to the package-manager policy, ladder or wording | [12](./manual-e2e/12-package-manager-disagreement.md), plus the PATH note in §9                                                                                                                                                                                                                                                               |
| Any change to the executable probe, or to `PATH` handling   | [12](./manual-e2e/12-package-manager-disagreement.md), plus [platform checks](./manual-e2e/platform-checks.md)                                                                                                                                                                                                                                |
| Any change to initialisation or the safe writer             | [04](./manual-e2e/04-initialising-a-project.md), [09](./manual-e2e/09-nothing-written-nothing-run.md)                                                                                                                                                                                                                                         |
| Any change to the option surface                            | [01](./manual-e2e/01-startup-and-help.md), [13](./manual-e2e/13-option-surface.md)                                                                                                                                                                                                                                                            |
| A CI platform failure you cannot reproduce                  | [platform checks](./manual-e2e/platform-checks.md) for that OS                                                                                                                                                                                                                                                                                |
| Before quoting the README's example output                  | [03](./manual-e2e/03-supported-project.md) — a README example that no longer matches is worse than none                                                                                                                                                                                                                                       |

**One gap, recorded rather than papered over.** Environment _selection_ — an explicit `--environment`, an approved
`--base-url` — has no suite, because no command exposes either. The resolution service exists and is specified by its tests;
the first command that selects an environment is what makes a suite appear here. [13](./manual-e2e/13-option-surface.md)
records the one option whose effect this procedure still cannot demonstrate.

## 3. Preconditions

Every suite assumes this section. None of them restates it.

### 3.1 The environment the project claims

```bash
node --version    # v24 or later
npm --version     # 10 or later
```

`npm ci` **warns** rather than fails when the runtime is outside `engines`, and a warning is easy to scroll past. A pass on an
unsupported Node proves nothing about a supported one: the build may succeed and behave subtly differently, and a finding from
it cannot be reproduced where it matters. If `node --version` is below 24, fix that before going further.

For [12](./manual-e2e/12-package-manager-disagreement.md) specifically, **record which managers are on `PATH` first**:

```bash
command -v npm pnpm yarn bun 2>/dev/null || true
```

A host with pnpm installed produces a different report from one without, and the difference is the point of the check rather
than a defect in it.

### 3.2 Install

```bash
npm ci
npm run build
node dist/cli/index.js --version
```

The last command must print the version in `package.json`. If it prints a stack, stop: nothing below is meaningful, and the
failure is a build rather than a behaviour.

`npm ci` once per clone, or after a lockfile change. For a pass against an existing checkout — the usual case, since most passes
follow a change to the report — `npm run build` is enough.

### 3.3 When the install fails on the hooks

```
sh: 1: husky: Permission denied
npm error code 127
```

This is not a half-installed tree. `npm ci` installs the dependencies and _then_ runs `prepare`, so the failure means
**everything but the git hooks** is in place — which is why `npm run build` still works immediately afterwards. Do not re-run
the install.

```bash
ls -l node_modules/.bin/husky
./node_modules/.bin/husky --version
```

`-rw-r--r--` means the executable bit was lost on the way to disk:

```bash
chmod +x node_modules/.bin/husky && npm run prepare
```

Executable and still refused means the filesystem is mounted `noexec`:

```bash
findmnt -no OPTIONS --target "$(df --output=target node_modules | tail -1)"
```

If that prints `noexec`, accept it: hooks are a courtesy, and `npm run verify` covers what they would have run. Record it in
the pass notes — it is the first thing to suspect if a later command behaves oddly.

### 3.4 The projects to test against

**A scratch project.** Detection reads manifests, lockfiles and directory names, so a fabricated tree is enough:

```bash
mkdir -p /tmp/qat-manual/{cypress/e2e,node_modules/cypress}
cd /tmp/qat-manual
printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json
printf 'export default {};\n' > cypress.config.ts
printf '{"name":"cypress","version":"13.15.0"}' > node_modules/cypress/package.json
printf '{"name":"demo","lockfileVersion":3}\n' > package-lock.json
```

It deliberately has **no `qat.config.json`** — that is the state a new project is in.

The lockfile is not decoration, and it is the one line here that exists for a product reason rather than realism. The
package-manager check is mandatory and advisory: with no lockfile and no `packageManager` field it reports `QAT-H002` and the
verdict becomes `ready-with-warnings`. [03](./manual-e2e/03-supported-project.md) expects `ready`, so a fixture without a
lockfile makes that expectation wrong and the person running the pass spends ten minutes deciding whether the extra warning is
a defect. It is not — it is the check working.

The lockfile's **contents** are irrelevant. Identity is presence-based, so a one-line file is valid, and using one quietly
confirms that `doctor` never parses it.

**A real Cypress project**, if you have one. A fabricated tree cannot surprise you, and the surprises are the point. Nothing in
QAT should invoke Cypress — or a package manager — so the check is cheap: it either returns in under a second or it is doing
something it promised not to.

### 3.5 What to record

Operating system and version, Node version, package version under test, the terminal — `cmd.exe`, Windows Terminal, Git Bash,
iTerm, GNOME Terminal — and **which package managers were on `PATH`**. A rendering defect is not reproducible without the last
two, and a package-manager finding is not reproducible without the tools.

### 3.6 The variable every suite uses

From the repository root:

```bash
export QAT="$PWD/dist/cli/index.js"
```

Absolute, so it survives the `cd` into a scratch project, and quoted at every use so a checkout path containing a space works.
`$OLDPWD` is the obvious shortcut and breaks the second time a step changes directory.

## 4. The suites

Run them in order. Two of them change the scratch project's state, and the order is what makes
[03](./manual-e2e/03-supported-project.md) mean anything — see §9.

| #    | Suite                                                                           | Proves                                                                                                   | Run when                                    |
| ---- | ------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------------------------- |
| 4.1  | [Startup and help](./manual-e2e/01-startup-and-help.md)                         | The command surface is discoverable, and the categories in `--help` are the eight the catalogue declares | Option surface, help text, category set     |
| 4.2  | [Version and unknown input](./manual-e2e/02-version-and-unknown-input.md)       | The binary identifies itself, and bad input is refused with a suggestion rather than a stack             | Parser, error rendering, version resolution |
| 4.3  | [A supported project](./manual-e2e/03-supported-project.md)                     | Nine aligned lines, `ready`, and nothing written                                                         | Defaults, path resolution, summary labels   |
| 4.4  | [Initialising a project](./manual-e2e/04-initialising-a-project.md)             | `init` writes two fields, is idempotent, and the report gains an output block                            | Initialisation, safe writer, defaults       |
| 4.5  | [A project with warnings](./manual-e2e/05-project-with-warnings.md)             | An advisory condition reads as advice and exits `0`                                                      | Warning wording, severity classification    |
| 4.6  | [A blocked project](./manual-e2e/06-blocked-project.md)                         | A blocking condition names the file and a remedy that works                                              | Blocking severity, placement detection      |
| 4.7  | [The structured document](./manual-e2e/07-structured-document.md)               | One parseable document, nothing else, on standard output                                                 | Document shape, JSON renderer, stream split |
| 4.8  | [Exit statuses](./manual-e2e/08-exit-statuses.md)                               | `0`, `2` and never `1` — as a pipeline sees them                                                         | Exit mapping, error categories              |
| 4.9  | [Nothing written, nothing run](./manual-e2e/09-nothing-written-nothing-run.md)  | Read-only, no output directory, no spec executed, reproducible                                           | Detection, write probe, lazy creation       |
| 4.10 | [Terminal control and colour](./manual-e2e/10-terminal-control-and-colour.md)   | No escape sequences on a pipe, and colour never carries information                                      | Presenter, sanitiser, colour policy         |
| 4.11 | [Environment declarations](./manual-e2e/11-environment-declarations.md)         | The `env` line says what happened and what to do, in every state                                         | Profiles, resolution precedence, `env` line |
| 4.12 | [Package-manager disagreement](./manual-e2e/12-package-manager-disagreement.md) | Nine advisory conditions, one at a time, each naming its files                                           | Package-manager policy, ladder, `PATH`      |
| 4.13 | [The option surface](./manual-e2e/13-option-surface.md)                         | No flag is advertised and wired to nothing                                                               | Option surface, parser, format resolution   |

Each suite file carries the same front matter — status, what it applies to, when to run it, what it requires — and ends with a
record template and a "file a defect when" list. If a suite is missing one of those, it is incomplete rather than terse.

## 5. Platform checks

[platform-checks.md](./manual-e2e/platform-checks.md). Every suite runs on the host you are on; that file lists what to vary
while running them, and why — including the two ends of the supported Node range, which CI never exercises together.

## 6. Known behaviour that is not a defect

Read this before filing anything. Each is deliberate, and each has a reason recorded in `docs/`. The suite files link back
here rather than repeating an entry, so an entry added once is seen everywhere.

| You will see                                                                 | Why it is not a bug                                                                                                                                                                                  |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| No `specs` or `manager` line in the report                                   | Two facts about a project's _shape_ left the report when it moved to the assessment, which carries _correctness_ facts. Restoring them is a contract change, not a one-line fix                      |
| `qat init` on an initialised project exits `0`                               | The postcondition — a project with a usable configuration — already holds. A non-zero status would fail every provisioning script that runs twice                                                    |
| `qat init` leaves an unreadable `qat.config.json` byte-identical             | It never repairs and never replaces. The file is named in the message, and the remedy is to fix or delete it                                                                                         |
| `qat init --replace` is an unknown option                                    | The safe writer implements replacement with a declared intent; no command exposes it, so no command line can destroy a configuration by accident                                                     |
| `qat init` writes two fields and no example environment                      | The document contains only what has no default. An environment scaffolded by default would be a target nobody chose                                                                                  |
| `qat doctor` says nothing about a `qat.config.json` it cannot read           | A known gap: an unusable configuration produces no finding and no output block. Closing it decides the exit status, so it is a separate decision                                                     |
| `env none selected; declare one, or set defaultEnvironment` with exit `0`    | The project is valid; the _run_ has no target. Choosing one would be a guess, and the refusal is worth more than a plausible default                                                                 |
| A profile written as `{}` is refused                                         | It declares nothing and looks configured. The message names the field, and the fix is to add a target, variables or secrets, or to delete the environment                                            |
| A variable whose value begins `env:` is refused                              | It is almost always a secret written into the wrong map. The remedy says to declare it under `secrets`, where the value is read at run time                                                          |
| A secret reference carrying a `value` is refused                             | Secret values are never stored in the file. The property is unknown, and the message names it rather than committing a credential                                                                    |
| A profile `baseUrl` with a username or password is refused                   | A credential in a committed URL is a leaked secret that keeps working until somebody rotates it, then fails with a message about the host                                                            |
| A duplicate key in the JSON is silently the last one                         | `JSON.parse` cannot report it. A duplicated field is a defect nothing notices, and no validator can see it                                                                                           |
| `qat doctor` has no `--environment`                                          | The `env` line reports the environment the configuration _names_, not one this invocation chose. There is no flag yet                                                                                |
| The environment resolver exists but no command uses it                       | The run command is the consumer. Until it lands, that service is specified by its tests                                                                                                              |
| A `.tmp` file beside the configuration after a killed `init`                 | The writer writes to a temporary name and links it into place. A crash leaves the temporary, which is inert, identifiable and safe to delete                                                         |
| A component-testing project is blocked with `QAT-V002`                       | QAT has no component-test execution path, so refusing is more useful than starting a run that collects the wrong directory                                                                           |
| A pre-10 project _with_ component tests is refused                           | The classifier prefers component evidence over the legacy folder, because the alternative error — treating every component project as runnable — is worse                                            |
| A configuration at `cypress/nested/cypress.config.ts` is invisible           | The tool lists no directory, by design. The misplaced-configuration probe is a fixed list at one depth                                                                                               |
| A `cypress.config.yaml` is invisible                                         | Same reason: finding an unknown extension means listing the directory, and determinism is worth more than the coverage                                                                               |
| A corrupt `node_modules/cypress/package.json` is reported as "not installed" | The remedy is the same — install again — and blaming the project's own manifest would be wrong                                                                                                       |
| `QAT-V004` never appears                                                     | Nothing verifies the executable yet, and `undefined` is never treated as `false`                                                                                                                     |
| `qat run` does not exist                                                     | It is the next command, not a missing one. `--help` lists what the tool does, not what it intends to                                                                                                 |
| A `QAT-H` finding appears on a project with no lockfile and no declaration   | Nine package-manager codes, all advisory: `ready-with-warnings` and exit `0`. The project is runnable; we simply cannot say how it installs                                                          |
| The package-manager finding changes between two machines                     | It reads `PATH` and asks nothing of a tool it did not find. A host with pnpm and one without are two different, both-correct reports — which is why §3.5 records the tools                           |
| No package-manager finding about a version on Windows                        | A `.cmd`/`.bat` shim cannot be spawned without a shell, and enabling one to read a version is the trade this tool refuses. The comparison is skipped, and skipping is silent                         |
| A version is never compared when the project declares none                   | Comparing against a bound QAT invented would be a support policy this tool does not have. Silence is the correct answer, and `QAT-H015` is reserved for a declared version that could not be read    |
| The package-manager finding names files but never their contents             | Identity is presence-based. `doctor` does not open a lockfile, does not read `.npmrc`, and does not install anything                                                                                 |
| `doctor` exits `0` while reporting a tool is missing from `PATH`             | That is advice about a future install, not a reason to refuse a run of an already-installed suite. Only strict mode turns it into a status                                                           |
| `--format pretty --json` prints human output rather than JSON                | An explicit format wins over the program-wide switch. The reverse would make the more specific request silently ignored                                                                              |
| `--strict` exits `2` on a finding every other run reports at exit `0`        | Strictness is a property of the _run_. The findings, their codes and their severities are unchanged; only the status moves                                                                           |
| `--category <one>` reports every other check as `skipped`                    | A filtered check is not omitted. A report that hid what it did not look at could not be audited, and "we did not look" is the fact a reader most needs to see                                        |
| A first Ctrl-C prints the report and exits normally, not `130`               | The signal asks the run to stop at the next check boundary, so the report describes what was established rather than nothing. A second Ctrl-C terminates the process, and that is when `130` appears |
| A category name in `--help` that selects nothing                             | Not a defect in the report — it is a defect in the help text, and `qat doctor --category <that name>` refuses it. [4.1](./manual-e2e/01-startup-and-help.md) exists for this                         |

## 7. Recording the result

A manual pass is evidence only if somebody else can read it. Each suite has its own record template; the shared shape is:

```
<suite> — PASS on <OS and version>, Node <version>, <terminal>, code page <n>.
PATH tools: npm <version> (pnpm absent).
Output:
  <the lines that carry the claim — quoted, not summarised>
Notes: <what you did beyond the steps, and what you would have filed but did not>
```

A worked example, from [4.6](./manual-e2e/06-blocked-project.md):

```
4.6 blocked project — PASS on Windows 11 24H2, Node 24.4.0, Windows Terminal, code page 850.
PATH tools: npm 10.8.2 (pnpm absent).
Output:
  result     blocked
  QAT-V001 error
    A Cypress configuration was found at cypress/cypress.config.ts, where Cypress does not load it.
    at:  cypress/cypress.config.ts
    fix: Move it to the project root as cypress.config.ts.
Notes: the remediation worked as written; the report cleared to `ready` with exit 0.
```

A `PASS` with no quoted output is a claim, not evidence — the same argument this tool makes about a green build.

Never paste a real customer path, a repository name you do not own, or a project directory from a machine that is not yours.
Fabricate the fixture instead; §3.4 exists for exactly that.

## 8. Raising a defect

A manual finding is worth filing when it meets one of these:

- **The output says something untrue.** A remedy that does not work, a path that is not the one used, a status that disagrees
  with the exit code, a `created` line for a file that is not there.
- **The output says something unreadable.** Not "I would have phrased it differently" — a sentence you cannot act on, or a block
  you cannot scan.
- **A refusal names the wrong thing.** A profile refused for its `variables` map when the mistake was an empty profile, or a path
  refused without naming the field.
- **A platform renders it wrong.** Include the terminal, the code page, and a screenshot if the problem is visual.
- **A package-manager finding blames the wrong party.** "Not supported" for a project with no tool on `PATH`, "not identified"
  for a project that names Bun, "not installed" for a tree that exists. These conditions are deliberately separate codes, and a
  message that confuses two of them is a defect even though the exit status is right.
- **An option is advertised but does nothing.** A flag in `--help` that never reaches the handler: a format that is ignored, a
  `--strict` that never promotes, a `--category` naming something the catalogue does not declare. Every exit status can be right
  and the flag still be inert — [4.13](./manual-e2e/13-option-surface.md) is the check for it.
- **It contradicts a document.** `docs/` is normative; a behavioural difference between it and the binary is a defect in whichever
  is newer.

Worth _not_ filing: anything in §6, or a preference about wording with no effect on what a reader would do next. Those belong in a
discussion, and filing them trains people to ignore defects.

## 9. Things that will bite

**A manual pass run against a stale build tests nothing.** `npm run build` before every pass; nothing warns you when the binary
and the source disagree. This matters more now that `init` writes a file: a stale binary writes a configuration in the previous
format, and every step after it reports something true about the wrong document. The same trap applies to the profile shape — a
binary from before environments became objects rejects a document the current one accepts, and the message is about an unknown
field.

**An install failure that leaves a working build.** `npm ci` runs `prepare` _after_ installing, so a failure there exits non-zero
with a tree that is entirely usable except for the git hooks. Read the exit code and the last script name, not the presence of a
working binary.

**`engines` is a warning, not a gate.** Node 20 satisfies `npm ci` and produces a warning nobody reads, so a pass can run on a
runtime the project does not support and look green. §3.1 exists because that happened.

**The package-manager finding is a property of the host, not of the project.** The same checkout reports `ready-with-warnings` on a
machine with pnpm and `ready` on one without, and both are correct. Record the tools in §3.5, and never treat a difference between
two machines as a defect until you have compared the two `PATH`s. A fix that made the report independent of the machine would have
to invent evidence, which is the one thing this check refuses to do.

**A fabricated project can be too clean.** No workspace, no unusual directory names, no history — and, without §3.4's lockfile, no
package-manager footprint either. One pass against a real project is the only check that sees the shapes the fixtures did not
imagine.

**A rendering defect is invisible in a captured string.** The suite compares arrays of strings; you are comparing what a terminal
drew. If the output looks wrong but the assertions pass, the defect is real and belongs in the presenter.

**Doing [4.4](./manual-e2e/04-initialising-a-project.md) before [4.3](./manual-e2e/03-supported-project.md) makes 4.3
meaningless.** The report gains a third block only when a configuration resolves. Run `init` first and the "nine lines"
expectation cannot be met; delete `qat.config.json` and start again.

**An unusable configuration is invisible, so do not teach people to debug one with `doctor`.** It produces no finding and no
output block, and the report stays green. Send them to the file, or to `qat init`'s refusal message.

**The `env` line is not a selection.** It reports what the configuration names as the default, not what the command being run
chose.

**A flag can be listed in `--help` and wired to nothing.** The help table and the parser read the same declaration, but the handler
reads a third thing — the parsed options — and a name can be right in the first two and absent from the third. Nothing in the
automated suite distinguishes "accepted" from "acted on" unless a case asserts the _effect_. Treat every new flag as suspect until
[4.13](./manual-e2e/13-option-surface.md) has been run against it once.

**Section 6 grows.** Every entry is a deliberate decision somebody will be tempted to file again. When you add one, say what the
reason is and where it is recorded, or the next reader will assume it was an oversight and "fix" it.

## 10. Maintaining this procedure

Four rules, and they are what keep fourteen files from drifting into fourteen opinions.

**One suite per file, one scenario per suite.** A suite that needs two fixtures needs two suites. The file name is the reading
order and the order a reviewer runs them in.

**Every suite file carries the same front matter and the same tail.** Status, what it applies to, when to run it, what it
requires; then a record template and a "file a defect when" list. A suite missing either tail is incomplete, not terse.

**The anchors in this file are load-bearing.** `#3-preconditions`, `#6-known-behaviour-that-is-not-a-defect`,
`#8-raising-a-defect` and §9 are linked from the suite files. Renaming a heading breaks thirteen documents at once, and the link
checker is the only thing that will notice.

**Known documentation defects are listed, not remembered.**

| Where                                               | What                                                                 | Fix                                                                     |
| --------------------------------------------------- | -------------------------------------------------------------------- | ----------------------------------------------------------------------- |
| [4.11](./manual-e2e/11-environment-declarations.md) | Opens by saying four `env` wordings exist and exercises three        | Add the fourth case, or change the count                                |
| [4.13](./manual-e2e/13-option-surface.md)           | Describes "four refusals and two equivalences" and lists seven cases | Correct the count                                                       |
| [4.13](./manual-e2e/13-option-surface.md)           | No case demonstrates that `--env` changes the report                 | Add one if the effect is observable; record the limitation if it is not |

A procedure that describes itself inaccurately stops being read as a description of the product — which is the same failure it
exists to catch in the tool.
