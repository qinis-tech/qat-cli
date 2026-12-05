# ADR-0048: Build Cypress arguments as annotated tokens instead of a command string

Date: 2026-12-03

## Status

<!--
One of: Proposed · Accepted · Deprecated · Superseded by ADR-NNNN

Proposed    — written, not yet agreed. The record exists so the argument has a home.
Accepted    — in force. Superseding it requires a new record, not an edit here.
Deprecated  — no longer relevant; nothing replaced it.
Superseded  — replaced. Name the replacement, and link it.
-->

Accepted

## Context

A run is described by a validated request: browser and channel, a headless or interactive
mode, a specification selection, an optional configuration file, two overridable settings, and
a small set of approved extra flags. Turning that description into a Cypress invocation is the
last step before a process exists, and the first step at which a mistake becomes invisible:
the run starts, produces output, and differs from what was asked for.

Four facts about the environment shape the problem.

**The argument vector reaches the operating system as a string boundary.** Child processes
are started with an array, but downstream readers are not: log lines, error messages, shell
history and `ps` all see text. Anything that composes arguments into a string before that
boundary has already lost the distinction between a value and syntax. On Windows the pressure
is worse, because the customary launcher is a `.cmd` shim that only runs under a shell, and a
shell reinterprets `&`, `|`, `^` and `%VAR%` inside argument values.

**Argument values are world-readable.** On a shared host, `ps` and `/proc/<pid>/cmdline` show
a process's arguments to any user. They do not show its environment block. A URL or a token
placed in the vector is therefore disclosed to more readers than one placed in the
environment, with no functional benefit.

**Some values cannot be represented unambiguously.** Cypress joins multiple specifications
with commas and splits `--spec` on the same character, so a selector containing a comma is
two selectors. Several flags are already owned by typed request options — `--spec`,
`--browser`, `--config`, `--env`, `--record`, `--key` — and accepting them as raw input would
give one fact two sources, with the later one winning silently.

**Some combinations cannot work at all.** Parallel execution requires recording; recording
requires a record key; dashboard labels without recording are accepted by the framework and
have no effect. Each of these currently surfaces as a framework error after a process has
started, or not at all.

Prior records that constrain this one: the request is a validated, sealed value (ADR-0043);
an attempt carries derived status rather than asserted status (ADR-0044); a non-zero exit code
is a result, not an error (ADR-0007); user-facing results go to standard output while
everything else goes to standard error (ADR-0015); the adapter is a pure interpreter with a
single I/O seam (ADR-0045) and is launched through the running Node runtime rather than a
platform shim (ADR-0047).

## Decision

We will represent a Cypress invocation as an ordered list of annotated tokens — each carrying
its role, its origin (constant, request field or approved extra), its sensitivity, and the flag
it belongs to — assembled by pushing whole tokens and ordering them by a published role order.
We will derive each flag at most once from exactly one typed request option; validate every
value against a grammar for its kind; refuse, rather than reinterpret, any value that cannot be
expressed unambiguously; keep the approved-flag allow-list and the reserved-flag ownership
table in the execution domain rather than in this module; and provide four read-only surfaces
over the same tokens — the spawn argv, a masked inspection, a one-line description, and a
fingerprint — so that no consumer has to re-derive or re-render the vector. No code path in
the module will concatenate two tokens into a string.

## Consequences

<!--
What becomes easier and what becomes harder. Both. Always.

Group them as Easier / Harder / Neutral. The Harder list is the one a future
reader needs, and the one that is almost always too short.
-->

**Easier**

- Redaction is a property of the token, so a future credential-bearing flag cannot leak by
  being forgotten in a list of known secret flags.
- The fingerprint hashes masked tokens, so two runs that differ only in a secret are
  indistinguishable to an auditor while any real change to the launch changes the identity.
- Tests assert tokens and roles instead of whole command strings, so a failure names the
  offending element rather than the joined result.
- The duplicate rule has exactly one home: extras. Every other flag is derived once, so a
  repeat cannot arrive anywhere else.
- Conflicts that the framework would report late — parallel without recording, recording
  without a key, dashboard labels without recording — are reported before a process exists.
- The mapping table is data, so documentation renders the same constant the code reads.

**Harder**

- Supporting a new flag is four edits rather than one: a mapping row, a grammar or value
  pattern, a case in the builder, and tests. That is intended friction, but it is friction.
- There are now two issue catalogues to keep coherent: one fine-grained code per rule in this
  module, and a coarse class per family on the adapter port. The translation between them is a
  single function, but the reader who wants the individual reason must know where to look.
- Pairing in the inspection surface is positional: a value that begins with `--` is not
  attached to the flag before it. No supported grammar produces such a value today, and a
  relaxation of the approved pattern would have to revisit the rule.
- Masking and description summarisation are per-role decisions. A new role with an unusual
  value shape silently gets the generic treatment until someone notices.
- Values passed out of band — the base URL and every secret — are invisible in the vector, so
  debugging an invocation means reading the environment summary rather than the argv alone.
- The published role order and the mapping table are data that must be maintained together;
  the contract test catches divergence between code and table, not between table and intent.

**Neutral**

- The module performs no I/O, so it remains testable from literals; the byte ceiling it
  enforces is a constant here until it moves into the shared limits table.
- Nothing sensitive is emitted as an argument today, so the sensitivity mechanism is exercised
  only by tests. It exists before it is needed, which is the point.
- `--record`, `--env` and the reporter flags remain reserved rather than generated, because the
  request cannot yet describe recording, per-test environment values or reporter configuration.

## Options considered

<!--
OPTIONAL — delete this section if there was genuinely one option.

Record each rejected option and the single reason it lost. This is what stops
the same proposal returning every eighteen months with a new name.
-->

| Option                                                       | Why not                                                                                                                                                                                                                        |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Build a `string[]` directly, as the adapter previously did   | No place to record role, origin or sensitivity, so every consumer re-derives meaning from token spelling; masking and summarisation become per-call-site guesses.                                                              |
| Compose a single command-line string and hand it to a shell  | Hands argument values to a parser that treats them as syntax, which is the injection surface this record exists to remove.                                                                                                     |
| Delegate to a third-party Cypress option builder             | It would own the allow-list and the reserved-flag policy, which are contract decisions recorded in ADR-0043, not library defaults; and it would reintroduce a dependency at the exact boundary we are keeping dependency-free. |
| Validate in the adapter's planning step and emit raw strings | Splits one decision across two modules: the planner would need the grammars, and the builder would lose the ability to refuse what it cannot express.                                                                          |

## References

<!--
OPTIONAL — links to standards, upstream issues, measurements, or prior art.
-->

- ADR-0007 — treat a non-zero exit code as a result, not an error.
- ADR-0015 — send every message to standard error and only results to standard output.
- ADR-0030 — model an environment as a typed profile rather than a map of variables.
- ADR-0043 — model the execution request as a validated, immutable value.
- ADR-0044 — derive the execution status from observed process facts.
- ADR-0045 — keep the Cypress adapter a pure interpreter with a single I/O seam.
- ADR-0047 — launch the CLI through the running Node.js runtime instead of the platform shim.
- Node.js `child_process` documentation: `shell: false` and argument-array invocation.
- Microsoft documentation on the Windows command-line length limit, and POSIX `ARG_MAX`.
