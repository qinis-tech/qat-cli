/**
 * Cypress resolution contract.
 *
 * The shared vocabulary for "which Cypress belongs to this project". It is
 * deliberately data-only: no filesystem access, no resolution logic, no imports
 * from the execution or configuration modules. Everything that resolves, checks
 * or reports Cypress speaks through these types, which is what keeps one answer
 * authoritative instead of three plausible ones.
 *
 * Three invariants hold for every value described here:
 *
 *  1. `detected` means a usable local package was identified — not that a folder
 *     by that name exists.
 *  2. Every candidate that was found is recorded, including the ones that lost,
 *     so an ambiguous installation can be explained rather than guessed at.
 *  3. Diagnostics carry safe evidence only: paths, versions and layout facts.
 *     Never file contents, never environment values.
 */

/**
 * Absolute filesystem path.
 *
 * Named here rather than imported: the shared primitives module holds identity and
 * time, and nothing in this module needs either of those. Paths are a different
 * family of value, and resolution is where they first matter.
 *
 * The alias follows the same convention as the shared primitives — a documented
 * `string`, not a brand — so it costs nothing at runtime and reads as intent at
 * every declaration. If a shared path primitive arrives later, this alias is the
 * one line to change, and the compiler will point at every consumer.
 */
export type AbsolutePath = string;

/**
 * Every reason resolution can fail or deserve a warning.
 *
 * Kept as a runtime list as well as a union so tests can assert that each code is
 * reachable and the diagnostics catalogue can assert that each one has guidance.
 * A code earns its place only by having a distinct remedy — two codes with the
 * same fix would be one code.
 */
export const CYPRESS_RESOLUTION_DIAGNOSTIC_CODES = [
  "CYPRESS_PROJECT_MANIFEST_UNREADABLE",
  "CYPRESS_NOT_INSTALLED",
  "CYPRESS_DECLARED_NOT_INSTALLED",
  "CYPRESS_INSTALLED_NOT_DECLARED",
  "CYPRESS_PACKAGE_UNREADABLE",
  "CYPRESS_VERSION_UNREADABLE",
  "CYPRESS_VERSION_UNSUPPORTED",
  "CYPRESS_DECLARED_RANGE_UNSATISFIED",
  "CYPRESS_AMBIGUOUS_INSTALLATION",
  "CYPRESS_OUTSIDE_WORKSPACE",
  "CYPRESS_EXECUTABLE_MISSING",
  "CYPRESS_EXECUTABLE_NOT_EXECUTABLE",
  "CYPRESS_EXECUTABLE_OUTSIDE_PACKAGE",
  "CYPRESS_UNSUPPORTED_LAYOUT",
  "CYPRESS_GLOBAL_ONLY_INSTALLATION",
  "CYPRESS_RESOLUTION_BOUNDED",
] as const;

export type CypressResolutionDiagnosticCode =
  (typeof CYPRESS_RESOLUTION_DIAGNOSTIC_CODES)[number];

/**
 * How much a diagnostic should change the caller's behaviour.
 *
 * `blocking` — nothing can be launched. `warning` — a run is possible, but the
 * situation is worth saying out loud (for example a second Cypress copy exists,
 * or the installed version was never declared by the project).
 */
export type CypressDiagnosticSeverity = "blocking" | "warning";

/**
 * A structured, actionable diagnostic.
 *
 * `evidence` holds the concrete facts a reader needs to act: competing package
 * paths, versions, the workspace boundary, the depth limit that was reached.
 * Because it never holds file contents or environment values, a diagnostic can be
 * printed, embedded in a report or attached to a ticket without a redaction pass.
 */
export interface CypressResolutionDiagnostic {
  readonly code: CypressResolutionDiagnosticCode;
  readonly severity: CypressDiagnosticSeverity;
  readonly message: string;
  readonly hint: string;
  readonly evidence: readonly string[];
}

/** How the project's dependencies are physically laid out on disk. */
export const CYPRESS_LAYOUTS = [
  "node_modules",
  "pnpm",
  "yarn-pnp",
  "none",
] as const;

export type CypressLayout = (typeof CYPRESS_LAYOUTS)[number];

/**
 * Where a candidate was discovered during the upward walk.
 *
 * The distinction is what makes an ambiguity message useful: "the project's own
 * copy is 13.7 while the workspace root hoists 14.2" is actionable, whereas
 * "two versions found" is not.
 */
export type CypressCandidateSource = "direct" | "hoisted" | "workspace";

/**
 * One discovered installation, whether or not it won.
 *
 * `packageRoot` is the real path after symlink resolution, so a caller can reason
 * about containment and de-duplication without repeating the filesystem work.
 */
export interface CypressPackageCandidate {
  /** Real path of the `cypress` package directory, with symlinks already followed. */
  readonly packageRoot: AbsolutePath;
  /** The manifest the version was read from; reading it again is unnecessary. */
  readonly manifestPath: AbsolutePath;
  /** `null` when the manifest exists but reports no usable semantic version. */
  readonly version: string | null;
  readonly source: CypressCandidateSource;
  /** The module directory that was being inspected when this candidate was found. */
  readonly moduleDirectory: AbsolutePath;
  /** `null` when the project declares no range at all, so nothing can be satisfied. */
  readonly satisfiesDeclaredRange: boolean | null;

  /**
   * The executable path the manifest declares, relative to the package, or `null`.
   *
   * Carried because the executable resolver would otherwise re-read a manifest this layer has already parsed —
   * one file read twice, for a field that was in hand. It also removes a second place that knows the shape of a
   * `bin` declaration.
   *
   * `null` covers three situations that need no distinction at this level: no `bin` field, a `bin` map without a
   * `cypress` key, and a malformed declaration. The executable resolver reports all three as "no declared entry",
   * because the remedy is the same for each.
   */
  readonly binEntry: string | null;
}

/** The kinds of entry point resolution can hand back. */
export const CYPRESS_EXECUTABLE_KINDS = ["shim", "bin-entry"] as const;

export type CypressExecutableKind = (typeof CYPRESS_EXECUTABLE_KINDS)[number];

/**
 * The platform suffixes a shim may carry.
 *
 * Existence only. Which of these is *tried first* is a resolution concern and lives
 * with the search, because the order differs by platform and changes for reasons this
 * contract should not have an opinion about.
 */
export const CYPRESS_SHIM_VARIANTS = [".cmd", ".exe", ".ps1", ""] as const;

export type CypressShimVariant = (typeof CYPRESS_SHIM_VARIANTS)[number];

/**
 * The entry point that will actually be launched.
 *
 * `shim` is the package manager's binary link (`node_modules/.bin/cypress`), which
 * is what a user runs. `bin-entry` is the package's own declared entry point, used
 * only when the shim has been pruned. `variant` records the platform suffix that
 * matched, so Windows behaviour is auditable rather than assumed.
 *
 * Note what this is *not*: it is a file, not a way to start one. Whether that file is
 * interpreted by a runtime or executed directly is a separate projection, decided later
 * and recorded elsewhere, so that a change of launch strategy never alters the meaning of
 * a resolution that was already stored or reported.
 */
export interface CypressExecutable {
  readonly path: AbsolutePath;
  readonly kind: CypressExecutableKind;
  readonly variant: CypressShimVariant;
}

/**
 * The answer, with its reasoning attached.
 *
 * A resolution is always returned — never thrown, never partially populated in a
 * way a caller must guess about. Callers decide what to do with diagnostics; the
 * resolver's only obligation is to be honest and complete.
 */
export interface CypressResolution {
  readonly detected: boolean;
  readonly layout: CypressLayout;
  readonly projectRoot: AbsolutePath;
  readonly workspaceRoot: AbsolutePath;
  /** The range the project declares, such as `^14.0.0`; `null` when undeclared. */
  readonly declaredRange: string | null;
  /** Which manifest field the range came from, for example `devDependencies`. */
  readonly declaredRangeField: string | null;
  /** False when the project manifest was missing or unreadable. */
  readonly manifestReadable: boolean;
  /** The winning candidate: the nearest one found inside the approved boundary. */
  readonly selected: CypressPackageCandidate | null;
  /** Every candidate found, nearest first. Always includes `selected` when set. */
  readonly candidates: readonly CypressPackageCandidate[];
  readonly executable: CypressExecutable | null;
  /**
   * Whether the located file carries an execute permission.
   *
   * Recorded because it is real information about the installation, and because it is
   * the one fact a direct-execution strategy would need. It is *not* a precondition for
   * a run: see `isCypressResolved`.
   */
  readonly executableIsExecutable: boolean;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
}

/**
 * The compatibility window this tool supports.
 *
 * A policy object rather than two constants so a caller can reason about, and a
 * test can vary, the supported range without touching resolution logic. The upper
 * bound is exclusive, because a new major version is unexplored rather than
 * merely newer.
 */
export interface CypressCompatibilityPolicy {
  readonly minimum: string;
  readonly maximumExclusive: string;
  isSupported(version: string): boolean;
}

/**
 * True when there is nothing left to do: a package was found, an entry point was
 * located, and nothing blocking remains. The only predicate callers should use
 * before starting a run.
 *
 * `executableIsExecutable` is deliberately not part of the test. The entry point is
 * interpreted by a runtime, which needs no execute bit — so requiring one would report a
 * healthy installation on a `noexec` mount, or an unchecked-out `bin-entry`, as unusable.
 * The bit is still carried on the resolution for the one case that needs it: a policy that
 * permits direct shim execution. If that ever becomes the default, this predicate must
 * change with it, and this comment is the reminder.
 */
export function isCypressResolved(resolution: CypressResolution): boolean {
  return (
    resolution.detected &&
    resolution.selected !== null &&
    resolution.executable !== null &&
    !resolution.diagnostics.some((entry) => entry.severity === "blocking")
  );
}

/** Every blocking diagnostic, in the order resolution produced them. */
export function blockingCypressDiagnostics(
  resolution: CypressResolution,
): readonly CypressResolutionDiagnostic[] {
  return resolution.diagnostics.filter(
    (entry) => entry.severity === "blocking",
  );
}

/**
 * A one-line, safe summary for logs and report footers.
 *
 * Built from a version, a source, a path and counts — never from manifest content.
 */
export function describeCypressResolution(
  resolution: CypressResolution,
): string {
  const diagnostics = `${resolution.diagnostics.length} diagnostic(s)`;

  if (resolution.selected === null) {
    return `cypress not resolved · ${resolution.layout} layout · ${diagnostics}`;
  }

  return [
    `cypress ${resolution.selected.version ?? "version unknown"}`,
    resolution.selected.source,
    resolution.executable === null
      ? "no executable"
      : resolution.executable.path,
    `${resolution.candidates.length} candidate(s)`,
    diagnostics,
  ].join(" · ");
}
