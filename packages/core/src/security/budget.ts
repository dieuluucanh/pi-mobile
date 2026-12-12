/**
 * Explicit, shared security budgets for the F0 data/secret policy.
 *
 * Every bound is a positive safe integer and is applied *before* work that
 * would otherwise be unbounded (node walks, string copies, diagnostic output,
 * export scans). Callers may lower a bound; the defaults are deliberately
 * generous enough for normal documents while still refusing adversarial or
 * truncated input.
 *
 * These are data-shape budgets only. File/byte budgets, strict UTF-8 decoding
 * and archive limits belong to the Step 10 fixture wrapper and F5 export flow.
 */
export interface SecurityBudget {
  /** Maximum nesting depth. The root value is depth 0. */
  readonly maxDepth: number;
  /** Maximum number of values visited, including scalars and the root. */
  readonly maxNodes: number;
  /** Maximum own string-keyed entries on one record. */
  readonly maxObjectEntries: number;
  /** Maximum length of one array. */
  readonly maxArrayLength: number;
  /** Maximum length of one string, measured in UTF-16 code units. */
  readonly maxStringLength: number;
  /** Maximum length of one own object key, measured in UTF-16 code units. */
  readonly maxKeyLength: number;
  /** Maximum segments retained in one diagnostic path. */
  readonly maxPathSegments: number;
  /** Maximum characters in one rendered diagnostic line. */
  readonly maxDiagnosticLength: number;
  /** Maximum issues returned by one structural credential check. */
  readonly maxIssues: number;
  /** Maximum diagnostic text accepted by `redactText`. */
  readonly maxRedactionInputLength: number;
  /** Maximum diagnostic text emitted by `redactText`. */
  readonly maxRedactionOutputLength: number;
  /** Maximum complete text length accepted by `scanExportText`. */
  readonly maxScanTextLength: number;
  /** Maximum findings reported by one export scan. */
  readonly maxScanFindings: number;
}

export const DEFAULT_SECURITY_BUDGET: SecurityBudget = Object.freeze({
  maxDepth: 32,
  maxNodes: 100_000,
  maxObjectEntries: 4096,
  maxArrayLength: 65_536,
  maxStringLength: 1_048_576,
  maxKeyLength: 256,
  maxPathSegments: 64,
  maxDiagnosticLength: 512,
  maxIssues: 32,
  maxRedactionInputLength: 65_536,
  maxRedactionOutputLength: 8192,
  maxScanTextLength: 8_388_608,
  maxScanFindings: 256,
});

/**
 * Merge caller overrides over the defaults and reject negative or
 * non-integer bounds. A zero bound is valid and makes the corresponding budget
 * maximally strict. Configuration mistakes throw a local `RangeError`; they
 * are not user input and therefore are not reported as security diagnostics.
 */
export function resolveSecurityBudget(overrides?: Partial<SecurityBudget>): SecurityBudget {
  const merged: SecurityBudget = { ...DEFAULT_SECURITY_BUDGET, ...overrides };
  const keys = Object.keys(merged) as ReadonlyArray<keyof SecurityBudget>;
  for (const key of keys) {
    const value = merged[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid security budget value for ${key}`);
    }
  }
  return Object.freeze(merged);
}
