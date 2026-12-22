import { describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from './aad.js';

function hex(bytes: Uint8Array): string {
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

describe('encodeAad', () => {
  it('encodes the canonical length-prefixed field sequence', () => {
    const encoded = encodeAad({
      domain: AAD_DOMAIN,
      kind: 'workspace',
      id: 'ws-1',
      revision: 7,
    });
    expect(hex(encoded)).toBe(
      '00000009' +
        '70692d6d6f62696c65' +
        '00000009' +
        '776f726b7370616365' +
        '00000004' +
        '77732d31' +
        '00000001' +
        '37',
    );
  });

  it('uses 4-byte big-endian lengths so field boundaries are unambiguous', () => {
    const split = encodeAad({ domain: AAD_DOMAIN, kind: 'ab', id: 'c', revision: 1 });
    const merged = encodeAad({ domain: AAD_DOMAIN, kind: 'a', id: 'bc', revision: 1 });
    expect(hex(split)).not.toBe(hex(merged));
  });

  it('binds kind, id and revision independently', () => {
    const base = encodeAad({ domain: AAD_DOMAIN, kind: 'session', id: 's1', revision: 1 });
    const variants = [
      encodeAad({ domain: AAD_DOMAIN, kind: 'memory', id: 's1', revision: 1 }),
      encodeAad({ domain: AAD_DOMAIN, kind: 'session', id: 's2', revision: 1 }),
      encodeAad({ domain: AAD_DOMAIN, kind: 'session', id: 's1', revision: 2 }),
    ];
    for (const variant of variants) {
      expect(hex(variant)).not.toBe(hex(base));
    }
  });

  it('encodes multi-byte UTF-8 by byte length, not code units', () => {
    const encoded = encodeAad({ domain: AAD_DOMAIN, kind: 'wörk', id: 'é', revision: 1 });
    // "wörk" is 5 UTF-8 bytes (ö is 2), "é" is 2.
    expect(hex(encoded).startsWith('00000009' + '70692d6d6f62696c65' + '00000005')).toBe(true);
  });

  it('refuses another domain and an invalid revision', () => {
    expect(() =>
      encodeAad({ domain: 'other' as typeof AAD_DOMAIN, kind: 'k', id: 'i', revision: 1 }),
    ).toThrow(RangeError);
    expect(() => encodeAad({ domain: AAD_DOMAIN, kind: 'k', id: 'i', revision: -1 })).toThrow(
      RangeError,
    );
    expect(() => encodeAad({ domain: AAD_DOMAIN, kind: 'k', id: 'i', revision: 1.5 })).toThrow(
      RangeError,
    );
  });
});
