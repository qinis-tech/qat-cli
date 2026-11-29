# ADR-0039: Prove write access with one exclusive, self-deleting probe file

Date: 2026-11-28

## Status

Accepted

## Context

A run writes into two output directories derived from the resolved configuration — reports and
evidence. A run that discovers at the end that it cannot write its reports has spent the whole
run and produced nothing a pipeline can use, so the doctor establishes both directories are
writable before anything executes.

Every cheap way to answer "can QAT write here?" is confidently wrong on exactly the filesystems
where the answer matters:

- **Permission bits.** A mode describes a mode, not an outcome. A directory at `0o755` on a
  read-only mount is writable by inspection and unwritable in practice.
- **`fs.access(dir, W_OK)`.** Asks the kernel on behalf of the real uid, and reports `yes` under
  ACLs that deny, on read-only mounts, and when a quota is already exceeded. It answers the
  question with the wrong authority.
- **Creating the real directory and looking at it.** Modifies the project. A diagnostic that
  creates the thing it was asked to check has already broken its own contract.

The constraint on the other side is that the doctor is a _read-only_ diagnostic. That is stated
in the safe-writes documentation and relied upon elsewhere; a diagnostic that touched the project
would make the claim false everywhere it appears, not just in this one place.

Finally, the answer has to hold on three platforms whose errno vocabularies disagree — Windows
reports a different code from POSIX for the same underlying failure — and on filesystem families
that lie in different ways: local `ext4`/`APFS`/`NTFS`, read-only images, and network mounts that
accept an `unlink` and keep the entry.

## Decision

We will prove writability by writing exactly one file — created with `O_CREAT | O_EXCL`, mode
`0o600`, a random name under a known prefix, at most 64 bytes of nonce, bounded at two seconds —
then removing it and **verifying** that it is gone. We will not infer writability from mode bits,
`access()` or a `stat`, and we will not create the real directory or the real artefact.

Every path the probe creates is registered in a run-scoped ledger the instant the file exists, so
that an aborted run or a failed removal leaves the cleanup machinery in possession of the path
rather than leaving the file unaccounted for. A file that survives cleanup reaches the user with
its exact path.

The port exposes one method taking one directory, so the capability cannot be widened into a write
path: the probe can create nothing but its own debris, at a name it did not choose, containing
nothing it was given.

## Consequences

**Easier**

- The answer matches what a real run will experience under ACLs, read-only mounts, quotas and
  network filesystems, because the probe exercises the same syscalls a run will.
- "We wrote here and cleaned up" is distinguishable from "we think a mode bit says we could".
  Passing a directory check now means something a reviewer can defend.
- One probe reaches every capability failure through one errno table — read-only, no space,
  quota, descriptors, permission — rather than four separate detection paths that would each have
  to be maintained and each right on three platforms.
- Refusing to probe is expressible. A caller that forbids writes gets `unverified`, not `pass`,
  which is the honest answer and the one that lets a hardened CI step use the same code path.

**Harder**

- **The doctor writes.** `docs/architecture/safe-writes.md` had to be amended to name this as the
  one exception, because the unqualified claim "diagnostics never write" is now false. Every
  future reader of that document has to follow the exception back here to understand its bounds.
- **A debris failure mode exists.** A file we created and could not remove is QAT's own mess in
  somebody's repository, and it must reach a user with the exact path they have to delete. The
  ledger, the leftover outcome and the finding against it exist for no other reason.
- **Verdicts are not reproducible across environments.** The same project probed with the write
  check on reports `pass`; probed with it off it reports `warn`. That is honest and it means a
  report recorded in CI and a report recorded on a laptop can disagree about the same directory.
- **The deadline is a per-call decision.** A caller that sets it below what a network mount needs
  gets `unverified` for a filesystem that would have answered a moment later — a false negative
  indistinguishable, at the finding level, from a genuinely unknown state.
- **Cleanup cannot be mocked into confidence.** A fake that returns success from `unlink` cannot
  prove the ledger works, because the whole reason removal is verified is that some filesystems
  accept an `unlink` and keep the entry. The tests that prove the ledger therefore drive a real
  temporary directory, which is slower than a fake and cannot be parallelised across processes
  without care.
- **The errno table needs per-platform coverage.** It names one reason per errno, and a table that
  is right on Linux and wrong on Windows is precisely the failure mode the platform matrix exists
  to catch — so adding an errno to the table now obliges a test on all three platforms.

**Neutral**

- **The probe does not reuse `safe-write.ts`.** Those helpers write real content to real target
  paths atomically; the probe writes meaningless content to a name that must not exist. A shared
  abstraction would have two callers that want opposite things, so a duplicated `open` call in one
  module is the cheaper arrangement.
- **`O_CREAT | O_EXCL` and mode `0o600` are the probe's contract, not a security guarantee.** The
  mode is filtered through the process umask like any other `open`; the exclusivity is the part the
  syscall actually guarantees, and the mode is only there to avoid widening access on a shared
  directory for a few milliseconds.
- **Three separate mechanisms bound the write** — the port's one-method shape, the implementation's
  flags and deadline, and the ledger's cleanup — and a change to any of them changes what the probe
  proves. That is a documenting cost rather than a correctness one.

## Options considered

| Option                                                                                      | Why not                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `fs.access(dir, W_OK)`                                                                      | Reports `yes` under ACLs that deny, on read-only mounts and when a quota is already exceeded — it answers with the kernel's cached opinion rather than the filesystem's actual behaviour                                                                                                                                                            |
| `stat` and mode-bit inspection                                                              | Describes a mode, not an outcome; a directory in `0o755` on a read-only mount passes inspection and fails the write                                                                                                                                                                                                                                 |
| Create the real output directory, then remove it                                            | Modifies the project, and removing it again widens the window in which a crash leaves the project altered; the whole point of the check is that it changes nothing                                                                                                                                                                                  |
| Write the real report, then delete it                                                       | Produces an artefact that can collide with the real one, runs report generation as a side effect of a diagnostic, and can be mistaken for output by anything watching the directory                                                                                                                                                                 |
| `mktemp` or `touch` through a child process                                                 | A child process is a hidden second execution inside a read-only diagnostic, and Windows argument quoting becomes a security boundary introduced for a check that should not need one                                                                                                                                                                |
| Trust the probe for every output question — writability, outside-project and space together | The probe answers one question. Outside-project is a comparison of the resolved path against the project root, and read-only / no-space / quota are consequences of the probe's errno rather than separate checks. Folding them in would make the probe's four outcomes insufficient and widen its contract without making the answer more accurate |

## References

- ADR-0006 — write files through a temporary file and rename. The probe deliberately avoids that
  machinery; see the _Neutral_ consequences.
- ADR-0032 — skip a check whose precondition failed rather than reporting a misleading result. The
  output pair's precondition on the configuration check follows this rule.
- POSIX `open(2)` — `O_CREAT` with `O_EXCL` fails with `EEXIST` rather than truncating, which is
  the property the probe's safety rests on; the `x` flag is what makes an existing user file safe
  from a probe that could not read its name.
- Node.js `fs.promises.FileHandle` — `sync`, `stat` and `close`; the three methods the probe uses
  beyond the write itself, and the reason `sync` is on the path (durability, not the page cache).
