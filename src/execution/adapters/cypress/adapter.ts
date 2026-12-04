/**
 * The Cypress adapter.
 *
 * A thin composition of three responsibilities that are each testable alone:
 *
 *   interpret — evidence from the project layer  → a launchable descriptor (pure)
 *   plan      — request plus descriptor          → argv, environment, fingerprint (pure)
 *   run       — a plan plus cancellation         → one observation, through the process seam
 *
 * Nothing here parses command-line input, discovers configuration, resolves an environment
 * profile, formats output or stores history. Those live outside, and this file may not reach
 * for them — the boundary is enforced by a static test rather than by good intentions.
 *
 * The only unknown in the whole adapter is the injected invoker. Everything else is a pure
 * function of its arguments, so the adapter can be exercised completely with literals: no
 * Cypress installation, no spawned process, no filesystem.
 */
import type {
  CypressAdapter,
  CypressAdapterIssue,
  CypressInstallation,
  CypressInstallationEvidence,
  CypressPlanOutcome,
  CypressRefusal,
  CypressRunInput,
  CypressRunOutcome,
} from "../../application/ports.js";
import type { ExecutionObservation } from "../../application/record.js";
import { createFailure, toFailureCause } from "../../domain/failure.js";

import type { CypressAdapterCompatibility } from "./compatibility.js";
import {
  interpretInstallation,
  type CypressVersionPredicate,
} from "./installation.js";
import { buildInvocationPlan } from "./invocation.js";
import {
  invokeCypress,
  type CypressProcessInvoker,
} from "./process-adapter.js";

/**
 * What the adapter needs from the outside world.
 *
 * Three dependencies, each injected for a different reason: the invoker so no process module
 * is imported here, the version predicate because range comparison belongs to the shared
 * version engine, and the optional policy so a test can assert a message without editing the
 * product's support promise.
 */
export interface CypressAdapterDependencies {
  /** The approved process utility, adapted to the seam's invoker shape. */
  readonly invoke: CypressProcessInvoker;
  /** The shared engine's range check; see `installation.ts` for why it is injected. */
  readonly isSupportedVersion: CypressVersionPredicate;
  /** Overrides the adapter's own compatibility declaration; defaults to it when omitted. */
  readonly compatibility?: CypressAdapterCompatibility;
}

/**
 * Builds a refusal that provably carries no process facts.
 *
 * Used for the one case the adapter itself cannot describe: the invoker did not return a
 * measurement. Reporting a launch failure is the only reading that does not fabricate facts —
 * and because a refusal asserts that nothing ran, a fire here *after* a successful spawn is a
 * defect in the invoker and is deliberately loud rather than politely plausible.
 *
 * The issue is annotated rather than inferred. A required field added to `CypressAdapterIssue`
 * then fails at this literal, naming the missing property, instead of failing at the return
 * value with a message about array element types — which is how the missing `hint` announced
 * itself before this annotation existed.
 */
function refuse(
  frameworkVersion: string | null,
  cause: ReturnType<typeof toFailureCause>,
): CypressRefusal {
  const issue: CypressAdapterIssue = {
    code: "cypress-process-unavailable",
    severity: "blocking",
    path: "process",
    message:
      "The process utility did not return a measurement, so no execution facts exist for this attempt.",
    hint: "Re-run with diagnostic logging. If it recurs, the process utility failed to report a measurement and should be treated as a defect rather than retried.",
  };

  return Object.freeze({
    kind: "refused",
    failure: createFailure("PROCESS_SPAWN_FAILED", cause),
    frameworkVersion,
    issues: Object.freeze([issue]),
  });
}

/**
 * Creates the adapter.
 *
 * The returned object is the port itself, so a caller sees three operations and no
 * implementation detail. `interpret` and `plan` are synchronous and free of side effects;
 * `run` is the only operation with an effect, and it never rejects — every outcome, including
 * "we could not even start", is a value the caller can render.
 */
export function createCypressAdapter(
  dependencies: CypressAdapterDependencies,
): CypressAdapter {
  return {
    name: "cypress",

    /**
     * Interprets installation evidence.
     *
     * Pure. The compatibility declaration and the range predicate are both handed to the
     * interpreter, so this method adds nothing of its own and has nothing to test beyond the
     * wiring.
     */
    interpret(evidence: CypressInstallationEvidence): CypressInstallation {
      return interpretInstallation(evidence, {
        isSupportedVersion: dependencies.isSupportedVersion,
        ...(dependencies.compatibility === undefined
          ? {}
          : { compatibility: dependencies.compatibility }),
      });
    },

    /**
     * Builds the invocation.
     *
     * One object, three fields, no assembly. Spec patterns are read from `options` by the
     * planner rather than copied onto the input here: the request carries a framework-agnostic
     * *selection*, and only the layer that owns that vocabulary can turn it into Cypress
     * patterns. Passing them through options keeps this method a pure hand-off — and a wrong
     * guess about the selection would silently run every spec instead of the chosen ones.
     *
     * There is deliberately no `specPatterns: options.specPatterns` line. Copying one field
     * of `options` onto the input would create a second place the same fact could come from,
     * and the symptom of getting it wrong is a run against the whole suite.
     */
    plan(
      request,
      installation: CypressInstallation,
      options,
    ): CypressPlanOutcome {
      return buildInvocationPlan({ request, installation, options });
    },

    /**
     * Runs the process and reports what was observed.
     *
     * The observation is assembled here — not in the process seam — because three of its
     * fields do not come from the process at all: the framework identity belongs to the plan,
     * the verdict belongs to a report reader that does not exist yet, and lineage belongs to
     * whoever asked for the run. Keeping those together in one place is why the seam can stay
     * a measurement and the recorder can stay two-argument.
     *
     * `frameworkVerdict` is `unknown` with source `none`. That is not a placeholder to be
     * tidied later: it says plainly that no report was read, which is exactly true today. A
     * report reader arrives as a decorator over the observation, not as a change to this
     * method.
     */
    async run(input: CypressRunInput): Promise<CypressRunOutcome> {
      try {
        const facts = await invokeCypress(dependencies.invoke, {
          plan: input.plan,
          capture: input.capture,
          cancellation: input.cancellation,
        });

        const observation: ExecutionObservation = {
          ...facts,
          framework: input.plan.framework,
          frameworkVerdict: { outcome: "unknown", source: "none" },
          lineage: {
            attempt: input.lineage.attempt,
            parentExecutionId: input.lineage.parentExecutionId,
          },
        };

        return { kind: "completed", observation };
      } catch (error) {
        // Reduced to a class name and an errno: a platform message can embed the command
        // line, and the command line of a run is exactly where a URL or a token would be.
        return refuse(input.plan.framework.version, toFailureCause(error));
      }
    },
  };
}
