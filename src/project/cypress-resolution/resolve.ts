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
 */
import { join } from "node:path";

import { selectCandidate } from "./ambiguity.js";
import { buildResolutionContext } from "./context.js";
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

/**
 * Resolves the Cypress installation that belongs to a project.
 *
 * Never consults anything outside the approved workspace, never executes a package to
 * learn its version, and never substitutes a globally installed copy.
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
      diagnostics: [
        diagnostic(
          "CYPRESS_OUTSIDE_WORKSPACE",
          "blocking",
          "The project root is outside the approved workspace root, so its dependencies cannot be resolved.",
          "Pass a project root that lives inside the workspace this tool was started from.",
          [context.projectRoot, workspaceRoot],
        ),
      ],
    });
  }

  const diagnostics: CypressResolutionDiagnostic[] = [];

  // 2. The project manifest supplies what was asked for. A missing manifest is a
  //    warning rather than a refusal: packages can still be resolved from disk, and
  //    the undeclared-range diagnostic will explain the rest. The status is tested
  //    directly so the union narrows and `value` is available in the same branch.
  const manifestPath = join(context.projectRoot, "package.json");
  const manifest = await host.readJson(manifestPath);

  let declared: DeclaredRange | null = null;
  if (manifest.status === "ok") {
    declared = readDeclaredRange(manifest.value);
  } else {
    diagnostics.push(
      diagnostic(
        "CYPRESS_PROJECT_MANIFEST_UNREADABLE",
        "warning",
        "The project manifest could not be read, so no declared Cypress range is known.",
        "Check that the project root contains a readable package manifest.",
        [manifestPath],
      ),
    );
  }

  const manifestReadable = manifest.status === "ok";

  // 3. A walk that stopped early may have missed a candidate; say so rather than
  //    presenting an incomplete search as a complete one.
  if (context.bounded) {
    diagnostics.push(
      diagnostic(
        "CYPRESS_RESOLUTION_BOUNDED",
        "warning",
        "The dependency search stopped at its depth limit before reaching the workspace root.",
        "Run the tool from a directory closer to the workspace root.",
        [context.projectRoot, workspaceRoot],
      ),
    );
  }

  // 4. Everything reachable on disk, nearest first.
  const discovery = await discoverCandidates({
    host,
    context,
    declaredRange: declared,
    satisfiesRange,
  });
  diagnostics.push(...discovery.diagnostics);

  // 5. Nothing found. Say which kind of nothing, then name what was deliberately
  //    ignored — silence would look like "not installed" even when a global copy exists.
  if (discovery.candidates.length === 0) {
    const searchedDirectories = context.moduleDirectories.map(
      (directory) => directory.path,
    );

    diagnostics.push(
      declared !== null
        ? diagnostic(
            "CYPRESS_DECLARED_NOT_INSTALLED",
            "blocking",
            "Cypress is declared in the project manifest but is not installed.",
            "Install the project dependencies from the project root.",
            [manifestPath, ...searchedDirectories],
          )
        : diagnostic(
            "CYPRESS_NOT_INSTALLED",
            "blocking",
            "Cypress is not installed in this project.",
            "Install the project dependencies from the project root.",
            [manifestPath, ...searchedDirectories],
          ),
    );

    const globalCandidate = await host.findOnPath(
      host.platform === "win32" ? "cypress.cmd" : "cypress",
    );

    if (globalCandidate !== null) {
      diagnostics.push(
        diagnostic(
          "CYPRESS_GLOBAL_ONLY_INSTALLATION",
          "warning",
          "A Cypress installation was found outside this project and was deliberately not used.",
          "Install Cypress in the project; a global installation is never substituted for a project-local one.",
          [globalCandidate],
        ),
      );
    }

    return assemble({
      projectRoot: context.projectRoot,
      workspaceRoot,
      layout: discovery.layout,
      declared,
      manifestReadable,
      diagnostics,
    });
  }

  // 6. Choose. Ambiguity and range drift are explained by the selection itself.
  const selection = selectCandidate(discovery.candidates, declared);
  diagnostics.push(...selection.diagnostics);

  const selected = selection.selected;

  // 7. Two separate version questions: does it match what the project asked for (step
  //    6), and is it inside the window this build supports (here)? Different problems,
  //    different remedies, so they never share a diagnostic.
  if (selected !== null) {
    const version = selected.version;

    if (version !== null && !compatibility.isSupported(version)) {
      diagnostics.push(
        diagnostic(
          "CYPRESS_VERSION_UNSUPPORTED",
          "blocking",
          "The resolved Cypress version is outside the range this build supports.",
          `Use a Cypress version from ${compatibility.minimum} up to, but not including, ${compatibility.maximumExclusive}.`,
          [version, selected.packageRoot],
        ),
      );
    }
  }

  // 8. The executable, only for the candidate that won. Resolving one for a copy that
  //    is about to be refused would produce evidence nobody can act on.
  const executableResolution =
    selected === null ? null : await resolveExecutable(host, selected);

  if (executableResolution !== null) {
    diagnostics.push(...executableResolution.diagnostics);
  }

  return assemble({
    projectRoot: context.projectRoot,
    workspaceRoot,
    layout: discovery.layout,
    declared,
    manifestReadable,
    selected,
    candidates: discovery.candidates,
    executable: executableResolution?.executable ?? null,
    executableIsExecutable:
      executableResolution?.executableIsExecutable ?? false,
    diagnostics,
  });
}
