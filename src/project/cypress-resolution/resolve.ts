/**
 * The resolver.
 *
 * One total function: it returns a resolution for every input, including nonsense
 * input, and it never throws. The steps below are the documented order, and each step
 * can only *add* diagnostics — never remove an earlier explanation. That property is
 * what makes a report trustworthy: the reason a version was rejected is never
 * overwritten by a later, more specific check.
 *
 * The boundary comes from the host, not from the caller. There is exactly one approved
 * workspace root in a process, and letting a parameter restate it would be the first
 * step towards two of them.
 *
 * Each step that owns a decision lives in its own function below. The composition that
 * remains is deliberately short enough to check against the numbered comments: if a step
 * is added to the list, it becomes an obvious missing line rather than another nesting
 * level in an already deep branch.
 */
import { join } from "node:path";

import { selectCandidate } from "./ambiguity.js";
import {
  buildResolutionContext,
  type CypressResolutionContext,
} from "./context.js";
import type {
  AbsolutePath,
  CypressCompatibilityPolicy,
  CypressExecutable,
  CypressLayout,
  CypressPackageCandidate,
  CypressResolution,
  CypressResolutionDiagnostic,
} from "./contracts.js";
import { resolveExecutable } from "./executable.js";
import type { CypressResolutionHost } from "./host.js";
import {
  discoverCandidates,
  readDeclaredRange,
  type DeclaredRange,
} from "./package.js";

export interface CypressResolutionDependencies {
  readonly host: CypressResolutionHost;
  /** The version window this build supports; injected so tests can vary it. */
  readonly compatibility: CypressCompatibilityPolicy;
  /** Range satisfaction, supplied by the shared version utilities. */
  readonly satisfiesRange: (version: string, range: string) => boolean;
}

function diagnostic(
  code: CypressResolutionDiagnostic["code"],
  severity: CypressResolutionDiagnostic["severity"],
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressResolutionDiagnostic {
  return Object.freeze({
    code,
    severity,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/**
 * Assembles the final value.
 *
 * Written as explicit field assignment rather than a spread of partial values: every
 * property appears once, defaults are visible, and adding a field to the contract
 * forces a decision here instead of silently inheriting `undefined`.
 */
function assemble(input: {
  readonly projectRoot: AbsolutePath;
  readonly workspaceRoot: AbsolutePath;
  readonly layout: CypressLayout;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
  readonly declared?: DeclaredRange | null;
  readonly manifestReadable?: boolean;
  readonly selected?: CypressPackageCandidate | null;
  readonly candidates?: readonly CypressPackageCandidate[];
  readonly executable?: CypressExecutable | null;
  readonly executableIsExecutable?: boolean;
}): CypressResolution {
  const selected = input.selected ?? null;

  // Extracted before use: a version read once is easier to reason about than a chain
  // of null checks, and it keeps the "did we identify a package?" test to one line.
  const version = selected?.version ?? null;

  return Object.freeze({
    // `detected` answers "did we identify a Cypress package with a readable version?".
    // Whether it can actually be launched is a different question, answered by
    // `isCypressResolved`, which also requires an executable and no blocking issues.
    detected: version !== null,
    layout: input.layout,
    projectRoot: input.projectRoot,
    workspaceRoot: input.workspaceRoot,
    declaredRange: input.declared?.range ?? null,
    declaredRangeField: input.declared?.field ?? null,
    manifestReadable: input.manifestReadable ?? false,
    selected,
    candidates: Object.freeze([...(input.candidates ?? [])]),
    executable: input.executable ?? null,
    executableIsExecutable: input.executableIsExecutable ?? false,
    diagnostics: Object.freeze([...input.diagnostics]),
  });
}

/** Step 1's whole content: the only refusal that is decided before any search happens. */
function outsideWorkspaceDiagnostic(
  context: CypressResolutionContext,
  workspaceRoot: AbsolutePath,
): CypressResolutionDiagnostic {
  return diagnostic(
    "CYPRESS_OUTSIDE_WORKSPACE",
    "blocking",
    "The project root is outside the approved workspace root, so its dependencies cannot be resolved.",
    "Pass a project root that lives inside the workspace this tool was started from.",
    [context.projectRoot, workspaceRoot],
  );
}

/**
 * Step 2: what the project asked for.
 *
 * A missing manifest is a warning rather than a refusal — packages can still be resolved
 * from disk, and the undeclared-range diagnostic explains the rest. The status is tested
 * with an equality check so the union narrows and `value` is available in the same branch,
 * and the manifest path is returned because step 5 needs it for evidence.
 *
 * No cast on the joined path: `AbsolutePath` is a documented alias for `string`, so
 * `join` already produces it. If the alias is ever branded, this is the line that needs
 * the cast back, and the compiler will point at every other site with it.
 */
async function resolveManifest(
  host: CypressResolutionHost,
  projectRoot: AbsolutePath,
): Promise<{
  readonly manifestPath: AbsolutePath;
  readonly declared: DeclaredRange | null;
  readonly manifestReadable: boolean;
  readonly diagnostics: readonly CypressResolutionDiagnostic[];
}> {
  const manifestPath = join(projectRoot, "package.json");
  const manifest = await host.readJson(manifestPath);

  if (manifest.status === "ok") {
    return {
      manifestPath,
      declared: readDeclaredRange(manifest.value),
      manifestReadable: true,
      diagnostics: Object.freeze([]),
    };
  }

  return {
    manifestPath,
    declared: null,
    manifestReadable: false,
    diagnostics: Object.freeze([
      diagnostic(
        "CYPRESS_PROJECT_MANIFEST_UNREADABLE",
        "warning",
        "The project manifest could not be read, so no declared Cypress range is known.",
        "Check that the project root contains a readable package manifest.",
        [manifestPath],
      ),
    ]),
  };
}

/**
 * Step 3: a walk that stopped early may have missed a candidate.
 *
 * Returned as an optional diagnostic rather than pushed conditionally, so the caller has
 * one shape to concatenate instead of a branch that mutates a shared array.
 */
function boundedDiagnostic(
  context: CypressResolutionContext,
): CypressResolutionDiagnostic | null {
  if (!context.bounded) return null;

  return diagnostic(
    "CYPRESS_RESOLUTION_BOUNDED",
    "warning",
    "The dependency search stopped at its depth limit before reaching the workspace root.",
    "Run the tool from a directory closer to the workspace root.",
    [context.projectRoot, context.workspaceRoot],
  );
}

/**
 * Step 5: nothing was found.
 *
 * Two things have to be said, in this order: which kind of nothing this is (declared but
 * uninstalled, or simply absent), and what was deliberately ignored. The second matters
 * because silence would read as "not installed" even when a global copy is sitting on the
 * search path and being passed over on purpose.
 */
async function missingInstallationDiagnostics(input: {
  readonly host: CypressResolutionHost;
  readonly declared: DeclaredRange | null;
  readonly manifestPath: AbsolutePath;
  readonly context: CypressResolutionContext;
}): Promise<readonly CypressResolutionDiagnostic[]> {
  const searchedDirectories = input.context.moduleDirectories.map(
    (directory) => directory.path,
  );

  const installation =
    input.declared === null
      ? diagnostic(
          "CYPRESS_NOT_INSTALLED",
          "blocking",
          "Cypress is not installed in this project.",
          "Install the project dependencies from the project root.",
          [input.manifestPath, ...searchedDirectories],
        )
      : diagnostic(
          "CYPRESS_DECLARED_NOT_INSTALLED",
          "blocking",
          "Cypress is declared in the project manifest but is not installed.",
          "Install the project dependencies from the project root.",
          [input.manifestPath, ...searchedDirectories],
        );

  const globalCandidate = await input.host.findOnPath(
    input.host.platform === "win32" ? "cypress.cmd" : "cypress",
  );

  if (globalCandidate === null) return Object.freeze([installation]);

  return Object.freeze([
    installation,
    diagnostic(
      "CYPRESS_GLOBAL_ONLY_INSTALLATION",
      "warning",
      "A Cypress installation was found outside this project and was deliberately not used.",
      "Install Cypress in the project; a global installation is never substituted for a project-local one.",
      [globalCandidate],
    ),
  ]);
}

/**
 * Step 7's whole content: is the winner inside the window this build supports?
 *
 * Separate from step 6 because it answers a different question. Step 6 asks whether the
 * installed version matches what the *project* declared; this asks whether it matches what
 * this *tool* supports. One is a lockfile problem, the other a support problem, and their
 * remedies never overlap.
 */
function unsupportedVersionDiagnostic(
  compatibility: CypressCompatibilityPolicy,
  selected: CypressPackageCandidate,
): CypressResolutionDiagnostic | null {
  const version = selected.version;

  if (version === null) return null;
  if (compatibility.isSupported(version)) return null;

  return diagnostic(
    "CYPRESS_VERSION_UNSUPPORTED",
    "blocking",
    "The resolved Cypress version is outside the range this build supports.",
    `Use a Cypress version from ${compatibility.minimum} up to, but not including, ${compatibility.maximumExclusive}.`,
    [version, selected.packageRoot],
  );
}

/**
 * Resolves the Cypress installation that belongs to a project.
 *
 * Never consults anything outside the approved workspace, never executes a package to
 * learn its version, and never substitutes a globally installed copy.
 *
 * The eight steps below run in a fixed order and only ever append to the diagnostic list,
 * so the first explanation a reader meets is the first one that was true.
 */
export async function resolveCypressInstallation(
  projectRoot: AbsolutePath,
  dependencies: CypressResolutionDependencies,
): Promise<CypressResolution> {
  const { host, compatibility, satisfiesRange } = dependencies;
  const workspaceRoot = host.workspaceRoot;

  // 1. Boundary first. Every later step would be meaningless outside it, so the walk
  //    is not even planned.
  const context = buildResolutionContext(
    projectRoot,
    workspaceRoot,
    host.platform,
  );

  if (context.outsideWorkspace) {
    return assemble({
      projectRoot: context.projectRoot,
      workspaceRoot,
      layout: "none",
      diagnostics: [outsideWorkspaceDiagnostic(context, workspaceRoot)],
    });
  }

  // 2. What the project asked for, and whether it could be asked at all.
  const manifest = await resolveManifest(host, context.projectRoot);

  // 3. Whether the search that follows is complete.
  const bounded = boundedDiagnostic(context);

  // 4. Everything reachable on disk, nearest first.
  const discovery = await discoverCandidates({
    host,
    context,
    declaredRange: manifest.declared,
    satisfiesRange,
  });

  const shared = {
    projectRoot: context.projectRoot,
    workspaceRoot,
    layout: discovery.layout,
    declared: manifest.declared,
    manifestReadable: manifest.manifestReadable,
  } as const;

  // Everything established so far, in the order it was established. Each later stage
  // appends to a copy of this rather than mutating it, so the sequence is visible in one
  // place even though the pieces are produced in four.
  const established = Object.freeze([
    ...manifest.diagnostics,
    ...(bounded === null ? [] : [bounded]),
    ...discovery.diagnostics,
  ]);

  // 5. Nothing found. Which kind of nothing, plus what was deliberately ignored.
  if (discovery.candidates.length === 0) {
    const missing = await missingInstallationDiagnostics({
      host,
      declared: manifest.declared,
      manifestPath: manifest.manifestPath,
      context,
    });

    return assemble({ ...shared, diagnostics: [...established, ...missing] });
  }

  // 6. Choose. Ambiguity and range drift are explained by the selection itself.
  const selection = selectCandidate(discovery.candidates, manifest.declared);
  const selected = selection.selected;

  // 7. The supported-window question, asked only about the candidate that won.
  const unsupported =
    selected === null
      ? null
      : unsupportedVersionDiagnostic(compatibility, selected);

  // 8. The executable, also only for the winner. Resolving one for a copy that is about
  //    to be refused would produce evidence nobody can act on.
  const executableResolution =
    selected === null ? null : await resolveExecutable(host, selected);

  return assemble({
    ...shared,
    selected,
    candidates: discovery.candidates,
    executable: executableResolution?.executable ?? null,
    executableIsExecutable:
      executableResolution?.executableIsExecutable ?? false,
    diagnostics: [
      ...established,
      ...selection.diagnostics,
      ...(unsupported === null ? [] : [unsupported]),
      ...(executableResolution?.diagnostics ?? []),
    ],
  });
}
