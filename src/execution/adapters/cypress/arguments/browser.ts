/**
 * Browser selection.
 *
 * A selection becomes one token: `name`, or `name:channel` when a release channel is
 * chosen. Both halves are validated here against a table of known families, because the
 * alternative — passing an unmodelled string through to the process — is exactly how a
 * "browser name" turns into an arbitrary filesystem path or an unrecognised value that
 * only fails after the process has started.
 *
 * Everything in this module is pure and total: it returns a rendered value or the
 * reasons it cannot, and it never throws.
 */
import type { CypressArgumentDiagnostic } from "./contracts.js";

/* -------------------------------------------------------------------------- */
/* Vocabulary                                                                 */
/* -------------------------------------------------------------------------- */

/** A family is a known browser identity plus the release channels it publishes. */
export interface BrowserFamily {
  /** Human label used in hints and documentation. */
  readonly label: string;
  /** Empty when the family ships with the framework and has no channels. */
  readonly channels: readonly string[];
}

/**
 * Known families.
 *
 * Data rather than a conditional so that adding a family is one row, and so that the
 * supported list can be printed in a message without being retyped. A channel that is
 * absent here is therefore a typo, not an experiment.
 */
export const BROWSER_FAMILIES: Readonly<Record<string, BrowserFamily>> =
  Object.freeze({
    electron: Object.freeze({
      label: "Electron (bundled)",
      channels: Object.freeze([]),
    }),
    chrome: Object.freeze({
      label: "Google Chrome",
      channels: Object.freeze(["stable", "beta", "dev", "canary"]),
    }),
    chromium: Object.freeze({
      label: "Chromium",
      channels: Object.freeze(["stable", "beta", "dev", "canary"]),
    }),
    edge: Object.freeze({
      label: "Microsoft Edge",
      channels: Object.freeze(["stable", "beta", "dev", "canary"]),
    }),
    firefox: Object.freeze({
      label: "Mozilla Firefox",
      channels: Object.freeze(["stable", "dev", "nightly"]),
    }),
  });

/** Family names, in table order, for messages and documentation. */
export const SUPPORTED_BROWSER_NAMES: readonly string[] = Object.freeze(
  Object.keys(BROWSER_FAMILIES),
);

/**
 * Identifier grammar.
 *
 * Lowercase, digits and internal hyphens. Deliberately narrow: a browser *name* is an
 * identifier, never a path, and the narrower the grammar the fewer ways there are to
 * smuggle something unexpected into the argument vector.
 */
const TOKEN = /^[a-z][a-z0-9-]{0,31}$/;
const DRIVE_LETTER = /^[A-Za-z]:/;

/* -------------------------------------------------------------------------- */
/* Helpers                                                                    */
/* -------------------------------------------------------------------------- */

function blocking(
  code: CypressArgumentDiagnostic["code"],
  path: string,
  message: string,
  hint: string,
  evidence: readonly string[],
): CypressArgumentDiagnostic {
  return Object.freeze({
    code,
    severity: "blocking",
    path,
    message,
    hint,
    evidence: Object.freeze([...evidence]),
  });
}

/**
 * The family for `name`, or `null` when it is not one this build can select.
 *
 * `Object.hasOwn` rather than a truthiness test: an entry that exists but is falsy is
 * still an entry, and this lookup decides whether a family is known at all. It is also
 * immune to a shadowed `hasOwnProperty`, which the older prototype-call form guards
 * against only by accident.
 */
export function browserFamily(name: string): BrowserFamily | null {
  return Object.hasOwn(BROWSER_FAMILIES, name)
    ? (BROWSER_FAMILIES[name] ?? null)
    : null;
}

/** True when `value` is shaped like a browser identifier. */
export function isBrowserNameToken(value: string): boolean {
  return TOKEN.test(value) && !value.includes("--") && !value.endsWith("-");
}

/** One line listing every selectable family, for hints and help output. */
export function describeSupportedBrowsers(): string {
  return SUPPORTED_BROWSER_NAMES.join(", ");
}

/* -------------------------------------------------------------------------- */
/* Rendering                                                                  */
/* -------------------------------------------------------------------------- */

export interface BrowserSelectionResult {
  /** The argument-vector token, or `null` when the selection was refused. */
  readonly value: string | null;
  readonly diagnostics: readonly CypressArgumentDiagnostic[];
}

/**
 * Validates a browser selection and renders the argument token.
 *
 * Checks run in the order a reader would expect: is this a path, is it an identifier, is
 * the family known, is the channel published by that family. The first problem is the
 * one reported, so the message is the next thing to fix rather than a list.
 */
export function renderBrowserSelection(
  name: string,
  channel: string | null,
): BrowserSelectionResult {
  // A path is refused before anything else: it is the one input that would otherwise
  // reach the process as an unvalidated, unmodelled string.
  if (
    name.includes("/") ||
    name.includes("\\") ||
    name.startsWith(".") ||
    DRIVE_LETTER.test(name)
  ) {
    return {
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_BROWSER_PATH_UNSUPPORTED",
          "browser.name",
          "A browser executable path cannot be selected from this tool.",
          "Select a supported browser family by name and let the framework locate its binary.",
          SUPPORTED_BROWSER_NAMES,
        ),
      ]),
    };
  }

  if (!isBrowserNameToken(name)) {
    // A known family in the wrong case is a typo worth naming precisely.
    const caseHint =
      browserFamily(name.toLowerCase()) !== null
        ? "Browser names are lowercase; use the identifier exactly as listed."
        : "Use one of the supported browser families.";

    return {
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_BROWSER_NAME_INVALID",
          "browser.name",
          "The browser name is not a supported identifier.",
          caseHint,
          SUPPORTED_BROWSER_NAMES,
        ),
      ]),
    };
  }

  const family = browserFamily(name);
  if (family === null) {
    return {
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_BROWSER_NAME_INVALID",
          "browser.name",
          `"${name}" is not a browser family this tool can select.`,
          "Use one of the supported browser families.",
          [...SUPPORTED_BROWSER_NAMES, name],
        ),
      ]),
    };
  }

  if (channel === null) {
    return { value: name, diagnostics: Object.freeze([]) };
  }

  if (!isBrowserNameToken(channel) || !family.channels.includes(channel)) {
    const noChannels = family.channels.length === 0;
    return {
      value: null,
      diagnostics: Object.freeze([
        blocking(
          "CYPRESS_BROWSER_CHANNEL_UNSUPPORTED",
          "browser.channel",
          `"${channel}" is not a release channel of ${family.label}.`,
          noChannels
            ? "Remove the channel: this browser ships with the framework and publishes no channels."
            : `Choose one of: ${family.channels.join(", ")}.`,
          [name, ...family.channels],
        ),
      ]),
    };
  }

  // Composed from two validated parts, never from raw user text.
  return { value: `${name}:${channel}`, diagnostics: Object.freeze([]) };
}
