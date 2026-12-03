/**
 * Execution defaults.
 *
 * One frozen table, one source of truth. Precedence is
 * `user option → resolved configuration → built-in default`, and a default is
 * applied **only** where a value was omitted. An explicit `0`, `false`, `''` or
 * `[]` is a decision, not a gap, and is never replaced — which is why the input
 * types use `null`/`undefined` for "not provided" instead of relying on
 * falsiness.
 *
 * Every value here is documented with its reason, so "why is it headless by
 * default?" is answered where the default lives rather than in a design document
 * nobody opens during review.
 *
 * Shapes are borrowed from the shared domain rather than restated: `ExecutionMode`
 * and `SpecSelection` come from `core/domain/execution.ts`, so a mode renamed
 * there breaks this table instead of quietly leaving a dead literal behind.
 */
import { ExecutionMode } from "../../core/domain/execution.js";
import type {
  ExecutionOptions,
  SpecSelection,
} from "../../core/domain/execution.js";

import type { ExecutionOptionKey } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Shape                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The table of defaulted options.
 *
 * Keys deliberately match the option names used for provenance, so a default can
 * always be traced back to the option it belongs to. Values are expressed in the
 * same units as the contract: milliseconds with the unit in the field name.
 *
 * Two options are absent by construction — `environment` and
 * `resolvedEnvironment` — because both are resolved upstream; see
 * `EXECUTION_OPTIONS_WITHOUT_DEFAULT` below.
 */
export interface ExecutionDefaults {
  readonly mode: ExecutionMode;
  readonly browser: { readonly name: string; readonly channel: string | null };
  /** What to run; `{ kind: 'all' }` means "apply the project's own spec pattern". */
  readonly specSelection: SpecSelection;
  readonly cypressConfigFile: null;
  /** Raw, unpaired flags; the resolver pairs each one with its value. */
  readonly arguments: readonly string[];
  /**
   * How to run.
   *
   * Declared concretely rather than as `ExecutionOptions`, because that type marks
   * `failFast` and `terminationGraceMs` optional: a defaults table that omits a
   * default is not a defaults table. Assignability to `ExecutionOptions` is
   * asserted where the value is built.
   */
  readonly options: {
    readonly timeoutMs: number;
    readonly retries: number;
    readonly collectEvidence: boolean;
    readonly failFast: boolean;
    readonly terminationGraceMs: number;
  };
}

/* -------------------------------------------------------------------------- */
/* The table                                                                   */
/* -------------------------------------------------------------------------- */

export const EXECUTION_DEFAULTS: ExecutionDefaults = Object.freeze({
  /**
   * Runs without a visible browser.
   * The tool is used in CI, over SSH and inside containers far more often than on
   * a workstation, so the safe, non-interactive choice is the default and showing
   * a window is the deliberate opt-in.
   */
  mode: ExecutionMode.Headless,

  /**
   * Electron, because it ships with Cypress itself.
   * Any other browser assumes an installation the tool has not verified yet;
   * choosing one by default would turn a missing browser into a confusing
   * mid-run failure instead of an explicit user decision.
   */
  browser: Object.freeze({ name: "electron", channel: null }),

  /**
   * No explicit selection: Cypress applies its own configured spec pattern.
   * `all` therefore means "whatever the project already decided", not "run
   * nothing" — an empty selection would be indistinguishable from a mistake.
   */
  specSelection: Object.freeze({
    kind: "all",
  } as const satisfies SpecSelection),

  /**
   * No override: Cypress discovers the configuration file itself, which keeps
   * the contract from duplicating that discovery logic.
   */
  cypressConfigFile: null,

  /**
   * No extra flags beyond what the typed options already describe.
   *
   * Frozen even though the type is `readonly`: `readonly` is compile-time only, and
   * this array is a shared constant — one accidental `push` would corrupt every
   * subsequent request in the process.
   */
  arguments: Object.freeze([]),

  /**
   * Fifteen minutes overall, with a ten-second window between asking Cypress to
   * stop and forcing it to stop. Long enough for a realistic suite, short enough
   * that a hung CI job fails while a human is still watching.
   *
   * No retries unless asked for: a retry policy is a claim about flakiness and
   * should be chosen, not inherited silently. Every failure is reported by
   * default, and artefact capture is off because a failing run may photograph
   * production data.
   *
   * `satisfies` ties this object to the shared option shape, so a field renamed in
   * the domain becomes a compile error here rather than a default that is silently
   * ignored.
   */
  options: Object.freeze({
    timeoutMs: 900_000,
    retries: 0,
    collectEvidence: false,
    failFast: false,
    terminationGraceMs: 10_000,
  } satisfies ExecutionOptions),
});

/* -------------------------------------------------------------------------- */
/* Coverage guarantees                                                         */
/* -------------------------------------------------------------------------- */

/**
 * Options with no default at all.
 *
 * `environment` is selected upstream from the declared precedence; defaulting it
 * would mean running against a target nobody chose. `resolvedEnvironment` is an
 * outcome, not a knob — it is produced by the environment resolver or it is
 * absent, and a default would be an invented target.
 *
 * Recorded as data so the gap is a documented decision rather than an omission,
 * and so the coverage check below can account for it.
 */
export const EXECUTION_OPTIONS_WITHOUT_DEFAULT = Object.freeze([
  "environment",
  "resolvedEnvironment",
] as const satisfies readonly ExecutionOptionKey[]);

/** Options that must have a default. */
export type DefaultedOptionKey = Exclude<
  ExecutionOptionKey,
  (typeof EXECUTION_OPTIONS_WITHOUT_DEFAULT)[number]
>;

/** Fails to compile unless its argument is `never`. */
type AssertNone<T extends never> = T;

/**
 * Compile-time proof that the table covers every defaulted option.
 *
 * Adding an option to `ExecutionOptionKey` without giving it a default (or
 * listing it in `EXECUTION_OPTIONS_WITHOUT_DEFAULT`) now breaks the build, which
 * is exactly the traceability the option surface is meant to guarantee: every
 * supported input has a documented default or a documented reason it has none.
 */
export type DefaultsCoverage = AssertNone<
  Exclude<DefaultedOptionKey, keyof ExecutionDefaults>
>;
