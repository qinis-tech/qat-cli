/**
 * Building a diagnosis from what the engine found.
 *
 * One call to the detection engine, one pass over the codes that apply, one lookup each in the
 * catalogue. No rendering: what a caller does with the findings is the caller's decision, which is
 * what makes the result usable by a report generator as well as by a terminal.
 *
 * ## Three entry points, one read
 *
 * `diagnosisFrom` turns evidence into a diagnosis and touches nothing. `describeProject` reads the
 * tree **once** and returns both the evidence and its description. `diagnoseProject` is that
 * description alone, for a caller that wants nothing else.
 *
 * The middle one exists because the validation layer assesses the same evidence and must not gather
 * it a second time — two readings of one tree are two readings that can disagree, and the
 * disagreement would surface as a header and a verdict describing different projects.
 *
 * It is kept by `eslint.config.js` as well: `detectCypress` may only be imported from this module
 * and from the detection package itself, so a fourth caller cannot quietly reintroduce a second read.
 *
 * ## Where the installation fact comes from
 *
 * From `detection.installation`, which is the resolver's answer, and not from the package-discovery
 * result beside it. Detection records what was *declared* and what is *installed* as two separate
 * facts so that one question has one owner: the resolver decides which package belongs to the
 * project, detection records the answer, and this module reads it.
 *
 * Two consequences show in the code below and are worth stating once. `installation.version` is
 * `null` when the installed package reports no usable version, so an absent version is now
 * distinguishable from an absent installation. And `installation.source` speaks the resolver's
 * vocabulary — `direct`, `hoisted`, `workspace` — which `installationSourceOf` translates into the
 * domain enum the evidence shape carries.
 *
 * ## The options are forwarded, not rebuilt
 *
 * `describeProject` passes the caller's options through and only fills in the default depth. An
 * earlier version constructed `{ maxDepth }` and dropped the rest, which meant a caller that named a
 * workspace boundary or injected a host got a diagnosis of a *different* search than the one it
 * asked for — and the more useful the option, the more silent the loss.
 *
 * ## The one condition detection refuses to classify
 *
 * Detection throws when a manifest cannot be read, on the grounds that a broken file is a fault
 * rather than an answer. A diagnosis exists to report faults, so this layer catches that single case
 * and carries it as a blocking finding. Everything else propagates, because a permission failure or
 * a failing disk says nothing about the project.
 */
import { basename } from "node:path";

import {
  CompatibilityStatus,
  DetectionStatus,
  DiagnosticCode,
  PackageMetadataStatus,
  type DiagnosticFinding,
  type FrameworkEvidence,
  type ProjectDiagnosis,
  type ProjectIdentity,
} from "../../core/application/diagnostics.js";
import { Framework } from "../../core/domain/index.js";
import {
  ErrorCode,
  isApplicationError,
  toApplicationError,
  type ApplicationError,
} from "../../core/errors/index.js";
import { toPortableRelativePath } from "../../core/filesystem/index.js";
import { majorOf } from "../../shared/utils/version.js";
import { DEFAULT_MAX_PARENT_DEPTH } from "../contracts.js";
import {
  detectCypress,
  DetectionVerdict,
  type CypressDetection,
} from "../cypress-detection/index.js";
import { installationSourceOf } from "../cypress-detection/installation.js";

import {
  GUIDANCE,
  // Aliased deliberately. This is the Cypress **format floor** — the first major that reads
  // `cypress.config.*` — not the support policy, which is a release decision that lives in
  // `validation/policy.ts` and happens to coincide today. The catalogue's name for it invites the two to
  // be confused, so the confusion is stopped here, where the comparison is made.
  MINIMUM_CYPRESS_MAJOR as CONFIG_FORMAT_FLOOR_MAJOR,
  type DiagnosticFacts,
} from "./catalogue.js";

/**
 * The options every entry point in this module accepts.
 *
 * Derived from the engine's own parameter rather than declared again. Three modules had each grown a
 * `{ maxDepth?: number }`, and they agreed by accident — the kind of agreement that stops being true the
 * first time the engine gains an option one of them forgets to copy. An alias cannot drift: if the
 * engine's shape changes, this changes with it, or it stops compiling here.
 *
 * `NonNullable` because the engine declares the parameter optional. The alias is also why forwarding
 * is cheap and safe: there is nothing to enumerate, so nothing can be forgotten.
 */
export type DiagnosticOptions = NonNullable<
  Parameters<typeof detectCypress>[1]
>;

/** The manifest shape detection hands over, named once so the helpers below can refer to it. */
type ProjectManifest = NonNullable<CypressDetection["packages"]["manifest"]>;

/**
 * What one reading of a directory established.
 *
 * A union rather than a diagnosis with a nullable detection, because the two cases are not the same
 * shape with a gap in it. `described` has evidence worth assessing; `unreadable` has none, and a
 * caller that tried to assess it would be judging a project nobody described. Making the absence a
 * distinct member is what forces that decision at the call site instead of leaving it to a `?.`.
 */
export type ProjectDescription =
  | {
      readonly kind: "described";
      /** The evidence, for a layer that assesses rather than reports. */
      readonly detection: CypressDetection;
      readonly diagnosis: ProjectDiagnosis;
    }
  | {
      readonly kind: "unreadable";
      /** The whole answer, because there was nothing else to gather. */
      readonly diagnosis: ProjectDiagnosis;
    };

/**
 * Reads the tree once and returns both the evidence and its description.
 *
 * The single place that calls the engine for reporting purposes. Everything above this line — the
 * command, the assessment, the report — takes what this returns rather than reaching for a root and
 * reading again, which is the only way "one reading of one tree" can be a property of the code rather
 * than of everybody's discipline.
 *
 * Only the engine call is guarded. Wrapping the diagnosis construction too would mean a defect in this
 * module's own code was funnelled through the unreadable-manifest path, where it would be rethrown as an
 * application error with a misleading origin.
 *
 * Throws only for the failures `unreadableProjectDiagnosis` refuses: a permission error or a failing
 * disk is not a statement about the project, and neither layer has anything to add about it.
 */
export async function describeProject(
  root: string,
  options: DiagnosticOptions = {},
): Promise<ProjectDescription> {
  let detection: CypressDetection;

  try {
    // Forwarded with one default added, rather than rebuilt from the parts this function happens to
    // know about. A caller that named a workspace boundary or injected a host is describing the same
    // search the diagnosis must describe.
    detection = await detectCypress(root, {
      ...options,
      maxDepth: options.maxDepth ?? DEFAULT_MAX_PARENT_DEPTH,
    });
  } catch (error) {
    return {
      kind: "unreadable",
      diagnosis: unreadableProjectDiagnosis(root, error),
    };
  }

  return {
    kind: "described",
    detection,
    diagnosis: diagnosisFrom(detection),
  };
}

/**
 * Builds the diagnosis from a result that already exists.
 *
 * Pure: no I/O, no clock, no cache. Given the same evidence it returns the same diagnosis, which is
 * what lets a finding be tested by constructing a detection result rather than by constructing a
 * directory.
 *
 * Exported because a layer above assesses the same evidence and must describe it identically.
 * Re-deriving the diagnosis there would give one project two descriptions, and the second would
 * be the one that lagged.
 */
export function diagnosisFrom(detection: CypressDetection): ProjectDiagnosis {
  const facts = factsOf(detection);

  return {
    identity: identityOf(detection),
    framework: frameworkOf(detection),
    detection: statusOf(detection),
    compatibility: compatibilityOf(detection),
    findings: findingsFor(detection, facts),
  };
}

/**
 * Reports what a directory is, and what is wrong with it, as a value.
 *
 * Never throws for an unfavourable answer: absence, ambiguity, an unusable configuration format and
 * an unreadable manifest all come back as findings. It throws only when something outside the
 * project failed — a permission error, a failing disk — because that is not a statement about the
 * project and this layer has nothing to say about it.
 *
 * A projection of `describeProject`, deliberately: a caller that also needs the evidence calls that
 * one instead, so the tree is read once for the command and not once per question.
 */
export async function diagnoseProject(
  root: string,
  options: DiagnosticOptions = {},
): Promise<ProjectDiagnosis> {
  return (await describeProject(root, options)).diagnosis;
}

/**
 * The diagnosis for a project whose metadata cannot be read.
 *
 * The path comes from the thrown error's context rather than being assumed to be `package.json`: the
 * same failure can come from an installed package's manifest, and pointing at the wrong file is
 * worse than pointing at none.
 *
 * Exported because the validation layer catches the same throw and needs the same diagnosis.
 * Duplicating the construction would give one condition two renderings, and the two would drift.
 *
 * @throws {ApplicationError} normalised, when the failure is not an unreadable manifest — a
 *   permission error or a failing disk says nothing about the project, and neither layer has
 *   anything to add about it.
 */
export function unreadableProjectDiagnosis(
  root: string,
  error: unknown,
): ProjectDiagnosis {
  // Anything that is not an unreadable manifest is an environment failure, not a condition of the
  // project. Normalised rather than rethrown as-is, so what leaves here is always an application
  // error — the port promises that, and a bare string from a disk library would break the caller's
  // catch.
  if (
    !isApplicationError(error) ||
    error.code !== ErrorCode.filesystemInvalidJson
  ) {
    throw toApplicationError(error);
  }

  const path = relativePathOf(root, error);

  // The catalogue entry for an unreadable manifest reads no facts — detection stopped before it
  // could gather any. The empty shape is passed for the type, not for the content.
  const unreadable = finding(
    DiagnosticCode.ManifestUnreadable,
    emptyFacts(root),
  );

  return {
    // `Unreadable` is the fourth value of the *same* decision the success path makes, so it is
    // passed to the same builder rather than assembled again here. A manifest nobody could read
    // also declares no workspaces and no name; the status is what stops a consumer treating the
    // directory name as a declared one.
    identity: identityFrom(root, undefined, PackageMetadataStatus.Unreadable),
    framework: {
      configurationsFound: [],
      unsupportedConfigurations: [],
      binaryAvailable: undefined,
    },
    // Nothing is identifiable about a project whose description cannot be read, so the status says
    // so rather than saying `not-detected`, which would claim the directory was examined.
    detection: DetectionStatus.Invalid,
    compatibility: CompatibilityStatus.Undetermined,
    findings: [path === undefined ? unreadable : { ...unreadable, path }],
  };
}

/** The failing file, relative to the root, when the error recorded one. */
function relativePathOf(
  root: string,
  error: ApplicationError,
): string | undefined {
  const path = error.context["path"];

  return typeof path === "string"
    ? toPortableRelativePath(root, path)
    : undefined;
}

/**
 * Facts with nothing in them.
 *
 * Only for the unreadable-manifest path, where there is genuinely nothing to describe. Used rather
 * than duplicating the entry's text, so the wording still lives in one place.
 *
 * Every member is a zero: no workspaces, no configurations, no `cypress` directory, and no
 * misplaced or occupying paths. That is a statement about the type rather than about the tree —
 * detection aborted before it looked at any of it — and it is safe here for one specific reason: the
 * only entry this object is ever handed to is `ManifestUnreadable`, which reads none of these
 * fields.
 *
 * The trigger for changing that is explicit, because this is the one place in the module where
 * "none" stands in for "unknown". If an entry ever renders on this path *and* reads a placement
 * fact, the two placement fields should become optional in `DiagnosticFacts` and the catalogue should
 * fall back to its general remedy when they are absent. Until then the zeros cost nothing and the
 * required shape keeps every other producer honest.
 */
function emptyFacts(root: string): DiagnosticFacts {
  return {
    root,
    workspaces: [],
    configurations: [],
    unsupportedConfigurations: [],
    misplacedConfigurations: [],
    occupiedConfigurationPaths: [],
    hasCypressDirectory: false,
  };
}

/**
 * The facts a catalogue entry may read, taken from the evidence detection gathered.
 *
 * The placement pair matters more than it looks: without them the catalogue cannot tell "there is no
 * configuration" from "the configuration is one directory away" or "a directory is occupying the
 * path", and its remedy sends the reader to create a file that either already exists elsewhere or
 * cannot be created at all. They come straight from the layout, which already carries them — nothing
 * here reads the tree again.
 *
 * The installed version comes from the installation snapshot, and an unreadable version is *omitted*
 * rather than forwarded as `null`. The catalogue's wording for an unknown version is what a reader
 * should get when the package is present but its manifest cannot say which release it is, and
 * `installationVersion: undefined` is how that entry already asks for it.
 *
 * Every field is copied by its one true name, with no fallback. A `??` between two spellings of the
 * same fact does not make the code resilient; it converts a rename into a silent `undefined`, and
 * the first symptom becomes a remedy that tells a user to create a file they already have.
 */
function factsOf(detection: CypressDetection): DiagnosticFacts {
  const { packages, layout, installation } = detection;
  const { declaration } = packages;

  return {
    root: detection.root,
    workspaces: packages.manifest?.workspaces ?? [],
    ...(declaration === undefined ? {} : { declaration }),
    ...(installation.version === null
      ? {}
      : { installationVersion: installation.version }),
    configurations: detection.configurations,
    unsupportedConfigurations: detection.unsupportedConfigurations,
    misplacedConfigurations: layout.misplacedConfigurations,
    occupiedConfigurationPaths: layout.occupiedConfigurationPaths,
    hasCypressDirectory: layout.hasCypressDirectory,
  };
}

/**
 * The codes that apply, in the order they should be read.
 *
 * Two stages, and the order between them is the part that matters: what the project's *framework
 * verdict* establishes first, what its *metadata* adds second. A project that cannot run because it
 * has two configurations should be told that before it is told its manifest is unnamed — the second
 * is true of a project that works perfectly well.
 *
 * What this function deliberately does not do is sort by severity. Severity is the catalogue's
 * decision, grouping by it belongs to whatever renders the report, and imposing a second order here
 * would give one finding two positions to be in.
 *
 * It does not deduplicate either. The two stages return disjoint sets by construction, so a repeated
 * code would mean the catalogue has two entries for one condition — and collapsing it here would hide
 * that behind output that merely looks tidy.
 */
function findingsFor(
  detection: CypressDetection,
  facts: DiagnosticFacts,
): readonly DiagnosticFinding[] {
  const codes: DiagnosticCode[] = [
    ...verdictCodes(detection),
    ...metadataCodes(detection),
  ];

  return codes.map((code) => finding(code, facts));
}

/**
 * What the detection verdict alone establishes.
 *
 * Each branch names the single most fundamental consequence of that verdict, and returns at most one
 * more code from it. Naming several would report one cause as several problems, which is the
 * collapse the whole diagnostics chain exists to prevent.
 */
function verdictCodes(detection: CypressDetection): readonly DiagnosticCode[] {
  switch (detection.verdict) {
    case DetectionVerdict.Ambiguous:
      return [DiagnosticCode.ConfigurationAmbiguous];

    case DetectionVerdict.Unsupported:
      return [DiagnosticCode.ConfigurationUnsupported];

    case DetectionVerdict.Incomplete:
      return [DiagnosticCode.ConfigurationMissing];

    case DetectionVerdict.Absent:
      return [DiagnosticCode.FrameworkNotDetected];

    case DetectionVerdict.Detected:
      // Only a project with a configuration can be missing a dependency or hold an incompatible
      // version. Without one, the finding above has already said everything useful, and naming a
      // second consequence would obscure the cause.
      //
      // `found` rather than a version check: a package whose version could not be read is still
      // installed, and telling a reader to install it would send them to fix a problem they do not
      // have.
      if (!detection.installation.found) {
        return [DiagnosticCode.DependencyNotInstalled];
      }

      return isIncompatible(detection)
        ? [DiagnosticCode.VersionIncompatible]
        : [];
  }
}

/** What the project's own metadata adds, independently of the verdict. */
function metadataCodes(detection: CypressDetection): readonly DiagnosticCode[] {
  const codes: DiagnosticCode[] = [];
  const manifest = detection.packages.manifest;

  if (manifest === undefined) {
    codes.push(DiagnosticCode.ManifestMissing);
  } else if (manifest.name === undefined || manifest.version === undefined) {
    codes.push(DiagnosticCode.ManifestIncomplete);
  }

  if (isUndeclaredLocalInstall(detection)) {
    codes.push(DiagnosticCode.DependencyUndeclared);
  }

  return codes;
}

/**
 * Turns a code into a finding by asking the catalogue.
 *
 * Severity, explanation and remedy all come from one entry, so they cannot disagree with each other
 * — and a finding carries the rendered text, so a consumer needs no access to the catalogue to read
 * it.
 */
function finding(
  code: DiagnosticCode,
  facts: DiagnosticFacts,
): DiagnosticFinding {
  const guidance = GUIDANCE[code];
  const text = guidance.describe(facts);

  return {
    code,
    severity: guidance.severity,
    explanation: text.explanation,
    ...(text.remediation === undefined
      ? {}
      : { remediation: text.remediation }),
    ...(text.path === undefined ? {} : { path: text.path }),
  };
}

/**
 * Whether an installed version cannot read the configuration that is present.
 *
 * Only that comparison, and only against the **format floor**. Whether a version at or above it is
 * *supported* needs a policy, and the policy lives in the validation layer — restating it here would
 * give one question two answers that eventually differ.
 */
function isIncompatible(detection: CypressDetection): boolean {
  const { version } = detection.installation;

  if (version === null || detection.configurations.length === 0) return false;

  const major = majorOf(version);

  return major !== undefined && major < CONFIG_FORMAT_FLOOR_MAJOR;
}

/**
 * Whether the framework is installed in the project itself without being declared by it.
 *
 * A hoisted workspace install is the normal shape for a monorepo member and produces no warning —
 * and the installation snapshot already says which shape it is, so warning about the expected case
 * would make the noisiest warning the most common one. An install *inside this project* that the
 * project does not declare is different: somebody put it there by hand, and the next clean install
 * removes it.
 *
 * `direct` is the resolver's word for "found in the project's own module directory". It replaces the
 * domain enum this predicate used to compare against, because the fact now arrives from resolution
 * rather than from package discovery — one vocabulary per fact, and this is the resolver's.
 *
 * A project with no manifest at all is excluded: `ManifestMissing` already reports that, and
 * "package.json does not declare it" is a statement about a file that is not there.
 */
function isUndeclaredLocalInstall(detection: CypressDetection): boolean {
  const { declaration, manifest } = detection.packages;

  if (manifest === undefined) return false;

  return (
    declaration === undefined && detection.installation.source === "direct"
  );
}

/**
 * The four-status summary.
 *
 * `incomplete` and `absent` share `not-detected`, because a consumer needs to know what to do next
 * rather than how the engine arrived: both mean there is no configuration to run. Which of the two
 * it was is a diagnostic, and the diagnostics distinguish them.
 */
function statusOf(detection: CypressDetection): DetectionStatus {
  switch (detection.verdict) {
    case DetectionVerdict.Detected:
      return DetectionStatus.Detected;
    case DetectionVerdict.Ambiguous:
      return DetectionStatus.Ambiguous;
    case DetectionVerdict.Unsupported:
      return DetectionStatus.Invalid;
    case DetectionVerdict.Absent:
    case DetectionVerdict.Incomplete:
      return DetectionStatus.NotDetected;
  }
}

function compatibilityOf(detection: CypressDetection): CompatibilityStatus {
  // Nothing to compare: an uninstalled package cannot contradict a format, and without a
  // configuration there is no format in use.
  if (!detection.installation.found || detection.configurations.length === 0) {
    return CompatibilityStatus.Undetermined;
  }

  return isIncompatible(detection)
    ? CompatibilityStatus.Incompatible
    : CompatibilityStatus.Consistent;
}

/**
 * Who the project is.
 *
 * The status is decided once, by `packageMetadataStatusOf`, and then handed to the builder — so the
 * success path and the unreadable-manifest path describe identity the same way instead of each
 * assembling their own. That is why `Unreadable` is a parameter rather than a fourth branch: it is a
 * fourth *value* of one decision, not a different decision.
 */
function identityOf(detection: CypressDetection): ProjectIdentity {
  const manifest = detection.packages.manifest;

  return identityFrom(
    detection.root,
    manifest,
    packageMetadataStatusOf(manifest),
  );
}

/**
 * How much of the manifest could be read and used.
 *
 * Three outcomes from the manifest alone. `Unreadable` is deliberately absent: it is not a property
 * of a manifest, it is the absence of one caused by a read failure, and only the caller that caught
 * that failure knows it happened.
 */
function packageMetadataStatusOf(
  manifest: ProjectManifest | undefined,
): PackageMetadataStatus {
  if (manifest === undefined) return PackageMetadataStatus.Absent;

  return manifest.name === undefined || manifest.version === undefined
    ? PackageMetadataStatus.Incomplete
    : PackageMetadataStatus.Present;
}

/**
 * Builds the identity value.
 *
 * Three states rather than a guess, because the manifest's completeness decides whether the name is
 * declared or assumed — and a consumer printing "project: demo" should be able to tell which of
 * those it is reading.
 *
 * Workspaces are carried on every branch, including the ones where the name is assumed: a manifest
 * can declare workspaces and no name, and a warning about a workspace-shaped root is still true in
 * that case.
 */
function identityFrom(
  root: string,
  manifest: ProjectManifest | undefined,
  status: PackageMetadataStatus,
): ProjectIdentity {
  const declaredWorkspaces = manifest?.workspaces ?? [];

  // The declared name is only trustworthy when the manifest is complete; otherwise the directory
  // name is the honest fallback, and the status is what stops a consumer treating it as declared.
  const name =
    status === PackageMetadataStatus.Present && manifest?.name !== undefined
      ? manifest.name
      : basename(root);

  return { root, name, packageMetadata: status, declaredWorkspaces };
}

/**
 * What was established about the framework.
 *
 * Declaration and installation are mapped independently, so a consumer can tell a hoisted install
 * from a declared one without inferring it from the absence of the other.
 *
 * An installation whose version could not be read is reported as *no installation evidence*, not as
 * evidence with an empty version. The evidence shape describes a package that can be compared against
 * a format floor; a package that cannot state its release is not one, and "installed but unreadable"
 * is reported by the check that owns versions rather than inferred here.
 */
function frameworkOf(detection: CypressDetection): FrameworkEvidence {
  const { declaration } = detection.packages;
  const { installation } = detection;

  // The engine's first-listed configuration, named as the project's configuration. When there is more
  // than one, `ConfigurationAmbiguous` is the finding that explains it and `configurationsFound`
  // carries the full set — picking one here is a reading of the engine's ordering, not a choice this
  // module makes. Narrowing it to `undefined` when ambiguous would be worse: the layout classifier
  // would then be handed "no configuration" for a project that has two.
  const [configuration] = detection.configurations;

  return {
    ...(declaration === undefined ? {} : { declaration }),
    ...(installation.found && installation.version !== null
      ? {
          installation: {
            framework: Framework.Cypress,
            version: installation.version,
            source: installationSourceOf(installation.source),
          },
        }
      : {}),
    ...(configuration === undefined ? {} : { configuration }),
    configurationsFound: detection.configurations,
    unsupportedConfigurations: detection.unsupportedConfigurations,
    // Passive detection never runs the framework, so nothing has verified this. `undefined` is not
    // `false`: it means nobody looked, and a separate verification operation is what would fill it
    // in.
    binaryAvailable: undefined,
  };
}
