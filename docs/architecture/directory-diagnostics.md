# Directory diagnostics

Two questions, one per directory QAT writes into: **can a run create its reports here**, and **can it create its
evidence here**. Both are asked before anything executes, because a run that discovers the problem at the end has
already spent the whole run and produced nothing a pipeline can use.

The answers are not a boolean. A directory can be:

- usable and unremarkable,
- usable and worth one sentence (a symlinked volume outside the project),
- unmounted,
- read-only,
- out of space,
- out of quota,
- occupied by a file,
- inside a file,
- enumerable by nobody,
- or **not establishable** — a probe that hit its deadline, or a policy that forbade probing.

That last state is why the subsystem has three outcomes rather than two.

## 1. The two directories are separate questions

`reports.directory` and `evidence.directory` are two configuration fields pointing at two filesystems-adjacent
facts, and they have different _requirements_:

|                         | Reports                           | Evidence                        |
| ----------------------- | --------------------------------- | ------------------------------- |
| What it holds           | The thing a run exists to produce | The artefacts a report links to |
| Can it be switched off? | No                                | Yes — `evidence.enabled: false` |
| What a failure means    | The run cannot do its job         | The report will link to nothing |

So they are two checks with two identifiers and two rows in the report. A single check taking a target parameter
would have to encode "reports are required for every run, evidence is optional" in prose, and both rows would carry
the same heading for two different questions.

They _share_ the machinery — one probe pass, one classifier, one renderer per outcome — but not the verdict.

## 2. Where the code lives

```
src/project/directory-health/
├── contracts.ts   the vocabulary: evidence, verdicts, ports, reasons
├── snapshot.ts    the only module that reads a directory listing
├── inspect.ts     the only module that stats, resolves links and probes
├── classify.ts    the only module that decides a reason, a status and a severity
├── policy.ts      which directories exist, and whether the probe is enabled
└── index.ts

src/diagnostics/checks/rules/
├── directory-reports.ts   output.reports-writable
└── directory-evidence.ts   output.evidence-writable

src/diagnostics/models/
└── directory.ts    the projection from a verdict to the fact group a check reads
```

Three boundaries are worth stating because they are what keeps the subsystem testable:

1. **`inspect.ts` is the only module that performs I/O.** It observes, records, and returns. It never decides a
   severity, chooses a wording, or knows what a diagnostic finding looks like.
2. **`classify.ts` is pure.** No filesystem, no clock, no environment. Every branch is exercised from a literal,
   which is what makes the thirty-odd reason/severity combinations cheap to test.
3. **The checks are projections.** They read `facts.output`, which already carries a decided state and a decided
   reason, and reach one of three renderers. They do not re-derive anything.

## 3. Path resolution

Configured values are resolved against the **project root**, never the process working directory. A doctor
invocation from any directory must produce the same answer for the same project, which is only true if the root is
what the path is resolved against.

Two forms travel with the evidence:

| Field          | Form                              | Where it is used                            |
| -------------- | --------------------------------- | ------------------------------------------- |
| `resolvedPath` | Absolute, normalised              | The filesystem calls that already ran       |
| `displayPath`  | Project-relative, forward-slashed | Every finding, every report, every log line |

Absolute paths are convenient in flight and corrosive at rest: a diagnostic pasted into an issue should not disclose
somebody's home directory. `displayPath` uses `.` for the project root, because an empty string reads as a missing
value rather than as a location.

The display path preserves the `..` form rather than normalising it away. A directory that legitimately lives
outside the project — a mounted CI volume — is a fact a reader needs to see, and the classifier turns it into a
warning rather than an error.

## 4. What is observed

`inspectDirectory` produces a **`DirectoryEvidence`**: the resolved path, the display path, the real path when the
path traverses a symlink, the kind, the parent state, the probe outcome, and any leftovers.

### 4.1 The four kinds

| Kind         | Meaning                                                                                       |
| ------------ | --------------------------------------------------------------------------------------------- |
| `missing`    | Nothing exists at the path. Not yet a problem — the parent decides whether it can be created. |
| `directory`  | Exists and is a directory. Usable, subject to the probe.                                      |
| `file`       | A regular file occupies the path. No invocation can succeed.                                  |
| `unreadable` | Could not be inspected — `EACCES` on the path itself, an I/O error, a link loop.              |

A fifth kind — `symlink` — is what a raw `lstat` reports, and it is deliberately _not_ a state a verdict can be
built from. `inspectDirectory` resolves a link before it builds evidence, and the reported kind is what the link
points at. That is what makes "writes land somewhere else" visible in the evidence: `realPath` carries the
destination while `displayPath` carries the configured location.

### 4.2 Absence, and the two errnos that mean it

`safeStat` keeps two facts apart:

- **Nothing is there.** `ENOENT` (no entry) and `ENOTDIR` (a path segment is a file). Both mean nothing can ever
  exist at the path we asked about, and the shared `isMissingPathError` rule in `core/filesystem/errors.ts` is the
  authority for that pair. The second matters: `…/notes.txt/reports` where `notes.txt` is a file is a structurally
  impossible path, not an unreadable one, and telling a user their path is unreadable when they need to change a
  segment of it sends them to the wrong fix.
- **We could not look.** Everything else. `EACCES`, `EIO`, `ELOOP`. A different fact, reported as `unreadable`.

Collapsing the two is how a doctor tells a user they have no configuration when they simply cannot read the
directory it is in.

### 4.3 The parent state, and why "missing" is not a failure

A missing directory is only a problem if it **cannot be created**. So `inspectDirectory` walks up from the path to
the nearest existing ancestor and probes _that_ — the directory a future `mkdir` would happen inside. The
`parent` field records the result:

| Parent                | Meaning                                                                               |
| --------------------- | ------------------------------------------------------------------------------------- |
| `exists-writable`     | The directory does not exist, and the ancestor accepts a write. A run will create it. |
| `exists-not-writable` | The directory does not exist and cannot be created.                                   |
| `is-file`             | A segment of the path is a regular file. No operation can ever succeed.               |
| `unknown`             | No ancestor could be inspected, or the walk reached the filesystem root.              |

`unknown` is the honest answer when the walk found nothing: "cannot be created" is a claim nothing observed
supports.

## 5. The write probe: the one write a diagnostic performs

`OutputTarget` used to hold `writable: boolean`, and a boolean cannot hold three values. It now carries
`state: "writable" | "unwritable" | "unverified"` plus the classified reason.

### 5.1 Why a probe, and not an inference

Every cheap way to answer "can QAT write here?" is confidently wrong on exactly the filesystems where the answer
matters:

- **Permission bits** describe a mode, not an outcome.
- **`fs.access(dir, W_OK)`** asks the kernel on behalf of the real uid, and reports "yes" under ACLs that deny, on
  read-only mounts, and when a quota is already exceeded.
- **Creating the real output** modifies the user's project, which a diagnostic must never do.

One tiny exclusive write is the only honest test. See the write-probe ADR for the full decision record.

### 5.2 What bounds it

Three sides, and each is not optional:

| Bound                                                                | Enforced by           | Why                                                                                                                     |
| -------------------------------------------------------------------- | --------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| One file, one directory, one random name                             | The `WriteProbe` port | A probe that could create anything but its own debris is a write path                                                   |
| `O_CREAT \| O_EXCL`, mode `0o600`, ≤ 64 bytes, deadline 2 s          | The implementation    | The `x` flag is what makes overwriting a user file impossible at the syscall level — a "does it exist?" pre-check races |
| Every created path is registered, then released on confirmed removal | The `ProbeLedger`     | Cleanup that depends on remembering is cleanup that eventually does not happen                                          |

The four outcomes the probe emits mirror those bounds:

- `writable` — the file was created, flushed, removed, and its absence verified.
- `not-writable` — the filesystem refused, with the errno attached.
- `name-collision` — every attempted random name was taken. Three UUIDs in a row is not bad luck, and the loop bound
  turns it into a reported condition rather than an unbounded search.
- `left-behind` — the probe created a file it could **not** remove. This is a first-class outcome, not a failure path:
  a file with QAT's name in somebody's repository must reach a user with its exact path.

### 5.3 Removal is verified, not assumed

After `unlink`, the probe checks the file is gone. Some filesystems accept an unlink and quietly keep the entry
until the directory is flushed; a sweep that trusted the syscall's return value would report a successful cleanup
and leave a file behind. The distinction is what makes `file-still-present` reachable at the ledger boundary.

## 6. Classification

`classifyDirectory` is a pure function of three inputs — the evidence, the reason the classifier picks, and the
`required` flag — and one output: a `DirectoryVerdict` with a reason, a status and a severity.

### 6.1 The reason table

Sixteen reasons, each with a different instruction:

| Reason                          | What a reader does                                                           |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `DIR_OK`                        | Nothing.                                                                     |
| `DIR_OUTSIDE_PROJECT`           | Nothing, if the mount is intentional.                                        |
| `DIR_MISSING_CREATABLE`         | Nothing. A run will create it.                                               |
| `DIR_MISSING_PARENT_UNWRITABLE` | Change the path, or get write access to the parent.                          |
| `DIR_PATH_IS_FILE`              | Move or delete the file, or point the setting elsewhere.                     |
| `DIR_PARENT_IS_FILE`            | Change a _segment_ of the path.                                              |
| `DIR_NOT_READABLE`              | Fix permissions on the directory or its parent.                              |
| `DIR_NOT_WRITABLE`              | Get write access, or choose a writable location.                             |
| `DIR_READ_ONLY_FILESYSTEM`      | Choose a location on a mounted-writable filesystem.                          |
| `DIR_NO_SPACE`                  | Free space.                                                                  |
| `DIR_QUOTA_EXCEEDED`            | Raise the quota, or free space.                                              |
| `DIR_TOO_MANY_OPEN_FILES`       | Close other programs, or raise the descriptor limit.                         |
| `DIR_PROBE_TIMED_OUT`           | Re-run where the filesystem is responsive.                                   |
| `DIR_PROBE_NAME_COLLISION`      | Investigate the directory. Something is wrong with it.                       |
| `DIR_PROBE_LEFTOVER`            | Delete the named file.                                                       |
| `DIR_UNVERIFIED`                | Re-run with the probe enabled, or accept that writability was not confirmed. |

The errno-to-reason mapping is one table, in `classify.ts`. It covers `EACCES`/`EPERM` → not writable, `EROFS` →
read-only, `ENOSPC` → no space, `EDQUOT` → quota, `EMFILE`/`ENFILE` → too many descriptors, `ENOTDIR` → parent is a
file, `EISDIR` → path is a file, `ETIMEDOUT` → probe timeout. Anything unrecognised falls back to
`DIR_NOT_WRITABLE`, which is vague and never wrong.

### 6.2 Severity is decided once, from the reason and the requirement

The policy table is exhaustive by type:

```
Record<DirectoryReason, { status; severity: SeverityRule }>
```

where `SeverityRule` is one of `information | warning | error-always | error-when-required`. Adding a reason without
deciding its severity is a compile error.

The three-way split comes from _when a failure is worth refusing a run_:

| Rule                  | Reasons                                                                                                           | Why                                                                                                                             |
| --------------------- | ----------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------- |
| `error-always`        | `DIR_PROBE_LEFTOVER`, `DIR_PATH_IS_FILE`, `DIR_PARENT_IS_FILE`, `DIR_NOT_READABLE`                                | Structural impossibilities, and QAT's own debris. Nothing makes those advisory.                                                 |
| `error-when-required` | The capability failures: not writable, read-only, no space, quota, descriptors, parent unwritable, name collision | A doctor invocation that merely asked is not blocked; a `run` that needs the directory is.                                      |
| `warning`             | `DIR_PROBE_TIMED_OUT`, `DIR_UNVERIFIED`, `DIR_OUTSIDE_PROJECT`                                                    | "I could not establish it" must not block, and must not pass. "Writable but outside" is a working directory worth one sentence. |
| `information`         | `DIR_OK`, `DIR_MISSING_CREATABLE`                                                                                 | Nothing to act on.                                                                                                              |

`required` comes from the invoking operation. It is a parameter rather than a fact on the evidence, because
necessity is a property of what the user asked for, not of the directory.

### 6.3 `isBlocking`

`isBlocking(verdict)` is `status === "fail" && severity === "error"`. It exists so the definition of "blocks the
operation" changes in one place if strict mode ever promotes warnings.

## 7. The check layer

### 7.1 Two checks, one projection

`output.reports-writable` and `output.evidence-writable` are registered in the catalogue, both in the
`output-permissions` category, both at `error` severity, both depending on the `output` fact group and pre-conditioned
on `qat.configuration-loadable`.

The precondition is not decorative: a configuration that could not be read declares no output directories, and
probing the documented defaults would produce a green row about a directory the user never configured. When the
configuration is unreadable the row disappears rather than lying.

The body is a `switch` on `target.state`, and it must be exhaustive:

```ts
switch (target.state) {
  case "writable":
    return target.reason === "DIR_OUTSIDE_PROJECT"
      ? { verdict: "warn", finding: outsideProjectFinding(target) }
      : PASS;
  case "unverified":
    return { verdict: "warn", finding: unverifiedFinding(target) };
  case "unwritable":
    return { verdict: "fail", finding: unwritableFinding(target) };
}
```

A fourth state would fail to compile until it had a branch here and a code in the guidance catalogue.

### 7.2 Three findings, three sentences

One code per outcome, because they need different sentences and different severities:

| Code                                   | Severity | Sentence                                                                                       |
| -------------------------------------- | -------- | ---------------------------------------------------------------------------------------------- |
| `QAT-H003` `OutputUnwritable`          | Error    | "The configured output directory cannot be written to."                                        |
| `QAT-H051` `OutputUnverified`          | Warning  | "QAT could not establish whether the configured output directory can be written to."           |
| `QAT-H052` `OutputWriteOutsideProject` | Warning  | "The configured output directory can be written to, but it resolves outside the project root." |

The `OutputUnwritable` entry is deliberately directory-agnostic: one code covers both paths, and only the check knows
which one failed. The path travels through the renderer, not through the guidance text, and a message that named the
wrong directory would send a reader to fix something that is fine.

A finding may never carry a higher severity than its check. All three findings here are `error` or `warning`, and the
check is declared `error` — so the invariant is preserved whichever state fires.

### 7.3 The skip contract

A failure above — an unreadable configuration, an absent output fact group — skips both checks with a named
precondition, rather than failing them. Reporting a consequence as a second problem hides the cause. This is the
inspection failure the diagnostics layer already documents, applied to the output pair.

## 8. Cross-platform considerations

Windows has no POSIX mode bits, and the `EACCES`-from-a-read-only-directory test is skipped there (as it is when
running as root, whose `chmod` is a formality). Everything else — `ENOENT`, `ENOTDIR`, `EISDIR`, symlinks — behaves
the same way on every supported platform, and the pseudo-filesystem fixtures in tests use those.

The one platform-specific concern that is not tested is the cross-drive case on Windows: `relative()` between two
drives returns an absolute path, which `toDisplayPath` preserves rather than mangling. It is a real condition
(a mount on a second drive) and it is documented rather than special-cased.

## 9. What this module does not do

- **It does not create the directory.** Creation is execution's job. "Can this be created?" is answered by probing
  the ancestor.
- **It does not chmod, chown, or repair anything.** Permissions are inspected, never changed.
- **It does not produce reports or evidence.** The probe is the only write, and it is bounded to one empty file
  that is removed before the check returns.
- **It does not decide whether a failure blocks.** That is the declared severity's job, read by the runner.
- **It does not re-derive severity from a reason.** `classifyDirectory` decided once, with `required` available; the
  check does not have `required` and does not try.

## 10. Testing strategy

Three layers, and each tests something the others cannot:

| File                                                          | Layer                               | What it proves                                                                                                                                                   |
| ------------------------------------------------------------- | ----------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `tests/unit/project/directory-health/classify.test.ts`        | Pure classifier                     | All sixteen reasons reach the right status and severity, in both `required` states                                                                               |
| `tests/unit/project/directory-health/inspect.test.ts`         | Inspector with fakes                | Every branch of `observe` — file, missing, symlink, unreadable — reaches the right kind and parent, and the probe is not called when the answer is already known |
| `tests/unit/core/filesystem/write-probe.test.ts`              | The probe, real temp dirs           | `O_EXCL` cannot be cheated by a pre-check; the file is written, flushed, removed, and its absence verified                                                       |
| `tests/unit/core/filesystem/probe-ledger.test.ts`             | The ledger                          | Removal, refinement, and the two branches that keep ownership                                                                                                    |
| `tests/unit/diagnostics/directory-checks.test.ts`             | The checks                          | Three states × two directives, and the full 4×4 cross-product proving the two checks do not interfere                                                            |
| `tests/integration/diagnostics/directory-permissions.test.ts` | The whole pipeline, real filesystem | The composition — including the `ENOTDIR` and `EACCES` cases a fake has to be _told_ to produce                                                                  |

The integration file is the one that catches bugs the fakes miss. `safeStat` treating `ENOTDIR` as "unreadable" was
invisible to every unit test because none of them threw `ENOTDIR`; a real `lstat` on `…/notes.txt/reports` produces
it for free.

## 11. Related records

- **Prove write access with one exclusive, self-deleting probe file.** The decision record for using a probe
  instead of an inference, and for the bounded shape it takes.
- **Write files through a temporary file and rename.** Why the probe does not use `safe-write.ts`: the write
  helpers exist to put real content at real target paths, and a probe must put nothing at a path that already
  exists.
- **Skip a check whose precondition failed rather than reporting a misleading result.** The rule that governs the
  output pair's precondition on the configuration check.
- **Prefer environment variables over configuration file values.** Applies indirectly: this subsystem reads
  configuration only through the resolved configuration the preflight produced, and the `required` flag comes from
  the invoking operation rather than from an environment variable of its own.

## 12. Known limitations

Two states are documented but not fully resolved:

1. **A symlink inside the project pointing outside** is not reported as `DIR_OUTSIDE_PROJECT`. The classifier reads
   `displayPath`, which is the _configured_ location, so a link at `./reports` pointing at `/mnt/shared` still
   classifies as `DIR_OK`. The `realPath` field carries the destination in the evidence, so a renderer that wanted
   to surface it could. Fixing the classifier would mean reading `realPath` there — a change worth taking, and a
   separate decision from this subsystem landing.

2. **A probe leftover renders through `OutputUnwritable`**, whose sentence says "cannot be written to" — not what
   happened. The directory was writable; the cleanup was not. Closing the gap needs a fourth `OutputState` value
   and a fourth code. The `DirectoryObservation` already carries the leftover paths, so a JSON consumer can render
   the truth today while the human-readable finding is still saying the slightly wrong thing.
