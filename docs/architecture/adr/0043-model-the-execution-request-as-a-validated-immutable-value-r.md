# ADR-0043: Model the execution request as a validated, immutable value resolved before the process starts

Date: 2026-12-03

## Status

Accepted

## Context

A run needs about a dozen inputs, and they come from three places that each know only part of the answer. The command
line knows what was typed for this invocation. The configuration resolver knows what the project committed — the
configuration file path, the output directories, the environment the profile names. The environment resolver knows what
that profile resolves to, including secret material it must never print. Nothing in the codebase produces one complete
description of a run.

The gap is already visible in shape rather than in incidents. `FrameworkAdapter.execute` takes an `ExecutionRequest`, and
the domain's `ExecutionRequest` has no place for framework-specific validated detail: no configuration-file path, no
argument list, no notion of an approved flag. Today that leaves two unappealing routes — the adapter re-reads
configuration, or the shared type grows a Cypress-shaped field — and the second is worse, because every consumer of a
result would then depend on the adapter it is meant to be independent of.

The same gap shows up as fragility in the assembly. The composition root carries a comment on a single line — the
projection that unwraps a loaded document from its bundle — because getting it wrong is silent: a version gate handed a
bundle finds no version and skips itself, a schema handed one reports every required field as missing, and both produce a
plausible-looking result. That is a small instance of a general problem: layers that hand each other partially-shaped
values and rely on the receiver to know which part it was given.

Three constraints bound any answer. The layer that decides must not perform I/O, or every refusal test needs a project
fixture. The framework's vocabulary must not reach the shared domain. And a refused run must cost nothing, because the
expensive step it precedes is a child process.

## Decision

We will describe a run as one value, produced before any process exists, by a four-stage pipeline: resolve, validate,
seal, hand off.

- **Resolve** chooses each option from `user option` → `resolved configuration` → `built-in default`, and records the
  winning layer per option. Only omissions are defaulted; a supplied `0`, `false` or empty list is a decision.
  Selections are replaced, never merged. A resolution that arrived from the environment layer is carried by reference
  rather than recomputed, so the tool keeps exactly one redaction path.
- **Validate** treats the resolved shape as a schema: one rule per concern, every rule runs, and the result is an array
  of issues rather than an exception.
- **Seal** deep-freezes the value. Changing a run means building a new one.
- **Hand off** projects it onto the framework-agnostic `ExecutionRequest` at the seam.

The value is framework-specific and lives in `src/execution`. The pipeline performs no I/O: time is an injected port, and
the project's configuration arrives as a narrow projection produced at the boundary, so the contract is constructible
from literals in a test.

## Consequences

**Easier**

- A refusal is cheap and testable. Forty-odd issue codes, each with a rule and a test, and no fixture: the integration
  test for "invalid input launches nothing" asserts that the project directory and the repository are unchanged.
- The adapter receives a value it can trust. It does not resolve a path, apply a default or decide a mode, so
  framework-specific behaviour is the only thing it contains.
- A run can be explained after the fact. Provenance answers "why is it headless" and `BaseUrlSource` answers "why is it
  talking to staging" from the record, rather than from log archaeology.
- Adding an option is a compile-time-driven change: an option key (provenance is a total map over them), a defaults row
  or an explicit entry in the "no default" list, an issue code, a rule.

**Harder**

- **Two contracts for one concept.** `CypressExecutionRequest` and `ExecutionRequest` both exist, joined by a projection
  function, and a reviewer has to understand why. The projection can also lose detail quietly: the browser channel
  already does, deliberately, and only a comment says so.
- **Precedence now has two instantiations.** The configuration model has five rungs; run options have three, with the
  environment and profile rungs absent for stated reasons. A reader who learns one will assume the other, and the reason
  the run options have no environment rung lives in prose rather than in a mechanism.
- **The pipeline is not reusable by a second framework.** The shared `ExecutionRequest` is; the validated contract is
  not. A second adapter needs its own contract, or a generalisation of this one that has not been designed.
- **Two tables of defaults, kept apart by a rule.** The schema defaults output paths while parsing; the execution table
  defaults run options. Nothing in the code prevents a field being defaulted in both places — a paragraph in the
  precedence document does, and paragraphs are not tests.
- **Thirty-six issue codes are user-facing surface.** Writing them is cheap. Keeping them in step with the guidance a
  command shows, and wording them consistently, is not, and that work now has a home that must be maintained.
- **Freezing forbids post-hoc annotation.** A retry cannot stamp the request it retried; it builds a new one, so "the
  same run, second attempt" is a new value with a new timestamp and a caller that has to correlate them.
- **Fields that depend on each other do not fit a table of constants.** The termination grace must be shorter than the
  budget, so shortening only the budget produces a refusal. The table cannot express the dependency, so a caller has to
  shorten both.

**Neutral**

- One more module boundary to police, with one more lint rule: the execution domain may import the shared domain and
  nothing else from `src/`.
- Provenance adds a field to every persisted record, permanently, and it will outlive the code that wrote it.
- The absence of a run command means the builder is not yet reachable from the command line; the wiring is one line and
  is reviewed with its caller.

## Options considered

| Option                                                    | Why not                                                                                                                                                               |
| --------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Let the adapter read configuration itself                 | Two places able to answer "which browser", disagreeing mid-run when nothing can be reported cleanly — and an adapter that cannot be tested without a project          |
| Pass raw CLI tokens through to the adapter                | No defaults and no validation before launch, which puts framework-specific validation at the last possible moment: after the process exists                           |
| Widen the shared `ExecutionRequest` with framework fields | Every consumer of a result would depend on the adapter it is meant to be independent of, and the domain would learn one framework's vocabulary                        |
| Validate at the start of the run service                  | The rules become reachable only through something that also spawns, so testing a refusal needs a fake adapter and a fake repository for a decision that needs neither |
| A mutable request with setters                            | A contract that can be broken after validation without a compile error, and "this run's description" becomes a session rather than a value                            |
| Record provenance only in log lines                       | Log archaeology, and it vanishes from machine-readable output — the record could not be reconstructed without the log                                                 |

## References

- ADR-0007 — a non-zero exit code is a result, not an error. The same reading applied to a refusal.
- ADR-0011 — separate dependency assembly from the CLI entry point. Why the builder is injected rather than imported.
- ADR-0027 — apply defaults only to omitted fields. Applied here to a second family of settings.
- ADR-0031 — resolve one approved override rather than merging configuration. Why selections are replaced.
- ADR-0032 — skip a check whose precondition failed. The ordering rule behind "no grace comparison against an invalid
  budget".
- ADR-0037 — project the configuration pipeline into a non-throwing inspection. The precedent for a schema that returns
  issues.
- `docs/architecture/execution-request.md`, `docs/architecture/configuration-precedence.md`,
  `docs/architecture/module-boundaries.md`.
