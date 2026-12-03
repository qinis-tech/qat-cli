# Module Boundaries

Five layers. Dependencies point one way, downward. No module imports upward.

```
        ┌─────────────────────────────────────────┐
        │  entry point                            │  argument parsing, signals, exit code
        │  (src/cli)                              │  no implementations, no business logic
        └───────────────────┬─────────────────────┘
                            │ may import
        ┌───────────────────▼─────────────────────┐
        │  composition root                       │  the only place that names an implementation
        │  (src/app)                              │  assembly + option types, no use cases
        └───────────────────┬─────────────────────┘
                            │ may import
        ┌───────────────────▼─────────────────────┐
        │  application                            │  use cases, orchestration
        │  (src/core/application)                 │  ports only, never implementations
        └───────────────────┬─────────────────────┘
                            │ may import
        ┌───────────────────▼─────────────────────┐
        │  domain                                 │  types and pure logic
        │  (src/core/domain)                      │  imports nothing
        └─────────────────────────────────────────┘
```

Implementations sit beside the application layer, not above it:

```
  execution/{domain,application}  execution/adapters/cypress  diagnostics  persistence  reporting
  evidence  project  config  init  results  core/filesystem  core/process  core/logging  core/errors
        │
        └── implement a port from core/application/ports.ts, import domain and leaves
```

`src/app` and `src/cli` are deliberately two modules rather than one. Assembly has no side effects and can be
called freely from a test; the entry point parses arguments, installs signal handlers and sets an exit code, all of
which happen on import. Merging them means every test that wanted to check the wiring would launch the CLI.

## Responsibility matrix

| Module                    | Directory                        | Owns                                                                 | May import                                                                     | Must not import                                      |
| ------------------------- | -------------------------------- | -------------------------------------------------------------------- | ------------------------------------------------------------------------------ | ---------------------------------------------------- |
| Entry point               | `src/cli`                        | Argument parsing, terminal output, exit codes                        | composition root, application, domain; `core/logging` only for its types       | any implementation; any module's internal path       |
| Composition root          | `src/app`                        | Assembling implementations, exposing `Application`, the options type | everything, by definition                                                      | business logic, use cases, a second source of a fact |
| Application               | `src/core/application`           | Use cases, sequencing, port interfaces                               | domain, `core/errors`                                                          | implementations, `node:` modules with side effects   |
| Domain                    | `src/core/domain`                | Types, statuses, pure predicates                                     | nothing                                                                        | everything, including `core/errors`                  |
| Project discovery         | `src/project`                    | Locating and describing a project                                    | domain, `core/filesystem`, `core/errors`                                       | execution, diagnostics, persistence, reporting       |
| Configuration             | `src/config`                     | Loading, validating and resolving configuration                      | domain, `core/filesystem`, `core/errors`                                       | execution, diagnostics, persistence, reporting       |
| Execution — domain        | `src/execution/domain`           | The validated run contract, its policy tables, defaults, projections | `core/domain` only, plus `core/application` types where a projection needs one | config, project, diagnostics, persistence, `node:`   |
| Execution — application   | `src/execution/application`      | Resolution, validation, building the request                         | its own domain, `core/domain`, port types                                      | config, project, diagnostics, persistence, `node:`   |
| Execution — orchestration | `src/execution`                  | Driving the adapter, assembling a result                             | domain, application, evidence, `core/errors`                                   | reporting, persistence (except through ports)        |
| Cypress adapter           | `src/execution/adapters/cypress` | Every Cypress-specific decision                                      | domain, application, `core/process`, `core/filesystem`, `core/errors`          | any other adapter, reporting, persistence            |
| Diagnostics               | `src/diagnostics`                | The check catalogue, the engine, evidence gathering, the verdict     | domain, application ports, `core/errors`                                       | reporting, persistence, execution, config            |
| Result processing         | `src/results`                    | Normalising framework output into `ExecutionResult`                  | domain, `core/errors`                                                          | filesystem, process, adapters                        |
| Evidence                  | `src/evidence`                   | Discovering and describing artefacts                                 | domain, `core/filesystem`, `core/errors`                                       | reporting                                            |
| Reporting                 | `src/reporting`                  | Rendering a completed result                                         | domain, `core/filesystem`, `core/errors`                                       | execution, adapters, diagnostics, persistence        |
| Storage                   | `src/persistence`                | Persisting and querying results                                      | domain, `core/filesystem`, `core/errors`                                       | reporting, execution, diagnostics                    |
| Initialisation            | `src/init`                       | Creating a project's configuration                                   | domain, config, `core/filesystem`, `core/errors`                               | execution, diagnostics, reporting, persistence       |
| Filesystem                | `src/core/filesystem`            | Path primitives, containment, atomic writes, JSON and text utilities | `node:`, `core/errors`                                                         | domain, application                                  |
| Process                   | `src/core/process`               | Child process execution, exit codes                                  | `node:`, `core/errors`                                                         | domain, application                                  |
| Logging                   | `src/core/logging`               | Structured logging, levels, redaction                                | application (the port it implements), `node:`, a logging implementation        | domain, other implementations                        |
| Environment               | `src/core/environment`           | Variable lookup, secret classification, value precedence             | `node:`, `core/errors`                                                         | domain, application, other implementations           |
| Compatibility             | `src/core/compatibility`         | Version parsing, ranges, requirement policy                          | nothing                                                                        | everything                                           |
| Errors                    | `src/core/errors`                | Error codes, classes, categories, exit-code mapping                  | nothing                                                                        | everything                                           |
| Shared                    | `src/shared`                     | Pure helpers: durations, versions, manifests                         | nothing                                                                        | everything                                           |
| Templates                 | `src/ci/templates`               | Files shipped for users                                              | nothing                                                                        | everything                                           |

Diagnostics was previously reserved in this document — "not an approved module, no code may depend on it". That is
no longer true: it is assembled by the composition root and reached from commands through `Application.doctor`, so it
has a row of its own and the rules that apply to every other implementation.

## One vocabulary, two contracts

The domain holds one `ExecutionRequest`: framework-agnostic, carrying what a run _is_ — identifier, environment,
selection, mode, options, browser, cancellation. `src/execution/domain` holds a second, narrower value: the validated,
Cypress-specific contract that _produces_ it.

That is not duplication, and the distinction is worth keeping in review:

- **`core/domain/execution.ts`** knows nothing about Cypress. It has no configuration-file path, no argument list and no
  notion of an approved flag, so a second framework can produce the same shapes without reporting noticing.
- **`execution/domain`** knows everything Cypress needs, and it is the only place that may. It ends at the seam:
  `toCoreExecutionRequest` hands over the shared shape, and the Cypress detail the adapter needs stays in this module.

The failure mode this prevents is a shared type acquiring a `cypressConfigFile` field "just for now", after which every
consumer of a result depends on the adapter it was told to be independent of.

## Shared leaves

Four modules import nothing from `src/`, and that property is what makes them safe to import from anywhere:

- **`src/core/errors`** — codes, classes and the exit-code mapping. Imports nothing, not even `node:`. Any layer may
  import it, because importing a leaf cannot create a cycle and cannot drag an implementation into a layer that must not
  have one.
- **`src/shared`** — duration, version and manifest helpers. Imports nothing from `src/`.
- **`src/core/compatibility`** — version parsing and range comparison. Imports nothing, which is what lets a command
  judge a declared requirement without pulling in an implementation.
- **`src/core/domain`** — the vocabulary. Imports nothing from `src/`, which is the strongest form of the same rule.

**The domain is the exception to the errors rule, and it is deliberate.** The domain does not import `core/errors`, even
though doing so would be harmless from a cycle perspective. The domain is the product's vocabulary; a result type
carrying an `ErrorCode` would make the vocabulary depend on the error model, and every consumer of a result would then
depend on the error taxonomy whether it wanted to or not. That is why `ExecutionErrorInfo.code` in
`core/domain/execution.ts` is a plain `string`: the mapping from an error to a code happens where the error is raised, not
where the result is defined.

`src/core/logging` is **not** a leaf. It implements the `Logger` port, so it depends on `core/application`, which means it
must be constructed in the composition root and passed to everything else as the port. A service that imports
`core/logging` directly has coupled itself to the implementation and cannot be tested without a real logger.

`src/execution/domain` is the newest instance of the same lesson, one layer down: it may import `core/domain` and nothing
else from `src/`. It does not import `config`, because a validated run contract that could read configuration would be a
second authority on what the project says; it receives a narrow projection instead, produced where the two modules meet.

## Prohibited dependencies

| Prohibited                                            | Why                                                                                                                                                                                               |
| ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Anything → `src/cli`                                  | The CLI is the outermost layer. An import upward means the application cannot be used headlessly, which is what makes it testable.                                                                |
| Domain → anything                                     | The domain is the vocabulary. If it imports an implementation, every consumer inherits that implementation. Includes `core/errors`, for the reason above.                                         |
| Application → implementation                          | The application declares what it needs. Choosing who provides it belongs to the composition root.                                                                                                 |
| Application → `node:` modules                         | The application should not touch a filesystem, a clock or a process directly; each of those is a port. The one exception is pure path arithmetic, and even that is better as a value passed in.   |
| Execution domain → `config`, `project`, `diagnostics` | The run contract must be constructible from values alone. A projection is produced at the boundary by the composition root, which is the only layer entitled to know both sides.                  |
| Execution domain → `node:`                            | The contract is a value transformation. A clock arrives as a port, a filesystem never arrives at all, and a `node:` import here would make an otherwise pure module untestable without a machine. |
| Cypress → any other adapter                           | A second adapter must be addable without editing the first.                                                                                                                                       |
| Reporting or persistence → execution                  | Reporting consumes a finished result. Needing to import execution means the result is incomplete.                                                                                                 |
| Adapter → adapter internals                           | One adapter reaching into another couples their release cadence.                                                                                                                                  |
| Anything → `core/logging`, except `src/app`           | Logging is an implementation of a port. Importing it directly makes the consumer untestable without a real logger; take the `Logger` port instead.                                                |
| Anything → another module's internal path             | Import from `index.ts` or the documented public file, never `../../foo/internal/thing.js`.                                                                                                        |

Two entries in that table were learned rather than designed, and both are worth keeping:

**Execution domain importing `config` would be the tempting shortcut.** The builder needs the project's configured mode,
browser and timeouts, and `config` already computes them. Taking them by import would make the contract depend on the
configuration format — and the first schema change would ripple into validation messages, test fixtures and the defaults
table. The projection (`ExecutionConfigurationValues`) costs one mapping function in the composition root and buys a
contract that can be built from six literals in a test.

**A module's barrel is the boundary, not its folder.** `src/execution/index.ts` deliberately does not export the stage
functions (`resolveExecutionCandidate`, `pairApprovedArguments`, the individual `validate*` rules). They exist for their
own tests, and a caller reaching past the barrel for them can resolve a request without validating it — which is the one
thing the module exists to make impossible.

## The composition root

`src/app/composition.ts` is the only file permitted to import implementations. It constructs them, passes them into the
application, and hands control over. It contains no business logic and is excluded from coverage for that reason.

It is also the only file that constructs a logger, resolves the effective log level, chooses a destination, and owns the
per-application state that outlives a single call — the write-probe ledger, the inspection and assessment memos.

`src/cli/index.ts` is the entry point, and nothing more: it parses arguments, installs signal handlers, calls the
composition root, and translates a caught value into an exit code. It names no implementation.

Everything else receives its collaborators as arguments. That single rule is what makes every other module testable
without a real filesystem, a real Cypress install, or a real clock.

## Enforcement

Documented rules that nothing checks are suggestions. These are lint errors:

| Rule                                                | Enforced by                                                         |
| --------------------------------------------------- | ------------------------------------------------------------------- |
| Domain imports nothing                              | `no-restricted-imports` on `src/core/domain/**`                     |
| Execution domain imports only `core/domain`         | `no-restricted-imports` on `src/execution/domain/**`                |
| CLI imports no implementation, including `index.ts` | `no-restricted-imports` on `src/cli/**`                             |
| Only the composition root names an implementation   | `no-restricted-imports` on every tree except `src/app`              |
| Nothing imports the CLI                             | `no-restricted-imports` on every other source tree                  |
| `~` alias never used in `src/`                      | `no-restricted-imports`, applied in every block through one factory |

Reviewed by a human, not machine-enforced:

- Cross-adapter imports.
- Reporting reaching into `src/execution` internals.
- Application importing a `node:` module, which the lint rules cannot distinguish from a legitimate type-only import.
- Anything importing `core/logging` outside the composition root.
- A shared domain type acquiring a framework-specific field, which typechecks everywhere and is wrong everywhere.

If the first two become real problems rather than theoretical ones, adopt `eslint-plugin-boundaries` instead of extending
the pattern list. A pattern list that grows to cover a graph is a graph described badly.

## Scalability of this shape

Adding a framework adapter means implementing `ports.FrameworkAdapter` and registering it in the composition root. Adding
a report format means implementing `ports.ReportGenerator`. Adding a storage backend means implementing
`ports.ExecutionRepository`. No existing module changes.

Adding a **run option** is the same shape one layer in, and the checklist is deliberately short because the types do the
work:

1. A key in the execution option list — the provenance map is total over it, so the compiler refuses to build a request
   that does not record an origin.
2. A row in the execution defaults table, with its reason, or an entry in the list of options that deliberately have none
   — the coverage assertion fails otherwise.
3. A rule in the schema, with its issue code, and the code's absence from the union is a compile error rather than a
   silently unreportable refusal.

Nothing in `src/cli`, `src/reporting` or `src/persistence` changes. If a new option requires editing three modules, the
boundary is in the wrong place, and that is worth raising in review rather than working around.

That property — adding a capability without editing what exists — is the entire justification for the extra indirection.
