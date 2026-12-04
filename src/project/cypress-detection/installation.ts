/**
 * Translating an installation snapshot into the domain's vocabulary.
 *
 * The resolver reports *where a package was found* — the project's own module directory, an
 * intermediate ancestor, the approved workspace root — because that is what a diagnostic about
 * ambiguity needs to name. The domain reports *whose copy it is*, and there are only three answers:
 * the project's own, a shared one inside the workspace, or a global one.
 *
 * So the two vocabularies are not synonyms and this is not a rename. They live here, in a module of
 * their own, because two consumers need the same translation: the diagnosis, which builds
 * `FrameworkEvidence`, and discovery, which builds `ProjectInfo`. One exhaustive switch means a
 * fourth resolver source is a compile error in one place rather than an `undefined` in two reports.
 */
// A value import, not `import type`: `InstallationSource` is a const object whose members are
// compared against at runtime. Importing it as a type would erase exactly what the switch needs,
// and the compiler says so at the first member access rather than at the import.
import { InstallationSource } from "../../core/domain/index.js";

import type { DetectionInstallation } from "./contracts.js";

/**
 * Whether the package is this project's own copy or a shared one.
 *
 * `hoisted` and `workspace` both answer `Workspace`: neither is this project's own copy, and both
 * are inside the workspace the project belongs to. `Global` is unreachable — a global installation
 * is never resolved, only named in a diagnostic as deliberately ignored — which is the same
 * guarantee the detection contract states.
 *
 * The resolver's finer distinction is not lost: it stays in `installation.source`, where anything
 * that needs to say "hoisted" rather than "shared" can read it. One fact, two readings, each fit for
 * its consumer.
 *
 * `null` is unreachable in practice — this is only called for an identified installation — and it
 * answers `Project` rather than throwing, because a description must not fail while describing a
 * project.
 */
export function installationSourceOf(
  source: DetectionInstallation["source"],
): InstallationSource {
  switch (source) {
    case "direct":
      return InstallationSource.Project;
    case "hoisted":
    case "workspace":
      return InstallationSource.Workspace;
    case null:
      return InstallationSource.Project;
  }
}
