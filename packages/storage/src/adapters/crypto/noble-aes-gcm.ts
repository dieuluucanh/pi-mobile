/**
 * Pure-JS AES-256-GCM adapter over `@noble/ciphers`.
 *
 * This adapter implements `CryptoPort` only: noble provides no password-based
 * KDF, so native compositions refuse the passphrase key source instead of
 * falling back to a weaker derivation. Every nonce is drawn from the injected
 * `RandomSource`, the 128-bit tag is returned separately from the ciphertext,
 * and no key is ever returned.
 */
import { gcm } from '@noble/ciphers/aes.js';

import { RecordAuthenticationFailed } from '../../errors.js';
import type {
  CryptoDecryptInput,
  CryptoEncryptInput,
  CryptoPort,
  EncryptedRecord,
} from '../../ports.js';
import {
  AES_GCM_TAG_BYTES,
  assertAes256Key,
  assertNonce,
  assertTag,
  NonceTracker,
  type RandomSource,
} from './shared.js';

function concat(left: Uint8Array, right: Uint8Array): Uint8Array {
  const joined = new Uint8Array(left.length + right.length);
  joined.set(left, 0);
  joined.set(right, left.length);
  return joined;
}

class NobleAesGcmAdapter implements CryptoPort {
  private readonly random: RandomSource;
  private readonly nonces: NonceTracker;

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
    const sealed = gcm(input.key, nonce, input.aad).encrypt(input.plaintext);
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
    try {
      return gcm(input.key, input.nonce, input.aad).decrypt(concat(input.ciphertext, input.tag));
    } catch {
      throw new RecordAuthenticationFailed();
    }
  }
}

/** AES-256-GCM over noble, drawing every nonce from `random`. */
export function createNobleAesGcmCryptoPort(random: RandomSource): CryptoPort {
  return new NobleAesGcmAdapter(random);
}
