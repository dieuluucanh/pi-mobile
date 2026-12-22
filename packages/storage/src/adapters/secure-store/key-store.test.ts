import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  values: new Map<string, string>(),
  getItemAsync: vi.fn(),
  setItemAsync: vi.fn(),
  deleteItemAsync: vi.fn(),
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: 42,
}));

vi.mock('expo-secure-store', () => ({
  WHEN_UNLOCKED_THIS_DEVICE_ONLY: mocks.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
  getItemAsync: mocks.getItemAsync,
  setItemAsync: mocks.setItemAsync,
  deleteItemAsync: mocks.deleteItemAsync,
}));

import * as SecureStore from 'expo-secure-store';

import { VaultCorrupted, VaultUnavailable } from '../../errors.js';
import {
  createDurableMemoryKeyStore,
  createLosingMemoryKeyStore,
} from '../../test-support/keys.js';
import { createVault, VAULT_RESET_CONFIRMATION, type VaultPersistence } from '../../vault/vault.js';
import { encodeBase64Url } from '../../vault/base64url.js';
import type { RandomSource } from '../crypto/shared.js';
import { createWebCryptoCryptoPort } from '../crypto/webcrypto.js';
import {
  SECURE_STORE_KEYCHAIN_ACCESSIBLE,
  SECURE_STORE_MAX_VALUE_BYTES,
  SECURE_STORE_OPTIONS,
  SECURE_STORE_PLUGIN_CONFIG,
  createExpoSecureKeyStore,
} from './expo-secure-store.js';

const HANDLE = 'pi-mobile.vault.v1';

/** A deterministic random source: unique nonces, no platform RNG. */
class CountingRandom implements RandomSource {
  private counter = 0;

  randomBytes(length: number): Uint8Array {
    const output = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) {
      output[index] = this.counter & 0xff;
      this.counter = (this.counter + 1) >>> 0;
    }
    return output;
  }
}

class MemoryPersistence implements VaultPersistence {
  envelope: string | undefined;

  async readEnvelope(): Promise<string | undefined> {
    return this.envelope;
  }

  async writeEnvelope(envelope: string): Promise<void> {
    this.envelope = envelope;
  }

  async clear(): Promise<void> {
    this.envelope = undefined;
  }
}

function keyOf(fill: number): Uint8Array {
  return Uint8Array.from({ length: 32 }, (_, index) => (fill + index) & 0xff);
}

function hex(bytes: Uint8Array): string {
  return [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

/** Every field an error can expose, so a leak test cannot miss one. */
function surfacesOf(error: unknown): string {
  const value = error as Error;
  return [value.message, value.name, value.stack ?? '', JSON.stringify(error)].join('\n');
}

function setupVault(
  keyStore: ReturnType<typeof createDurableMemoryKeyStore> = createDurableMemoryKeyStore(),
): {
  persistence: MemoryPersistence;
  keyStore: ReturnType<typeof createDurableMemoryKeyStore>;
  vault: ReturnType<typeof createVault>;
} {
  const persistence = new MemoryPersistence();
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CountingRandom()),
    keyStore,
    persistence,
  });
  return { persistence, keyStore, vault };
}

beforeEach(() => {
  mocks.values.clear();
  mocks.getItemAsync.mockReset();
  mocks.setItemAsync.mockReset();
  mocks.deleteItemAsync.mockReset();
  mocks.getItemAsync.mockImplementation(async (key: string) => mocks.values.get(key) ?? null);
  mocks.setItemAsync.mockImplementation(async (key: string, value: string) => {
    mocks.values.set(key, value);
  });
  mocks.deleteItemAsync.mockImplementation(async (key: string) => {
    mocks.values.delete(key);
  });
});

// ---------------------------------------------------------------------------
// Durability configuration
// ---------------------------------------------------------------------------

describe('durability configuration', () => {
  it('pins iOS keychain accessibility to this device only', () => {
    expect(SECURE_STORE_KEYCHAIN_ACCESSIBLE).toBe(SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY);
    expect(SECURE_STORE_OPTIONS).toEqual({
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
  });

  it('excludes the key from Android backup through the config plugin', () => {
    expect(SECURE_STORE_PLUGIN_CONFIG).toEqual({ configureAndroidBackup: true });
  });
});

// ---------------------------------------------------------------------------
// expo-secure-store adapter
// ---------------------------------------------------------------------------

describe('expo-secure-store key adapter', () => {
  it('stores, reads and deletes the key with the durability options', async () => {
    const store = createExpoSecureKeyStore();
    const key = keyOf(7);

    await store.set(HANDLE, key);
    expect(mocks.values.get(HANDLE)).toBe(encodeBase64Url(key));
    expect(await store.get(HANDLE)).toEqual(key);
    await store.delete(HANDLE);
    expect(await store.get(HANDLE)).toBeNull();

    expect(mocks.setItemAsync).toHaveBeenCalledWith(
      HANDLE,
      encodeBase64Url(key),
      SECURE_STORE_OPTIONS,
    );
    expect(mocks.getItemAsync).toHaveBeenCalledWith(HANDLE, SECURE_STORE_OPTIONS);
    expect(mocks.deleteItemAsync).toHaveBeenCalledWith(HANDLE, SECURE_STORE_OPTIONS);
  });

  it('never logs the key', async () => {
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((method) =>
      vi.spyOn(console, method).mockImplementation(() => undefined),
    );
    try {
      const store = createExpoSecureKeyStore();
      const key = keyOf(3);
      await store.set(HANDLE, key);
      await store.get(HANDLE);
      await store.delete(HANDLE);
      for (const spy of spies) {
        expect(spy).not.toHaveBeenCalled();
      }
    } finally {
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });

  it('refuses an invalid key id or empty key without echoing bytes', async () => {
    const store = createExpoSecureKeyStore();
    const key = Uint8Array.from([0xde, 0xad, 0xbe, 0xef]);

    for (const operation of [
      store.set('bad key', key),
      store.get('bad key'),
      store.delete(''),
      store.set(HANDLE, new Uint8Array()),
    ]) {
      try {
        await operation;
        expect.unreachable('expected a refusal');
      } catch (error) {
        const surfaces = surfacesOf(error);
        expect(surfaces).not.toContain(encodeBase64Url(key));
        expect(surfaces).not.toContain(hex(key));
      }
    }
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
    expect(mocks.getItemAsync).not.toHaveBeenCalled();
    expect(mocks.deleteItemAsync).not.toHaveBeenCalled();
  });

  it('refuses an oversized value before writing it', async () => {
    const store = createExpoSecureKeyStore();
    await expect(store.set(HANDLE, new Uint8Array(SECURE_STORE_MAX_VALUE_BYTES))).rejects.toThrow(
      RangeError,
    );
    expect(mocks.setItemAsync).not.toHaveBeenCalled();
  });

  it('refuses a malformed stored value without echoing it', async () => {
    const store = createExpoSecureKeyStore();
    mocks.values.set(HANDLE, 'not*base64url');
    try {
      await store.get(HANDLE);
      expect.unreachable('expected a refusal');
    } catch (error) {
      expect(error).toBeInstanceOf(VaultCorrupted);
      expect(surfacesOf(error)).not.toContain('not*base64url');
    }
  });
});

// ---------------------------------------------------------------------------
// In-memory fakes across a simulated process restart
// ---------------------------------------------------------------------------

describe('memory key fakes', () => {
  it('survives a simulated process restart with the same key', async () => {
    const before = createDurableMemoryKeyStore();
    const key = keyOf(11);
    await before.set(HANDLE, key);

    const after = before.restart();
    expect(await after.get(HANDLE)).toEqual(key);
  });

  it('loses the key on a simulated process restart', async () => {
    const before = createLosingMemoryKeyStore();
    await before.set(HANDLE, keyOf(13));

    const after = before.restart();
    expect(await after.get(HANDLE)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Vault integration: restart, missing key, reset offer, no key leakage
// ---------------------------------------------------------------------------

describe('vault with the durable mobile key', () => {
  it('reopens after a restart with the same key', async () => {
    const { persistence, keyStore, vault } = setupVault();
    await vault.create({ keySource: 'secure-store', keyHandle: HANDLE });
    vault.lock();

    const reopened = createVault({
      crypto: createWebCryptoCryptoPort(new CountingRandom()),
      keyStore: keyStore.restart(),
      persistence,
    });
    await reopened.unlock({ keySource: 'secure-store', keyHandle: HANDLE });
    expect(reopened.state).toBe('unlocked');
  });

  it('fails closed with VaultUnavailable and offers a reset when the key is missing', async () => {
    const { persistence, keyStore, vault } = setupVault(createLosingMemoryKeyStore());
    await vault.create({ keySource: 'secure-store', keyHandle: HANDLE });
    const key = new Uint8Array((await keyStore.get(HANDLE))!);
    vault.lock();
    keyStore.restart(); // the key is gone after this restart

    let refusal: unknown;
    try {
      await vault.unlock({ keySource: 'secure-store', keyHandle: HANDLE });
    } catch (error) {
      refusal = error;
    }
    expect(refusal).toBeInstanceOf(VaultUnavailable);
    expect(refusal).toMatchObject({ code: 'VaultUnavailable', reason: 'missing-key' });
    expect(vault.state).toBe('locked');

    const surfaces = surfacesOf(refusal);
    expect(surfaces).not.toContain(encodeBase64Url(key));
    expect(surfaces).not.toContain(hex(key));

    // The only recovery is the explicit destructive reset, never plaintext.
    await vault.reset(VAULT_RESET_CONFIRMATION);
    expect(vault.state).toBe('new');
    expect(persistence.envelope).toBeUndefined();
  });

  it('never puts key bytes in the serialized vault record', async () => {
    const { persistence, keyStore, vault } = setupVault();
    await vault.create({ keySource: 'secure-store', keyHandle: HANDLE });
    const key = new Uint8Array((await keyStore.get(HANDLE))!);
    const record = persistence.envelope!;

    expect(record).toContain(HANDLE);
    expect(record).not.toContain(encodeBase64Url(key));
    expect(record).not.toContain(hex(key));
  });
});
