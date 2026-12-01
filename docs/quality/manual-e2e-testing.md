# Manual end-to-end testing

|                |                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| **Applies to** | The compiled binary, `dist/cli/index.js`                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| **Companion**  | [testing-architecture.md](testing-architecture.md), [doctor.md](../cli/doctor.md), [cli-doctor.md](../development/cli-doctor.md), [cli-output.md](../development/cli-output.md), [cli-commands.md](../development/cli-commands.md), [testing-standards.md](../development/testing-standards.md), [environment-profiles.md](../architecture/environment-profiles.md), [environment-resolution.md](../architecture/environment-resolution.md), [package-managers.md](../architecture/package-managers.md) |

What a human checks that the automated suite cannot, and how to check it the same way twice.

## 1. Why this exists when there is an end-to-end suite

The suite asserts **facts**: exit statuses, which stream a line went to, which finding codes appear, whether the tree
changed. It runs the same binary a person runs, and it would catch a command that stopped failing or a report that lost a
finding.

It cannot judge whether the report **reads well**. It cannot tell you whether `A directory occupies cypress.config.ts, so
no configuration file can exist under that name.` is a sentence somebody can act on at 2am, whether a remedy names a
command that exists, or whether the whole block is legible in a real terminal rather than in a captured string. Those are
the questions this procedure answers, and they are the ones that decide whether the tool is useful.

It also cannot judge a reassurance. `already-initialised`, `nothing was changed`, `env none selected; declare one, or set
defaultEnvironment` — each is a sentence whose job is to stop somebody worrying, and whether it does that is not a
property a string comparison can express.

It catches a class of defect the suite is blind to by construction: **anything platform-specific that the CI matrix does
not run.** A legacy Windows code page, a terminal that wraps at 80 columns, a path with a space in it that a shell
mangles before the tool ever sees it.

And it catches a class the suite deliberately neutralises: **the report depends on the machine.** The package-manager
check reads `PATH` and asks nothing of a tool it did not find, so the same project reports differently on a host with
pnpm installed and on one without. The suite fakes that away in order to be reproducible; a manual pass is where you see
what a real person sees, which is why §3.5 records which tools were on the host.

## 2. When to run this

| Trigger                                                         | Scope                                                                           |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| A release candidate                                             | The whole procedure, on at least Windows and Linux                              |
| Any change to the report's wording, labels or ordering          | Sections 4.3 to 4.7, 4.11 and 4.12 — the reading checks                         |
| Any change to the exit-status mapping                           | Sections 4.8 and 4.13                                                           |
| Any change to defaults, path resolution or the output block     | Sections 4.3, 4.4 and 4.7                                                       |
| Any change to environment profiles, or to the `env` line        | Sections 4.4 and 4.11                                                           |
| Any change to the package-manager policy, ladder or its wording | Section 4.12, plus the PATH note in §9                                          |
| Any change to the executable probe, or to `PATH` handling       | Section 4.12 and the platform rows in §5                                        |
| Any change to initialisation or the safe writer                 | Sections 4.4, 4.9 and the `init` rows in §6                                     |
| Any change to the option surface                                | Sections 4.1 and 4.13                                                           |
| A CI platform failure you cannot reproduce                      | The platform section for that OS                                                |
| Before quoting the README's example output                      | Section 4.3, because a README example that no longer matches is worse than none |

Not on every pull request. The suite already runs there, and a manual checklist applied to every diff stops being applied
to any.

**One gap, recorded rather than papered over.** Environment _selection_ — an explicit `--environment`, an approved
`--base-url` — has no manual step, because no command exposes either. The resolution service exists and is specified by
its tests; the first command that selects an environment is what makes this section grow.

## 3. Preconditions

### 3.1 The environment the project claims

```bash
node --version    # v24 or later
npm --version     # 10 or later
```

`npm ci` **warns** rather than fails when the runtime is outside `engines`, and a warning is easy to scroll past. A pass
on an unsupported Node proves nothing about a supported one: the build may succeed and behave subtly differently, and a
finding from it cannot be reproduced where it matters. If `node --version` is below 24, fix that before going further.

For the package-manager section specifically: **record which managers are on `PATH` before you start.**

```bash
command -v npm pnpm yarn bun 2>/dev/null || true
```

A host with pnpm installed produces a different report from one without, and the difference is the point of the check
rather than a defect in it. Without this line in your notes, a reviewer cannot tell the two apart.

### 3.2 Install

```bash
npm ci
npm run build
node dist/cli/index.js --version
```

The last command must print the version in `package.json`. If it prints a stack, stop: nothing below is meaningful, and
the failure is a build rather than a behaviour.

**`npm ci` once per clone**, or after a lockfile change. For a pass against an existing checkout — the usual case, since
most passes follow a change to the report — `npm run build` is enough. A reinstall costs a minute and can fail for reasons
that have nothing to do with the tool.

### 3.3 When the install fails on the hooks

```
sh: 1: husky: Permission denied
npm error code 127
```

This is not a half-installed tree. `npm ci` installs the dependencies and _then_ runs `prepare`, so the failure means
**everything but the git hooks** is in place — which is why `npm run build` still works immediately afterwards. Do not
re-run the install.

Diagnose:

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

If that prints `noexec`, hooks cannot run from this checkout and the correct response is to accept it: hooks are a
courtesy in this project, and `npm run verify` covers what they would have run. Record it in the pass notes, because it is
the first thing to suspect if a later command behaves oddly.

### 3.4 The projects to test against

Two things besides the repository.

**A scratch project.** Detection reads manifests, lockfiles and directory names, so a fabricated tree is enough and costs
nothing to recreate:

```bash
mkdir -p /tmp/qat-manual/{cypress/e2e,node_modules/cypress}
cd /tmp/qat-manual
printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json
printf 'export default {};\n' > cypress.config.ts
printf '{"name":"cypress","version":"13.15.0"}' > node_modules/cypress/package.json
printf '{"name":"demo","lockfileVersion":3}\n' > package-lock.json
```

It deliberately has **no `qat.config.json`**. That is the state a new project is in, and 4.3 checks the report a reader
sees there; 4.4 is where one is created, and 4.11 is where it gains an environment.

The lockfile is not decoration, and it is the one line in this fixture that exists for a product reason rather than for
realism. The package-manager check is mandatory and advisory: with no lockfile and no `packageManager` field it reports
`QAT-H002` and the verdict becomes `ready-with-warnings`. §4.3 expects `ready`, so a fixture without a lockfile makes
that expectation wrong and the person running the pass spends ten minutes deciding whether the extra warning is a defect.
It is not — it is the check working — and this paragraph exists so the next reader reads it instead of rediscovering it.

Note what the lockfile does **not** need: contents. Identity is presence-based. A one-line file is a valid fixture, and
using one is a quiet way of confirming that `doctor` never parses it.

**A real Cypress project**, if you have one. A fabricated tree cannot surprise you, and the surprises are the point.
Nothing in QAT should invoke Cypress — or a package manager — so the check is cheap: it either returns in under a second
or it is doing something it promised not to.

### 3.5 What to record

Operating system and version, Node version, package version under test, the terminal — `cmd.exe`, Windows Terminal, Git
Bash, iTerm, GNOME Terminal — and **which package managers were on `PATH`**. A rendering defect is not reproducible
without the last two, and a package-manager finding is not reproducible without the tools.

## 4. The procedure

Set one variable from the repository root, then run every command below from wherever the step says:

```bash
export QAT="$PWD/dist/cli/index.js"
```

Absolute, so it survives the `cd` into a scratch project, and quoted at every use so a checkout path containing a space
works. `$OLDPWD` is the obvious shortcut and breaks the second time a step changes directory.

### 4.1 Startup and help

```bash
node "$QAT" --help
node "$QAT" doctor --help
node "$QAT" init --help
```

**Expect:** the command list with `doctor` **and** `init`, each with a summary; then usage, the `[directory]` argument and
an `Examples:` block for each command. Exit `0` for all three.

**Read for:** does the command list tell you which command you want? Is the example one you could paste and run? Help
that lists names without saying what they do is help that sends the reader to `man`.

For `doctor`, read the option list as well: `[directory]`, `--category`, `--strict`, `--format`, `--no-color` — and then
the `Examples:` block. **The categories named in the `--category` description must be the eight the catalogue declares:**
`runtime`, `package-manager`, `project-structure`, `cypress-installation`, `cypress-configuration`, `qat-configuration`,
`environment-profiles`, `output-permissions`.

A name that reads plausibly and exists nowhere — `dependencies`, `filesystem`, `ci` — is a defect this line exists to
catch, and it is invisible in every other section: the JSON document shows only the outcomes, so a help text promising a
filter that selects nothing looks exactly like a working one. The eight names have drifted once already.

### 4.2 Version and unknown input

```bash
node "$QAT" --version
node "$QAT" docter
node "$QAT" --nope
node "$QAT" init --replace
```

**Expect:** the version on its own line. Then, for `docter`, `QAT1001: Unknown command 'docter'` with
`Did you mean 'doctor'?` and exit `2`. For `--nope` and for `init --replace`, `unknown option` and exit `2`.

**Read for:** the suggestion, and the absence of a replacement flag. The last command is deliberate: the safe writer
implements replacement, and no command exposes it. If `init --replace` is accepted, something shipped a destructive
option without the semantics it needs.

### 4.3 A supported project, before initialisation

```bash
cd /tmp/qat-manual
node "$QAT" doctor ; echo "exit=$?"
```

**Expect** nine lines — `project`, `root`, `package`, `framework`, `declared`, `config`, `detection`, `compatibility`,
`result` — with `result     ready` last, exit `0`, **nothing on standard error**, and **no `reports` or `evidence` line**.

**Read for:** alignment. The values should sit in one column whatever the label's length; `compatibility` is the longest
and takes a single space. A column that steps in by one is the kind of defect nobody reports and everybody notices.

**Read for, second:** that `ready` is reachable on a project with no `qat.config.json` and a lockfile it never opens. If
this line says `ready-with-warnings` and the finding is a `QAT-H` code, check §3.4's lockfile before filing anything.

### 4.4 Initialising that project

```bash
node "$QAT" init ; echo "exit=$?"
cat qat.config.json
node "$QAT" doctor ; echo "exit=$?"
```

**Expect:** on the first command, a `created` line naming the absolute path, exit `0`, and an empty standard error. The
file contains exactly two fields — `version` and `framework` — and nothing else. The second `doctor` now prints an output
block between the summary and the verdict:

```
reports    /tmp/qat-manual/results/reports
evidence   /tmp/qat-manual/results/evidence
env        none selected; declare one, or set defaultEnvironment
```

**Read for:** three things the suite cannot judge.

1. Does the file look like something a person wrote? Two fields and a trailing newline. A scaffold that filled in every
   default would freeze today's values into a decision nobody made — and one that scaffolded an example environment would
   be inventing a target nobody chose.
2. Does `env none selected; declare one, or set defaultEnvironment` read as guidance or as a complaint? It is the one line
   in the report that prevents a failed run six steps later, and it has to be worth reading.
3. Are the output paths obviously _inside the project_? A reader should not have to compare prefixes to work that out.

Then run `init` again:

```bash
node "$QAT" init ; echo "exit=$?"
```

**Expect** an `exists` line, exit `0`, and a file whose bytes are unchanged — `sha256sum qat.config.json` before and
after, if you want the evidence rather than the claim.

**Read for:** whether "nothing was changed" reads as success. Exit `0` is deliberate — a provisioning script that runs
twice must not fail — but the wording has to carry that, because the exit status is silent in a terminal.

### 4.5 A project with warnings

Delete the manifest, run, restore:

```bash
mv package.json package.json.bak
node "$QAT" doctor ; echo "exit=$?"
mv package.json.bak package.json
```

**Expect** `result     ready-with-warnings`, a `QAT-D010 warning` block, and exit `0`.

**Read for:** whether the warning reads as advice rather than as an error. If you would not read past it, the wording is
wrong — and the exit status is deliberately `0`, so the wording is the only thing telling the reader it is survivable.

Note that removing the manifest removes the lockfile's companion, not the lockfile; the package-manager check still
identifies npm and stays quiet. Two findings for one deletion is what you would see if it did not.

### 4.6 A project that is blocked

Move the configuration where Cypress will not load it, run, restore:

```bash
mv cypress.config.ts cypress/cypress.config.ts
node "$QAT" doctor ; echo "exit=$?"
mv cypress/cypress.config.ts cypress.config.ts
```

**Expect** `result     blocked`, a `QAT-V001 error` block naming `cypress/cypress.config.ts`, an `at:` line, a `fix:`
line, exit `2`, **and an empty standard error**.

**Read for:** whether `fix:` names something you could do. `Move it to the project root as cypress.config.ts.` is a
one-line fix; `Check your configuration.` is not. Then follow the fix and confirm the report clears — a remedy that does
not work is worse than no remedy, because it has been trusted.

### 4.7 The structured document

```bash
node "$QAT" doctor --format json | jq .assessment.diagnosis.identity
node "$QAT" doctor --format json | jq '.assessment.configuration'
node "$QAT" doctor --format json > /tmp/out.json 2>/tmp/err.txt
wc -c /tmp/err.txt
```

**Expect** one JSON document per invocation, parseable by `jq` with no preprocessing, a populated
`assessment.configuration` because 4.4 created the file, and an empty `/tmp/err.txt`.

`--json` is the program-wide switch; `--format json` is this command's own. They are the same request, and §4.13 checks
that they agree rather than assuming it.

**Read for:** whether the document is the thing you would actually consume. Pipe it through `jq '.assessment.gates'` and
ask whether the shape answers a question you have. If you have to join two fields to learn whether the project can run,
the shape is wrong.

### 4.8 Exit statuses, as a pipeline sees them

With the scratch project healthy, and then against a path that does not exist:

```bash
node "$QAT" doctor /tmp/qat-manual >/dev/null 2>&1 ; echo "healthy: $?"
node "$QAT" doctor /nonexistent >/dev/null 2>&1 ; echo "bad argument: $?"
node "$QAT" init /tmp/qat-manual >/dev/null 2>&1 ; echo "already initialised: $?"
```

**Expect** `0`, `2`, then `0`. And — importantly — `1` for none of them. `1` is reserved for a failing test, and a tool
that spends it on a missing directory makes a pipeline unable to tell a bad change from a bad command.

Repeat the first line after §4.12 has produced an advisory finding. It must still be `0`: an advisory condition is advice,
and a tool that exits non-zero on advice is a tool people pipe through `|| true`, after which it exits zero on blockers
too.

Then repeat it with `--strict` and confirm it becomes `2`. An advisory condition is advice until the caller asks for
strictness, and the transition is the whole contract of the flag — §4.13 exercises it in detail, and this line is the
cross-check that the plain and strict runs are otherwise the same invocation.

### 4.9 Nothing new appeared, and nothing ran

```bash
ls -A /tmp/qat-manual
node "$QAT" doctor >/dev/null
ls -A /tmp/qat-manual
```

**Expect** two identical listings — and note that `qat.config.json` is in both, because 4.4 created it. A detection
command that wrote a cache, a results directory or a repaired configuration on the way past would be a different command
with a different name, and the write happens on whatever machine runs it.

**No `results/` yet.** The report names the directory; nothing creates it. That distinction is the whole of the
lazy-creation policy and it is visible only here:

```bash
test -d results && echo "WRONG: doctor created the output directory" || echo "ok: named but not created"
```

Then confirm that a run of the report does not run a spec. The marker file is the only effect the spec has, so its
absence is the observable form of "no test was executed" — a stronger statement than the absence of an error about an
executable, which is what an earlier version of this section relied on:

```bash
printf 'import { writeFileSync } from "node:fs";\nwriteFileSync("executed.txt", "a spec ran");\n' \
  > cypress/e2e/marker.cy.ts
node "$QAT" doctor >/dev/null
test -f executed.txt && echo "WRONG: doctor executed a spec" || echo "ok: no spec executed"
rm cypress/e2e/marker.cy.ts
```

And confirm the report is reproducible. Compare findings, not bytes: the document carries timings that legitimately
differ, and a byte comparison either fails for that reason or gets loosened until it proves nothing.

```bash
node "$QAT" doctor --format json | jq -S '[.report.outcomes[] | {check, status}]' > /tmp/first.json
node "$QAT" doctor --format json | jq -S '[.report.outcomes[] | {check, status}]' > /tmp/second.json
diff /tmp/first.json /tmp/second.json
```

**Expect** no differences.

### 4.10 Terminal control and colour

```bash
node "$QAT" doctor | cat -v
node "$QAT" init | cat -v
```

**Expect** no `^[` sequences anywhere, in either command. Paths and messages can carry text from a file or a subprocess,
and a sequence that clears the screen can make a reader believe output came from this tool. `cat -v` renders an escape as
`^[`, so a clean run has none.

That covers the pipe. A capability decision has four inputs, and a pipe exercises one of them:

| Situation               | Command                                                        | Expect                                                                   |
| ----------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ |
| Real terminal           | `node "$QAT" doctor`                                           | colour, if the terminal supports it                                      |
| Piped                   | `node "$QAT" doctor \| cat -v`                                 | no `^[` anywhere                                                         |
| Colour forced off a TTY | `FORCE_COLOR=1 node "$QAT" doctor \| cat -v`                   | escapes appear, which proves the switch is honoured rather than the pipe |
| Explicitly disabled     | `node "$QAT" doctor --no-color \| cat -v`, then `NO_COLOR=1 …` | no `^[` in either                                                        |

**Read for:** that colour never carries information. Run `--no-color` in a real terminal and confirm the status words and
symbols still distinguish failed from warned from skipped. A report that only works in colour is a report that fails in
every CI log.

### 4.11 A project that declares environments

The `env` line is one short sentence that decides whether a run has a target. Four wordings exist, and only a person can
say whether they help. Rewrite the configuration between runs; it is a scratch project.

**A default named by the configuration:**

```bash
cat > qat.config.json <<'JSON'
{
  "version": 1,
  "framework": "cypress",
  "defaultEnvironment": "staging",
  "environments": {
    "staging": {
      "baseUrl": "https://staging.example.test",
      "variables": { "API_URL": "https://api.staging.example.test" }
    },
    "production": { "baseUrl": "https://example.test" }
  }
}
JSON
node "$QAT" doctor | grep '^env'
```

**Expect** `env        staging (from defaultEnvironment)`. Exit `0`.

**The only environment declared:**

```bash
cat > qat.config.json <<'JSON'
{ "version": 1, "framework": "cypress", "environments": { "only": { "baseUrl": "https://only.example.test" } } }
JSON
node "$QAT" doctor | grep '^env'
```

**Expect** `env        only (the only one declared)`.

**Two environments and no default:**

```bash
cat > qat.config.json <<'JSON'
{
  "version": 1,
  "framework": "cypress",
  "environments": {
    "staging": { "baseUrl": "https://staging.example.test" },
    "production": { "baseUrl": "https://example.test" }
  }
}
JSON
node "$QAT" doctor | grep '^env'
```

**Expect** `env        none selected; declare one, or set defaultEnvironment`. Exit `0`, and **no** finding about the
ambiguity — the file is valid, the _run_ is what has no answer.

**Read for:** whether each sentence says what happened and what to do. "The only one declared" should tell an operator
that declaring a second environment will stop this being automatic. "None selected" should read as an instruction, not as
a failure, because the project is fine.

**An unusable configuration is invisible here**, deliberately and for now:

```bash
cat > qat.config.json <<'JSON'
{ "version": 1, "framework": "cypress", "environments": { "staging": {} } }
JSON
node "$QAT" doctor ; echo "exit=$?"
```

**Expect** a report with **no** output block and **no** finding — the empty profile is refused by the schema at load, and
a file that cannot be read produces no attachment. Exit `0` if the rest of the project is healthy. That is §6's known
gap, and this step exists so you see it rather than file it.

Restore the disposable state when done:

```bash
rm qat.config.json
```

### 4.12 A project whose package-manager environment disagrees with itself

Nine conditions, one reported at a time, in the order a reader would fix them: identity, agreement, tooling, version,
installation. Each is a warning, so every case below exits `0` and the verdict moves to `ready-with-warnings` at most.

**Two lockfiles, which is the case worth reading closely.** Add a second one, run, remove it:

```bash
printf 'lockfileVersion: 9.0\n' > pnpm-lock.yaml
node "$QAT" doctor ; echo "exit=$?"
rm pnpm-lock.yaml
```

**Expect** `result     ready-with-warnings`, a `QAT-H012 warning`, exit `0`, and a sentence naming **both**
`package-lock.json` and `pnpm-lock.yaml` — and a `fix:` that tells the reader to delete one and not to install first.

**Read for:** whether the finding leaves the decision with the reader. QAT cannot know which file the team means, and a
message that guessed would be worse than one that refuses. If the remedy reads as a suggestion to run an install, that is
a defect: an install is what rewrote the file they were trying to keep.

**A recognised manager outside the policy:**

```bash
python3 - <<'PY'
import json
manifest = json.load(open('package.json'))
manifest['packageManager'] = 'bun@1.1.0'
json.dump(manifest, open('package.json', 'w'), indent=2)
PY
printf '' > bun.lockb
node "$QAT" doctor | grep -A3 'QAT-H011' ; echo "exit=$?"
rm bun.lockb
```

Restore the manifest afterwards — `printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json`.

**Expect** `QAT-H011 warning`, exit `0`, and a sentence that says Bun is **not supported** rather than that no package
manager was found. That distinction is the whole reason the code exists: telling a Bun user their tool is missing sends
them looking for a file that is present.

**Nothing identifies the manager:**

```bash
mv package-lock.json package-lock.json.bak
node "$QAT" doctor | grep -A3 'QAT-H002' ; echo "exit=$?"
mv package-lock.json.bak package-lock.json
```

**Expect** `QAT-H002 warning`, `result ready-with-warnings`, exit `0`.

**Read for:** whether it reads as "we could not tell" rather than "your project is broken". The project is fine; the
declaration is missing, and the remedy has to say so without implying the dependencies are wrong.

**Dependencies not installed, alongside a second, different reason:**

```bash
mv node_modules node_modules.bak
node "$QAT" doctor ; echo "exit=$?"
mv node_modules.bak node_modules
```

**Expect** `result     blocked` (exit `2`) with **two** findings from different layers: `QAT-D005` for Cypress not being
installed, and `QAT-H016` for the dependency tree. That is the ladder and the forwarders working as designed — they
answer different questions — and it is the one case where an advisory and a blocker appear together.

**Read for:** whether `QAT-H016`'s remedy names an install command that respects the lockfile. `npm ci` does; `npm
install` does not, and recommending it would advise the drift the check exists to detect.

**The lockfile is never touched.** With the tree healthy again:

```bash
sha256sum package-lock.json
node "$QAT" doctor >/dev/null
sha256sum package-lock.json
```

**Expect** identical hashes, and no `node_modules` changes. This is the manual counterpart of the suite's fixture-hash
assertion, and it is worth doing once per pass because it is the difference between "does not repair" as a claim and as a
fact.

**Read for, overall:** that every message names the files or the tool it is about, and that none of them says
"inconsistent state" where it could say "two lockfiles, delete the one you do not use".

### 4.13 The options it accepts

Four of these are refusals and two are equivalences, and the point of all six is that an option can be listed in `--help`
and wired to nothing. No automated case can tell "accepted" from "acted on" unless it asserts the effect, so this is where
an inert flag is caught.

**The two spellings of one request agree:**

```bash
node "$QAT" doctor /tmp/qat-manual --json > /tmp/via-switch.json
node "$QAT" doctor /tmp/qat-manual --format json > /tmp/via-format.json
diff <(jq -S 'del(.assessment, .summary)' /tmp/via-switch.json) \
     <(jq -S 'del(.assessment, .summary)' /tmp/via-format.json)
```

**Expect** no differences. Two spellings of one request must not be two code paths with two answers.

**Read for:** whether the two documents list the same checks in the same order. An `--format` branch that rendered a
different selection would show up here and nowhere else. (`assessment` and `summary` are excluded from the diff because
they carry timings; the outcome list is what must be identical.)

**An explicit format wins over the global switch:**

```bash
node "$QAT" doctor /tmp/qat-manual --json --format pretty | head -3
```

**Expect** the human summary — a labelled `project` line — not a JSON document. The more specific request wins. The
reverse would make `--format pretty --json` silently ignore the format, which is the kind of surprise that costs an
afternoon of reading the wrong output.

**An unknown format is a usage error, and produces no result:**

```bash
node "$QAT" doctor /tmp/qat-manual --format yaml ; echo "exit=$?"
```

**Expect** exit `2`, **empty standard output**, and a message on standard error naming `yaml` alongside the two formats
that would have worked. An empty result stream is the assertion: the command rejected the invocation, so it has nothing to
say on the stream a pipeline reads.

**An unknown category is refused by name, and a real one is offered:**

```bash
node "$QAT" doctor /tmp/qat-manual --category dependencies ; echo "exit=$?"
```

**Expect** exit `2`, empty standard output, `dependencies` quoted back, and at least one _real_ category in the list —
`runtime` is the shortest to check for. This is the counterpart of §4.1: there the help text is read, here the parser is.

**Options are refused before the directory is read:**

```bash
node "$QAT" doctor /nonexistent --format yaml ; echo "exit=$?"
```

**Expect** the message about `yaml`, and **not** a message about a directory. A bad flag must not send the reader to
investigate a path. If this says "is not a directory", validation has moved after resolution and the ordering the first
case relies on no longer holds either.

**A category selects work rather than hiding it:**

```bash
node "$QAT" doctor /tmp/qat-manual --category runtime --format json \
  | jq -r '.report.outcomes[] | "\(.status)\t\(.category)\t\(.check)"'
```

**Expect** every non-`skipped` line to say `runtime`, and every `skipped` line to name a check from another category. The
count of outcomes must equal the count with no `--category`, because nothing is omitted — a filtered check is _skipped_,
not dropped, and a report that hid what it did not look at could not be audited.

**`--strict` promotes advice to a status, and only under `--strict`:**

```bash
node "$QAT" doctor /tmp/qat-manual ; echo "relaxed: $?"
node "$QAT" doctor /tmp/qat-manual --strict ; echo "strict: $?"
```

with §4.12's advisory finding in place — a second lockfile is the quickest.

**Expect** `relaxed: 0` and `strict: 2`. Then remove the advisory and confirm both return to `0`.

**Read for:** whether the _report_ changes under `--strict`. It must not: strictness is a property of the run, not of a
finding — the same words, the same codes, the same severities, and only the exit status moves. A report that got louder
under `--strict` would be two reports, and a consumer would not know which one it had.

**Restore the scratch project:**

```bash
rm -f pnpm-lock.yaml bun.lockb
git -C /tmp/qat-manual status 2>/dev/null || ls -A /tmp/qat-manual
```

## 5. Platform checks

### Windows

| Check                                                                             | Why                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Run in `cmd.exe` with the default code page (check with `chcp`, often 850 or 437) | A tick, an em dash or an arrow renders as mojibake there. The output is ASCII by design, and this is how you confirm it stayed that way                                                                              |
| A project under `C:\Users\…\My Projects\demo`                                     | A path with a space is the oldest quoting bug there is, and it fails on Windows before it fails anywhere else                                                                                                        |
| `qat doctor` and `qat init` from a Git Bash shell as well as `cmd.exe`            | Two shells, two quoting rules, one argument — and `init` writes a file, so a mangled argument is a file in the wrong place                                                                                           |
| Redirect with `>` and confirm the file has no stray carriage returns              | Output written with `\r\n` in one place and `\n` in another produces a file that looks right and diffs badly                                                                                                         |
| Run §4.12 on this host and note which managers `where npm pnpm yarn` finds        | `PATHEXT` decides what runs here, and a `.cmd` shim cannot be spawned without a shell — so a declared version is compared only when the shim is not the thing found. Silence from `QAT-H015` is correct, not missing |
| Run §4.13 here as well                                                            | An `--format` refusal and a `--category` refusal are the two commands most likely to differ between shells, because both take a value                                                                                |
| Open the file `init` wrote in Notepad                                             | One field per line, two-space indentation, and a trailing newline. A JSON file written with `\n` opens correctly; one with mixed endings does not                                                                    |

### Linux

| Check                                               | Why                                                                                                                                             |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| A terminal narrower than 90 columns                 | The report is not wrapped by the tool, so the terminal wraps it. Confirm a wrapped line is still readable and still greppable                   |
| A project path containing a character outside ASCII | Confirms nothing breaks on a path the tool did not choose — and it is the realistic case for many users                                         |
| §4.12 on a host with pnpm installed as well as npm  | `PATH` order decides which binary a located tool is, and a host with both is the case where a `PATH`-only locator can be seen working correctly |
| §4.10 with `FORCE_COLOR=1` and with `NO_COLOR=1`    | These are the two inputs a CI run never exercises, and both are one environment variable away from being wrong                                  |

### macOS

Expected to work and not exercised in CI, so this is where a manual pass has the most to find. The one known platform
difference: a process started in `/var/folders/…` reports its working directory as `/private/var/folders/…`, so the `root`
line may differ from the path you typed when the directory came from the process rather than an argument.

## 6. Known behaviour that is not a defect

Read this before filing anything. Each of these is deliberate, and each has a reason recorded somewhere in `docs/`.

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
| A category name in `--help` that selects nothing                             | Not a defect in the report — it is a defect in the help text, and `qat doctor --category <that name>` refuses it. §4.1 exists for this                                                               |

## 7. Recording the result

A manual pass is evidence only if somebody else can read it. For each section, record:

```
4.6 blocked project — PASS on Windows 11 24H2, Node 24.4.0, Windows Terminal, code page 850.
PATH tools: npm 10.8.2 (pnpm absent).
Output:
  result     blocked
  QAT-V001 error
    A Cypress configuration was found at cypress/cypress.config.ts, where Cypress does not load it.
    at:  cypress/cypress.config.ts
    fix: Move it to the project root as cypress.config.ts.
Notes: the remediation worked as written; the report cleared.
```

```
4.4 initialisation — PASS on the same host.
Output:
  created    /tmp/qat-manual/qat.config.json
Second run:
  exists     /tmp/qat-manual/qat.config.json
Notes: sha256sum identical across the second run. reports/evidence named by doctor, results/ not created.
```

```
4.11 environments — PASS on the same host, all three wordings.
Output:
  env        staging (from defaultEnvironment)
  env        only (the only one declared)
  env        none selected; declare one, or set defaultEnvironment
Notes: the third reads as an instruction rather than a failure, which is right for a valid project.
The unusable-profile case produced no output block and no finding, as §6 records.
```

```
4.12 package manager — PASS on the same host, three of the nine conditions observable.
Output:
  result     ready-with-warnings
  QAT-H012 warning
    The project contains lockfiles for more than one package manager: package-lock.json, pnpm-lock.yaml (npm, pnpm).
    fix: Keep the lockfile that matches packageManager and delete the others, then commit. Do not run an install first…
Second run (bun declared): QAT-H011 warning, exit 0, named Bun as unsupported rather than unidentified.
Third run (no lockfile, no declaration): QAT-H002 warning, exit 0.
Notes: exit 0 in all three. package-lock.json sha256 unchanged before and after every run.
QAT-H014/H015/H016/H017 not observable on this host: no version was declared, no attribution exists for
node_modules, and removing it also blocks QAT-D005. The unit fixtures cover those rungs.
```

```
4.13 options — PASS on the same host, all six cases.
Output:
  --json and --format json      identical outcome lists (diff empty)
  --json --format pretty        human summary printed, not JSON
  --format yaml                 exit 2, stdout empty, "Unknown output format "yaml"." + "Valid formats: pretty, json"
  --category dependencies       exit 2, stdout empty, "Unknown category: dependencies." + eight real names
  /nonexistent --format yaml    complained about the format, not the directory
  --category runtime            skipped outcomes in other categories, non-skipped all runtime, total unchanged
  --strict                      relaxed: 0 → strict: 2 with the 4.12 advisory in place; report text identical
Notes: the four refusals produced byte-identical standard output (empty) and differ only on standard error.
```

A `PASS` with no output is a claim, not evidence — the same argument this whole tool makes about a green build.

Never paste a real customer path, a repository name you do not own, or a project directory from a machine that is not
yours. Fabricate the fixture instead; section 3.4 exists for exactly that.

## 8. Raising a defect

A manual finding is worth filing when it meets one of these:

- **The output says something untrue.** A remedy that does not work, a path that is not the one used, a status that
  disagrees with the exit code, a `created` line for a file that is not there.
- **The output says something unreadable.** Not "I would have phrased it differently" — a sentence you cannot act on, or a
  block you cannot scan.
- **A refusal names the wrong thing.** A profile refused for its `variables` map when the mistake was an empty profile, or
  a path refused without naming the field.
- **A platform renders it wrong.** Include the terminal, the code page, and a screenshot if the problem is visual.
- **A package-manager finding blames the wrong party.** "Not supported" for a project with no tool on `PATH`, "not
  identified" for a project that names Bun, "not installed" for a tree that exists. These four conditions are deliberately
  separate codes, and a message that confuses two of them is a defect even though the exit status is right.
- **An option is advertised but does nothing.** A flag in `--help` that never reaches the handler: a `--format` that is
  ignored, a `--strict` that never promotes, a `--category` list naming something the catalogue does not declare. Every
  exit status can be right and the flag still be inert, which is why this is filed as a defect rather than as a
  preference — §4.13 is the check for it.
- **It contradicts a document.** `docs/` is normative; a behavioural difference between it and the binary is a defect in
  whichever is newer.

A finding is worth _not_ filing when it is in section 6, or when it is a preference about wording with no effect on what a
reader would do next. Those belong in a discussion, and filing them as defects trains people to ignore defects.

## 9. Things that will bite

**A manual pass run against a stale build tests nothing.** `npm run build` before every pass; the binary is not the source
and nothing warns you when the two disagree. This matters more now that `init` writes a file: a stale binary writes a
configuration in the previous format, and every step after it reports something true about the wrong document. The same
trap applies to the profile shape — a binary from before environments became objects will reject a document that the
current one accepts, and the message will be about an unknown field.

**An install failure that leaves a working build.** `npm ci` runs `prepare` _after_ installing dependencies, so a failure
there exits non-zero with a tree that is entirely usable except for the git hooks. The trap works both ways: an
`npm error code 127` looks catastrophic and is not, and a successful `npm run build` afterwards looks like proof the
install succeeded when one step of it did not. Read the exit code and the last script name, not the presence of a working
binary.

**`engines` is a warning, not a gate.** Node 20 satisfies `npm ci` and produces a warning nobody reads, so a pass can run
on a runtime the project does not support and look green. Section 3.1 exists because that happened.

**The package-manager finding is a property of the host, not of the project.** The same checkout reports
`ready-with-warnings` on a machine with pnpm installed and `ready` on one without, and both are correct. Two consequences:
record the tools in §3.5, and never treat a difference between two machines as a defect until you have compared the two
`PATH`s. A "fix" that made the report independent of the machine would have to invent evidence, which is the one thing
this check refuses to do.

**A fabricated project can be too clean.** It has no workspace, no unusual directory names and no history — and, if you
forget §3.4's lockfile, no package-manager footprint either. That is why one pass against a real project matters: it is
the only check that sees the shapes the fixtures did not imagine.

**A rendering defect is invisible in a captured string.** The suite compares arrays of strings; you are comparing what a
terminal drew. If the output looks wrong but the assertions pass, the defect is real and belongs in the presenter — not in
the test.

**Doing 4.4 out of order makes 4.3 meaningless.** The report gained a third block, and it appears only when a
configuration resolves. If you run `init` first, the "nine lines" expectation in 4.3 will not be met and you will spend
ten minutes deciding whether the block is a defect. Delete `qat.config.json` and start again.

**An unusable configuration is invisible, so do not teach people to debug one with `doctor`.** A malformed or invalid
`qat.config.json` produces no finding and no output block, and the report stays green. That is a recorded gap, and until
it closes, a colleague who breaks a profile will look at a clean report and conclude the file is fine. Send them to the
file, or to `qat init`'s refusal message, not to `doctor`.

**The `env` line is not a selection.** It reports what the configuration names as the default, and nothing about the
command being run. Reading it as "this is what `qat run` will use" is the natural mistake — and it will be correct only
once a command exists that can choose differently.

**A flag can be listed in `--help` and wired to nothing.** The help table and the parser read the same declaration, but the
handler reads a third thing — the parsed options — and a name can be right in the first two and absent from the third.
Nothing in the automated suite distinguishes "accepted" from "acted on" unless a case asserts the _effect_: that the JSON
document changed shape under `--format json`, that the exit status moved under `--strict`, that the outcomes outside the
requested category are skipped rather than run. Treat every new flag as suspect until one of those assertions exists, and
until §4.13 has been run against it once.

**Section 6 grows.** Every entry is a deliberate decision somebody will be tempted to file again. When you add one, say
what the reason is and where it is recorded, or the next reader will assume it was an oversight and "fix" it.
