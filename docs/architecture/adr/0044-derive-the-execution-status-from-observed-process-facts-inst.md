# ADR-0044: Derive the execution status from observed process facts instead of trusting a reported verdict

Date: 2026-12-03

## Status

Accepted

## Context

An execution can end in several ways that look alike from the outside. The suite ran and
passed. The suite ran and some tests disagreed with reality. The framework binary was never
found. The harness was killed by the operating system. A caller sent an interrupt. The run
outlived its budget and was stopped. The framework finished but its report could not be read.

Today two layers can each produce a status for the same run, and nothing forces them to
agree. The layer that observes the process sees an exit code, a termination signal, whether
a deadline fired and whether an interrupt was requested. The layer that reads the framework's
output sees a verdict. Either can write the persisted status, and the two disagree exactly
when something unusual happened — which is when the record matters most.

That disagreement has a specific, observable shape: a run that was killed mid-suite is
reported as successful because the child had already written a passing report, or a run whose
harness crashed is reported as a failed suite because a non-zero exit code was read as a test
verdict. Both produce a record that is internally consistent and wrong, and the person
reading it is sent to investigate their test code rather than their machine.

Three facts constrain the answer:

- `ExecutionStatus` has four members — `succeeded`, `failed`, `errored`, `cancelled` — and it
  is persisted. Changing the spelling of a member is a data migration; adding one widens a
  vocabulary every consumer branches on.
- A child reports _either_ an exit code _or_ a terminating signal. A record may legitimately
  carry neither: a run that was never launched has no exit code, and a killed child has no
  code to report. A non-zero exit is not a test verdict, and a clean exit is only the
  framework's own success signal.
- Persisted results outlive the code that wrote them (ADR-0010). A status stored today will
  be read by a build whose framework version, report format and adapters have all moved on,
  so it must be reproducible from the record itself rather than from a re-run.

Prior decisions already lean this way without settling it. ADR-0007 established that a
non-zero exit code is a result, not an error. ADR-0040 established that a diagnostic outcome
is modelled on three orthogonal axes rather than collapsed into one word, and that the
collapsing happens once, deliberately. Nothing yet says who owns the execution status.

## Decision

We will derive the execution status from observed process facts, using a single ordered rule
table whose precedence is lifecycle facts first, then the framework verdict, then the bare
exit code. The record will carry the rule that decided it, and a record whose status does not
follow from its own facts will be refused rather than stored.

## Consequences

**Easier**

- "Why did this run end this way?" has exactly one answer, reproducible from the record
  without re-running anything. The stored rule names the deciding fact instead of leaving a
  maintainer to infer it from four fields.
- A verdict that contradicts the exit code becomes a visible `errored` outcome with its own
  failure code, rather than a silently chosen winner. Both facts survive.
- A missing exit code is representable. A signal-killed child no longer has to be reported as
  a numeric code it never produced.
- The rule table is the documentation, the implementation and the test fixture at once, so
  the precedence can be reviewed in one screen and pinned by one assertion.
- Adding a second framework changes the verdict reader, not the derivation. The precedence is
  about process facts, which are framework-agnostic.

**Harder**

- The order of the table is load-bearing. Reordering one entry silently changes what the tool
  reports for a whole class of failures, and nothing but a contract test notices. That test is
  now the guard on a decision, not on a helper.
- Every new outcome needs a rule, a position in the order and a case in the exhaustive
  coverage. A status can no longer be added by editing the layer that reports it.
- Consumers must distinguish framework verdicts from infrastructure outcomes before they count
  anything. Treating `errored` as a suite failure inflates the failure count, and an equality
  test on the status is not enough — a run that timed out and a run a person cancelled now
  share a status with neither of the two verdicts, so anything that wants to treat "stopped"
  uniformly needs a predicate.
- Verification re-derives the status for every record, so an incoherent observation is
  _refused_. That is a real trade: a defect in the process adapter now loses the record
  instead of storing a plausible-but-wrong row. Anyone who would rather keep a degraded row
  than no row is arguing with this decision, and should say so.
- Two shapes now exist — what the execution layer observed and what downstream may read —
  plus a projection and a verifier between them. That is more code than one record and one
  writer, and the duplication only pays for itself because the persisted shape is stricter
  than the observed one.
- Reports and dashboards change meaning. A killed run that previously read as a failure now
  reads as an infrastructure outcome, so saved queries and anything filtering on the old
  interpretation need revisiting.

**Neutral**

- The union stays at four members. Six outcomes are distinguishable to the execution layer
  and only four are storable, so the detail lives in a second field. Roughly the same
  information, deliberately in a different place.
- The CLI's own exit code is unaffected. Mapping a status to a process exit code remains in
  the translator (ADR-0042); this decision neither knows nor cares what that mapping is.
- Rows written before this change stay readable, because the four spellings did not move.

## Options considered

| Option                                                              | Why not                                                                                                                                                                                           |
| ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Trust the layer that reports the outcome, and let it set the status | Nothing forces that layer to agree with the process facts. A killed run can carry a passing verdict, and the disagreement is invisible after the fact because only one opinion was recorded       |
| Infer the verdict from the exit code alone                          | It cannot distinguish failing tests from a crashed harness, and it has no representation for a process that produced no code at all — the case that most needs explaining                         |
| Widen the union with outcomes for "never started" and "timed out"   | It widens a persisted vocabulary that every consumer branches on, to express distinctions only the execution layer can make. The rule field carries the same detail without changing the contract |
| Store the verdict and the exit code, and let each consumer decide   | Every consumer would implement its own precedence, and two of them would disagree — which is the situation this record exists to end                                                              |
| Keep a single deciding layer but order the facts verdict-first      | Infrastructure facts must dominate. With the verdict first, a process killed by the operating system reads as passed whenever the suite had already reported success                              |

## References

- ADR-0007 — treat a non-zero exit code as a result, not an error
- ADR-0010 — store execution metadata in a local SQLite database
- ADR-0040 — model diagnostic outcome as three orthogonal axes and enforce the collapse once
- ADR-0042 — treat the doctor command as a translator
- `src/execution/domain/classify.ts` — the ordered rule table
- `src/execution/application/verify-result.ts` — the re-derivation guard on every record
- `docs/architecture/execution-result.md` — the shapes, the projections and the verification
