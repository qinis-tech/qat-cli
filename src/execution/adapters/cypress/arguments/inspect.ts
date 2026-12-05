/**
 * Inspection.
 *
 * Four surfaces, each with a different promise:
 *
 *   toArgv       — exactly what the process receives, as discrete elements
 *   inspect      — options paired with their values, with sensitive tokens masked
 *   describe     — one short line for a log, summarising rather than enumerating
 *   fingerprint  — a stable identity for the invocation, safe to store or compare
 *
 * Masking is driven by each token's own sensitivity rather than by a list of known
 * secret flags, so a flag added later cannot leak simply by being forgotten here.
 */
import { sha256OfParts } from "../../../../shared/utils/digest.js";

import type {
  CypressArgumentOrigin,
  CypressArgumentRole,
  CypressArgumentSegment,
  CypressArgumentVector,
} from "./contracts.js";
import { describeSelection } from "./specifications.js";

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

/** Stands in for any token that must not be displayed. */
export const REDACTED = "«redacted»";

/**
 * One option, as a reader thinks of it.
 *
 * The vector is flat — a flag and its value are separate elements — which is right for a
 * process and awkward for a human. Inspection therefore pairs them back up, so the output
 * says "the browser is chrome:canary" rather than "here are two tokens in a row".
 */
export interface CypressArgumentInspection {
  readonly role: CypressArgumentRole;
  readonly origin: CypressArgumentOrigin;
  /** The flag token, or the command token for the leading `run`. */
  readonly flag: string;
  /** The value token, or `null` for the command and for switches. */
  readonly value: string | null;
  /** True when the flag or its value was withheld from this output. */
  readonly masked: boolean;
}

/* -------------------------------------------------------------------------- */
/* Pairing                                                                    */
/* -------------------------------------------------------------------------- */

interface ArgumentGroup {
  readonly flag: CypressArgumentSegment;
  readonly value: CypressArgumentSegment | null;
}

/**
 * Pairs each flag with the value that follows it.
 *
 * A single pass with one open group, rather than lookahead through indices. Ordering
 * guarantees the pairing: the builder emits a flag immediately before its own value and
 * sorts stably by role, so a value never drifts away from its flag. A value that arrives
 * unattached is still reported, because dropping a token silently would make the
 * inspection less trustworthy than the vector it describes.
 */
function groupSegments(
  segments: readonly CypressArgumentSegment[],
): readonly ArgumentGroup[] {
  const groups: ArgumentGroup[] = [];
  let open: ArgumentGroup | null = null;

  for (const segment of segments) {
    if (open === null) {
      open = { flag: segment, value: null };
      continue;
    }

    const isFlag = segment.token.startsWith("--");
    const openIsFlag = open.flag.token.startsWith("--");
    const sameRole = open.flag.role === segment.role;

    if (!isFlag && openIsFlag && sameRole) {
      groups.push({ flag: open.flag, value: segment });
      open = null;
      continue;
    }

    groups.push(open);
    open = { flag: segment, value: null };
  }

  if (open !== null) groups.push(open);

  return groups;
}

/** True when neither half of a group may be shown. */
function groupIsSensitive(group: ArgumentGroup): boolean {
  return (
    group.flag.sensitivity === "sensitive" ||
    group.value?.sensitivity === "sensitive"
  );
}

/** The displayable value of a group, or `null` when it has none. */
function visibleValue(group: ArgumentGroup, masked: boolean): string | null {
  if (group.value === null) return null;
  return masked ? REDACTED : group.value.token;
}

/* -------------------------------------------------------------------------- */
/* Argv                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * The discrete argument array handed to the process utility.
 *
 * A fresh, frozen array each call: callers get a value, not a view, so nothing can reach
 * back through it and reorder the vector between a fingerprint and a spawn.
 */
export function toArgv(vector: CypressArgumentVector): readonly string[] {
  return Object.freeze(vector.segments.map((segment) => segment.token));
}

/* -------------------------------------------------------------------------- */
/* Inspection                                                                */
/* -------------------------------------------------------------------------- */

/**
 * Structured inspection for logs, tests and dry-run output.
 *
 * Values are shown for public tokens and replaced for sensitive ones. An inspection is
 * always safe to print: the decision about what may be seen was made by the token itself,
 * when it was built.
 */
export function inspectCypressArguments(
  vector: CypressArgumentVector,
): readonly CypressArgumentInspection[] {
  return Object.freeze(
    groupSegments(vector.segments).map((group) => {
      const masked = groupIsSensitive(group);

      return Object.freeze({
        role: group.flag.role,
        origin: group.flag.origin,
        flag: masked ? REDACTED : group.flag.token,
        value: visibleValue(group, masked),
        masked,
      });
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Description                                                               */
/* -------------------------------------------------------------------------- */

/** Keys of a rendered override token (`retries=2,failFast=true` → `retries, failFast`). */
function overrideKeys(value: string): string {
  return value
    .split(",")
    .map((pair) =>
      pair.includes("=") ? pair.slice(0, pair.indexOf("=")) : pair,
    )
    .filter((key) => key.length > 0)
    .join(", ");
}

/**
 * How a value is summarised.
 *
 * Only the two roles with long or repetitive values are shortened: a selector list becomes
 * a count, and an override token becomes its keys. Everything else is already short and is
 * shown as written, which keeps the line useful for the question it answers — "how was
 * this run configured?" — without turning it into a second copy of the vector.
 */
function summariseValue(role: CypressArgumentRole, value: string): string {
  switch (role) {
    case "specifications":
      return describeSelection(value.split(",").length);
    case "configuration-override":
      return `overridden: ${overrideKeys(value)}`;
    default:
      return value;
  }
}

/** One group rendered for a log line. */
function describeGroup(group: ArgumentGroup): string {
  if (groupIsSensitive(group)) {
    if (group.value === null) return group.flag.token;
    return `${group.flag.token} ${REDACTED}`;
  }

  if (group.value === null) return group.flag.token;

  return `${group.flag.token} ${summariseValue(group.flag.role, group.value.token)}`;
}

/**
 * One line for a log or a dry run.
 *
 * Assembled from flags and summaries only, so it never contains a selector name, an
 * override value or a masked token. An empty vector describes itself honestly rather than
 * returning an empty string that reads like a bug.
 */
export function describeCypressArguments(
  vector: CypressArgumentVector,
): string {
  const groups = groupSegments(vector.segments);

  if (groups.length === 0) return "empty invocation";

  return groups.map(describeGroup).join(" · ");
}

/* -------------------------------------------------------------------------- */
/* Fingerprint                                                               */
/* -------------------------------------------------------------------------- */

/**
 * Stable identity of the invocation.
 *
 * Sensitive tokens are replaced by the redaction marker before hashing, so two runs that
 * differ only in a secret value share a fingerprint — which is the property that makes the
 * fingerprint safe to store, compare and attach to a report. Everything else contributes
 * exactly as written, so any real change to what will be launched changes the identity.
 */
export function fingerprintCypressArguments(
  vector: CypressArgumentVector,
): string {
  return sha256OfParts(
    vector.segments.map((segment) =>
      segment.sensitivity === "sensitive" ? REDACTED : segment.token,
    ),
  );
}
