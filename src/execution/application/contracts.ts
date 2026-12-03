/**
 * Inputs, ports and intermediate shapes for the execution request pipeline.
 *
 * Four representations, each earning its place:
 *
 *   1. `ExecutionRequestInput`     — loose: what the CLI, configuration and
 *                                    environment layers actually have (optionals,
 *                                    plain strings, nothing trusted).
 *   2. `ExecutionRequestCandidate` — complete: the same keys as the sealed request,
 *                                    still allowed to hold a value the schema is
 *                                    about to refuse.
 *   3. `CypressExecutionRequest`   — sealed (see `../domain/contracts.ts`).
 *   4. `ExecutionRequest`          — the framework-agnostic hand-off in
 *                                    `core/domain/execution.ts`, produced once the
 *                                    signal and the adapter exist.
 *
 * The candidate exists so that validation *is* the schema: it inspects exactly the
 * shape the request will have, so a newly added request field cannot slip past
 * validation by living only in the loose input.
 *
 * Convention used throughout, and the reason optionals are avoided where possible:
 * `undefined` means "the user supplied nothing", `null` means "the configuration
 * supplied nothing". Both differ from `0`, `false` and `[]`, which are real
 * decisions. Defaults are applied to the first two only.
 *
 * Nothing here is re-modelled from the shared domain. The environment arrives already
 * resolved, the selection arrives as the domain's own union, and the option shape is
 * the domain's `ExecutionOptions` with its optionality lifted — so this file adds
 * *looseness for input* and *strictness for output*, never a second vocabulary for
 * facts the domain already owns.
 *
 * Types and ports only — no logic, no I/O. Everything here is constructible in a test
 * without a filesystem, a process or a real clock.
 */
import type {
  ExecutionMode,
  ExecutionOptions,
  ResolvedExecutionEnvironment,
  SpecSelection,
} from "../../core/domain/execution.js";
import type {
  EnvironmentId,
  ExecutionId,
  IsoTimestamp,
} from "../../core/domain/primitives.js";
import type {
  CypressExecutionRequest,
  ExecutionRequestIssue,
  ExecutionRequestProvenance,
  OptionSource,
} from "../domain/contracts.js";

/* -------------------------------------------------------------------------- */
/* Ports                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * Time port.
 *
 * Injected rather than read directly so that `requestedAt` is deterministic in
 * tests and so the pipeline never touches ambient state. A clock is also the one
 * thing that makes two otherwise identical builds differ, which is worth being
 * explicit about.
 */
export interface Clock {
  now(): Date;
}

export interface ExecutionRequestDependencies {
  readonly clock: Clock;
}

/* -------------------------------------------------------------------------- */
/* Configuration projection                                                    */
/* -------------------------------------------------------------------------- */

/**
 * The narrow slice of resolved configuration that execution needs.
 *
 * `null` means "the configuration did not provide this". Execution never imports the
 * configuration module: the composition layer maps `ResolvedConfiguration` onto this
 * projection once, which keeps the two modules independent and this pipeline a pure
 * function of its arguments — no circular imports, and no 400-line fixture to build a
 * request in a test.
 *
 * Flat names (`timeoutMs`) mirror the configuration surface; nesting happens in the
 * candidate, because that is the contract's shape, not configuration's.
 *
 * What is deliberately absent: anything about the target environment (the environment
 * layer owns that and hands over a finished resolution) and the spec selection (a run
 * selection, never a project-level default).
 */
export interface ExecutionConfigurationValues {
  readonly mode: ExecutionMode | null;
  readonly browser: {
    readonly name: string;
    readonly channel: string | null;
  } | null;
  readonly cypressConfigFile: string | null;
  /** Raw, unpaired flags: pairing happens here, not in the configuration loader. */
  readonly arguments: readonly string[] | null;
  readonly timeoutMs: number | null;
  readonly terminationGraceMs: number | null;
  readonly retries: number | null;
  readonly failFast: boolean | null;
  readonly collectEvidence: boolean | null;
}

/* -------------------------------------------------------------------------- */
/* Environment input                                                           */
/* -------------------------------------------------------------------------- */

/**
 * The environment, already reduced to exactly one profile upstream.
 *
 * Profiles are never merged here, and no variable is re-resolved here: `resolved` is
 * the environment layer's own verdict, carrying the base URL, its source, the
 * non-sensitive variables and the redacting `ResolvedSecrets` container. Copying
 * those into separate fields would give the tool a second redaction path, and the
 * second one is always the weaker.
 *
 * `id` is nullable only so that "no environment was reported" becomes a validation
 * issue with a clear code instead of a throw during resolution. `resolved` is
 * nullable for the legitimate case of a project that declares no environments.
 */
export interface ExecutionEnvironmentInput {
  readonly id: EnvironmentId | null;
  readonly resolved: ResolvedExecutionEnvironment | null;
}

/* -------------------------------------------------------------------------- */
/* User options                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Options as the user expressed them.
 *
 * Every field is optional and no value is trusted. `arguments` is the raw argv slice
 * (`['--tag', 'smoke', '--parallel']`); pairing flags with values is the pipeline's
 * job, so the CLI stays a thin translator that only splits tokens.
 *
 * `specSelection` is the domain's union rather than a list of strings, because
 * building it *is* the translation the CLI already does (`--spec a,b --suite smoke`
 * becomes one selection) and a union cannot express the contradictory pair
 * "all specs and also this one spec".
 *
 * The environment is intentionally absent: it is selected upstream from the declared
 * precedence and arrives as one resolved profile.
 */
export interface ExecutionUserOptions {
  readonly mode?: ExecutionMode;
  readonly browser?: {
    readonly name: string;
    readonly channel?: string | null;
  };
  /** Replaces any other selection; it is never merged with one. */
  readonly specSelection?: SpecSelection;
  readonly cypressConfigFile?: string;
  readonly arguments?: readonly string[];
  readonly timeoutMs?: number;
  readonly terminationGraceMs?: number;
  readonly retries?: number;
  readonly failFast?: boolean;
  readonly collectEvidence?: boolean;
}

/** Everything the pipeline needs before anything has been resolved. */
export interface ExecutionRequestInput {
  readonly executionId: ExecutionId;
  readonly projectRoot: string;
  readonly user: ExecutionUserOptions;
  readonly configuration: ExecutionConfigurationValues;
  readonly environment: ExecutionEnvironmentInput;
}

/* -------------------------------------------------------------------------- */
/* Candidate                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * An argument after pairing, before value validation.
 *
 * `flag` stays a plain string here precisely because an unknown or reserved flag must
 * be reportable; narrowing it earlier would turn a helpful message into a type error
 * the user never sees.
 */
export interface CypressArgumentCandidate {
  readonly flag: string;
  readonly value: string | null;
  readonly source: OptionSource;
}

/**
 * The option shape with every default applied.
 *
 * `Required` lifts the two optional members of the domain's `ExecutionOptions` and
 * adds nothing else, so this type cannot drift from the shared one: a field added
 * there appears here automatically, and a field renamed there breaks here.
 */
export type ResolvedExecutionOptions = Required<ExecutionOptions>;

/**
 * The candidate: every default applied, nothing validated.
 *
 * Identical to `CypressExecutionRequest` except that `contractVersion` is omitted — it
 * is a constant of the contract, not an input to it — and `mode` is widened to
 * `string`, because an invalid mode must be reportable rather than rejected by the
 * type system. That relationship is asserted below, so the two cannot drift apart.
 */
export interface ExecutionRequestCandidate {
  readonly executionId: ExecutionId;
  readonly requestedAt: IsoTimestamp;
  readonly projectRoot: string;
  readonly environment: EnvironmentId;
  readonly resolvedEnvironment: ResolvedExecutionEnvironment | null;
  /** Widened on purpose; validation narrows it back to `ExecutionMode`. */
  readonly mode: string;
  readonly browser: { readonly name: string; readonly channel: string | null };
  readonly specSelection: SpecSelection;
  readonly options: ResolvedExecutionOptions;
  readonly cypressConfigFile: string | null;
  readonly arguments: readonly CypressArgumentCandidate[];
  readonly provenance: ExecutionRequestProvenance;
}

/**
 * Result of resolution: the candidate plus anything that could not be paired.
 *
 * Pairing issues are returned alongside rather than fused into the candidate, because
 * "the flag list is malformed" is a different kind of fact from "this field holds a
 * bad value", and keeping them separate makes each stage testable on its own.
 */
export interface ExecutionResolution {
  readonly candidate: ExecutionRequestCandidate;
  readonly issues: readonly ExecutionRequestIssue[];
}

/* -------------------------------------------------------------------------- */
/* Shape guarantee                                                             */
/* -------------------------------------------------------------------------- */

/** Fails to compile unless its argument is `never`. */
type AssertNone<T extends never> = T;

type RequestOptionKeys = Exclude<
  keyof CypressExecutionRequest,
  "contractVersion"
>;
type CandidateOptionKeys = keyof ExecutionRequestCandidate;

/**
 * Compile-time proof that the candidate mirrors the request key for key.
 *
 * Adding a field to `CypressExecutionRequest` without teaching the candidate about it
 * (and therefore without a validation rule) becomes a build failure instead of a field
 * that silently bypasses the schema.
 *
 * The symmetric difference is computed in one `Exclude`: `Exclude` distributes over the
 * union, so every key present in exactly one of the two sets survives. Matching shapes
 * therefore reduce to a plain `never`, and a mismatch reports the offending key by name
 * — `Type '"options"' does not satisfy the constraint 'never'` — which is a better
 * message than "false is not true".
 *
 * Key-level only: it does not compare nested shapes, so `mode` being widened to
 * `string` in the candidate is invisible to it — deliberately, since `mode` is the one
 * field allowed to differ.
 */
export type CandidateShapeCoverage = AssertNone<
  Exclude<
    RequestOptionKeys | CandidateOptionKeys,
    RequestOptionKeys & CandidateOptionKeys
  >
>;
