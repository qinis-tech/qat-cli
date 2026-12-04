# Cypress executable resolution

How the tool decides **exactly which process to start** for a project's Cypress installation, and
why that decision is not a one-line `spawn`.

This document covers `src/project/cypress-executable/`. The question it answers is deliberately
narrower than "which Cypress is installed" — that belongs to
[cypress-detection](./cypress-detection.md) and the installation resolver — and deliberately wider
than "what arguments does Cypress get".

| Folder                       | Question it owns                                                    |
| ---------------------------- | ------------------------------------------------------------------- |
| `cypress-detection`          | Does this project use Cypress, and what shape is it?                |
| `cypress-resolution`         | Which installed package belongs to this project?                    |
| **`cypress-executable`**     | **Which file is the CLI, may it run, and how is it started?**       |
| `execution/adapters/cypress` | What is the launched process told — argv, environment, fingerprint? |

---

## 1. Why this is not "just run the shim"

`node_modules/.bin/cypress` is not a program. On POSIX it is a symlink to a Node script whose
interpreter is chosen by a shebang; on Windows it is a `.cmd` batch file, alongside a `.ps1` and an
extensionless shell script, and the batch file can only be started by a **shell**.

A shell turns argument values into syntax. A specification filter, a tag or a group name containing
`&`, `|` or `^` stops being data the moment a shell parses the command line, and no amount of quoting
makes that safe for arbitrary user input. Node.js documented this class of Windows argument injection;
the mitigation is not better quoting, it is **not using a shell**.

So the tool does not run the shim. It runs the package's declared JavaScript entry point with the
Node.js runtime that is already running the tool:

```
node  <package>/bin/cypress  <cypress arguments…>
      └── argument vector, no shell on any platform
```

That single decision removes three hazards at once: shell interpretation of argument values,
shebang-dependent interpreter selection (which would pick whatever `node` is first on `PATH`, not
the one running this process), and the execute bit as a precondition.

---

## 2. Layer position

```
execution/adapters/cypress   ← consumes the launch plan
        ↑
project/cypress-executable   ← this folder
        ↓
project/cypress-resolution   ← package facts, filesystem host
core/ (primitives, errors)   ← nothing else
```

Allowed imports: `project/cypress-resolution` (host port, package candidate, resolution contract),
`project/cypress-executable`'s own modules, and `core` primitives.

**Forbidden, and enforced by a static test:** `src/cli`, `src/config`, `src/reporting`,
`src/persistence`, `src/execution`, `commander`, and any process module. This folder resolves; it
never launches, never formats, never stores.

---

## 3. The pipeline

Five stages, in a fixed order, composed by `resolveCypressExecutable`. Each is pure or
single-purpose, and each has its own test suite.

| Stage                | Module                 | Input → output                               | Must not                                        |
| -------------------- | ---------------------- | -------------------------------------------- | ----------------------------------------------- |
| 1. Working directory | `working-directory.ts` | project root → resolved directory or refusal | change the tool's own cwd; assume a leading `/` |
| 2. Entry discovery   | `entry.ts`             | manifest + shim → entry path                 | read file contents; judge runnability           |
| 3. Entry validation  | `validate.ts`          | entry path → verdict + header facts          | repair anything; decide a strategy              |
| 4. Interpreter       | `runtime.ts`           | process probe → Node runtime or refusal      | execute anything to learn a version             |
| 5. Strategy          | `strategy.ts`          | all of the above → launch plan               | perform I/O; invent a fallback                  |

Ordering rationale: the working directory is one `stat` that gates everything else, so it runs first.
Validation is skipped when discovery found nothing, so the validator is never asked to judge a path
that does not exist. Strategy runs last because it is the only stage that needs all four answers.

Diagnostics accumulate in that same order — working directory, entry, interpreter, strategy — which
is the order a reader should act on them, and the only order that stays stable when more than one
thing is wrong. `resolve.test.ts` asserts the full sequence against an empty tree.

---

## 4. Launch strategies

Two strategies exist, tried in this order. The order is the design.

| Strategy                | Platforms            | Preconditions                                                                         | `command`        | `prefixArguments` | Shell           |
| ----------------------- | -------------------- | ------------------------------------------------------------------------------------- | ---------------- | ----------------- | --------------- |
| `node-entry`            | win32, darwin, linux | entry validated; Node runtime available; cwd verified                                 | the Node runtime | `[entryPath]`     | never           |
| `shim-direct`           | darwin, linux only   | `allowShimExecution: true`; POSIX shim; executable; not shell-dependent; cwd verified | the shim         | `[]`              | never           |
| refuse — batch shim     | win32                | only a `.cmd` / `.bat` / `.ps1` launcher exists                                       | —                | —                 | refused by name |
| refuse — nothing usable | all                  | no entry, no runtime, or no cwd                                                       | —                | —                 | —               |

**Policy is an input, not a default.** `CypressLaunchPolicy.globalFallback` is the literal type
`'never'`, so a future convenience fallback has to change a type and an architecture record rather
than adding an `else`. `allowShimExecution` is off unless an operator asks for it.

**A policy cannot unlock a shell.** `explainRefusal` reports `CYPRESS_SHIM_REQUIRES_SHELL` _before_
it considers whether direct execution was permitted. That ordering is the invariant: a flag must not
be able to reach around the one property that keeps argument values out of a shell.

---

## 5. Diagnostic catalogue

Every diagnostic is blocking unless stated otherwise. All are safe to print: they carry codes, paths
and counts, never file contents or environment values.

| Code                                          | Meaning                                                                                                 | Remedy                                           |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------- | ------------------------------------------------ |
| `CYPRESS_WORKING_DIRECTORY_MISSING`           | the project root does not exist                                                                         | check the path, or initialise the project        |
| `CYPRESS_WORKING_DIRECTORY_NOT_A_DIRECTORY`   | a file or device is at that path                                                                        | pass the containing directory                    |
| `CYPRESS_WORKING_DIRECTORY_OUTSIDE_WORKSPACE` | the root resolves outside the approved boundary                                                         | run from the workspace that contains the project |
| `CYPRESS_ENTRY_NOT_DECLARED`                  | the package declares no entry point                                                                     | reinstall Cypress from the project root          |
| `CYPRESS_ENTRY_MISSING`                       | the declaration names a file that is not there                                                          | reinstall; the package is incomplete             |
| `CYPRESS_ENTRY_NOT_A_FILE`                    | the declaration resolves to a directory                                                                 | reinstall                                        |
| `CYPRESS_ENTRY_UNREADABLE`                    | the file cannot be read, or its link cannot be followed                                                 | check permissions and ownership                  |
| `CYPRESS_ENTRY_EMPTY`                         | shorter than 8 bytes                                                                                    | reinstall; the download was interrupted          |
| `CYPRESS_ENTRY_NOT_JAVASCRIPT`                | no shebang, no module marker, or binary content                                                         | reinstall; the entry may have been replaced      |
| `CYPRESS_ENTRY_OUTSIDE_PACKAGE`               | the declaration or link leaves the package                                                              | reinstall from a trusted registry                |
| `CYPRESS_SHIM_REQUIRES_SHELL`                 | the only launcher is a batch or PowerShell shim                                                         | reinstall so the entry point is present          |
| `CYPRESS_SHIM_EXECUTION_NOT_PERMITTED`        | a shim exists, policy forbids using it, and no entry/runtime pair works                                 | provide a Node.js runtime                        |
| `CYPRESS_SHIM_MISSING`                        | _declared, not produced by any current rule_                                                            | —                                                |
| `CYPRESS_SHIM_NOT_EXECUTABLE`                 | _declared, not produced by any current rule_                                                            | —                                                |
| `CYPRESS_NODE_RUNTIME_UNAVAILABLE`            | no plain Node runtime is available (warning when a search-path runtime is found, blocking when none is) | install Node.js, or run the tool with Node.js    |
| `CYPRESS_NO_LAUNCH_STRATEGY`                  | nothing applies and no more specific reason exists                                                      | run the project checks                           |

The two unreachable codes are a gap, not a feature: a code no rule can produce is either dead or
untested, and both are worse than one fewer code. Either `findShim` should report a shim that exists
but is unusable, or the codes should be removed from the union. The contract suite's "every code is
reachable" assertion is the place that should have caught this, and does not yet.

---

## 6. Invariants

Each of these is pinned by a test, and each has been the cause of a real bug somewhere.

1. **No shell, ever.** The plan separates `command` from `prefixArguments`; there is no field in
   which a command line could be assembled. Pinned by `strategy.test.ts` and by the canary test in
   `tests/integration/execution/cypress-invocation-probe.test.ts`, which passes `$(touch …)` as an
   argument and asserts the file is never created.
2. **The declared path is what is reported; the resolved path is what is checked.** Containment is
   judged on `realpath`, on both sides — candidate and boundary — because macOS gives every temporary
   directory a symlinked prefix and pnpm resolves packages through a store.
3. **The header is read from the link target, once, and only up to 512 bytes.** A symlink's own size
   is the length of its target string, so a size read through the link would describe the wrong file.
4. **`kind` is advisory; diagnostics are authoritative.** A truncated `.js` file is still labelled
   JavaScript, and the refusal comes from the size check. Code that branches on `kind` alone is a bug.
5. **Nothing is executed to learn anything.** No version probe, no `--version` call, no dry run. The
   interpreter check reads a path that is already known.
6. **Discovery locates; the validator judges.** `discoverEntry` never reads file contents, and
   `validateEntry` never decides a strategy.
7. **Resolution is read-only.** The integration suite snapshots the tree before and after and asserts
   it is unchanged.

---

## 7. The `resolved` flag, and its known limitation

`CypressExecutableResolution.resolved` is intended to be the single field a caller branches on. It is
currently computed as:

```ts
resolved: launcher !== null &&
  !diagnostics.some((d) => d.severity === "blocking");
```

Every route to `shim-direct` passes through a blocking diagnostic about the entry point or the
interpreter — precisely the facts the shim exists to bypass. The consequence is that an operator who
explicitly permitted direct shim execution gets a launcher and `resolved: false`, so a caller gating
on `resolved` will never take it.

The intended rule is `resolved: launcher !== null`, with diagnostics still travelling, because they
explain why the _preferred_ strategy failed rather than why the chosen one cannot run. The defect is
recorded as `it.fails` in `tests/unit/project/cypress-executable/resolve.test.ts`, so the suite stays
green while the behaviour is wrong and turns red when it is fixed.

---

## 8. Testing strategy

| Suite                                                          | Subject                            | What it can prove                                                                     |
| -------------------------------------------------------------- | ---------------------------------- | ------------------------------------------------------------------------------------- |
| `tests/unit/project/cypress-executable/*.test.ts`              | each stage, through a literal host | every branch, in microseconds, on any OS                                              |
| `tests/unit/project/cypress-executable/resolve.test.ts`        | the composition                    | diagnostic order, threading of policy and probe, the silence of an unresolved package |
| `tests/integration/project/cypress-executable.test.ts`         | the real filesystem                | `realpath` containment, real mode bits, a linked workspace                            |
| `tests/integration/execution/cypress-invocation-probe.test.ts` | a real child process               | argv verbatim, no shell, cwd, closed stdin, exit codes                                |

The fake host **cannot** replace the integration suites, and the split is deliberate: a literal tree
answers `realPath` from a map, so it can only prove that the code _asks_ for a resolved path, not
that the resolution is right. Two facts are inodes — an execute bit and a symlink target — and only a
real filesystem has them.

The probe fixture (`tests/fixtures/executable/probe.js`) reports its own argv, cwd, interpreter and a
presence-only view of its environment, and writes nothing. The **canary** assertion in the probe suite
is the only test in the repository that proves a negative: four shell syntaxes passed as argument
values must produce no file.

---

## 9. Non-goals

- **Verifying or downloading the framework's engine binary.** That is the health checks' subject;
  this folder resolves the CLI, not the Electron cache.
- **Building the argument vector.** Cypress's own flags belong to the adapter's planner; this folder
  contributes only the interpreter's argument.
- **Choosing between projects in a workspace.** One call, one project root.
- **Retries, streaming, or persistence.** Each has an owner elsewhere, and each would be a reason for
  this folder to grow a port it does not need.

---

## 10. Traceability

| Acceptance criterion                           | Where it is satisfied                             | Where it is proven                                          |
| ---------------------------------------------- | ------------------------------------------------- | ----------------------------------------------------------- |
| local CLI entry point resolved                 | `discoverEntry`                                   | `entry.test.ts`; integration "resolves the declared entry"  |
| the executable belongs to the selected project | `resolveTarget` containment, judged on `realpath` | integration "refuses a shim that links outside the package" |
| Windows handling verified                      | `shims.ts` variant order, batch refusal           | `strategy.test.ts` Windows cases; win32 integration suite   |
| Unix-like environments verified                | POSIX variant, execute-bit reporting              | POSIX integration suite                                     |
| missing executables produce actionable errors  | the diagnostic table above                        | `validate.test.ts`, `entry.test.ts`                         |
| working directory established                  | `working-directory.ts`                            | `working-directory.test.ts`                                 |
| no global fallback without policy              | `globalFallback: 'never'`, policy gate            | `strategy.test.ts` "cannot be unlocked by a policy"         |
| actual invocation verified                     | adapter plan → process utility                    | `cypress-invocation-probe.test.ts`                          |

**See also:** [ADR-0047](./adr/0047-launch-the-cypress-cli-through-the-running-node-js-runtime-i.md),
[cypress-detection](./cypress-detection.md), [module-boundaries](./module-boundaries.md),
[package-managers](./package-managers.md).
