import { DEFAULT_SECURITY_BUDGET, type SecurityBudget } from '../security/budget.js';
import type { SecurityDiagnostic } from '../security/diagnostics.js';
import { formatSafePath, type SafePath } from '../security/paths.js';
import { truncateWithMarker } from '../security/text.js';

/**
 * Machine-stable contract failure codes. Additions are deliberate API changes.
 *
 * A contract failure never carries a URL, raw parser error, Zod issue, input
 * snippet or arbitrary key/value. It carries one of these codes, a sanitized
 * `SafePath` and an optional fixed detail token.
 */
export type ContractErrorCode =
  | 'InvalidDocument'
  | 'UnsupportedSchemaVersion'
  | 'ProviderUrlUserinfo'
  | 'ProviderUrlAmbiguous'
  | 'ProviderUrlInvalid'
  | 'ProviderCredentialInvalid'
  | 'DuplicateProviderId'
  | 'DuplicateModelId'
  | 'DuplicateProjectId'
  | 'UnknownProviderId'
  | 'UnknownModelId'
  | 'UnknownProjectId'
  | 'IncompatiblePrimaryModel'
  | 'ScopeCeilingExceeded';

/** Fixed detail tokens. Never derived from user data. */
export type ContractErrorDetail =
  | 'shape'
  | 'normalization'
  | 'missing-version'
  | 'newer-version'
  | 'older-version'
  | 'invalid-version'
  | 'duplicate'
  | 'missing-reference'
  | 'incompatible'
  | 'ceiling'
  | 'range'
  | 'not-a-string'
  | 'length'
  | 'scheme'
  | 'authority'
  | 'userinfo'
  | 'ambiguous'
  | 'credential';

/**
 * One typed contract refusal.
 *
 * `cause` is optional and only ever carries an already-sanitized Step 2
 * security diagnostic (fixed rule ID, safe path, fixed detail). It never
 * carries raw parser output.
 */
export interface ContractError {
  readonly code: ContractErrorCode;
  readonly path: SafePath;
  readonly detail?: ContractErrorDetail;
  readonly cause?: SecurityDiagnostic;
}

export type ContractResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ContractError };

export function contractError(
  code: ContractErrorCode,
  path: SafePath,
  detail?: ContractErrorDetail,
  cause?: SecurityDiagnostic,
): ContractError {
  const base: { code: ContractErrorCode; path: SafePath } = { code, path };
  return {
    ...base,
    ...(detail === undefined ? {} : { detail }),
    ...(cause === undefined ? {} : { cause }),
  };
}

/**
 * Prefix an existing failure path while keeping the path bounded. Used when a
 * standalone document is nested in a larger input (for example `/global`).
 */
export function prefixContractError(
  error: ContractError,
  prefix: SafePath,
  budget: SecurityBudget = DEFAULT_SECURITY_BUDGET,
): ContractError {
  if (prefix.length === 0) {
    return error;
  }
  const path = [...prefix, ...error.path].slice(0, budget.maxPathSegments);
  return contractError(error.code, path, error.detail, error.cause);
}

/**
 * Render a contract failure for logs and tests. Only the fixed code, a
 * sanitized path, a fixed detail token and an optional fixed security rule ID
 * are rendered; the result is bounded and ends in a truncation marker when
 * shortened.
 */
export function formatContractError(
  error: ContractError,
  budget: SecurityBudget = DEFAULT_SECURITY_BUDGET,
): string {
  const head = `${error.code} at ${formatSafePath(error.path, budget.maxPathSegments)}`;
  const withDetail = error.detail === undefined ? head : `${head} (${error.detail})`;
  const full = error.cause === undefined ? withDetail : `${withDetail} [${error.cause.ruleId}]`;
  return truncateWithMarker(full, budget.maxDiagnosticLength).text;
}
