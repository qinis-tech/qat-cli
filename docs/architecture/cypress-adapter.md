# The Cypress adapter

The execution layer can describe a run and record one, but neither of those needs to know how Cypress
is invoked. This document describes the single doorway between them: what the adapter is responsible
for, what it is forbidden to do, and how those boundaries are enforced rather than merely intended.

Read it alongside [`module-boundaries.md`](./module-boundaries.md),
[`cypress-detection.md`](./cypress-detection.md) and
[`cypress-health-checks.md`](./cypress-health-checks.md). The decision record is
[ADR-0045](./adr/0045-keep-the-cypress-adapter-a-pure-interpreter-with-a-single-i.md).

## Why a port and not a helper

A framework adapter is the class of module that starts as "call the binary" and ends up reading
configuration, resolving environments, printing results and writing history, because each of those was
one line away. By then every architectural statement in the codebase is true except the one that
matters, and the exception is the module that actually runs things.

So the adapter is defined as a **port with three operations**, each with a single reason to change, and
the implementation is one file per operation. The rule the design holds itself to:

> Narrow a test seam, reshape an argument, translate a vocabulary, or compose a workflow — and know
> which of them you are doing.

## The port

`CypressAdapter` lives in `src/execution/application/ports.ts`, not beside its implementation. It is
consumed from outside the layer on both sides: the composition root wires an implementation, the run
orchestrator holds one, the CLI renders a refusal's issues, and the project layer produces the evidence
an adapter interprets. The adapter package deliberately does not re-export it, so a caller cannot
accidentally depend on "the Cypress adapter" where it should depend on "an adapter".

```ts
interface CypressAdapter {
  readonly name: "cypress";
  interpret(evidence: CypressInstallationEvidence): CypressInstallation;
  plan(request, installation, options: CypressPlanOptions): CypressPlanOutcome;
  run(input: CypressRunInput): Promise<CypressRunOutcome>;
}
```

`interpret` and `plan` are synchronous and side-effect free. `run` is the only operation with an
effect, it reaches the world only through an injected invoker, and **it never rejects**: every outcome,
including "we could not even try", is a value the caller can render.

## Responsibilities

| Responsibility                | Where it lives                                      | The contract it must satisfy                                                                                    |
| ----------------------------- | --------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| Installation detection        | project layer; **interpreted** by `installation.ts` | Refuses with `cypress-not-installed`; never re-probes                                                           |
| Version resolution            | project layer evidence, judged by the shared engine | Blocking issue when outside the supported range; the version is only _published_ when the manifest was readable |
| Executable resolution         | project layer evidence                              | Blocking issue when missing or not executable; the resolved path is still reported                              |
| Argument construction         | `invocation.ts#buildCypressArguments`               | Pure, deterministic, ordered, bounded to 30 000 bytes                                                           |
| Environment construction      | `invocation.ts#buildCypressEnvironment`             | Allow-list only; secrets in `env`, never in `argv`                                                              |
| Native process invocation     | `process-adapter.ts` via the approved utility       | The only module in the program allowed to name process execution                                                |
| Output capture                | `process-adapter.ts#toOutputReference`              | References only: bytes, digest, location, truncated                                                             |
| Outcome collection            | `adapter.ts`                                        | Facts only. No status, no classification, no failure code beyond what the facts can prove                       |
| Adapter-level error reporting | `application/ports.ts` issue catalogue              | `blocking`/`advisory`, mapped to one failure code in one table                                                  |

## What the adapter may not do

Each exclusion names the second implementation that would appear if it were allowed.

- **No command-line parsing.** The CLI parses; the adapter receives a validated request.
- **No configuration discovery.** The request carries `cypressConfigFile` already resolved, and `null`
  means "let Cypress discover its own file" — which is Cypress's job, not ours.
- **No environment-profile resolution.** The request carries one selected profile. A second resolver
  here would eventually disagree with the first, and the disagreement would surface as a run that
  starts in one command and is refused in another.
- **No terminal formatting, no logging, no storage.** A message about a run belongs to the layer that
  renders it; the record belongs to the layer that stores it. A fitness test asserts there is no
  `console.*` in `src/execution/adapters/**`.
- **No status classification.** The adapter reports `started`, `exitCode`, `signal`, `timedOut`,
  `interruptRequested` and a verdict; the attempt layer derives the status from those. An adapter that
  guessed a status would be a second precedence table.
- **No retry policy.** Retries are attempt metadata; the adapter reports the retry position it is
  given and does not invent one.

## The invocation

### Argument vector

One owner per decision: every Cypress flag is derived from a typed request field, which is why those
flags are refused as raw input upstream. The sequence is fixed so two identical requests produce
byte-identical arguments:

```
run [--spec <joined patterns>] --browser <name[:channel]> [--headed]
    [--config-file <path>] [--config <chosen settings>] [<approved extras, sorted>]
```

Two things are deliberately absent. `--record` and the reporter flags are not part of the request
vocabulary yet, and because both are reserved upstream, nobody can half-enable them by passing the raw
flag. And `--config` carries **only** settings the request actually chose: a default re-emitted as an
override would silently beat the project's own Cypress configuration.

### Environment

Four layers, in this order: the ambient allow-list, the resolved non-secret variables, the resolved
secrets, then the values this tool derives. Derived values go last so a profile can never redefine the
run identity it is part of (`QAT_RUN_ID`, `QAT_ENVIRONMENT`).

Two decisions here are load-bearing:

- **A curated allow-list, not `process.env`.** Passing the parent's environment through would hand a
  third-party test runner — and anything it uploads when recording is enabled — the credentials that
  happen to be in the caller's shell.
- **Values travel in the environment, never the argument vector.** A process argument list is readable
  by other users on the host (`ps`, `/proc`, crash reports); an environment block is not. The resolved
  base URL follows the same rule, which is why `CYPRESS_baseUrl` exists rather than a `--config`
  fragment.

### Fingerprint

A SHA-256 over the command, the arguments, the working directory and the environment variable
**names** only. Values are excluded deliberately: the fingerprint has to be printable, and two runs
that differ solely in a secret must be indistinguishable to an auditor. `describeInvocationPlan` is the
only supported way to talk about a plan; it prints flags, counts and a short fingerprint, never a value.

## Refusals

The invariant that justifies the type: **a refusal means nothing was launched.** Anything that happened
after the spawn call returns as an observation, because the process really existed and its facts are
evidence that must not be discarded.

A refusal carries a structured `ExecutionFailure`, the installed framework version, and its own issue
list. `recordAdapterRefusal` turns it into a not-started attempt, so history has no holes — and it
applies one guard worth naming: **a refusal may only claim a failure code that can honestly describe a
run that never started.**

| Adapter issue                                                                                                                                              | Failure code                |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- |
| `cypress-not-installed`, `cypress-binary-missing`                                                                                                          | `EXECUTABLE_NOT_FOUND`      |
| `cypress-binary-not-executable`                                                                                                                            | `EXECUTABLE_NOT_EXECUTABLE` |
| `cypress-package-unreadable`, `cypress-version-unreadable`, `cypress-version-unsupported`, `cypress-arguments-too-large`, `cypress-environment-incomplete` | `PROCESS_SPAWN_FAILED`      |
| `cypress-process-unavailable`                                                                                                                              | `SPAWN_DENIED`              |

Any other code a refusal presents — a deadline breach, a verdict conflict — is substituted with
`EXECUTION_NOT_STARTED`, because a not-started record that names those would contradict its own facts
the moment anything re-derived its status.

## Where the timestamps come from

The approved process utility reports a monotonic duration and **no wall-clock labels**, while a
finished attempt must state when it finished. So the composition root's invoker stamps `startedAt` and
`completedAt` around the call, from the assembly's clock:

```ts
const startedAt = clock.now();
const result = await runProcess({ … });
return toMeasurement(result, startedAt, clock.now());
```

That is why `options.clock` reaches a stored record's instants as well as the diagnostics engine's
durations — one clock in the assembly, so a record's duration and its timestamps cannot disagree about
when the run happened.

## How the boundary is enforced

The port is a claim; these are the checks that keep it true.

| Check                                                                                                      | What it prevents                                                              |
| ---------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Only `process-adapter.ts` imports a process module                                                         | Streaming, retries or cancellation growing a second seam each                 |
| No `commander`, `src/cli`, `src/config`, `src/reporting`, `src/persistence` in `src/execution/adapters/**` | The adapter quietly acquiring a second implementation of a neighbouring layer |
| No `console.*` in the adapter package                                                                      | Output policy deciding itself                                                 |
| `interpret` and `plan` are synchronous                                                                     | Work happening before a refusal can be produced                               |
| Issue codes are exhaustively switched                                                                      | An untranslatable reason reaching a report                                    |

## Test strategy

- **Unit — `installation.test.ts`.** Every branch from a literal: nothing installed, unreadable
  manifest, unreadable version, unsupported version, missing binary, non-executable binary, and the
  consequence-suppression rules. Includes the predicate contract: asked once, never for a version it
  cannot trust, and a predicate that throws is treated as "unsupported" rather than as a crash.
- **Unit — `invocation.test.ts`.** The argument vector compared literally (an ordering change fails the
  suite), the environment key set compared exactly, the command-line limit at its boundary, and the
  fingerprint's two crucial properties: stable for identical launches, and unchanged when only a secret
  value changes.
- **Unit — `process-adapter.test.ts`.** The mapping in and the mapping out, plus the failure-code table.
  The invoker is a stub; nothing spawns.
- **Unit — `adapter.test.ts`.** The wiring: the injected verdict is used, the spec patterns are
  forwarded, `run` returns an observation with no status, a refusal instead of a rejection, and — the
  load-bearing one — a produced observation that `recordExecutionAttempt` actually accepts.
- **Integration — `tests/integration/execution/cypress-adapter.test.ts`.** Every layer of the module
  composed, with only the invoker and the version verdict stubbed: the exact argv the process would
  receive, the curated environment, the recorded attempt, and the history row it projects.
- **Fitness functions.** The four static checks in the table above, as tests rather than as review
  comments.

Deliberately not stubbed anywhere: interpretation, argument construction, classification, the refusal
bridge and the projections. A seam for any of those would let a test assert against its own fake rather
than against the rules that ship.

## Open questions

Three contract mismatches are known and named rather than papered over. Each is a change to the
approved utility or to the request contract, not to this adapter.

1. **The approved utility merges `env` over `process.env`.** The plan assembles a curated environment
   as a _replacement_, so an ambient credential still reaches the child. Either the utility gains a
   `replaceEnv` option or the plan stops claiming isolation it does not have.
2. **The utility reports timeout, cancellation and signal death by throwing.** The adapter converts
   those into a refusal, so a run stopped by its own deadline is recorded as `PROCESS_SPAWN_FAILED`
   rather than `TIMED_OUT` — the wrong status for the most operationally interesting case in the
   pipeline. The utility already computes `timedOut`, `cancelled` and `signal` internally; returning
   them as a result would let `toMeasurement` fill those facts and every classification rule downstream
   would start working as designed.
3. **`terminationGraceMs` is accepted and ignored.** The utility hardcodes its force-kill delay, so the
   plan's grace period reaches nothing. Either the utility takes the option or the plan should stop
   carrying it.

One wiring gap remains on the evidence side: there is no collector yet that turns a project directory
into `CypressInstallationEvidence`. Until it exists, the adapter's integration suite composes the
execution module end to end but does not drive real project detection, and the fixtures under
`tests/fixtures/cypress/` are exercised by the project layer's own tests instead.
