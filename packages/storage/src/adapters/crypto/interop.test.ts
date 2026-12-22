import { describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from './aad.js';
import { createNobleAesGcmCryptoPort } from './noble-aes-gcm.js';
import type { RandomSource } from './shared.js';
import { createWebCryptoCryptoPort } from './webcrypto.js';

/** A deterministic stream: each call returns a distinct counter nonce. */
class CounterRandom implements RandomSource {
  calls = 0;

  randomBytes(length: number): Uint8Array {
    this.calls += 1;
    const bytes = new Uint8Array(length);
    let value = this.calls;
    for (let index = length - 1; index >= 0; index -= 1) {
      bytes[index] = value & 0xff;
      value = Math.floor(value / 256);
    }
    return bytes;
  }
}

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

const KEY = Uint8Array.from({ length: 32 }, (_, index) => index + 1);
const PLAINTEXT = Uint8Array.from({ length: 40 }, (_, index) => (index * 7) % 256);
const AAD = encodeAad({ domain: AAD_DOMAIN, kind: 'workspace', id: 'ws-1', revision: 1 });
const OTHER_AAD = encodeAad({ domain: AAD_DOMAIN, kind: 'workspace', id: 'ws-1', revision: 2 });

function flip(bytes: Uint8Array, index: number): Uint8Array {
  const copy = bytes.slice();
  copy[index] = copy[index]! ^ 0x01;
  return copy;
}

describe('crypto adapter interop', () => {
  it('WebCrypto-encrypt -> noble-decrypt succeeds', async () => {
    const web = createWebCryptoCryptoPort(new CounterRandom());
    const noble = createNobleAesGcmCryptoPort(new CounterRandom());
    const sealed = await web.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    const opened = await noble.decrypt({ key: KEY, ...sealed, aad: AAD });
    expect(hex(opened)).toBe(hex(PLAINTEXT));
  });

  it('noble-encrypt -> WebCrypto-decrypt succeeds', async () => {
    const web = createWebCryptoCryptoPort(new CounterRandom());
    const noble = createNobleAesGcmCryptoPort(new CounterRandom());
    const sealed = await noble.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    const opened = await web.decrypt({ key: KEY, ...sealed, aad: AAD });
    expect(hex(opened)).toBe(hex(PLAINTEXT));
  });

  it('produces a unique nonce for every repeated encryption', async () => {
    for (const port of [
      createWebCryptoCryptoPort(new CounterRandom()),
      createNobleAesGcmCryptoPort(new CounterRandom()),
    ]) {
      const seen = new Set<string>();
      for (let index = 0; index < 64; index += 1) {
        const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
        expect(sealed.nonce.length).toBe(12);
        expect(sealed.tag.length).toBe(16);
        seen.add(hex(sealed.nonce));
      }
      expect(seen.size).toBe(64);
    }
  });

  it('refuses swapped AAD, ciphertext or tag', async () => {
    for (const port of [
      createWebCryptoCryptoPort(new CounterRandom()),
      createNobleAesGcmCryptoPort(new CounterRandom()),
    ]) {
      const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });

      await expect(port.decrypt({ key: KEY, ...sealed, aad: OTHER_AAD })).rejects.toThrow();

      await expect(
        port.decrypt({
          key: KEY,
          nonce: sealed.nonce,
          ciphertext: flip(sealed.ciphertext, 0),
          tag: sealed.tag,
          aad: AAD,
        }),
      ).rejects.toThrow();

      await expect(
        port.decrypt({
          key: KEY,
          nonce: sealed.nonce,
          ciphertext: sealed.ciphertext,
          tag: flip(sealed.tag, 0),
          aad: AAD,
        }),
      ).rejects.toThrow();

      await expect(
        port.decrypt({
          key: KEY,
          nonce: flip(sealed.nonce, 0),
          ciphertext: sealed.ciphertext,
          tag: sealed.tag,
          aad: AAD,
        }),
      ).rejects.toThrow();
    }
  });

  it('takes random bytes only from the injected port', async () => {
    for (const port of [
      createWebCryptoCryptoPort(new CounterRandom()),
      createNobleAesGcmCryptoPort(new CounterRandom()),
    ]) {
      expect(port.randomBytes(5)).toEqual(new Uint8Array([0, 0, 0, 0, 1]));
    }

    const random = new CounterRandom();
    const port = createNobleAesGcmCryptoPort(random);
    const sealed = await port.encrypt({ key: KEY, plaintext: PLAINTEXT, aad: AAD });
    expect(random.calls).toBe(1);
    expect(hex(sealed.nonce)).toBe('000000000000000000000001');
  });
});
