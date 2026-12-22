/**
 * The durable mobile data-key store: `expo-secure-store`.
 *
 * The vault data key is the only value stored here. It is encoded as
 * unpadded base64url before it reaches the platform store and is never logged,
 * echoed in an error or written to an ordinary file. A missing entry returns
 * `null` so the vault can fail closed with `VaultUnavailable('missing-key')`
 * and offer a destructive reset instead of falling back to plaintext.
 *
 * Durability is explicit, because a key restored without its database (or a
 * database restored without its key) is useless and misleading:
 *
 * - iOS: `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` keeps the item
 *   off iCloud Keychain and out of encrypted backups migrated to another
 *   device.
 * - Android: the `expo-secure-store` config plugin excludes the store from
 *   Auto Backup (`configureAndroidBackup: true`), so the key and the SQLite
 *   database are backed up together or not at all.
 *
 * The settings are exported so the adapter config test and the mobile app
 * configuration can assert the same values.
 */
import * as SecureStore from 'expo-secure-store';

import { VaultCorrupted } from '../../errors.js';
import type { SecureKeyStore } from '../../ports.js';
import { decodeBase64Url, encodeBase64Url } from '../../vault/base64url.js';

/** iOS accessibility class: unlocked device only, never migrated by backup. */
export const SECURE_STORE_KEYCHAIN_ACCESSIBLE = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY;

/** Options passed to every SecureStore read, write and delete. */
export const SECURE_STORE_OPTIONS = {
  keychainAccessible: SECURE_STORE_KEYCHAIN_ACCESSIBLE,
} as const;

/** The `expo-secure-store` config-plugin settings the mobile app must apply. */
export const SECURE_STORE_PLUGIN_CONFIG = {
  configureAndroidBackup: true,
} as const;

/** SecureStore's documented value limit. */
export const SECURE_STORE_MAX_VALUE_BYTES = 2048 as const;

/** SecureStore accepts only word characters, `.` and `-` in a key. */
const KEY_ID_PATTERN = /^[\w.-]+$/;

function assertKeyId(keyId: string): void {
  if (typeof keyId !== 'string' || !KEY_ID_PATTERN.test(keyId)) {
    throw new TypeError('The secure-store key id is invalid.');
  }
}

function assertKey(key: Uint8Array): void {
  if (!(key instanceof Uint8Array) || key.length === 0) {
    throw new TypeError('The secure-store value must be a non-empty byte string.');
  }
  if (encodeBase64Url(key).length > SECURE_STORE_MAX_VALUE_BYTES) {
    throw new RangeError('The secure-store value is too large.');
  }
}

class ExpoSecureKeyStore implements SecureKeyStore {
  async get(keyId: string): Promise<Uint8Array | null> {
    assertKeyId(keyId);
    const stored = await SecureStore.getItemAsync(keyId, SECURE_STORE_OPTIONS);
    if (stored === null) {
      return null;
    }
    try {
      return decodeBase64Url(stored);
    } catch {
      // The platform value is malformed: refuse it without echoing its bytes.
      throw new VaultCorrupted();
    }
  }

  async set(keyId: string, key: Uint8Array): Promise<void> {
    assertKeyId(keyId);
    assertKey(key);
    await SecureStore.setItemAsync(keyId, encodeBase64Url(key), SECURE_STORE_OPTIONS);
  }

  async delete(keyId: string): Promise<void> {
    assertKeyId(keyId);
    await SecureStore.deleteItemAsync(keyId, SECURE_STORE_OPTIONS);
  }
}

/** The `expo-secure-store`-backed durable key store. */
export function createExpoSecureKeyStore(): SecureKeyStore {
  return new ExpoSecureKeyStore();
}
