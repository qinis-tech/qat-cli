/**
 * Public surface of the filesystem utilities.
 *
 * Consumers import from here. The module is infrastructure: it may be imported by adapters and
 * services, and by nothing in `core/domain`.
 *
 * ## What `export *` commits us to
 *
 * Every public name in every module below becomes part of this module's contract, permanently — a
 * later rename is a breaking change for every caller, and there is no deprecation window for a type.
 * That is acceptable for the older modules here because they are small, their names are already the
 * names callers use, and a hand-maintained list would be one more thing to forget.
 *
 * ## Why the two probe modules are listed by name instead
 *
 * They are the first pair in this directory to share a name. `ProbeLedger` is the ownership contract
 * for probe cleanup, and both modules have a legitimate interest in it: the probe calls it, the
 * ledger implements it. Two star exports cannot agree about which one wins — the compiler refuses
 * rather than picking silently, which is the correct behaviour and an unhelpful one to debug from a
 * bare error message.
 *
 * Naming both modules' contributions also makes the surface readable: a reviewer can see exactly
 * what leaves this directory, which is the thing a star export hides until something collides.
 *
 * ## What is deliberately not exported
 *
 * `directories.ts` and `safe-write*.ts` stay out. They are the write path — exclusive creation,
 * temporary file and rename — and the only things that need them are the commands that write on
 * purpose. Keeping them off the barrel means an adapter cannot casually acquire the ability to
 * create files.
 *
 * If an adapter genuinely needs them, add them here rather than importing a deep path: a deep import
 * from outside this directory defeats the point of the module boundary, and it is invisible in review
 * because it looks like every other import.
 *
 * ## Why the write probe *is* exported
 *
 * It is not a write path in the sense above: it creates one random empty file, removes it, and
 * reports. The directory diagnostics need it, and hiding it would push them to a deep import for a
 * capability this module owns. Its contract is narrow — a path in, one of four outcomes out — so
 * exporting it grants far less than exporting `safe-write` would.
 *
 * ## Ordering
 *
 * Alphabetical within each group. A surface read in a predictable order is one a reviewer can compare
 * against the directory listing and notice what is missing.
 */
export * from "./atomic-write.js";
export * from "./errors.js";
export * from "./file-inspector.js";
export * from "./file-system.js";
export * from "./json.js";
export * from "./paths.js";

/**
 * Probe cleanup: the ownership registry and the leftovers it reports.
 *
 * `ProbeLedger` is exported here and only here. It is the full contract — track, release, contains,
 * pending, sweep — because the implementation defines what a caller may rely on. The probe consumes
 * a subset of it, which is what interfaces are for.
 */
export {
  createProbeLedger,
  type ProbeLedger,
  type ProbeLedgerFileSystem,
  type ProbeLeftover,
  type ProbeLeftoverReason,
} from "./probe-ledger.js";

/**
 * The write probe and the policy that bounds it.
 *
 * The constants are exported because a test and a future runner both need to recognise a probe file
 * and reason about its limits without restating them. `PROBE_NAME_PATTERN` in particular is the single
 * definition of what a leftover looks like, and a cleanup utility that kept its own copy would drift.
 */
export {
  createWriteProbe,
  DEFAULT_PROBE_TIMEOUT_MS,
  isProbeFileName,
  PROBE_MAX_BYTES,
  PROBE_NAME_PATTERN,
  PROBE_PREFIX,
  PROBE_SUFFIX,
  type ProbeResult,
  type WriteProbeOptions,
  type WriteProbePort,
} from "./write-probe.js";
