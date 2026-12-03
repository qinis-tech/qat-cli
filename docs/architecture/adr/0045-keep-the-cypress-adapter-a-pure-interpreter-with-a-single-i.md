# ADR-0045: Keep the Cypress adapter a pure interpreter with a single I/O seam

Date: 2026-12-03

## Status

Accepted

## Context

The execution layer can describe a run as a validated request and record one as a sealed attempt, but
nothing in the program yet invokes Cypress. The module that does will sit between two fully specified
contracts and will, by default, absorb everything within reach: it is one line from reading the
project's configuration, one line from resolving an environment profile, one line from printing a
result, and one line from writing a row.

Three facts made that drift likely rather than hypothetical.

**Two neighbouring layers already own the questions an adapter would be tempted to answer itself.**
Installation detection, version resolution and executable resolution exist in the project layer and are
already exercised by the project checks; QAT's configuration is discovered, loaded and validated
elsewhere; the supported version range is declared in one module and compared by a shared engine that
also serves the runtime and package-manager checks. A second implementation of any of those would not
fail loudly — it would disagree quietly, and the disagreement would present as a project that passes
`qat doctor` and refuses to run.

**The approved process utility reports less than a record needs, and reports failures as exceptions.**
It returns a monotonic duration and no wall-clock labels. It throws for a timeout, a cancellation and a
signal death, and returns non-zero exits as data. It also merges its `env` argument over `process.env`
rather than replacing it, and it hardcodes the delay between its termination signal and its force kill.

**Two boundaries are security-relevant rather than organisational.** A process argument vector is
readable by other users on the host through `ps` and `/proc`; an environment block is not. A child
process that inherits the caller's environment receives every credential in the caller's shell, and
Cypress uploads artefacts to a dashboard when recording is enabled.

At the time of this decision the relevant shapes are: `ExecutionOptions.retries` is required while
`terminationGraceMs` is optional; resolved secret material arrives in a `ResolvedSecrets` container
whose only value accessor is named for the framework adapter; and the request deliberately carries an
absolute project root, a resolved configuration file path and an absolute budget, so nothing downstream
needs to re-derive them.

## Decision

We will define the adapter as **a port of three operations — interpret, plan, run — implemented by one
file per operation**, where `interpret` and `plan` are synchronous and free of side effects, and `run`
reaches the world only through an injected invoker.

The adapter will not parse command-line input, discover configuration, resolve environment profiles,
format output, classify outcomes or store history. It receives evidence the project layer gathered, a
request the request pipeline validated, spec patterns resolved by the layer that owns the spec
vocabulary, and a support verdict produced by the shared version engine.

Values that could be sensitive will travel in the child environment and never in the argument vector,
the child will receive an environment assembled from an allow-list rather than inherited from the
parent, and a plan will carry a printable fingerprint computed over the command, arguments, working
directory and environment variable **names** only.

A refusal will be a value, not an exception, and will mean exactly one thing: nothing was launched.

## Consequences

**Easier**

- The whole adapter is testable with literals. No Cypress installation, no spawned process, no
  temporary directory, no clock: interpretation and planning are pure, and the one effectful operation
  takes its invoker as an argument.
- Changing framework flags or the child's environment has one place to change, and the argument vector
  is compared literally in a test, so an ordering change fails the suite rather than shipping.
- A launch can be audited after the fact from a fingerprint that reveals no value, and two runs that
  differ only in a credential are deliberately indistinguishable to that audit.
- A second framework is an added adapter rather than a conditional inside this one.
- Refusals cannot lose a run: a refusal is bridged into a not-started attempt, so history has no holes
  and a refused launch is distinguishable from a run that never existed.

**Harder**

- The wiring cost moved outward. Every caller must now assemble what the adapter is not allowed to
  fetch — the ambient environment, the spec patterns, the support verdict, the invoker — which is why
  the composition root grew a member rather than a helper.
- The contract file is now a published surface. It is exported from the application barrel, and the
  module's exclusion list needs maintaining whenever an adapter helper is added, because a helper
  exported "in case someone needs it" is the boundary eroding.
- No live output. A feature that streams a run to the terminal cannot be added as a callback here; it
  has to be a port over the process utility, which is more work than it looks.
- Every new refusal path has two places to update — the adapter's issue and the bridge's pre-launch
  guard — and a code that implies the process existed must be added to the guard deliberately or it
  will be substituted with the generic one.
- Timestamps had to move out of the seam. Because the approved utility reports no wall-clock labels,
  the assembly stamps the two instants around the call, which means the adapter's records depend on a
  clock it never receives. That coupling is real and invisible in the port.
- Three mismatches with the approved utility remain open and are recorded in the adapter document: its
  environment is merged rather than replaced, its throwing lifecycle collapses timeout, cancellation
  and signal death into a single refusal instead of three statuses, and the plan's termination grace
  reaches nothing.

**Neutral**

- `interpret` and `plan` are synchronous while `run` is asynchronous. The asymmetry is intentional and
  visible in the types.
- The adapter package uses named exports rather than a wildcard, so its surface must be extended by
  hand. That friction is the point, but it is friction.
- Several boundaries are enforced by tests that read source files rather than by behaviour. They fail
  for reasons unrelated to what the code does, which is unfamiliar in a suite built on literals.

## Options considered

| Option                                                                    | Why not                                                                                                                                                                        |
| ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| One fat `run(request)` method, planning hidden inside it                  | Nothing could inspect a launch without launching it, so any audit or dry-run view would need a second implementation of the argument vector                                    |
| Let the adapter discover configuration and resolve the environment itself | Duplicates two layers that already exist, and the duplication fails silently — the disagreement presents as a check that passes while a run refuses                            |
| Have the adapter return a status, or accept a classifier                  | A substituted classifier would let a build store a success for a non-zero exit; classification must stay derivable from the facts the seam reports                             |
| Import the approved process utility directly in the adapter's files       | Then more than one file names process execution, and the utility's vocabulary leaks upward; a streaming feature would grow a second seam instead of reusing the first          |
| Pass resolved secrets through the argument vector                         | Environment values are not world-readable; argument vectors are, to every user on the host                                                                                     |
| Inherit `process.env` and override the few keys the run needs             | Hands a third-party runner, and anything it uploads, every credential in the caller's shell                                                                                    |
| Declare the port in the adapter package beside its implementation         | Callers would depend on the Cypress adapter where they should depend on an adapter, which is the coupling the port exists to prevent                                           |
| Expose the version verdict as an assembly seam rather than a range        | A substituted verdict lets a build claim support for a release nobody qualified; an override of the _range_ keeps the shared engine in the loop and still reaches every branch |

## References

- [ADR-0007: Treat a non-zero exit code as a result, not an error](./0007-treat-a-non-zero-exit-code-as-a-result-not-an-error.md)
- [ADR-0011: Separate dependency assembly from the CLI entry point](./0011-separate-dependency-assembly-from-the-cli-entry-point.md)
- [The Cypress adapter](../cypress-adapter.md)
- [Module boundaries](../module-boundaries.md)
- [Cypress detection](../cypress-detection.md)
- [Cypress health checks](../cypress-health-checks.md)
