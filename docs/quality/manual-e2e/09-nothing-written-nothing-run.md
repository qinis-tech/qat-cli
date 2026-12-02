# 4.9 — Nothing new appeared, and nothing ran

|                |                                                                                                                     |
| -------------- | ------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                           |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                                |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                               |
| **Run when**   | Any change to detection, the write probe, the lazy-creation policy, the gatherer, or anything that writes           |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed — the project has a configuration, so the report names output paths |

**Proves:** four things, and they are separate because they fail separately.

1. The command wrote nothing to the project.
2. The output directory it names was not created.
3. No test spec was executed.
4. The report is reproducible.

This is the only suite whose subject is what did **not** happen, which makes it the only one where a clean result is evidence
rather than an absence of noise.

## Claim 1 — nothing written

```bash
ls -A /tmp/qat-manual
node "$QAT" doctor >/dev/null
ls -A /tmp/qat-manual
```

**Expect** two identical listings. `qat.config.json` is in both, because [4.4](./04-initialising-a-project.md) created it —
the check is that the _second_ listing has nothing the first did not.

### Why `-A`, and not `ls`

The write probe creates a file whose name begins with a dot. A plain `ls` cannot see one, so a probe that failed to clean up
after itself would leave a file this check would not notice:

```bash
find /tmp/qat-manual -name '.qat-probe-*' -print
```

**Expect** no output. This is worth running even when the listings match, because it is the one artefact in the whole command
that is designed to appear and disappear, and its absence is the evidence that the removal step works.

A detection command that wrote a cache, a results directory or a repaired configuration on the way past would be a different
command with a different name — and the write happens on whatever machine runs it.

## Claim 2 — the directory is named, not created

```bash
test -d /tmp/qat-manual/results && echo "WRONG: doctor created the output directory" || echo "ok: named but not created"
```

**Expect** `ok`.

The distinction is the whole of the lazy-creation policy, and it is visible only here: [4.7](./07-structured-document.md)
proves the report _names_ `results/reports`, and this proves nothing has made it. A directory created by a read-only command
is a directory nobody asked for, in a repository that has never run a test.

## Claim 3 — no spec executed

The marker file is the only effect the spec would have, so its absence is the observable form of "no test was executed" — a
stronger statement than the absence of an error about an executable, which is what an earlier version of this step relied on.

```bash
printf 'import { writeFileSync } from "node:fs";\nwriteFileSync("executed.txt", "a spec ran");\n' \
  > cypress/e2e/marker.cy.ts
node "$QAT" doctor >/dev/null
test -f executed.txt && echo "WRONG: doctor executed a spec" || echo "ok: no spec executed"
rm cypress/e2e/marker.cy.ts
```

**Expect** `ok`.

Run this even on a host where the Cypress binary is missing. "It could not run a spec" and "it did not try" are different
claims, and only the marker distinguishes them.

## Claim 4 — the report is reproducible

Compare findings, not bytes. The document carries timings that legitimately differ, and a byte comparison either fails for
that reason or gets loosened until it proves nothing.

```bash
node "$QAT" doctor --format json | jq -S '[.report.outcomes[] | {check, status}]' > /tmp/first.json
node "$QAT" doctor --format json | jq -S '[.report.outcomes[] | {check, status}]' > /tmp/second.json
diff /tmp/first.json /tmp/second.json
```

**Expect** no differences.

`jq -S` sorts object _keys_; it does not sort arrays. So this diff compares the outcomes **in the order they were emitted**,
which makes it a check on declaration order as well as on content — a report whose findings moved would fail here and nowhere
else in the suite.

## Read for

- **Is the listing genuinely identical?** Not "roughly" — compare it by eye or by checksum. `ls -A | sha256sum` before and
  after is one line of evidence.
- **Did the probe leave anything?** The `find` above, and only that, answers it.
- **Is `results/` absent rather than empty?** An empty directory is still created.
- **Did the marker file's own presence change the report?** It should not: a spec on disk is not a spec executed.

## Where this comes from

| What you are seeing                    | Declared in                                                                                                            |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- |
| Nothing written                        | Every read path is read-only by construction; the one writer is behind a separate port that this command does not hold |
| The probe file appearing and vanishing | The write probe: exclusive creation, a bounded payload, verified removal, tracked in a run-scoped ledger               |
| `results/` not created                 | The lazy-creation policy — naming a location and creating it are separate acts                                         |
| The stable outcome order               | The catalogue's declaration order, which is the order a reader fixes things in                                         |

## Record

```
4.9 read-only — PASS on <OS>, Node <version>, <terminal>.
Output: listings identical before and after; no `.qat-probe-*` file found; results/ absent; no executed.txt;
outcome lists identical across two runs (diff empty).
Notes: <which of the four would have caught a regression you have seen before>
```

## File a defect when

- Any file appears in the project root that the command did not put there before.
- A `.qat-probe-*` file survives. This is the one case where the tool has left an artefact in somebody's repository, and the
  message about it should also have been printed at error level — check for both.
- `results/` exists, empty or otherwise.
- `executed.txt` exists. The command ran a spec; that is a defect of the highest severity in this suite.
- The two outcome lists differ in content **or in order**.
- The marker spec changes the report — a file on disk should not be a finding without a corresponding rule.

Do **not** file: the absence of `results/`; the presence of the output block in the report; `qat.config.json` being listed
before and after. All three are correct.

## Next

[4.10 — Terminal control and colour](./10-terminal-control-and-colour.md), which is about what the terminal is allowed to
draw.
