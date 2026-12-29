/**
 * Web storage composition.
 *
 * Wires the Web ports the app needs to persist anything:
 *
 * - the IndexedDB workspace/session store (schema revisions handled by the
 *   store itself),
 * - WebCrypto AES-256-GCM plus the PBKDF2 key-derivation port,
 * - the origin-scoped, non-extractable WebCrypto history key (ADR 0006),
 * - the passphrase vault whose envelope is kept in a small dedicated
 *   IndexedDB database, preserved byte-for-byte for existing profiles, and
 * - the pure boot decision (plan step 11) that decides fresh, returning,
 *   interrupted provisioning, protected, explicit-lock, unavailable and
 *   recovery states before anything is written.
 *
 * The vault envelope and history key live in their own database on purpose:
 * the product database is created by the store at the current schema
 * revision, and a separate connection must never race that upgrade. This
 * module holds composition only; screens receive these ports instead of
 * reaching for a platform module themselves.
 */
import {
  activeProjectIdForWorkspace,
  decideBootstrap,
  type BootstrapDecision,
  type BootstrapObservation,
  type BootstrapSchemaState,
} from '@pi-mobile/core';
import {
  createSecretSources,
  createSecretVault,
  createVault,
  parseVaultEnvelope,
  provisionHistoryProfile,
  VAULT_RESET_CONFIRMATION,
  type BootstrapProvisioningHooks,
  type SecretSources,
  type StoredWorkspace,
  type Vault,
  type VaultEnvelope,
  type VaultPersistence,
} from '@pi-mobile/storage';
import {
  AAD_DOMAIN,
  createIndexedDbStore,
  createWebCryptoCryptoPort,
  createWebCryptoKdfPort,
  createWebHistoryKeyStore,
  createWebRandomSource,
  encodeAad,
  WEB_HISTORY_KEY_DATABASE_NAME,
  WEB_HISTORY_KEY_HANDLE,
  WEB_HISTORY_KEY_STORE_NAME,
  type IdbFactoryLike,
  type IndexedDbStore,
  type WebHistoryKeyStore,
} from '@pi-mobile/storage/web';

import { createWebTransport, type WebTransport } from './transport.js';

/** Product database holding encrypted workspaces, sessions and memory. */
export const WEB_DATABASE_NAME = 'pi-mobile-web' as const;

/** Dedicated database holding only the vault envelope and history key. */
export const WEB_VAULT_DATABASE_NAME = WEB_HISTORY_KEY_DATABASE_NAME;

const VAULT_STORE = WEB_HISTORY_KEY_STORE_NAME;
const VAULT_RECORD_KEY = 1 as const;
const EXPLICIT_LOCK_STORAGE_KEY = 'pi-mobile:explicit-lock' as const;

interface VaultRecord {
  readonly vault_id: number;
  readonly envelope: string;
  readonly version: number;
}

function requireIndexedDb(): IDBFactory {
  if (typeof indexedDB === 'undefined') {
    throw new Error('IndexedDB is unavailable in this browser.');
  }
  return indexedDB;
}

function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error ?? new Error('An IndexedDB request failed.'));
    };
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => {
      resolve();
    };
    transaction.onerror = () => {
      reject(transaction.error ?? new Error('An IndexedDB transaction failed.'));
    };
    transaction.onabort = () => {
      reject(transaction.error ?? new Error('An IndexedDB transaction was aborted.'));
    };
  });
}

function openVaultDatabase(): Promise<IDBDatabase> {
  const request = requireIndexedDb().open(WEB_VAULT_DATABASE_NAME, 1);
  request.onupgradeneeded = () => {
    const database = request.result;
    if (!database.objectStoreNames.contains(VAULT_STORE)) {
      database.createObjectStore(VAULT_STORE, { keyPath: 'vault_id' });
    }
  };
  return requestResult(request);
}

function deleteDatabase(name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = requireIndexedDb().deleteDatabase(name);
    request.onsuccess = () => {
      resolve();
    };
    request.onerror = () => {
      reject(request.error ?? new Error('The local database could not be deleted.'));
    };
    request.onblocked = () => {
      reject(new Error('The local database is still open in another tab.'));
    };
  });
}

/**
 * Durable vault persistence over a dedicated IndexedDB database.
 *
 * The envelope is opaque text written by the vault; this adapter never parses
 * it and never logs it.
 */
export function createIndexedDbVaultPersistence(): VaultPersistence {
  return {
    async readEnvelope(): Promise<string | undefined> {
      const database = await openVaultDatabase();
      try {
        const transaction = database.transaction(VAULT_STORE, 'readonly');
        const record = (await requestResult(
          transaction.objectStore(VAULT_STORE).get(VAULT_RECORD_KEY),
        )) as VaultRecord | undefined;
        return record?.envelope;
      } finally {
        database.close();
      }
    },
    async writeEnvelope(envelope: string, version: number): Promise<void> {
      const database = await openVaultDatabase();
      try {
        const transaction = database.transaction(VAULT_STORE, 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore(VAULT_STORE).put({
          vault_id: VAULT_RECORD_KEY,
          envelope,
          version,
        } satisfies VaultRecord);
        await done;
      } finally {
        database.close();
      }
    },
    async clear(): Promise<void> {
      const database = await openVaultDatabase();
      try {
        const transaction = database.transaction(VAULT_STORE, 'readwrite');
        const done = transactionDone(transaction);
        transaction.objectStore(VAULT_STORE).delete(VAULT_RECORD_KEY);
        await done;
      } finally {
        database.close();
      }
    },
  };
}

/** Test/runtime seams for interrupted provisioning and reset failures. */
export type WebProvisioningHooks = BootstrapProvisioningHooks;

export interface WebStorageOptions {
  readonly explicitlyLocked?: boolean;
  readonly hooks?: WebProvisioningHooks;
}

export type WebBootOrigin = 'history' | 'protected' | 'history-locked' | 'recovery';

export interface WebBoot {
  readonly decision: BootstrapDecision;
  readonly origin: WebBootOrigin;
  readonly activeWorkspaceId: string | null;
  readonly activeProjectId: string | null;
  readonly historyKeyHandle: string;
}

/** The composed Web ports plus the lifecycle the shell owns. */
export interface WebStorage {
  readonly vault: Vault;
  readonly store: IndexedDbStore;
  readonly vaultPersistence: VaultPersistence;
  readonly historyKeys: WebHistoryKeyStore;
  /** Session-only slots and vault-encrypted provider secret rows. */
  readonly secretSources: SecretSources;
  /** Platform transport ports and the canonical destination origin. */
  readonly transport: WebTransport;
  /** The pure boot decision and its resolved active workspace/project. */
  readonly boot: WebBoot;
  /** Clear session secrets and destroy the live vault key without deleting data. */
  lock(): void;
  /** Close the product database connection (idempotent). */
  close(): void;
  /** Explicit user action: reopen the automatic history key after a lock. */
  unlockHistory(): Promise<{
    readonly activeWorkspaceId: string | null;
    readonly activeProjectId: string | null;
  }>;
  /**
   * Destructively reset: delete the product database and then the vault
   * envelope/key. The product deletion runs first so a blocked database in
   * another tab refuses while the vault and every record remain intact.
   */
  resetEverything(): Promise<void>;
}

interface VaultInspection {
  readonly envelopeRaw: string | undefined;
  readonly envelope: VaultEnvelope | undefined;
  readonly schema: BootstrapSchemaState;
}

async function inspectVaultDatabase(): Promise<VaultInspection> {
  const database = await openVaultDatabase();
  try {
    const transaction = database.transaction(VAULT_STORE, 'readonly');
    const record = (await requestResult(
      transaction.objectStore(VAULT_STORE).get(VAULT_RECORD_KEY),
    )) as VaultRecord | undefined;
    const envelopeRaw = record?.envelope;
    if (envelopeRaw === undefined) {
      return { envelopeRaw: undefined, envelope: undefined, schema: 'none' };
    }
    try {
      const raw = JSON.parse(envelopeRaw) as { readonly version?: unknown };
      if (typeof raw.version === 'number' && raw.version > 1) {
        return { envelopeRaw, envelope: undefined, schema: 'newer' };
      }
    } catch {
      return { envelopeRaw, envelope: undefined, schema: 'corrupt' };
    }
    try {
      return { envelopeRaw, envelope: parseVaultEnvelope(envelopeRaw), schema: 'current' };
    } catch {
      return { envelopeRaw, envelope: undefined, schema: 'corrupt' };
    }
  } finally {
    database.close();
  }
}

interface ProductInspection {
  readonly workspaceCount: number;
  readonly hasCiphertext: boolean;
}

async function inspectProductDatabase(): Promise<ProductInspection> {
  const request = requireIndexedDb().open(WEB_DATABASE_NAME);
  const database = await requestResult(request);
  try {
    const names = [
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
    for (const name of names) {
      if (!database.objectStoreNames.contains(name)) {
        continue;
      }
      const transaction = database.transaction(name, 'readonly');
      const keys = await requestResult(transaction.objectStore(name).getAllKeys());
      if (keys.length > 0) {
        hasCiphertext = true;
      }
      if (name === 'workspaces') {
        workspaceCount = keys.length;
      }
    }
    return { workspaceCount, hasCiphertext };
  } finally {
    database.close();
  }
}

/** Whether this tab persisted an explicit lock marker (non-secret flag). */
export function readExplicitLockMarker(): boolean {
  try {
    return globalThis.sessionStorage?.getItem(EXPLICIT_LOCK_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function writeExplicitLockMarker(): void {
  try {
    globalThis.sessionStorage?.setItem(EXPLICIT_LOCK_STORAGE_KEY, '1');
  } catch {
    // Storage may be unavailable; the in-memory lock still holds this session.
  }
}

export function clearExplicitLockMarker(): void {
  try {
    globalThis.sessionStorage?.removeItem(EXPLICIT_LOCK_STORAGE_KEY);
  } catch {
    // Nothing persisted to clear.
  }
}

/**
 * Compose the Web storage ports and run the pure boot decision.
 *
 * Nothing is opened until this call; the caller owns `close()`. Existing
 * passphrase vaults are detected before any key or product record is created
 * and left byte-for-byte intact.
 */
export async function createWebStorage(options: WebStorageOptions = {}): Promise<WebStorage> {
  const domFactory = requireIndexedDb();
  // SAFETY: the DOM IDBFactory has every member the neutral surfaces use.
  const factory = domFactory as unknown as IdbFactoryLike;
  const vaultPersistence = createIndexedDbVaultPersistence();
  const random = createWebRandomSource();
  const crypto = createWebCryptoCryptoPort(random);
  const historyKeys = createWebHistoryKeyStore({ factory, random, newId });
  const hooks = options.hooks;

  let vaultInspection: VaultInspection;
  try {
    vaultInspection = await inspectVaultDatabase();
  } catch {
    vaultInspection = { envelopeRaw: undefined, envelope: undefined, schema: 'error' };
  }

  const provisionalHandle =
    vaultInspection.envelope?.keySource === 'history-key'
      ? vaultInspection.envelope.keyHandle
      : WEB_HISTORY_KEY_HANDLE;
  let historyKeyPresent = false;
  if (vaultInspection.schema === 'current' || vaultInspection.schema === 'none') {
    try {
      historyKeyPresent = await historyKeys.has(provisionalHandle);
    } catch {
      historyKeyPresent = false;
    }
  }

  const vault = createVault({
    crypto,
    kdf: createWebCryptoKdfPort(),
    historyKeys,
    persistence: vaultPersistence,
  });

  let vaultSchema = vaultInspection.schema;
  if (vaultInspection.schema === 'current' || vaultInspection.schema === 'none') {
    try {
      await vault.load();
    } catch {
      vaultSchema = 'corrupt';
    }
  }

  const store = createIndexedDbStore({
    factory,
    name: WEB_DATABASE_NAME,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });

  let productSchema: BootstrapSchemaState = 'current';
  let productInspection: ProductInspection = { workspaceCount: 0, hasCiphertext: false };
  try {
    await store.open();
    productInspection = await inspectProductDatabase();
  } catch (error) {
    const code = (error as { readonly code?: unknown }).code;
    productSchema = code === 'UnsupportedSchemaVersion' ? 'newer' : 'error';
  }

  const keySource =
    vaultSchema === 'current' && vaultInspection.envelope !== undefined
      ? vaultInspection.envelope.keySource
      : null;
  const passphraseVaultPresent = keySource === 'passphrase';
  const keyAvailable =
    keySource === 'history-key'
      ? historyKeyPresent
      : keySource === 'secure-store'
        ? false
        : keySource === 'passphrase'
          ? true
          : false;
  const explicitlyLocked =
    options.explicitlyLocked === true &&
    (keySource === 'history-key' || keySource === 'secure-store');

  const observation: BootstrapObservation = {
    storage: 'available',
    vaultSchema,
    productSchema,
    vault: {
      envelopePresent: vaultInspection.envelope !== undefined,
      keySource,
      keyAvailable,
      historyKeyPresent,
      passphraseVaultPresent,
      explicitlyLocked,
    },
    product: {
      workspaceCount: productInspection.workspaceCount,
      hasCiphertext: productInspection.hasCiphertext,
    },
  };

  let decision = decideBootstrap(observation);
  let origin: WebBootOrigin;
  let activeWorkspaceId: string | null = null;
  let activeProjectId: string | null = null;
  const historyKeyHandle = provisionalHandle;

  const resolveActive = (
    workspaces: readonly StoredWorkspace[],
    preferredWorkspaceId: string | null,
  ): void => {
    const chosen =
      workspaces.find((workspace) => workspace.document.workspace_id === preferredWorkspaceId) ??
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

  if (decision.kind === 'fresh' || decision.kind === 'provisioning') {
    const workspace = await provisionHistoryProfile({
      vault,
      historyKeys,
      repository: store,
      handle: historyKeyHandle,
      envelopePresent: vaultInspection.envelope !== undefined,
      keySource: keySource === 'history-key' ? 'history-key' : null,
      hooks,
    });
    activeWorkspaceId = workspace.document.workspace_id;
    activeProjectId = activeProjectIdForWorkspace(workspace.document);
    origin = 'history';
  } else if (decision.kind === 'returning') {
    try {
      if (keySource === 'history-key') {
        await vault.unlock({ keySource: 'history-key', keyHandle: historyKeyHandle });
      }
      const workspaces = await store.list();
      const profile = await historyKeys.profile(historyKeyHandle);
      resolveActive(workspaces, profile?.defaultWorkspaceId ?? null);
      if (activeWorkspaceId === null) {
        decision = decideBootstrap({
          ...observation,
          product: { ...observation.product, workspaceCount: 0, hasCiphertext: true },
        });
        origin = 'recovery';
      } else {
        origin = 'history';
      }
    } catch {
      decision = decideBootstrap({
        ...observation,
        storage: 'error',
      });
      origin = 'recovery';
    }
  } else if (decision.kind === 'explicitly-locked') {
    origin = 'history-locked';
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
  const transport = createWebTransport();

  return {
    vault,
    store,
    vaultPersistence,
    historyKeys,
    secretSources,
    transport,
    boot: {
      decision,
      origin,
      activeWorkspaceId,
      activeProjectId,
      historyKeyHandle,
    },
    lock(): void {
      secretSources.clearSession();
      vault.lock();
    },
    close(): void {
      store.close();
    },
    async unlockHistory(): Promise<{
      readonly activeWorkspaceId: string | null;
      readonly activeProjectId: string | null;
    }> {
      await vault.unlock({ keySource: 'history-key', keyHandle: historyKeyHandle });
      const workspaces = await store.list();
      const profile = await historyKeys.profile(historyKeyHandle);
      resolveActive(workspaces, profile?.defaultWorkspaceId ?? null);
      return { activeWorkspaceId, activeProjectId };
    },
    async resetEverything(): Promise<void> {
      secretSources.clearSession();
      // Product deletion runs first: if another tab blocks it, nothing in the
      // vault or product rows has been destroyed yet.
      store.close();
      await deleteDatabase(WEB_DATABASE_NAME);
      await vault.reset(VAULT_RESET_CONFIRMATION);
    },
  };
}

/** A fresh UUID, using the platform CSPRNG. */
export function newId(): string {
  return globalThis.crypto.randomUUID();
}
