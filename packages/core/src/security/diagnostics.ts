import { DEFAULT_SECURITY_BUDGET, type SecurityBudget } from './budget.js';
import { formatSafePath, type SafePath } from './paths.js';
import { truncateWithMarker } from './text.js';

/** Machine-stable issue codes. Additions are deliberate API changes. */
export type SecurityIssueCode =
  | 'UnsafeObjectKey'
  | 'AccessorProperty'
  | 'ExoticObject'
  | 'Cycle'
  | 'DepthLimitExceeded'
  | 'NodeLimitExceeded'
  | 'CollectionLimitExceeded'
  | 'StringLimitExceeded'
  | 'UnsupportedValue'
  | 'InvalidSecretRef'
  | 'LiteralCredential'
  | 'UndeclaredReferenceSlot'
  | 'CredentialSurfaceInvalid';

/** Fixed rule identifiers used in diagnostics, logs and test assertions. */
export type SecurityRuleId =
  | 'own-data.unsafe-key'
  | 'own-data.accessor'
  | 'own-data.exotic'
  | 'own-data.cycle'
  | 'own-data.budget.depth'
  | 'own-data.budget.nodes'
  | 'own-data.budget.collection'
  | 'own-data.budget.string'
  | 'own-data.unsupported-value'
  | 'secret-ref.invalid'
  | 'credential.literal'
  | 'credential.undeclared-slot'
  | 'credential.surface-invalid';

/**
 * Fixed detail tokens. A detail token is never derived from user data; it
 * names a category or a fixed prohibited key. This is how diagnostics avoid
 * reflecting arbitrary keys, values, parser errors or schema issues.
 */
export type SecurityDetailToken =
  | 'prohibited-own-key'
  | 'getter'
  | 'setter'
  | 'accessor'
  | 'symbol-key'
  | 'prototype'
  | 'sparse-array'
  | 'array-extra-key'
  | 'array-length-descriptor'
  | 'object-entries'
  | 'array-length'
  | 'key-length'
  | 'non-finite-number'
  | 'undefined'
  | 'function'
  | 'symbol'
  | 'bigint'
  | 'not-a-string'
  | 'length'
  | 'charset'
  | 'prefix'
  | 'credential-header'
  | 'credential-field'
  | 'credential-option'
  | 'credential-record'
  | 'surface-invalid';

export interface SecurityDiagnostic {
  readonly code: SecurityIssueCode;
  readonly ruleId: SecurityRuleId;
  readonly path: SafePath;
  readonly detail?: SecurityDetailToken;
}

const RULE_BY_CODE: Readonly<Record<SecurityIssueCode, SecurityRuleId>> = Object.freeze({
  UnsafeObjectKey: 'own-data.unsafe-key',
  AccessorProperty: 'own-data.accessor',
  ExoticObject: 'own-data.exotic',
  Cycle: 'own-data.cycle',
  DepthLimitExceeded: 'own-data.budget.depth',
  NodeLimitExceeded: 'own-data.budget.nodes',
  CollectionLimitExceeded: 'own-data.budget.collection',
  StringLimitExceeded: 'own-data.budget.string',
  UnsupportedValue: 'own-data.unsupported-value',
  InvalidSecretRef: 'secret-ref.invalid',
  LiteralCredential: 'credential.literal',
  UndeclaredReferenceSlot: 'credential.undeclared-slot',
  CredentialSurfaceInvalid: 'credential.surface-invalid',
});

export function securityRuleFor(code: SecurityIssueCode): SecurityRuleId {
  return RULE_BY_CODE[code];
}

export function createDiagnostic(
  code: SecurityIssueCode,
  path: SafePath,
  detail?: SecurityDetailToken,
): SecurityDiagnostic {
  const ruleId = securityRuleFor(code);
  return detail === undefined ? { code, ruleId, path } : { code, ruleId, path, detail };
}

/**
 * Render a diagnostic with only fixed rule text, a sanitized path and a fixed
 * detail token. Never pass structured values here: the result is safe to log,
 * is bounded by `budget.maxDiagnosticLength`, and ends in a truncation marker
 * when shortened.
 */
export function formatDiagnostic(
  diagnostic: SecurityDiagnostic,
  budget: SecurityBudget = DEFAULT_SECURITY_BUDGET,
): string {
  const head = `${diagnostic.ruleId} at ${formatSafePath(diagnostic.path, budget.maxPathSegments)}`;
  const full = diagnostic.detail === undefined ? head : `${head} (${diagnostic.detail})`;
  return truncateWithMarker(full, budget.maxDiagnosticLength).text;
}
