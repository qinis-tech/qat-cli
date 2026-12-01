# The `qat doctor` command

What the command does, what it may never do, and where each rule is enforced. Written for whoever changes it next — including
whoever that is six months from now, having just been surprised by a failing test.

The command's whole job is five steps in a fixed order:

```
validate options → resolve the project directory → run the diagnostics
                 → render once → return one exit code
```

Everything below is an argument about why those five steps live where they do.

---

## 1. File map

| File                                   | Owns                                                                                             | May not                                                    |
| -------------------------------------- | ------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- |
| `src/cli/commands/doctor/contract.ts`  | The command as data: name, usage, arguments, option table, examples, and the closed vocabularies | Contain behaviour, or import the diagnostics layer         |
| `src/cli/commands/doctor/options.ts`   | Every option rule: narrowing, validation, aggregation of issues                                  | Touch the filesystem, or ask whether a directory exists    |
| `src/cli/commands/doctor/handler.ts`   | The five steps, and nothing else                                                                 | Render, decide a finding's meaning, or catch an error      |
| `src/cli/commands/doctor/exit-code.ts` | The status rule, as a function that can be tested without a run                                  | Compute an assessment's code (that is `exitCodeFor`'s job) |
| `src/cli/output/doctor/layout.ts`      | Geometry, the status and severity tables, tone painting, wrapping                                | Know that a stream exists                                  |
| `src/cli/output/doctor/findings.ts`    | One outcome as lines: header, code, explanation, evidence, remedy                                | Decide what is healthy                                     |
| `src/cli/output/doctor/summary.ts`     | Counts, the run's verdict, the "nothing was verified" caveat                                     | Recount anything                                           |
| `src/cli/output/doctor/json.ts`        | The machine-readable document and its schema version                                             | Print commentary alongside it                              |

The sibling `src/cli/commands/doctor.ts` is a one-line re-export, so `commands/index.ts` stays a plain list of definitions and this
folder can be reorganised without touching the registry.

---

## 2. Layering

A command may depend on `core/application` and `core/domain`. It may **not** import `diagnostics/**`, and a lint rule enforces
it. That is not ceremony: a handler allowed to import the engine directly could run four of the nine steps a diagnostic needs and
print a report that never happened, and the import would look as innocent as the ones that are allowed.

Consequences worth knowing before you add an import:

- **The report type comes from the port.** `DoctorReport`, `CheckOutcome` and `CheckSummary` are published by
  `core/application/checks.ts`; the model that defines them lives in the diagnostics layer, which the command never names.
- **The renderers take values, not services.** `findings.ts` receives an outcome; it does not fetch one.
- **Wiring** — catalogue, engine, summary, evidence gathering — happens in `src/app/composition.ts` and is reached through
  `application.doctor`. If you find yourself needing something the port does not expose, the answer is a port member, not an
  import.

---

## 3. Options

Declared once in `contract.ts`, validated once in `options.ts`, read once in `handler.ts`. Three rules:

**The handler narrows; the parser decides.** `commandOptions` is typed `unknown`, so the handler converts it into the shapes
`options.ts` accepts (`readString`, `readFlag`, `toStringList`). Those helpers do not decide whether a value is _valid_ — that
happens in `options.ts`, in one place, so the message and the hint cannot disagree with the rule.

**One validator, never two.** An earlier revision carried a `selectCategories` in the handler _and_ category handling in
`options.ts`. Two validators for one flag means the rule can be corrected in one of them. If you need a new option validated,
add it to `options.ts` and delete anything the handler was doing about it.

**The category vocabulary is the engine's.** `DOCTOR_CATEGORIES` is `Object.values(CheckCategory)`, not a list written out. The
command once declared seven plausible names the catalogue had never heard of, and `--help` advertised a filter that selected
nothing. Deriving it means a category cannot exist in one place and not the other.

**Output-format precedence** lives in one expression:

```ts
const json =
  explicitFormat === undefined
    ? options.json === true
    : explicitFormat === "json";
```

An explicit `--format` wins; `--json` supplies the format only when nothing more specific was asked for. The reverse would make
`--format pretty --json` silently ignore the format.

**Validation precedes resolution.** A mistyped flag is refused before the directory is read, so the message is about the flag
rather than about a path the reader would then go and investigate instead. `tests/e2e/doctor.test.ts` asserts exactly that.

**Everything is aggregated.** Five bad options produce one error carrying five issues, because a user who mistyped two flags
should not have to run the command twice to discover the second.

---

## 4. Exit status

Three rules, in `exit-code.ts`:

1. **An unrepresentable assessment code lands on `Internal`.** `Internal` because QAT itself failed; `TestsFailed` because a
   health check never executes anything, so an assessment claiming a test failure is a defect in this program rather than a fact
   about a project — and passing it through would tell a pipeline the repository's tests failed when no test ran.
2. **A blocked run exits with the invalid-input code.** A project that cannot be used as it stands is what category 2 covers.
3. **Otherwise the assessment's code stands, unchanged.** This layer explains the verdict; it does not reword the reason for it.

The rule is a function rather than a ternary because a ternary cannot be tested without driving a whole run, and this is the one
decision where being quietly wrong means a CI job investigates the wrong repository. `tests/unit/cli/commands/doctor/exit-code.test.ts`
is exhaustive over `Object.values(ExitCode)` — a sixth code is exercised without an edit there.

The handler's final line delegates:

```ts
return exitCodeForDoctorRun({
  blocking: run.blocking,
  assessmentCode: exitCodeFor(run.assessment),
});
```

If you ever see that ternary reappear in the handler, the tested rule and the shipped rule have become two rules.

---

## 5. Output

**Two streams, two jobs.** Standard output carries the result; standard error carries everything else. A command that found
something to say writes to the first and leaves the second empty — which is how a caller distinguishes "this command has
something to tell me" from "this command broke". A project condition is never an error, so it is never written to stderr.

**Two formats, one producer each.** `pretty` is human-readable lines; `json` is the document under `--json` or `--format json`,
and nothing else is written to standard output in that mode. A banner, a progress line or a trailing hint breaks every consumer,
including `| jq`.

**Colour is decoration, never information.** The status word is always printed, so a piped log, a CI transcript and a
colour-blind reader all receive the same information. Colour is applied after wrapping — measuring a painted string is how
layouts go ragged — and the capability decision is made once, by `resolveColourPreference`, and passed in. A layout that
re-reads `NO_COLOR` is a second authority for one decision.

**Narrow terminals lose columns, never facts.** Below the table threshold the severity moves onto a detail line rather than
disappearing.

**Nothing is invented.** Every line comes from the value being rendered. A skip always prints its reason; a pass with nothing to
say prints a sentence rather than an empty row.

> **Status of the presentation path.** The command currently renders through `output/diagnostics.ts` (`reportLines`,
> `doctorReportLines`) and writes with `reportResult`. The `output/doctor/` folder holds the renderers that were built alongside
> it. **Only one of them may be wired into the handler.** Two producers means the terminal and the JSON document can disagree
> about the same run, which is the failure the two-stream split exists to prevent. Deleting either is the right fix; using both
> is not.

---

## 6. What the command must never do

| Must never                     | Because                                                                                                                                                                                                            |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Write to the project           | A command that silently changed a project is a different command with a different name, and the change happens on the machine where nobody expected it                                                             |
| Create the output directories  | They appear when a run first has something to write. The one write in the dependency graph is the output probe, which removes its own file and reports it if it cannot                                             |
| Execute the project's tests    | The command reports whether a run _could_ start; it never starts one. Asserted two ways: no executable is invoked, and a spec that would leave a marker file leaves none                                           |
| Catch an error                 | A usage error and an application error both belong to the CLI bootstrap, the single place that maps an error category to an exit code. A command that adjudicates its own errors drifts from every other command's |
| Contain rendering decisions    | The renderers are pure functions over the report, which is what lets their output be asserted as text                                                                                                              |
| Hold a private port of its own | Everything it needs is on the application contract; a private port is a second way into the same application, and the fake one is the one the tests would use                                                      |

`tests/e2e/doctor.test.ts` asserts the first three by observation — a content-and-mtime snapshot of the project, a `stat` of the
directory the report just named, and a spec that would leave a file behind if it were ever imported.

---

## 7. Testing

**The split.** Unit tests own the rules: option parsing, the status decision, each renderer's output for a pinned width. The
e2e file owns the command's observable surface: what it reports, what it exits with, what the document contains, which options
it accepts.

**The e2e file must not encode a runtime verdict.** One check compares the _real_ interpreter with `engines.node`, so on a build
whose range excludes the running Node, a clean project legitimately fails. Assertions therefore derive the exit status from the
document (`impliedExitCode`) and assert the runtime report for _agreement_ — whatever verdict it reaches, the version it names
must be the one this process is running. If a case looks surprising, look at `package.json#engines.node`, not at the test.

Four patterns are load-bearing, and each exists because its alternative silently weakens a test:

- **A helper that throws beats an assertion inside a form.** `no-conditional-expect` forbids `expect` under an `if` or in a
  `catch`, and it is right to: an expectation in a branch is one an entire class of run never performs. So parsing and
  narrowing happen in helpers that throw on failure (`captureError`, `requireOptions`, `firstIssue`), and every expectation sits
  at the top level of its case.
- **Filter, then assert the remainder is empty.** `expect(ran.filter(disagrees)).toStrictEqual([])` names the offending rows;
  `expect(ran.every(agrees)).toBe(true)` reports "false is not true".
- **`prose` for sentences, raw lines for placement.** The layout breaks on spaces, so a sentence spanning a line break is not a
  substring of the joined lines. Asserting a sentence against raw lines tests the column width; asserting a command that must
  stay on one line against collapsed whitespace tests nothing.
- **Derive the type, do not restate it.** `ReturnType<typeof parseDoctorOptions>`, `DoctorOptionError["issues"][number]`,
  `DoctorReport["outcomes"][number]` — the same trick the composition root uses, and the reason a rename in another layer costs
  one alias instead of forty assertions.

**One exception is deliberate in the e2e file:** it does import the catalogue (`CHECKS`) to compare counts and identifiers. A
test may know more than the code under test; that is how "every check is accounted for" becomes assertable at all.

---

## 8. Traps worth meeting once here

Each of these cost a round of failing lint or a failing test while this command was built.

| Trap                                                                       | What happens                                                                                                                                  | What to do instead                                                                           |
| -------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| `Array.isArray(value)`                                                     | Narrows to `any[]`, erasing the element type. Every downstream `split`, `trim` and `join` then reads `any` and the unsafe-any rules refuse it | `typeof value === "string" ? [value] : value`, or a typed reader that filters for strings    |
| `String(value)` on an `unknown`                                            | `no-base-to-string`: an object stringifies to `"[object Object]"`, which names neither the typo nor the type                                  | Narrow to a primitive first; describe structures by shape (`"an object"`, `"an array of 3"`) |
| `Object.freeze({ ... })` around arrows                                     | The freeze wrapper breaks contextual typing, so inline callbacks fall to implicit `any`                                                       | Annotate a local (`const layout: Layout = { ... }`) and freeze it after                      |
| `exactOptionalPropertyTypes` with `...(x === undefined ? {} : { env: x })` | Fails unless `x` is a narrowed **const**; an inline call is a fresh expression with nothing to narrow                                         | Hoist to a `const` first                                                                     |
| Index access `list[0]`                                                     | `noUncheckedIndexedAccess` makes it `T \| undefined`, and neither `!` nor `as` is a real narrowing                                            | A helper that throws: `categoryAt(index)` names the setup defect                             |
| `catch` and rethrow                                                        | `preserve-caught-error`: the original is lost, so a cyclic value and a throwing getter become the same sentence                               | `throw new Error(message, { cause: error })`                                                 |
| `new Error(\`${String(error)}\`)`                                          | Loses the stack and invites the stringification rule again                                                                                    | `error instanceof Error ? error.message : "unknown error"`                                   |

---

## 9. Making the four common changes

**Add an option.** Declare it in `contract.ts` (with `flags`, `description`, and the `key` it feeds); validate it in `options.ts`;
narrow it in the handler if the raw type is `unknown`; handle it in `run`. Then add one case to
`tests/unit/cli/commands/doctor/options.test.ts` for each of: valid, invalid, absent.

**Add a check.** It belongs in the catalogue (`src/diagnostics/checks/`), not here. A command that grew a check would be running
part of the engine itself. If the check needs evidence the gatherer does not collect, add a collector; if it needs a machine fact
the application does not expose, add a port member.

**Change a message.** Change the renderer, then the unit test that pins it. If the message is also a `remediation`, change it in
the guidance catalogue so the terminal and the document cannot disagree.

**Change the JSON document.** `json.ts` owns the projection field by field — deliberately, so an addition is a decision somebody
made rather than a side effect of a spread. Bump `DOCTOR_REPORT_SCHEMA_VERSION` only when a consumer would have to change;
additive fields go in without a bump.

---

## 10. Where each invariant is asserted

| Invariant                                                     | Test                                                                           |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------ |
| A blocked run exits non-zero; `TestsFailed` is never returned | `tests/unit/cli/commands/doctor/exit-code.test.ts`                             |
| Options are validated once and aggregated                     | `tests/unit/cli/commands/doctor/options.test.ts`                               |
| The category vocabulary is the catalogue's                    | `options.test.ts`, and the unknown-category case in `tests/e2e/doctor.test.ts` |
| Colour never changes visible text                             | `tests/unit/cli/output/doctor/findings.test.ts`                                |
| Narrow terminals move a column rather than dropping a fact    | `findings.test.ts`, `summary.test.ts`                                          |
| Totals reconcile with outcomes                                | `summary.test.ts`, `tests/e2e/doctor.test.ts`                                  |
| The report is the only thing on standard output               | `tests/e2e/doctor.test.ts`                                                     |
| Nothing on disk changes, and no test is executed              | `tests/e2e/doctor.test.ts`                                                     |
