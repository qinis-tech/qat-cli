# ADR-0040: Model diagnostic outcome as three orthogonal axes and enforce it at construction

Date: 2026-11-30

## Status

Accepted

## Context

Every diagnostic check was independently deciding what "failed" meant. Severity was sometimes the
catalogue's, sometimes a literal chosen at the point of failure, and sometimes borrowed from the
underlying layer's vocabulary. Blocking was not a field at all: the exit-code policy derived it from
`status`, the terminal formatter derived it from `severity`, and strict mode derived it from a flag the
caller passed. Three derivations of one concept, in three files.

The consequences were observable, not theoretical:

- A project with a blocking problem could exit 0, because the formatter printed the word "error" while
  the exit policy read a status that said `warn`.
- A check that threw produced nothing, and a report with one fewer row is indistinguishable from a
  healthy project. Silence read as consent.
- "Warning" and "error" were used for two different questions at once — how bad the finding is, and what
  happened to the check — so a MEDIUM-severity advisory and a CRITICAL-severity blocker classified as the
  same kind of thing.
- Each formatter counted for itself. A summary line once reported nine passes and three failures out of
  fourteen findings.
- There was no machine-readable contract. `--json` emitted whatever the current code shape happened to
  be, so an external consumer could not validate what it received, and a report stored by one release
  could not be checked against the next.

Two constraints shaped the decision. The catalogue already published a severity policy per check, and
that policy had to remain the single place a severity is chosen. And the tool is distributed as a
library as well as a CLI, so the contract has to be expressible without TypeScript.

## Decision

We will represent the outcome of a check as one immutable value with three independent properties —
`status` (what happened), `severity` (how bad it is if nobody acts) and `blocking` (whether it stops the
operation) — and enforce the contract at construction rather than by convention.

Specifically:

- `status` is one of five closed members: `PASS`, `WARN`, `FAIL`, `SKIP`, `ERROR`.
- `severity` is a closed impact scale: `CRITICAL`, `HIGH`, `MEDIUM`, `LOW`, `INFO`. It is declared once
  per check in the catalogue; a rule may return a different _verdict_ but may not invent a severity.
- `blocking` is stored on the finding and never re-derived by a consumer. Strict mode is a parameter of
  the report verdict, applied in one function, so it cannot mean two things in two call paths.
- A `SKIP` always carries a discriminated reason; a `FAIL` always carries evidence or an explanation; an
  `ERROR` always carries an `errorCode` in metadata. Eight invariants in total, checked in the factories
  that are the only constructor of a result.
- Results are aggregated by one pure function, so the summary cannot disagree with the findings it
  describes, and serialised through one projector that fixes field order and re-sanitises on the way out.
- The published form is a versioned JSON Schema, generated from the same source.

Data arriving from outside the process — JSON on disk, a queue, a stored report — is _validated_ and
reported, never thrown on. Construction-time violations throw, because they can only be defects in QAT's
own code.

## Consequences

**Easier**

- Exit-code policy reads one boolean. Every consumer of "did this block" now asks the same field.
- Strict mode is a single decision at the report level. A CI job can reject warnings without redefining
  what any individual check meant.
- Terminal output and JSON cannot disagree, because both read the same three axes rather than
  re-classifying.
- A crashed check is visible as `ERROR`, with a groupable code, instead of disappearing from the report.
- Adding a status is a compile error in every place that must count it — the summary buckets, the JSON
  projector and the public schema. The forgotten-bucket bug becomes impossible rather than unlikely.
- External consumers get a language-independent schema with a version, and stored reports can be
  validated when they are read back.

**Harder**

- A result is substantially larger than the message it replaces. Every finding now carries timing,
  provenance, evidence and remediation, which costs allocation per check and bytes per stored report.
- Rule authors must decide `blocking` explicitly. Nothing infers it from severity or status, so the
  handful of advisory-failure cases need a deliberate flag and a reviewer can see it.
- Invariant violations throw, so a rule bug fails the command at the construction site rather than
  emitting a degraded finding. That is the right direction — the alternative hides the bug — but it makes
  the development loop noisier than a lenient model would.
- Compatibility with `exactOptionalPropertyTypes` forced results to be assembled with conditional
  spreads and published keys to be _omitted_ rather than set to `undefined`. Constructors and the
  serialiser are more verbose as a result.
- The TypeScript contract and the schema are two definitions of one shape. Key-set assertions and
  round-trip tests are not decoration; they are what keeps the pair in agreement, and removing them will
  not fail loudly until much later.
- Sanitising runs twice: once at construction, once on the way out. Cheap per string, non-zero per
  report, and it must stay cheap because it sits on the path of every finding.
- Byte-stable serialisation freezes field order. Reordering fields for readability is now a breaking
  change to stored documents, even though every value is unchanged.

**Neutral**

- One status that seemed likely was deliberately not added: there is no `UNKNOWN` or `NOT_APPLICABLE`.
  Both map onto `SKIP` with a reason, which keeps the reason visible instead of inventing a status nobody
  filters for.
- The catalogue's Error/Warning/Information classification survives as a _projection_ of severity for
  terminal grouping, not as a fourth axis.
- Ordering by category then `checkId` is now part of the contract, which makes the catalogue's
  declaration order load-bearing for the first time.

## Options considered

| Option                                                     | Why not                                                                                                                                                                      |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One `level` field: `error` / `warning` / `info`            | Collapses three questions into one and re-creates the original confusion. Blocking still needed its own field, so the saving was one field and the cost was the distinction. |
| `status` only, with severity derived from it               | A MEDIUM warning and a MEDIUM failure become indistinguishable, and strict mode would have to rewrite statuses — which is this decision inverted.                            |
| `blocking` derived at render time from severity thresholds | The exit code and the printed report eventually disagree, and "policy changed" becomes indistinguishable from "the finding changed".                                         |
| Optional skip reason                                       | The most common status becomes the least explained, and "skipped" stops being distinguishable from "never implemented".                                                      |
| `details: string[]` instead of structured evidence         | No schema, no redaction guarantee, no machine consumption. A string array is what the previous output effectively was.                                                       |
| TypeScript types only, no published JSON Schema            | Non-TypeScript consumers cannot validate; a stored report cannot be checked when it is read back by a different release.                                                     |
| Let each command construct its own result object           | This is the status quo that produced the disagreement. The invariants have to live in a constructor, or they live in the reviewer's memory.                                  |

## References

- `src/diagnostics/model/contracts.ts` — normative types and closed sets
- `src/diagnostics/model/factories.ts` — the only constructor; the eight invariants
- `src/diagnostics/model/validate.ts`, `serialise.ts`, `summarise.ts` — boundary, projection, aggregation
- `src/diagnostics/model/json-schema.ts` — the published, language-independent contract
- `docs/architecture/diagnostic-result-contract.md` — the human-readable specification
- [JSON Schema draft 2020-12](https://json-schema.org/draft/2020-12/schema)
- ADR-0004 — deriving exit codes from error category rather than from the code; the mapping now consumes
  this contract's verdict
- ADR-0005, ADR-0015 — diagnostics on standard error, results on standard output; the split that makes
  the result/document pair meaningful
- ADR-0032 — skip a check whose precondition failed rather than report a misleading result; the `SKIP`
  status generalises that decision
