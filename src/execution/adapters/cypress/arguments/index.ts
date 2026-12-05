/**
 * The Cypress argument surface.
 *
 * This barrel is the module's public API. Everything downstream — the invocation planner,
 * the process adapter, the documentation generator and the contract suite — imports from
 * here and never from a sibling file directly, so a reorganisation inside the module stays
 * invisible to its callers.
 *
 *     const built = buildCypressArgumentVector({ request });
 *     if (built.ok) {
 *       const argv = toArgv(built.vector);            // discrete tokens, never a string
 *       const line = describeCypressArguments(built.vector);   // safe to log
 *     }
 *
 * The exported order follows the pipeline rather than the alphabet: the vocabulary comes
 * first, then the specification of what maps to what, then the value grammars, then the
 * rules that combine them, then the inspection surfaces. Reading top to bottom is reading
 * how an invocation is produced.
 *
 * Anything genuinely internal — the pairing state machine, the override contributors, the
 * per-family lookups used only within a validator — is deliberately not exported by its own
 * file, so it cannot leak through this barrel by accident.
 */

/* The vocabulary: roles, sensitivity, diagnostics and the vector itself. */
export * from "./contracts.js";

/* The specification: which option produces which flag, and the emission order. */
export * from "./mapping.js";

/* Value grammars, one per kind of value the framework accepts. */
export * from "./browser.js";
export * from "./specifications.js";
export * from "./overrides.js";

/* Rules that need every flag at once: duplicates and framework conflicts. */
export * from "./extras.js";

/* The builder: validated request in, sealed vector or a refusal out. */
export * from "./build.js";

/* The read-only surfaces: argv, inspection, description and fingerprint. */
export * from "./inspect.js";
