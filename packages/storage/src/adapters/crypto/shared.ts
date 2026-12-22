/**
 * Shared primitives for the AES-256-GCM crypto adapters.
 *
 * A `RandomSource` is the only entropy input: adapters never reach for a
 * platform RNG themselves. `NonceTracker` draws a fresh 96-bit nonce and
 * remembers which nonces were already used under each key, so one adapter
 * instance can never encrypt twice with the same (key, nonce) pair.
 */

/** The injected entropy port. Tests supply a deterministic fake. */
export interface RandomSource {
  randomBytes(length: number): Uint8Array;
}

/** AES-256 key size in bytes. */
export const AES_KEY_BYTES = 32 as const;

/** GCM nonce size in bytes (96 bits). */
export const AES_GCM_NONCE_BYTES = 12 as const;

/** GCM authentication tag size in bytes (128 bits). */
export const AES_GCM_TAG_BYTES = 16 as const;

/** How many times a colliding nonce is redrawn before refusing. */
const NONCE_ATTEMPTS = 16;

export function toHex(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += byte.toString(16).padStart(2, '0');
  }
  return text;
}

function assertExactLength(bytes: Uint8Array, expected: number, name: string): void {
  if (!(bytes instanceof Uint8Array) || bytes.length !== expected) {
    throw new RangeError(`The ${name} must be exactly ${String(expected)} bytes.`);
  }
}

/** Validate an AES-256 key without echoing any key material. */
export function assertAes256Key(key: Uint8Array): void {
  assertExactLength(key, AES_KEY_BYTES, 'AES-256 key');
}

/** Validate a 96-bit GCM nonce. */
export function assertNonce(nonce: Uint8Array): void {
  assertExactLength(nonce, AES_GCM_NONCE_BYTES, 'AES-GCM nonce');
}

/** Validate a 128-bit GCM tag. */
export function assertTag(tag: Uint8Array): void {
  assertExactLength(tag, AES_GCM_TAG_BYTES, 'AES-GCM tag');
}

/** Read exactly `length` bytes from the injected random source. */
export function randomBytes(random: RandomSource, length: number): Uint8Array {
  if (!Number.isSafeInteger(length) || length < 0) {
    throw new RangeError('The random byte length must be a non-negative integer.');
  }
  const bytes = random.randomBytes(length);
  if (!(bytes instanceof Uint8Array) || bytes.length !== length) {
    throw new RangeError('The random source returned the wrong number of bytes.');
  }
  return bytes;
}

/**
 * Draw fresh 96-bit nonces and refuse to repeat one under the same key.
 *
 * Nonce identifiers are tracked per key for the lifetime of the tracker. A
 * source that keeps returning an already-used nonce is refused instead of
 * silently reusing it.
 */
export class NonceTracker {
  private readonly random: RandomSource;
  private readonly used = new Map<string, Set<string>>();

  constructor(random: RandomSource) {
    this.random = random;
  }

  next(key: Uint8Array): Uint8Array {
    assertAes256Key(key);
    const keyId = toHex(key);
    let used = this.used.get(keyId);
    if (used === undefined) {
      used = new Set<string>();
      this.used.set(keyId, used);
    }
    for (let attempt = 0; attempt < NONCE_ATTEMPTS; attempt += 1) {
      const nonce = randomBytes(this.random, AES_GCM_NONCE_BYTES);
      const nonceId = toHex(nonce);
      if (!used.has(nonceId)) {
        used.add(nonceId);
        return nonce;
      }
    }
    throw new Error('Could not draw a unique AES-GCM nonce.');
  }
}
