import { describe, expect, it } from 'vitest';

import { checkNumberToken, checkSerializableNumber, normalizeDecimalToken } from './decimal.js';

function parts(token: string) {
  const value = normalizeDecimalToken(token);
  if (value === undefined) {
    throw new Error(`expected a normalized decimal for ${token}`);
  }
  return value;
}

describe('normalizeDecimalToken', () => {
  it('treats equivalent decimal spellings as the same coefficient/exponent', () => {
    const expected = { negative: false, digits: '1', exponent: 0, zero: false };
    expect(parts('1')).toEqual(expected);
    expect(parts('1.0')).toEqual(expected);
    expect(parts('1.000e0')).toEqual(expected);
    expect(parts('0.1e1')).toEqual(expected);
    expect(parts('10e-1')).toEqual(expected);
    expect(parts('100e-2')).toEqual(expected);
  });

  it('normalizes leading and trailing coefficient zeros without expanding', () => {
    expect(parts('0.0012')).toEqual({
      negative: false,
      digits: '12',
      exponent: -4,
      zero: false,
    });
    expect(parts('1.20')).toEqual({
      negative: false,
      digits: '12',
      exponent: -1,
      zero: false,
    });
    expect(parts('-2.5e3')).toEqual({
      negative: true,
      digits: '25',
      exponent: 2,
      zero: false,
    });
    expect(parts('0.000')).toEqual({ negative: false, digits: '', exponent: 0, zero: true });
  });

  it('clamps huge exponents instead of materializing them', () => {
    expect(parts('1e999999999999').exponent).toBe(100_000);
    expect(parts('1e-999999999999').exponent).toBe(-100_000);
  });
});

describe('checkNumberToken', () => {
  it('accepts exactly representable materialized values', () => {
    for (const token of [
      '0',
      '42',
      '-42',
      '0.0012',
      '0.1',
      '0.30000000000000004',
      '1E+2',
      '1e-7',
      '9007199254740991',
      '1.0',
    ]) {
      expect(checkNumberToken(token), token).toBeNull();
    }
  });

  it('refuses overflow, underflow, negative zero and unsafe integers', () => {
    expect(checkNumberToken('1e400')).toBe('overflow');
    expect(checkNumberToken('-1e400')).toBe('overflow');
    expect(checkNumberToken('1e-400')).toBe('underflow');
    expect(checkNumberToken('-1e-400')).toBe('negative-zero');
    expect(checkNumberToken('-0')).toBe('negative-zero');
    expect(checkNumberToken('-0.0')).toBe('negative-zero');
    expect(checkNumberToken('9007199254740992')).toBe('unsafe-integer');
    expect(checkNumberToken('9007199254740993')).toBe('unsafe-integer');
    expect(checkNumberToken('1e21')).toBe('unsafe-integer');
  });

  it('refuses value-changing precision round trips', () => {
    expect(checkNumberToken('0.1000000000000000055511151231257827')).toBe('precision');
    expect(checkNumberToken('9007199254740993.5')).toBe('unsafe-integer');
  });
});

describe('checkSerializableNumber', () => {
  it('accepts finite safe values and refuses negative zero / unsafe integers', () => {
    expect(checkSerializableNumber(0)).toBeNull();
    expect(checkSerializableNumber(1.5)).toBeNull();
    expect(checkSerializableNumber(Number.MAX_SAFE_INTEGER)).toBeNull();
    expect(checkSerializableNumber(-0)).toBe('negative-zero');
    expect(checkSerializableNumber(2 ** 53)).toBe('unsafe-integer');
    expect(checkSerializableNumber(1e21)).toBe('unsafe-integer');
    expect(checkSerializableNumber(Number.POSITIVE_INFINITY)).toBe('overflow');
  });
});
