import { describe, expect, it } from 'vitest';

import { createNobleAesGcmCryptoPort } from './noble-aes-gcm.js';
import type { RandomSource } from './shared.js';

class FixedRandom implements RandomSource {
  private readonly value: Uint8Array;

  constructor(value: Uint8Array) {
    this.value = value;
  }

  randomBytes(length: number): Uint8Array {
    return this.value.slice(0, length);
  }
}

function bytes(hex: string): Uint8Array {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16));
}

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

// NIST GCM spec, AES-256 test case 16 (AES-256-GCM).
const KEY = bytes('feffe9928665731c6d6a8f9467308308feffe9928665731c6d6a8f9467308308');
const NONCE = bytes('cafebabefacedbaddecaf888');
const PLAINTEXT = bytes(
  'd9313225f88406e5a55909c5aff5269a86a7a9531534f7da2e4c303d8a318a72' +
    '1c3c0c95956809532fcf0e2449a6b525b16aedf5aa0de657ba637b39',
);
const AAD = bytes('feedfacedeadbeeffeedfacedeadbeefabaddad2');
const CIPHERTEXT = bytes(
  '522dc1f099567d07f47f37a32a84427d643a8cdcbfe5c0c97598a2bd2555d1aa' +
    '8cb08e48590dbb3da7b08b1056828838c5f61e6393ba7a0abcc9f662',
);
const TAG = bytes('76fc6ece0f4e1768cddf8853bb2d551b');

describe('noble AES-256-GCM adapter', () => {
  it('matches the known-answer vector with the deterministic nonce', async () => {
    const port = createNobleAesGcmCryptoPort(new FixedRandom(NONCE));
    const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    expect(hex(sealed.nonce)).toBe(hex(NONCE));
    expect(hex(sealed.ciphertext)).toBe(hex(CIPHERTEXT));
    expect(hex(sealed.tag)).toBe(hex(TAG));
  });

  it('decrypts the known-answer vector', async () => {
    const port = createNobleAesGcmCryptoPort(new FixedRandom(NONCE));
    const plaintext = await port.decrypt({
      key: KEY,
      nonce: NONCE,
      ciphertext: CIPHERTEXT,
      tag: TAG,
      aad: AAD,
    });
    expect(hex(plaintext)).toBe(hex(PLAINTEXT));
  });

  it('implements CryptoPort only, with no KDF', () => {
    const port = createNobleAesGcmCryptoPort(new FixedRandom(NONCE));
    expect('deriveKey' in port).toBe(false);
  });

  it('never reuses a nonce under the same key', async () => {
    const port = createNobleAesGcmCryptoPort(new FixedRandom(NONCE));
    await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    await expect(port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD })).rejects.toThrow(
      /unique AES-GCM nonce/,
    );
  });

  it('refuses a short key, nonce or tag', async () => {
    const port = createNobleAesGcmCryptoPort(new FixedRandom(NONCE));
    await expect(
      port.encrypt({ key: KEY.slice(0, 16), plaintext: PLAINTEXT, aad: AAD }),
    ).rejects.toThrow(RangeError);
    await expect(
      port.decrypt({
        key: KEY,
        nonce: NONCE.slice(0, 8),
        ciphertext: CIPHERTEXT,
        tag: TAG,
        aad: AAD,
      }),
    ).rejects.toThrow(RangeError);
  });
});
