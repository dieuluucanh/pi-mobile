/**
 * In-memory `SecureKeyStore` fakes for tests.
 *
 * A real mobile key survives an app process restart because it lives in the
 * platform keychain. `createDurableMemoryKeyStore()` models that: `restart()`
 * returns a fresh store instance over the same backing bytes. The losing fake
 * models a key that is gone after a restart (uninstall, backup restore without
 * the keystore, keychain invalidation), so callers can prove they fail closed.
 *
 * Values are copied on the way in and out, so a caller cannot mutate the
 * backing store by accident.
 */
import type { SecureKeyStore } from '../ports.js';

export interface RestartableKeyStore extends SecureKeyStore {
  /** The live backing map, for inspection and deliberate loss in a test. */
  readonly keys: Map<string, Uint8Array>;
  /** Simulate a process restart: a new store instance over the same backing. */
  restart(): RestartableKeyStore;
}

class MemoryKeyStore implements RestartableKeyStore {
  readonly keys: Map<string, Uint8Array>;
  private readonly loseOnRestart: boolean;

  constructor(keys: Map<string, Uint8Array>, loseOnRestart: boolean) {
    this.keys = keys;
    this.loseOnRestart = loseOnRestart;
  }

  async get(keyId: string): Promise<Uint8Array | null> {
    const value = this.keys.get(keyId);
    return value === undefined ? null : new Uint8Array(value);
  }

  async set(keyId: string, key: Uint8Array): Promise<void> {
    this.keys.set(keyId, new Uint8Array(key));
  }

  async delete(keyId: string): Promise<void> {
    const value = this.keys.get(keyId);
    value?.fill(0);
    this.keys.delete(keyId);
  }

  restart(): RestartableKeyStore {
    if (this.loseOnRestart) {
      for (const value of this.keys.values()) {
        value.fill(0);
      }
      this.keys.clear();
    }
    return new MemoryKeyStore(this.keys, this.loseOnRestart);
  }
}

/** A key store whose key survives a simulated process restart. */
export function createDurableMemoryKeyStore(): RestartableKeyStore {
  return new MemoryKeyStore(new Map(), false);
}

/** A key store whose key is lost on a simulated process restart. */
export function createLosingMemoryKeyStore(): RestartableKeyStore {
  return new MemoryKeyStore(new Map(), true);
}
