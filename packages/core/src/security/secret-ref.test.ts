import { describe, expect, it } from 'vitest';

import {
  SECRET_REF_MAX_LENGTH,
  SECRET_REF_MIN_LENGTH,
  formatDiagnostic,
  isSecretRef,
  parseSecretRef,
} from '@pi-mobile/core';

const VALID_MIN = `sref_${'a'.repeat(16)}`;
const VALID_MAX = `sref_${'z'.repeat(64)}`;

describe('SecretRef', () => {
  it('accepts the exact minimum and maximum bounded opaque IDs', () => {
    expect(VALID_MIN).toHaveLength(SECRET_REF_MIN_LENGTH);
    expect(VALID_MAX).toHaveLength(SECRET_REF_MAX_LENGTH);
    expect(isSecretRef(VALID_MIN)).toBe(true);
    expect(isSecretRef(VALID_MAX)).toBe(true);

    const parsed = parseSecretRef(VALID_MIN);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.value).toBe(VALID_MIN);
    }
  });

  it.each([
    ['too short', `sref_${'a'.repeat(15)}`, 'length'],
    ['too long', `sref_${'a'.repeat(65)}`, 'length'],
    ['missing prefix', `xref_${'a'.repeat(16)}`, 'prefix'],
    ['whitespace', `sref_${'a'.repeat(8)} ${'b'.repeat(7)}`, 'charset'],
    ['unicode', `sref_${'é'.repeat(16)}`, 'charset'],
    ['uri', 'https://user:password@example.com/v1', 'prefix'],
    ['bearer credential', `Bearer ${'a'.repeat(24)}`, 'prefix'],
    ['raw credential', 'sk-live-abcdefghijklmnopqrstuvwxyz', 'prefix'],
  ])('refuses a %s value without echoing it', (_label, value, detail) => {
    expect(isSecretRef(value)).toBe(false);
    const parsed = parseSecretRef(value);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    expect(parsed.error.code).toBe('InvalidSecretRef');
    expect(parsed.error.ruleId).toBe('secret-ref.invalid');
    expect(parsed.error.detail).toBe(detail);
    expect(formatDiagnostic(parsed.error)).not.toContain(value);
  });

  it('refuses extensible records and other non-strings', () => {
    for (const value of [{ id: VALID_MIN }, [VALID_MIN], 42, null, undefined]) {
      expect(isSecretRef(value)).toBe(false);
      const parsed = parseSecretRef(value);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.detail).toBe('not-a-string');
      }
    }
  });

  it('accepts every documented body character and no others', () => {
    const mixed = `sref_${'A1_-'.repeat(4)}`;
    expect(mixed).toHaveLength(SECRET_REF_MIN_LENGTH);
    expect(isSecretRef(mixed)).toBe(true);

    for (const body of [
      `sref_${'a'.repeat(15)}!`,
      `sref_${'a'.repeat(15)} `,
      `sref_${'a'.repeat(15)}.`,
      `sref_${'a'.repeat(15)}/`,
      `sref_${'a'.repeat(15)}\n`,
    ]) {
      expect(isSecretRef(body)).toBe(false);
      const parsed = parseSecretRef(body);
      expect(parsed.ok).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.detail).toBe('charset');
      }
    }
  });

  it('never coerces a non-string candidate through user hooks', () => {
    let calls = 0;
    const candidate = {
      toString() {
        calls += 1;
        return VALID_MIN;
      },
      valueOf() {
        calls += 1;
        return VALID_MIN;
      },
      [Symbol.toPrimitive]() {
        calls += 1;
        return VALID_MIN;
      },
    };

    expect(isSecretRef(candidate)).toBe(false);
    const parsed = parseSecretRef(candidate);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) {
      expect(parsed.error.code).toBe('InvalidSecretRef');
      expect(parsed.error.detail).toBe('not-a-string');
    }
    const wrapper = Object(VALID_MIN) as unknown;
    expect(isSecretRef(wrapper)).toBe(false);
    expect(calls).toBe(0);
  });

  it('keeps the caller path and never echoes the rejected value', () => {
    const unsafe = `sref_${'a'.repeat(15)}!`;
    const parsed = parseSecretRef(unsafe, ['providers', 1, 'apiKey']);
    expect(parsed.ok).toBe(false);
    if (parsed.ok) {
      return;
    }
    expect(parsed.error.path).toEqual(['providers', 1, 'apiKey']);
    expect(formatDiagnostic(parsed.error)).toBe(
      'secret-ref.invalid at /providers/1/apiKey (charset)',
    );
    expect(formatDiagnostic(parsed.error)).not.toContain(unsafe);

    const accepted = parseSecretRef(VALID_MIN, ['providers', 1, 'apiKey']);
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(accepted.value).toBe(VALID_MIN);
    }
  });
});
