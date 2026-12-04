<!--
ADR TEMPLATE — do not add a number to this file, and do not treat it as an ADR.
It is scaffolding copy, and the index generator skips it by name.

Create a record with:   npm run adr:new -- "Your decision in a few words"
Regenerate the index:   npm run adr:index

Rules that make this format work, in order of how often they are broken:

  1. ONE DECISION PER RECORD. If the title contains "and", you have two records.
  2. RECORDS ARE IMMUTABLE ONCE ACCEPTED. Do not edit an accepted ADR to reflect
     a change of mind. Write a new one and mark the old one superseded. The
     history of a decision is as useful as the decision, and editing destroys it.
  3. WRITE IT WHEN YOU DECIDE, NOT AFTERWARDS. An ADR written at the end of a
     project is a rationalisation, and reads like one.
  4. THE CONSEQUENCES SECTION IS THE POINT. An ADR with no honest cost is
     advocacy, not a record. If nothing got harder, you have not looked.
  5. NO PLANNING IDENTIFIERS. Not the work item, not the sprint, not the phase.
     A record must still make sense after the plan that commissioned it is gone.

Leave the HTML comments in place while drafting — they are invisible when
rendered and they stop the next reader from misreading a thin section as a
considered one. Delete them before the record is accepted.
-->

# ADR-0046: Resolve Cypress through a bounded, symlink-aware walk of the project's own module directories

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

<!--
The forces at play, in plain prose. What situation makes a decision necessary?
Constraints, prior decisions, competing goals, what the team knew at the time.

Keep it factual and specific: dates, versions, measured numbers, observed pain.
Leave out the option you intend to choose — this section should read the same
whether or not the reader knows the outcome.
-->

Two independent implementations of "which Cypress is installed" had grown in the codebase: one inside
package discovery, one inside the health checks. They agreed on every fixture we happened to write and
disagreed on a real workspace member, where one reported an installed 13.15.0 found three directories up
and the other reported that Cypress was missing. Neither could be shown to be wrong, because neither could
say where it had looked.

The generic answer is not available to a tool like this. `require.resolve("cypress/package.json", { paths })`
walks upward past the project and will happily return the caller's own dependency or a copy in a global
prefix, and it returns a single path with no account of what else was reachable. On a machine that happens
to have Cypress installed, that produces the worst possible diagnostic: a green report for a project whose
own install is broken.

Three further constraints come from what the tool is allowed to do. Reading a version must not execute the
package, because Cypress's entry point does real work on import and a read-only diagnostic has no business
running project-controlled code — and because spawning a process to learn a string is slow enough to be
noticed on every invocation. Containment must survive symlinks, because pnpm's store means the path a walk
arrives by is routinely not where the bytes live, and a string-prefix check on that path is decorative. And
several layouts exist in the wild and cannot all be supported: `node_modules`, a symlinked `.pnpm` store, a
hoisted monorepo root, and Yarn's plug-and-play layout, which has no module directory to walk at all.

Which directory a walk is allowed to reach was left open by this record and is decided separately; a
resolution that is bounded is only meaningful once something names the boundary.

## Decision

<!--
What we are doing, in the active voice: "We will …"

State it once and clearly, then stop. If the reasoning needs more than a paragraph
of justification, the context section is under-developed.
-->

We will resolve Cypress with an explicit, depth-bounded walk from the project root upward to an approved
workspace root, in this module and nowhere else.

The walk records **every** candidate it finds — path, version, module directory and which level it came
from — then selects the nearest and reports the rest. Containment is judged on the real path, after
symlinks are followed. Versions are read from manifests and never from a process. A global installation is
consulted only to be named in a diagnostic as deliberately ignored. A layout the walk cannot inspect is
refused with a hint rather than reported as an absent dependency.

## Consequences

<!--
What becomes easier and what becomes harder. Both. Always.

Group them as Easier / Harder / Neutral. The Harder list is the one a future
reader needs, and the one that is almost always too short.
-->

**Easier**

- "The doctor says installed, the run says missing" is no longer a possible disagreement: detection, the
  health checks and the execution adapter read one resolution.
- An ambiguity can be explained with both paths and both versions, so a monorepo running the wrong copy is
  a message rather than a mystery.
- The whole rule set is testable against a literal tree — a map of paths to content — in milliseconds, on a
  machine with no Cypress at all.
- A package that resolves outside the workspace is refused, including through a symlink, with the path it
  was reached by and the path it really is both recorded.
- Version resolution performs no execution, so it cannot start a test run or import project code.

**Harder**

- Callers must supply a boundary, or something must derive one. An implicit answer became an input, and
  every entry point that reads a tree has to be told the same one — an option that is dropped on the way
  through is now a visible failure rather than a lucky fallback.
- There is more code than `require.resolve`, and it needs its own tests: depth bound, candidate ordering,
  de-duplication of one package reached twice, layout detection, executable variants per platform.
- A package manager with a layout the walk does not understand is a false negative until it is taught.
  Plug-and-play is refused with a hint rather than resolved, which is honest and still a gap.
- A refusal for an unreadable manifest must name the directory a reader has to remove, which means
  recovering it from diagnostic evidence rather than from a candidate — a shape the contract had to grow.

**Neutral**

- Resolution is asynchronous, because it reads a filesystem; callers already awaited the discovery it
  replaced.
- The result carries a version string and no comparison: whether that version is supported remains the
  compatibility check's question, with its own policy and wording.
- Candidates beyond the first are recorded and unused by most callers. They cost a few hundred bytes and are
  the only way an ambiguity can be explained.

## Options considered

<!--
OPTIONAL — delete this section if there was genuinely one option.

Record each rejected option and the single reason it lost. This is what stops
the same proposal returning every eighteen months with a new name.
-->

| Option                                                    | Why not                                                                                                                                                     |
| --------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `require.resolve` anchored at the project's own manifest  | It walks above the project and can return the caller's dependency or a global copy, and it answers with one path, so nothing else reachable can be reported |
| Trust the first `cypress` on `PATH`                       | Substitutes another project's framework; a broken project reports healthy on any machine that happens to have Cypress                                       |
| Ask the package manager (`npm ls cypress`, `pnpm why`)    | Requires the manager to be present and executable, adds a process to a read-only diagnostic, and replaces one parser with another                           |
| Execute `cypress --version`                               | Runs project-controlled code during a read-only check, and pays a process launch for a string that is already in a manifest                                 |
| A single fixed location, `node_modules/cypress` only      | Misses hoisted workspace installs, which are the ordinary monorepo shape rather than an edge case                                                           |
| Judge containment with `startsWith` on the path as walked | Treats `/app-evil` as living inside `/app`, and accepts a symlink pointing anywhere                                                                         |
| Two implementations, kept in step by review               | They were in step until a fixture with a hoisted install proved otherwise; nothing made the drift visible                                                   |

## References

<!--
OPTIONAL — links to standards, upstream issues, measurements, or prior art.
-->

- Node.js module resolution and `createRequire` semantics — the algorithm this walk deliberately imitates
  without inheriting its reach.
- pnpm's content-addressable store and symlinked `node_modules` — the reason containment is judged after
  `realpath`.
- Yarn Plug'n'Play — the layout that has no module directory, and the one this module refuses with a hint.
- `docs/architecture/cypress-detection.md` — where the boundary a walk is given is described, alongside the
  record that decides it.
