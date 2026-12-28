/**
 * Web storage composition.
 *
 * Wires the three Web ports the app needs to persist anything:
 *
 * - the IndexedDB workspace/session store (schema revisions handled by the
 *   store itself),
 * - WebCrypto AES-256-GCM plus the PBKDF2 key-derivation port, and
 * - the passphrase vault whose envelope is kept in a small dedicated
 *   IndexedDB database.
 *
 * The vault envelope lives in its own database on purpose: the product
 * database is created by the store at the current schema revision, and a
 * separate connection must never race that upgrade. This module holds
 * composition only; screens receive these ports instead of reaching for a
 * platform module themselves.
 */
import {
  createSecretSources,
  createSecretVault,
  createVault,
  VAULT_RESET_CONFIRMATION,
  type SecretSources,
  type Vault,
  type VaultPersistence,
} from '@pi-mobile/storage';
import {
  AAD_DOMAIN,
  createIndexedDbStore,
  createWebCryptoCryptoPort,
  createWebCryptoKdfPort,
  createWebRandomSource,
  encodeAad,
  type IdbFactoryLike,
  type IndexedDbStore,
} from '@pi-mobile/storage/web';

import { createWebTransport, type WebTransport } from './transport.js';

/** Product database holding encrypted workspaces, sessions and memory. */
export const WEB_DATABASE_NAME = 'pi-mobile-web' as const;

/** Dedicated database holding only the vault envelope. */
export const WEB_VAULT_DATABASE_NAME = 'pi-mobile-web-vault' as const;

const VAULT_STORE = 'vault' as const;
const VAULT_RECORD_KEY = 1 as const;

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

/** The composed Web ports plus the lifecycle the shell owns. */
export interface WebStorage {
  readonly vault: Vault;
  readonly store: IndexedDbStore;
  readonly vaultPersistence: VaultPersistence;
  /** Session-only slots and vault-encrypted provider secret rows. */
  readonly secretSources: SecretSources;
  /** Platform transport ports and the canonical destination origin. */
  readonly transport: WebTransport;
  /** Clear session secrets and destroy the live vault key without deleting data. */
  lock(): void;
  /** Close the product database connection (idempotent). */
  close(): void;
  /**
   * Destructively reset: delete the vault envelope and the whole product
   * database. The caller must have obtained explicit confirmation first.
   */
  resetEverything(): Promise<void>;
}

/**
 * Compose the Web storage ports.
 *
 * Nothing is opened until this call; the caller owns `close()`.
 */
export async function createWebStorage(): Promise<WebStorage> {
  // SAFETY: the DOM IDBFactory has every member the store's minimal
  // IdbFactoryLike surface declares (`open` returning a request with result,
  // error, onsuccess/onerror/onupgradeneeded/onblocked and a transaction);
  // the cast only drops the richer DOM typings the neutral store cannot import.
  const factory = requireIndexedDb() as unknown as IdbFactoryLike;
  const vaultPersistence = createIndexedDbVaultPersistence();
  const crypto = createWebCryptoCryptoPort(createWebRandomSource());
  const vault = createVault({
    crypto,
    kdf: createWebCryptoKdfPort(),
    persistence: vaultPersistence,
  });
  await vault.load();

  const store = createIndexedDbStore({
    factory,
    name: WEB_DATABASE_NAME,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();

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
    secretSources,
    transport,
    lock(): void {
      secretSources.clearSession();
      vault.lock();
    },
    close(): void {
      store.close();
    },
    async resetEverything(): Promise<void> {
      secretSources.clearSession();
      await vault.reset(VAULT_RESET_CONFIRMATION);
      store.close();
      await deleteDatabase(WEB_DATABASE_NAME);
    },
  };
}

/** A fresh UUID, using the platform CSPRNG. */
export function newId(): string {
  return globalThis.crypto.randomUUID();
}
