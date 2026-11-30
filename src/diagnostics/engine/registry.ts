/**
 * The diagnostic check registry.
 *
 * Responsibilities, in the order they matter:
 *
 *  1. Own the set of checks that exist. Everything downstream — planner, runner,
 *     orchestrator, contract tests — reads from here and nothing else, so "which
 *     checks does this build have?" has exactly one answer.
 *
 *  2. Refuse checks that cannot be registered. A duplicate id silently replacing
 *     an earlier check is the worst kind of defect: the check that stops
 *     reporting is simply gone, and no test fails because anything was missing.
 *     Rejection is loud, immediate, and happens at composition time.
 *
 *  3. Report every problem at once. Validating a check and throwing on the first
 *     issue turns registration into whack-a-mole; a new check added by someone
 *     else can take five runs to become valid.
 *
 * ## What is deliberately not here
 *
 * **Ordering.** A check's `precondition` being unknown or declared afterwards is
 * a contradiction in the *catalogue*, not a failure to register a check, and the
 * planner reports it as data so the doctor can diagnose its own catalogue. Two
 * places validating the same relationship would eventually disagree about which
 * one is authoritative.
 *
 * **Bounds.** A check cannot declare a timeout — `CheckDefinition` has no such
 * field — so there is nothing to validate. Bounds live in the policy module,
 * keyed by category, and the ceiling on them lives there too.
 *
 * **A regex for the identifier.** `CheckId` is a closed union of catalogue slugs
 * (`runtime.node-version`), not the `DEP-002` form the *diagnostic code*
 * catalogue uses. Membership is tested against that union's own values, which is
 * the difference between asking "is this one of ours?" and "does this look like
 * something else's shape?" — a pattern can be wrong about the vocabulary and
 * still pass.
 */

import { CheckId, type CheckCategory } from "../../core/application/checks.js";

import type { DiagnosticCheck } from "./contracts.js";
import { DEFAULT_CATEGORY_TIMEOUT_MS } from "./policy.js";

/**
 * Every identifier the catalogue defines, read from the constant that defines
 * them.
 *
 * A set rather than a pattern because the vocabulary is closed: the compiler
 * already rejects an unknown slug at every call site, and this is the runtime
 * counterpart for an object that reached the registry without going through it.
 * A check carrying `DEP-002` is refused for not being a check identifier — which
 * is true — rather than for failing to match a shape it was never meant to have.
 */
const KNOWN_CHECK_IDS: ReadonlySet<string> = new Set(Object.values(CheckId));

/**
 * Category names, derived from the policy table rather than from a second list.
 *
 * The policy table is required to name a bound for every check category, so a
 * new category cannot exist without an entry there. Deriving the valid set from
 * it means the two lists cannot drift — and that a check registered under a
 * category nobody budgeted for is rejected here rather than running unbounded.
 */
const KNOWN_CATEGORIES: ReadonlySet<string> = new Set(
  Object.keys(DEFAULT_CATEGORY_TIMEOUT_MS),
);

/* -------------------------------------------------------------------------- */
/* Registration failures                                                      */
/* -------------------------------------------------------------------------- */

/**
 * One reason a registration was rejected.
 *
 * A discriminated union rather than a message string: tests assert on `kind`, and
 * the CLI can render a per-kind hint without parsing prose.
 */
export type RegistrationIssue =
  | {
      readonly kind: "duplicate-id";
      readonly checkId: string;
      readonly positions: readonly number[];
    }
  | {
      readonly kind: "invalid-id";
      readonly checkId: string;
      readonly position: number;
    }
  | {
      readonly kind: "invalid-title";
      readonly checkId: string;
      readonly position: number;
    }
  | {
      readonly kind: "invalid-category";
      readonly checkId: string;
      readonly position: number;
    }
  | {
      readonly kind: "unknown-category";
      readonly checkId: string;
      readonly position: number;
      readonly category: string;
    }
  | {
      readonly kind: "missing-evaluate";
      readonly checkId: string;
      readonly position: number;
    }
  | {
      readonly kind: "no-scenarios";
      readonly checkId: string;
      readonly position: number;
    }
  | {
      readonly kind: "unattributed-scenario";
      readonly checkId: string;
      readonly position: number;
      readonly scenario: string;
    };

/**
 * Thrown when the supplied checks cannot form a coherent registry.
 *
 * Throwing — rather than returning a result — is correct here and only here:
 * this is a *programmer* error detected at composition time, before any user
 * command runs. There is no user-facing recovery, and a half-built registry is
 * worse than none. Runtime conditions (a missing directory, a hanging network
 * target) are never exceptions; those become diagnostic results.
 */
export class CheckRegistrationError extends Error {
  readonly issues: readonly RegistrationIssue[];

  constructor(issues: readonly RegistrationIssue[]) {
    super(describeIssues(issues));
    this.name = "CheckRegistrationError";
    this.issues = Object.freeze([...issues]);
  }
}

/* -------------------------------------------------------------------------- */
/* Registry                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * A read-only view of the registered checks.
 *
 * No `register()`, no `delete()`, no exposed `Map`. A registry that can be
 * mutated after composition is a registry whose contents differ between the code
 * that ran the checks and the code that explains them.
 */
export interface DiagnosticRegistry {
  /** Every check, in declaration order. Deterministic by construction. */
  readonly all: () => readonly DiagnosticCheck[];

  /** O(1) lookup by stable id. Undefined when absent — absence is a valid query. */
  readonly get: (checkId: string) => DiagnosticCheck | undefined;

  readonly has: (checkId: string) => boolean;

  /** Checks in one category, in declaration order. */
  readonly byCategory: (category: CheckCategory) => readonly DiagnosticCheck[];

  /** Registered ids, in declaration order. Useful for contract tests and docs. */
  readonly ids: () => readonly string[];

  readonly size: number;
}

/**
 * Validates and freezes the set of checks the engine will run.
 *
 * @throws CheckRegistrationError listing *every* problem found, not just the first.
 */
export function createRegistry(
  checks: readonly DiagnosticCheck[],
): DiagnosticRegistry {
  const issues = collectIssues(checks);

  if (issues.length > 0) {
    throw new CheckRegistrationError(issues);
  }

  // Built once, then closed over. `Object.freeze` does not stop `Map.set`, so the
  // maps are never exposed — only these functions are, and they cannot mutate.
  const byId = new Map<string, DiagnosticCheck>();
  const byCategoryIndex = new Map<CheckCategory, DiagnosticCheck[]>();

  for (const check of checks) {
    byId.set(check.id, check);

    const bucket = byCategoryIndex.get(check.category);
    if (bucket === undefined) byCategoryIndex.set(check.category, [check]);
    else bucket.push(check);
  }

  // Freeze the buckets so a caller iterating `byCategory` cannot reorder the
  // registry behind the planner's back.
  for (const bucket of byCategoryIndex.values()) Object.freeze(bucket);

  const all = Object.freeze([...checks]);
  const ids = Object.freeze(all.map((check) => check.id));

  // `satisfies` is load-bearing, not decoration. Without it `Object.freeze`
  // infers its own type parameter from the literal, the `DiagnosticRegistry`
  // return type never flows inwards, and every callback parameter below becomes
  // `any` — which compiles far enough to fail later as an unsafe argument.
  return Object.freeze({
    all: () => all,
    get: (checkId) => byId.get(checkId),
    has: (checkId) => byId.has(checkId),
    byCategory: (category) => byCategoryIndex.get(category) ?? EMPTY_CHECKS,
    ids: () => ids,
    size: all.length,
  } satisfies DiagnosticRegistry);
}

/** Shared empty array, so a lookup miss allocates nothing. */
const EMPTY_CHECKS: readonly DiagnosticCheck[] = Object.freeze([]);

/* -------------------------------------------------------------------------- */
/* Validation                                                                 */
/* -------------------------------------------------------------------------- */

/**
 * Collects every registration problem rather than stopping at the first.
 *
 * One pass plus a summary at the end. Only the duplicate-id rule needs the whole
 * set — everything else is decidable per check — and the positions are
 * accumulated as checks are visited, so the reported position is always the one
 * the reader would count to.
 */
function collectIssues(
  checks: readonly DiagnosticCheck[],
): RegistrationIssue[] {
  const issues: RegistrationIssue[] = [];
  const positionsById = new Map<string, number[]>();

  checks.forEach((check, position) => {
    const checkId =
      typeof check?.id === "string" ? check.id : String(check?.id);

    if (!KNOWN_CHECK_IDS.has(checkId)) {
      issues.push({ kind: "invalid-id", checkId, position });
    }

    // `title` is what a report prints as a heading. An empty one produces a
    // finding with no name, which reads as a formatting bug rather than the
    // registration defect it is.
    if (typeof check?.title !== "string" || check.title.trim() === "") {
      issues.push({ kind: "invalid-title", checkId, position });
    }

    if (typeof check?.category !== "string" || check.category.trim() === "") {
      issues.push({ kind: "invalid-category", checkId, position });
    } else if (!KNOWN_CATEGORIES.has(check.category)) {
      // Registered under a category with no budget in the policy table: the
      // runner would have no bound to compare against, so the check would run
      // unmetered — exactly what the policy module exists to prevent.
      issues.push({
        kind: "unknown-category",
        checkId,
        position,
        category: check.category,
      });
    }

    if (typeof check?.evaluate !== "function") {
      issues.push({ kind: "missing-evaluate", checkId, position });
    }

    collectScenarioIssues(check, position, checkId, issues);

    if (typeof check?.id === "string") {
      const positions = positionsById.get(check.id);
      if (positions === undefined) positionsById.set(check.id, [position]);
      else positions.push(position);
    }
  });

  for (const [checkId, positions] of positionsById) {
    // One issue listing every position, so the reader sees the whole collision
    // instead of fixing it one copy at a time.
    if (positions.length > 1)
      issues.push({
        kind: "duplicate-id",
        checkId,
        positions: Object.freeze([...positions]),
      });
  }

  return issues;
}

/**
 * Validates the scenario list.
 *
 * These strings are the traceability artefact — the only mechanical link between
 * a check and the tests that prove it works — so two properties are required:
 * there must be at least one, and each must be attributed to its own check.
 *
 * Attribution is tested with a prefix match on the check id, without imposing a
 * separator: `runtime.node-version: …` and `runtime.node-version-shared` are
 * both acceptable, and choosing one now would break every scenario already
 * written down.
 *
 * ## Why there is no cross-check uniqueness rule
 *
 * There used to be one, and it was unreachable. A scenario is only accepted when
 * the check's own identifier prefixes it, so two *different* checks can never
 * both claim one — and two checks with the *same* identifier are already
 * rejected as `duplicate-id`, the only case in which both could carry it.
 * Attribution therefore gives uniqueness for free, and a rule that cannot fire
 * implies a guarantee it does not provide.
 */
function collectScenarioIssues(
  check: DiagnosticCheck,
  position: number,
  checkId: string,
  issues: RegistrationIssue[],
): void {
  const scenarios = Array.isArray(check?.scenarios) ? check.scenarios : [];

  if (scenarios.length === 0) {
    issues.push({ kind: "no-scenarios", checkId, position });
    return;
  }

  for (const scenario of scenarios) {
    if (typeof scenario !== "string" || !scenario.startsWith(checkId)) {
      issues.push({
        kind: "unattributed-scenario",
        checkId,
        position,
        scenario: String(scenario),
      });
    }
  }
}

/**
 * Renders issues into a message a developer can act on without opening a
 * debugger. The first few are spelled out; the count keeps a large failure
 * readable without hiding its size.
 */
function describeIssues(issues: readonly RegistrationIssue[]): string {
  const lines = issues.slice(0, 5).map(describeIssue);
  const remainder = issues.length - lines.length;
  const suffix =
    remainder > 0
      ? `\n…and ${remainder} more registration problem${remainder === 1 ? "" : "s"}.`
      : "";

  return `Invalid diagnostic registration:\n- ${lines.join("\n- ")}${suffix}`;
}

function describeIssue(issue: RegistrationIssue): string {
  switch (issue.kind) {
    case "duplicate-id":
      return `${issue.checkId} is registered more than once (positions ${issue.positions.join(", ")}).`;
    case "invalid-id":
      return `"${issue.checkId}" at position ${issue.position} is not a check identifier the catalogue defines.`;
    case "invalid-title":
      return `${issue.checkId} has no title.`;
    case "invalid-category":
      return `${issue.checkId} declares no category.`;
    case "unknown-category":
      return `${issue.checkId} uses category "${issue.category}", which has no entry in the timeout policy.`;
    case "missing-evaluate":
      return `${issue.checkId} has no evaluate function.`;
    case "no-scenarios":
      return `${issue.checkId} declares no verifying scenarios.`;
    case "unattributed-scenario":
      return `${issue.checkId} declares scenario "${issue.scenario}", which is not attributed to it.`;
  }
}
