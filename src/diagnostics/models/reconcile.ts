/**
 * Reconciliation of the two finding channels into one list.
 *
 * A diagnostic run produces findings twice: the project assessment describes
 * what the project IS (manifest, configuration, gates) and the check engine
 * describes what we LEARNED. Both can report the same condition, so a report
 * built by concatenating them prints one problem twice, in two vocabularies,
 * and counts it twice.
 *
 * This module is the single place where the two become one. Everything
 * downstream — renderer, summary counts, gates, verdict, exit status — reads
 * the list returned here, and nothing reads the inputs again.
 *
 * Deliberately dependency-free: the shapes it needs are declared structurally,
 * so the model layer does not begin importing the project layer, and the whole
 * thing is testable with plain objects.
 */

/**
 * The minimum an outcome must expose to be reconciled.
 *
 * `code` is the catalogue identity (e.g. `QAT-H001`); `check` is the registered
 * check (e.g. `runtime.node-version`). An outcome normally has both; the key
 * prefers the code, because that is what appears in both channels and what
 * users search for.
 */
export interface KeyedOutcome {
  readonly code?: string;
  readonly check?: string;
}

/**
 * The minimum a pending finding must expose to be reconciled.
 *
 * `severity` intentionally mirrors the catalogue's severity union rather than
 * importing it — a type import would still make the model depend on the project
 * layer. A contract test asserts the two stay in step.
 */
export interface ReconciliableFinding {
  readonly code: string;
  readonly severity: "error" | "warning" | "information";
  readonly explanation?: string | null;
  readonly remediation?: string | null;
  readonly path?: string | null;
  readonly operation?: string;
}

/** What reconciliation did, in a form tests and telemetry can assert on. */
export interface Reconciliation<TOutcome extends KeyedOutcome> {
  /** The canonical list. Frozen, deterministic, duplicate-free. */
  readonly outcomes: readonly TOutcome[];
  /** Codes whose pending finding was merged into an outcome that already existed. */
  readonly folded: readonly string[];
  /** Codes that became outcomes because the engine produced none. */
  readonly promoted: readonly string[];
  /** Codes left alone because they are observations, not findings. */
  readonly ignored: readonly string[];
}

/**
 * The identity of a finding.
 *
 * Throws rather than inventing a key: an outcome with neither a code nor a
 * check id is a defect in whatever produced it, and quietly keeping it would
 * hide the defect behind a report that merely looks slightly long.
 */
export function outcomeKey(outcome: KeyedOutcome): string {
  const key = outcome.code ?? outcome.check;
  if (key === undefined || key === "") {
    throw new Error(
      "QAT-DIAG-OUTCOME-UNKEYED: an outcome must carry a code or a check id",
    );
  }
  return key;
}

/** Information-level findings are observations. They inform, they never assert. */
function isPromotable(finding: ReconciliableFinding): boolean {
  return finding.severity === "error" || finding.severity === "warning";
}

/**
 * Merges pending findings into the canonical outcome list.
 *
 * Three decisions, each made once and visible here:
 *
 *  1. FOLD rather than replace. When an outcome already carries a code, the
 *     pending finding is offered to `absorb`, which typically merges the extra
 *     `path` or `explanation` the outcome lacks. The outcome's status survives,
 *     because status is the contract the model already standardises.
 *
 *  2. PROMOTE rather than drop. A finding the engine never produced becomes an
 *     outcome through `promote`. Dropping it would make the totals agree by
 *     hiding a real problem; promoting makes the totals agree and complete.
 *
 *  3. IGNORE information severity. Observations must not move a verdict, so
 *     they are recorded in `ignored` and left out of the list.
 *
 * Both `promote` and `absorb` are required. A default would be a hidden policy,
 * and a hidden policy is how two channels drifted apart in the first place.
 *
 * Order is the map's insertion order, which is exactly what we want and needs no
 * bookkeeping: existing outcomes are inserted in input order, a promotion is
 * appended, and absorbing a finding replaces a value in place without moving its
 * key. Nothing is sorted, so a report does not reshuffle because a catalogue
 * entry was added.
 *
 * The result is idempotent — reconciling its own output changes nothing — which
 * is asserted in the tests and is what lets callers re-run assembly safely.
 */
export function reconcileFindings<TOutcome extends KeyedOutcome>(input: {
  readonly outcomes: readonly TOutcome[];
  readonly findings: readonly ReconciliableFinding[];
  /** Builds an outcome for a finding the engine did not report. */
  readonly promote: (finding: ReconciliableFinding) => TOutcome;
  /** Merges a finding into the outcome that already carries its code. */
  readonly absorb: (
    outcome: TOutcome,
    finding: ReconciliableFinding,
  ) => TOutcome;
}): Reconciliation<TOutcome> {
  // Keyed by identity, iterated in insertion order. Two outcomes sharing a key
  // is a producer defect, not a user condition: the first wins so the report
  // stays one line per code, and the catalogue contract test catches the
  // producer rather than the report.
  const byKey = new Map<string, TOutcome>();

  for (const outcome of input.outcomes) {
    const key = outcomeKey(outcome);
    if (!byKey.has(key)) byKey.set(key, outcome);
  }

  const folded: string[] = [];
  const promoted: string[] = [];
  const ignored: string[] = [];

  for (const finding of input.findings) {
    if (!isPromotable(finding)) {
      ignored.push(finding.code);
      continue;
    }

    const existing = byKey.get(finding.code);

    if (existing === undefined) {
      byKey.set(finding.code, input.promote(finding));
      promoted.push(finding.code);
      continue;
    }

    byKey.set(finding.code, input.absorb(existing, finding));
    folded.push(finding.code);
  }

  return Object.freeze({
    outcomes: Object.freeze([...byKey.values()]),
    folded: Object.freeze(folded),
    promoted: Object.freeze(promoted),
    ignored: Object.freeze(ignored),
  });
}
