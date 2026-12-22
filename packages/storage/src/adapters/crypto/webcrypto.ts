/**
 * WebCrypto AES-256-GCM adapter plus the PBKDF2-HMAC-SHA-256 KDF port.
 *
 * This is the Web/Node 24 composition. The adapter never reads platform
 * entropy itself: every nonce comes from the injected `RandomSource`. It also
 * never returns a key, and the 128-bit GCM tag is returned separately from the
 * ciphertext.
 *
 * Only the minimal WebCrypto surface used here is declared locally, so the
 * module typechecks under the neutral `ES2022` library without DOM types.
 */
import { RecordAuthenticationFailed, VaultUnavailable } from '../../errors.js';
import type {
  CryptoDecryptInput,
  CryptoEncryptInput,
  CryptoPort,
  EncryptedRecord,
  KdfDeriveInput,
  KdfPort,
} from '../../ports.js';
import { encodeUtf8 } from '../../vault/envelope.js';
import {
  AES_GCM_TAG_BYTES,
  assertAes256Key,
  assertNonce,
  assertTag,
  NonceTracker,
  type RandomSource,
} from './shared.js';

interface AesGcmParams {
  readonly name: 'AES-GCM';
  readonly iv: Uint8Array;
  readonly additionalData: Uint8Array;
  readonly tagLength: number;
}

interface Pbkdf2Params {
  readonly name: 'PBKDF2';
  readonly hash: 'SHA-256';
  readonly salt: Uint8Array;
  readonly iterations: number;
}

interface SubtleCryptoLike {
  importKey(
    format: 'raw',
    keyData: Uint8Array,
    algorithm: string | { readonly name: string },
    extractable: boolean,
    keyUsages: readonly string[],
  ): Promise<unknown>;
  encrypt(algorithm: AesGcmParams, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  decrypt(algorithm: AesGcmParams, key: unknown, data: Uint8Array): Promise<ArrayBuffer>;
  deriveBits(algorithm: Pbkdf2Params, baseKey: unknown, length: number): Promise<ArrayBuffer>;
}

function getSubtle(): SubtleCryptoLike {
  const crypto = (
    globalThis as {
      crypto?: { subtle?: SubtleCryptoLike };
    }
  ).crypto;
  if (crypto?.subtle === undefined) {
    throw new VaultUnavailable('crypto-unavailable');
  }
  return crypto.subtle;
}

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const joined = new Uint8Array(left.length + right.length);
  joined.set(left, 0);
  joined.set(right, left.length);
  return joined;
}

class WebCryptoAdapter implements CryptoPort {
  private readonly nonces: NonceTracker;
  private readonly random: RandomSource;

  constructor(random: RandomSource) {
    this.random = random;
    this.nonces = new NonceTracker(random);
  }

  randomBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new RangeError('The random byte length must be a non-negative integer.');
    }
    const bytes = this.random.randomBytes(length);
    if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
      throw new RangeError('The random source returned the wrong number of bytes.');
    }
    return bytes;
  }

  async encrypt(input: CryptoEncryptInput): Promise<EncryptedRecord> {
    assertAes256Key(input.key);
    const nonce = this.nonces.next(input.key);
    const subtle = getSubtle();
    const key = await subtle.importKey('raw', input.key, { name: 'AES-GCM' }, false, ['encrypt']);
    const sealed = new Uint8Array(
      await subtle.encrypt(
        {
          name: 'AES-GCM',
          iv: nonce,
          additionalData: input.aad,
          tagLength: AES_GCM_TAG_BYTES * 8,
        },
        key,
        input.plaintext,
      ),
    );
    if (sealed.length < AES_GCM_TAG_BYTES) {
      throw new RecordAuthenticationFailed();
    }
    return {
      nonce,
      ciphertext: sealed.slice(0, sealed.length - AES_GCM_TAG_BYTES),
      tag: sealed.slice(sealed.length - AES_GCM_TAG_BYTES),
    };
  }

  async decrypt(input: CryptoDecryptInput): Promise<Uint8Array> {
    assertAes256Key(input.key);
    assertNonce(input.nonce);
    assertTag(input.tag);
    const subtle = getSubtle();
    const sealed = concat(input.ciphertext, input.tag);
    try {
      const key = await subtle.importKey('raw', input.key, { name: 'AES-GCM' }, false, ['decrypt']);
      const plaintext = await subtle.decrypt(
        {
          name: 'AES-GCM',
          iv: input.nonce,
          additionalData: input.aad,
          tagLength: AES_GCM_TAG_BYTES * 8,
        },
        key,
        sealed,
      );
      return new Uint8Array(plaintext);
    } catch {
      throw new RecordAuthenticationFailed();
    }
  }
}

class WebCryptoKdf implements KdfPort {
  async deriveKey(input: KdfDeriveInput): Promise<Uint8Array> {
    if (!Number.isSafeInteger(input.iterations) || input.iterations < 1) {
      throw new RangeError('The PBKDF2 iteration count must be a positive integer.');
    }
    if (!(input.salt instanceof Uint8Array) || input.salt.length === 0) {
      throw new RangeError('The PBKDF2 salt must be a non-empty byte string.');
    }
    const subtle = getSubtle();
    const material = await subtle.importKey('raw', encodeUtf8(input.passphrase), 'PBKDF2', false, [
      'deriveBits',
    ]);
    const bits = await subtle.deriveBits(
      {
        name: 'PBKDF2',
        hash: 'SHA-256',
        salt: input.salt,
        iterations: input.iterations,
      },
      material,
      256,
    );
    return new Uint8Array(bits);
  }
}

/** AES-256-GCM over WebCrypto, drawing every nonce from `random`. */
export function createWebCryptoCryptoPort(random: RandomSource): CryptoPort {
  return new WebCryptoAdapter(random);
}

/** PBKDF2-HMAC-SHA-256 over WebCrypto (32-byte derived key). */
export function createWebCryptoKdfPort(): KdfPort {
  return new WebCryptoKdf();
}
