# Cypress Detection

|                 |                                                                                                                                                                                                                                                                                     |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**      | Normative                                                                                                                                                                                                                                                                           |
| **Module**      | `src/project/cypress-detection/`                                                                                                                                                                                                                                                    |
| **Delegates**   | `src/project/cypress-resolution/` (which package is installed), `package-discovery` (what the project declares)                                                                                                                                                                     |
| **Entry point** | `detectCypress(root, options)`                                                                                                                                                                                                                                                      |
| **Contract**    | `contracts.ts` — the verdict, the evidence and the options                                                                                                                                                                                                                          |
| **Tests**       | `tests/unit/project/cypress-detection.test.ts`, `tests/integration/project/cypress-resolution.test.ts`, `tests/e2e/detection.test.ts`                                                                                                                                               |
| **Companion**   | [project-discovery.md](project-discovery.md), [ADR-0008](adr/0008-do-not-evaluate-the-framework-configuration-during-discovery.md), [ADR-0018](adr/0018-separate-detection-from-validation.md), [ADR-0046](adr/0046-resolve-cypress-through-a-bounded-symlink-aware-walk-of-the.md) |

How QAT decides that a directory is a Cypress project, and what it reports either way.

## 1. Detection is not validation

Detection answers one question: **is this a Cypress project QAT can drive?** It returns evidence with a verdict attached,
and it does not decide whether the project can actually run.

A project with a supported configuration and no installed Cypress is **detected**. It is identifiably a Cypress project; the
missing dependency is a separate problem with a separate remedy, raised by the caller that decides to run something. Two
booleans — "is a Cypress project" and "can run" — that are routinely different, reported as one, is how a tool ends up
telling someone to install a package when they are in the wrong repository.

The same split applies to the installed package itself. Detection records _which_ Cypress belongs to the project; it does not
record whether that version is supported, whether it satisfies the declared range, or whether its executable can be launched.
Each of those is a judgement with its own wording and its own remedy, and each belongs to the check that owns it.

Nothing in this module throws for an unfavourable verdict. Absence, ambiguity and an unusable format are **answers**. Errors
are reserved for input that cannot be read at all: a manifest that does not parse. "There is nothing here" and "there is
something here and it is broken" need different handling, and only the second is an error.

## 2. The five verdicts

| Verdict       | Means                                               | Evidence that produced it                                   |
| ------------- | --------------------------------------------------- | ----------------------------------------------------------- |
| `detected`    | Exactly one supported configuration file            | `configurations` has one entry                              |
| `absent`      | No Cypress indicators at all                        | No configuration, no declaration, no install, no `cypress/` |
| `incomplete`  | Cypress is evidenced, but no configuration file     | A declaration, an installation, or a `cypress/` directory   |
| `ambiguous`   | More than one supported configuration file          | `configurations` has two or more                            |
| `unsupported` | A Cypress configuration in a format QAT cannot read | `unsupportedConfigurations` is non-empty                    |

The order the verdicts are decided in matters, and it is: ambiguous, then detected, then unsupported, then incomplete or
absent.

- **Ambiguity first**, because two usable configurations is the mistake that gets worse if it is ignored.
- **Detected before unsupported**, because a project holding both `cypress.config.ts` and a legacy `cypress.json` is a
  project part-way through a migration. It works; the stale file is mentioned in the evidence and is not an error.
- **Incomplete before absent**, because "you are in a Cypress project with something missing" and "this is not a Cypress
  project" have different fixes.

The predicate that separates `incomplete` from `absent` reads `installation.found`, not a version. A package whose manifest
could not be read is still installed, and treating it as absent would turn a readable-directory problem into an instruction
to install something that is already there.

The verdict is a closed set and the engine switches over it exhaustively, so a new verdict cannot be added without deciding
where it sits in that order — which is the review this document exists to make deliberate.

## 3. What detection reads, and what it never opens

Six rules, and every one of them is there to make the answer a function of the directory rather than of the moment:

- **Nothing lists a directory.** Every question — _does this file exist_, _what does this manifest say_ — is a probe or a
  read against a path derived from a fixed candidate list. A listing would make the verdict depend on iteration order, and a
  verdict that changes between two runs on the same tree is a verdict a report cannot quote.
- **The candidate lists are closed.** Supported names, legacy names, misplaced names, module-directory names and workspace
  patterns are explicit tables. Anything not on a list is invisible — see §5 for why that is a limit rather than a bug.
- **The project is the subject; an ancestor may be read for two reasons only.** One is the marker check that decides whether a
  parent directory is a project root. The other is dependency resolution inside an approved boundary (§4), which reads
  `node_modules/cypress/package.json` at each level it is allowed to inspect — plus the manifests that establish where that
  boundary is.
- **The framework's configuration is never loaded, imported or executed.** A `cypress.config.ts` is identified by its name.
  Reading it would mean running project code to find out whether a project exists, which is the boundary
  [ADR-0008](adr/0008-do-not-evaluate-the-framework-configuration-during-discovery.md) draws: the _validity_ of a
  configuration is a separate question, answered by separate code, with its own supported loading mechanism.
- **Only two things delegate, and both are readers.** Package metadata comes from package discovery, which reads a manifest
  as data; the installation comes from the resolver, which walks module directories and reads manifests. Neither executes
  the package, and nothing in this module imports a project file.
- **Every read is bounded.** The dependency walk is capped in depth and stops at an approved boundary; the boundary
  derivation is capped in depth and stops at the first ancestor that declares the project a member; the marker check is bounded
  by the caller's `maxDepth`. No question here can tour a filesystem.

## 4. Where the installation comes from

Detection does not search for Cypress. It asks `resolveCypressInstallation`, which is the one module allowed to answer _which
Cypress belongs to this project_, and records the answer as four facts.

Those four facts are `found`, `packageDirectory`, `version` and `source`, plus a `candidateCount`. What they deliberately do
not include is any **judgement**: whether several reachable copies are a problem, whether the version is supported, whether the
declared range is satisfied, whether the CLI shim can be launched. The resolver reaches those conclusions and emits
diagnostics for them; detection records the count and moves on. Explaining an ambiguity belongs to the diagnostic that already
names every path and version.

The boundary the walk is permitted inside comes from three sources, in this order:

| Source                  | When                                                                                                                                                                  |
| ----------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| An injected host        | A test that supplies one has already decided where the machine ends. Deriving a boundary on top of it would make the fixture's answer a suggestion rather than a fact |
| `options.workspaceRoot` | A caller that knows the repository layout names it. Cheaper and more precise than any inference                                                                       |
| The tree itself         | Otherwise: the nearest ancestor whose own manifest declares this project as a workspace member, or the project root when nothing does                                 |

The third is what makes `qat doctor /repo/packages/app` work without a flag, and it is deliberately narrow. **Only a
declaration counts.** An ancestor with a `node_modules` and no `workspaces` field is not this project's workspace, and
treating it as one is exactly the silent substitution the resolver refuses to make — a stray parent directory cannot become
"the project's Cypress".

`source` records where the winning copy was found: `direct` for the project's own module directory, `hoisted` for an
intermediate ancestor, `workspace` for the approved root. It is reported rather than collapsed so a diagnosis can say
_hoisted_ instead of implying the project has its own copy.

## 5. Configuration rules

Supported formats are the ones Cypress 10 and later uses, and the list is shared with the cheap marker check that decides
whether an ancestor directory is a project root. Sharing it is what stops the two from disagreeing about what counts as a
configuration file.

| Format     | Files                               |
| ---------- | ----------------------------------- |
| TypeScript | `cypress.config.ts`, `.mts`, `.cts` |
| JavaScript | `cypress.config.js`, `.mjs`, `.cjs` |

`cypress.json` is **recognised as Cypress and reported as unusable**. It was the configuration format before Cypress 10
replaced it with a module. A directory holding only one of these is a Cypress project, and telling its owner they are in the
wrong place would be wrong — they need to upgrade, not to move.

**Anything else is invisible.** A file called `cypress.config.yaml` is in neither list and is indistinguishable from no
configuration at all. Finding it would mean listing the directory, which the determinism rule in §3 forbids. This is a
deliberate limit rather than an oversight, and it is the reason the unsupported list is finite and explicit.

### Misplaced files are a list, not a guess

`MISPLACED_CONFIG_FILES` is the third rule table: the _supported_ names in the place Cypress does not load them from, most
commonly `cypress/cypress.config.ts`. It exists because that shape is common in projects migrated from the pre-10 layout, and
because the two available messages without it are both wrong: detection would report the project as `incomplete` (technically
true, unhelpfully vague) and nothing else would mention the file the owner can see in their editor.

Detection exports the list as evidence; **validation turns it into the finding** (`QAT-V001`, "move it to the project root").
The split is the same one the whole module draws: detection says what is on disk, validation says what to do about it. A
project in that state therefore produces two findings, not one — `QAT-D002` for the missing root configuration and
`QAT-V001` for the one in the wrong place — because they are two facts with two remedies.

## 6. Dependency and version rules

Declaration and manifest come from package discovery; the installation comes from the resolver. They are reported in two
separate fields and never merged — see
[ADR-0017](adr/0017-record-dependency-declaration-separately-from-installation.md). "The project asked for Cypress", "the
project says what it is called", and "Cypress is installed" are three facts with three remedies.

The manifest is retained, and that is not an oversight. Identity needs a name, a version and declared workspaces; the manifest
findings need the same fields to tell _missing_ from _incomplete_. None of that can come from the resolver, whose only interest
in a manifest is one version string. The installation half of the discovery result is dropped, because two answers to one
question is how "the doctor says installed, the run says missing" happens.

**The version is taken from the installation snapshot**, when there is one. There is no separate version field, because two
fields holding the same string is the duplication that eventually disagrees. A project that is only declared has a _range_ in
`declaration.range` and no version, which is the honest answer: the range is what was asked for, and nothing has reported
what was delivered. An installed package whose manifest reports no usable version yields `version: null` — installed, and
unable to say which release, which is a different state from absent.

**The version is not judged.** Whether an installed version is supported is a validation question, and detection reporting a
number it then passes sentence on would put a policy in the wrong module. Nothing here compares the declared range with the
installed version either; that comparison needs a range implementation, and it belongs to the check that reports drift.

## 7. Layout evidence

| Field                                     | Question                                                      |
| ----------------------------------------- | ------------------------------------------------------------- |
| `specDirectories`                         | Which conventional spec directories exist, in candidate order |
| `supportFiles`                            | Which conventional support files exist                        |
| `screenshotsDirectory`, `videosDirectory` | Present only when the conventional directory exists           |
| `hasCypressDirectory`                     | Whether `cypress/` exists at all                              |

These are evidence, never deciding factors. A project with a custom `specPattern` in its configuration has none of the
conventional directories and is still a Cypress project. What the layout does is turn _no configuration file_ into _no
configuration file, though it is clearly a Cypress project_ — a different message, and a more useful one.

`hasCypressDirectory` overlaps with the `cypress` entry in the spec-directory candidates, and is not derived from it. The two
answer different questions, and tying them together would make one silently depend on the other list's contents.

## 8. What detection does not do

- **It modifies nothing.** Every operation is a read. There is no write path in this module or in the modules it delegates
  to, and a test asserts that the directory tree is byte-identical afterwards.
- **It does not load the framework's configuration.** A configuration file is a name on disk here; whether it is valid is
  answered elsewhere, by code that owns a supported loading mechanism.
- **It does not run Cypress.** The installed package is identified by reading its manifest, never by executing it. A project
  whose Cypress cannot be launched is still detected, and a test asserts that a fixture with no binary is described without
  one being invoked.
- **It does not judge the installation.** Several reachable copies, an unsupported version, an unsatisfied range, a missing
  executable: recorded as facts where they are facts, and left to the check that owns the wording.
- **It does not substitute a global installation.** A copy on `PATH` is found only so the resolver can name it in a
  diagnostic as deliberately ignored.
- **It does not install anything.** Remediation is text in an error raised by the caller.

## 9. Adding a rule

| Rule                        | Where                                                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------------------------------------- |
| A new configuration format  | The shared candidate list, and a row in §5                                                                          |
| A new legacy format         | `LEGACY_CONFIG_FILES`, and a row in §5                                                                              |
| A new misplaced location    | `MISPLACED_CONFIG_FILES`, and the §5 note on why detection stops at the list                                        |
| A new layout indicator      | `CypressLayout` and the layout reader — plus the `evidenced` predicate in the engine if it should count as evidence |
| A new installation source   | The resolver's candidate vocabulary, `installationSourceOf`, and the `source` row in §4                             |
| A new resolution diagnostic | `cypress-resolution` — detection records the count and never the diagnosis                                          |
| A new boundary source       | `boundaryFor` in the engine, and the table in §4 — in that order, because the order _is_ the policy                 |
| A new verdict               | The closed set, the exhaustive `switch` in discovery, and §2                                                        |

Two of these are not additive. A new verdict breaks the exhaustive switch, which is the point: the compiler asks where the
new case sits in the decision order, and §2 has to answer. A new boundary source changes precedence between three existing
answers, so it is a policy change rather than an addition — the table in §4 is the thing to edit, and the order it is written
in is the behaviour.
