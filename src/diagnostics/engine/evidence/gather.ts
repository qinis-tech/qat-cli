/**
 * Collecting the evidence a plan needs, once, before any check runs.
 *
 * ## Why collection is a separate phase
 *
 * A check is a pure function of facts somebody else gathered. That is what makes a rule testable from a literal, and it
 * is only true if the gathering happens somewhere else — here — under one bound, with one failure policy and one log
 * line per slice.
 *
 * ## Why before the loop, not lazily inside it
 *
 * Checks run sequentially, so a lazy per-check gather would re-read the same directories up to a dozen times. Collecting
 * the union of what the plan requires, once, makes the cost one pass over the project regardless of how many checks read
 * the result — and it makes the failure modes visible *before* a report starts describing itself.
 *
 * ## Why the two failure kinds are kept apart
 *
 *   no collector registered   a defect in this program. The caller assembled a check whose evidence nobody collects.
 *   collector failed          a fact about the environment. A permission error, a full disk, a missing tool.
 *
 * Both end in the same `input-unavailable` skip on the dependent checks, because from a check's point of view they are
 * the same thing: nobody gathered the evidence. But they are *reported* differently — one as an internal fault, one as a
 * condition the reader can act on — and a single sentence covering both is what made the original twelve-skip defect
 * unreadable.
 *
 * ## What this module does not do
 *
 * It does not decide whether a missing slice should block. A gap caps the verdict at `ready-with-warnings` and stops
 * there; `--strict` promotes warnings, and an absence is not a warning. That policy lives with the verdict, not with the
 * thing that noticed the gap.
 */
import { EVIDENCE_KEYS, type EvidenceKey } from "./keys.js";

/**
 * How long one slice may take before it is declared unavailable.
 *
 * Collection happens before the loop, so nothing else bounds it: a collector that waits on a network target would hold
 * the whole run with no per-check timeout to rescue it. Ten seconds is deliberately shorter than the run budget, because
 * a slice that consumes the budget leaves nothing for the checks that need it.
 */
export const DEFAULT_COLLECTION_TIMEOUT_MS = 10_000;

/**
 * The narrowest logger this module needs.
 *
 * Declared structurally rather than imported, so the file depends on the two fields it uses and not on a port that may
 * grow. The application's logger satisfies this without adapting.
 *
 * Values are never passed. A collector may hold a resolved secret, and the log line exists to say which slice failed and
 * why, not what it contained.
 */
export interface EvidenceLogger {
  readonly warn: (
    fields: Readonly<Record<string, string>>,
    message: string,
  ) => void;
}

/** One slice of gathered facts, and the function that produces it. */
export interface EvidenceCollector<TContext> {
  readonly key: EvidenceKey;
  /** Reads one slice. May reject; the rejection is captured, never propagated. */
  readonly collect: (context: TContext) => Promise<unknown>;
}

/**
 * What one slice produced.
 *
 * A union rather than a nullable value, because "the value is legitimately `undefined`" and "there is no value" are
 * different answers and a report must not confuse them. A collector that returns `undefined` has succeeded and said the
 * answer is nothing; a key that never ran has failed to answer at all.
 */
export type Gathered =
  | { readonly ok: true; readonly key: EvidenceKey; readonly value: unknown }
  | {
      readonly ok: false;
      readonly key: EvidenceKey;
      /** Which assembly failure this is. The skip reason is the same for both; the report is not. */
      readonly kind: "no-collector" | "failed" | "timed-out";
      readonly code: string;
      readonly message: string;
    };

export interface GatherInput<TContext> {
  /**
   * The keys the plan actually needs.
   *
   * A set, because membership is the question asked of it; the *order* comes from `EVIDENCE_KEYS`, so two runs with the
   * same requirements collect in the same order. A `Set`'s iteration order would make that an accident of insertion.
   */
  readonly required: ReadonlySet<EvidenceKey>;
  readonly collectors: ReadonlyMap<EvidenceKey, EvidenceCollector<TContext>>;
  readonly context: TContext;
  readonly logger: EvidenceLogger;
  /** Per-slice bound. Defaults to `DEFAULT_COLLECTION_TIMEOUT_MS`. */
  readonly timeoutMs?: number;
}

/**
 * Collects every slice the plan declared, once each, in canonical order.
 *
 * Never throws. A collector that rejects, and a collector that never settles, both come back as entries in the result —
 * because the caller's next move is the same either way (skip the dependents, report the gap) and an exception here would
 * abort a run that could still answer most of its questions.
 */
export async function gatherEvidence<TContext>(
  input: GatherInput<TContext>,
): Promise<ReadonlyMap<EvidenceKey, Gathered>> {
  const timeoutMs = input.timeoutMs ?? DEFAULT_COLLECTION_TIMEOUT_MS;
  const gathered = new Map<EvidenceKey, Gathered>();

  // Iterating the canonical list, filtered by the requirement set: the set answers *what*, the list answers *in what
  // order*. Sorting the set would be alphabetical, which is neither the collection order nor a meaningful one.
  for (const key of EVIDENCE_KEYS) {
    if (!input.required.has(key)) continue;

    gathered.set(key, await collectOne(key, input, timeoutMs));
  }

  return gathered;
}

/**
 * Collects one slice, bounded.
 *
 * The bound is a race, not a cancellation — JavaScript cannot kill a promise. So the result is settled on time, the
 * abandoned work is left to finish or not, and the log records that it timed out rather than that it failed. Pretending
 * otherwise would produce a report claiming resources were reclaimed when they were not.
 *
 * `Promise.resolve().then(...)` rather than calling the collector inline: a collector that throws synchronously would
 * otherwise escape the race entirely, and the caller would see an exception from a function documented never to throw.
 */
async function collectOne<TContext>(
  key: EvidenceKey,
  input: GatherInput<TContext>,
  timeoutMs: number,
): Promise<Gathered> {
  const collector = input.collectors.get(key);

  if (collector === undefined) {
    // Unreachable after `assertEvidenceCoverage`, and kept because "should be impossible" is not a guarantee. A reported
    // impossibility is debuggable; a silent skip is not.
    return {
      ok: false,
      key,
      kind: "no-collector",
      code: "QAT-DIAG-EVIDENCE-UNCOVERED",
      message:
        "QAT did not collect this evidence. This is a defect in QAT, not in your project.",
    };
  }

  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const value = await Promise.race([
      Promise.resolve().then(() => collector.collect(input.context)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new CollectionTimedOut()), timeoutMs);
      }),
    ]);

    return { ok: true, key, value };
  } catch (error) {
    const timedOut = error instanceof CollectionTimedOut;
    const code = timedOut
      ? "QAT-DIAG-EVIDENCE-TIMED-OUT"
      : error instanceof Error &&
          "code" in error &&
          typeof error.code === "string"
        ? error.code
        : "QAT-DIAG-EVIDENCE-FAILED";

    input.logger.warn(
      { evidence: key, code },
      timedOut
        ? "evidence collection exceeded its bound"
        : "evidence collection failed",
    );

    return {
      ok: false,
      key,
      kind: timedOut ? "timed-out" : "failed",
      code,
      message: timedOut
        ? `Collecting the ${key} evidence took longer than ${timeoutMs}ms.`
        : describe(error),
    };
  } finally {
    // Cleared on both paths: a lingering timer keeps the event loop alive and, in a test runner, turns a fast suite into
    // one that waits for every cancelled bound to expire.
    clearTimeout(timer);
  }
}

/** The message a failed collector is reported with, without leaking anything it happened to be holding. */
function describe(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;

  return "The evidence could not be collected.";
}

/** Raised internally to tell a timeout apart from a rejection. Never escapes this module. */
class CollectionTimedOut extends Error {
  constructor() {
    super("Evidence collection timed out.");
    this.name = "CollectionTimedOut";
  }
}

/**
 * Raised at composition when a check reads evidence nobody provides.
 *
 * A programmer error, and reported as one: the command did not fail, this program is wrong. It carries a code so the
 * top-level handler can say so rather than blaming the project.
 */
export class EvidenceCoverageError extends Error {
  readonly code = "QAT-DIAG-EVIDENCE-UNCOVERED";

  constructor(detail: string) {
    super(`Evidence collection is not wired for ${detail}.`);
    this.name = "EvidenceCoverageError";
  }
}

/**
 * A check, as far as coverage is concerned: an identity and the evidence it reads.
 *
 * ## Why two field names are accepted
 *
 * They are the same fact, spelled twice. `CheckDefinition` — what every entry in `CHECKS` actually is — declares
 * `requires`. This module was written against `requiresEvidence`, and the consequence was the worst one available: handed
 * the real catalogue it found no requirements at all, threw nothing, and reported an entirely unwired assembly as
 * covered. A guard that silently passes is worse than no guard, because it occupies the place where the guard would go.
 *
 * So both are read, catalogue first. That is a repair, not a design: the moment `requires` wins for every real caller,
 * `requiresEvidence` is dead weight, and a member accepted by a signature and never supplied by any caller is exactly the
 * kind of thing that later gets "tidied" into a behaviour change.
 *
 * ## The collapse this obliges
 *
 * One name for one idea, in a change of its own:
 *
 *   1. rename `CheckDefinition.requires` to `requiresEvidence` (or the reverse — whichever the catalogue prefers);
 *   2. update the fourteen rules, `plan.ts` and the catalogue's own fixtures;
 *   3. delete the other member here.
 *
 * Doing it in this file alone would leave the rules and the planner speaking a different word from the guard that checks
 * them, which is how the two got out of step in the first place.
 */
interface CheckWithEvidence {
  readonly id: string;
  /** The catalogue's name. This is what `CHECKS` entries carry, and the one that decides the answer when both appear. */
  readonly requires?: readonly EvidenceKey[];
  /** The engine's name. Kept for callers that model a check without a `CheckDefinition` — this suite's fixtures among them. */
  readonly requiresEvidence?: readonly EvidenceKey[];
}

/**
 * The groups a check reads, from whichever field it declares them in.
 *
 * One accessor rather than a `??` at the call site, so the precedence is stated once: a check carrying both is answered by
 * the catalogue's field, because that is the one the product actually populates. A caller that supplied both and expected
 * the other to win would be relying on an accident.
 *
 * An absent property and an empty list mean the same thing here — the check reads nothing — which is why `??` against an
 * empty array is a valid answer rather than a missing one.
 */
function evidenceOf(check: CheckWithEvidence): readonly EvidenceKey[] {
  return check.requires ?? check.requiresEvidence ?? [];
}

/**
 * Refuses to start when a registered check reads evidence no collector provides.
 *
 * This is the whole reason the module exists. The defect that produced a report saying `ready` over twelve unevaluable
 * checks was not a broken rule — it was a plan whose requirements nobody had wired. That mistake belongs in a build log,
 * on the first run, not in a terminal disguised as a clean bill of health.
 *
 * Both halves of the message are named: the key, because that is what is missing, and the checks, because they are who
 * will silently skip if this is ignored.
 */
export function assertEvidenceCoverage<TContext>(
  checks: readonly CheckWithEvidence[],
  collectors: ReadonlyMap<EvidenceKey, EvidenceCollector<TContext>>,
): void {
  const missing = new Map<EvidenceKey, string[]>();

  for (const check of checks) {
    for (const key of evidenceOf(check)) {
      if (collectors.has(key)) continue;

      const readers = missing.get(key);

      // Pushed rather than replaced with a fresh copy: `missing` is local and newly built, so mutating its own array is
      // safe here, and the copy-on-write form allocated once per check for no gain.
      if (readers === undefined) missing.set(key, [check.id]);
      else readers.push(check.id);
    }
  }

  if (missing.size === 0) return;

  // Group order is first-encounter order, which is catalogue order for a registry handed over as declared — so a reader
  // meets the gaps in the order the checks were written. Sorting would be alphabetical and meaningless.
  const detail = [...missing]
    .map(([key, ids]) => `${key} (read by ${ids.join(", ")})`)
    .join("; ");

  throw new EvidenceCoverageError(detail);
}
