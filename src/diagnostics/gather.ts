/**
 * Gathering the evidence the health catalogue declares a need for.
 *
 * One pass, one value, handed to every check. Two checks reading the same tree would be two readings that can disagree,
 * and the disagreement would surface as a report where the runtime line says one thing and the finding beside it says
 * another.
 *
 * ## Boundary: this file sequences, the modules collect
 *
 * `runtime` is built here because it is two reads of values already in memory. Every other group is produced by a
 * *collector* — a function supplied by the caller that returns one group or `undefined`. That is not indirection for its
 * own sake: each of those groups is a pipeline inside a module with its own vocabulary (`snapshot → inspect → validate`,
 * `requests → inspect → classify`, `resolve → inspect → assess`), and a gatherer that knew all six pipelines would be a
 * second implementation of six modules.
 *
 * The collector shape also makes the extension point honest: adding a group is one line in composition and nothing here.
 *
 * ## The labels are the checks' own identifiers, not display strings
 *
 * Every label below is the group identifier a check names when it reports itself skipped, so the log line and the
 * sentence the reader saw can be matched by eye. An earlier version used `qat configuration` and `cypress configuration`
 * here while the skip messages said `configuration` and `cypress-configuration` — one group, two spellings, and no way to
 * find the log entry from the message. A display string belongs in the message; this field is an identifier.
 *
 * ## Isolation, per collector — with one asymmetry
 *
 * A collector that throws does not lose the other five. Its group is simply absent, the checks that needed it skip with
 * the group named, and the failure is logged. That mirrors the engine's own rule at check level — a broken part must never
 * take an unrelated part with it — and it is the difference between "we could not inspect your output directories" and
 * "the doctor crashed".
 *
 * `runtime` is the exception, and it is deliberate rather than an oversight: `CheckFacts.runtime` is **required**, because
 * a report that cannot say what interpreter it is running on has nothing to anchor its runtime findings to. There is no
 * honest empty value for "what Node does QAT require", so a failure to construct it must fail the gather rather than
 * silently produce a hole the checks cannot see. Everything that can be read defensively inside it is.
 *
 * ## Facts in, report out
 *
 * A check is a pure function of the evidence it declared, which is what makes it testable from a literal. Something has to
 * produce that evidence; this is the only place in a diagnostic run that reads a machine or a project.
 */

import type { Logger, RuntimeProbe } from "../core/application/ports.js";
import type { ProjectAssessment } from "../core/application/validation.js";
import type { VersionRequirement } from "../core/compatibility/index.js";

import type {
  CheckFacts,
  ConfigurationFacts,
  CypressConfigurationFacts,
  CypressFacts,
  EnvironmentFacts,
  OutputFacts,
  PackageManagerFacts,
  RuntimeFacts,
  VersionRequirementFact,
} from "./checks/contracts.js";

/**
 * One collector per fact group, each owned by the module that understands it.
 *
 * Every collector may resolve `undefined`, and `undefined` is a *result*: it means "this group does not apply or could not
 * be established", and the checks that read it report themselves skipped with the group named. Only a thrown error is a
 * failure, and even that is contained.
 */
export interface DoctorFactCollectors {
  readonly packageManager?: (
    root: string,
  ) => Promise<PackageManagerFacts | undefined>;
  readonly configuration?: (
    root: string,
  ) => Promise<ConfigurationFacts | undefined>;
  readonly environment?: (
    root: string,
  ) => Promise<EnvironmentFacts | undefined>;
  readonly output?: (root: string) => Promise<OutputFacts | undefined>;
  readonly cypress?: (root: string) => Promise<CypressFacts | undefined>;
  readonly cypressConfiguration?: (
    root: string,
  ) => Promise<CypressConfigurationFacts | undefined>;
}

/**
 * The sources this gatherer reads.
 *
 * `runtime`, `nodeRequirement` and `logger` are the three the gatherer itself uses; the rest arrive as collectors. A
 * gatherer given the assembled application instead would be a workflow that can reach every port, and eventually would.
 */
export interface DoctorFactSources {
  readonly runtime: RuntimeProbe;
  readonly nodeRequirement: VersionRequirement;
  readonly logger: Logger;
  readonly collectors: DoctorFactCollectors;
}

/** Keys `CheckFacts` carries that no collector produces. Used only to keep the trace line honest. */
const NON_COLLECTOR_KEYS: ReadonlySet<string> = new Set([
  "runtime",
  "assessment",
]);

/**
 * Gathers what the catalogue can read from this project and this machine.
 *
 * Two rules shape the body, and both come from the type rather than from taste:
 *
 * - `CheckFacts` is **readonly**, so the object is built once, after every collector has run. Partial construction would
 *   also be a lie in progress: a half-populated fact set is a state no consumer should ever be handed.
 * - The members are **optional, not `undefined`-able** (`exactOptionalPropertyTypes`). An absent group must be *omitted*,
 *   not present-with-undefined, which is why each collector's result is either spread in or left out rather than assigned.
 *
 * @param sources The reads and the collectors. Nothing is constructed here.
 * @param root Absolute project root, resolved once upstream.
 * @param assessment The verdict the command has already obtained — itself a fact group.
 */
export async function gatherDoctorFacts(
  sources: DoctorFactSources,
  root: string,
  assessment: ProjectAssessment,
): Promise<CheckFacts> {
  // Sequential on purpose. These read one filesystem and one process environment; running them concurrently would let two
  // observations of one tree interleave, which is the disagreement this file exists to prevent. Each is separately
  // isolated by `collect`, so a broken collector costs one group and not the run.
  //
  // Each call names its group type explicitly. Inference would come from the collector argument, and when that argument is
  // `undefined` — the state of every group until its collector is wired — there is nothing to infer from, `T` falls back to
  // `unknown`, and the object literal below fails six times for a reason that is nowhere near the cause.
  const packageManager = await collect<PackageManagerFacts>(
    "package-manager",
    root,
    sources,
    sources.collectors.packageManager,
  );
  const configuration = await collect<ConfigurationFacts>(
    "configuration",
    root,
    sources,
    sources.collectors.configuration,
  );
  const environment = await collect<EnvironmentFacts>(
    "environment",
    root,
    sources,
    sources.collectors.environment,
  );
  const output = await collect<OutputFacts>(
    "output",
    root,
    sources,
    sources.collectors.output,
  );
  const cypress = await collect<CypressFacts>(
    "cypress",
    root,
    sources,
    sources.collectors.cypress,
  );
  const cypressConfiguration = await collect<CypressConfigurationFacts>(
    "cypress-configuration",
    root,
    sources,
    sources.collectors.cypressConfiguration,
  );

  const facts: CheckFacts = {
    runtime: runtimeFacts(sources),
    assessment,
    // Spread or omit, never assign: `exactOptionalPropertyTypes` distinguishes "this group was not gathered" from "this
    // group is present and empty", and only the first of those is representable here. Writing `packageManager: undefined`
    // would be rejected, and rightly — a group that is present-but-undefined is a shape no check is prepared for.
    ...(packageManager === undefined ? {} : { packageManager }),
    ...(configuration === undefined ? {} : { configuration }),
    ...(environment === undefined ? {} : { environment }),
    ...(output === undefined ? {} : { output }),
    ...(cypress === undefined ? {} : { cypress }),
    ...(cypressConfiguration === undefined ? {} : { cypressConfiguration }),
  };

  // Traceability, not decoration: when a check reports itself skipped for missing evidence, this line is how a maintainer
  // finds out whether the group was meant to be absent. It names the groups, never their contents — a fact can hold a path
  // or a version string, and a log is not the place for either.
  //
  // `runtime` and `assessment` are excluded because no collector produces them: including them would make the list
  // "everything the object has", which is a different question from "what did we gather".
  sources.logger.debug("doctor facts gathered", {
    root,
    groups: Object.keys(facts)
      .filter((key) => !NON_COLLECTOR_KEYS.has(key))
      .sort(),
  });

  return facts;
}

/**
 * Runs one collector, converting absence and failure into absence.
 *
 * The three outcomes collapse to one value and are distinguished only in the log:
 *
 * - **no collector** — this build does not gather the group yet. Silent: nobody asked it to, and the trace line above
 *   already shows the group is absent. A build that is *missing* a collector it needs is caught at composition, where the
 *   requirement is known, not here where only the wiring is.
 * - **collector resolves `undefined`** — it looked and the group does not apply, or it could not establish it. Silent: the
 *   skip message the check produces already says which group was missing.
 * - **collector throws** — the group was attempted and failed. Logged at `warn`, because a maintainer needs to know the
 *   difference between "not gathered yet" and "tried and broke".
 *
 * Returning `undefined` in all three cases is what keeps the report honest: the checks that read the group skip and name
 * it, and no check ever invents a conclusion from an absent group.
 *
 * The type parameter is explicit at every call site rather than inferred, for the reason stated there: an absent collector
 * offers no inference site, and `unknown` is not a useful default for a fact group.
 */
async function collect<T>(
  label: string,
  root: string,
  sources: DoctorFactSources,
  gather: ((root: string) => Promise<T | undefined>) | undefined,
): Promise<T | undefined> {
  if (gather === undefined) return undefined;

  try {
    return await gather(root);
  } catch (error) {
    sources.logger.warn("fact group could not be gathered", {
      // The identifier the checks name, not a display string — see the module docblock.
      group: label,
      root,
      // The message only. A stack from a collector would carry absolute paths into a diagnostic log, and the collector
      // itself is where that detail belongs. A non-`Error` throw is described by its type rather than stringified:
      // `String({})` yields "[object Object]", which names neither the fault nor the shape.
      reason:
        error instanceof Error
          ? error.message
          : `threw a non-error value (${typeof error})`,
    });

    return undefined;
  }
}

/**
 * The runtime group: what the host reports, and what is required of it.
 *
 * The version is passed through exactly as reported — `v24.4.0`, not `24.4.0` — because parsing happens once, inside the
 * comparison. A gatherer that normalised would be a second opinion about what a version looks like, and the two would
 * eventually disagree about something like a pre-release suffix.
 *
 * A probe that throws becomes `undefined` rather than propagating: absence is already modelled as "the host reported no
 * version", the check turns that into a warning, and a diagnostic that crashes on the question it exists to ask is worse
 * than one that says it could not ask.
 *
 * What is deliberately *not* guarded is reading the requirement. `CheckFacts.runtime` is required, there is no honest
 * empty value for "what Node does QAT require", and substituting one would replace a visible warning with a silent
 * assumption. If the requirement cannot be read at all, this gather fails and the command reports a defect — which is
 * the correct outcome for a question that has no safe fallback.
 */
function runtimeFacts(sources: DoctorFactSources): RuntimeFacts {
  const required: VersionRequirementFact = {
    // Verbatim, including when empty. An installation that declares nothing must be reported as declaring nothing.
    range: sources.nodeRequirement.range,
    origin: sources.nodeRequirement.origin,
  };

  let nodeVersion: string | undefined;

  try {
    nodeVersion = sources.runtime.readNodeVersion();
  } catch {
    nodeVersion = undefined;
  }

  return nodeVersion === undefined ? { required } : { nodeVersion, required };
}
