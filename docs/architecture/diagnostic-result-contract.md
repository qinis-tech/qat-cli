# Diagnostic result contract

Every doctor check returns a value conforming to one interface, and every consumer of a doctor run —
terminal output, JSON output, exit-code policy, strict mode, persisted history — reads that interface
and nothing else. This document is the specification for it: what the fields mean, which combinations
are legal, how the contract evolves, and where each rule is enforced.

Normative source: `src/diagnostics/model/contracts.ts`. Everything below describes that file; where the
two disagree, the file wins and this page is a bug.

Related documents:

- `docs/architecture/diagnostics.md` — how checks are registered, run and rendered
- `docs/architecture/doctor-checks.md` — the catalogue of checks and their severities
- `docs/architecture/adr/0040-model-diagnostic-outcome-as-three-orthogonal-axes-and-enforce-it-at-construction.md`

## Who produces and who consumes

| Role        | Module                                             | Responsibility                                                                              |
| ----------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| Producer    | `src/diagnostics/checks/rules/**`                  | Decides a verdict from evidence it was given; never reads a filesystem, a clock or a stream |
| Constructor | `src/diagnostics/model/factories.ts`               | The **only** way a result is created. Applies the invariants                                |
| Aggregator  | `src/diagnostics/model/summarise.ts`               | Counts results, decides the run verdict, orders results                                     |
| Validator   | `src/diagnostics/model/validate.ts`                | Accepts or rejects results that came from outside — JSON, storage, another QAT version      |
| Serialiser  | `src/diagnostics/model/serialise.ts`               | Emits deterministic, redacted, ordered JSON                                                 |
| Consumers   | `src/cli/output/**`, exit-code policy, persistence | Read fields; never re-derive them                                                           |

Two rules follow from that table and are enforced by review:

1. **A consumer never recomputes a value the model already decided.** If the exit code needs a boolean,
   it reads `blocking`; it does not compare `status` and `severity` to work one out.
2. **A rule never builds a result by hand.** The factories are the only constructor, and the invariant
   checks live there.

## The three axes

A finding carries three independent properties. Keeping them independent is the reason this contract
exists; collapsing them into one "level" field is the mistake it is designed to prevent.

| Axis       | Values                                  | Answers                                      | Decided by                           |
| ---------- | --------------------------------------- | -------------------------------------------- | ------------------------------------ |
| `status`   | `PASS` `WARN` `FAIL` `SKIP` `ERROR`     | What happened when the check looked          | The check                            |
| `severity` | `CRITICAL` `HIGH` `MEDIUM` `LOW` `INFO` | How bad it is if nobody acts                 | The catalogue                        |
| `blocking` | `true` / `false`                        | Does this finding stop the current operation | The policy that produced the finding |

A `WARN` with `MEDIUM` severity and a `FAIL` with `CRITICAL` severity are both expressible, and neither
can be inferred from the other two axes.

### Statuses

| Status  | Meaning                                                        | Never used for            |
| ------- | -------------------------------------------------------------- | ------------------------- |
| `PASS`  | The check ran and the condition holds                          | "We could not check"      |
| `WARN`  | The check ran, found a problem, and the operation may continue | Anything not observed     |
| `FAIL`  | The check ran and found a problem that stops the operation     | A check that crashed      |
| `SKIP`  | The check did not run, and says why                            | A clean or healthy result |
| `ERROR` | The check itself failed                                        | A project condition       |

`FAIL` and `ERROR` are different on purpose. `FAIL` says _your project needs attention_. `ERROR` says
_the doctor is broken, and the absence of a finding for this check is not evidence of health_. Merging
them makes a crashed check indistinguishable from a passing one — the single most misleading thing a
diagnostic tool can do.

### Severities

| Severity   | Use                                                                                |
| ---------- | ---------------------------------------------------------------------------------- |
| `CRITICAL` | The project cannot run, and nothing else in the report matters until this is fixed |
| `HIGH`     | A required capability is missing or provably wrong                                 |
| `MEDIUM`   | A real problem that does not stop the operation                                    |
| `LOW`      | Worth knowing; unlikely to cause a failure                                         |
| `INFO`     | An observation with no action attached                                             |

Severity is declared once per check in the catalogue. A rule may return a _different_ verdict (an
advisory failure rather than a blocking one), but it may not invent a severity.

The terminal groups findings by a projection of severity, not by a second scale:

```
CRITICAL, HIGH  → "error"
MEDIUM, LOW     → "warning"
INFO            → "information"
```

### Blocking, and why strict mode lives at the report level

Per-finding `blocking` answers "does this finding stop the operation". The run verdict answers "did the
run fail", and the two differ when the caller opts into strict mode:

```
blocked   any result with blocking === true
          OR any WARN while strict mode is on
warnings  findings exist, none of them block
healthy   nothing failed, warned or errored; skips and passes are healthy
```

Strict mode is a parameter of the verdict, not a flag on a finding. A CI job may decide that warnings are
unacceptable without redefining what a check meant, and recording that decision in one place is what
stops "blocking" from meaning two different things in two different code paths.

## The result

```jsonc
{
  "checkId": "DEP-002", // stable, catalogue-issued, never renumbered
  "checkName": "Supported Node.js version",
  "category": "runtime", // runtime | dependencies | configuration |
  // environment | filesystem | network | ci

  "status": "FAIL",
  "severity": "CRITICAL",
  "blocking": true,

  "message": "Node.js v18.19.0 is outside the supported range >=20.11.0 <21.",
  "explanation": "Node.js 18.19.0 is older than the lowest version QAT supports.",
  "evidence": {
    "detected": "v18.19.0",
    "expected": ">=20.11.0 <21",
    "requirementOrigin": "package.json#engines.node",
  },
  "remediation": {
    "summary": "Install a supported Node.js release.",
    "steps": ["nvm install 20", "nvm use 20"],
    "command": "nvm install 20",
    "documentation": "docs/architecture/runtime-compatibility.md",
  },

  "durationMs": 2,
  "executedAt": "2025-01-14T09:22:41.117Z",
  "schemaVersion": 1,

  "metadata": { "errorCode": "QAT-DIAG-UNEXPECTED" },
}
```

### Field rules

| Field                            | Required               | Rule                                                                                                                                                     |
| -------------------------------- | ---------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `checkId`                        | always                 | Matches `^[A-Z]{2,8}-\d{3}(-[A-Z]+)?$`. Unique within a report. Never renumbered — it appears in documentation, `qat explain` lookups and stored history |
| `checkName`                      | always                 | Non-empty; used as a report heading                                                                                                                      |
| `category`                       | always                 | One of the seven categories; drives filtering                                                                                                            |
| `status`, `severity`, `blocking` | always                 | Closed sets, independent                                                                                                                                 |
| `message`                        | always                 | One line, ≤ 500 characters. Newlines are collapsed                                                                                                       |
| `explanation`                    | on `FAIL`, `ERROR`*    | Fuller reasoning; required when there is no evidence                                                                                                     |
| `evidence`                       | on `FAIL`*             | The observed basis. JSON values only                                                                                                                     |
| `remediation`                    | on non-blocking `FAIL` | Structured: summary, optional steps, command, documentation                                                                                              |
| `skip`                           | iff `SKIP`             | A discriminated reason; see below                                                                                                                        |
| `durationMs`                     | always                 | Non-negative integer (fractions from `performance.now()` are rounded)                                                                                    |
| `executedAt`                     | always                 | ISO 8601 instant, canonicalised to UTC                                                                                                                   |
| `schemaVersion`                  | always                 | Contract version the result was produced under                                                                                                           |
| `metadata`                       | optional               | JSON primitives only, ≤ 32 entries                                                                                                                       |

\* `FAIL` requires `evidence` **or** `explanation`: a failure may not omit the basis of its claim.

### Skip reasons

A skip always names why it did not run. "Skipped" with no reason is indistinguishable from "we never
implemented this", and it is the status most capable of hiding a real problem.

| `kind`                | Carries                 | Meaning                                                                   |
| --------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `prerequisite-failed` | `prerequisite: CheckId` | Another check did not pass, and this one cannot be answered until it does |
| `not-applicable`      | `reason`                | This check does not apply to this project's shape                         |
| `unable-to-evaluate`  | `reason`                | The check ran but could not establish anything — never a pass             |
| `filtered`            | `by`                    | Excluded by a category or ID filter                                       |
| `disabled`            | `by`                    | Turned off by policy or configuration                                     |

Exactly one shape is emitted per kind: a `filtered` skip carries `by` and no `reason` key at all, rather
than the same shape with the unused fields nulled.

## Invariants

Eight rules hold for every result. They are enforced **at construction**, so an invalid result cannot
exist in the process.

| #   | Invariant                                                | Why                                  |
| --- | -------------------------------------------------------- | ------------------------------------ |
| I1  | `checkId` matches the catalogue pattern                  | Stable identity                      |
| I2  | `status === "SKIP"` ⟺ `skip` present                     | A skip always explains itself        |
| I3  | `status === "FAIL"` ⟹ `evidence` or `explanation`        | A failure shows its working          |
| I4  | `status === "ERROR"` ⟹ `metadata.errorCode` present      | Errors group together across reports |
| I5  | `status` in `PASS`, `SKIP` ⟹ `blocking === false`        | Nothing that found no problem blocks |
| I6  | `durationMs` is a finite, non-negative integer           | No `NaN` or `Infinity` in a sum      |
| I7  | `executedAt` is a valid ISO 8601 instant                 | Ordering and storage                 |
| I8  | `status` and `severity` are members of their closed sets | No unsupported value can be returned |

A violation throws at the construction site. That is deliberate: it can only be a defect in QAT's own
code, and a stack pointing at the rule that produced it is more useful than a malformed finding rendered
to a user.

Data arriving from outside — JSON on disk, a queue, a stored report — is **validated**, not thrown on.
`validateResult` and `validateReport` return a `ValidationResult` with a deterministically ordered issue
list, and never throw.

## Evidence and metadata

Evidence is what the check observed: version strings, project-relative paths, boolean capability flags.

- **JSON values only.** No class instances, `Date`, `Buffer`, functions or symbols. A value that cannot
  round-trip through `JSON.stringify` is dropped rather than coerced, because coercion hides the producer
  bug that put it there.
- **Bounded.** Four levels deep, fifty array items, 2 000 characters per string, 64 keys.
- **Sanitised on the way in and again on the way out.** A key whose _name_ implies a credential
  (`token`, `apiKey`, `authorization`, …) is dropped without its value being read. Every surviving string
  is scanned for credential-shaped text — URL credentials, bearer tokens, JWTs, PEM blocks, `name=value`
  assignments — and replaced with the censor token.
- **No absolute paths.** Paths are project-relative, so a shared report does not name a home directory.

This layer is a safety net, not a guarantee. The primary defence is upstream: evidence should not
contain secrets in the first place, and the logging layer's path-based redaction is what protects log
output.

`metadata` is a small, primitive, sanitised bag for grouping — `{ "errorCode": "QAT-DIAG-UNEXPECTED" }`.
Nested structure belongs in `evidence`.

## The report

```jsonc
{
  "schemaVersion": 1,
  "sessionId": "01J8Z4Q9K2",
  "qatVersion": "0.4.0",
  "startedAt": "2025-01-14T09:22:41.000Z",
  "finishedAt": "2025-01-14T09:22:42.000Z",
  "durationMs": 1000,
  "results": [/* ordered by category, then checkId */],
  "summary": {
    "total": 14,
    "byStatus": { "PASS": 9, "WARN": 1, "FAIL": 2, "SKIP": 2, "ERROR": 0 },
    "bySeverity": {
      "CRITICAL": 1,
      "HIGH": 1,
      "MEDIUM": 1,
      "LOW": 0,
      "INFO": 11,
    },
    "blocking": 2,
  },
  "outcome": "blocked",
}
```

Rules:

- **The summary is derived, never accumulated.** It comes from one call to `summarise(results)`, so the
  totals cannot disagree with the findings they describe. `validateReport` recomputes it and reports a
  `summary-mismatch` when a stored report has drifted.
- **Ordering is part of the contract.** Results are ordered by `category`, then `checkId`. Concurrent
  checks must not make the output depend on which promise settled first.
- **An empty `results` array is valid and healthy.** A category filter that matched nothing is a
  legitimate run.
- **`checkId` is unique within a report.** A rule that needs to report two conditions uses two IDs.

## Schema versioning

`schemaVersion` is an integer, currently `1`.

| Change                                  | Version impact                                                 |
| --------------------------------------- | -------------------------------------------------------------- |
| Adding an optional field                | Same major; consumers need no change                           |
| Adding a member to a closed set         | Minor, and consumers must treat unknown members as `invariant` |
| Renaming, removing or re-typing a field | New major version, shipped with a migration note               |

A consumer must **reject** a report whose `schemaVersion` is newer than it understands rather than
interpreting it partially — a half-read report is worse than a refused one. `validateReport` reports this
as `unsupported-version`.

## Determinism

Two runs against an unchanged project produce byte-identical JSON. Three properties make that true:

1. **Explicit projection.** Fields are written out in a fixed order; no spread of a caller's object, so
   insertion order and stray properties cannot reach the document.
2. **Contracted ordering.** Results are sorted by category then `checkId`; evidence and metadata keys are
   sorted alphabetically.
3. **Canonical values.** Timestamps are normalised to UTC with milliseconds; durations are whole
   milliseconds; messages are single-line.

This is what makes snapshot tests, report diffs and stored history meaningful. A change that breaks it is
a breaking change, even if every field is still correct.

## Validation issue codes

`validateResult` and `validateReport` return issues with a `path` into the value and one of these codes:

| Code                  | Meaning                                                  |
| --------------------- | -------------------------------------------------------- |
| `required`            | A mandatory field is absent                              |
| `type`                | Wrong JSON type                                          |
| `enum`                | Value outside a closed set                               |
| `range`               | Numeric constraint violated                              |
| `format`              | Identifier pattern or timestamp shape                    |
| `invariant`           | Individually valid, mutually contradictory               |
| `unsupported-version` | `schemaVersion` newer than this build understands        |
| `duplicate-check-id`  | Two results claim one identity                           |
| `summary-mismatch`    | Totals disagree with the results                         |
| `ordering`            | Results are not in the contracted order                  |
| `truncated`           | The list hit its cap (100 issues)                        |
| `internal`            | Validation itself failed; the value was **not** accepted |

Issues are sorted by path then code, so two runs of the same validation are comparable. The list is
capped, and the cap is reported rather than silent.

## What this contract deliberately does not do

| Not done                                                     | Reason                                                                                            |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------- |
| Decide whether a project is healthy                          | That is the run verdict, computed from the summary                                                |
| Render text                                                  | `src/cli/output/**` renders; the model supplies structure                                         |
| Read a clock inside a factory beyond defaulting `executedAt` | Time is passed in, so a test can pin it                                                           |
| Sanitise by path                                             | Path-based redaction belongs to the logging layer; this layer sanitises by key and by value shape |
| Accept a result with an unknown field                        | A typo and a version skew must both fail loudly                                                   |
| Let a rule choose an exit code                               | Exit codes map from the report verdict, in one place                                              |

## Requirements for a new check

A new rule is complete when:

1. It has a catalogue entry: purpose, procedure, required evidence groups, declared severity, and at
   least one scenario identifier prefixed by its own `checkId`.
2. Every terminal path goes through a factory — no hand-built result objects.
3. A `SKIP` names its reason; a `FAIL` carries evidence or an explanation; an `ERROR` carries an
   `errorCode`.
4. Its evidence contains no values it does not need, no absolute paths and no credentials.
5. Its results pass `validateResult`, asserted by a contract test that iterates the registered checks.
6. Its severity is declared in the catalogue and never chosen at the point of failure.
