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
  activeProjectIdForWorkspace,
  decideBootstrap,
  type BootstrapDecision,
  type BootstrapObservation,
  type BootstrapSchemaState,
} from '@pi-mobile/core';
import {
  clearSqliteProtectedRecords,
  createSecretSources,
  createSecretVault,
  createSqliteStore,
  createVault,
  CURRENT_SUPPORTED_REVISION,
  ensureDefaultWorkspace,
  migrate,
  parseVaultEnvelope,
  VAULT_RESET_CONFIRMATION,
  type SchemaStore,
  type SecretSources,
  type SecureKeyStore,
  type SQLiteDriver,
  type SqliteStore,
  type StoredWorkspace,
  type Vault,
  type VaultEnvelope,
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
        await clearSqliteProtectedRecords(transaction);
      });
    },
  };
}

/** Boot decision and resolved active workspace/project for the native shell. */
export interface MobileBoot {
  readonly decision: BootstrapDecision;
  readonly origin: 'secure-store' | 'protected' | 'explicitly-locked' | 'recovery';
  readonly activeWorkspaceId: string | null;
  readonly activeProjectId: string | null;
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
  /** Pure boot decision and its resolved active project (getter). */
  readonly boot: MobileBoot;
  /** Clear session secrets and destroy the live vault key without deleting data. */
  lock(): Promise<void>;
  /** Close the database connection (idempotent at the driver). */
  close(): Promise<void>;
  /** Explicit user unlock of the durable SecureStore key after a lock. */
  unlockSecureStore(): Promise<{
    readonly activeWorkspaceId: string | null;
    readonly activeProjectId: string | null;
  }>;
  /**
   * Destructively reset: remove the vault envelope, the SecureStore key and
   * every protected record. The caller must have obtained explicit
   * confirmation first.
   */
  resetEverything(): Promise<void>;
}

const META_PROFILE_WORKSPACE = 'profile_default_workspace_id' as const;
const META_PROFILE_PROJECT = 'profile_default_project_id' as const;
const META_EXPLICIT_LOCK = 'vault_explicit_lock' as const;

async function readMeta(driver: SQLiteDriver, key: string): Promise<string | undefined> {
  const row = await driver.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [key]);
  return row?.value;
}

async function writeMeta(driver: SQLiteDriver, key: string, value: string): Promise<void> {
  await driver.run(
    'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    [key, value],
  );
}

async function deleteMeta(driver: SQLiteDriver, key: string): Promise<void> {
  await driver.run('DELETE FROM meta WHERE key = ?', [key]);
}

/**
 * Persist the opaque default workspace/project IDs once in meta.
 *
 * The pair is device-local, never exported and grants nothing; reusing it on
 * restart or an interrupted provisioning makes workspace creation idempotent.
 */
async function ensureProfileIds(
  driver: SQLiteDriver,
  newId: () => string,
): Promise<{ readonly workspaceId: string; readonly projectId: string }> {
  return driver.transaction(async (transaction) => {
    const rows = await transaction.all<{ key: string; value: string }>(
      'SELECT key, value FROM meta WHERE key IN (?, ?)',
      [META_PROFILE_WORKSPACE, META_PROFILE_PROJECT],
    );
    const values = new Map(rows.map((row) => [row.key, row.value]));
    let workspaceId = values.get(META_PROFILE_WORKSPACE);
    let projectId = values.get(META_PROFILE_PROJECT);
    if (workspaceId === undefined) {
      workspaceId = newId();
      await transaction.run(
        'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [META_PROFILE_WORKSPACE, workspaceId],
      );
    }
    if (projectId === undefined) {
      projectId = newId();
      await transaction.run(
        'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
        [META_PROFILE_PROJECT, projectId],
      );
    }
    return { workspaceId, projectId };
  });
}

async function inspectEnvelope(raw: string | undefined): Promise<{
  readonly envelope: VaultEnvelope | undefined;
  readonly schema: BootstrapSchemaState;
}> {
  if (raw === undefined) {
    return { envelope: undefined, schema: 'none' };
  }
  try {
    const parsed = JSON.parse(raw) as { readonly version?: unknown };
    if (typeof parsed.version === 'number' && parsed.version > 1) {
      return { envelope: undefined, schema: 'newer' };
    }
  } catch {
    return { envelope: undefined, schema: 'corrupt' };
  }
  try {
    return { envelope: parseVaultEnvelope(raw), schema: 'current' };
  } catch {
    return { envelope: undefined, schema: 'corrupt' };
  }
}

async function readProductCounts(driver: SQLiteDriver): Promise<{
  readonly workspaceCount: number;
  readonly hasCiphertext: boolean;
}> {
  const tables = [
    'workspaces',
    'sessions',
    'memory',
    'provider_catalog',
    'provider_secrets',
    'attachment_manifests',
    'attachment_records',
    'attachment_blobs',
    'search_audits',
  ];
  let workspaceCount = 0;
  let hasCiphertext = false;
  for (const table of tables) {
    const row = await driver.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
    const count = Number(row?.count ?? 0);
    if (count > 0) {
      hasCiphertext = true;
    }
    if (table === 'workspaces') {
      workspaceCount = count;
    }
  }
  return { workspaceCount, hasCiphertext };
}

/**
 * Compose the mobile storage ports and run the pure boot decision.
 *
 * SecureStore is initialized transparently on a fresh install and reopened
 * automatically for a returning user unless an explicit lock marker is set.
 * Device-locked, missing-key and restored-database states refuse closed and
 * leave every prior row intact.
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
  const persistence = createSqliteVaultPersistence(driver);
  const vault = createVault({
    crypto,
    keyStore,
    persistence,
  });

  let vaultSchema: BootstrapSchemaState;
  let envelope: VaultEnvelope | undefined;
  try {
    const inspection = await inspectEnvelope(await persistence.readEnvelope());
    vaultSchema = inspection.schema;
    envelope = inspection.envelope;
  } catch {
    vaultSchema = 'error';
  }
  if (vaultSchema === 'current' || vaultSchema === 'none') {
    try {
      await vault.load();
    } catch {
      vaultSchema = 'corrupt';
      envelope = undefined;
    }
  }

  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });

  let productSchema: BootstrapSchemaState = 'current';
  let counts = { workspaceCount: 0, hasCiphertext: false };
  try {
    counts = await readProductCounts(driver);
  } catch {
    productSchema = 'error';
  }

  const keySource = envelope?.keySource ?? null;
  let keyAvailable = false;
  let deviceLocked = false;
  if (envelope !== undefined && envelope.keySource === 'secure-store') {
    try {
      const key = await keyStore.get(envelope.keyHandle);
      if (key === null) {
        keyAvailable = false;
      } else {
        key.fill(0);
        keyAvailable = true;
      }
    } catch (error) {
      const message = error instanceof Error ? error.message.toLowerCase() : '';
      deviceLocked = /lock|unavailable|not available|protected/.test(message);
      keyAvailable = false;
    }
  } else if (keySource === 'passphrase') {
    keyAvailable = true;
  }
  const explicitlyLocked = (await readMeta(driver, META_EXPLICIT_LOCK)) === '1';
  const restoredDatabase = counts.hasCiphertext && envelope === undefined && keySource === null;

  const observation: BootstrapObservation = {
    storage: 'available',
    vaultSchema,
    productSchema,
    vault: {
      envelopePresent: envelope !== undefined,
      keySource,
      keyAvailable,
      historyKeyPresent: false,
      passphraseVaultPresent: keySource === 'passphrase',
      explicitlyLocked,
      deviceLocked,
      restoredDatabase,
    },
    product: counts,
  };

  let decision = decideBootstrap(observation);
  let origin: MobileBoot['origin'] = 'secure-store';
  let activeWorkspaceId: string | null = null;
  let activeProjectId: string | null = null;

  const resolveActive = (
    workspaces: readonly StoredWorkspace[],
    profile: { readonly workspaceId: string; readonly projectId: string },
  ): void => {
    const chosen =
      workspaces.find((workspace) => workspace.document.workspace_id === profile.workspaceId) ??
      workspaces[0] ??
      null;
    if (chosen === null) {
      activeWorkspaceId = null;
      activeProjectId = null;
      return;
    }
    activeWorkspaceId = chosen.document.workspace_id;
    activeProjectId = activeProjectIdForWorkspace(chosen.document);
  };

  const secureHandle =
    envelope !== undefined && envelope.keySource === 'secure-store'
      ? envelope.keyHandle
      : MOBILE_VAULT_KEY_HANDLE;

  if (decision.kind === 'fresh' || decision.kind === 'provisioning') {
    const profile = await ensureProfileIds(driver, randomUUID);
    const handle = secureHandle;
    if (keySource !== 'secure-store') {
      await vault.create({ keySource: 'secure-store', keyHandle: handle });
    } else {
      await vault.unlock({ keySource: 'secure-store', keyHandle: handle });
    }
    const workspace = await ensureDefaultWorkspace({
      repository: store,
      workspaceId: profile.workspaceId,
      projectId: profile.projectId,
    });
    activeWorkspaceId = workspace.document.workspace_id;
    activeProjectId = activeProjectIdForWorkspace(workspace.document);
    origin = 'secure-store';
  } else if (decision.kind === 'returning') {
    try {
      await vault.unlock({ keySource: 'secure-store', keyHandle: secureHandle });
      const workspaces = await store.list();
      const profile = await ensureProfileIds(driver, randomUUID);
      resolveActive(workspaces, profile);
      if (activeWorkspaceId === null) {
        decision = decideBootstrap({
          ...observation,
          product: { ...counts, workspaceCount: 0, hasCiphertext: true },
        });
        origin = 'recovery';
      } else {
        origin = 'secure-store';
      }
    } catch {
      decision = decideBootstrap({ ...observation, storage: 'error' });
      origin = 'recovery';
    }
  } else if (decision.kind === 'explicitly-locked') {
    origin = 'explicitly-locked';
  } else if (decision.kind === 'protected') {
    origin = 'protected';
  } else {
    origin = 'recovery';
  }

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
    get boot(): MobileBoot {
      return { decision, origin, activeWorkspaceId, activeProjectId };
    },
    async lock(): Promise<void> {
      secretSources.clearSession();
      vault.lock();
      await writeMeta(driver, META_EXPLICIT_LOCK, '1');
      decision = decideBootstrap({
        ...observation,
        vault: { ...observation.vault, explicitlyLocked: true, keyAvailable: true },
      });
      origin = 'explicitly-locked';
      activeWorkspaceId = null;
      activeProjectId = null;
    },
    async close(): Promise<void> {
      await driver.close();
    },
    async unlockSecureStore(): Promise<{
      readonly activeWorkspaceId: string | null;
      readonly activeProjectId: string | null;
    }> {
      await vault.unlock({ keySource: 'secure-store', keyHandle: secureHandle });
      await deleteMeta(driver, META_EXPLICIT_LOCK);
      const workspaces = await store.list();
      const profile = await ensureProfileIds(driver, randomUUID);
      resolveActive(workspaces, profile);
      decision = decideBootstrap({
        ...observation,
        vault: { ...observation.vault, explicitlyLocked: false, keyAvailable: true },
      });
      origin = 'secure-store';
      return { activeWorkspaceId, activeProjectId };
    },
    async resetEverything(): Promise<void> {
      secretSources.clearSession();
      await vault.reset(VAULT_RESET_CONFIRMATION);
      await deleteMeta(driver, META_EXPLICIT_LOCK);
      await deleteMeta(driver, META_PROFILE_WORKSPACE);
      await deleteMeta(driver, META_PROFILE_PROJECT);
      // A confirmed clear returns to a genuinely fresh local profile:
      // transparent SecureStore key + one new Personal / My chats pair.
      const profile = await ensureProfileIds(driver, randomUUID);
      await vault.create({ keySource: 'secure-store', keyHandle: MOBILE_VAULT_KEY_HANDLE });
      const workspace = await ensureDefaultWorkspace({
        repository: store,
        workspaceId: profile.workspaceId,
        projectId: profile.projectId,
      });
      activeWorkspaceId = workspace.document.workspace_id;
      activeProjectId = activeProjectIdForWorkspace(workspace.document);
      decision = decideBootstrap({
        storage: 'available',
        vaultSchema: 'current',
        productSchema: 'current',
        vault: {
          envelopePresent: true,
          keySource: 'secure-store',
          keyAvailable: true,
          historyKeyPresent: false,
          passphraseVaultPresent: false,
          explicitlyLocked: false,
        },
        product: { workspaceCount: 1, hasCiphertext: true },
      });
      origin = 'secure-store';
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
