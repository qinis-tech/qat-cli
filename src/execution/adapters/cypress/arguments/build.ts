/**
 * The builder.
 *
 * Pure and total: it returns a vector, or the reasons one cannot be produced. Assembly
 * is done by pushing whole tokens into a list and then ordering them by the published
 * role order — there is no point in this module where two tokens are concatenated,
 * because a concatenation is exactly how a value stops being data and starts being
 * syntax to somebody else's parser.
 *
 * Every flag is derived at most once, from exactly one field of the validated request.
 * That is why the duplicate rule lives in the extras module: it is the only place a
 * repeat can arrive.
 *
 *   • allowed flags and their rules → ../../../domain/policy.ts
 *   • field-to-flag mapping         → ./mapping.ts
 *   • value grammars                → ./browser.ts, ./specifications.ts, ./overrides.ts
 *   • conflicts                     → ./extras.ts
 */
import type { SpecSelection } from "../../../../core/domain/execution.js";
import type { CypressExecutionRequest } from "../../../domain/contracts.js";

import { renderBrowserSelection } from "./browser.js";
import type {
  CypressArgumentBuildOutcome,
  CypressArgumentDiagnostic,
  CypressArgumentSegment,
  CypressArgumentVector,
} from "./contracts.js";
import { hasBlockingDiagnostic } from "./contracts.js";
import { analyseExtras } from "./extras.js";
import { CYPRESS_ARGUMENT_ORDER } from "./mapping.js";
import { serialiseConfigurationOverrides } from "./overrides.js";
import {
  renderSpecifications,
  type SpecificationValidation,
} from "./specifications.js";

/* -------------------------------------------------------------------------- */
/* Limits                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Portable ceiling on the rendered command line.
 *
 * POSIX systems allow roughly two megabytes while Windows allows about thirty-two
 * kilobytes, so the lower limit is used: a plan accepted on one platform should not be
 * refused by the operating system on another. Re-exported from the adapter so the number has
 * one home while it belongs to the builder; when it moves into `EXECUTION_LIMITS` this
 * becomes a re-export of that field and nothing else changes.
 */
export const MAX_ARGUMENT_BYTES = 30_000;

/* -------------------------------------------------------------------------- */
/* Inputs                                                                     */
/* -------------------------------------------------------------------------- */

export interface CypressArgumentBuildInput {
  /** A request that validation has already accepted. */
  readonly request: CypressExecutionRequest;

  /**
   * Specification patterns resolved by the caller, and the authority when supplied.
   *
   * The request carries a framework-agnostic *selection*; only the layer that owns that
   * vocabulary can turn it into patterns. When the caller has done so, this module must not
   * second-guess the answer — so **presence**, not content, decides which source is read. An
   * explicitly empty list means "the caller resolved this to nothing", which is different
   * from omitting the field.
   */
  readonly specPatterns?: readonly string[];

  /**
   * Whether this run records to the dashboard.
   *
   * Supplied by the caller rather than read from the request, because the request
   * contract has no recording option yet. When one lands, this is the only line that
   * changes — and until then the default of `false` means `--record` is never emitted,
   * so `--parallel` is refused by the extras module with actionable guidance instead of
   * failing inside the framework.
   */
  readonly recording?: boolean;

  /**
   * Whether a record key reaches the child environment.
   *
   * Passed in rather than read here, because a key is a secret and this module must stay
   * a pure function of its arguments.
   */
  readonly recordKeyAvailable?: boolean;
}

/* -------------------------------------------------------------------------- */
/* Vocabulary adapters                                                        */
/* -------------------------------------------------------------------------- */

/**
 * Mode values that display a browser window.
 *
 * The shared domain owns this vocabulary, so this table is the adapter's translation of
 * it into the framework's `--headed` flag. A value that is not listed runs headless,
 * which is the safe direction where it matters: continuous integration, remote hosts and
 * containers have no display to show a window on.
 */
const HEADED_MODES: ReadonlySet<string> = new Set([
  "headed",
  "open",
  "interactive",
]);

/**
 * What the run was asked to select.
 *
 * Three outcomes, because "run whatever the project configures" and "run these files"
 * are different requests and neither is an error, while a kind this build cannot translate
 * must be refused rather than guessed at.
 */
type SelectorRead =
  | { readonly state: "project-default" }
  | { readonly state: "explicit"; readonly selectors: readonly string[] }
  | { readonly state: "unrecognised" };

/**
 * Reads the request's own selection by its declared discriminant.
 *
 * A `switch` on `kind` rather than a probe for a property. The earlier structural read looked
 * for `selectors`, which the shared union does not have — the result being that every
 * request-only path quietly ran the whole suite while looking perfectly healthy. The `default`
 * branch keeps the fail-closed property that read was trying to protect: a kind added upstream
 * produces a visible refusal instead of a silent "run everything", and because the union is
 * closed the branch is unreachable until someone adds a member.
 */
function readSelection(selection: SpecSelection): SelectorRead {
  switch (selection.kind) {
    case "all":
      return { state: "project-default" };

    case "suite":
      return { state: "explicit", selectors: [selection.suite] };

    case "spec":
      return { state: "explicit", selectors: [selection.specPattern] };

    case "specs":
      return selection.specPatterns.length === 0
        ? { state: "project-default" }
        : { state: "explicit", selectors: selection.specPatterns };

    default:
      return { state: "unrecognised" };
  }
}

/**
 * Decides which source describes the selection for this build.
 *
 * Presence of `specPatterns` wins, including an empty list: the caller has resolved the
 * selection and this module's job is to express it, not to re-open the question. Only when the
 * field is absent does the request's own selection get read.
 */
function resolveSelection(input: CypressArgumentBuildInput): SelectorRead {
  const supplied = input.specPatterns;

  if (supplied === undefined) return readSelection(input.request.specSelection);
  if (supplied.length === 0) return { state: "project-default" };
  return { state: "explicit", selectors: supplied };
}

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Position of each role in the published order.
 *
 * Ordering is a property of the specification rather than of statement order in this
 * file, so the rank comes from the mapping table. A stable sort then keeps each flag
 * immediately in front of the value that belongs to it.
 */
const ROLE_RANK: ReadonlyMap<CypressArgumentSegment["role"], number> = new Map(
  CYPRESS_ARGUMENT_ORDER.map((role, index) => [role, index] as const),
);

function segment(
  token: string,
  role: CypressArgumentSegment["role"],
  origin: CypressArgumentSegment["origin"],
  flag: string | null,
  sensitivity: CypressArgumentSegment["sensitivity"] = "public",
): CypressArgumentSegment {
  return Object.freeze({ token, role, origin, sensitivity, flag });
}

/** Bytes of every token plus one separator each, matching how a process counts arguments. */
function measure(segments: readonly CypressArgumentSegment[]): number {
  return new TextEncoder().encode(
    segments.map((entry) => entry.token).join("\u0000"),
  ).length;
}

/**
 * Absolute-path check for the configuration file.
 *
 * Paths are normalised to POSIX form upstream, where the project root is resolved, so a
 * leading slash is the correct test here and a platform-specific path cannot slip
 * through.
 */
function isAbsolutePath(value: string): boolean {
  return value.startsWith("/");
}

/* -------------------------------------------------------------------------- */
/* Builder                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * Builds the argument vector for a validated request.
 *
 * Stages, in order: read each concern, refuse if anything blocks, assemble by role,
 * measure, seal. A refusal never emits a partial vector: a command line missing half of
 * what was asked for would silently change the outcome of the run.
 */
export function buildCypressArgumentVector(
  input: CypressArgumentBuildInput,
): CypressArgumentBuildOutcome {
  const { request } = input;
  const recording = input.recording ?? false;

  const browser = renderBrowserSelection(
    request.browser.name,
    request.browser.channel,
  );

  const selection = resolveSelection(input);
  const specifications: SpecificationValidation =
    selection.state === "explicit"
      ? renderSpecifications(selection.selectors)
      : { value: null, count: 0, diagnostics: Object.freeze([]) };

  // A structural subset of the request's options: retries and fail-fast are the only
  // settings this tool overrides, and only where the caller expressed an opinion. An
  // absent fail-fast value means "not chosen", which the overrides module treats as
  // no opinion and therefore does not emit.
  const overrides = serialiseConfigurationOverrides({
    retries: request.options.retries,
    failFast: request.options.failFast ?? false,
  });

  const extras = analyseExtras(request.arguments, {
    record: recording,
    recordKeyAvailable: input.recordKeyAvailable ?? false,
  });

  const diagnostics: CypressArgumentDiagnostic[] = [...browser.diagnostics];

  if (selection.state === "unrecognised") {
    diagnostics.push(
      Object.freeze({
        code: "CYPRESS_SPECIFICATION_INVALID",
        severity: "blocking",
        path: "specSelection",
        message:
          "The specification selection uses a form this build cannot translate into framework arguments.",
        hint: "Select specifications explicitly, or let the project configuration decide what runs.",
        evidence: Object.freeze(["specSelection"]),
      }),
    );
  }

  diagnostics.push(...specifications.diagnostics);

  if (
    request.cypressConfigFile !== null &&
    !isAbsolutePath(request.cypressConfigFile)
  ) {
    diagnostics.push(
      Object.freeze({
        code: "CYPRESS_CONFIGURATION_FILE_INVALID",
        severity: "blocking",
        path: "cypressConfigFile",
        message:
          "The configuration file must be an absolute path before it reaches the framework.",
        hint: "Resolve the configuration file against the project root before starting the run.",
        evidence: Object.freeze([request.cypressConfigFile]),
      }),
    );
  }

  diagnostics.push(...overrides.diagnostics, ...extras.diagnostics);

  if (hasBlockingDiagnostic(diagnostics)) {
    return { ok: false, diagnostics: Object.freeze(diagnostics) };
  }

  const segments: CypressArgumentSegment[] = [
    segment("run", "command", "constant", null),
  ];

  if (browser.value !== null) {
    segments.push(
      segment("--browser", "browser", "request-field", "--browser"),
      segment(browser.value, "browser", "request-field", "--browser"),
    );
  }

  // Only headed is emitted. Headless is the framework default, and emitting both forms is
  // the classic way to end up with a contradictory pair of flags.
  if (HEADED_MODES.has(request.mode)) {
    segments.push(segment("--headed", "mode", "request-field", "--headed"));
  }

  if (recording) {
    segments.push(
      segment("--record", "recording", "request-field", "--record"),
    );
  }

  if (request.cypressConfigFile !== null) {
    segments.push(
      segment(
        "--config-file",
        "configuration-file",
        "request-field",
        "--config-file",
      ),
      segment(
        request.cypressConfigFile,
        "configuration-file",
        "request-field",
        "--config-file",
      ),
    );
  }

  if (overrides.value !== null) {
    segments.push(
      segment(
        "--config",
        "configuration-override",
        "request-field",
        "--config",
      ),
      segment(
        overrides.value,
        "configuration-override",
        "request-field",
        "--config",
      ),
    );
  }

  if (specifications.value !== null) {
    segments.push(
      segment("--spec", "specifications", "request-field", "--spec"),
      segment(
        specifications.value,
        "specifications",
        "request-field",
        "--spec",
      ),
    );
  }

  for (const extra of extras.extras) {
    segments.push(
      segment(extra.flag, "approved-extra", "approved-extra", extra.flag),
    );

    if (extra.value !== null) {
      segments.push(
        segment(extra.value, "approved-extra", "approved-extra", extra.flag),
      );
    }
  }

  // Stable sort: equal ranks keep insertion order, so a flag stays immediately in front of
  // the value that belongs to it. Sorted on a copy, never in place, so the list above stays
  // the readable record of what was added and by which concern.
  const ordered = [...segments];
  ordered.sort(
    (left, right) =>
      (ROLE_RANK.get(left.role) ?? 0) - (ROLE_RANK.get(right.role) ?? 0),
  );

  const byteLength = measure(ordered);

  if (byteLength > MAX_ARGUMENT_BYTES) {
    return {
      ok: false,
      diagnostics: Object.freeze([
        ...diagnostics,
        Object.freeze({
          code: "CYPRESS_ARGUMENTS_TOO_LARGE",
          severity: "blocking",
          path: "arguments",
          message:
            "The generated command line exceeds the portable operating-system limit.",
          hint: "Select fewer specifications, or move stable options into the project configuration.",
          evidence: Object.freeze([
            `${byteLength} bytes`,
            `${MAX_ARGUMENT_BYTES} bytes allowed`,
          ]),
        }),
      ]),
    };
  }

  const vector: CypressArgumentVector = Object.freeze({
    segments: Object.freeze(ordered),
    // Warnings survive into a successful result; they inform without preventing.
    diagnostics: Object.freeze(diagnostics),
    byteLength,
  });

  return { ok: true, vector };
}
