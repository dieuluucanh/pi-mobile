import type { SecurityDetailToken, SecurityDiagnostic } from '../security/diagnostics.js';
import { formatSafePath, type SafePath } from '../security/paths.js';
import { truncateWithMarker } from '../security/text.js';

/**
 * Machine-stable Pi session codec refusals. Additions are deliberate API
 * changes.
 *
 * A refusal never carries an input line snippet, a raw parser error, a Zod
 * issue, an arbitrary key or an arbitrary value. It carries one of these
 * codes, a 1-based physical line (0 means the input as a whole), a sanitized
 * `SafePath` and an optional fixed detail token.
 */
export type PiSessionErrorCode =
  | 'InvalidInput'
  | 'EmptyInput'
  | 'EmptyLine'
  | 'TotalByteLimitExceeded'
  | 'LineByteLimitExceeded'
  | 'EntryLimitExceeded'
  | 'DepthLimitExceeded'
  | 'NodeLimitExceeded'
  | 'StringLimitExceeded'
  | 'CollectionLimitExceeded'
  | 'NumberTokenLimitExceeded'
  | 'MalformedJson'
  | 'DuplicateKey'
  | 'UnsafeObjectKey'
  | 'MissingHeader'
  | 'MisplacedHeader'
  | 'InvalidHeader'
  | 'UnsupportedSessionVersion'
  | 'NoDiscriminant'
  | 'InvalidEntry'
  | 'InvalidOpaqueRecord'
  | 'UnrepresentableNumber'
  | 'OwnDataRefused';

/**
 * Fixed detail tokens. A token never derives from user data; it names a
 * category, a fixed prohibited key or a fixed failure reason.
 */
export type PiSessionErrorDetail =
  | SecurityDetailToken
  | 'grammar'
  | 'missing'
  | 'older-version'
  | 'newer-version'
  | 'invalid-version'
  | 'shape'
  | 'not-object'
  | 'no-discriminant'
  | 'known-type'
  | 'header-type'
  | 'position'
  | 'line-terminator'
  | 'duplicate'
  | 'prohibited-own-key'
  | 'overflow'
  | 'underflow'
  | 'precision'
  | 'unsafe-integer'
  | 'negative-zero';

export interface PiSessionError {
  readonly code: PiSessionErrorCode;
  readonly line: number;
  readonly path: SafePath;
  readonly detail?: PiSessionErrorDetail;
  /**
   * Optional already-sanitized Step 2 diagnostic. It is only attached when an
   * own-data normalization refusal produced it; raw parser output is never
   * carried here.
   */
  readonly cause?: SecurityDiagnostic;
}

export type PiSessionResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: PiSessionError };

export function piSessionError(
  code: PiSessionErrorCode,
  line: number,
  path: SafePath,
  detail?: PiSessionErrorDetail,
  cause?: SecurityDiagnostic,
): PiSessionError {
  return {
    code,
    line,
    path,
    ...(detail === undefined ? {} : { detail }),
    ...(cause === undefined ? {} : { cause }),
  };
}

/**
 * Render a refusal with only the fixed code, the 1-based line, a sanitized
 * path, a fixed detail token and an optional fixed security rule ID. Bounded
 * by the security diagnostic budget.
 */
export function formatPiSessionError(error: PiSessionError): string {
  const head = `${error.code} at line ${error.line} ${formatSafePath(error.path, 64)}`;
  const withDetail = error.detail === undefined ? head : `${head} (${error.detail})`;
  const full = error.cause === undefined ? withDetail : `${withDetail} [${error.cause.ruleId}]`;
  return truncateWithMarker(full, 512).text;
}
