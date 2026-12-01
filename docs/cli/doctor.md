# `qat doctor`

Reports what QAT can see about a project: what it is, whether the framework is installed and where from, which configuration
QAT would use, where a run would write, and the result of every health check that applies.

It is a read-only command. It changes nothing in your project, installs nothing and never executes your tests — it answers
whether a run _could_ start, not starts one.

```
qat doctor [directory] [options]
```

---

## Usage

```bash
# Inspect the project in the current directory
qat doctor

# Inspect a project somewhere else
qat doctor ./packages/api

# Only the checks about the framework installation
qat doctor --category cypress-installation

# Machine-readable output, for CI
qat doctor --format json

# Fail on warnings as well as failures
qat doctor --strict
```

## Options

| Option                        | Meaning                                                                                                |
| ----------------------------- | ------------------------------------------------------------------------------------------------------ |
| `[directory]`                 | Project to inspect. Overrides `--cwd`, and defaults to the working directory                           |
| `-c, --category <name...>`    | Limit the run to one or more categories. Repeatable, and comma-separated values are accepted           |
| `--strict`                    | Treat warnings as blocking. The recommended setting in CI                                              |
| `-f, --format <pretty\|json>` | Output format. Overrides the global `--json` switch                                                    |
| `--no-color`                  | Disable colour. `NO_COLOR` is honoured as well, and colour is never used when output is not a terminal |

These also apply: `--cwd <directory>`, `--json`, `--log-level <level>`, `--debug`.

An unrecognised option value — an unknown category, an unknown format — is refused before anything is read:

```
$ qat doctor --category dependencies
error QAT-CLI-USAGE: Unknown category: dependencies.
  Valid categories: cypress-configuration, cypress-installation, environment-profiles, output-permissions,
  package-manager, project-structure, qat-configuration, runtime
```

## Categories

| Category                | What it checks                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------------- |
| `runtime`               | The Node.js version QAT is running on, and what your framework requires of it                  |
| `package-manager`       | Whether a package manager can be identified, and whether the one identified is usable          |
| `project-structure`     | Whether the directory is a test project at all, and whether its manifest can be read           |
| `cypress-installation`  | Whether Cypress is installed, and at a version this tool will drive                            |
| `cypress-configuration` | Whether there is exactly one readable Cypress configuration, and a spec location QAT can drive |
| `qat-configuration`     | Whether QAT's own configuration can be read, and whether it conforms to a supported schema     |
| `environment-profiles`  | Whether the environment a command selected exists, and whether its variables are present       |
| `output-permissions`    | Whether reports and evidence can be written where the configuration says they go               |

Selecting a category never means "look less carefully": the checks you did not ask for are reported as **skipped**, with the
reason. A report that hid what it did not look at could not be audited.

---

## Reading the output

The summary comes first, one labelled line per fact:

```
project       demo
root          /home/you/projects/demo
package       present
framework     cypress 13.15.0 (project install)
declared      devDependencies (^13.15.0)
config        cypress.config.ts
detection     detected
compatibility consistent
result        ready
checks        15 checks · 12 passed · 1 warning · 2 skipped
reports       /home/you/projects/demo/reports
evidence      /home/you/projects/demo/evidence
env           none selected
```

| Label                        | Meaning                                                                                         |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `project`, `root`            | The project's name and the absolute directory inspected                                         |
| `package`                    | Whether a package manifest is present and readable                                              |
| `framework`, `declared`      | The installed framework release, where it came from, and how the project declares it            |
| `config`                     | The Cypress configuration file QAT would load                                                   |
| `detection`, `compatibility` | Whether the directory is a Cypress project, and whether what was found is consistent            |
| `result`                     | `ready`, `ready-with-warnings` or `blocked` — the verdict on the project as a whole             |
| `checks`                     | Totals across the health checks, including the ones that were skipped                           |
| `reports`, `evidence`        | Where a run would write. Absolute and inside the project. **These directories are not created** |
| `env`                        | The environment profile selected, and where the selection came from                             |

A line is absent when there is nothing true to print. A project with no QAT configuration has no `reports` or `evidence` line,
because it has no output location — and inventing one would tell you your reports are going somewhere they are not.

### Findings

Each condition found is printed with the code it is known by, the file it concerns, and what to do about it:

```
QAT-D002 error
  No Cypress configuration file was found.
  Create cypress.config.ts (or cypress.config.js) for Cypress.

QAT-V001 error
  A Cypress configuration exists in a directory Cypress does not read.
  at:  cypress/cypress.config.ts
  fix: Move it to the project root as cypress.config.ts.
```

The code prefix tells you which layer raised it:

| Prefix  | Answers                                     |
| ------- | ------------------------------------------- |
| `QAT-D` | What was found wrong with the project       |
| `QAT-V` | Whether that stops an operation             |
| `QAT-C` | What is wrong with a configuration document |
| `QAT-H` | What is wrong with this machine or this run |

### Statuses and severities are different things

A check's **status** is what happened: `passed`, `warned`, `failed`, `skipped`. A **severity** is how bad the condition is:
`error`, `warning`, `information`. A warning can be worth acting on and still not stop a run; a failure always stops one.

A **skipped** check prints its identifier and a sentence saying what stopped it — never a code, because there is no finding:

```
qat.configuration-valid    skipped
  It requires QAT configuration, which was not located.
```

---

## Exit codes

| Code  | Meaning for `doctor`                                            |
| ----- | --------------------------------------------------------------- |
| `0`   | Nothing blocked: the project is usable as it stands             |
| `1`   | Never returned. Reserved for a test suite that ran and failed   |
| `2`   | Something blocks the run, or an option or directory is unusable |
| `3`   | The machine could not support the run                           |
| `4`   | A defect in QAT                                                 |
| `130` | Interrupted                                                     |

`1` is the one worth knowing about. A CI job distinguishes "the change under test is faulty" from "the tool or the environment
is faulty" by this number alone, and a health check never means the first.

In CI, `--strict` promotes warnings to code `2`:

```yaml
- run: npx qat doctor --strict
- run: npx qat doctor --format json > doctor.json
```

## Machine-readable output

`--format json` (or the global `--json`) writes one document to standard output — no banner, no progress line, nothing else.
Errors and commentary go to standard error, so a pipeline receives only the document.

```json
{
  "assessment": { "diagnosis": { "...": "..." }, "gates": { "...": "..." } },
  "report": {
    "outcomes": [
      { "check": "runtime.node-version", "status": "passed", "…": "…" }
    ]
  },
  "summary": {
    "total": 15,
    "byStatus": { "passed": 12, "warned": 1, "failed": 0, "skipped": 2 },
    "blocking": 0
  }
}
```

Two properties a consumer can rely on:

- **the totals reconcile** — `summary.total` equals the number of outcomes, and `byStatus` sums to it;
- **one outcome per check** — a check that did not run is present as `skipped`, with its reason, rather than missing.

```bash
qat doctor --format json | jq '.summary.byStatus'
qat doctor --format json | jq -e '.summary.blocking == 0'
```

---

## What it will not do

- **It does not change your project.** Files are not rewritten, settings are not repaired, and nothing is installed.
- **It does not create the output directories** it names. Those appear when a run first has something to write into them.
- **It does not execute your tests.** It reports whether a run could start.
- **It does not reproduce your configuration.** Secrets are never read into the report; you will see that an environment was
  selected and which one, not the values in it.

Interrupting it with Ctrl-C asks the run to stop at the next check boundary and still prints what it established. A second
Ctrl-C terminates immediately.

---

## Common findings

| Code       | What it means                                                          | First thing to try                                                                         |
| ---------- | ---------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `QAT-D001` | The directory is not recognisable as a Cypress project                 | Run the command in the directory containing your tests, or add Cypress and a configuration |
| `QAT-D002` | No Cypress configuration file was found                                | Create `cypress.config.ts` (or `cypress.config.js`)                                        |
| `QAT-D004` | The configuration is in the pre-v10 format                             | Move the settings into `cypress.config.ts`                                                 |
| `QAT-V001` | A configuration exists where Cypress does not read it                  | Move it to the project root                                                                |
| `QAT-H001` | The Node.js version is outside the range QAT supports                  | Install a supported release: `nvm install 20 && nvm use 20`                                |
| `QAT-H002` | No package manager could be identified                                 | Declare one in `packageManager`, or commit a lockfile                                      |
| `QAT-H013` | The package manager is supported but its executable is not on `PATH`   | `corepack enable`, or install the tool                                                     |
| `QAT-H018` | No Cypress configuration file exists                                   | Create one at the project root                                                             |
| `QAT-H028` | The configuration is invalid, and a supported mechanism proved it      | Fix the line it reports, then re-run                                                       |
| `QAT-H033` | The configuration's schema version is not one this release understands | Either upgrade QAT or edit the declared version                                            |
| `QAT-H044` | A variable the selected profile requires is not set                    | Export it, or set it in your CI secret store. QAT never reads the value                    |

Run `qat explain <code>` for the full explanation and remediation of any code.

---

## See also

- [`docs/architecture/doctor-checks.md`](../architecture/doctor-checks.md) — what each check evaluates
- [`docs/architecture/runtime-compatibility.md`](../architecture/runtime-compatibility.md) — the supported runtime policy
