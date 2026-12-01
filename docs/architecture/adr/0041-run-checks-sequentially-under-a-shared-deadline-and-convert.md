# ADR-0042: Convert every check failure into a result

Date: 2026-12-01

## Status

Proposed

## Context

Checks are written by different people over time, and each one is ordinary code: it reads fields off an evidence object,
compares versions, indexes arrays. It can throw — a `TypeError` from a shape that changed, a guard in the fact layer firing
because a check read evidence it never declared, a stack overflow from a recursive comparison.

A diagnostic run has sixteen of them, and the report is a statement about the _project_. Two failure modes had to be
separated, and conflating them was the defect this record exists to prevent:

- a check that examines the project and finds a problem, which is a finding;
- a check that does not complete at all, which is a fact about the tool and says nothing about the project.

If a throwing check propagates, the run ends and the user gets no report — losing fifteen outcomes because of one
defect. If a throwing check is recorded as a pass, the absence of a finding for that check reads as evidence of health,
which is the single most expensive mistake a diagnostic can make. If it is recorded as a failure, the tool blames the
user's project for its own bug, and someone spends an afternoon investigating a correct repository.

## Decision

We will wrap every check invocation so that any outcome — a verdict, a throw, or a rejected promise if a check ever
becomes asynchronous — becomes a diagnostic result, and no exception escapes a check.

A throw is reported as a skipped check whose sentence says the check did not complete, that this is a defect in QAT, and
that the absence of a finding for it is not evidence that the project is healthy. The thrown value's message and stack
do not appear in the result: results are printed, persisted and pasted into issue trackers, and a stack carries
absolute paths and internal structure. Both go to the diagnostic log.

We do not retry. One attempt is made, and a check that throws twice will throw twice for the reader too.

## Consequences

**Easier**

- One broken check cannot blank the report. The other fifteen outcomes are delivered and the failed one is visible
  beside them.
- "The tool broke" and "the project is unwell" are distinguishable at a glance, which is the difference between reading
  a report and acting on one.
- The engine's own tests can assert on a result for a throwing check rather than on a thrown exception, so isolation is
  covered the same way as every other behaviour.

**Harder**

- **A defect now looks like a diagnostic outcome.** A skipped check with a QAT-defect sentence sits in the same list as
  "the framework is not installed", and a reader skimming for red will find both. The wording is the only thing that
  separates them, so the wording is load-bearing.
- **The stack trace is not where the reader is.** Debugging a broken check means finding the log, not the report — and a
  user pasting a report into an issue has not pasted the thing a maintainer needs.
- **A silent defect is possible.** A check that throws on every project produces a permanent skip that nobody notices,
  because the report is otherwise full of legitimate skips. The catalogue's scenario fixtures are the defence, and they
  are the only defence.

**Neutral**

- Guard functions in the fact layer still throw. They fail loudly where the mistake was made, and the runner converts
  that into a result — which is the intended division: loud at the source, reportable at the boundary.
- No status was added for this. A skipped check with a defect sentence is enough, and a sixth status would need handling
  in every consumer.

## Options considered

| Option                                           | Why not                                                                                                                        |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| Let the exception propagate and fail the command | The user loses fifteen results because of one defect, and the report they were promised does not exist                         |
| Record the check as `failed`                     | It blames the project for the tool's bug, and sends someone to investigate a repository that is fine                           |
| Record the check as `passed`                     | The absence of a finding would read as evidence of health — the failure mode the whole engine exists to prevent                |
| Retry once, then report                          | A flaky diagnostic hides the flakiness it is supposed to surface. A check that throws is deterministic far more often than not |
| Include the stack trace in the result            | Results are user-facing and persisted. A stack carries absolute paths and internals, and it belongs in the diagnostic log      |

## References

- [Diagnostic orchestration](../diagnostic-orchestration.md) — the isolation rules in §7
- [Diagnostic result contract](../diagnostic-result-contract.md) — why `Skipped` carries a mandatory explanation
- ADR-0041 — the execution model this record complements
- ADR-0005 — separate diagnostic logs from user-facing output
