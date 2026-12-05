/**
 * Configuration overrides.
 *
 * Two rules shape this module.
 *
 * First, only what the request actually chose is emitted. Re-emitting a default as an
 * override would quietly beat the project's own configuration file, which is the
 * single most confusing thing a test runner can do to a team.
 *
 * Second, overrides are *generated*, never assembled from user text. Keys come from a
 * fixed table and values from typed settings, so the rendered token cannot contain the
 * separator that would split it into extra key–value pairs.
 */
import { EXECUTION_LIMITS } from "../../../domain/policy.js";

import type { CypressArgumentDiagnostic } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Types                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The settings this module is allowed to see.
 *
 * A structural subset of the request's settings, so the composer can be tested with a
 * literal and cannot accidentally start depending on the rest of the run.
 */
export interface ConfigurationOverrideSettings {
  readonly retries: number;
  readonly failFast: boolean;
}

/**
 * One setting's contribution.
 *
 * `value` is the rendered right-hand side only — `'3'`, `'true'` — because the
 * `key=value` shape belongs to the composer. Keeping that assignment in one place is
 * what makes a stray separator impossible to introduce by accident in a new
 * contributor.
 */
export interface ConfigurationOverrideContribution {
  readonly key: string;
  /** `null` means "this setting expresses no opinion and must not be emitted". */
  readonly value: string | null;
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
}

export interface ConfigurationOverrideResult {
  /** The single `--config` value, or `null` when nothing is overridden or it was refused. */
  readonly value: string | null;
  /** Keys actually emitted, in emission order, for audit records and summaries. */
  readonly keys: readonly string[];
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function blocking(
  code: CypressArgumentDiagnostic["code"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressArgumentDiagnostic {
  return Object.freeze({
    code,
    severity: "blocking",
    path,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/* -------------------------------------------------------------------------- */
/* Contributors                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Retries.
 *
 * Zero is the built-in default, so it is treated as "no opinion" rather than as an
 * instruction: a project that configures retries keeps them unless the caller asked
 * for a different number.
 */
function contributeRetries(
  settings: ConfigurationOverrideSettings,
): ConfigurationOverrideContribution {
  const { retries } = settings;

  if (
    !Number.isInteger(retries) ||
    retries < 0 ||
    retries > EXECUTION_LIMITS.maxRetries
  ) {
    return {
      key: "retries",
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
          "settings.retries",
          `Retries must be a whole number between 0 and ${EXECUTION_LIMITS.maxRetries}.`,
          "Correct the retry setting on the run.",
          [String(retries)],
        ),
      ]),
    };
  }

  if (retries === 0) {
    return { key: "retries", value: null, diagnostics: Object.freeze([]) };
  }

  return {
    key: "retries",
    value: String(retries),
    diagnostics: Object.freeze([]),
  };
}

/**
 * Fail-fast.
 *
 * `false` is the default, so it expresses no opinion. A non-boolean is refused rather
 * than coerced, because `'false'` and `0` mean different things to different readers
 * and the run must not guess which one was intended.
 */
function contributeFailFast(
  settings: ConfigurationOverrideSettings,
): ConfigurationOverrideContribution {
  const { failFast } = settings;

  if (typeof failFast !== "boolean") {
    return {
      key: "failFast",
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
          "settings.failFast",
          "The fail-fast setting must be true or false.",
          "Correct the setting on the run.",
          [String(failFast)],
        ),
      ]),
    };
  }

  if (!failFast) {
    return { key: "failFast", value: null, diagnostics: Object.freeze([]) };
  }

  return { key: "failFast", value: "true", diagnostics: Object.freeze([]) };
}

/**
 * The contributors, in emission order.
 *
 * Adding an overridable setting is one function plus one entry here; the composer
 * below needs no change, which is the point of the indirection.
 */
const OVERRIDE_CONTRIBUTORS: readonly ((
  settings: ConfigurationOverrideSettings,
) => ConfigurationOverrideContribution)[] = Object.freeze([
  contributeRetries,
  contributeFailFast,
]);

/* -------------------------------------------------------------------------- */
/* Composition                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Serialises typed settings into the single `--config` value.
 *
 * A partial emission is never produced: if any setting cannot be honoured, the whole
 * override is refused. Running with half of what was asked for would silently change
 * the outcome of the run, which is worse than not starting it.
 */
export function serialiseConfigurationOverrides(
  settings: ConfigurationOverrideSettings,
): ConfigurationOverrideResult {
  const diagnostics: CypressArgumentDiagnostic[] = [];
  const pairs: string[] = [];
  const keys: string[] = [];

  for (const contribute of OVERRIDE_CONTRIBUTORS) {
    const contribution = contribute(settings);
    diagnostics.push(...contribution.diagnostics);

    if (contribution.value === null) continue;

    // Safety net for future contributors: a value containing the separator, a space or
    // an equals sign would change the meaning of the token rather than its content.
    if (/[,=\s]/.test(contribution.value)) {
      diagnostics.push(
        blocking(
          "CYPRESS_CONFIGURATION_OVERRIDE_INVALID",
          `settings.${contribution.key}`,
          "An override value contains a character that would change how the configuration token is read.",
          "Report this: override values are generated and must never contain separators or spaces.",
          [contribution.key],
        ),
      );
      continue;
    }

    pairs.push(`${contribution.key}=${contribution.value}`);
    keys.push(contribution.key);
  }

  const refused = diagnostics.some(
    (diagnostic) => diagnostic.severity === "blocking",
  );
  if (refused || pairs.length === 0) {
    return {
      value: null,
      keys: Object.freeze([]),
      diagnostics: Object.freeze(diagnostics),
    };
  }

  return {
    value: pairs.join(","),
    keys: Object.freeze(keys),
    diagnostics: Object.freeze(diagnostics),
  };
}

/**
 * One-line description of the overrides, shared by inspection and log summaries.
 *
 * Names keys only, never values: a future override may carry something that should not
 * appear in a log, and this helper is the one place that wording is decided.
 */
export function describeConfigurationOverrides(
  overrides: ConfigurationOverrideResult,
): string {
  return overrides.keys.length === 0
    ? "project configuration"
    : `overridden: ${overrides.keys.join(", ")}`;
}
