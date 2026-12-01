# Diagnostic orchestration

How `qat doctor` turns a catalogue of pure checks into a report: which checks run, in what order, under what
bounds, what happens when one of them fails, and what the engine is deliberately not allowed to do.

This document describes `src/diagnostics/engine/`. It is written for two readers: someone adding a check, who
needs to know what the engine will and will not give them, and someone debugging a report, who needs to know why a
check is missing from it.

---

## 1. The three parts

| Module            | Owns                                                                    | Never does                                             |
| ----------------- | ----------------------------------------------------------------------- | ------------------------------------------------------ |
| `plan.ts`         | What will run, in what order, and what is _already known_ to be skipped | Execute anything, read a clock, touch a disk           |
| `runner.ts`       | One check, one measurement, one outcome                                 | Know which check it is beyond its metadata             |
| `orchestrator.ts` | The walk, the precondition cascade, the report                          | Render, count for itself, or contain any check's logic |

Everything they share is in `contracts.ts`: what a planned check is, what a plan is, how a plan can fail, and the
bounds policy. The clock and logger ports live in `runner.ts`, because the runner is their only producer — a port
declared in a shared file that exactly one module writes is a port that will eventually describe something nobody
implements.

```
catalogue ──┐
categories ─┼─► plan.ts ──► ExecutionPlan ──► orchestrator.ts ──► DoctorReport
facts ──────┘   (pure)                          │      ▲
                                                │      │ summarise()
                                                ▼      │
                                            runner.ts ─┘   (clock, logger, policy)
```

---

## 2. Execution model

**Checks are synchronous, and the engine is sequential.**

A check is a pure function of the facts it declared a need for. There is no I/O to await, so there is nothing to
run concurrently; `runDiagnostics` is `async` only because its callers await it, and it awaits nothing inside.

Sequential execution is also a property of the product, not an implementation detail: the report's order is part of
the contract (see §3), so two checks running at once would make the order depend on which promise settled first.

---

## 3. The plan

`planExecution` answers what will run without running anything. The pipeline is ordered by cost and by authority:

1. **Category filter.** A check outside the selected categories is marked `filtered` and is never executed.
   An empty selection means _no filter_ — every category.
2. **Evidence.** A check whose declared `requires` includes a fact group that was not gathered is marked
   `evidence-not-gathered`, naming the group by its label (`package-manager`, not `packageManager`).
3. **Order.** Declaration order, unchanged.
4. **Precondition validation.** Every `precondition` must be registered and must be declared _before_ the check
   that waits on it. A violation is returned as a `PlanDefect`, not thrown — see §7.

### Why the order is not computed

`CheckDefinition` gives each check at most one ordering edge (`precondition`) and states the invariant that the
precondition is declared first. Under that model, declaration order is already a valid topological order — and it is
the _curated_ one: dependencies before configuration, causes before consequences. A sort would compute a correct
answer and then discard the author's intent to use it.

If the model ever grows genuine multi-edge dependencies, a topological sort comes back — with a deterministic
tiebreak by `checkId`, because otherwise two runs against an unchanged project produce differently ordered reports.

### Skips are findings in waiting

A planned skip is not an optimisation. A filtered check and a check whose evidence nobody gathered both appear in
the plan, and therefore in the report, with the reason they did not run. A report that silently omits what it did
not do cannot be audited, and "we didn't look" is exactly the fact a reader needs.

### Precedence between the two

Category first, evidence second. A check excluded by `--category` is out of scope, so reporting it as missing
evidence would offer the wrong reason: the evidence is absent _because_ the check was never in scope. Offering the
wrong reason is worse than offering none.

---

## 4. The skip taxonomy

Five reasons, in two families. The distinction that matters is **whose problem** a skip is.

| Reason                  | Producer     | Meaning                                               | Blocks? |
| ----------------------- | ------------ | ----------------------------------------------------- | ------- |
| `filtered`              | planner      | Excluded by the caller's category selection           | No      |
| `evidence-not-gathered` | planner      | Nobody gathered a group the check declared            | No      |
| `precondition-failed`   | orchestrator | A check this one depends on produced no verdict       | No      |
| `unable-to-evaluate`    | runner       | The run budget was spent before the check could start | No      |
| `disabled`              | caller       | Turned off by policy or configuration                 | No      |

None of them blocks, and that is deliberate. A skip exists **because** something else did not pass, and that failure
is already in the same report. Counting the consequence as well would report one condition as several — the collapse
the whole diagnostics chain exists to prevent.

> `CheckSkipReason` in `core/application/checks.ts` has two members — `precondition-failed` and `input-unavailable` —
> and the engine's five plan reasons map onto them. The vocabulary is smaller than the plan's on purpose: a report
> consumer needs to know whether to look at the project or at the tool, and the sentence beside the status carries the
> specific cause.

---

## 5. Preconditions

A check declares at most one `precondition`. It runs only when that gate produced a **verdict**.

| Gate status            | Dependent runs?          | Why                                                        |
| ---------------------- | ------------------------ | ---------------------------------------------------------- |
| `passed`               | Yes                      | The gate looked and said something                         |
| `warned`               | Yes                      | Advice is still an answer                                  |
| `failed`               | No — skipped, gate named | A consequence reported as a second failure hides the cause |
| `skipped`              | No — skipped, gate named | Nothing was observed                                       |
| Absent from the report | No — skipped, gate named | The gate was filtered out of this run                      |

The cascade is transitive: if `A` fails, `B` (which requires `A`) is skipped, and `C` (which requires `B`) is
skipped with `B` named. One broken condition produces one failure and a chain of skips — never a chain of failures.

The rule is implemented as a `Map<CheckId, CheckVerdict>` carried through the walk, so a lookup is O(1) and the
report is not scanned per check.

---

## 6. Bounds and the run budget

Two numbers, and they do different jobs.

| Boundary        | Governs                               | Where                               |
| --------------- | ------------------------------------- | ----------------------------------- |
| Per-check bound | Whether a check is reported as _slow_ | `policy.ts`, by category            |
| Run budget      | Whether the next check is **started** | `policy.ts`, one number for the run |

### A bound is measured, not enforced

A synchronous function cannot be pre-empted. JavaScript will not interrupt it, and wrapping it in `Promise.race`
would only stop _waiting_ while the work carried on unobserved — reporting a resource as freed when it is not.

So the engine does the two things it honestly can: it measures each check against its bound and logs the overrun,
and it refuses to _schedule_ a further check once the budget is spent. The bound on anything genuinely
interruptible — a network probe, a bounded loader invocation — belongs to the gatherer that performs it, where a
real timer and a real abort signal exist.

### Resolution order

```
check's category bound  →  policy default  →  clamp to MAX_CHECK_TIMEOUT_MS  →  clamp to remaining run budget
```

There is no per-check override: `CheckDefinition` has no such field. The category is the only knob the catalogue
offers, and adding a second one would give one concept two sources.

### The deadline's invariant

`deadline.ts` is pure arithmetic and holds no timers. For a bounded deadline:

```
elapsed(now) + remaining(now) === budgetMs     for every reading, including a nonsensical one
```

Both clamps exist to keep that true: `remaining` is floored at zero, because negative time is not a fact, and capped
at the budget, because a clock reading from before the anchor must not mint time the caller never granted. Without
the upper clamp a bogus reading could hand a check more budget than the run has.

---

## 7. Isolation and failure

| What happened                | Outcome                                                                | Why                                                                                    |
| ---------------------------- | ---------------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| Check returns `pass`         | `passed`                                                               | The condition holds                                                                    |
| Check returns `warn`         | `warned`, with the finding untouched                                   | Advice                                                                                 |
| Check returns `fail`         | `failed`, with the finding untouched                                   | Only reachable from an `error`-severity check; the catalogue test holds that invariant |
| Check throws                 | `skipped`, `input-unavailable`, explanation says it is a defect in QAT | Not `failed` — the project did nothing wrong. Not `passed` — nothing was observed      |
| Budget spent                 | `skipped`, `unable-to-evaluate`                                        | "We did not look", said in words                                                       |
| Catalogue contradicts itself | **throws** `DiagnosticCatalogueError`                                  | See below                                                                              |

### Why a contradictory catalogue throws

`CheckOutcome.check` is a `CheckId`: a closed union of catalogue identifiers. There is no legal identifier for "the
engine itself", so a plan defect cannot be expressed as an outcome. Fabricating one would not compile; borrowing a
real check's id would blame a user's project for our bug.

Throwing is therefore the only honest option, and it matches the catalogue's own convention: `present()` and
`requireFact()` throw for the same class of mistake. Planning happens before the walk, so a contradicted catalogue
never produces a half-executed run whose report looks almost complete.

---

## 8. Aggregation

`summarise` is the only producer of the counts, and `blocksRun` is the only definition of blocking outside core's
`isBlocked`.

- **Counts.** One pass over the frozen outcomes. Every outcome lands in exactly one status bucket, one severity
  bucket and one category bucket, so `sum(byStatus) === total` holds by construction rather than by review.
- **Blocking.** `failed` _is_ the blocking condition — the catalogue test guarantees only an `error`-severity check
  can produce one, so there is no per-finding flag to read.
- **Strict mode** is applied by `blocksRun(report, { strict })`, at report level. Whether a warning is unacceptable
  is a property of the _run_ — CI may say yes where a laptop says no — and putting it on an outcome would give
  "blocking" two meanings.

There is no comparator, and that is deliberate: the report arrives in declaration order (§3), so ordering belongs to
the catalogue, not to a sort at the end.

---

## 9. What the engine must never do

- **Render.** No `console`, no formatter, no stream. `src/cli/output/` owns every character a user sees.
- **Touch the world.** No filesystem, no process, no network. Gathering is a command-level workflow that hands over
  `CheckFacts`.
- **Contain a check's logic.** The engine coordinates; it does not know what any check decides.
- **Retry.** A flaky diagnostic that retries hides the flakiness it exists to report.
- **Invent an identifier.** Every outcome names a check the catalogue declares.

The first two are enforced by architecture tests over `src/diagnostics/engine/**`: an import of `cli/**` or of
`checks/rules/**` from the engine fails the build.

---

## 10. Adding a check

1. Add the identifier to `CheckId` and the category to `CheckCategory` in `core/application/checks.ts`.
2. Add the definition to the catalogue in `src/diagnostics/checks/rules.ts`: id, category, title, purpose,
   procedure, `requires`, optional `precondition`, severity, and at least one attributed scenario.
3. Add a policy bound for its category if the category is new — the policy record is total, so a missing entry is a
   compile error.
4. The engine needs no change. The registry validates it at composition; the planner orders and filters it; the
   runner measures it; the orchestrator aggregates it.

A check that needs evidence nobody gathers is a legitimate intermediate state: it reports itself skipped, naming the
group, until its collector lands.
