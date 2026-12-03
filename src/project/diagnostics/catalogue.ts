/**
 * The remediation catalogue.
 *
 * One entry per diagnostic code, and the entry is where the prose lives. A condition's explanation,
 * its remedy and its severity are written once, next to the code that identifies it, rather than at
 * each of the places that might report it.
 *
 * The table is a `Record` over the code union, so a code without an entry does not compile. That is
 * the guarantee behind "every diagnostic code has an understandable explanation" — it is not a
 * promise anybody has to remember.
 *
 * ## "Configuration" in this file always means the framework's
 *
 * Every entry below is about finding and trusting a *Cypress* configuration file. That was
 * unambiguous while the tool had no configuration of its own; it is not any more. A project now
 * normally contains `qat.config.json`, which is required, versioned and validated separately — and a
 * reader told that "no configuration file was found" while looking at their own perfectly good one
 * will create a second file and be no closer to a working project.
 *
 * So the prose below names the file it means. This is not pedantry about wording: a remedy that sends
 * a reader to `qat.config.json` is a remedy that fails, and the failure looks like the tool not
 * recognising a file it just read.
 *
 * ## Four owners for configuration prose, and why this one stops at the tree
 *
 * There are now four places a configuration condition can be described, and they are not
 * interchangeable:
 *
 * 1. **This catalogue**, for what a *name probe* found about the tree. "Is there a regular file with a
 *    supported configuration name at the root?" — answered by listing directory entries, never by
 *    reading one. Its codes are `DiagnosticCode`, and they are what the diagnosis carries for every
 *    consumer of a project description.
 * 2. **`src/project/cypress-config`**, for whether the located Cypress file is usable. It reads
 *    bytes, follows links, checks permissions and, at most once, asks the project's own loader. Its
 *    verdicts become `QAT-H` findings in the doctor's catalogue, where the prose for those conditions
 *    lives.
 * 3. **`src/config/diagnostics`**, for QAT's own configuration document: absent, unreadable,
 *    malformed, unsupported version, schema-invalid. Also `QAT-H` findings, in the same catalogue and
 *    under the same numbering scheme.
 * 4. **`src/config/environment`**, for the profile QAT's own configuration selects: which profile
 *    applies and where that choice came from, whether it exists, whether the schema accepted it, and
 *    whether the variables it references are present. `QAT-H` findings again, for the same reason.
 *
 * The rule that keeps them apart is now two rules, because the fourth owner would otherwise look like
 * a near-miss of the third:
 *
 * - **A condition that needs bytes does not belong here.** A name probe cannot tell an unreadable file
 *   from a readable one, an empty file from a full one, or a symlink that escapes the project from one
 *   that does not — and an entry here claiming otherwise would state a fact nothing in this layer can
 *   observe.
 * - **A condition that needs the running process does not belong here either.** The environment check
 *   is the case that forced the second rule: it reads a committed document *and* the host's variables,
 *   so its answer depends on the machine as much as on the tree. Two sources, one question, and neither
 *   of them is a directory listing.
 *
 * What survives in this file is exactly what a probe can see: a missing file, two candidates, an
 * unusable *format* by extension, a directory sitting on a name, and a file one directory away. Those
 * are sufficient to make the detection-time remedy correct, and insufficient to decide validity — which
 * is why the doctor does not ask this layer that question.
 *
 * ## One sentence per condition, including the one that looks like a duplicate
 *
 * `FrameworkNotDetected` and `ConfigurationMissing` describe two different situations that used to
 * render the same sentence, and the difference is the whole reason both codes exist:
 *
 * | Code | What a probe observed | What the reader must do |
 * | --- | --- | --- |
 * | `FrameworkNotDetected` | No Cypress evidence at all — no configuration, no dependency, no installation, no directory | Run the command in the Cypress project, or add Cypress here |
 * | `ConfigurationMissing` | Cypress *is* evidenced, and its configuration file is not there | Create or move the file |
 *
 * Telling a reader who has no Cypress project at all to "create cypress.config.ts" produces a
 * configuration file in a repository that has nothing to configure. Telling a reader whose Cypress is
 * installed and whose file sits one directory away to "run the command in the right package" is worse:
 * it hides a file they already have. Both messages are true sentences and only one of them is true of
 * any given project, so the entries diverge as the facts do.
 *
 * ## Why no `QAT-H` number is written down here
 *
 * This header used to say which numeric range each owner occupied — "these are H018 to H029, those are
 * H030 to H037". It was accurate on the day it was written and became wrong the first time a code was
 * inserted in the middle, which is what adding a group of checks does. The reader is then holding two
 * contradictory facts: a module that reports H031 and a paragraph insisting H031 means something else.
 *
 * A number in prose is a duplicate of an allocation that lives in the code, and there is no test that
 * can compare the two. That is the same argument this file makes about the Node floor one section
 * below — a policy restated is a policy that drifts — applied to the one place it had not been
 * applied. So owners are named by *module* and by *prefix*, which stay true as codes are added, and the
 * numbers live in exactly one place.
 *
 * ## Severity here answers for the project, not for an operation
 *
 * An entry's severity says how serious the condition is, not whether it stops anything. Whether it stops
 * something depends on what the caller was about to do: a project with no configuration is blocked for
 * a run and perfectly reportable by an inspection, and one severity field cannot say both. The
 * per-operation verdict belongs to the validation layer's gate, which reads these severities rather than
 * re-deciding them.
 *
 * ## Why the placement facts earn a clause and not a code
 *
 * The detection engine reports where a configuration *is* as well as whether one was found: a
 * configuration filed inside `cypress/`, and a directory sitting on a configuration path. Both are real,
 * both are diagnosable, and both would otherwise arrive here as "no configuration found".
 *
 * They do not get their own codes, for the reason this catalogue exists: a code names a *condition*, and
 * the condition is the same one — Cypress cannot load a configuration from this directory. What the
 * placement facts change is the explanation and the remedy, which is the difference between "create a
 * file" (wrong, and actively harmful when a directory is in the way) and "move the file you already
 * have".
 *
 * These are the only two placement facts this layer keeps, and it keeps them because a directory entry
 * is all they need: "a directory exists at this name" and "a file with a configuration name exists under
 * `cypress/`" are both answers to a name probe.
 *
 * ## Why this catalogue holds no runtime entry
 *
 * The Node.js runtime conditions are `QAT-H` codes owned by `src/diagnostics/checks`. They are
 * properties of the machine a command happens to be running on, not of the project being inspected, and
 * nothing here could describe them without borrowing the wrong vocabulary: every entry below is a
 * statement about a tree of files, and "your Node is too old" is not one.
 *
 * The near-miss case is a *project-declared* runtime bound — the range a project's framework release
 * says it needs. That genuinely is a property of the project, and it still does not belong here: it is
 * compared against the running interpreter, so its finding is a runtime finding, and it must name the
 * framework's requirement separately from QAT's. It is reported under
 * `HealthCode.FrameworkRuntimeUnsupported`, from the same pair of checks that report the blocking one.
 *
 * ## Why this catalogue holds no package-manager entry either
 *
 * The same argument, and it is worth writing out because the split here is finer. Package-manager
 * *identity* really is a property of the tree: which lockfile exists and what `packageManager` says are
 * facts about files, and facts about files are what this catalogue is made of.
 *
 * But the question a reader actually asks — "is my package-manager environment healthy?" — cannot be
 * answered from the tree. It needs the installed tool's version, and whether the binary exists at all,
 * which are properties of the machine. One question with two sources belongs where both sources are
 * available, so it lives in `src/diagnostics/checks`, which is also where its prose lives
 * (`HealthCode.PackageManager…`).
 *
 * Putting identity here and health there was the alternative, and it is worse in a specific way: the
 * same condition would acquire two owners, and the day the two disagreed about what "the package
 * manager" is, neither would be obviously wrong.
 *
 * The environment check is the same shape and settled the same way, which is why it became the fourth
 * owner above rather than an entry here: identity of a profile is committed configuration, and whether
 * its references are present is the host's answer. Both sources, one question, one owner.
 *
 * ## Why this file keeps a Cypress major while a sibling file deleted a Node major
 *
 * `MINIMUM_CYPRESS_MAJOR` is a fact about a file format. Cypress 10 introduced `cypress.config.*`, so an
 * installation older than that cannot read the file whose presence is what identified the project. It is
 * not a support policy, it is not restated from any manifest, and it changes only if Cypress changes its
 * format again.
 *
 * The Node floor that used to live in the checks layer's guidance was the opposite kind of number: a
 * support policy, derived from the package manifest, and therefore available as evidence. It was
 * deleted, and the check now compares against whatever the manifest declares.
 *
 * Both constants were integers and only one of them was a duplicate. That is why the rule is not "delete
 * every version constant" — it is "state no policy twice", and a format fact is not a policy.
 *
 * Because it is the only place that number lives, the doctor's legacy-format advisory reads it from here
 * rather than restating it: one constant, so the layer that finds a legacy file and the layer that
 * advises about it cannot disagree about when a legacy file stopped being usable.
 */

import {
  DiagnosticCode,
  DiagnosticSeverity,
} from "../../core/application/diagnostics.js";
import type { FrameworkDeclaration } from "../../core/domain/index.js";
import { NODE_MODULES_DIRECTORY, PACKAGE_MANIFEST_FILE } from "../contracts.js";

/**
 * The first Cypress major that can read a `cypress.config.*` file.
 *
 * A fact about the configuration format rather than a support policy. Cypress 10 replaced `cypress.json`
 * with a module, so an installation older than that cannot read the file whose presence caused this
 * project to be identified at all.
 *
 * The number this tool will *drive* is a separate decision and lives in the validation layer's version
 * policy. The two coincide today and are deliberately not the same constant: one is a fact about a file,
 * the other a choice about support, and a single value serving both would make the next change to either
 * look like a change to the other.
 *
 * This is also why it survived the removal of the Node floor that used to sit in the checks layer. That
 * number was a support policy restated from `engines.node`; this one is not restated from anything,
 * because nothing declares it.
 *
 * It is exported because the Cypress-configuration verdict's legacy advisory reads it here rather than
 * restating it. That docblock deliberately no longer says *how many* readers it has: a count is another
 * restatable claim, and the whole argument of this file is that restated facts drift. A second literal
 * there would be a second answer to "when did the format change", and the two would diverge at the next
 * Cypress major rather than immediately — which is the worst time to discover it.
 */
export const MINIMUM_CYPRESS_MAJOR = 10;

/**
 * How the create-a-file advice names the file.
 *
 * One constant because the same phrase is offered by three remedies and a reader comparing two of them
 * should not find two different spellings. Deliberately not the full supported set: that registry lives
 * in the detection module, and importing it here would create a second copy this layer could disagree
 * with. These are the two extensions every project actually uses.
 */
const CONFIG_FILE_EXAMPLE = "cypress.config.ts (or cypress.config.js)";

/**
 * Everything a catalogue entry may need in order to describe itself.
 *
 * Every field here is an answer to a *name probe*: a directory entry list, a manifest read as data, a
 * version string taken from an installed package's manifest. No field may be populated from the contents
 * of a Cypress configuration file — nothing in this layer reads one, and a field that looked like it did
 * would invite an entry to describe a condition this layer cannot observe.
 *
 * Deliberately holds nothing about package managers, package-manager versions, installed tooling or
 * environment variables. Those entries do not exist in this catalogue (see the notes above), and adding a
 * field for them would be the first step towards creating them — a field nothing here reads is an
 * invitation for the next person to use it.
 */
export interface DiagnosticFacts {
  readonly root: string;
  /** Declared workspace patterns. Used only to improve one remedy, never to find anything. */
  readonly workspaces: readonly string[];
  readonly declaration?: FrameworkDeclaration;
  readonly installationVersion?: string;
  readonly configurations: readonly string[];
  readonly unsupportedConfigurations: readonly string[];
  /**
   * Configuration files that exist where Cypress never reads one — inside `cypress/`.
   *
   * An empty array is a real answer ("there is none") rather than an omission, which is why this is
   * required: a message that said "create a configuration file" to a reader who already has one, one
   * directory away, is the failure mode this field prevents.
   */
  readonly misplacedConfigurations: readonly string[];
  /**
   * Paths carrying a configuration filename that are directories rather than files.
   *
   * Separate from "missing" because the remedy is the opposite of creating a file: the path is occupied,
   * so a create attempt fails, and a reader told to create one concludes the tool is broken.
   */
  readonly occupiedConfigurationPaths: readonly string[];
  readonly hasCypressDirectory: boolean;
}

/**
 * What an entry produces.
 *
 * `remediation` is required rather than optional: every condition in this table has a next step, and the
 * finding this text becomes requires a string. Making it optional would only create the opportunity to
 * publish a finding with nothing to do about it.
 *
 * `path` stays optional because it is genuinely not always known — several entries are about the
 * directory as a whole rather than one file.
 */
export interface DiagnosticText {
  readonly explanation: string;
  readonly remediation: string;
  readonly path?: string;
}

interface Guidance {
  readonly severity: DiagnosticSeverity;
  readonly describe: (facts: DiagnosticFacts) => DiagnosticText;
}

/**
 * A bounded, readable list.
 *
 * A manifest can declare forty workspace patterns, and a sentence that quotes all of them is a sentence
 * nobody finishes. The first few are enough to recognise the situation; the ellipsis says there is more.
 */
function listOf(values: readonly string[]): string {
  const shown = values.slice(0, 4);

  return shown.join(", ") + (values.length > shown.length ? ", …" : "");
}

/**
 * Whether anything in the tree says "Cypress".
 *
 * The question `FrameworkNotDetected` is actually asking, and the one that separates it from
 * `ConfigurationMissing`: a project can be missing its configuration while its manifest, its installed
 * package, its `cypress/` directory or a misplaced configuration file all say plainly that Cypress
 * belongs here.
 *
 * Written as a predicate over the facts rather than as a second `describe` branch, because the two codes
 * are selected upstream by detection and this catalogue only renders whichever it is handed. Keeping the
 * predicate here means the answer is derived from the same facts the entries read, rather than from a
 * caller's assumption about which code it should pass.
 */
function hasCypressEvidence(facts: DiagnosticFacts): boolean {
  return (
    facts.declaration !== undefined ||
    facts.installationVersion !== undefined ||
    facts.configurations.length > 0 ||
    facts.unsupportedConfigurations.length > 0 ||
    facts.misplacedConfigurations.length > 0 ||
    facts.occupiedConfigurationPaths.length > 0 ||
    facts.hasCypressDirectory
  );
}

/**
 * What to suggest when there is no *usable* configuration.
 *
 * Ordered by specificity, and in the **same order as the explanations that call it** — because a remedy
 * and its explanation are one message, and a reader told "Cypress 13.6.0 is installed but there is no
 * configuration file" and then advised "you are probably one directory too high" has been handed two
 * incompatible diagnoses of the same project.
 *
 * 1. A directory on the path — creating a file cannot succeed, so say what is actually in the way.
 * 2. A configuration one directory away — the file exists, so sending the reader to write another one
 *    creates a second project instead of finding the first.
 * 3. Cypress evidence in *this* directory — the fix is a file here, not a different working directory.
 * 4. A declared workspace — the reader is almost certainly one level too high.
 * 5. Nothing known — the honest general instruction.
 *
 * The file is named in every branch because the alternative reading is now live: "create a configuration
 * file" in a project that already has `qat.config.json` sounds like advice to create a second one of
 * those, which would satisfy the instruction and change nothing about the condition being reported.
 */
function configurationRemedy(facts: DiagnosticFacts): string {
  if (facts.occupiedConfigurationPaths.length > 0) {
    return `Rename or remove the directory at ${listOf(facts.occupiedConfigurationPaths)}, then create ${CONFIG_FILE_EXAMPLE}.`;
  }

  if (facts.misplacedConfigurations.length > 0) {
    return `Move ${listOf(facts.misplacedConfigurations)} to the project root and rename it to cypress.config.ts.`;
  }

  // Cypress is evidenced *here*. The next step is a file in this directory, and telling the reader to
  // run somewhere else would contradict the explanation they were just given.
  if (hasCypressEvidence(facts)) {
    return `Create ${CONFIG_FILE_EXAMPLE} in ${facts.root}.`;
  }

  if (facts.workspaces.length > 0) {
    return `This looks like a workspace root (${listOf(facts.workspaces)}). Run the command from the package directory that contains the Cypress project.`;
  }

  return `Create ${CONFIG_FILE_EXAMPLE} for Cypress, or run this in the right directory.`;
}

export const GUIDANCE: Readonly<Record<DiagnosticCode, Guidance>> = {
  /**
   * Nothing in the tree says "Cypress".
   *
   * The zero-evidence case, and the reason this entry no longer shares a sentence with
   * `ConfigurationMissing`: the remedy is about *where the command ran*, not about which file to write.
   * Telling somebody with no Cypress project to create a configuration produces a file in a repository
   * with nothing to configure, and the next run fails in a way that looks like this one.
   *
   * The workspace branch is kept because it is the most common cause of "nothing here": a command run at
   * a monorepo root sees a package.json it can read and a tree with no framework in it.
   */
  [DiagnosticCode.FrameworkNotDetected]: {
    severity: DiagnosticSeverity.Error,
    describe: (facts) =>
      facts.workspaces.length === 0
        ? {
            explanation: `No Cypress project was found in ${facts.root}: no Cypress configuration, dependency, installation or cypress directory.`,
            remediation: `Run this command in the directory that contains your Cypress tests, or add Cypress and a Cypress configuration to this project.`,
          }
        : {
            explanation: `No Cypress project was found in ${facts.root}, which declares workspaces (${listOf(facts.workspaces)}).`,
            remediation: `Run the command from the package directory that contains the Cypress project, rather than from the workspace root.`,
          },
  },

  [DiagnosticCode.ConfigurationMissing]: {
    severity: DiagnosticSeverity.Error,

    describe: (facts) => {
      // Most specific first. The two placement branches exist because a file probe answers "is there a
      // regular file with this name", so a directory on the path and a configuration inside `cypress/`
      // both arrive here as "missing" — and both make the generic remedy actively wrong.
      if (facts.occupiedConfigurationPaths.length > 0) {
        return {
          explanation: `A directory occupies ${listOf(facts.occupiedConfigurationPaths)} in ${facts.root}, so no Cypress configuration file can be found there.`,
          remediation: configurationRemedy(facts),
        };
      }

      if (facts.misplacedConfigurations.length > 0) {
        return {
          explanation: `A Cypress configuration exists in ${facts.root}, but not where Cypress looks: ${listOf(facts.misplacedConfigurations)}.`,
          remediation: configurationRemedy(facts),
        };
      }

      // Then the four causes that have four different next steps: one file to create, the same file plus
      // an install, a configuration that was deleted, or a directory that never had one. The last branch
      // exists so the message never claims a `cypress` directory was found when the facts do not say so.
      if (facts.installationVersion !== undefined) {
        return {
          explanation: `Cypress ${facts.installationVersion} is installed in ${facts.root}, but no Cypress configuration file was found.`,
          remediation: configurationRemedy(facts),
        };
      }

      if (facts.declaration !== undefined) {
        return {
          explanation: `Cypress is declared in ${facts.declaration.section}, but there is no Cypress configuration file in ${facts.root}.`,
          remediation: configurationRemedy(facts),
        };
      }

      if (facts.hasCypressDirectory) {
        return {
          explanation: `A cypress directory was found in ${facts.root}, but no Cypress configuration file.`,
          remediation: configurationRemedy(facts),
        };
      }

      // Reached only when detection selected this code with no Cypress evidence at all. That is a defect
      // in the caller rather than a condition of the project, so the sentence stays truthful and general
      // instead of claiming a situation the facts do not describe — but it is phrased to remain correct
      // if a future caller does exactly this.
      return {
        explanation: hasCypressEvidence(facts)
          ? `A Cypress project was found in ${facts.root}, but no Cypress configuration file.`
          : `No Cypress configuration file was found in ${facts.root}.`,
        remediation: configurationRemedy(facts),
      };
    },
  },

  [DiagnosticCode.ConfigurationAmbiguous]: {
    severity: DiagnosticSeverity.Error,
    describe: (facts) => ({
      explanation: `More than one Cypress configuration was found in ${facts.root}.`,
      remediation: `Keep one Cypress configuration file and delete the others; qat.config.json is a separate file and is not the ambiguity.`,
    }),
  },

  [DiagnosticCode.ConfigurationUnsupported]: {
    severity: DiagnosticSeverity.Error,

    describe: (facts) => {
      // A list that is empty cannot be joined into a sentence. The condition implies a non-empty list, but
      // a message reading "uses , which this build cannot use" is worse than a general one, and the
      // general one is still true.
      //
      // "Use", not "read": an unsupported configuration is often perfectly readable. What it cannot be is
      // *used* as a configuration by this build, and saying "read" sends a reader to check file
      // permissions on a file that is fine.
      //
      // This entry deliberately claims nothing about *why* the format is unusable. A file can be unusable
      // because the extension is one Cypress never loads, or because it is a legacy document and the
      // installed Cypress is new enough to have dropped it — and the two need opposite advice. Only the
      // installed major distinguishes them, so the condition is stated as the name probe sees it and the
      // remedy names both possibilities.
      const explanation =
        facts.unsupportedConfigurations.length === 0
          ? `${facts.root} uses a Cypress configuration format this build cannot use.`
          : `${facts.root} uses ${listOf(facts.unsupportedConfigurations)}, which this build cannot use as a Cypress configuration.`;

      // Joined from parts rather than concatenated with hand-placed spaces. The previous version spliced
      // this clause directly after "…and later load." and produced "load.This project has…" because the
      // leading space the comment promised was never in the value.
      const remediation = [
        `Move the settings into cypress.config.ts, which Cypress ${MINIMUM_CYPRESS_MAJOR} and later load.`,
        facts.installationVersion === undefined
          ? ""
          : `This project has Cypress ${facts.installationVersion} installed.`,
        "If the project must stay on an older Cypress, keep the configuration format that release reads instead.",
      ]
        .filter((part) => part !== "")
        .join(" ");

      return {
        explanation,
        remediation,
        // The first one, because a project with two unusable configurations has bigger problems than this
        // message.
        ...(facts.unsupportedConfigurations[0] === undefined
          ? {}
          : { path: facts.unsupportedConfigurations[0] }),
      };
    },
  },

  /**
   * Declared, configured, and not installed.
   *
   * The remedy says *what* to do and deliberately not *how*, because "how" depends on which tool installs
   * in this project and this catalogue has just argued that it cannot know that. The command that
   * respects the committed lockfile is produced by the package-manager check's own guidance, keyed on the
   * manager it identified — one owner per question: this file says "install the dependency", that one
   * says "with this command".
   *
   * Naming a command here would be the duplicate: two files, two invocations, and the day one of them
   * learned about frozen lockfiles the other would still be advising the rewrite this tool exists to
   * detect.
   *
   * This is also why the entry does not distinguish "never installed" from "installed by a different
   * tool": the second is a property of the machine's history, and
   * `HealthCode.PackageManagerForeignInstall` is where it is described.
   */
  [DiagnosticCode.DependencyNotInstalled]: {
    severity: DiagnosticSeverity.Error,
    describe: (facts) => ({
      explanation:
        facts.declaration === undefined
          ? `No Cypress dependency is declared in ${facts.root}, and Cypress is not installed.`
          : `Cypress is declared in ${facts.declaration.section} but is not installed.`,
      remediation: "Install it with the package manager this project uses.",
      path: `${NODE_MODULES_DIRECTORY}/cypress`,
    }),
  },

  [DiagnosticCode.VersionIncompatible]: {
    severity: DiagnosticSeverity.Error,
    describe: (facts) => ({
      // The installed version is the fact that makes this condition true, so it is named even when it is
      // unknown — a message that omitted it would read as though the configuration were the problem on its
      // own.
      explanation: `Cypress ${facts.installationVersion ?? "unknown"} is installed, but ${facts.configurations[0] ?? "the configuration"} uses the format introduced in Cypress ${MINIMUM_CYPRESS_MAJOR}.`,
      remediation: `Upgrade Cypress to ${MINIMUM_CYPRESS_MAJOR} or later, or restore a cypress.json configuration.`,
      ...(facts.configurations[0] === undefined
        ? {}
        : { path: facts.configurations[0] }),
    }),
  },

  [DiagnosticCode.ManifestUnreadable]: {
    severity: DiagnosticSeverity.Error,
    describe: () => ({
      explanation: "A package manifest could not be read as JSON.",
      remediation:
        "Correct the syntax of the file, or restore it from version control.",
      // A fallback only: the caller that caught the read failure replaces this with the path the error
      // recorded, which may be an installed package's manifest rather than the project's own.
      path: PACKAGE_MANIFEST_FILE,
    }),
  },

  [DiagnosticCode.ManifestMissing]: {
    severity: DiagnosticSeverity.Warning,
    describe: (facts) => ({
      explanation: `No ${PACKAGE_MANIFEST_FILE} was found in ${facts.root}; the directory name is used as the project name.`,
      remediation:
        "Add one if this project should be installable or shareable.",
    }),
  },

  [DiagnosticCode.ManifestIncomplete]: {
    severity: DiagnosticSeverity.Warning,
    describe: () => ({
      explanation: `${PACKAGE_MANIFEST_FILE} declares no name, no version, or neither.`,
      remediation:
        "Declare both, so the project can be identified and published.",
      path: PACKAGE_MANIFEST_FILE,
    }),
  },

  [DiagnosticCode.DependencyUndeclared]: {
    severity: DiagnosticSeverity.Warning,
    describe: (facts) => ({
      explanation: `Cypress ${facts.installationVersion ?? "unknown"} is installed in this project, but ${PACKAGE_MANIFEST_FILE} does not declare it.`,
      remediation:
        "Declare it in devDependencies, or confirm it is installed deliberately.",
      path: PACKAGE_MANIFEST_FILE,
    }),
  },
};
