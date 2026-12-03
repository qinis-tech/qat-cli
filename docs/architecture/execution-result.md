# The execution result and lifecycle model

Two records describe a run, and they answer different questions:

| Record             | Lives in                         | Answers                                                 | Persisted            |
| ------------------ | -------------------------------- | ------------------------------------------------------- | -------------------- |
| `ExecutionAttempt` | `src/execution/domain/result.ts` | What did _this layer_ observe while the run happened?   | No — via its summary |
| `ExecutionResult`  | `src/core/domain/execution.ts`   | What should every consumer downstream believe happened? | Yes                  |

Keeping them apart is the single most important decision in this document. An attempt
carries process facts, a derived classification and a structured failure; a result carries
the framework-agnostic account that reporting, persistence and diagnostics are allowed to
read. Neither imports the other's module, and the mapping between them happens once.

---

## 1. Status is derived, never asserted

A run's status is computed from six observed facts:

```ts
interface ClassificationObservation {
  started: boolean;
  exitCode: number | null;
  signal: string | null;
  timedOut: boolean;
  interruptRequested: boolean;
  frameworkOutcome: "passed" | "failed" | "unknown";
}
```

`classifyExecution` walks an ordered rule table and returns the status _and the rule that
decided it_. The stored record therefore explains itself: "errored" alone is not a
diagnosis, but "errored because `missing-exit-code`" is.

The order is the precedence. It is not an implementation detail — two of these rules
contradict each other whenever both are satisfied, and the table says which one wins.

| #   | Rule                         | Facts                                       | Status    | Basis            |
| --- | ---------------------------- | ------------------------------------------- | --------- | ---------------- |
| 1   | `never-started`              | `!started`                                  | errored   | lifecycle        |
| 2   | `deadline-exceeded`          | `timedOut`                                  | errored   | lifecycle        |
| 3   | `interrupt-requested`        | `interruptRequested`                        | cancelled | lifecycle        |
| 4   | `interrupt-signal`           | signal ∈ `SIGINT, SIGTERM, SIGQUIT, SIGHUP` | cancelled | lifecycle        |
| 5   | `terminated-by-signal`       | any other signal                            | errored   | exit-code        |
| 6   | `missing-exit-code`          | `exitCode === null`                         | errored   | incomplete       |
| 7   | `verdict-conflict`           | verdict disagrees with exit code            | errored   | conflict         |
| 8   | `framework-reported-failure` | verdict `failed`                            | failed    | framework-report |
| 9   | `clean-exit`                 | `exitCode === 0`                            | succeeded | exit-code        |
| 10  | `unclassified-non-zero-exit` | catch-all                                   | errored   | exit-code        |

**The principle, in one sentence:** facts about the run's _life_ outrank any verdict, and
any verdict outranks a bare exit code.

Three consequences follow directly, and each one is a bug that no longer happens:

- A killed process cannot be `succeeded`, whatever its exit code says.
- A non-zero exit with no readable report is `errored`, because a test verdict is never
  inferred from a process code alone.
- A verdict that contradicts the exit code is `errored` with its own failure code, so both
  facts survive in the record instead of one silently winning.

### Why four statuses and ten rules

`ExecutionStatus` has four members — `succeeded`, `failed`, `errored`, `cancelled` — because
that is the granularity a user is told about and the granularity an exit code is derived
from. The ten rules are finer on purpose: six of them collapse into `errored`, and the
collapse is exactly what makes a stored status readable without a paragraph of explanation,
while the rule keeps the paragraph available for whoever has to fix the run.

---

## 2. Exit codes and signals are evidence, not truth

```ts
process: { started, exitCode: number | null, signal: string | null, timedOut, interruptRequested }
```

- `exitCode` and `signal` are **mutually exclusive**. A child reaped after a signal has no
  exit code; a child that handled the signal and exited has one. A record carrying both is
  refused by verification, because the operating system cannot produce it.
- A **missing exit code is a value.** It is not coerced to `0` (which would mean "success")
  or `1` (which would mean "the tests failed"). `null` is the only honest answer, and the
  classifier treats it as an infrastructure outcome.
- There is **no `128 + signal` arithmetic.** The signal is recorded by name; a synthetic
  numeric code would be a second, lossy representation of a fact already in the record.
- A timeout keeps whatever the child managed to report. A run stopped by its own deadline
  records `timedOut: true` _and_ the exit code the child produced, if any — the status is
  `errored` via `deadline-exceeded`, the facts stay intact.

ADR-0007 ("treat a non-zero exit code as a result, not an error") is the upstream decision
this section implements.

---

## 3. Two clocks, and only one of them measures

```ts
lifecycle: {
  requestedAt: IsoTimestamp; // from the request
  startedAt: IsoTimestamp | null;
  completedAt: IsoTimestamp | null;
  durationMs: number | null;
  durationSource: "monotonic" | "wall-clock" | "unavailable";
}
```

The wall clock answers _when_; a monotonic clock answers _how long_. They are not
interchangeable, and the record says which one produced the number:

- `monotonic` — measured by the process layer. Authoritative. A **negative** value is
  recorded as given, because a monotonic clock cannot run backwards: the value is a defect in
  the caller, and verification reports it as `duration-negative` instead of the builder
  laundering it into a plausible estimate.
- `wall-clock` — derived from the two timestamps because no measurement existed. Honest
  about being second best.
- `unavailable` — no duration exists at all. Not zero.

`completedAt` is clamped so it never precedes `startedAt`: if the host clock stepped
backwards mid-run, the measured duration is still correct and the two timestamps must not
contradict each other in a stored row.

`durationMs: 0` is a real measurement of a very fast run; `null` is the absence of a
measurement. Conflating them makes every duration aggregate wrong in a way nobody notices.

---

## 4. Status shapes: what each status must be able to prove

The shape table is documentation, code and test fixture at once
(`EXECUTION_STATUS_SHAPES`):

| Status      | `requiresStarted` | `completed` | `requiresExitCode` | `failurePresent` |
| ----------- | ----------------- | ----------- | ------------------ | ---------------- |
| `succeeded` | `"started"`       | yes         | `"present"`        | no               |
| `failed`    | `"started"`       | yes         | `"present"`        | no               |
| `errored`   | `false`           | no          | `false`            | yes              |
| `cancelled` | `"started"`       | yes         | `false`            | yes              |

The two tri-states exist because a four-value union cannot say everything:

- `errored` covers a refused spawn (no process existed) _and_ a fault after the process
  existed. `requiresStarted: false` says the status does not constrain it.
- Completion is therefore derived from the start fact, not from the status: **a run that
  started has a moment when the caller stopped waiting, and a run that never started has
  neither end.** That single rule is why `errored` needs only one shape instead of two.

`failurePresent` is the rule that keeps a failing suite from being reported as a broken
tool: `failed` carries no execution failure, because the failing tests belong to the
framework report.

---

## 5. Failure is a catalogue entry, not a sentence

```ts
failure: {
  code, phase, message, hint, retryable,
  cause: { name, code } | null
}
```

Fourteen codes, five phases, one definition each:

| Phase            | Codes                                                                                                                                            | Retryable                              |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------- |
| `preflight`      | `EXECUTION_NOT_STARTED`                                                                                                                          | no                                     |
| `spawn`          | `EXECUTABLE_NOT_FOUND`, `EXECUTABLE_NOT_EXECUTABLE`, `SPAWN_DENIED`, `PROCESS_SPAWN_FAILED`                                                      | no                                     |
| `run`            | `PROCESS_EXIT_WITHOUT_CODE`, `PROCESS_TERMINATED_BY_SIGNAL`, `DEADLINE_EXCEEDED`, `INTERRUPTED_BY_CALLER`, `FRAMEWORK_STARTUP_FAILED`, `UNKNOWN` | yes, except `FRAMEWORK_STARTUP_FAILED` |
| `teardown`       | `OUTPUT_CAPTURE_FAILED`                                                                                                                          | yes                                    |
| `classification` | `REPORT_UNREADABLE`, `EXIT_CODE_VERDICT_CONFLICT`                                                                                                | yes / no                               |

`retryable` means "repeating this attempt could plausibly succeed without changing
anything". Configuration and installation faults are `false`, because retrying them only
burns a CI slot. `UNKNOWN` is `true`: an unexplained end is more often transient than not,
and the record already states that nothing is known.

### Which code wins

```
status decides whether a failure exists   succeeded, failed → null
  then the code the adapter reported      it saw the context
  then the classification rule            it names the fault the status hides
  then the errno                          ENOENT → not found, EACCES/EPERM → not executable
  then a generic code, then UNKNOWN
```

`never-started` deliberately has **no** rule-derived code: the errno is more precise than a
generic "never started", so the cause wins when there is one.

### Why the platform's text is discarded

Operating-system error messages embed the absolute path of the executable and sometimes the
argument vector — and arguments are exactly where credentials travel. `toFailureCause`
therefore keeps **only** the class name (bounded, identifier-shaped) and the errno
(`^[A-Z0-9_]{1,32}$`), and drops the message, the syscall and the path. Truncation would not
be enough: a truncated spawn message still begins with the path.

Everything a human reads comes from the catalogue instead, which also means a wording change
is a code change rather than a data migration.

### Projection to storage

`ExecutionResult.error` is `{ code, message }` and nothing else. `phase`, `hint` and
`retryable` are guidance for the person at the terminal, not facts about a run from last
year; keeping them out of storage lets their wording improve freely.

---

## 6. Output is referenced, never embedded

```ts
output: {
  standardOutput: { stream, capture, bytes, digest, location, truncated } | null,
  standardError:  { stream, capture, bytes, digest, location, truncated } | null
}
```

- `capture: "captured" | "file" | "discarded"` — a stream that was never captured is `null`;
  a stream that flowed but was deliberately not kept is `"discarded"`. Different facts,
  different representations.
- `digest` is a lower-case SHA-256 of the captured bytes: enough to prove two runs produced
  identical output, or that a file still matches its record, without storing what was
  captured.
- `location` is absolute and set **only** for `capture: "file"`.
- The slot check catches the copy-paste bug that would record stderr bytes as stdout.

---

## 7. Retry lineage

```ts
lineage: { attempt: number, parentExecutionId: ExecutionId | null }
```

Every attempt carries its own identifier, so "one unique id per execution" and "history of
attempts" stop competing. The rules are small and exhaustively checked:

- `attempt` is a positive integer; anything else is unusable and the retry rules are skipped
  rather than blaming a retry for a value that is not an attempt number.
- `attempt > 1` requires a predecessor; `attempt === 1` forbids one.
- An attempt is never its own predecessor.

---

## 8. The history projection

`toExecutionSummary` produces the row that may be stored (ADR-0010). Eighteen fields:

```
attempt, browser, classificationRule, completedAt, contractVersion, durationMs,
environment, executionId, exitCode, failureCode, framework{name,version}, mode,
output{standardOutputBytes, standardErrorBytes, truncated}, parentExecutionId,
projectRoot, signal, startedAt, status
```

What deliberately does **not** cross:

| Not stored                          | Why                                                                                                                                                    |
| ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Failure messages and hints          | Prose changes; codes do not. A row pasted into a ticket needs no redaction pass                                                                        |
| The resolved base URL               | Only the environment identifier is kept: a target would not survive a changed profile schema, and a target with credentials must never be written down |
| Output location, digest and content | The row keeps _how much_ output there was, not where it is or what it said                                                                             |
| Variable names and values           | Never part of the attempt in the first place                                                                                                           |

The row is also **reproducible**: recording the same request and observation twice produces
byte-equal JSON, which is what makes history diffable and de-duplicable.

---

## 9. Verification

`verifyExecutionAttempt` asks one question per concern, in a fixed order, and returns a
frozen array of issues — never throws.

```
envelope    status is one this build understands (stops here if not)
identity    execution id, lineage
framework   name, version, verdict outcome and source
location    project root, environment id, mode, target URL
lifecycle   timestamps, ordering, duration and its provenance
process     exit code range, signal shape, exit code ⊕ signal
coherence   status shape, re-derived classification, failure presence
output      slot stream, capture mode, bytes, location, digest, truncation
```

Twenty-six codes. Two properties matter more than the count:

1. **The status is re-derived** from the record's own facts and compared with the stored
   status _and rule_. A record whose status was edited, mis-derived, or produced by a buggy
   adapter is refused rather than stored.
2. **Cascades are suppressed** when the message would be derived rather than observed. An
   attempt number of `1.5` is not "a retry with no predecessor" — that message would point a
   reader at a field that is not the problem. Field contradictions, by contrast, are reported
   once per field, because each one is a value somebody must correct.

---

## 10. The persisted result

`core/domain/execution.ts` owns the shape every downstream consumer reads. Three of its
requirements are stricter than the in-memory attempt, and each is a deliberate projection
decision:

| Core field                            | Attempt field    | Projection rule                                                                                                                                                      |
| ------------------------------------- | ---------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `startedAt`, `completedAt` (required) | nullable         | A run that never started records the instant the attempt was abandoned for both ends, with `durationMs: 0`; `error.code = EXECUTION_NOT_STARTED` carries the meaning |
| `durationMs` (required)               | nullable         | `0` for the never-started case; otherwise the measured or derived value                                                                                              |
| `frameworkVersion` (required)         | `string \| null` | Persist `"unknown"` when it could not be read; the attempt keeps `null`, because "we could not read it" is actionable at run time and meaningless afterwards         |
| `error?`                              | `failure`        | Present exactly for `errored` and `cancelled`; absent for `succeeded` and `failed`                                                                                   |

`tests`, `totals` and `evidence` are added where the framework report is parsed — they are
not part of the attempt, because an attempt exists even when no report was produced.

---

## 11. Worked examples

```jsonc
// a clean run
{ "status": "succeeded", "classification": { "rule": "clean-exit", "basis": "exit-code" },
  "process": { "exitCode": 0, "signal": null, "timedOut": false, "interruptRequested": false },
  "failure": null }

// the deadline fired, and the child still managed to exit cleanly
{ "status": "errored", "classification": { "rule": "deadline-exceeded", "basis": "lifecycle" },
  "process": { "exitCode": 0, "signal": null, "timedOut": true, "interruptRequested": false },
  "failure": { "code": "DEADLINE_EXCEEDED", "phase": "run", "retryable": true } }

// nothing was launched
{ "status": "errored", "classification": { "rule": "never-started", "basis": "lifecycle" },
  "process": { "started": false, "exitCode": null, "signal": null },
  "lifecycle": { "startedAt": null, "completedAt": null, "durationMs": null,
                 "durationSource": "unavailable" },
  "failure": { "code": "EXECUTABLE_NOT_FOUND", "phase": "spawn", "retryable": false,
               "cause": { "name": "Error", "code": "ENOENT" } } }
```

Read together, they show why the model has to be this shape: the first two differ only in
`timedOut`, and the third has no process at all — yet all three are complete, verified
records.

---

## 12. Decisions and rejected alternatives

| Decision                                                   | Alternative rejected                         | Why                                                                                                                                    |
| ---------------------------------------------------------- | -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Status derived from facts                                  | Trusting the framework verdict as the status | Two layers eventually disagree; the disagreement surfaces as "the dashboard says passed and the build is red"                          |
| Missing exit code kept as `null`                           | Coercing to `1`                              | Destroys the only evidence that distinguishes a crash from a failed suite                                                              |
| Signal recorded by name                                    | `128 + signal` arithmetic                    | A synthetic number is a second, lossy representation of a fact already stored                                                          |
| Verdict conflict is an `ERROR` outcome                     | Picking the friendlier of the two facts      | Silences genuine tooling problems in a green dashboard                                                                                 |
| Four statuses in the domain union, ten rules in the record | Six statuses (`not-started`, `timed-out`, …) | Four is what a user is told and what an exit code is derived from; the rule carries the detail without widening a persisted vocabulary |
| Measured duration preferred, provenance recorded           | Subtracting the timestamps                   | A wall clock can step; the arithmetic can come out negative or absurd                                                                  |
| Catalogue prose                                            | Interpolating the platform's message         | Platform messages embed paths and arguments; a stored one is a leak waiting to be rotated                                              |
| Output referenced by size, digest and path                 | Storing captured output                      | Rows grow with the log, and secrets travel with it                                                                                     |
| Summary is message-free and content-free                   | Storing the rendered report in the row       | Wording changes would need a migration; a row could not be shared                                                                      |
| Verification re-derives the status                         | Trusting the stored status                   | An edited or mis-derived row would be stored and trusted for years                                                                     |
| Identifiers validated for presence and bound only          | Pattern-checking them                        | `primitives.ts` documents them as opaque; the first pattern turns an implementation detail into a contract                             |

---

## 13. What this layer does not do

- **It does not spawn anything.** The process facts arrive from the adapter; the recorder
  reads no clock, no filesystem and no environment.
- **It does not parse reports.** The framework verdict arrives as an argument.
- **It does not decide the CLI's exit code.** `ExecutionStatus` → process exit code is the
  translator's job (ADR-0042), and mapping it here would give the tool two answers to one
  question.
- **It does not render.** Reports read the persisted `ExecutionResult`, never the attempt.
  If a consumer needs the attempt, that is a gap in the core result to close deliberately —
  not a reason to widen the module boundary.
- **It does not own diagnostics.** A diagnostic outcome is modelled on three orthogonal axes
  (ADR-0040); an execution status is one derived lifecycle value. See
  `diagnostic-result-contract.md` for the distinction.

---

## 14. Test map

| File                                                     | Pins                                                                                                                        |
| -------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/execution/domain/classify.test.ts`           | Rule → status mapping, precedence, the conclusions that must never be drawn, exhaustive totality over 288 fact combinations |
| `tests/unit/execution/domain/lifecycle.test.ts`          | Duration provenance, clock skew clamping, status shapes as data                                                             |
| `tests/unit/execution/domain/failure.test.ts`            | Catalogue completeness, retryability policy, resolution precedence over 3 000 combinations, cause reduction                 |
| `tests/unit/execution/application/verify-result.test.ts` | Every invariant, including that a coherent attempt for all four statuses verifies with zero issues                          |
| `tests/unit/execution/application/record.test.ts`        | Identity inheritance, facts recorded verbatim, derived judgement, refusal of impossible observations                        |
| `tests/integration/execution/result-persistence.test.ts` | Wire format: all four statuses round-trip, fixed key set, nothing private crosses, byte-equal reproducibility               |
| `tests/unit/shared/utils/timestamp.test.ts`              | That a matching pattern is not a valid instant, and that ordering agrees with the format                                    |

---

## 15. Open decisions

1. **Never-started timestamps.** The projection rule in §10 is the current plan; it needs to
   be applied when the process layer writes its first `ExecutionResult`, and it is the one
   place a schema-version bump could still be argued for instead.
2. **Two URL parsers.** Request validation owns the http(s)-only rule; attempt verification
   owns "absolute and credential-free". Both belong in `src/shared/utils/url.ts` as two named
   functions before a third caller appears.
3. **`EXECUTION_LIMITS.minRunIdLength` / `maxRunIdLength`** are the last survivors of the old
   "run id" vocabulary; rename them and the one message that quotes them in the same commit.
4. **Process-layer seams.** `spawn`, stream capture and signal delivery become options in
   `src/app/contracts.ts` when the run workflow lands, under the rule that a seam replaces a
   _source_, never a decision. The recorder continues to get none.
