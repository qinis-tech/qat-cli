# Execution request contract

One validated, fully resolved, immutable value describing a single framework run.

Everything upstream — command parsing, project configuration, environment selection — feeds it. Everything downstream —
argv materialisation, process lifecycle, result normalisation, persistence — consumes it. Nothing in between re-reads
configuration, inspects `process.env` or consults a clock, because after this point those questions have already been
answered and the answers are in the value.

Related: [ADR-0043](./adr/0043-model-the-execution-request-as-a-validated-immutable-value-r.md) (the decision),
[`configuration-precedence.md`](configuration-precedence.md) (the layer order it consumes),
[`diagnostic-result-contract.md`](diagnostic-result-contract.md) (the sibling contract for the other half of the tool).

---

## Why one value

A run needs a dozen independent inputs. If the process adapter collects them itself, each arrives at a different moment,
from a different source, with a different default — and two layers can end up disagreeing about the same fact.

The concrete failures this shape prevents, each of which has been observed in tools of this kind:

| Failure                    | What it looks like                                                                          | What prevents it                                               |
| -------------------------- | ------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| Two defaults               | The adapter runs headless; the report says headed                                           | Defaults live in one table and are applied once                |
| Silent override            | `--browser=chrome` passed _and_ `browser: 'firefox'` configured; the run uses whichever won | Each flag has exactly one owner; the raw flag is refused       |
| Unreproducible re-run      | A spec list nobody can reconstruct because it was merged from two sources                   | Lists are replaced, never merged; the winner is recorded       |
| Secret in a log            | A profile value ends up in a `JSON.stringify(request)` in a debug line                      | The request is not the shape that gets logged; a projection is |
| "It worked in my terminal" | A relative path resolved against a `cwd` that changed                                       | Paths are absolute at this boundary, resolved once             |

---

## Where it sits

```
ExecutionRequestInput        (loose: what the CLI, configuration and environment layers have)
        │
        ├─ resolve ──────► ExecutionRequestCandidate   (every default applied, nothing judged)
        │
        ├─ validate ─────► ExecutionRequestIssue[]     (a refusal is a value, never an exception)
        │
        └─ seal ─────────► CypressExecutionRequest     (branded fields, deep-frozen)
                                  │
                                  └─ hand-off ───────► ExecutionRequest   (the shared, framework-agnostic shape)
```

| Stage       | File                                    | Responsibility                                                  |
| ----------- | --------------------------------------- | --------------------------------------------------------------- |
| Shape       | `src/execution/domain/contracts.ts`     | Types, issue codes, the metadata projection shape. No logic     |
| Policy      | `src/execution/domain/policy.ts`        | Approved flags, reserved flags and their owners, numeric limits |
| Defaults    | `src/execution/domain/defaults.ts`      | The one documented defaults table, plus the coverage assertion  |
| Sealing     | `src/execution/domain/request.ts`       | Freeze, project to metadata, hand off to the shared domain      |
| Resolution  | `src/execution/application/resolve.ts`  | Precedence, argument pairing                                    |
| Schema      | `src/execution/application/validate.ts` | One rule per concern, all of them run                           |
| Entry point | `src/execution/application/build.ts`    | The four stages, in order, and nothing else                     |

The public surface is `src/execution/index.ts`. Stage functions are exported for tests to reach directly; the module
barrel deliberately does not publish them, so no caller can resolve without validating.

---

## The request

Field names and types are in `CypressExecutionRequest`. The parts worth explaining:

- **`executionId`** is supplied by the caller, not generated here. The identifier that appears in logs, artefact paths and
  stored rows is decided in one place and can be correlated before the run starts.
- **`environment`** is an _identifier_, and **`resolvedEnvironment`** is what that identifier resolves to — target,
  variables, secrets, and which layer supplied the target. They are separate because naming a run and resolving its
  target are different acts: a caller can log "starting run 4f2a against staging" before any secret has been looked up,
  and must be able to, because resolution can fail.
- **`specSelection`** is the shared union (`all` / `suite` / `spec` / `specs`), not a string list. It makes "all
  specifications and also this one" unrepresentable rather than merely invalid.
- **`options`** is the shared `ExecutionOptions` shape with its optionality lifted — resolution has already applied
  defaults, so every field has a value by the time a request exists.
- **`provenance`** records, per option, which layer won. See _Precedence_.

---

## Precedence

```
user option  >  selected environment profile  >  resolved configuration  >  default
```

Four rules, in the order they matter:

1. **Only omissions are defaulted.** A supplied `0`, `false` or empty list is a decision. `null`/`undefined` is the
   marker for "not provided", which is why the input types avoid falsiness.
2. **Selections are replaced, never merged.** One source wins outright. Two sources never contribute half a list.
3. **Resolved things are carried, not recomputed.** The environment arrives already reduced to one profile, with its
   redacting secret container; passing it through keeps exactly one redaction path in the tool.
4. **Decisions are owned, not aliased.** An option the resolver chose is copied into the candidate. A candidate that
   shared structure with a module-level default would read as a value and behave as a view.

Lists that do _not_ participate in configuration, by design:

| Option                                | Layers                 | Why                                                                                                                                                         |
| ------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `specSelection`                       | user, default          | A run selection, not a project property. A configured default would make "what this project usually runs" and "what this invocation runs" indistinguishable |
| `environment` / `resolvedEnvironment` | environment layer only | Selected upstream from a declared precedence; the profile is never merged                                                                                   |

---

## Option specification

Every supported input, with its type, its layers, its default and the conditions under which it is refused. This table is
the contract's contract: a field that is not here is not supported, and a field here with no test is a gap.

| Field                           | Type                     | Required | Winner from         | Default            | Refused when                                                                                                                                  | In metadata                  |
| ------------------------------- | ------------------------ | -------- | ------------------- | ------------------ | --------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------- |
| `executionId`                   | `ExecutionId`            | yes      | caller              | —                  | 8–64 chars, letters/digits/hyphens, not leading with `-`                                                                                      | ✔                            |
| `requestedAt`                   | `IsoTimestamp`           | yes      | injected clock      | —                  | not an ISO-8601 UTC instant                                                                                                                   | ✔                            |
| `projectRoot`                   | absolute `string`        | yes      | caller              | —                  | relative, `\0`, `\`, `//`, `.`/`..` segment, > 260 chars                                                                                      | ✔                            |
| `environment`                   | `EnvironmentId`          | yes      | environment layer   | —                  | empty, not a short identifier                                                                                                                 | ✔                            |
| `resolvedEnvironment.baseUrl`   | `string`                 | no       | environment layer   | absent             | not absolute http(s); embeds credentials                                                                                                      | ✔                            |
| `mode`                          | `ExecutionMode`          | no       | user, configuration | `headless`         | not a member of `EXECUTION_MODES`                                                                                                             | ✔                            |
| `browser.name`                  | `string`                 | no       | user, configuration | `electron`         | empty, not a short identifier                                                                                                                 | ✔                            |
| `browser.channel`               | `string`                 | no       | user, configuration | `null`             | malformed; supplied for `electron`                                                                                                            | ✔                            |
| `specSelection`                 | `SpecSelection`          | no       | user, default       | `{ kind: 'all' }`  | unsafe selector; empty list; > 200 entries; duplicates                                                                                        | ✔ (selectors are not secret) |
| `cypressConfigFile`             | absolute `string`        | no       | user, configuration | `null` (discovery) | relative; outside the root; unsupported extension                                                                                             | ✔                            |
| `arguments`                     | `CypressArgument[]`      | no       | user, configuration | `[]`               | unapproved or reserved flag; bad value; > 16; duplicates                                                                                      | ✔                            |
| `options.timeoutMs`             | `number`                 | no       | user, configuration | `900 000`          | not a whole ms in 1 000–3 600 000                                                                                                             | ✔                            |
| `options.terminationGraceMs`    | `number`                 | no       | user, configuration | `10 000`           | not a whole ms in 0–60 000; ≥ `timeoutMs`                                                                                                     | ✔                            |
| `options.retries`               | `number`                 | no       | user, configuration | `0`                | not a whole number in 0–10                                                                                                                    | ✔                            |
| `options.failFast`              | `boolean`                | no       | user, configuration | `false`            | — (a boolean cannot be an invalid boolean)                                                                                                    | ✔                            |
| `options.collectEvidence`       | `boolean`                | no       | user, configuration | `false`            | —                                                                                                                                             | ✔                            |
| `resolvedEnvironment.variables` | `Record<string, string>` | no       | environment layer   | `{}`               | a name that is not an upper-case shell identifier; a name in a reserved namespace; a name also declared as a secret; > 128 names with secrets | **names only**               |
| `resolvedEnvironment.secrets`   | `ResolvedSecrets`        | no       | environment layer   | empty              | as above                                                                                                                                      | **names only**               |
| `provenance`                    | `Record<option, source>` | yes      | computed            | —                  | a missing key                                                                                                                                 | ✔                            |

Notes that the table cannot carry:

- **`options.collectEvidence` is not Cypress's `--record`.** The latter uploads to a dashboard; that is an adapter
  concern, derived at argv time, and is not an execution option.
- **`specifications` at the length limit are accepted; one more is refused.** The same "at the limit / one past it" pair is
  tested for ids, paths, selector lengths, retries, timeouts, grace and variable counts.
- **`timeoutMs` at its minimum with the default grace is refused**, because the grace must be shorter than the budget.
  A caller shortening the budget shortens the grace with it; see _Follow-ups_.

---

## Defaults

One table, in `src/execution/domain/defaults.ts`, each value documented with its reason:

| Option               | Default           | Reason                                                                                                                             |
| -------------------- | ----------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `mode`               | `headless`        | The tool is used in CI, over SSH and in containers far more often than at a workstation; showing a window is the deliberate opt-in |
| `browser.name`       | `electron`        | Ships with the framework; any other browser assumes an installation nobody verified                                                |
| `specSelection`      | `{ kind: 'all' }` | "Whatever the project configured" is different from "nothing", and an empty list could not express it                              |
| `cypressConfigFile`  | `null`            | Discovery is the framework's job; duplicating it here would give two answers                                                       |
| `timeoutMs`          | `900 000`         | Longer than a realistic suite, short enough that a hung CI job fails while a human is watching                                     |
| `terminationGraceMs` | `10 000`          | Enough to flush output, short enough not to look hung                                                                              |
| `retries`            | `0`               | A retry policy is a claim about flakiness and should be chosen, not inherited                                                      |
| `failFast`           | `false`           | Report everything found, rather than the first thing found                                                                         |
| `collectEvidence`    | `false`           | Artefacts are large and may capture production data on a failing run                                                               |

Two options have **no** default — `environment` and `resolvedEnvironment` — and the gap is a documented decision, recorded
as data (`EXECUTION_OPTIONS_WITHOUT_DEFAULT`) so that a compile-time assertion can prove the table covers everything else.

---

## Refusals

A refusal is a value: `{ ok: false, issues }`. Nothing throws, and nothing is written.

Issue codes are stable identifiers, grouped by the field they blame:

| Group              | Codes                                                                                                                                                                                                                     |
| ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Identity           | `execution-id-invalid`, `requested-at-invalid`                                                                                                                                                                            |
| Root               | `project-root-not-absolute`, `project-root-unsafe`                                                                                                                                                                        |
| Environment        | `environment-missing`, `environment-id-invalid`, `environment-base-url-invalid`, `environment-base-url-has-credentials`                                                                                                   |
| Mode and browser   | `mode-invalid`, `browser-name-invalid`, `browser-channel-invalid`, `browser-channel-not-supported`                                                                                                                        |
| What to run        | `specification-invalid`, `specification-count-exceeded`, `specification-duplicate`, `specification-selection-empty`, `specification-selection-unrecognised`                                                               |
| Configuration file | `cypress-config-file-not-absolute`, `cypress-config-file-outside-project`, `cypress-config-file-extension`                                                                                                                |
| Arguments          | `argument-not-a-flag`, `argument-inline-value`, `argument-unknown`, `argument-reserved`, `argument-value-missing`, `argument-value-unexpected`, `argument-value-invalid`, `argument-count-exceeded`, `argument-duplicate` |
| How to run         | `timeout-out-of-range`, `termination-grace-out-of-range`, `termination-grace-exceeds-timeout`, `retries-out-of-range`, `option-invalid`                                                                                   |
| Variable names     | `environment-variable-name-invalid`, `environment-variable-duplicate`, `environment-variable-reserved`, `environment-variable-count-exceeded`                                                                             |

Three ordering rules govern which message a user actually sees:

1. **The most actionable message wins.** `CYPRESS_baseUrl` is both a reserved namespace and not an upper-case identifier;
   telling the reader to fix the capitalisation would send them to a spelling that is still refused. The namespace is
   judged first, and the shape is not judged at all.
2. **A check is skipped when its precondition failed.** The configuration-file containment check does not run against a
   root that was itself refused, and the grace is not compared against an invalid budget. A second, meaningless failure
   makes the first harder to act on.
3. **Resolution faults are reported before schema faults**, because a malformed flag list is the likelier cause, and
   because the same input must always produce the same sequence of codes.

Messages are assembled from constants and field names. No user-supplied value is interpolated — except approved or
reserved flag names, which come from this module's own policy table. That is what lets a rejected secret be reported
without the secret appearing in the report.

---

## Arguments: one owner per flag

**Approved** (the only flags accepted as input): `--group`, `--tag`, `--ci-build-id`, `--parallel`.

**Reserved** (refused, with a message naming the option that owns the fact): `--browser`, `--config`, `--config-file`,
`--env`, `--headed`, `--headless`, `--spec`, `--key`, `--record`, `--reporter`, `--reporter-options`.

The rule is one fact, one owner. `--spec` belongs to `specSelection`; accepting it raw as well would give the run two
sources for the same decision, resolved by whichever ran last. `--key` is the one reserved entry whose owner is not a
user-settable option — the message therefore names an action ("declare it as a secret in the selected environment") rather
than a field.

Arguments are stored **structured** (`{ flag, value }`), never as a raw token slice. The process layer receives an argv
array, so no shell, no quoting and no injection surface exists downstream.

---

## Environment: names, not values

`resolvedEnvironment` carries a `ResolvedSecrets` container that serialises to `[redacted]`, prints as `[redacted]`, and
has no enumerable own properties. Consequently:

- The request can sit inside an object that is logged, and the log line is obviously stripped rather than accidentally
  complete.
- The metadata projection carries secret **names**, a count and a source — never a value, never the container.
- The validator checks variable _names_ (they decide where a value lands) and never touches values, not even to measure
  them: a secret must not pass through a validator.
- The `CYPRESS_` namespace is reserved, because the framework promotes those variables into configuration — the same
  one-owner rule that reserves `--spec` and `--env`.
- A name declared as both a plain variable and a secret is refused: both reach one child-process environment, and the
  second write would win silently.

---

## Hand-off to the shared domain

`toCoreExecutionRequest(request, signal?)` yields the framework-agnostic `ExecutionRequest` from
`core/domain/execution.ts`. Two deliberate properties:

- **`resolvedEnvironment` is spread conditionally.** The shared type marks it optional, so "no profile was selected" is
  expressed by omission rather than by a present-but-undefined field.
- **The browser channel does not survive.** The shared type models a browser as one string; a channel is one framework's
  spelling of "which build". The adapter reads it from the Cypress request directly, and stored results do not record a
  browser at all — so carrying it into the shared vocabulary would buy nothing and cost a domain change.

`signal` is attached here, not sealed into the request: cancellation happens at run time, and a description of a run must
not own a live handle.

---

## What this stage does not do

| Not done here                            | Where it belongs                                         | Why the boundary is where it is                                                                                                                                  |
| ---------------------------------------- | -------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Check that the configuration file exists | A preflight step that is allowed to touch the filesystem | Shape validation must run without fixtures, and "exists" is a property of a directory, not of a request                                                          |
| Spawn anything                           | The process layer                                        | A refused request has cost a few microseconds, never a process                                                                                                   |
| Write a record                           | Persistence, from the _result_                           | A request is live code and is never stored; a run that started and died is discoverable because the row is created when the run starts, not when it is described |
| Read the clock                           | The caller, through the `Clock` port                     | Time is the one thing that makes two identical builds differ, and a pipeline that reads it cannot be deterministic under test                                    |
| Map an issue code to advice              | The command layer's guidance catalogue                   | Codes are stable identifiers; wording is presentation                                                                                                            |

---

## Testing

| Layer       | File                                                      | What it pins                                                                                                                                               |
| ----------- | --------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Domain      | `tests/unit/execution/domain/*`                           | Sealing and idempotency, the metadata projection, redaction in both directions, the hand-off, the log summary, the policy tables and their guards          |
| Application | `tests/unit/execution/application/*`                      | Precedence per layer, explicit `0`/`false`/`[]`, the compound-options origin, every rule at its boundaries, the refusal order, the four stages end to end  |
| Contract    | `tests/contract/execution-request.contract.test.ts`       | The metadata shape round-trips through JSON; no secret value is reachable from any projection                                                              |
| Integration | `tests/integration/execution/request-composition.test.ts` | A real temporary project, the real assembly, the real clock seam — and the assertion that describing a run leaves the project and the repository untouched |

The assertion _style_ is part of the design, not a preference:

- Against `EXECUTION_DEFAULTS` and `EXECUTION_LIMITS`, never against a literal — one policy change should touch one file.
- Both branches of every frozen guarantee, because `readonly` is erased at runtime.
- `process.env` poisoned, `Date.now` throwing, input objects checked for mutation — the pipeline must be pure, and purity
  that is not asserted is purity that quietly stops being true.

A manual end-to-end script for the `run` command is written with that command, not before it. The guarantee it will check
("nothing starts when the input is invalid") is already asserted by the integration test above.

---

## Follow-ups

| Item                                                  | Why it is not here                                                                                                                                                                                                     |
| ----------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `Application.executionRequests` and the `run` command | The wiring is one line, and it should be reviewed with its caller rather than ahead of it                                                                                                                              |
| CLI default for `terminationGraceMs`                  | A user shortening only the budget currently has to shorten the grace too; the CLI should default it to `min(default, timeoutMs / 2)`, which a defaults table cannot express because the value depends on another field |
| `specification-selection-unrecognised`                | Unreachable from the current pipeline, because the selection arrives already typed. Kept for a future transport (a JSON request file, a queue message) that can deliver an unknown member                              |
| Issue code to guidance mapping                        | Belongs with the command that prints it                                                                                                                                                                                |
