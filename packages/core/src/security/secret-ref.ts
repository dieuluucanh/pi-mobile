import { createDiagnostic, type SecurityDiagnostic } from './diagnostics.js';
import type { SafePath } from './paths.js';

declare const secretRefBrand: unique symbol;

/**
 * A strict, bounded app-issued opaque reference to a secret.
 *
 * This is deliberately a branded string, not an object: no nested `id`/`value`
 * record, no URI and no extensible shape. Shape validation does not prove that
 * the app issued the ID or that a vault owns it; that ownership check belongs
 * to the credential store (F1) and must still run at the reference slot.
 */
export type SecretRef = string & { readonly [secretRefBrand]: true };

export const SECRET_REF_PREFIX = 'sref_';
export const SECRET_REF_MIN_BODY_LENGTH = 16;
export const SECRET_REF_MAX_BODY_LENGTH = 64;
export const SECRET_REF_MIN_LENGTH = SECRET_REF_PREFIX.length + SECRET_REF_MIN_BODY_LENGTH;
export const SECRET_REF_MAX_LENGTH = SECRET_REF_PREFIX.length + SECRET_REF_MAX_BODY_LENGTH;

const SECRET_REF_PATTERN = /^sref_[A-Za-z0-9_-]{16,64}$/;

/** Shape-only predicate. Always re-check slot ownership at the credential store. */
export function isSecretRef(value: unknown): value is SecretRef {
  return (
    typeof value === 'string' &&
    value.length >= SECRET_REF_MIN_LENGTH &&
    value.length <= SECRET_REF_MAX_LENGTH &&
    SECRET_REF_PATTERN.test(value)
  );
}

export type SecretRefParseResult =
  | { readonly ok: true; readonly value: SecretRef }
  | { readonly ok: false; readonly error: SecurityDiagnostic };

function secretRefError(
  path: SafePath,
  detail: SecurityDiagnostic['detail'],
): SecretRefParseResult {
  return { ok: false, error: createDiagnostic('InvalidSecretRef', path, detail) };
}

/**
 * Parse one SecretRef. Refuses non-strings (including extensible records),
 * out-of-budget lengths, a missing `sref_` prefix and any character outside
 * the fixed opaque-ID alphabet. Diagnostics never echo the rejected value.
 */
export function parseSecretRef(value: unknown, path: SafePath = []): SecretRefParseResult {
  if (typeof value !== 'string') {
    return secretRefError(path, 'not-a-string');
  }
  if (value.length < SECRET_REF_MIN_LENGTH || value.length > SECRET_REF_MAX_LENGTH) {
    return secretRefError(path, 'length');
  }
  if (!value.startsWith(SECRET_REF_PREFIX)) {
    return secretRefError(path, 'prefix');
  }
  if (!SECRET_REF_PATTERN.test(value)) {
    return secretRefError(path, 'charset');
  }
  return { ok: true, value: value as SecretRef };
}
