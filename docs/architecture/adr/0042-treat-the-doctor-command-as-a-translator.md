# ADR-0042: Treat the doctor command as a translator

Date: 2026-12-01

## Status

Accepted

## Context

The health-reporting command grew inside the CLI entry point. It assembled the application, imported the diagnostics
implementation directly, decided what each option value meant, decided what each finding meant, and decided what the process
should exit with — all in one function, none of it reachable by a test that did not drive a whole run.

Three separate decisions were tangled in it:

- **What an option value means.** Category names were validated against a list written in the command, and that list held seven
  names the catalogue has never declared while omitting all eight it has. The help text advertised a filter that selected
  nothing, and every real category was refused as unknown.
- **What a finding means.** Blocking, warning and informational were interpreted where they were printed rather than where they
  were produced, so the terminal and the machine-readable document were two opinions about one report.
- **What the process exits with.** The mapping was an inline ternary over a code that already had a mapping in the error model.
  A pipeline branches on that number alone, and the only way to test it was to run the command.

A layering rule now restricts `cli/` to `core/application` and `core/domain`. The report's shape is published by
`core/application/checks.ts`, and the wiring that produces it — catalogue, engine, aggregation — lives in the composition root
and is reached through one port member.

Two outputs of one run must agree: terminal text for a person, a JSON document for a pipeline. And two guarantees must hold
regardless of what is found: the command changes nothing on disk, and it never executes the project's tests.

## Decision

We will treat the command as a translator and nothing else. It performs five steps in a fixed order and owns none of them:
validate the options, resolve one project directory through the shared resolver, call exactly one application service, render
the resulting report once through one renderer, and map that report to one exit code.

Three consequences follow directly, and each is part of this decision rather than a separate one:

- **It holds no diagnostic logic.** No check, threshold, filename, ordering rule or aggregation lives in the command layer. What
  it needs is on the application contract; if a need is not there, the answer is a port member, not an import.
- **It holds no presentation policy.** Widths, colour capability, status wording and severity tone live in the renderers, which
  are pure functions over the report. The command receives a string and hands it to the output port.
- **It adjudicates no errors.** A usage error and an application error both propagate to the CLI bootstrap, the single place
  that maps an error category to an exit code and renders it.

The one rule that stays, because it is too consequential to be incidental, is the status decision: a blocked run exits
non-zero, an unrepresentable assessment code becomes an internal defect, and a test-suite failure is never claimed. That rule is
a named function with a test that is exhaustive over the documented codes, not a ternary in a longer method.

## Consequences

**Easier**

- The rule that decides what a pipeline sees is testable without a run, exhaustively, over every documented code.
- The terminal output and the JSON document are produced from the same report and the same aggregation, so they cannot
  disagree about a run.
- Replacing a renderer, adding a format or changing a message touches no command code.
- The command is testable against a fake application: no filesystem, no engine, no interpreter.
- An import that would let a handler perform part of a diagnostic run now fails the build instead of surviving review.

**Harder**

- Every user-visible decision needs a home outside the command, so what looks like a one-line change is a two-file change.
- Convenience output is gone: there is no place to print a progress line or a hint without routing it through the output port,
  and the command has no such call. Anyone wanting one has to design it rather than drop it in.
- The report shape must be published on the application contract, so a field only this command wants has to be a deliberate
  publication rather than a reach across layers.
- Two presentation paths briefly existed side by side — one in the output layer, one in the command's own folder — and only one
  may be wired in. A reviewer has to reject the second rather than tolerate it, which is more work than either writing or
  deleting it.
- A test seam the command genuinely needs has to be added to the application or output contract, which is wider than adding a
  local option.

**Neutral**

- The command file is shorter; the logic lives in more files, which is a change of address rather than a change of volume.
- Exit codes remain those of the existing error model, so nothing downstream of the process changes.
- Interruption still produces a partial report rather than a truncated one: the signal reaches the engine, which stops at a
  check boundary, so the translator never has to know about cancellation.

<!--
Draft note, to be removed on acceptance: the presentation-path duplication described under "Harder" is still open. Until one path
is deleted, this record describes the intent and not the current state of the folder.
-->

## Options considered

| Option                                                                      | Why not                                                                                                                                                                                                                |
| --------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Let the handler import the engine and print what it computes                | A handler that can run part of a diagnostic can publish a report that never happened, and the import looks as innocent as the ones that are allowed. It also breaks the dependency rule the rest of the CLI depends on |
| Have the handler return the report and let the entry point render it        | The entry point would accumulate per-command knowledge, and the output format is a command's own contract — a global renderer cannot honour `--format` without learning every command's shape                          |
| Keep the exit decision as an inline ternary                                 | It is the one number a pipeline branches on, and inline it can only be tested by running the command, on a machine whose interpreter may itself fail a check                                                           |
| Keep the ternary and test it by driving a whole run                         | Slow, and machine-dependent: the runtime check reads the real interpreter, so the test would encode a verdict rather than a rule                                                                                       |
| Publish the renderers from the command folder and render inside the handler | Puts formatting policy in the layer that is supposed to hold none, and makes the terminal output untestable without capturing a stream                                                                                 |

## References

- `src/core/errors/exit-codes.ts` — the category-to-code contract the status decision delegates to
- `src/cli/output/index.ts` — the two-stream split and the list of what a command may write
- `src/app/composition.ts` — where the engine, catalogue and aggregation are wired, and the only place that names them
- `src/core/application/checks.ts` — the report shape the command is allowed to see
- The lint rule restricting `cli/` to `core/application` and `core/domain`
