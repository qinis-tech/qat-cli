/**
 * The engine's name for the evidence vocabulary — an alias, not a definition.
 *
 * ## What a key is
 *
 * A key names one **gathered fact set** — a slice of what the caller collected before any check ran. A check declares
 * the keys it reads; the gatherer collects exactly those, once each, before the loop. That is what makes the skip message
 * "the package-manager evidence this check reads was not gathered" a statement about the assembly rather than about the
 * project.
 *
 * ## What a key is not
 *
 * Not a category. `CheckCategory` groups *rows in a report*; a key groups *facts to collect*. The two look similar —
 * `runtime` and `package-manager` appear in both — and they are not the same list: `cypress-installation` is a category,
 * not a slice, because the checks in it read the project's description rather than a fourth fact set. Deriving keys from
 * categories would collect facts nobody reads and leave the ones somebody does uncollected.
 *
 * Not a check identifier either. One key is read by several checks, and one check reads several keys; the mapping is
 * many-to-many in both directions, which is why neither side can be derived from the other.
 *
 * ## Why the union is not declared here
 *
 * It was, and that was the bug. `FactGroup` in `checks/contracts.ts` already names the slices a check can require,
 * already carries the label a skip message quotes, and is already mapped to a `CheckFacts` property by `FACT_KEYS`. A
 * second union written here was *nearly* identical — and nearly identical is the worst kind: every call site using string
 * literals compiled, and the disagreement surfaced only where the two had to meet, as
 *
 *     Type '"cypress"' is not assignable to type 'EvidenceKey'
 *
 * which reads like a typo rather than like two vocabularies drifting apart. One was `"cypress"`; the other had invented
 * `"cypress-configuration"`. Both looked right in isolation.
 *
 * So the engine aliases. There is one set of members, declared once, in the module that owns them; `EvidenceKey` is the
 * name this layer calls it.
 *
 * ## Direction
 *
 * `engine → checks` is already established: `engine/contracts.ts` imports `CheckDefinition` from the same module. The
 * alias adds no new edge and, more importantly, no new *authority* — the catalogue remains the only place a member is
 * declared.
 *
 * ## Why there is no exhaustiveness assertion any more
 *
 * There used to be one, and it earned its place: `as const satisfies readonly EvidenceKey[]` rejects an invalid name but
 * cannot notice a *missing* one, so a hand-written list needed a second guard to catch an omission — and an omission is
 * the dangerous direction, because collection never runs for a key nobody listed and every check reading it skips
 * silently.
 *
 * `EVIDENCE_KEYS` is now derived from `FACT_KEYS`, which is `Record<FactGroup, keyof CheckFacts>`: TypeScript requires an
 * entry for every member, so the record cannot be short and neither can the array built from its keys. The guard is not
 * weaker — it is structural now, and the line that states it is the `satisfies` on the record's own declaration.
 */
import type { FactGroup } from "../../checks/contracts.js";
import { FACT_KEYS } from "../../checks/contracts.js";

/**
 * The evidence a check may read.
 *
 * An alias, so a member added to the catalogue's union is a member here in the same commit — with no second list to
 * forget and no possible disagreement about what the framework's slice is called.
 */
export type EvidenceKey = FactGroup;

/**
 * Every key, in collection order.
 *
 * Read from `FACT_KEYS` rather than restated, so a group added to the evidence model appears here without an edit — and so
 * the collection order the gatherer already uses is the order a plan reports. Frozen because three things read it — the
 * gatherer, the planner and the tests — and a caller that could append would let a key exist in one place and not another.
 *
 * The order is the record's declaration order, which is collection order rather than alphabetical: `runtime` costs
 * nothing, the project's description is the tree read everything else is derived from, and the remaining slices are built
 * on top of it. Sorting would quietly make a future caching layer pointless.
 *
 * The cast restores exactly what the record's keys are by construction — one key per member of the union, no more and no
 * fewer. `Object.keys` erases the value types, and `plan.ts` makes the same cast for the same array; one of the two
 * derivations should eventually own this constant, but they currently sit in different layers and moving it is a change
 * to make deliberately rather than during a compile fix.
 */
export const EVIDENCE_KEYS: readonly EvidenceKey[] = Object.freeze(
  Object.keys(FACT_KEYS) as readonly EvidenceKey[],
);

/**
 * Narrows a string to a key.
 *
 * For the boundaries where a key arrives as data rather than as a literal: a check registered from configuration, a
 * stored report being replayed, a collector registry keyed by strings. Everywhere else the union does the work, and
 * calling this defensively inside the program would hide a typo the compiler would have caught.
 *
 * `Object.hasOwn` rather than `in`: the latter walks the prototype chain, so `"toString"` would be accepted as a key by a
 * guard whose entire purpose is to reject names that are not keys.
 */
export function isEvidenceKey(value: string): value is EvidenceKey {
  return Object.hasOwn(FACT_KEYS, value);
}
