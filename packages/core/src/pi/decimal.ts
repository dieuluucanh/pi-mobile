/**
 * Exact decimal comparison for materialized JSON numbers.
 *
 * A JSON number token is compared to the canonical finite serialization of the
 * value JavaScript materializes for it. The comparison works on a normalized
 * coefficient/exponent pair, so equivalent spellings (`1`, `1.0`, `10e-1`)
 * agree and huge exponents are never expanded.
 */

export interface DecimalParts {
  readonly negative: boolean;
  /** Significant digits with no leading or trailing zero. Empty means zero. */
  readonly digits: string;
  /** Value is `digits * 10 ** exponent` (sign applied separately). */
  readonly exponent: number;
  readonly zero: boolean;
}

export type NumberTokenProblem =
  'overflow' | 'underflow' | 'precision' | 'unsafe-integer' | 'negative-zero';

const NUMBER_TOKEN_PATTERN = /^(-?)(0|[1-9][0-9]*)(?:\.([0-9]+))?(?:[eE]([+-]?)([0-9]+))?$/;

/** Exponents beyond this magnitude can never be a finite nonzero result. */
const MAX_ABSOLUTE_EXPONENT = 100_000;
const MAX_EXPONENT_DIGITS = 6;

function parseExponent(sign: string, digits: string): number {
  const trimmed = digits.replace(/^0+/, '');
  if (trimmed.length > MAX_EXPONENT_DIGITS) {
    return sign === '-' ? -MAX_ABSOLUTE_EXPONENT : MAX_ABSOLUTE_EXPONENT;
  }
  const magnitude = trimmed.length === 0 ? 0 : Number(trimmed);
  return sign === '-' ? -magnitude : magnitude;
}

/**
 * Normalize one syntactically valid JSON number token, or return `undefined`
 * for a token the grammar would have refused. Leading coefficient zeros are
 * insignificant; trailing coefficient zeros move into the exponent.
 */
export function normalizeDecimalToken(token: string): DecimalParts | undefined {
  const match = NUMBER_TOKEN_PATTERN.exec(token);
  if (match === null) {
    return undefined;
  }
  const negative = match[1] === '-';
  const intPart = match[2] ?? '0';
  const fracPart = match[3] ?? '';
  const expSign = match[4] ?? '';
  const expDigits = match[5] ?? '0';

  let digits = `${intPart}${fracPart}`;
  let exponent = parseExponent(expSign, expDigits) - fracPart.length;

  const firstSignificant = digits.search(/[1-9]/);
  if (firstSignificant === -1) {
    return { negative, digits: '', exponent: 0, zero: true };
  }
  digits = digits.slice(firstSignificant);

  let end = digits.length;
  while (end > 0 && digits.charCodeAt(end - 1) === 0x30 /* 0 */) {
    end -= 1;
  }
  exponent += digits.length - end;
  digits = digits.slice(0, end);

  return { negative, digits, exponent, zero: false };
}

function sameDecimal(left: DecimalParts, right: DecimalParts): boolean {
  if (left.zero || right.zero) {
    return left.zero === right.zero;
  }
  return (
    left.negative === right.negative &&
    left.digits === right.digits &&
    left.exponent === right.exponent
  );
}

/**
 * Classify one materialized JSON number token.
 *
 * Returns `null` when the token's exact decimal value equals the canonical
 * finite serialization of the value JavaScript produces for it and the value
 * is a safe integer when it is integral. Otherwise returns a fixed reason:
 * non-finite overflow, underflow to zero, negative zero, an unsafe integer or
 * a precision-changing round trip.
 */
export function checkNumberToken(token: string): NumberTokenProblem | null {
  const value = Number(token);
  if (!Number.isFinite(value)) {
    return 'overflow';
  }
  if (Object.is(value, -0)) {
    return 'negative-zero';
  }
  const tokenParts = normalizeDecimalToken(token);
  if (tokenParts === undefined) {
    return 'precision';
  }
  if (tokenParts.zero) {
    return null;
  }
  if (value === 0) {
    return 'underflow';
  }
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return 'unsafe-integer';
  }
  const canonicalParts = normalizeDecimalToken(JSON.stringify(value));
  if (canonicalParts === undefined || !sameDecimal(tokenParts, canonicalParts)) {
    return 'precision';
  }
  return null;
}

/**
 * Classify one already materialized finite number for re-serialization.
 *
 * JavaScript can only produce values that `JSON.stringify` round-trips
 * exactly, so the only removable representability failures are negative zero
 * (which serializes as `0`) and integral values outside the safe-integer
 * range.
 */
export function checkSerializableNumber(value: number): NumberTokenProblem | null {
  if (!Number.isFinite(value)) {
    return 'overflow';
  }
  if (Object.is(value, -0)) {
    return 'negative-zero';
  }
  if (Number.isInteger(value) && !Number.isSafeInteger(value)) {
    return 'unsafe-integer';
  }
  return null;
}
