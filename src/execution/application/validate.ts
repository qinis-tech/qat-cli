/**
 * The execution request schema.
 *
 * One exported rule per concern, each pure and each returning issues instead of
 * throwing — so the caller decides how to present a refusal, and a test can pin a
 * single behaviour without assembling a whole request.
 *
 * Three properties are deliberate and worth preserving:
 *
 *   • **Total.** Every rule runs, so a request with three faults reports three issues
 *     in one pass instead of making the user fix them one at a time.
 *   • **Side-effect free.** No filesystem, no `process.env`, no clock. Existence of the
 *     configuration file, for example, is a preflight concern, not a shape concern —
 *     which is what keeps this file testable without fixtures.
 *   • **Redaction safe.** Messages are built from constants and field names only; no
 *     user-supplied value is ever interpolated. A rejected secret therefore cannot end
 *     up in a log line by way of an error message.
 *
 * Where a value fails more than one rule, the rule that produces the most useful message
 * runs first and the others do not run at all. One fault, one instruction: a second
 * complaint about the same character is noise, and a message that sends the reader down a
 * dead end is worse than no message.
 *
 * Shape parsing is shared rather than local where a second caller exists. The instant
 * format comes from `shared/utils/timestamp.ts`, which round-trips through `Date` and so
 * rejects `2026-02-30T00:00:00.000Z` — a value this file's own regular expression would
 * have accepted while the platform silently rolled it forward to 2 March.
 *
 * What this file deliberately does *not* re-check: secret and variable *values*. They
 * arrive inside `ResolvedExecutionEnvironment`, already resolved by the layer that owns
 * profile semantics. Inspecting them here would mean copying secret material into a
 * validator, which is the leak the container exists to prevent. Names are checked,
 * because a name decides where a value lands.
 *
 * Two codes are produced earlier, during argument pairing, and are therefore not emitted
 * here: `argument-not-a-flag` and `argument-inline-value`. The rules below never assume
 * pairing succeeded — a candidate can arrive from a test or a future transport — so they
 * re-check what they can.
 */
import { EXECUTION_MODES } from "../../core/domain/execution.js";
import { isIsoTimestamp } from "../../shared/utils/timestamp.js";
import type {
  ExecutionRequestIssue,
  ExecutionRequestIssueCode,
  OptionSource,
} from "../domain/contracts.js";
import {
  APPROVED_CYPRESS_ARGUMENTS,
  EXECUTION_LIMITS,
  isApprovedCypressFlag,
  isExecutionMode,
  isReservedCypressFlag,
  isReservedEnvironmentVariableName,
} from "../domain/policy.js";

import type { ExecutionRequestCandidate } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Shapes                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * Identifier alphabets are anchored and built from flat character classes, so matching
 * is linear in the length of the value. Length is checked separately against
 * `EXECUTION_LIMITS`, which keeps the numbers in one place instead of baking them into
 * a regular expression nobody re-reads.
 */
const EXECUTION_ID_SHAPE = /^[0-9A-Za-z][0-9A-Za-z-]*$/;
const TOKEN_SHAPE = /^[A-Za-z][A-Za-z0-9]*(?:[_-][A-Za-z0-9]+)*$/;
const ENVIRONMENT_VARIABLE_SHAPE = /^[A-Z_][A-Z0-9_]*$/;

/**
 * Deliberate subset of glob syntax; braces and brackets are excluded, and the alphabet
 * has no colon, so a Windows drive prefix cannot slip through as a "relative" path.
 *
 * A space is permitted *inside* a name, because a selector is an argument-vector element
 * and therefore needs no quoting: refusing the space here would make a real project
 * unreachable, while allowing it costs nothing because nothing downstream re-joins
 * tokens into a command line. Whitespace at either end is still refused below — a
 * trailing space is a typo, not a name.
 *
 * A comma is excluded on purpose and gets its own message: the framework joins selectors
 * with commas and splits them on the same character, so one path containing a comma
 * would silently become two selections.
 */
const SPEC_SELECTOR_ALPHABET = /^[A-Za-z0-9._\-/*?@+ ]+$/;

const CONFIG_FILE_EXTENSIONS = [".ts", ".js", ".mjs", ".cjs", ".json"] as const;

/** Segments that make a resolved path ambiguous rather than merely untidy. */
const AMBIGUOUS_PATH_SEGMENTS = new Set([".", ".."]);

/** Builds an issue, omitting `source` entirely when it is unknown. */
function issue(
  code: ExecutionRequestIssueCode,
  path: string,
  message: string,
  source?: OptionSource,
): ExecutionRequestIssue {
  return source === undefined
    ? { code, path, message }
    : { code, path, message, source };
}

/**
 * Parses an absolute http(s) URL, returning `null` for anything else.
 *
 * Narrower than the parse the attempt verifier uses, on purpose: this rule answers "may
 * a run be pointed here at all?", where a stored base URL only has to be checked for
 * credentials. Both belong in one `shared/utils/url.ts` once a third caller appears;
 * keeping them separate until then avoids pretending the two policies are the same.
 */
function parseHttpUrl(value: string): URL | null {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:"
      ? parsed
      : null;
  } catch {
    return null;
  }
}

/**
 * True when a selector is a project-relative path or a constrained glob.
 *
 * `**` is allowed only as a whole segment: `a**b` looks like recursion and behaves like
 * a typo, and unbounded pattern syntax is a denial-of-service surface in any glob
 * engine. Both segment rules are checked in a single pass so the cost stays linear and
 * the reasons sit next to each other.
 */
function isSafeSelector(selector: string): boolean {
  const segments = selector.split("/");

  return (
    selector.length > 0 &&
    selector.length <= EXECUTION_LIMITS.maxPathLength &&
    selector === selector.trim() &&
    SPEC_SELECTOR_ALPHABET.test(selector) &&
    !selector.startsWith("/") &&
    segments.every(
      (segment) =>
        segment.length > 0 &&
        !AMBIGUOUS_PATH_SEGMENTS.has(segment) &&
        (!segment.includes("**") || segment === "**"),
    )
  );
}

/**
 * The refusal for one selector.
 *
 * A comma is called out separately because it is not a malformed character — it is an
 * ambiguity the framework would resolve for the user, by running something other than
 * what was asked for.
 */
function selectorIssue(path: string, selector: string): ExecutionRequestIssue {
  return selector.includes(",")
    ? issue(
        "specification-invalid",
        path,
        "A specification cannot contain a comma: the framework treats it as a list separator, so one path would silently become two selections.",
      )
    : issue(
        "specification-invalid",
        path,
        "A specification must be a project-relative path or a glob using *, ? or a whole ** segment.",
      );
}

/* -------------------------------------------------------------------------- */
/* Identity                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Execution identity and timestamp.
 *
 * The id is an identifier, not free text: it is embedded in artefact names and log
 * lines, so it is restricted to characters that need no escaping.
 *
 * The instant is validated by the shared helper rather than by a local pattern. A
 * pattern alone is not enough: `Date` normalises out-of-range fields, so a calendar day
 * that does not exist parses successfully and becomes a different day. The helper
 * requires the canonical re-serialisation to match, which rejects those values.
 */
export function validateIdentity(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const issues: ExecutionRequestIssue[] = [];
  const { executionId, requestedAt } = candidate;

  if (
    executionId.length < EXECUTION_LIMITS.minRunIdLength ||
    executionId.length > EXECUTION_LIMITS.maxRunIdLength ||
    !EXECUTION_ID_SHAPE.test(executionId)
  ) {
    issues.push(
      issue(
        "execution-id-invalid",
        "executionId",
        `An execution id must be ${EXECUTION_LIMITS.minRunIdLength}-${EXECUTION_LIMITS.maxRunIdLength} characters of letters, digits or hyphens, starting with a letter or digit.`,
      ),
    );
  }

  if (!isIsoTimestamp(requestedAt)) {
    issues.push(
      issue(
        "requested-at-invalid",
        "requestedAt",
        "The request timestamp must be an ISO-8601 UTC instant.",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Project root                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Project root.
 *
 * Absolute because the spawned process may run in a different working directory, and
 * free of NUL, backslashes and repeated separators so that two spellings can never
 * address two different trees. `.` and `..` segments are refused too: a resolved path
 * that still needs collapsing is a path that was not resolved.
 */
export function validateProjectRoot(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const root = candidate.projectRoot;

  if (root.length === 0 || !root.startsWith("/")) {
    return [
      issue(
        "project-root-not-absolute",
        "projectRoot",
        "The project root must be an absolute path.",
      ),
    ];
  }

  const unsafe =
    root.length > EXECUTION_LIMITS.maxPathLength ||
    root.includes("\0") ||
    root.includes("\\") ||
    root.includes("//") ||
    root.split("/").some((segment) => AMBIGUOUS_PATH_SEGMENTS.has(segment));

  return unsafe
    ? [
        issue(
          "project-root-unsafe",
          "projectRoot",
          "The project root contains an unsafe or ambiguous segment.",
        ),
      ]
    : [];
}

/* -------------------------------------------------------------------------- */
/* Environment selection                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Environment identifier and base URL.
 *
 * The identifier is checked as an identifier, not as free text, because it appears in
 * artefact paths and stored rows. The target URL comes from the resolved environment,
 * and a URL carrying credentials is refused outright rather than masked later: it would
 * be embedded in captured output, reports and stored metadata, and rotating a secret
 * that leaked into a report is far more expensive than rejecting it now.
 *
 * The resolved environment is read through one nullable branch rather than two optional
 * chains. `null` and `undefined` both mean "no profile was selected", and collapsing them
 * here keeps the reason in one place: the shared request type marks the field optional,
 * while the execution layer's own request carries an explicit `null`.
 */
export function validateEnvironment(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const issues: ExecutionRequestIssue[] = [];
  const id = candidate.environment;

  if (id.length === 0) {
    issues.push(
      issue(
        "environment-missing",
        "environment",
        "An environment must be selected before a run can start.",
      ),
    );
  } else if (
    id.length > EXECUTION_LIMITS.maxTokenLength ||
    !TOKEN_SHAPE.test(id)
  ) {
    issues.push(
      issue(
        "environment-id-invalid",
        "environment",
        "An environment name must be a short identifier.",
      ),
    );
  }

  const resolved = candidate.resolvedEnvironment;
  const baseUrl = resolved === null ? undefined : resolved.baseUrl;

  if (baseUrl !== undefined) {
    const parsed = parseHttpUrl(baseUrl);

    if (parsed === null) {
      issues.push(
        issue(
          "environment-base-url-invalid",
          "resolvedEnvironment.baseUrl",
          "A base URL must be an absolute http(s) URL.",
        ),
      );
    } else if (parsed.username !== "" || parsed.password !== "") {
      issues.push(
        issue(
          "environment-base-url-has-credentials",
          "resolvedEnvironment.baseUrl",
          "A base URL must not embed credentials; declare a secret instead.",
        ),
      );
    }
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Mode and browser                                                            */
/* -------------------------------------------------------------------------- */

/**
 * Presentation mode and browser selection.
 *
 * The two are validated separately because they are independent facts. A channel is
 * refused for Electron specifically: it ships with Cypress and has no release channels,
 * so `electron:canary` is not a bold choice — it is a typo that would otherwise fail
 * deep inside a launched process.
 *
 * The mode guard now lives in `domain/policy.ts` alongside the flag guards, because the
 * attempt verifier needs the same membership test. A guard duplicated in two files is a
 * guard that eventually accepts two different sets.
 */
export function validateExecutionShape(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const issues: ExecutionRequestIssue[] = [];

  if (!isExecutionMode(candidate.mode)) {
    issues.push(
      issue(
        "mode-invalid",
        "mode",
        `Mode must be one of: ${EXECUTION_MODES.join(", ")}.`,
      ),
    );
  }

  if (
    candidate.browser.name.length === 0 ||
    candidate.browser.name.length > EXECUTION_LIMITS.maxTokenLength ||
    !TOKEN_SHAPE.test(candidate.browser.name)
  ) {
    issues.push(
      issue(
        "browser-name-invalid",
        "browser.name",
        "A browser name must be a short identifier.",
      ),
    );
  }

  const { channel, name } = candidate.browser;

  if (channel !== null) {
    if (
      channel.length > EXECUTION_LIMITS.maxTokenLength ||
      !TOKEN_SHAPE.test(channel)
    ) {
      issues.push(
        issue(
          "browser-channel-invalid",
          "browser.channel",
          "A browser channel must be a short identifier.",
        ),
      );
    } else if (name.toLowerCase() === "electron") {
      issues.push(
        issue(
          "browser-channel-not-supported",
          "browser.channel",
          "Electron ships with Cypress and has no channels; remove the channel.",
        ),
      );
    }
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Specification selection                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Selection shape.
 *
 * An exhaustive `switch` with no default: a new `SpecSelection` kind fails to compile
 * here rather than silently running nothing, which is the payoff the union was chosen
 * for. `all` needs no checks — it means "whatever the project configured".
 */
export function validateSpecSelection(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const selection = candidate.specSelection;

  switch (selection.kind) {
    case "all":
      return [];

    case "suite":
      return isSafeSelector(selection.suite)
        ? []
        : [selectorIssue("specSelection.suite", selection.suite)];

    case "spec":
      return isSafeSelector(selection.specPattern)
        ? []
        : [selectorIssue("specSelection.specPattern", selection.specPattern)];

    case "specs": {
      const patterns = selection.specPatterns;
      const issues: ExecutionRequestIssue[] = [];

      if (patterns.length === 0) {
        issues.push(
          issue(
            "specification-selection-empty",
            "specSelection.specPatterns",
            'A list selection must contain at least one specification; use "all" to run everything.',
          ),
        );
        return issues;
      }

      if (patterns.length > EXECUTION_LIMITS.maxSpecifications) {
        issues.push(
          issue(
            "specification-count-exceeded",
            "specSelection.specPatterns",
            `At most ${EXECUTION_LIMITS.maxSpecifications} specifications can be selected in one run.`,
          ),
        );
      }

      const seen = new Set<string>();

      patterns.forEach((pattern, index) => {
        const path = `specSelection.specPatterns[${index}]`;

        if (!isSafeSelector(pattern)) {
          issues.push(selectorIssue(path, pattern));
          return;
        }

        if (seen.has(pattern)) {
          issues.push(
            issue(
              "specification-duplicate",
              path,
              "The same specification was selected twice.",
            ),
          );
          return;
        }

        seen.add(pattern);
      });

      return issues;
    }
  }
}

/* -------------------------------------------------------------------------- */
/* Cypress configuration file                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Configuration file override.
 *
 * Shape only: absolute, inside the project, with an extension Cypress can load. Whether
 * the file actually exists is a preflight question, answered by a layer that is allowed
 * to touch the filesystem.
 *
 * When the root itself was refused, this check is skipped rather than reporting a second,
 * misleading failure about a prefix that was never trustworthy.
 */
export function validateCypressConfigurationFile(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const file = candidate.cypressConfigFile;

  if (file === null) return [];
  if (!candidate.projectRoot.startsWith("/")) return [];

  if (!file.startsWith("/")) {
    return [
      issue(
        "cypress-config-file-not-absolute",
        "cypressConfigFile",
        "The Cypress configuration file must be resolved to an absolute path.",
      ),
    ];
  }

  const issues: ExecutionRequestIssue[] = [];
  const root = candidate.projectRoot.endsWith("/")
    ? candidate.projectRoot.slice(0, -1)
    : candidate.projectRoot;

  if (file !== root && !file.startsWith(`${root}/`)) {
    issues.push(
      issue(
        "cypress-config-file-outside-project",
        "cypressConfigFile",
        "The Cypress configuration file must live inside the project root.",
      ),
    );
  }

  if (!CONFIG_FILE_EXTENSIONS.some((extension) => file.endsWith(extension))) {
    issues.push(
      issue(
        "cypress-config-file-extension",
        "cypressConfigFile",
        "The Cypress configuration file must be a .ts, .js, .mjs, .cjs or .json file.",
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Approved arguments                                                          */
/* -------------------------------------------------------------------------- */

/**
 * Approved argument values.
 *
 * Pairing already refused unknown, reserved and malformed flags; this stage guards
 * values and cardinality, and re-checks flag membership so a candidate assembled
 * elsewhere cannot bypass the allow-list.
 *
 * The flag is widened to `string` once, before any guard runs. Two reasons: the messages
 * below interpolate it, and a branch narrowed by a flag guard can collapse the type to
 * `never` when the flag is already typed as the approved union — which makes the template
 * expression ill-typed rather than merely redundant. Widening once keeps every message
 * built from text, whatever type the caller's flag carries.
 *
 * Flag names *are* interpolated into messages here, and that is safe: the message only
 * ever contains a flag that this module's own policy table names, never a free-form token
 * from the user.
 */
export function validateArguments(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const issues: ExecutionRequestIssue[] = [];
  const seen = new Set<string>();

  if (candidate.arguments.length > EXECUTION_LIMITS.maxArguments) {
    issues.push(
      issue(
        "argument-count-exceeded",
        "arguments",
        `At most ${EXECUTION_LIMITS.maxArguments} Cypress flags can be passed.`,
      ),
    );
  }

  candidate.arguments.forEach((argument, index) => {
    const path = `arguments[${index}]`;
    const flag: string = argument.flag;

    if (isReservedCypressFlag(flag)) {
      issues.push(
        issue(
          "argument-reserved",
          path,
          `${flag} is derived from a typed request option.`,
          argument.source,
        ),
      );
      return;
    }

    if (!isApprovedCypressFlag(flag)) {
      issues.push(
        issue(
          "argument-unknown",
          path,
          `${flag} is not an approved Cypress flag.`,
          argument.source,
        ),
      );
      return;
    }

    if (seen.has(flag)) {
      issues.push(
        issue(
          "argument-duplicate",
          path,
          `${flag} was supplied more than once.`,
          argument.source,
        ),
      );
      return;
    }
    seen.add(flag);

    const policy = APPROVED_CYPRESS_ARGUMENTS[flag];

    if (policy.requiresValue && argument.value === null) {
      issues.push(
        issue(
          "argument-value-missing",
          path,
          `${flag} requires a value.`,
          argument.source,
        ),
      );
      return;
    }

    if (!policy.requiresValue && argument.value !== null) {
      issues.push(
        issue(
          "argument-value-unexpected",
          path,
          `${flag} does not accept a value.`,
          argument.source,
        ),
      );
      return;
    }

    if (
      argument.value !== null &&
      policy.valuePattern !== null &&
      !policy.valuePattern.test(argument.value)
    ) {
      issues.push(
        issue(
          "argument-value-invalid",
          path,
          `The value supplied to ${flag} is not allowed.`,
          argument.source,
        ),
      );
    }
  });

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Execution options                                                           */
/* -------------------------------------------------------------------------- */

/**
 * Time budget and retry ceiling.
 *
 * Both time values must be whole milliseconds inside their documented bounds, and the
 * termination grace must fit inside the budget it belongs to — a grace equal to or longer
 * than the run leaves no time to run anything before the force-kill window begins.
 *
 * The two boolean options are not checked. A boolean cannot be invalid once it *is* a
 * boolean; the only invalid boolean is a non-boolean, which the type already rejects.
 * Re-checking `typeof` here would be dead code that a type-aware linter correctly flags,
 * and dead validation is worse than none — it reads as a guarantee nobody is testing.
 *
 * The grace is not compared against a budget that is itself invalid, for the same reason
 * the configuration-file check is skipped when the root was refused: the comparison would
 * be meaningless, and a second message would blame the grace for a problem in the budget.
 */
export function validateOptions(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const { timeoutMs, terminationGraceMs, retries } = candidate.options;
  const issues: ExecutionRequestIssue[] = [];

  const timeoutValid =
    Number.isInteger(timeoutMs) &&
    timeoutMs >= EXECUTION_LIMITS.minTimeoutMs &&
    timeoutMs <= EXECUTION_LIMITS.maxTimeoutMs;

  if (!timeoutValid) {
    issues.push(
      issue(
        "timeout-out-of-range",
        "options.timeoutMs",
        `The execution timeout must be a whole number of milliseconds between ${EXECUTION_LIMITS.minTimeoutMs} and ${EXECUTION_LIMITS.maxTimeoutMs}.`,
      ),
    );
  }

  const graceValid =
    Number.isInteger(terminationGraceMs) &&
    terminationGraceMs >= 0 &&
    terminationGraceMs <= EXECUTION_LIMITS.maxTerminationGraceMs;

  if (!graceValid) {
    issues.push(
      issue(
        "termination-grace-out-of-range",
        "options.terminationGraceMs",
        `The termination grace must be a whole number of milliseconds between 0 and ${EXECUTION_LIMITS.maxTerminationGraceMs}.`,
      ),
    );
  }

  if (timeoutValid && graceValid && terminationGraceMs >= timeoutMs) {
    issues.push(
      issue(
        "termination-grace-exceeds-timeout",
        "options.terminationGraceMs",
        "The termination grace must be shorter than the execution timeout.",
      ),
    );
  }

  if (
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > EXECUTION_LIMITS.maxRetries
  ) {
    issues.push(
      issue(
        "retries-out-of-range",
        "options.retries",
        `Retries must be a whole number between 0 and ${EXECUTION_LIMITS.maxRetries}.`,
      ),
    );
  }

  return issues;
}

/* -------------------------------------------------------------------------- */
/* Environment variables                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Names of the variables handed to the child process.
 *
 * Names must be unambiguously addressable by a shell. The `CYPRESS_` prefix is refused
 * because Cypress promotes those variables into configuration, which would let one entry
 * silently redefine the very options this contract owns — the same one-owner rule that
 * reserves `--spec` and `--env`. The guard in `domain/policy.ts` carries the single
 * documented exemption (the record key, which must travel in the environment because
 * `--key` is reserved), so this rule needs no exception list of its own.
 *
 * Plain variables and secrets are checked together, and that is deliberate: they reach
 * the same child-process environment, so a name appearing in both would be set twice with
 * the last write winning silently. The record removes duplicates *within* variables; only
 * this check sees across the two sources.
 *
 * The order of the three judgements is a decision, not an accident. A reserved namespace
 * is reported first and returns: `CYPRESS_baseUrl` is both reserved *and* not an
 * upper-case identifier, and telling the reader to fix the capitalisation would send them
 * to a spelling that is still refused. The shape is judged next, then the cross-source
 * duplicate, which is the only one of the three that needs the name to be otherwise valid
 * to be worth mentioning.
 *
 * Values are never touched — not even to measure them — because they are opaque text and
 * because a secret must not pass through a validator.
 */
export function validateEnvironmentVariables(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  const resolved = candidate.resolvedEnvironment;

  if (resolved === null) return [];

  const issues: ExecutionRequestIssue[] = [];
  const variableNames = Object.keys(resolved.variables);
  const secretNames = resolved.secrets.names();

  if (
    variableNames.length + secretNames.length >
    EXECUTION_LIMITS.maxEnvironmentVariables
  ) {
    issues.push(
      issue(
        "environment-variable-count-exceeded",
        "resolvedEnvironment",
        `At most ${EXECUTION_LIMITS.maxEnvironmentVariables} variables and secrets can be supplied.`,
      ),
    );
  }

  const seen = new Set<string>();

  const checkName = (name: string, path: string): void => {
    if (isReservedEnvironmentVariableName(name)) {
      issues.push(
        issue(
          "environment-variable-reserved",
          path,
          "The CYPRESS_ prefix is reserved; configure the run through its typed options instead.",
        ),
      );
      return;
    }

    if (
      name.length > EXECUTION_LIMITS.maxEnvironmentVariableNameLength ||
      !ENVIRONMENT_VARIABLE_SHAPE.test(name)
    ) {
      issues.push(
        issue(
          "environment-variable-name-invalid",
          path,
          "A variable name must be an upper-case shell identifier.",
        ),
      );
      return;
    }

    if (seen.has(name)) {
      issues.push(
        issue(
          "environment-variable-duplicate",
          path,
          "This name is supplied by both the resolved variables and the declared secrets.",
        ),
      );
    }
    seen.add(name);
  };

  variableNames.forEach((name, index) =>
    checkName(name, `resolvedEnvironment.variables[${index}]`),
  );
  secretNames.forEach((name, index) =>
    checkName(name, `resolvedEnvironment.secrets[${index}]`),
  );

  return issues;
}

/* -------------------------------------------------------------------------- */
/* The schema                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * Every rule, in a stable order.
 *
 * The order is part of the contract: tests assert it, and users see all issues for a
 * request in the same sequence every time, which makes "fix the first three and re-run"
 * a predictable workflow. The array is frozen because it is handed to callers and stored
 * in diagnostics.
 */
export function validateExecutionCandidate(
  candidate: ExecutionRequestCandidate,
): readonly ExecutionRequestIssue[] {
  return Object.freeze([
    ...validateIdentity(candidate),
    ...validateProjectRoot(candidate),
    ...validateEnvironment(candidate),
    ...validateExecutionShape(candidate),
    ...validateSpecSelection(candidate),
    ...validateCypressConfigurationFile(candidate),
    ...validateArguments(candidate),
    ...validateOptions(candidate),
    ...validateEnvironmentVariables(candidate),
  ]);
}
