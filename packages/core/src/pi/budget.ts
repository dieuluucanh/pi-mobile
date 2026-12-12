import type { SecurityBudget } from '../security/budget.js';

/**
 * Explicit bounds for the single bounded Pi session JSONL codec.
 *
 * The same object is used by decoding and encoding, and by the shared grammar
 * pass that runs before materialization or serialization. All bounds are
 * non-negative safe integers and are applied *before* the work they limit.
 *
 * `maxTotalBytes` and `maxLineBytes` are measured as UTF-8 bytes of the
 * physical line content (a CRLF `\r` is not counted separately from its `\n`
 * when a line is length-checked; see `README.md`). `maxDepth` counts nesting
 * levels below the top-level record, whose values are depth 1. `maxNodes`
 * counts every value visited in one line, including scalar leaves.
 */
export interface PiSessionBudget {
  /** Maximum UTF-8 bytes of the complete input. */
  readonly maxTotalBytes: number;
  /** Maximum UTF-8 bytes of one physical line, excluding its terminator. */
  readonly maxLineBytes: number;
  /** Maximum number of lines, including the header line. */
  readonly maxEntries: number;
  /** Maximum nesting depth of one line. */
  readonly maxDepth: number;
  /** Maximum values visited in one line. */
  readonly maxNodes: number;
  /** Maximum decoded length of one string, in UTF-16 code units. */
  readonly maxStringLength: number;
  /** Maximum decoded length of one object key. */
  readonly maxKeyLength: number;
  /** Maximum own entries on one object. */
  readonly maxObjectEntries: number;
  /** Maximum elements in one array. */
  readonly maxArrayLength: number;
  /** Maximum characters in one JSON number token. */
  readonly maxNumericTokenLength: number;
}

export const DEFAULT_PI_SESSION_BUDGET: PiSessionBudget = Object.freeze({
  maxTotalBytes: 8_388_608,
  maxLineBytes: 1_048_576,
  maxEntries: 50_000,
  maxDepth: 64,
  maxNodes: 100_000,
  maxStringLength: 1_048_576,
  maxKeyLength: 256,
  maxObjectEntries: 4096,
  maxArrayLength: 65_536,
  maxNumericTokenLength: 4096,
});

/**
 * A recursive-descent grammar pass is used, so the depth bound is also a stack
 * bound. Configuration mistakes throw a local `RangeError`; they are not user
 * input and are never reported as a typed session refusal.
 */
const MAX_DEPTH_HARD_LIMIT = 256;

export function resolvePiSessionBudget(overrides?: Partial<PiSessionBudget>): PiSessionBudget {
  const merged: PiSessionBudget = { ...DEFAULT_PI_SESSION_BUDGET, ...overrides };
  const keys = Object.keys(merged) as ReadonlyArray<keyof PiSessionBudget>;
  for (const key of keys) {
    const value = merged[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid Pi session budget value for ${key}`);
    }
  }
  if (merged.maxDepth > MAX_DEPTH_HARD_LIMIT) {
    throw new RangeError('Invalid Pi session budget value for maxDepth');
  }
  return Object.freeze(merged);
}

/**
 * Project the Pi line bounds onto Step 2's own-data boundary so a caller
 * object is normalized under the same limits as decoded JSON.
 */
export function toSecurityBudget(budget: PiSessionBudget): Partial<SecurityBudget> {
  return {
    maxDepth: budget.maxDepth,
    maxNodes: budget.maxNodes,
    maxObjectEntries: budget.maxObjectEntries,
    maxArrayLength: budget.maxArrayLength,
    maxStringLength: budget.maxStringLength,
    maxKeyLength: budget.maxKeyLength,
  };
}
