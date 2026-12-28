/**
 * Mobile storage composition.
 *
 * Wires the native ports the app needs to persist anything:
 *
 * - the Expo SQLite driver (one serialized connection, foreign keys verified on
 *   open) and the storage schema at the current revision,
 * - the SecureStore-backed durable key store (iOS this-device-only
 *   accessibility; Android backup exclusion through the app config plugin),
 * - the pure-JS AES-256-GCM port over `expo-crypto` entropy (Hermes has no
 *   WebCrypto and no PBKDF2, so the native vault is SecureStore-only), and
 * - the vault envelope kept in the SQLite `vault` table.
 *
 * This module holds composition only. Screens receive these ports through the
 * storage provider instead of reaching for a platform module themselves, and
 * no shell code writes a session file: session payloads live in the encrypted
 * SQLite rows owned by the repository.
 */
import { randomUUID } from 'expo-crypto';

import {
  clearProviderSecretRecords,
  createSecretSources,
  createSecretVault,
  createSqliteStore,
  createVault,
  CURRENT_SUPPORTED_REVISION,
  migrate,
  VAULT_RESET_CONFIRMATION,
  type SchemaStore,
  type SecretSources,
  type SecureKeyStore,
  type SQLiteDriver,
  type SqliteStore,
  type Vault,
  type VaultPersistence,
} from '@pi-mobile/storage';
import {
  AAD_DOMAIN,
  createExpoRandomSource,
  createExpoSecureKeyStore,
  createExpoSqliteDriver,
  createNobleAesGcmCryptoPort,
  encodeAad,
} from '@pi-mobile/storage/expo';

import { createMobileTransport, type MobileTransport } from './transport';

/** On-device database file name. */
export const MOBILE_DATABASE_NAME = 'pi-mobile.db' as const;

/**
 * SecureStore handle for the durable vault data key.
 *
 * The key itself never leaves SecureStore and is never logged; the envelope
 * stores only this opaque handle.
 */
export const MOBILE_VAULT_KEY_HANDLE = 'pi-mobile-vault-key' as const;

/**
 * Adapt the driver to the neutral schema registry.
 *
 * The registry owns the ordered revision steps; this adapter only executes the
 * SQLite representation of one step inside the driver's exclusive transaction.
 */
function createSqliteSchemaStore(driver: SQLiteDriver): SchemaStore {
  return {
    transaction: (callback) =>
      driver.transaction((transaction) =>
        callback({
          readMeta: async (key) => {
            // A fresh database has no meta table yet: that is "fresh", not an error.
            const table = await transaction.get(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            );
            if (table === undefined) {
              return undefined;
            }
            const row = await transaction.get<{ value: string }>(
              'SELECT value FROM meta WHERE key = ?',
              [key],
            );
            return row?.value;
          },
          writeMeta: async (key, value) => {
            await transaction.run(
              'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
              [key, value],
            );
          },
          applyStep: async (step) => {
            for (const statement of step.sql) {
              await transaction.exec(statement);
            }
          },
        }),
      ),
  };
}

/**
 * Vault envelope persistence over the SQLite `vault` row.
 *
 * `clear()` is one exclusive transaction that removes the envelope and every
 * protected record (workspaces, their sessions through the foreign-key
 * cascade, the reserved memory rows, and the provider catalog and its
 * encrypted secrets), matching the vault's reset contract.
 */
function createSqliteVaultPersistence(driver: SQLiteDriver): VaultPersistence {
  return {
    async readEnvelope(): Promise<string | undefined> {
      const row = await driver.get<{ envelope: string }>(
        'SELECT envelope FROM vault WHERE vault_id = 1',
      );
      return row?.envelope;
    },
    async writeEnvelope(envelope: string, version: number): Promise<void> {
      await driver.run(
        'INSERT INTO vault(vault_id, envelope, version) VALUES(1, ?, ?) ON CONFLICT(vault_id) DO UPDATE SET envelope = excluded.envelope, version = excluded.version',
        [envelope, version],
      );
    },
    async clear(): Promise<void> {
      await driver.transaction(async (transaction) => {
        await transaction.run('DELETE FROM vault');
        await transaction.run('DELETE FROM memory');
        await transaction.run('DELETE FROM workspaces');
        await clearProviderSecretRecords(transaction);
      });
    },
  };
}

/** The composed mobile ports plus the lifecycle the shell owns. */
export interface MobileStorage {
  readonly driver: SQLiteDriver;
  readonly keyStore: SecureKeyStore;
  readonly vault: Vault;
  readonly store: SqliteStore;
  /** Session-only slots and vault-encrypted provider secret rows. */
  readonly secretSources: SecretSources;
  /** Platform transport ports and the canonical destination origin. */
  readonly transport: MobileTransport;
  /** Clear session secrets and destroy the live vault key without deleting data. */
  lock(): void;
  /** Close the database connection (idempotent at the driver). */
  close(): Promise<void>;
  /**
   * Destructively reset: remove the vault envelope, the SecureStore key and
   * every protected record. The caller must have obtained explicit
   * confirmation first.
   */
  resetEverything(): Promise<void>;
}

/**
 * Compose the mobile storage ports.
 *
 * Nothing is opened until this call; the caller owns `close()`.
 */
export async function createMobileStorage(
  databaseName: string = MOBILE_DATABASE_NAME,
): Promise<MobileStorage> {
  const driver = createExpoSqliteDriver(databaseName);
  const keyStore = createExpoSecureKeyStore();
  await driver.open();
  try {
    await migrate(createSqliteSchemaStore(driver), CURRENT_SUPPORTED_REVISION);
  } catch (error) {
    await driver.close();
    throw error;
  }

  const crypto = createNobleAesGcmCryptoPort(createExpoRandomSource());
  const vault = createVault({
    crypto,
    keyStore,
    persistence: createSqliteVaultPersistence(driver),
  });
  await vault.load();

  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });

  const secretSources = createSecretSources({
    session: createSecretVault(crypto),
    persistent: store.providerSecrets,
    crypto,
  });
  const transport = createMobileTransport();

  return {
    driver,
    keyStore,
    vault,
    store,
    secretSources,
    transport,
    lock(): void {
      secretSources.clearSession();
      vault.lock();
    },
    async close(): Promise<void> {
      await driver.close();
    },
    async resetEverything(): Promise<void> {
      secretSources.clearSession();
      await vault.reset(VAULT_RESET_CONFIRMATION);
      await vault.load();
    },
  };
}

let storagePromise: Promise<MobileStorage> | undefined;

/** The process-wide storage composition, created on first use. */
export function getMobileStorage(): Promise<MobileStorage> {
  storagePromise ??= createMobileStorage().catch((error) => {
    storagePromise = undefined;
    throw error;
  });
  return storagePromise;
}

/** Close and forget the composition (used when the shell tears down). */
export async function disposeMobileStorage(): Promise<void> {
  const current = storagePromise;
  storagePromise = undefined;
  if (current !== undefined) {
    const storage = await current;
    await storage.close();
  }
}

/** A fresh UUID from the platform CSPRNG. */
export function createId(): string {
  return randomUUID();
}

/** The current wall-clock instant as an ISO timestamp. */
export function currentTimestamp(): string {
  return new Date().toISOString();
}
