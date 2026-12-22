/**
 * The native random port: `expo-crypto`'s native byte generator.
 *
 * This is the only place the mobile composition reads platform entropy. It
 * exposes the small `RandomSource` port the crypto adapters consume, so tests
 * can inject a deterministic fake instead.
 */
import { getRandomBytes } from 'expo-crypto';

import type { RandomSource } from './shared.js';

/** `expo-crypto` accepts 0..1024 bytes per call. */
export const EXPO_RANDOM_MAX_BYTES = 1024 as const;

class ExpoRandomSource implements RandomSource {
  randomBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0 || length > EXPO_RANDOM_MAX_BYTES) {
      throw new RangeError('The random byte length must be an integer from 0 to 1024.');
    }
    return getRandomBytes(length);
  }
}

/** The native random port backed by `expo-crypto`. */
export function createExpoRandomSource(): RandomSource {
  return new ExpoRandomSource();
}
