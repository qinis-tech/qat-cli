<!--
GENERATED FILE. Do not edit by hand — `npm run adr:index` overwrites it, and
`npm run verify` fails if it is out of date.

Why an index at all: a directory of numbered files is browsable but not scannable.
The index answers "what has been decided, and is it still in force?" in one screen,
which is the question people actually arrive with.
-->

# Architecture Decision Records

A record of the architecturally significant decisions made on QAT. Each record
states the forces at play, the choice made, and what it cost. Records are
immutable once accepted: a reversal is a new record that supersedes the old one,
so the reasoning behind a change stays visible.

Newest first.

| # | Title | Status | Date |
| --- | --- | --- | --- |
| [ADR-0048](0048-build-cypress-arguments-as-annotated-tokens-instead-of-a-com.md) | Build Cypress arguments as annotated tokens instead of a command string | Accepted | 2026-12-03 |
| [ADR-0047](0047-launch-the-cypress-cli-through-the-running-node-js-runtime-i.md) | Launch the Cypress CLI through the running Node.js runtime instead of the platform shim | Accepted | 2026-12-03 |
| [ADR-0046](0046-resolve-cypress-through-a-bounded-symlink-aware-walk-of-the.md) | Resolve Cypress through a bounded, symlink-aware walk of the project's own module directories | Accepted | 2026-12-03 |
| [ADR-0045](0045-keep-the-cypress-adapter-a-pure-interpreter-with-a-single-i.md) | Keep the Cypress adapter a pure interpreter with a single I/O seam | Accepted | 2026-12-03 |
| [ADR-0044](0044-derive-the-execution-status-from-observed-process-facts-inst.md) | Derive the execution status from observed process facts instead of trusting a reported verdict | Accepted | 2026-12-03 |
| [ADR-0043](0043-model-the-execution-request-as-a-validated-immutable-value-r.md) | Model the execution request as a validated, immutable value resolved before the process starts | Accepted | 2026-12-03 |
| [ADR-0042](0042-treat-the-doctor-command-as-a-translator.md) | Treat the doctor command as a translator | Accepted | 2026-12-01 |
| [ADR-0041](0041-run-checks-sequentially-under-a-shared-deadline-and-convert.md) | Convert every check failure into a result | Proposed | 2026-12-01 |
| [ADR-0040](0040-model-diagnostic-outcome-as-three-orthogonal-axes-and-enforc.md) | Model diagnostic outcome as three orthogonal axes and enforce it at construction | Accepted | 2026-11-30 |
| [ADR-0039](0039-prove-write-access-with-one-exclusive-self-deleting-probe-fi.md) | Prove write access with one exclusive, self-deleting probe file | Accepted | 2026-11-28 |
| [ADR-0038](0038-select-one-environment-by-declared-precedence-and-report-why.md) | Select one environment by declared precedence and report why | Accepted | 2026-11-28 |
| [ADR-0037](0037-project-the-configuration-pipeline-into-a-non-throwing-inspe.md) | Project the configuration pipeline into a non-throwing inspection result | Accepted | 2026-11-27 |
| [ADR-0036](0036-inspect-the-cypress-configuration-as-data-and-never-import-i.md) | Inspect the Cypress configuration as data and never import it | Accepted | 2026-11-26 |
| [ADR-0035](0035-verify-the-cypress-binary-by-inspecting-its-cache-before-inv.md) | Bound the binary check's execution surface to `cypress verify` | Accepted | 2026-11-26 |
| [ADR-0034](0034-detect-the-package-manager-from-declared-metadata-and-lockfi.md) | Detect the package manager from declared metadata and lockfiles, never by executing it | Accepted | — |
| [ADR-0033](0033-derive-the-supported-node-js-range-from-the-package-engine-d.md) | Derive the supported Node.js range from the package engine declaration | Accepted | 2026-11-25 |
| [ADR-0032](0032-skip-a-check-whose-precondition-failed-rather-than-reporting.md) | Skip a check whose precondition failed rather than reporting it | Accepted | 2026-11-24 |
| [ADR-0031](0031-resolve-one-approved-override-instead-of-merging-configurati.md) | Resolve one approved override instead of merging configuration | Accepted | 2026-11-24 |
| [ADR-0030](0030-model-an-environment-as-a-typed-profile-rather-than-a-map-of.md) | Model an environment as a typed profile rather than a map of variables | Proposed | 2026-11-24 |
| [ADR-0029](0029-require-declared-intent-for-a-destructive-configuration-writ.md) | Require declared intent for a destructive configuration write | Proposed | 2026-11-24 |
| [ADR-0028](0028-create-a-new-configuration-exclusively-rather-than-by-renami.md) | Create a new configuration exclusively rather than by renaming over the target | Proposed | 2026-11-24 |
| [ADR-0027](0027-apply-defaults-only-to-omitted-fields-and-resolve-paths-agai.md) | Apply defaults only to omitted fields and resolve paths against the project root | Proposed | 2026-11-24 |
| [ADR-0026](0026-stop-at-an-unsupported-version-rather-than-listing-field-err.md) | Stop at an unsupported version rather than listing field errors | Accepted | 2026-11-25 |
| [ADR-0025](0025-never-fall-back-to-defaults-for-a-configuration-file-that-ex.md) | Never fall back to defaults for a configuration file that exists | Accepted | 2026-11-24 |
| [ADR-0024](0024-treat-a-missing-configuration-as-a-result-rather-than-a-fail.md) | Treat a missing configuration as a result rather than a failure | Accepted | 2026-11-24 |
| [ADR-0023](0023-read-configuration-from-one-file-at-the-project-root.md) | Read configuration from one file at the project root | Accepted | 2026-11-24 |
| [ADR-0022](0022-reject-unknown-configuration-fields.md) | Reject unknown configuration fields | Accepted | 2026-11-24 |
| [ADR-0021](0021-decide-a-reporting-command-s-exit-status-from-the-assessment.md) | Decide a reporting command's exit status from the assessment | Accepted | 2026-11-23 |
| [ADR-0020](0020-gate-each-operation-on-its-own-rules.md) | Gate each operation on its own rules | Accepted | 2026-11-22 |
| [ADR-0019](0019-register-diagnostics-in-a-catalogue.md) | Register diagnostics in a catalogue | Accepted | 2026-11-21 |
| [ADR-0018](0018-separate-detection-from-validation.md) | Separate detection from validation | Accepted | 2026-11-21 |
| [ADR-0017](0017-record-dependency-declaration-separately-from-installation.md) | Record dependency declaration separately from installation | Accepted | 2026-11-21 |
| [ADR-0016](0016-prefer-the-positional-directory-over-the-working-directory-o.md) | Prefer the positional directory over the working-directory option | Accepted | 2026-11-21 |
| [ADR-0015](0015-send-every-message-to-standard-error-and-only-results-to-sta.md) | Reserve standard output for command results | Accepted | 2026-11-21 |
| [ADR-0014](0014-resolve-the-version-by-walking-up-to-the-nearest-package-man.md) | Resolve the version by walking up to the nearest package manifest | Accepted | 2026-11-21 |
| [ADR-0013](0013-register-a-command-only-when-its-capability-exists.md) | Register a command only when its capability exists | Accepted | 2026-11-21 |
| [ADR-0012](0012-register-commands-as-data-rather-than-as-commander-calls-in.md) | Register commands as data rather than as Commander calls in the entry point | Accepted | 2026-11-21 |
| [ADR-0011](0011-separate-dependency-assembly-from-the-cli-entry-point.md) | Separate dependency assembly from the CLI entry point | Accepted | 2026-11-21 |
| [ADR-0010](0010-store-execution-metadata-in-a-local-sqlite-database.md) | Store execution metadata in a local SQLite database | Accepted | 2026-11-21 |
| [ADR-0009](0009-prefer-environment-variables-over-configuration-file-values.md) | Prefer environment variables over configuration file values | Accepted | 2026-11-21 |
| [ADR-0008](0008-do-not-evaluate-the-framework-configuration-during-discovery.md) | Do not evaluate the framework configuration during discovery | Accepted | 2026-11-21 |
| [ADR-0007](0007-treat-a-non-zero-exit-code-as-a-result-not-an-error.md) | Treat a non-zero exit code as a result, not an error | Accepted | 2026-11-21 |
| [ADR-0006](0006-write-files-through-a-temporary-file-and-rename.md) | Write files through a temporary file and rename | Accepted | 2026-11-21 |
| [ADR-0005](0005-separate-diagnostic-logs-from-user-facing-output.md) | Separate diagnostic logs from user-facing output | Accepted | 2026-11-21 |
| [ADR-0004](0004-derive-exit-codes-from-error-category-rather-than-from-the-c.md) | Derive exit codes from error category rather than from the call site | Accepted | 2026-11-21 |
| [ADR-0003](0003-test-an-os-matrix-with-a-single-node-version.md) | Test an OS matrix with a single Node version | Accepted | 2026-11-21 |
| [ADR-0002](0002-verify-every-change-in-continuous-integration.md) | Verify every change in continuous integration | Accepted | 2026-11-21 |
| [ADR-0001](0001-record-architecture-decisions.md) | Record architecture decisions | Accepted | 2026-11-21 |

## Status legend

| Status | Meaning |
| --- | --- |
| **Proposed** | Written, not yet agreed |
| **Accepted** | In force |
| **Deprecated** | No longer relevant; nothing replaced it |
| **Superseded** | Replaced; the replacement is linked from the status cell |

## Creating a record

```bash
npm run adr:new -- "Short noun phrase naming the decision"
```

That allocates the next number, copies `template.md`, and regenerates this index.

## What counts as architecturally significant

A decision qualifies when reversing it later would be expensive, or when it
constrains how everyone else works. In practice, for this project:

- Anything that changes the **exit-code contract** or the **result schema**
- Anything that changes a **command name, flag or configuration key**
- Any new **abstraction or dependency boundary**, including a new adapter contract
- Any **toolchain** choice with an escape cost — language, compiler, test runner,
  package manager, runtime version
- Any **distribution or licensing** decision
- Any decision you have already had to explain twice

If it would take one paragraph to reverse, it is probably not significant, and a
comment in the code is the right place for it.
