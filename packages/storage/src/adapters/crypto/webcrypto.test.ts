import { describe, expect, it } from 'vitest';

import type { RandomSource } from './shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from './webcrypto.js';

/** Returns fixed bytes, cycling through the supplied values. */
class FixedRandom implements RandomSource {
  private index = 0;
  private readonly values: Uint8Array[];

  constructor(...values: Uint8Array[]) {
    this.values = values;
  }

  randomBytes(length: number): Uint8Array {
    const value = this.values[this.index % this.values.length]!;
    this.index += 1;
    return value.slice(0, length);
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

describe('WebCrypto AES-256-GCM adapter', () => {
  it('matches the known-answer vector with the deterministic nonce', async () => {
    const port = createWebCryptoCryptoPort(new FixedRandom(NONCE));
    const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    expect(hex(sealed.nonce)).toBe(hex(NONCE));
    expect(hex(sealed.ciphertext)).toBe(hex(CIPHERTEXT));
    expect(hex(sealed.tag)).toBe(hex(TAG));
  });

  it('decrypts the known-answer vector', async () => {
    const port = createWebCryptoCryptoPort(new FixedRandom(NONCE));
    const plaintext = await port.decrypt({
      key: KEY,
      nonce: NONCE,
      ciphertext: CIPHERTEXT,
      tag: TAG,
      aad: AAD,
    });
    expect(hex(plaintext)).toBe(hex(PLAINTEXT));
  });

  it('takes entropy only from the injected random source', async () => {
    const random = new FixedRandom(NONCE);
    const port = createWebCryptoCryptoPort(random);
    const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    expect(hex(sealed.nonce)).toBe(hex(NONCE));
  });

  it('refuses a short key, nonce or tag', async () => {
    const port = createWebCryptoCryptoPort(new FixedRandom(NONCE));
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
    await expect(
      port.decrypt({
        key: KEY,
        nonce: NONCE,
        ciphertext: CIPHERTEXT,
        tag: TAG.slice(0, 8),
        aad: AAD,
      }),
    ).rejects.toThrow(RangeError);
  });
});

describe('WebCrypto PBKDF2-HMAC-SHA-256 KDF', () => {
  const kdf = createWebCryptoKdfPort();
  // Published PBKDF2-HMAC-SHA-256 vectors (password "password", salt "salt").
  const cases = [
    {
      iterations: 1,
      expected: '120fb6cffcf8b32c43e7225256c4f837a86548c92ccc35480805987cb70be17b',
    },
    {
      iterations: 2,
      expected: 'ae4d0c95af6b46d32d0adff928f06dd02a303f8ef3c251dfd6e2d85a95474c43',
    },
    {
      iterations: 4096,
      expected: 'c5e478d59288c841aa530db6845c4c8d962893a001ce4e11a4963873aa98134a',
    },
  ];

  for (const { iterations, expected } of cases) {
    it(`matches the known-answer vector at ${String(iterations)} iterations`, async () => {
      const derived = await kdf.deriveKey({
        passphrase: 'password',
        salt: Uint8Array.from(Buffer.from('salt', 'utf8')),
        iterations,
      });
      expect(hex(derived)).toBe(expected);
      expect(derived.length).toBe(32);
    });
  }

  it('refuses a non-positive iteration count and an empty salt', async () => {
    await expect(
      kdf.deriveKey({ passphrase: 'password', salt: bytes('00'), iterations: 0 }),
    ).rejects.toThrow(RangeError);
    await expect(
      kdf.deriveKey({ passphrase: 'password', salt: new Uint8Array(), iterations: 1 }),
    ).rejects.toThrow(RangeError);
  });
});
