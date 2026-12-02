# 4.11 — A project that declares environments

|                |                                                                                                       |
| -------------- | ----------------------------------------------------------------------------------------------------- |
| **Status**     | Normative                                                                                             |
| **Applies to** | `dist/cli/index.js`, from inside the scratch project                                                  |
| **Part of**    | [Manual end-to-end testing](../manual-e2e-testing.md)                                                 |
| **Run when**   | Any change to environment profiles, resolution precedence, or the `env` line                          |
| **Requires**   | [4.4](./04-initialising-a-project.md) completed — `qat.config.json` exists and will be rewritten here |

**Proves:** the one short sentence that decides whether a run has a target says what happened and what to do, in every state
the configuration can put it in.

The `env` line is the only sentence in the report that is _advice_ rather than a fact, and it is the only thing standing
between a reader and a run against the wrong target six steps later. A string comparison cannot tell you whether it works; this
is why the suite exists.

## Setup

These cases rewrite `qat.config.json` between runs. It is a scratch project, and the file is disposable — but note the restore
at the end, because [4.12](./12-package-manager-disagreement.md) does not expect a configuration with environments in it.

## Case 1 — a default named by the configuration

```bash
cat > qat.config.json <<'JSON'
{
  "version": 1,
  "framework": "cypress",
  "defaultEnvironment": "staging",
  "environments": {
    "staging": {
      "baseUrl": "https://staging.example.test",
      "variables": { "API_URL": "https://api.staging.example.test" }
    },
    "production": { "baseUrl": "https://example.test" }
  }
}
JSON
node "$QAT" doctor | grep '^env' ; echo "exit=$?"
```

**Expect**

```
env        staging (from defaultEnvironment)
```

Exit `0`. The rest of the report unchanged from [4.4](./04-initialising-a-project.md) — a valid default is not a finding, so the
only thing that moves is this line.

## Case 2 — the only environment declared

```bash
cat > qat.config.json <<'JSON'
{ "version": 1, "framework": "cypress", "environments": { "only": { "baseUrl": "https://only.example.test" } } }
JSON
node "$QAT" doctor | grep '^env' ; echo "exit=$?"
```

**Expect**

```
env        only (the only one declared)
```

Exit `0`.

## Case 3 — two environments and no default

```bash
cat > qat.config.json <<'JSON'
{
  "version": 1,
  "framework": "cypress",
  "environments": {
    "staging": { "baseUrl": "https://staging.example.test" },
    "production": { "baseUrl": "https://example.test" }
  }
}
JSON
node "$QAT" doctor | grep '^env' ; echo "exit=$?"
```

**Expect**

```
env        none selected; declare one, or set defaultEnvironment
```

Exit `0`, and **no finding about the ambiguity**. The file is valid; the _run_ is what has no answer. A finding here would be
reporting a correct configuration as a problem, and a reader who learns to ignore that finding will ignore the next one too.

## Read for

### 1. Does each sentence say what happened and what to do?

Read them as an operator who has just inherited this repository:

- **`staging (from defaultEnvironment)`** — the provenance is in the sentence, so nobody has to wonder whether the tool chose
  or the file did.
- **`only (the only one declared)`** — does it tell you that declaring a second environment will stop this being automatic?
  That is the consequence you need; a bare `only` does not carry it.
- **`none selected; declare one, or set defaultEnvironment`** — does it read as an instruction or as a complaint? The project is
  fine. If it reads like a failure, an operator will go looking for something broken.

### 2. Does the wording stay inside the line?

One sentence, no wrap, no second line. This is the alignment-critical line of the block — it is the longest value — and a wrap
here is a defect in the presenter rather than in the message.

### 3. Does the document agree with the sentence?

```bash
node "$QAT" doctor --format json | jq '.assessment.configuration.environment'
```

An object with a `name` and an `origin`. The `name` must match the sentence; the `origin` must differ between the three cases
above, because it is what distinguishes "the file chose" from "there was only one".

Two descriptions of one fact that disagree is a defect in whichever is wrong — and the human line is the one a reader will
believe.

### 4. No variable values or secrets anywhere in the output

Case 1's profile declares `API_URL`. The report must name the environment and stop there:

```bash
node "$QAT" doctor | grep -c 'staging.example.test'      # expect 0
node "$QAT" doctor --format json | grep -c 'staging.example.test'   # expect 0
```

A profile is a committed file that may name credentials; a report that reproduced it would put those names into every log line
and every pasted issue by default.

## Case 4 — an unusable configuration is invisible here, deliberately and for now

```bash
cat > qat.config.json <<'JSON'
{ "version": 1, "framework": "cypress", "environments": { "staging": {} } }
JSON
node "$QAT" doctor ; echo "exit=$?"
```

**Expect** a report with **no** output block and **no** finding — the empty profile is refused by the schema at load, and a file
that cannot be read produces no attachment. Exit `0` if the rest of the project is healthy.

This is a **recorded gap**, listed in the index's [known behaviour](../manual-e2e-testing.md#6-known-behaviour-that-is-not-a-defect)
table. The step exists so you see it rather than file it — and so that when it is closed, someone notices that this suite
changed.

Record it in the notes either way. A gap nobody records is a gap everybody rediscovers.

## Note — the count in this suite

This file opens by saying four wordings exist and then exercises three. That is a defect in the document, not in the tool, and
it has one of two fixes:

- if a fourth derivation exists, add a case here for it;
- if not, change the count.

Either is a one-line change. Leaving the mismatch is how a suite slowly stops describing the product.

## Restore

```bash
rm qat.config.json
test -f qat.config.json && echo "WRONG: still present" || echo "ok: removed"
```

[4.12](./12-package-manager-disagreement.md) expects an uninitialised project, and a leftover environment block changes what its
findings are about.

## Record

```
4.11 environments — PASS on <OS>, Node <version>, <terminal>.
Output:
  env        staging (from defaultEnvironment)
  env        only (the only one declared)
  env        none selected; declare one, or set defaultEnvironment
All three exit 0. No ambiguity finding in case 3. `assessment.configuration.environment` agreed with each sentence,
with a different origin per case.
Notes: the third reads as an instruction rather than a failure, which is right for a valid project.
The empty profile produced no output block and no finding, as the known-behaviour table records.
```

## File a defect when

- A case produces no `env` line at all, or a second line.
- The sentence loses its provenance — `staging` alone, with nothing saying where it came from.
- `none selected` produces a **finding**, or reads as a failure.
- `only` does not tell the operator what adding a second environment would do.
- The document's `environment.name` disagrees with the sentence, or `origin` is the same for two different cases.
- A base URL or a variable value appears anywhere in the human output or the document.
- The unusable configuration produces a finding. It is a known gap; if you are reading a build where it _does_ produce one, the
  gap has been closed and this suite needs updating rather than the tool.

Do **not** file: exit `0` in every case; the absence of an ambiguity finding; the gap in case 4.

## Next

[4.12 — A project whose package-manager environment disagrees with itself](./12-package-manager-disagreement.md), which is the
suite that rewrites the project around the configuration.
