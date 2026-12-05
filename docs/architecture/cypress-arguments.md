# Cypress argument construction

How a validated execution request becomes the exact argument vector a Cypress process
receives. This document is the specification: the emission order, the mapping from each
request option to each flag, the grammar applied to every value, and the reasons a run is
refused before any process exists.

The implementation lives in `src/execution/adapters/cypress/arguments/`, and the table in
[Mapping](#mapping) is asserted against the code by a contract test — so a flag that is
emitted but undocumented, or documented but never emitted, fails the build rather than the
reader.

Related: [`execution-request.md`](./execution-request.md) for the request being mapped,
[`cypress-executable.md`](./cypress-executable.md) for the process that receives the vector,
and ADR-0048 for why this module produces tokens rather than a command string.

---

## Principles

1. **The output is a list of tokens, never a string.** A token is `{ token, role, origin,
sensitivity, flag }`. Nothing in the module concatenates two tokens, and a fitness test
   proves it. Concatenation is how a value stops being data and becomes syntax for whoever
   parses next.
2. **One owner per decision.** Every flag is derived at most once, from exactly one request
   option. Flags that a typed option already owns are _reserved_ on input, so the same fact
   cannot arrive twice with two different values.
3. **Presence decides a source, content does not.** When the caller supplies resolved
   specification patterns, they are the answer — including an empty list, which means "the
   caller resolved this to nothing". The request's own selection is read only when the field
   is absent.
4. **Defaults are not re-emitted.** `retries=0` and `failFast=false` are the framework's
   defaults, so they produce no `--config`. Writing them would override a project that
   deliberately configured something else.
5. **Values that could be sensitive travel in the environment.** The argument vector is
   readable by other users on the host (`ps`, `/proc`, crash reports); an environment block
   is not. So the base URL and every secret enter through the environment, and no emitted
   token is marked sensitive today.
6. **A refusal emits no vector.** Half a command line would silently change what runs, so a
   blocked request produces diagnostics and an empty argument list.

---

## Emission order

Order is a fact about the specification, not about statement order in the builder. Two
identical requests must produce byte-identical vectors, otherwise fingerprints and
assertions mean nothing.

| #   | Role                     | Emits                                             | Notes                                                                         |
| --- | ------------------------ | ------------------------------------------------- | ----------------------------------------------------------------------------- |
| 1   | `command`                | `run`                                             | Always present; this tool starts runs and never opens the interactive runner. |
| 2   | `browser`                | `--browser <name[:channel]>`                      | Unconditional, so a run is never ambiguous about its browser.                 |
| 3   | `mode`                   | `--headed`                                        | Only for an interactive run.                                                  |
| 4   | `recording`              | `--record`                                        | Only when the caller asks to record.                                          |
| 5   | `configuration-file`     | `--config-file <path>`                            | Absolute, resolved upstream.                                                  |
| 6   | `configuration-override` | `--config <k=v[,k=v]>`                            | One token; only expressed opinions.                                           |
| 7   | `specifications`         | `--spec <a,b,c>`                                  | One token; commas are the framework's separator.                              |
| 8   | `approved-extra`         | `--group`, `--tag`, `--ci-build-id`, `--parallel` | Sorted by flag, so typing order is irrelevant.                                |

A stable sort by role keeps each flag immediately in front of its own value.

---

## Mapping

| Request option                                                  | Flag            | Status          | Rule                                                                                              |
| --------------------------------------------------------------- | --------------- | --------------- | ------------------------------------------------------------------------------------------------- |
| _(command)_                                                     | `run`           | generated       | Always first.                                                                                     |
| `browser`                                                       | `--browser`     | generated       | `name` or `name:channel`; both parts must exist in the family table.                              |
| `mode`                                                          | `--headed`      | generated       | Emitted for an interactive run only.                                                              |
| _(headless)_                                                    | `--headless`    | **reserved**    | Never emitted: headless is the framework default, and emitting both invites a contradictory pair. |
| recording                                                       | `--record`      | generated       | Supplied by the caller as build context; the request has no recording option yet.                 |
| record key                                                      | `--key`         | **reserved**    | A credential as an argument would be visible in the process list.                                 |
| `cypressConfigFile`                                             | `--config-file` | generated       | Must be absolute before it reaches the framework.                                                 |
| `options.retries`                                               | `--config`      | generated       | Only when non-default.                                                                            |
| `options.failFast`                                              | `--config`      | generated       | Only when `true`; merged into the same token as retries.                                          |
| configuration overrides on input                                | `--config`      | **reserved**    | Overrides are derived from typed options, so they cannot contradict them.                         |
| selection                                                       | `--spec`        | generated       | One comma-joined token; commas inside a selector are refused.                                     |
| raw specification flag                                          | `--spec`        | **reserved**    | The selector list has one owner: the typed selection.                                             |
| `arguments` (`--group`, `--tag`, `--ci-build-id`, `--parallel`) | as given        | generated       | Only approved flags; sorted; one occurrence each.                                                 |
| environment variables, base URL                                 | _(environment)_ | generated       | Never in the vector.                                                                              |
| per-test environment values                                     | `--env`         | **reserved**    | The request has no per-test environment surface yet, so nothing is invented.                      |
| browser executable path                                         | `--browser`     | **unsupported** | A filesystem path is an unmodelled string; the browser grammar is a token.                        |

---

## Value grammars

### Browser

`name` and `channel` are lowercase identifiers of at most 32 characters; a value that
contains a path separator, a drive letter or a leading dot is refused as a path before the
identifier grammar is even consulted.

| Family     | Channels                               |
| ---------- | -------------------------------------- |
| `electron` | _(none — it ships with the framework)_ |
| `chrome`   | `stable`, `beta`, `dev`, `canary`      |
| `chromium` | `stable`, `beta`, `dev`, `canary`      |
| `edge`     | `stable`, `beta`, `dev`, `canary`      |
| `firefox`  | `stable`, `dev`, `nightly`             |

A channel the family does not publish is blocking, and the message lists the ones it does.
A known family in the wrong case gets a hint about lowercase rather than a generic refusal.

### Specification selectors

Accepted: letters, digits, `.`, `_`, `-`, `/`, `*`, `?`, `@`, `+`, and spaces that are
**not** at either end. Refused, each for a stated reason:

- **a comma** — `--spec` is comma-joined, so one path containing a comma would silently
  become two selections and run something nobody asked for;
- **braces and brackets** — their expansion makes a selector mean something other than what
  it reads as, and unbounded pattern syntax is a denial-of-service surface in the glob engine;
- **a leading `/` or a drive prefix** — selectors are project-relative;
- **`..`, an empty segment, or a trailing slash** — a path that still needs collapsing was
  never resolved;
- **`**` anywhere but as a whole segment** — `a**b` looks like recursion and behaves like a
  typo;
- **tabs, newlines and control characters**, which cannot be expressed in a shell identifier
  reliably.

Spaces inside a name are preserved exactly and never quoted: a selector is an argument
element, so quoting would become part of the filename.

### Configuration overrides

Keys are generated, never taken from user text; only `retries` and `failFast` are
expressible. A malformed value blocks the whole override rather than emitting part of it —
running with half of what was asked for is worse than not starting.

### Approved extras

| Flag            | Value    | Pattern                   |
| --------------- | -------- | ------------------------- |
| `--group`       | required | `[A-Za-z0-9 ._-]{1,64}`   |
| `--tag`         | required | `[A-Za-z0-9 _.,-]{1,255}` |
| `--ci-build-id` | required | `[A-Za-z0-9._:-]{1,128}`  |
| `--parallel`    | _(none)_ | —                         |

---

## Conflicts and severities

| Condition                              | Code                                    | Severity    |
| -------------------------------------- | --------------------------------------- | ----------- |
| the same extra supplied twice          | `CYPRESS_ARGUMENT_DUPLICATE`            | blocking    |
| a reserved flag supplied directly      | `CYPRESS_ARGUMENT_RESERVED`             | blocking    |
| a flag not on the approved list        | `CYPRESS_ARGUMENT_UNSUPPORTED`          | blocking    |
| a flag that needs a value and has none | `CYPRESS_ARGUMENT_VALUE_MISSING`        | blocking    |
| a value on a switch that takes none    | `CYPRESS_ARGUMENT_VALUE_UNEXPECTED`     | blocking    |
| a value outside its pattern            | `CYPRESS_ARGUMENT_VALUE_INVALID`        | blocking    |
| more than 16 extras                    | `CYPRESS_ARGUMENT_COUNT_EXCEEDED`       | blocking    |
| `--parallel` without recording         | `CYPRESS_PARALLEL_WITHOUT_RECORD`       | blocking    |
| recording without a record key         | `CYPRESS_RECORD_KEY_MISSING`            | blocking    |
| dashboard flags without recording      | `CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD` | **warning** |

The last row is the one worth remembering: the framework accepts those flags and ignores
them, so the run proceeds and the advisory is recorded. Everything above it prevents a start.

---

## Limits

| Limit                | Value  | Applies to                                                         |
| -------------------- | ------ | ------------------------------------------------------------------ |
| `MAX_ARGUMENT_BYTES` | 30 000 | the rendered command line, measured as UTF-8 bytes plus separators |
| `maxSpecifications`  | 200    | selectors in one run                                               |
| `maxSelectorLength`  | 260    | a single selector                                                  |
| `maxArguments`       | 16     | approved extras                                                    |

The byte ceiling is the lower of the platform limits (Windows ~32 KB, POSIX ~2 MB), so a
vector accepted on one platform is not refused by the operating system on another. The
refusal names the measured size and the ceiling.

---

## Inspection surfaces

Four surfaces, each with a different promise:

| Surface                       | Returns                          | May reveal                                                                                                        |
| ----------------------------- | -------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `toArgv`                      | the token array                  | **real values** — this is the spawn path                                                                          |
| `inspectCypressArguments`     | flag/value pairs, roles, origins | values, except sensitive tokens which become `«redacted»`                                                         |
| `describeCypressArguments`    | one line                         | flags, a selector _count_, override _keys_                                                                        |
| `fingerprintCypressArguments` | SHA-256 hex                      | nothing — sensitive tokens are hashed as `«redacted»`, so two runs differing only in a secret share a fingerprint |

Masking is a property of the token, not of a list of known secret flags. Nothing emitted
today is sensitive; the mechanism exists so that a future credential-bearing flag cannot leak
by being forgotten in a redaction list.

---

## Refusal catalogue

| Concern        | Codes                                                                                                                        |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| extras         | `…_UNSUPPORTED`, `…_RESERVED`, `…_DUPLICATE`, `…_VALUE_MISSING`, `…_VALUE_UNEXPECTED`, `…_VALUE_INVALID`, `…_COUNT_EXCEEDED` |
| size           | `CYPRESS_ARGUMENTS_TOO_LARGE`                                                                                                |
| specifications | `CYPRESS_SPECIFICATION_INVALID`, `…_DUPLICATE`, `…_COMMA_AMBIGUOUS`                                                          |
| browser        | `CYPRESS_BROWSER_NAME_INVALID`, `…_CHANNEL_UNSUPPORTED`, `…_PATH_UNSUPPORTED`                                                |
| configuration  | `CYPRESS_CONFIGURATION_OVERRIDE_INVALID`, `CYPRESS_CONFIGURATION_FILE_INVALID`                                               |
| recording      | `CYPRESS_PARALLEL_WITHOUT_RECORD`, `CYPRESS_RECORD_KEY_MISSING`, `CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD`                     |

Each diagnostic carries a `path` into the request (`browser.channel`,
`specifications[2]`), a message built from constants and field names only, a hint naming the
next action, and `evidence` holding safe facts such as the supported families or the measured
size. Messages never echo a user-supplied value.

The argument module keeps one code per rule because its tests and documentation assert them
by name. The adapter's issue catalogue carries the _class_ instead
(`cypress-arguments-invalid`, `cypress-arguments-too-large`) and folds the evidence into its
message, so the port does not have to import an adapter implementation folder to name a
reason.

---

## Tests

| Suite                                                          | Covers                                                                                                    |
| -------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `arguments/browser.test.ts`                                    | family table, identifier grammar, channel rules, path refusal                                             |
| `arguments/specifications.test.ts`                             | selector grammar, comma precedence, duplicates, count limits                                              |
| `arguments/overrides.test.ts`                                  | per-setting opinions, refusal discards partial emissions, token shape                                     |
| `arguments/extras.test.ts`                                     | approved flags, duplicates, conflicts, severities                                                         |
| `arguments/build.test.ts`                                      | emission order, selection source, provenance, byte ceiling, refusals                                      |
| `arguments/inspect.test.ts`                                    | pairing, masking, description summaries, fingerprint stability                                            |
| `tests/contract/cypress-arguments.contract.test.ts`            | no concatenation or shell in the module, every emitted flag documented, frozen output, performance budget |
| `tests/integration/execution/cypress-argument-mapping.test.ts` | the vector through the adapter to the process seam, plus a real OS boundary                               |

---

## Out of scope

- **`--env`.** There is no per-test environment surface on the request yet; when one is
  added it maps to `--env` with the same value discipline, and the reservation becomes a
  generation rule.
- **Reporter flags.** Reserved and owned by `options`; no reporter configuration is
  expressible today.
- **Custom browser paths.** Deliberately unsupported — see the mapping table.
- **Streaming output.** Not a concern of argument construction; it belongs to the process
  layer.
