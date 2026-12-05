/**
 * Approved extras, and the conflicts they can create.
 *
 * Extras are the only place a duplicate flag can arrive. Every other flag is derived
 * exactly once from a typed request field, so this module owns the duplicate rule and
 * the handful of real framework conflicts that no single flag can express on its own.
 *
 * Two severities, deliberately different:
 *
 *  - `blocking` — the run would not do what was asked (a repeated flag, a framework
 *    switch that cannot work on its own).
 *  - `warning`   — the framework would accept the invocation and ignore the intent
 *    (a dashboard label without recording).
 */
import type { CypressArgument } from "../../../domain/contracts.js";
import {
  APPROVED_CYPRESS_ARGUMENTS,
  EXECUTION_LIMITS,
  RESERVED_FLAG_OWNERS,
  isApprovedCypressFlag,
  isReservedCypressFlag,
} from "../../../domain/policy.js";

import type { CypressArgumentDiagnostic } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * An extra as it arrives, before approval.
 *
 * The flag is typed as `string` on purpose. Values reaching this module may come from a
 * request built elsewhere, deserialised from storage or replayed from a previous run, so
 * "it is typed as approved" is a claim about the compiler, not about the data. Widening
 * here is what makes the approval check meaningful — and it gives the validator a real
 * type to narrow, instead of an intersection that collapses to `never`.
 */
export interface CypressArgumentCandidate {
  readonly flag: string;
  readonly value: string | null;
  readonly source: CypressArgument["source"];
}

/**
 * What the analysis needs to know about the rest of the run.
 *
 * Only the facts that change a verdict: whether recording is on, and whether a record
 * key is available to the child environment. Everything else about the request is
 * irrelevant here, which keeps this module honest about its inputs.
 */
export interface ExtrasContext {
  readonly record: boolean;
  /** True when a record key reaches the child environment; the key itself is never an argument. */
  readonly recordKeyAvailable: boolean;
}

export interface ExtrasAnalysis {
  /** Valid extras, sorted by flag then value so emission order is stable. */
  readonly extras: readonly CypressArgument[];
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
}

/**
 * The result of validating one candidate.
 *
 * A successful validation returns an *approved* argument, so the caller never has to
 * re-assert the narrowing that just happened — the type of the value carries the proof.
 */
type ExtraValidation =
  | { readonly ok: true; readonly extra: CypressArgument }
  | {
      readonly ok: false;
      readonly diagnostics: readonly CypressArgumentDiagnostic[];
    };

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Flags that only mean something when a run is recorded.
 *
 * Named as data because they drive a warning, and a warning worth writing is worth
 * keeping in one place rather than spread across conditions.
 */
export const DASHBOARD_FLAGS: readonly string[] = Object.freeze([
  "--group",
  "--tag",
  "--ci-build-id",
]);

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function diagnostic(
  code: CypressArgumentDiagnostic["code"],
  severity: CypressArgumentDiagnostic["severity"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressArgumentDiagnostic {
  return Object.freeze({
    code,
    severity,
    path,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

function blocking(
  code: CypressArgumentDiagnostic["code"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressArgumentDiagnostic {
  return diagnostic(code, "blocking", path, message, hint, evidence);
}

function refuse(
  code: CypressArgumentDiagnostic["code"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): ExtraValidation {
  return {
    ok: false,
    diagnostics: Object.freeze([blocking(code, path, message, hint, evidence)]),
  };
}

/** Stable ordering: flag first, then value, so two runs of the same request agree. */
function compareExtras(left: CypressArgument, right: CypressArgument): number {
  if (left.flag !== right.flag) return left.flag < right.flag ? -1 : 1;
  if (left.value === right.value) return 0;
  if (left.value === null) return -1;
  if (right.value === null) return 1;
  return left.value < right.value ? -1 : 1;
}

/* -------------------------------------------------------------------------- */
/* One flag                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Validates a single extra against the approved table.
 *
 * Reported in the order a reader would fix them: is the flag allowed at all, does it
 * take a value, is that value acceptable. A successful result carries the argument
 * retyped as approved, so duplicates and conflicts downstream can trust it.
 */
function validateExtra(
  candidate: CypressArgumentCandidate,
  index: number,
): ExtraValidation {
  const path = `arguments[${index}]`;
  const { flag, value } = candidate;

  if (isReservedCypressFlag(flag)) {
    const owner = RESERVED_FLAG_OWNERS[flag];
    return refuse(
      "CYPRESS_ARGUMENT_RESERVED",
      path,
      `${flag} is derived from the "${owner}" option and cannot be passed directly.`,
      `Set the "${owner}" option instead of the raw flag.`,
      [flag],
    );
  }

  if (!isApprovedCypressFlag(flag)) {
    return refuse(
      "CYPRESS_ARGUMENT_UNSUPPORTED",
      path,
      `${flag} is not an approved framework flag.`,
      "Use one of the approved flags, or move the behaviour into the project configuration.",
      [flag],
    );
  }

  const policy = APPROVED_CYPRESS_ARGUMENTS[flag];

  if (policy.requiresValue && value === null) {
    return refuse(
      "CYPRESS_ARGUMENT_VALUE_MISSING",
      path,
      `${flag} requires a value.`,
      "Supply the value immediately after the flag.",
      [flag],
    );
  }

  if (!policy.requiresValue && value !== null) {
    return refuse(
      "CYPRESS_ARGUMENT_VALUE_UNEXPECTED",
      path,
      `${flag} does not accept a value.`,
      "Remove the value that follows the flag.",
      [flag],
    );
  }

  if (value !== null) {
    if (value.trim().length === 0) {
      return refuse(
        "CYPRESS_ARGUMENT_VALUE_INVALID",
        path,
        `The value supplied to ${flag} is empty.`,
        "Supply a non-empty value, or remove the flag.",
        [flag],
      );
    }

    if (policy.valuePattern !== null && !policy.valuePattern.test(value)) {
      return refuse(
        "CYPRESS_ARGUMENT_VALUE_INVALID",
        path,
        `The value supplied to ${flag} contains characters that are not allowed.`,
        "Use letters, digits, spaces, dots, dashes, underscores or commas.",
        [flag],
      );
    }
  }

  // `flag` is narrowed to ApprovedCypressFlag here; the object literal records that.
  return {
    ok: true,
    extra: Object.freeze({ flag, value, source: candidate.source }),
  };
}

/* -------------------------------------------------------------------------- */
/* Conflicts between flags                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Conflicts that only exist once every flag is known.
 *
 * These are the failures users actually hit, and each one would otherwise surface as a
 * framework error after a process had started: parallelism needs recording, recording
 * needs a key, and dashboard labels are meaningless without recording.
 */
function analyseConflicts(
  flags: ReadonlySet<string>,
  context: ExtrasContext,
): readonly CypressArgumentDiagnostic[] {
  const diagnostics: CypressArgumentDiagnostic[] = [];

  if (flags.has("--parallel") && !context.record) {
    diagnostics.push(
      blocking(
        "CYPRESS_PARALLEL_WITHOUT_RECORD",
        "arguments",
        "Parallel execution requires recording, which this run does not enable.",
        "Enable recording on the run, or remove the parallel flag.",
        ["--parallel", "record=false"],
      ),
    );
  }

  if (context.record && !context.recordKeyAvailable) {
    diagnostics.push(
      blocking(
        "CYPRESS_RECORD_KEY_MISSING",
        "settings.record",
        "Recording was requested but no record key is available to the run.",
        "Provide the record key through the environment; it is never accepted as an argument.",
        ["settings.record=true"],
      ),
    );
  }

  if (!context.record && DASHBOARD_FLAGS.some((flag) => flags.has(flag))) {
    diagnostics.push(
      diagnostic(
        "CYPRESS_DASHBOARD_FLAG_WITHOUT_RECORD",
        "warning",
        "arguments",
        "Dashboard flags were supplied but recording is disabled, so they will have no effect.",
        "Enable recording, or remove the dashboard flags.",
        DASHBOARD_FLAGS.filter((flag) => flags.has(flag)),
      ),
    );
  }

  return diagnostics;
}

/* -------------------------------------------------------------------------- */
/* The analysis                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Validates the approved extras and reports cross-flag conflicts.
 *
 * The flag set is built from approved entries only: a flag that was itself refused must
 * not be able to trigger a conflict about flags, because that would produce a second
 * message the reader cannot act on yet.
 */
export function analyseExtras(
  candidates: readonly CypressArgumentCandidate[],
  context: ExtrasContext,
): ExtrasAnalysis {
  if (candidates.length > EXECUTION_LIMITS.maxArguments) {
    return {
      extras: Object.freeze([]),
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_ARGUMENT_COUNT_EXCEEDED",
          "arguments",
          `At most ${EXECUTION_LIMITS.maxArguments} extra framework flags can be passed.`,
          "Move stable options into the project configuration instead.",
          [`${candidates.length} flags`],
        ),
      ]),
    };
  }

  const diagnostics: CypressArgumentDiagnostic[] = [];
  const usable: CypressArgument[] = [];
  const accepted = new Set<string>();

  for (const [index, candidate] of candidates.entries()) {
    const validated = validateExtra(candidate, index);

    if (!validated.ok) {
      diagnostics.push(...validated.diagnostics);
      continue;
    }

    if (accepted.has(validated.extra.flag)) {
      diagnostics.push(
        blocking(
          "CYPRESS_ARGUMENT_DUPLICATE",
          `arguments[${index}]`,
          `${validated.extra.flag} was supplied more than once.`,
          "Supply the flag once; the framework does not merge repeated flags.",
          [validated.extra.flag],
        ),
      );
      continue;
    }

    accepted.add(validated.extra.flag);
    usable.push(validated.extra);
  }

  diagnostics.push(...analyseConflicts(accepted, context));

  return {
    extras: Object.freeze([...usable].sort(compareExtras)),
    diagnostics: Object.freeze(diagnostics),
  };
}
