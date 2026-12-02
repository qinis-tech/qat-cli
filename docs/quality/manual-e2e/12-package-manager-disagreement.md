# 4.12 — A project whose package-manager environment disagrees with itself

|                |                                                                                                                                                                               |
| -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                                                                                                     |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                                                                                          |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                                                                                         |
| **Run when**   | Any change to the package-manager policy, the ladder order, its wording, or `PATH` handling                                                                                   |
| **Requires**   | [§3 Preconditions](../manual-e2e-testing.md#3-preconditions), the **`PATH` note recorded**, and an uninitialised project ([4.11](./11-environment-declarations.md)'s restore) |

**Proves:** nine conditions are reported one at a time, in the order a reader would fix them, each naming the files or the tool
it is about — and never as one vague "inconsistent state".

Every one of these is a warning, so each case below exits `0` and the verdict moves to `ready-with-warnings` at most. The single
exception — a blocker and an advisory appearing together — is the fourth case, and it is deliberate.

## Precondition — record the host first

```bash
command -v npm pnpm yarn bun 2>/dev/null || true
node --version
```

A host with pnpm installed produces a different report from one without, and both are correct. Without this line in your notes,
a reviewer cannot tell a finding from a missing tool, and the two look identical in a pasted report.

## The ladder

The conditions are rungs: each is only reachable when the one above it passed. The first applicable rung is the one reported,
because it is the one a reader can act on.

| Rung                            | Code       | How to reach it                                             | Observable here             |
| ------------------------------- | ---------- | ----------------------------------------------------------- | --------------------------- |
| Identity — nothing identified   | `QAT-H002` | no lockfile, no `packageManager` field                      | yes                         |
| Identity — unusable declaration | `QAT-H010` | `"packageManager": "npm"` with no version                   | yes                         |
| Identity — unsupported tool     | `QAT-H011` | `"packageManager": "bun@1.1.0"` + `bun.lockb`               | yes                         |
| Agreement — conflicting         | `QAT-H012` | a second lockfile                                           | yes                         |
| Tooling — executable missing    | `QAT-H013` | the manager absent from `PATH`                              | only by manipulating `PATH` |
| Version — mismatch              | `QAT-H014` | `engines.npm` outside the installed version                 | yes                         |
| Version — unverified            | `QAT-H015` | a `.cmd` shim on Windows, which is deliberately not spawned | Windows only                |
| Installation — not installed    | `QAT-H016` | `node_modules` absent                                       | yes                         |
| Installation — foreign tree     | `QAT-H017` | a foreign marker inside `node_modules`                      | yes                         |

**Seven of the nine are observable on a normal host.** The four cases below are required; the three under "Closing the gaps" are
how you convert the remaining coverage from "the unit fixtures assert it" into "a person saw it".

## Case 1 — two lockfiles (required, and the case worth reading closely)

```bash
printf 'lockfileVersion: 9.0\n' > pnpm-lock.yaml
node "$QAT" doctor ; echo "exit=$?"
rm pnpm-lock.yaml
```

**Expect** `result     ready-with-warnings`, a `QAT-H012 warning`, exit `0`, and a sentence naming **both** `package-lock.json`
and `pnpm-lock.yaml` — with a `fix:` that says to delete one and **not to install first**.

### Read for

Does the finding leave the decision with the reader? QAT cannot know which file the team means, and a message that guessed would
be worse than one that refuses — a guess is a file deleted.

If the remedy reads as a suggestion to run an install, that is a defect: **an install is what rewrote the file they were trying
to keep.**

## Case 2 — a recognised manager outside the policy (required)

```bash
python3 - <<'PY'
import json
manifest = json.load(open('package.json'))
manifest['packageManager'] = 'bun@1.1.0'
json.dump(manifest, open('package.json', 'w'), indent=2)
PY
printf '' > bun.lockb
node "$QAT" doctor | grep -A3 'QAT-H011' ; echo "exit=$?"
rm bun.lockb
printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json
```

**Expect** `QAT-H011 warning`, exit `0`, and a sentence saying Bun is **not supported**.

### Read for

Not supported, **not** "not identified". Telling a Bun user their tool is missing sends them looking for a file that is present
— and the file is right there, which makes the tool look broken rather than the project unsupported.

## Case 3 — nothing identifies the manager (required)

```bash
mv package-lock.json package-lock.json.bak
node "$QAT" doctor | grep -A3 'QAT-H002' ; echo "exit=$?"
mv package-lock.json.bak package-lock.json
```

**Expect** `QAT-H002 warning`, `result ready-with-warnings`, exit `0`.

### Read for

Whether it reads as "we could not tell" rather than "your project is broken". The project is fine; the declaration is missing,
and the remedy has to say so without implying the dependencies are wrong.

## Case 4 — dependencies not installed, alongside a second reason (required)

```bash
mv node_modules node_modules.bak
node "$QAT" doctor ; echo "exit=$?"
mv node_modules.bak node_modules
```

**Expect** `result     blocked` (exit `2`) with **two** findings from different layers:

- `QAT-D005` — Cypress is not installed;
- `QAT-H016` — the dependency tree is not installed.

### Read for

Two findings here is correct, and it is the only place in this suite where a blocker and an advisory appear together. They
answer different questions — "is the framework there?" and "is the tree there?" — and the layering is what lets both be said
without either being a consequence of the other.

Also read the remedy: `QAT-H016` must name an install command that **respects the lockfile**. `npm ci` does; `npm install` does
not, and recommending it would advise the drift this check exists to detect.

## Closing the gaps — three more cases, cheap to run

Not required for a pass. Run them when the record needs to show the remaining rungs were verified by a person rather than by a
fixture.

### Unusable declaration — `QAT-H010`

```bash
python3 - <<'PY'
import json
manifest = json.load(open('package.json'))
manifest['packageManager'] = 'npm'          # no version: Corepack cannot act on this
json.dump(manifest, open('package.json', 'w'), indent=2)
PY
node "$QAT" doctor | grep -A3 'QAT-H010' ; echo "exit=$?"
printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json
```

Distinct from `QAT-H002` because the project _did_ try to declare its tool: the fix is one field, not a decision.

### Version mismatch — `QAT-H014`

```bash
python3 - <<'PY'
import json
manifest = json.load(open('package.json'))
manifest['engines'] = {"npm": ">=99.0.0"}
json.dump(manifest, open('package.json', 'w'), indent=2)
PY
node "$QAT" doctor | grep -A3 'QAT-H014' ; echo "exit=$?"
printf '{"name":"demo","version":"1.0.0","devDependencies":{"cypress":"^13.15.0"}}' > package.json
```

If nothing appears, check the `PATH` note: the comparison only runs when the binary was found **and** the project declared a
bound. Silence with no declaration is correct rather than missing.

### Foreign tree — `QAT-H017`

In a project identified as npm (`package-lock.json` present), plant another manager's footprint:

```bash
mkdir -p node_modules/.pnpm
node "$QAT" doctor | grep -A3 'QAT-H017' ; echo "exit=$?"
rmdir node_modules/.pnpm
```

Everything looks installed, so without this finding the failure surfaces much later as a resolution error naming a package
nobody edited. The marker names are in [package-managers.md](../../architecture/package-managers.md).

## Not observable without changing the environment

- **`QAT-H013` (executable missing).** Reaching it means removing the manager from `PATH`, which also changes which `node` runs
  and can invalidate every other observation in the pass. The unit fixtures cover it; record it as covered elsewhere.
- **`QAT-H015` (version unverified).** On Windows a `.cmd` shim cannot be spawned without a shell, and this tool refuses to
  enable one — so the comparison is **skipped, and skipping is silent**. Silence on a Windows host is correct, not a missing
  feature.

## The lockfile is never touched

With the tree healthy again:

```bash
sha256sum package-lock.json
node "$QAT" doctor >/dev/null
sha256sum package-lock.json
```

**Expect** identical hashes, and no `node_modules` changes. This is the manual counterpart of the suite's fixture-hash
assertion, and it is the difference between "does not repair" as a claim and as a fact.

## Read for, overall

That every message names the files or the tool it is about, and that none of them says "inconsistent state" where it could say
"two lockfiles, delete the one you do not use". Identity is presence-based: `doctor` does not open a lockfile, does not read
`.npmrc`, and does not install anything.

## Record

```
4.12 package manager — PASS on <OS>, Node <version>, <terminal>.
PATH tools: npm 10.8.2 (pnpm absent).
Output:
  Case 1  result ready-with-warnings, QAT-H012 warning naming package-lock.json and pnpm-lock.yaml, exit 0
  Case 2  QAT-H011 warning, named Bun as unsupported rather than unidentified, exit 0
  Case 3  QAT-H002 warning, result ready-with-warnings, exit 0
  Case 4  result blocked, QAT-D005 + QAT-H016, exit 2
  H010/H014/H017  <observed, or not run>
Notes: exit 0 in the advisory cases. package-lock.json sha256 unchanged before and after every run.
H013 and H015 not observable here, for the reasons this file records; the unit fixtures cover those rungs.
```

## File a defect when

- A case reports several rungs at once. The ladder reports the first applicable one; more than that presents a consequence as a
  second problem.
- `QAT-H011` says no manager was found, or `QAT-H002` says the project's tool is unsupported. Two conditions, two sentences.
- The conflicting-lockfile remedy suggests running an install.
- `QAT-H016`'s remedy names `npm install` rather than `npm ci`.
- Any advisory case exits non-zero without `--strict`.
- Any message says "inconsistent state", "invalid environment" or similar instead of naming the files or the tool.
- A lockfile's hash changes, or `node_modules` is modified.
- The finding differs between two machines **and** the `PATH` notes differ. That pair is the explanation, not a defect; a
  difference with identical `PATH`s is.

Do **not** file: a finding appearing for a project with no lockfile and no declaration; silence about a version when nothing was
declared; silence from `QAT-H015` on Windows. All three are in the index's
[known behaviour](../manual-e2e-testing.md#6-known-behaviour-that-is-not-a-defect) table.

## Next

[4.13 — The options it accepts](./13-option-surface.md), which uses this suite's advisory finding as its fixture.
