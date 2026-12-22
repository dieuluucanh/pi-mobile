import { describe, expect, it } from 'vitest';

import { decodeBase64Url, encodeBase64Url } from './base64url.js';

function bytes(values: readonly number[]): Uint8Array {
  return Uint8Array.from(values);
}

function ascii(text: string): Uint8Array {
  return Uint8Array.from(text, (character) => character.charCodeAt(0));
}

describe('base64url', () => {
  it('matches the RFC 4648 unpadded vectors', () => {
    const vectors: readonly (readonly [string, string])[] = [
      ['', ''],
      ['f', 'Zg'],
      ['fo', 'Zm8'],
      ['foo', 'Zm9v'],
      ['foob', 'Zm9vYg'],
      ['fooba', 'Zm9vYmE'],
      ['foobar', 'Zm9vYmFy'],
    ];
    for (const [plain, encoded] of vectors) {
      expect(encodeBase64Url(ascii(plain))).toBe(encoded);
      expect([...decodeBase64Url(encoded)]).toEqual([...ascii(plain)]);
    }
  });

  it('round-trips arbitrary bytes at every remainder length', () => {
    const all = Uint8Array.from({ length: 256 }, (_, index) => index);
    for (let length = 0; length <= all.length; length += 1) {
      const input = all.slice(0, length);
      const encoded = encodeBase64Url(input);
      expect(encoded).not.toContain('=');
      expect([...decodeBase64Url(encoded)]).toEqual([...input]);
    }
  });

  it('round-trips deterministic pseudo-random bytes', () => {
    let state = 0x12345678;
    const next = (): number => {
      state ^= state << 13;
      state >>>= 0;
      state ^= state >>> 17;
      state ^= state << 5;
      state >>>= 0;
      return state & 0xff;
    };
    for (let run = 0; run < 20; run += 1) {
      const input = Uint8Array.from({ length: run * 7 + 1 }, next);
      expect([...decodeBase64Url(encodeBase64Url(input))]).toEqual([...input]);
    }
  });

  it('uses only the URL-safe alphabet', () => {
    const encoded = encodeBase64Url(bytes([0xfb, 0xff, 0xbf]));
    expect(encoded).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(encoded).not.toMatch(/[+/=]/);
  });

  it('refuses malformed input instead of coercing it', () => {
    const malformed = [
      'Zg==', // padding is never emitted or accepted
      'Zg=', // partial padding
      'Zm9v+', // standard-base64 character
      'Zm9v/', // standard-base64 character
      'Zm9v ', // whitespace
      ' Zm9v', // whitespace
      'Zm9v\n', // newline
      'Z', // length 1 mod 4 can never decode
      'Zh', // non-canonical trailing bits (same byte as Zg)
      'Zm9', // non-canonical trailing bits (same bytes as Zm8)
      'é', // outside ASCII
    ];
    for (const input of malformed) {
      expect(() => decodeBase64Url(input), input).toThrow(TypeError);
    }
  });

  it('accepts canonical encodings and rejects only the non-canonical variant', () => {
    expect([...decodeBase64Url('Zg')]).toEqual([0x66]);
    expect(() => decodeBase64Url('Zh')).toThrow(TypeError);
    expect([...decodeBase64Url('Zm8')]).toEqual([0x66, 0x6f]);
    expect(() => decodeBase64Url('Zm9')).toThrow(TypeError);
  });
});
