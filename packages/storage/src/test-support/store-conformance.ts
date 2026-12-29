/// <reference types="node" />
/**
 * One behavioural conformance suite for every store adapter.
 *
 * Both platform entry tests construct their adapter through
 * `createStoreAdapter(kind, options)`, so the vault, AAD encoder, store and
 * conformance wiring are identical; only the platform primitives (a SQLite
 * driver factory or an IndexedDB factory) differ. The suite runs the same case
 * names against both adapters, so one adapter failing a case fails the suite.
 *
 * Restart has two defined cases:
 *
 * - **warm restart**: close and reopen through the same backing (the same
 *   `IDBFactory`, or the same SQLite file).
 * - **cold restart**: reconstruct the adapter from persisted bytes only. For
 *   IndexedDB every object store is dumped and loaded into a fresh
 *   `IDBFactory`; SQLite has a single durable file, so the cold case closes and
 *   reopens that same file.
 *
 * The vault is an in-memory fake: a memory envelope persistence, a durable
 * memory key store and counter-based entropy, so a restart proves the store
 * survived without touching a real keychain or platform RNG.
 */
import { rmSync } from 'node:fs';

import {
  SESSION_TITLE_FALLBACK,
  UNCONFIGURED_PROVIDER_CATALOG,
  WORKSPACE_DATA_BEGIN,
  appendMessage,
  appendModelChange,
  appendThinkingLevelChange,
  attachmentMetadataFromDescriptor,
  attachmentTrayReducer,
  buildWebSearchAuditEvent,
  createAttachmentTrayState,
  createChatSession,
  createSessionPayload,
  decodeSessionPayload,
  deleteProject,
  encodeSessionPayload,
  moveSession,
  parseConfigCatalogDocument,
  parseWorkspaceDocument,
  portableAttachmentReferenceFromDescriptor,
  resolveAttachmentAvailability,
  sessionAssistantIdentity,
  sessionContextEntryIds,
  sessionModelSelection,
  sessionTitle,
  validateAttachmentCandidate,
  type ConfigCatalog,
  type SecretRef,
  type SessionIndexEntry,
  type WebSearchAuditEvent,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import { prepareAttachmentSend } from '../attachments.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from '../adapters/crypto/webcrypto.js';
import { Conflict, NotFound, UnsupportedSchemaVersion } from '../errors.js';
import type {
  AttachmentRepository,
  MemoryRepository,
  ProviderCatalogRepository,
  ProviderSecretRepository,
  SearchAuditRepository,
  SessionRepository,
  SQLiteDriver,
  Vault,
  WorkspaceRepository,
} from '../ports.js';
import {
  CURRENT_SUPPORTED_REVISION,
  openSchema,
  SCHEMA_REVISION_KEY,
  SCHEMA_STEPS,
  stepsBetween,
  type SchemaStore,
} from '../schema.js';
import {
  createIndexedDbStore,
  type IdbFactoryLike,
  type IndexedDbStore,
} from '../store/indexeddb-store.js';
import {
  createSqliteStore,
  WORKSPACE_RECORD_KIND,
  type RecordAad,
  type SqliteStore,
} from '../store/sqlite-store.js';
import { createVault, encodeUtf8, type VaultPersistence } from '../vault/index.js';
import { createDurableMemoryKeyStore, type RestartableKeyStore } from './keys.js';

// ---------------------------------------------------------------------------
// In-memory fake vault
// ---------------------------------------------------------------------------

/** Counter-based entropy: distinct nonces across restarts, no platform RNG. */
class CounterRandom implements RandomSource {
  private counter = 0;

  randomBytes(length: number): Uint8Array {
    this.counter += 1;
    const bytes = new Uint8Array(length);
    let value = this.counter;
    for (let index = length - 1; index >= 0; index -= 1) {
      bytes[index] = value & 0xff;
      value = Math.floor(value / 256);
    }
    return bytes;
  }
}

/** In-memory envelope persistence: the fake counterpart of a vault row. */
class MemoryVaultPersistence implements VaultPersistence {
  envelope: string | undefined;
  version: number | undefined;

  async readEnvelope(): Promise<string | undefined> {
    return this.envelope;
  }

  async writeEnvelope(envelope: string, version: number): Promise<void> {
    this.envelope = envelope;
    this.version = version;
  }

  async clear(): Promise<void> {
    this.envelope = undefined;
    this.version = undefined;
  }
}

const VAULT_KEY_HANDLE = 'conformance-key';

interface VaultBacking {
  readonly random: CounterRandom;
  readonly keyStore: RestartableKeyStore;
  readonly persistence: MemoryVaultPersistence;
}

function createVaultBacking(): VaultBacking {
  return {
    random: new CounterRandom(),
    keyStore: createDurableMemoryKeyStore(),
    persistence: new MemoryVaultPersistence(),
  };
}

/**
 * Build a fresh vault over the same in-memory backing.
 *
 * The backing survives a simulated process restart, so the first call creates
 * the envelope and every later call unlocks it, exactly like a real vault.
 */
async function openVault(backing: VaultBacking): Promise<Vault> {
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(backing.random),
    keyStore: backing.keyStore,
    persistence: backing.persistence,
  });
  if (backing.persistence.envelope === undefined) {
    await vault.create({ keySource: 'secure-store', keyHandle: VAULT_KEY_HANDLE });
  } else {
    await vault.unlock({ keySource: 'secure-store', keyHandle: VAULT_KEY_HANDLE });
  }
  return vault;
}

function encodeRecordAad(input: RecordAad): Uint8Array {
  return encodeAad({ domain: AAD_DOMAIN, ...input });
}

// ---------------------------------------------------------------------------
// Adapter factory
// ---------------------------------------------------------------------------

export type StoreAdapterKind = 'sqlite' | 'indexeddb';

export type RestartMode = 'warm' | 'cold';

/** Platform primitives injected by each entry test. */
export interface StoreAdapterOptions {
  /** SQLite database file path (required for `sqlite`). */
  readonly databasePath?: string;
  /** Platform SQLite driver constructor (required for `sqlite`). */
  readonly createDriver?: (path: string) => SQLiteDriver;
  /** Platform IndexedDB factory (required for `indexeddb`). */
  readonly idbFactory?: IDBFactory;
  /** Fresh-factory constructor used by the IndexedDB cold restart (required for `indexeddb`). */
  readonly createIdbFactory?: () => IDBFactory;
  /** IndexedDB database name (required for `indexeddb`). */
  readonly databaseName?: string;
  /** Injected UUID generator for legacy workspace project migration. */
  readonly generateProjectId?: () => string;
}

/** What a newer-revision open refused, and what stayed stored afterwards. */
export interface NewerRevisionRefusal {
  readonly error: unknown;
  readonly storedRevision: number;
  readonly storedVersion?: number;
}

/** The adapter surface the shared suite drives. */
export interface StoreAdapter {
  readonly kind: StoreAdapterKind;
  readonly workspaces: WorkspaceRepository;
  readonly sessions: SessionRepository;
  readonly memories: MemoryRepository;
  readonly providers: ProviderCatalogRepository;
  readonly secrets: ProviderSecretRepository;
  readonly attachments: AttachmentRepository;
  readonly audits: SearchAuditRepository;
  open(): Promise<void>;
  close(): Promise<void>;
  restart(mode: RestartMode): Promise<void>;
  /**
   * Replace the backing store with a revision-1 database holding `document`,
   * then reopen at the current revision so the real migration runs.
   */
  reopenFromRevision1(document: WorkspaceDocument): Promise<void>;
  /** Persist one raw workspace document at the given revision for migration tests. */
  seedRawWorkspace(document: Record<string, unknown>, revision?: number): Promise<void>;
  /** Stored workspace record revision (undefined when absent). */
  workspaceRecordRevision(workspaceId: string): Promise<number | undefined>;
  /** Attempt to open a backing store recorded at a newer revision. */
  openNewerRevision(): Promise<NewerRevisionRefusal>;
  /** The stored schema revision. */
  readRevision(): Promise<number>;
  /** Raw attachment tables/stores for plaintext and count inspection. */
  inspectRawAttachmentStorage(): Promise<{
    readonly manifests: readonly Record<string, unknown>[];
    readonly records: readonly Record<string, unknown>[];
    readonly blobs: readonly Record<string, unknown>[];
  }>;
  /** Seed one raw orphan attachment set for a non-existent session. */
  seedOrphanAttachmentSet(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
  ): Promise<void>;
  /** Copy one attachment record + original blob under another identity key. */
  copyAttachmentRecordAndBlob(
    from: readonly [string, string, string],
    to: readonly [string, string, string],
  ): Promise<void>;
  /** Raw search-audit table/store rows for plaintext and shape inspection. */
  inspectRawSearchAuditStorage(): Promise<readonly Record<string, unknown>[]>;
  /** Copy one raw search-audit row under another identity key. */
  copySearchAuditRecord(
    from: readonly [string, string, string],
    to: readonly [string, string, string],
  ): Promise<void>;
}

// ---------------------------------------------------------------------------
// SQLite helpers
// ---------------------------------------------------------------------------

function sqliteSchemaStore(driver: SQLiteDriver): SchemaStore {
  return {
    transaction: (fn) =>
      driver.transaction((tx) =>
        fn({
          readMeta: async (key) => {
            // A fresh database has no meta table yet: that is "fresh", not an error.
            const table = await tx.get<{ name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            );
            if (table === undefined) {
              return undefined;
            }
            const row = await tx.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [
              key,
            ]);
            return row?.value;
          },
          writeMeta: async (key, value) => {
            await tx.run(
              'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
              [key, value],
            );
          },
          applyStep: async (step) => {
            for (const sql of step.sql) {
              await tx.exec(sql);
            }
          },
        }),
      ),
  };
}

interface SealedFields {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
}

async function sealWorkspace(vault: Vault, document: WorkspaceDocument): Promise<SealedFields> {
  const sealed = await vault.encrypt({
    plaintext: encodeUtf8(JSON.stringify(document)),
    aad: encodeRecordAad({
      kind: WORKSPACE_RECORD_KIND,
      id: document.workspace_id,
      revision: 1,
    }),
  });
  return { nonce: sealed.nonce, ciphertext: sealed.ciphertext, tag: sealed.tag };
}

// ---------------------------------------------------------------------------
// IndexedDB raw helpers (dump, load, revision probes)
// ---------------------------------------------------------------------------

function requestResult<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error);
    };
  });
}

function openRawDatabase(
  factory: IDBFactory,
  name: string,
  version?: number,
  upgrade?: (database: IDBDatabase, transaction: IDBTransaction) => void,
): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? factory.open(name) : factory.open(name, version);
    request.onupgradeneeded = () => {
      const transaction = request.transaction;
      if (transaction === null) {
        reject(new Error('The IndexedDB upgrade has no transaction.'));
        return;
      }
      try {
        upgrade?.(request.result, transaction);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    };
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error);
    };
    request.onblocked = () => {
      reject(new Error('The IndexedDB request is blocked by another connection.'));
    };
  });
}

function deleteRawDatabase(factory: IDBFactory, name: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = factory.deleteDatabase(name);
    request.onsuccess = () => {
      resolve();
    };
    request.onerror = () => {
      reject(request.error);
    };
    request.onblocked = () => {
      reject(new Error('The IndexedDB delete is blocked by another connection.'));
    };
  });
}

/** Create the stores and indexes for `revision` inside an upgrade transaction. */
function createSchemaStores(
  database: IDBDatabase,
  transaction: IDBTransaction,
  revision: number,
): void {
  for (const step of stepsBetween(0, revision)) {
    for (const spec of step.objectStores) {
      if (spec.keyPath === null) {
        throw new Error('An IndexedDB object store requires a key path.');
      }
      const store = database.createObjectStore(spec.name, {
        keyPath: spec.keyPath as string | string[],
      });
      for (const index of spec.indexes ?? []) {
        store.createIndex(index.name, index.keyPath as string | string[], {
          unique: index.unique === true,
        });
      }
    }
    for (const creation of step.indexes) {
      transaction
        .objectStore(creation.store)
        .createIndex(creation.index.name, creation.index.keyPath as string | string[], {
          unique: creation.index.unique === true,
        });
    }
  }
}

interface IdbIndexDump {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly unique: boolean;
  readonly multiEntry: boolean;
}

interface IdbStoreDump {
  readonly name: string;
  readonly keyPath: string | string[];
  readonly indexes: readonly IdbIndexDump[];
  readonly records: readonly unknown[];
}

interface IdbDump {
  readonly version: number;
  readonly stores: readonly IdbStoreDump[];
}

/** Dump every object store, its shape and every record. */
async function dumpDatabase(factory: IDBFactory, name: string): Promise<IdbDump> {
  const database = await openRawDatabase(factory, name);
  try {
    const stores: IdbStoreDump[] = [];
    for (const storeName of Array.from(database.objectStoreNames)) {
      const store = database.transaction(storeName, 'readonly').objectStore(storeName);
      if (store.keyPath === null) {
        throw new Error('An IndexedDB object store has no key path.');
      }
      const indexes: IdbIndexDump[] = Array.from(store.indexNames).map((indexName) => {
        const index = store.index(indexName);
        return {
          name: indexName,
          keyPath: index.keyPath,
          unique: index.unique,
          multiEntry: index.multiEntry,
        };
      });
      const records = await requestResult(store.getAll());
      stores.push({
        name: storeName,
        keyPath: store.keyPath as string | string[],
        indexes,
        records,
      });
    }
    return { version: database.version, stores };
  } finally {
    database.close();
  }
}

/** Load a dump into a fresh factory. */
async function loadDatabase(factory: IDBFactory, name: string, dump: IdbDump): Promise<void> {
  const database = await openRawDatabase(factory, name, dump.version, (upgrading) => {
    for (const storeDump of dump.stores) {
      const store = upgrading.createObjectStore(storeDump.name, { keyPath: storeDump.keyPath });
      for (const index of storeDump.indexes) {
        store.createIndex(index.name, index.keyPath, {
          unique: index.unique,
          multiEntry: index.multiEntry,
        });
      }
    }
  });
  try {
    for (const storeDump of dump.stores) {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(storeDump.name, 'readwrite');
        const store = transaction.objectStore(storeDump.name);
        for (const record of storeDump.records) {
          store.put(record);
        }
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
        transaction.onabort = () => {
          reject(transaction.error);
        };
      });
    }
  } finally {
    database.close();
  }
}

async function readIdbRevision(
  factory: IDBFactory,
  name: string,
): Promise<{ revision: number; version: number }> {
  const database = await openRawDatabase(factory, name);
  try {
    const row = await requestResult(
      database.transaction('meta', 'readonly').objectStore('meta').get(SCHEMA_REVISION_KEY),
    );
    const value = (row as { value?: unknown } | undefined)?.value;
    return { revision: Number(value), version: database.version };
  } finally {
    database.close();
  }
}

// ---------------------------------------------------------------------------
// Adapter implementation
// ---------------------------------------------------------------------------

class ConformanceStoreAdapter implements StoreAdapter {
  readonly kind: StoreAdapterKind;
  readonly #options: StoreAdapterOptions;
  readonly #backing: VaultBacking;
  #vault: Vault | undefined;
  #sqlite:
    | { readonly path: string; readonly driver: SQLiteDriver; readonly store: SqliteStore }
    | undefined;
  #idb:
    | { readonly name: string; readonly factory: IDBFactory; readonly store: IndexedDbStore }
    | undefined;
  #idbFactory: IDBFactory | undefined;

  constructor(kind: StoreAdapterKind, options: StoreAdapterOptions) {
    this.kind = kind;
    this.#options = options;
    this.#backing = createVaultBacking();
    this.#idbFactory = options.idbFactory;
  }

  get workspaces(): WorkspaceRepository {
    return this.#store();
  }

  get sessions(): SessionRepository {
    return this.#store();
  }

  get memories(): MemoryRepository {
    return this.#store();
  }

  get providers(): ProviderCatalogRepository {
    return this.#store().providerCatalog;
  }

  get secrets(): ProviderSecretRepository {
    return this.#store().providerSecrets;
  }

  get attachments(): AttachmentRepository {
    return this.#store().attachments;
  }

  get audits(): SearchAuditRepository {
    return this.#store().searchAudits;
  }

  async open(): Promise<void> {
    if (this.kind === 'sqlite') {
      const path = this.#options.databasePath;
      const createDriver = this.#options.createDriver;
      if (path === undefined || createDriver === undefined) {
        throw new Error('The sqlite conformance adapter needs databasePath and createDriver.');
      }
      const driver = createDriver(path);
      await driver.open();
      try {
        await openSchema(sqliteSchemaStore(driver));
        const vault = await this.#vaultInstance();
        this.#sqlite = {
          path,
          driver,
          store: createSqliteStore({
            driver,
            vault,
            encodeAad: encodeRecordAad,
            ...(this.#options.generateProjectId === undefined
              ? {}
              : { generateProjectId: this.#options.generateProjectId }),
          }),
        };
      } catch (error) {
        await driver.close();
        throw error;
      }
      return;
    }

    const name = this.#options.databaseName;
    const factory = this.#idbFactory;
    if (name === undefined || factory === undefined) {
      throw new Error('The indexeddb conformance adapter needs databaseName and idbFactory.');
    }
    const vault = await this.#vaultInstance();
    // SAFETY: the platform IDBFactory is structurally the minimal factory
    // surface the store declares; the cast only drops the full DOM request type.
    const store = createIndexedDbStore({
      factory: factory as unknown as IdbFactoryLike,
      name,
      vault,
      encodeAad: encodeRecordAad,
      ...(this.#options.generateProjectId === undefined
        ? {}
        : { generateProjectId: this.#options.generateProjectId }),
    });
    await store.open();
    this.#idb = { name, factory, store };
  }

  async close(): Promise<void> {
    const sqlite = this.#sqlite;
    this.#sqlite = undefined;
    if (sqlite !== undefined) {
      await sqlite.driver.close();
    }
    const idb = this.#idb;
    this.#idb = undefined;
    idb?.store.close();
    this.#vault = undefined;
  }

  async restart(mode: RestartMode): Promise<void> {
    if (this.kind === 'sqlite') {
      // SQLite keeps one durable file: both restart cases close and reopen it.
      await this.close();
      await this.open();
      return;
    }

    const current = this.#idb;
    if (current === undefined) {
      throw new Error('The conformance adapter is not open.');
    }
    await this.close();
    if (mode === 'warm') {
      this.#idbFactory = current.factory;
      await this.open();
      return;
    }

    const createIdbFactory = this.#options.createIdbFactory;
    if (createIdbFactory === undefined) {
      throw new Error('The indexeddb cold restart needs createIdbFactory.');
    }
    const dump = await dumpDatabase(current.factory, current.name);
    const fresh = createIdbFactory();
    await loadDatabase(fresh, current.name, dump);
    this.#idbFactory = fresh;
    await this.open();
  }

  async reopenFromRevision1(document: WorkspaceDocument): Promise<void> {
    await this.close();
    const vault = await this.#vaultInstance();
    const sealed = await sealWorkspace(vault, document);

    if (this.kind === 'sqlite') {
      const path = this.#options.databasePath;
      const createDriver = this.#options.createDriver;
      if (path === undefined || createDriver === undefined) {
        throw new Error('The sqlite conformance adapter needs databasePath and createDriver.');
      }
      rmSync(path, { force: true });
      const driver = createDriver(path);
      await driver.open();
      try {
        const firstStep = SCHEMA_STEPS[0];
        if (firstStep === undefined) {
          throw new Error('Revision 1 has no schema step.');
        }
        for (const sql of firstStep.sql) {
          await driver.exec(sql);
        }
        await driver.run('INSERT INTO meta(key, value) VALUES(?, ?)', [SCHEMA_REVISION_KEY, '1']);
        await driver.run(
          'INSERT INTO workspaces(workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)',
          [document.workspace_id, sealed.nonce, sealed.ciphertext, sealed.tag, 1],
        );
      } finally {
        await driver.close();
      }
    } else {
      const name = this.#requireIdbName();
      const factory = this.#requireIdbFactory();
      await deleteRawDatabase(factory, name);
      const database = await openRawDatabase(factory, name, 1, (upgrading, transaction) => {
        createSchemaStores(upgrading, transaction, 1);
        transaction.objectStore('meta').put({ key: SCHEMA_REVISION_KEY, value: '1' });
      });
      try {
        await new Promise<void>((resolve, reject) => {
          const transaction = database.transaction('workspaces', 'readwrite');
          transaction.objectStore('workspaces').put({
            workspace_id: document.workspace_id,
            ...sealed,
            revision: 1,
          });
          transaction.oncomplete = () => {
            resolve();
          };
          transaction.onerror = () => {
            reject(transaction.error);
          };
          transaction.onabort = () => {
            reject(transaction.error);
          };
        });
      } finally {
        database.close();
      }
    }

    await this.open();
  }

  async seedRawWorkspace(document: Record<string, unknown>, revision = 1): Promise<void> {
    const workspaceId = String(document['workspace_id']);
    const vault = await this.#vaultInstance();
    const sealed = await vault.encrypt({
      plaintext: encodeUtf8(JSON.stringify(document)),
      aad: encodeRecordAad({ kind: WORKSPACE_RECORD_KIND, id: workspaceId, revision }),
    });
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      await sqlite.driver.run(
        'INSERT INTO workspaces(workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?) ON CONFLICT(workspace_id) DO UPDATE SET nonce = excluded.nonce, ciphertext = excluded.ciphertext, tag = excluded.tag, revision = excluded.revision',
        [workspaceId, sealed.nonce, sealed.ciphertext, sealed.tag, revision],
      );
      return;
    }
    const name = this.#requireIdbName();
    const factory = this.#requireIdbFactory();
    const database = await openRawDatabase(factory, name);
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('workspaces', 'readwrite');
        transaction
          .objectStore('workspaces')
          .put({ workspace_id: workspaceId, ...sealed, revision });
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
        transaction.onabort = () => {
          reject(transaction.error);
        };
      });
    } finally {
      database.close();
    }
  }

  async workspaceRecordRevision(workspaceId: string): Promise<number | undefined> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      const row = await sqlite.driver.get<{ revision: number }>(
        'SELECT revision FROM workspaces WHERE workspace_id = ?',
        [workspaceId],
      );
      return row?.revision;
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      const record = await requestResult(
        database.transaction('workspaces', 'readonly').objectStore('workspaces').get(workspaceId),
      );
      return (record as { revision?: number } | undefined)?.revision;
    } finally {
      database.close();
    }
  }

  async openNewerRevision(): Promise<NewerRevisionRefusal> {
    await this.close();

    if (this.kind === 'sqlite') {
      const path = this.#options.databasePath;
      const createDriver = this.#options.createDriver;
      if (path === undefined || createDriver === undefined) {
        throw new Error('The sqlite conformance adapter needs databasePath and createDriver.');
      }
      rmSync(path, { force: true });
      const driver = createDriver(path);
      await driver.open();
      try {
        await openSchema(sqliteSchemaStore(driver));
        await driver.run('UPDATE meta SET value = ? WHERE key = ?', [
          String(CURRENT_SUPPORTED_REVISION + 1),
          SCHEMA_REVISION_KEY,
        ]);
      } finally {
        await driver.close();
      }

      let error: unknown;
      try {
        await this.open();
      } catch (caught) {
        error = caught;
      }

      const check = createDriver(path);
      await check.open();
      try {
        const row = await check.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [
          SCHEMA_REVISION_KEY,
        ]);
        return { error, storedRevision: Number(row?.value) };
      } finally {
        await check.close();
      }
    }

    const name = this.#requireIdbName();
    const factory = this.#requireIdbFactory();
    await deleteRawDatabase(factory, name);
    const newerRevision = CURRENT_SUPPORTED_REVISION + 1;
    const database = await openRawDatabase(
      factory,
      name,
      newerRevision,
      (upgrading, transaction) => {
        createSchemaStores(upgrading, transaction, CURRENT_SUPPORTED_REVISION);
        transaction
          .objectStore('meta')
          .put({ key: SCHEMA_REVISION_KEY, value: String(newerRevision) });
      },
    );
    database.close();

    let error: unknown;
    try {
      await this.open();
    } catch (caught) {
      error = caught;
    }
    const stored = await readIdbRevision(factory, name);
    return { error, storedRevision: stored.revision, storedVersion: stored.version };
  }

  async inspectRawAttachmentStorage(): Promise<{
    readonly manifests: readonly Record<string, unknown>[];
    readonly records: readonly Record<string, unknown>[];
    readonly blobs: readonly Record<string, unknown>[];
  }> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      const manifests = await sqlite.driver.all<Record<string, unknown>>(
        'SELECT * FROM attachment_manifests',
      );
      const records = await sqlite.driver.all<Record<string, unknown>>(
        'SELECT * FROM attachment_records',
      );
      const blobs = await sqlite.driver.all<Record<string, unknown>>(
        'SELECT * FROM attachment_blobs',
      );
      return { manifests, records, blobs };
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      const read = async (storeName: string): Promise<Record<string, unknown>[]> => {
        const transaction = database.transaction(storeName, 'readonly');
        return (await requestResult(transaction.objectStore(storeName).getAll())) as Record<
          string,
          unknown
        >[];
      };
      return {
        manifests: await read('attachment_manifests'),
        records: await read('attachment_records'),
        blobs: await read('attachment_blobs'),
      };
    } finally {
      database.close();
    }
  }

  async seedOrphanAttachmentSet(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
  ): Promise<void> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      await sqlite.driver.run(
        'INSERT INTO attachment_manifests(workspace_id, session_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
        [workspaceId, sessionId, new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3]), 1],
      );
      await sqlite.driver.run(
        'INSERT INTO attachment_records(workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [
          workspaceId,
          sessionId,
          attachmentId,
          new Uint8Array([4]),
          new Uint8Array([5]),
          new Uint8Array([6]),
          1,
        ],
      );
      await sqlite.driver.run(
        'INSERT INTO attachment_blobs(workspace_id, session_id, attachment_id, variant, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
        [
          workspaceId,
          sessionId,
          attachmentId,
          'original',
          new Uint8Array([7]),
          new Uint8Array([8]),
          new Uint8Array([9]),
          1,
        ],
      );
      return;
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(
          ['attachment_manifests', 'attachment_records', 'attachment_blobs'],
          'readwrite',
        );
        transaction.objectStore('attachment_manifests').put({
          workspace_id: workspaceId,
          session_id: sessionId,
          nonce: new Uint8Array([1]),
          ciphertext: new Uint8Array([2]),
          tag: new Uint8Array([3]),
          revision: 1,
        });
        transaction.objectStore('attachment_records').put({
          workspace_id: workspaceId,
          session_id: sessionId,
          attachment_id: attachmentId,
          nonce: new Uint8Array([4]),
          ciphertext: new Uint8Array([5]),
          tag: new Uint8Array([6]),
          revision: 1,
        });
        transaction.objectStore('attachment_blobs').put({
          workspace_id: workspaceId,
          session_id: sessionId,
          attachment_id: attachmentId,
          variant: 'original',
          nonce: new Uint8Array([7]),
          ciphertext: new Uint8Array([8]),
          tag: new Uint8Array([9]),
          revision: 1,
        });
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
        transaction.onabort = () => {
          reject(transaction.error);
        };
      });
    } finally {
      database.close();
    }
  }

  async copyAttachmentRecordAndBlob(
    from: readonly [string, string, string],
    to: readonly [string, string, string],
  ): Promise<void> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      const record = await sqlite.driver.get<{
        nonce: Uint8Array;
        ciphertext: Uint8Array;
        tag: Uint8Array;
        revision: number;
      }>(
        'SELECT nonce, ciphertext, tag, revision FROM attachment_records WHERE workspace_id = ? AND session_id = ? AND attachment_id = ?',
        [...from],
      );
      const blob = await sqlite.driver.get<{
        nonce: Uint8Array;
        ciphertext: Uint8Array;
        tag: Uint8Array;
        revision: number;
      }>(
        "SELECT nonce, ciphertext, tag, revision FROM attachment_blobs WHERE workspace_id = ? AND session_id = ? AND attachment_id = ? AND variant = 'original'",
        [...from],
      );
      if (record === undefined || blob === undefined) {
        throw new Error('The source attachment rows are missing.');
      }
      await sqlite.driver.run(
        'INSERT INTO attachment_records(workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [to[0], to[1], to[2], record.nonce, record.ciphertext, record.tag, record.revision],
      );
      await sqlite.driver.run(
        'INSERT INTO attachment_blobs(workspace_id, session_id, attachment_id, variant, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?)',
        [to[0], to[1], to[2], 'original', blob.nonce, blob.ciphertext, blob.tag, blob.revision],
      );
      return;
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(
          ['attachment_records', 'attachment_blobs'],
          'readwrite',
        );
        const records = transaction.objectStore('attachment_records');
        const blobs = transaction.objectStore('attachment_blobs');
        const recordRequest = records.get([...from]);
        recordRequest.onsuccess = () => {
          const record = recordRequest.result as Record<string, unknown>;
          records.put({ ...record, workspace_id: to[0], session_id: to[1], attachment_id: to[2] });
          const blobRequest = blobs.get([...from, 'original']);
          blobRequest.onsuccess = () => {
            const blob = blobRequest.result as Record<string, unknown>;
            blobs.put({
              ...blob,
              workspace_id: to[0],
              session_id: to[1],
              attachment_id: to[2],
            });
          };
        };
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
        transaction.onabort = () => {
          reject(transaction.error);
        };
      });
    } finally {
      database.close();
    }
  }

  async inspectRawSearchAuditStorage(): Promise<readonly Record<string, unknown>[]> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      return sqlite.driver.all<Record<string, unknown>>('SELECT * FROM search_audits');
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      const transaction = database.transaction('search_audits', 'readonly');
      return (await requestResult(transaction.objectStore('search_audits').getAll())) as Record<
        string,
        unknown
      >[];
    } finally {
      database.close();
    }
  }

  async copySearchAuditRecord(
    from: readonly [string, string, string],
    to: readonly [string, string, string],
  ): Promise<void> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The sqlite conformance adapter is not open.');
      }
      const row = await sqlite.driver.get<{
        nonce: Uint8Array;
        ciphertext: Uint8Array;
        tag: Uint8Array;
        revision: number;
      }>(
        'SELECT nonce, ciphertext, tag, revision FROM search_audits WHERE workspace_id = ? AND session_id = ? AND turn_ref = ?',
        [...from],
      );
      if (row === undefined) {
        throw new Error('The source search-audit row is missing.');
      }
      await sqlite.driver.run(
        'INSERT INTO search_audits(workspace_id, session_id, turn_ref, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?)',
        [to[0], to[1], to[2], row.nonce, row.ciphertext, row.tag, row.revision],
      );
      return;
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The indexeddb conformance adapter is not open.');
    }
    const database = await openRawDatabase(idb.factory, idb.name);
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction(['search_audits'], 'readwrite');
        const store = transaction.objectStore('search_audits');
        const request = store.get([...from]);
        request.onsuccess = () => {
          store.put({
            ...(request.result as Record<string, unknown>),
            workspace_id: to[0],
            session_id: to[1],
            turn_ref: to[2],
          });
        };
        transaction.oncomplete = () => {
          resolve();
        };
        transaction.onerror = () => {
          reject(transaction.error);
        };
        transaction.onabort = () => {
          reject(transaction.error);
        };
      });
    } finally {
      database.close();
    }
  }

  async readRevision(): Promise<number> {
    if (this.kind === 'sqlite') {
      const sqlite = this.#sqlite;
      if (sqlite === undefined) {
        throw new Error('The conformance adapter is not open.');
      }
      const row = await sqlite.driver.get<{ value: string }>(
        'SELECT value FROM meta WHERE key = ?',
        [SCHEMA_REVISION_KEY],
      );
      return Number(row?.value);
    }
    const idb = this.#idb;
    if (idb === undefined) {
      throw new Error('The conformance adapter is not open.');
    }
    return (await readIdbRevision(idb.factory, idb.name)).revision;
  }

  #store(): SqliteStore | IndexedDbStore {
    const store = this.#sqlite?.store ?? this.#idb?.store;
    if (store === undefined) {
      throw new Error('The conformance adapter is not open.');
    }
    return store;
  }

  async #vaultInstance(): Promise<Vault> {
    if (this.#vault === undefined) {
      this.#vault = await openVault(this.#backing);
    }
    return this.#vault;
  }

  #requireIdbName(): string {
    const name = this.#options.databaseName;
    if (name === undefined) {
      throw new Error('The indexeddb conformance adapter needs databaseName.');
    }
    return name;
  }

  #requireIdbFactory(): IDBFactory {
    const factory = this.#idbFactory;
    if (factory === undefined) {
      throw new Error('The indexeddb conformance adapter needs idbFactory.');
    }
    return factory;
  }
}

/**
 * Construct a conformance adapter.
 *
 * The vault, AAD encoder and store are wired here for both kinds; `options`
 * only carries the platform primitives.
 */
export function createStoreAdapter(
  kind: StoreAdapterKind,
  options: StoreAdapterOptions,
): StoreAdapter {
  return new ConformanceStoreAdapter(kind, options);
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_C = '33333333-3333-4333-8333-333333333333';

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const T3 = '2026-01-01T00:02:00.000Z';
const T4 = '2026-01-01T00:03:00.000Z';

const DEFAULT_PROJECT_ID = '44444444-4444-4444-8444-444444444444';
const SECOND_PROJECT_ID = '55555555-5555-4555-8555-555555555555';
const LEGACY_PROJECT_ID = '66666666-6666-4666-8666-666666666666';

function project(name: string, id: string = DEFAULT_PROJECT_ID, archived = false): JsonRecord {
  return {
    id,
    name,
    archived,
    instructions: { agentsMd: null, notes: null },
  };
}

type JsonRecord = Record<string, unknown>;

function workspaceDocument(id: string, overrides: Record<string, unknown> = {}): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: id,
    name: 'Conformance workspace',
    instructions: { agentsMd: 'Conformance agents', notes: 'Conformance notes' },
    systemPrompt: 'Conformance system prompt',
    projects: [project('My chats')],
    defaultProjectId: DEFAULT_PROJECT_ID,
    lastActiveProjectId: DEFAULT_PROJECT_ID,
    ...overrides,
  });
  if (!result.ok) {
    throw new Error('invalid workspace fixture');
  }
  return result.value;
}

interface MessageFixture {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly now: string;
}

function sessionPayload(
  workspaceId: string,
  sessionId: string,
  createdAt: string,
  messages: readonly MessageFixture[] = [],
): { readonly text: string; readonly title: string } {
  let document = createSessionPayload({ workspaceId, sessionId, createdAt });
  for (const message of messages) {
    document = appendMessage(document, message);
  }
  const encoded = encodeSessionPayload(document);
  if (!encoded.ok) {
    throw new Error('invalid session fixture');
  }
  return { text: encoded.value, title: sessionTitle(document) };
}

async function indexEntry(
  adapter: StoreAdapter,
  workspaceId: string,
  sessionId: string,
): Promise<SessionIndexEntry | undefined> {
  const workspace = await adapter.workspaces.get(workspaceId);
  return workspace.document.sessionIndex.find((entry) => entry.id === sessionId);
}

const SECRET_REF_A = 'sref_conformanceSecretRefA1234' as SecretRef;
const SECRET_REF_B = 'sref_conformanceSecretRefB1234' as SecretRef;

function catalogDocument(name = 'Conformance provider'): ConfigCatalog {
  const result = parseConfigCatalogDocument({
    schemaVersion: 1,
    providers: [
      {
        id: 'provider-a',
        name,
        baseUrl: 'https://api.example.com',
        api: 'openai-completions',
      },
    ],
    models: [],
  });
  if (!result.ok) {
    throw new Error('invalid catalog fixture');
  }
  return result.value;
}

// ---------------------------------------------------------------------------
// The suite
// ---------------------------------------------------------------------------

/**
 * Run the shared behavioural suite.
 *
 * `createAdapter` is called once per case and must return a fresh, empty
 * backing store (a new SQLite file or a new IndexedDB database name).
 */
export function runStoreConformance(label: string, createAdapter: () => StoreAdapter): void {
  describe(`store conformance (${label})`, () => {
    let adapter: StoreAdapter;

    beforeEach(async () => {
      adapter = createAdapter();
      await adapter.open();
    });

    afterEach(async () => {
      await adapter.close();
    });

    it('supports workspace and session CRUD', async () => {
      const document = workspaceDocument(WORKSPACE_A);
      const created = await adapter.workspaces.create(document);
      expect(created).toEqual({ document, revision: 1 });
      expect(await adapter.workspaces.get(WORKSPACE_A)).toEqual(created);
      expect((await adapter.workspaces.list()).map((entry) => entry.document.workspace_id)).toEqual(
        [WORKSPACE_A],
      );

      const renamed = workspaceDocument(WORKSPACE_A, { name: 'Renamed workspace' });
      const updated = await adapter.workspaces.update(renamed, 1);
      expect(updated.revision).toBe(2);
      expect((await adapter.workspaces.get(WORKSPACE_A)).document.name).toBe('Renamed workspace');

      const first = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'First question', now: T1 },
      ]);
      const session = await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: first.text,
        now: T1,
      });
      expect(session.revision).toBe(1);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(first.text);
      expect(await indexEntry(adapter, WORKSPACE_A, SESSION_A)).toEqual({
        id: SESSION_A,
        title: first.title,
        updatedAt: T1,
        archived: false,
        projectId: document.defaultProjectId,
      });

      const renamedSession = await adapter.sessions.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 1,
        now: T2,
        title: 'Custom title',
      });
      expect(renamedSession.revision).toBe(2);
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.title).toBe('Custom title');

      const archived = await adapter.sessions.setSessionArchived({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 2,
        now: T3,
        archived: true,
      });
      expect(archived.revision).toBe(3);
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.archived).toBe(true);

      const second = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'First question', now: T1 },
        { role: 'assistant', text: 'First answer', now: T4 },
      ]);
      const appended = await adapter.sessions.appendMessage({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 3,
        now: T4,
        payload: second.text,
      });
      expect(appended.revision).toBe(4);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(second.text);

      await adapter.sessions.deleteSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 4,
      });
      await expect(adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).rejects.toBeInstanceOf(
        NotFound,
      );
      expect(await adapter.sessions.listSessions(WORKSPACE_A)).toEqual([]);

      const current = await adapter.workspaces.get(WORKSPACE_A);
      await adapter.workspaces.delete(WORKSPACE_A, current.revision);
      await expect(adapter.workspaces.get(WORKSPACE_A)).rejects.toBeInstanceOf(NotFound);
      expect(await adapter.workspaces.list()).toEqual([]);
    });

    it('records the canonical last destination on create and append without changing payload bytes', async () => {
      const workspace = workspaceDocument(WORKSPACE_A);
      await adapter.workspaces.create(workspace);
      const firstPath = JSON.stringify([
        'https://home.example.org/v1',
        'openai-completions',
        'custom-openai',
        null,
      ]);
      const secondPath = JSON.stringify([
        'https://paid.example.org/v1',
        'openai-completions',
        'custom-openai',
        null,
      ]);
      const first = sessionPayload(WORKSPACE_A, SESSION_A, T1);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: first.text,
        now: T1,
        destination: firstPath,
      });
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.lastDestination).toBe(firstPath);

      const second = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'hello', now: T2 },
      ]);
      await adapter.sessions.appendMessage({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 1,
        now: T2,
        payload: second.text,
        destination: secondPath,
      });
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.lastDestination).toBe(secondPath);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(second.text);

      const current = await adapter.workspaces.get(WORKSPACE_A);
      await adapter.workspaces.delete(WORKSPACE_A, current.revision);
    });

    it('persists and restores session model/thinking change entries across both restarts', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
      let payload = createSessionPayload({
        sessionId: SESSION_A,
        workspaceId: WORKSPACE_A,
        createdAt: T1,
      });
      payload = appendMessage(payload, { role: 'user', text: 'choose native thinking', now: T1 });
      payload = appendModelChange(payload, {
        provider: 'provider-a',
        modelId: 'vendor/model',
        now: T2,
      });
      payload = appendThinkingLevelChange(payload, { thinkingLevel: 'xhigh', now: T2 });
      const encoded = encodeSessionPayload(payload);
      if (!encoded.ok) throw new Error('invalid change payload');
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: encoded.value,
        now: T1,
      });
      for (const mode of ['warm', 'cold'] as const) {
        await adapter.restart(mode);
        const stored = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
        expect(stored.payload).toBe(encoded.value);
        const decoded = decodeSessionPayload(stored.payload);
        if (!decoded.ok) throw new Error('decoded change payload invalid');
        expect(sessionModelSelection(decoded.value)).toMatchObject({
          model: { provider: 'provider-a', model: 'vendor/model' },
          thinking: { enabled: true, level: 'xhigh' },
        });
      }
    });

    it('keeps context out of titles and preserves renames through a real chat payload (1.4)', async () => {
      const workspace = workspaceDocument(WORKSPACE_A);
      await adapter.workspaces.create(workspace);

      const chat = createChatSession({
        workspace,
        catalog: UNCONFIGURED_PROVIDER_CATALOG,
        useCaseId: 'researcher',
        sessionId: SESSION_A,
        createdAt: T1,
        memory: {
          text: '<<<MEMORY_DATA>>>\nremembered context\n<<<END_MEMORY_DATA>>>',
          included: 1,
          bytes: 64,
          truncated: false,
          unreadable: 0,
        },
      });
      const encoded = encodeSessionPayload(chat.payload);
      if (!encoded.ok) {
        throw new Error('chat payload did not encode');
      }
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: encoded.value,
        now: T1,
      });

      // Notes and memory are stored context entries, not user-authored turns.
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.title).toBe(
        SESSION_TITLE_FALLBACK,
      );
      const stored = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
      expect(stored.payload).toBe(encoded.value);
      const decoded = decodeSessionPayload(stored.payload);
      if (!decoded.ok) {
        throw new Error('stored payload did not decode');
      }
      expect(sessionContextEntryIds(decoded.value)).toHaveLength(2);
      expect(sessionAssistantIdentity(decoded.value)).toEqual({ id: 'researcher', version: 1 });

      // A person typing the context delimiter is still an ordinary authored turn.
      const typedText = `${WORKSPACE_DATA_BEGIN} my own notes`;
      const typedPayload = appendMessage(decoded.value, {
        role: 'user',
        text: typedText,
        now: T2,
      });
      const typedEncoded = encodeSessionPayload(typedPayload);
      if (!typedEncoded.ok) {
        throw new Error('typed payload did not encode');
      }
      await adapter.sessions.appendMessage({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 1,
        now: T2,
        payload: typedEncoded.value,
      });
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.title).toBe(typedText);

      await adapter.sessions.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 2,
        now: T3,
        title: 'Manual family chat',
      });
      const withReply = appendMessage(typedPayload, {
        role: 'assistant',
        text: 'A bounded reply',
        now: T4,
      });
      const replyEncoded = encodeSessionPayload(withReply);
      if (!replyEncoded.ok) {
        throw new Error('reply payload did not encode');
      }
      await adapter.sessions.appendMessage({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 3,
        now: T4,
        payload: replyEncoded.value,
      });
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.title).toBe('Manual family chat');
    });

    it('reads legacy payloads and refuses newer or malformed session metadata (1.4)', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));

      const legacy = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Legacy title', now: T1 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: legacy.text,
        now: T1,
      });
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.title).toBe('Legacy title');

      const base = createSessionPayload({
        sessionId: SESSION_B,
        workspaceId: WORKSPACE_A,
        createdAt: T1,
      });
      const newerHeader = {
        ...base.header,
        piMobile: {
          schemaVersion: 2,
          contextEntryIds: [],
          assistant: { id: 'general', version: 1 },
        },
      } as typeof base.header;
      const newer = encodeSessionPayload({ header: newerHeader, entries: [] });
      if (!newer.ok) {
        throw new Error('newer metadata payload did not encode');
      }
      await expect(
        adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_B,
          payload: newer.value,
          now: T1,
        }),
      ).rejects.toThrow(/metadata/i);
      await expect(adapter.sessions.getSession(WORKSPACE_A, SESSION_B)).rejects.toBeInstanceOf(
        NotFound,
      );

      const badHeader = {
        ...base.header,
        piMobile: {
          schemaVersion: 1,
          contextEntryIds: [],
          assistant: { id: 'general', version: 1 },
          injected: true,
        },
      } as typeof base.header;
      const malformed = encodeSessionPayload({ header: badHeader, entries: [] });
      if (!malformed.ok) {
        throw new Error('malformed metadata payload did not encode');
      }
      await expect(
        adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: 'session-metadata-bad',
          payload: malformed.value,
          now: T1,
        }),
      ).rejects.toThrow(/metadata/i);
    });

    it('orders the session index by updatedAt DESC then id ASC', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));

      const create = async (sessionId: string, now: string): Promise<void> => {
        await adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId,
          payload: sessionPayload(WORKSPACE_A, sessionId, now).text,
          now,
        });
      };
      await create(SESSION_C, T2);
      await create(SESSION_A, T2);
      await create(SESSION_B, T1);

      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_A,
        SESSION_C,
        SESSION_B,
      ]);

      const page = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 1,
        limit: 1,
      });
      expect(page.items.map((entry) => entry.id)).toEqual([SESSION_C]);
      expect(page.total).toBe(3);
      expect(page.hasMore).toBe(true);

      await adapter.sessions.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        expectedRevision: 1,
        now: T3,
        title: 'Moved',
      });
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_B,
        SESSION_A,
        SESSION_C,
      ]);
    });

    it('isolates workspaces', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_B));
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_C));

      const alpha = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Alpha workspace question', now: T1 },
      ]);
      const beta = sessionPayload(WORKSPACE_B, SESSION_A, T1, [
        { role: 'user', text: 'Beta workspace question', now: T1 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: alpha.text,
        now: T1,
      });
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_B,
        sessionId: SESSION_A,
        payload: beta.text,
        now: T1,
      });

      expect(
        (await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.title),
      ).toEqual([alpha.title]);
      expect(
        (await adapter.sessions.listSessions(WORKSPACE_B)).map((entry) => entry.title),
      ).toEqual([beta.title]);
      expect(await adapter.sessions.listSessions(WORKSPACE_C)).toEqual([]);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(alpha.text);
      expect((await adapter.sessions.getSession(WORKSPACE_B, SESSION_A)).payload).toBe(beta.text);
      await expect(adapter.sessions.getSession(WORKSPACE_C, SESSION_A)).rejects.toBeInstanceOf(
        NotFound,
      );
    });

    it('rejects duplicate records and stale revisions with Conflict', async () => {
      const document = workspaceDocument(WORKSPACE_A);
      await adapter.workspaces.create(document);
      await expect(adapter.workspaces.create(document)).rejects.toBeInstanceOf(Conflict);

      await adapter.workspaces.update(workspaceDocument(WORKSPACE_A, { name: 'Second' }), 1);
      await expect(adapter.workspaces.update(document, 1)).rejects.toBeInstanceOf(Conflict);
      await expect(adapter.workspaces.delete(WORKSPACE_A, 1)).rejects.toBeInstanceOf(Conflict);

      const payload = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'First question', now: T1 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: payload.text,
        now: T1,
      });
      await expect(
        adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          payload: payload.text,
          now: T2,
        }),
      ).rejects.toBeInstanceOf(Conflict);

      const beforeSession = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
      const beforeIndex = await indexEntry(adapter, WORKSPACE_A, SESSION_A);
      await expect(
        adapter.sessions.renameSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 99,
          now: T2,
          title: 'Stale',
        }),
      ).rejects.toBeInstanceOf(Conflict);
      await expect(
        adapter.sessions.deleteSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 99,
        }),
      ).rejects.toBeInstanceOf(Conflict);
      expect(await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).toEqual(beforeSession);
      expect(await indexEntry(adapter, WORKSPACE_A, SESSION_A)).toEqual(beforeIndex);
    });

    it('raises the workspace revision on every session mutation and rejects stale workspace writes', async () => {
      // 1.2 conformance: a shell that captured workspace revision R before a
      // session mutation must learn the write is stale. Every session
      // mutation (create, append, rename, archive, delete) rewrites the
      // workspace document's session index and raises its revision, so a
      // later `update` built on R returns `Conflict` — never a silent
      // overwrite — while a re-read-then-patch of a disjoint field succeeds
      // and carries the COMPLETE session index.
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));

      const mutationRound = async (
        label: string,
        revisionBefore: number,
        mutate: () => Promise<unknown>,
      ): Promise<number> => {
        const captured = await adapter.workspaces.get(WORKSPACE_A);
        expect(captured.revision).toBe(revisionBefore);

        await mutate();

        const after = await adapter.workspaces.get(WORKSPACE_A);
        expect(after.revision).toBe(revisionBefore + 1);

        // A write still based on the captured revision R is a Conflict and
        // changes nothing stored.
        await expect(
          adapter.workspaces.update(
            { ...captured.document, name: `${label} stale overwrite` },
            captured.revision,
          ),
        ).rejects.toBeInstanceOf(Conflict);
        expect(await adapter.workspaces.get(WORKSPACE_A)).toEqual(after);

        // A validated re-read-then-patch of a disjoint field succeeds and
        // provably preserves the whole session index of the re-read document.
        const patched = await adapter.workspaces.update(
          { ...after.document, name: `${label} patched name` },
          after.revision,
        );
        expect(patched.revision).toBe(revisionBefore + 2);
        expect(patched.document.sessionIndex).toEqual(after.document.sessionIndex);
        expect(patched.document.sessionIndex.length).toBeGreaterThan(0);
        return revisionBefore + 2;
      };

      const first = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Revision round question', now: T1 },
      ]);
      let revision = await mutationRound('create', 1, () =>
        adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          payload: first.text,
          now: T1,
        }),
      );

      const second = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Revision round question', now: T1 },
        { role: 'assistant', text: 'Revision round answer', now: T2 },
      ]);
      revision = await mutationRound('append', revision, () =>
        adapter.sessions.appendMessage({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 1,
          now: T2,
          payload: second.text,
        }),
      );

      revision = await mutationRound('rename', revision, () =>
        adapter.sessions.renameSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 2,
          now: T3,
          title: 'Revision round title',
        }),
      );

      revision = await mutationRound('archive', revision, () =>
        adapter.sessions.setSessionArchived({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 3,
          now: T4,
          archived: true,
        }),
      );

      // Delete removes the session row and its index entry, and raises the
      // workspace revision one final time.
      const beforeDelete = await adapter.workspaces.get(WORKSPACE_A);
      expect(beforeDelete.revision).toBe(revision);
      await adapter.sessions.deleteSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 4,
      });
      revision = revision + 1;
      const afterDelete1 = await adapter.workspaces.get(WORKSPACE_A);
      expect(afterDelete1.revision).toBe(revision);
      await expect(
        adapter.workspaces.update(
          { ...beforeDelete.document, name: 'delete stale overwrite' },
          beforeDelete.revision,
        ),
      ).rejects.toBeInstanceOf(Conflict);
      expect(await adapter.workspaces.get(WORKSPACE_A)).toEqual(afterDelete1);

      // A deleted record stays deleted: a disjoint re-read-then-patch after
      // the delete cannot resurrect it — the row is gone, the index entry is
      // gone, and it stays gone across the patch.
      const afterDelete = await adapter.workspaces.get(WORKSPACE_A);
      expect(afterDelete.document.sessionIndex).toEqual([]);
      const patchedAfterDelete = await adapter.workspaces.update(
        { ...afterDelete.document, name: 'patched after delete' },
        afterDelete.revision,
      );
      expect(patchedAfterDelete.document.sessionIndex).toEqual([]);
      await expect(adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).rejects.toBeInstanceOf(
        NotFound,
      );
      expect(await adapter.sessions.listSessions(WORKSPACE_A)).toEqual([]);
    });

    it('survives a warm restart', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
      const payload = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Warm restart question', now: T2 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: payload.text,
        now: T1,
      });
      const workspaceBefore = (await adapter.workspaces.get(WORKSPACE_A)).document;

      await adapter.restart('warm');

      expect((await adapter.workspaces.get(WORKSPACE_A)).document).toEqual(workspaceBefore);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(
        payload.text,
      );
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_A,
      ]);

      const second = sessionPayload(WORKSPACE_A, SESSION_B, T3);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: second.text,
        now: T3,
      });
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_B,
        SESSION_A,
      ]);
    });

    it('survives a cold restart', async () => {
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
      const payload = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Cold restart question', now: T2 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: payload.text,
        now: T1,
      });
      const workspaceBefore = (await adapter.workspaces.get(WORKSPACE_A)).document;

      await adapter.restart('cold');

      expect((await adapter.workspaces.get(WORKSPACE_A)).document).toEqual(workspaceBefore);
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(
        payload.text,
      );
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_A,
      ]);

      const second = sessionPayload(WORKSPACE_A, SESSION_B, T3);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: second.text,
        now: T3,
      });
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_B,
        SESSION_A,
      ]);
    });

    it('stores the provider catalog with optimistic revisions', async () => {
      const providers = adapter.providers;
      expect(await providers.get()).toBeNull();

      const first = catalogDocument('First provider');
      const created = await providers.put(first, null);
      expect(created).toEqual({ catalog: first, revision: 1 });
      expect(await providers.get()).toEqual(created);
      await expect(providers.put(first, null)).rejects.toBeInstanceOf(Conflict);

      const second = catalogDocument('Second provider');
      const updated = await providers.put(second, 1);
      expect(updated).toEqual({ catalog: second, revision: 2 });
      expect((await providers.get())?.catalog).toEqual(second);

      // A stale revision never overwrites the newer write.
      await expect(providers.put(first, 1)).rejects.toBeInstanceOf(Conflict);
      await expect(providers.put(first, 99)).rejects.toBeInstanceOf(Conflict);
      expect((await providers.get())?.catalog).toEqual(second);
    });

    it('stores provider secrets with explicit revisions and opaque refs', async () => {
      const secrets = adapter.secrets;
      const secretA = encodeUtf8('sk-test-not-a-real-secret-a');
      const secretB = encodeUtf8('sk-test-not-a-real-secret-b');
      const secretC = encodeUtf8('sk-test-not-a-real-secret-c');

      expect(await secrets.listRefs()).toEqual([]);
      await expect(secrets.get(SECRET_REF_A)).rejects.toBeInstanceOf(NotFound);

      expect(await secrets.put(SECRET_REF_A, secretA, null)).toBe(1);
      expect(await secrets.get(SECRET_REF_A)).toEqual({
        ref: SECRET_REF_A,
        secret: secretA,
        revision: 1,
      });
      await expect(secrets.put(SECRET_REF_A, secretC, null)).rejects.toBeInstanceOf(Conflict);

      expect(await secrets.put(SECRET_REF_A, secretB, 1)).toBe(2);
      // A stale revision is a Conflict and the stored row stays at revision 2.
      await expect(secrets.put(SECRET_REF_A, secretC, 1)).rejects.toBeInstanceOf(Conflict);
      expect(await secrets.get(SECRET_REF_A)).toEqual({
        ref: SECRET_REF_A,
        secret: secretB,
        revision: 2,
      });

      // Refs are independent rows, and listRefs returns only the opaque ids.
      expect(await secrets.put(SECRET_REF_B, secretA, null)).toBe(1);
      expect(await secrets.listRefs()).toEqual([SECRET_REF_A, SECRET_REF_B]);
      for (const ref of await secrets.listRefs()) {
        expect(ref).not.toContain('sk-test');
      }

      await expect(secrets.delete(SECRET_REF_A, 1)).rejects.toBeInstanceOf(Conflict);
      expect((await secrets.get(SECRET_REF_A)).revision).toBe(2);
      await secrets.delete(SECRET_REF_A, 2);
      await expect(secrets.get(SECRET_REF_A)).rejects.toBeInstanceOf(NotFound);
      expect(await secrets.listRefs()).toEqual([SECRET_REF_B]);
    });

    it('keeps both provider records after a failed optimistic write', async () => {
      const catalog = await adapter.providers.put(catalogDocument('Race'), null);
      const original = encodeUtf8('sk-test-not-a-real-secret-original');
      const winner = encodeUtf8('sk-test-not-a-real-secret-winner');
      await adapter.secrets.put(SECRET_REF_A, original, null);

      // Win revision 2, then lose a write that still expects revision 1.
      await adapter.secrets.put(SECRET_REF_A, winner, 1);
      await expect(
        adapter.secrets.put(SECRET_REF_A, encodeUtf8('sk-test-not-a-real-secret-stale'), 1),
      ).rejects.toBeInstanceOf(Conflict);

      expect(await adapter.providers.get()).toEqual(catalog);
      expect(await adapter.secrets.get(SECRET_REF_A)).toEqual({
        ref: SECRET_REF_A,
        secret: winner,
        revision: 2,
      });
    });

    it('survives a restart with provider records', async () => {
      const catalog = await adapter.providers.put(catalogDocument('Restart'), null);
      const secret = encodeUtf8('sk-test-not-a-real-secret-restart');
      expect(await adapter.secrets.put(SECRET_REF_A, secret, null)).toBe(1);

      await adapter.restart('warm');
      expect(await adapter.providers.get()).toEqual(catalog);
      expect((await adapter.secrets.get(SECRET_REF_A)).secret).toEqual(secret);
      expect(await adapter.secrets.put(SECRET_REF_A, secret, 1)).toBe(2);

      await adapter.restart('cold');
      expect((await adapter.providers.get())?.revision).toBe(1);
      expect((await adapter.secrets.get(SECRET_REF_A)).revision).toBe(2);
    });

    it('migrates a revision 1 database to the current revision', async () => {
      const document = workspaceDocument(WORKSPACE_A);
      await adapter.reopenFromRevision1(document);

      expect(await adapter.readRevision()).toBe(CURRENT_SUPPORTED_REVISION);
      expect((await adapter.workspaces.get(WORKSPACE_A)).document).toEqual(document);

      // The v2 memory store/table and the workspace indexes exist: sessions work.
      const payload = sessionPayload(WORKSPACE_A, SESSION_A, T1);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: payload.text,
        now: T1,
      });
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(
        payload.text,
      );
    });

    it('refuses a newer database revision', async () => {
      const refusal = await adapter.openNewerRevision();
      expect(refusal.error).toBeInstanceOf(UnsupportedSchemaVersion);
      expect(refusal.storedRevision).toBe(CURRENT_SUPPORTED_REVISION + 1);
      if (refusal.storedVersion !== undefined) {
        expect(refusal.storedVersion).toBe(CURRENT_SUPPORTED_REVISION + 1);
      }
    });

    it('stores project metadata with exactly one membership per session and optimistic revisions', async () => {
      const document = workspaceDocument(WORKSPACE_A, {
        projects: [
          project('My chats', DEFAULT_PROJECT_ID),
          project('School', SECOND_PROJECT_ID, false),
          project('School', '77777777-7777-4777-8777-777777777777', true),
        ],
        lastActiveProjectId: SECOND_PROJECT_ID,
      });
      const created = await adapter.workspaces.create(document);
      expect(created.document.projects).toHaveLength(3);
      expect(created.document.projects.map((entry) => entry.name)).toEqual([
        'My chats',
        'School',
        'School',
      ]);
      expect(created.document.projects[2]?.archived).toBe(true);
      expect(created.document.lastActiveProjectId).toBe(SECOND_PROJECT_ID);

      const defaultSession = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Default project chat', now: T1 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: defaultSession.text,
        now: T1,
      });
      const schoolSession = sessionPayload(WORKSPACE_A, SESSION_B, T2, [
        { role: 'user', text: 'School project chat', now: T2 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: schoolSession.text,
        now: T2,
        projectId: SECOND_PROJECT_ID,
      });
      await adapter.sessions.setSessionArchived({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 1,
        now: T3,
        archived: true,
      });

      const stored = await adapter.workspaces.get(WORKSPACE_A);
      expect(stored.document.sessionIndex.map((entry) => entry.id)).toEqual([SESSION_A, SESSION_B]);
      expect(stored.document.sessionIndex.map((entry) => entry.projectId)).toEqual([
        DEFAULT_PROJECT_ID,
        SECOND_PROJECT_ID,
      ]);
      expect(stored.document.sessionIndex[0]?.archived).toBe(true);

      // Stale project metadata writes fail with Conflict and preserve the row.
      await expect(
        adapter.workspaces.update(
          {
            ...stored.document,
            lastActiveProjectId: DEFAULT_PROJECT_ID,
          },
          created.revision,
        ),
      ).rejects.toBeInstanceOf(Conflict);
      expect((await adapter.workspaces.get(WORKSPACE_A)).document.lastActiveProjectId).toBe(
        SECOND_PROJECT_ID,
      );

      // A valid project update persists atomically against the current revision.
      const updated = await adapter.workspaces.update(
        {
          ...stored.document,
          lastActiveProjectId: DEFAULT_PROJECT_ID,
          projects: stored.document.projects.map((entry) =>
            entry.id === SECOND_PROJECT_ID ? { ...entry, archived: true } : entry,
          ),
        },
        stored.revision,
      );
      expect(updated.revision).toBe(stored.revision + 1);
      expect(updated.document.lastActiveProjectId).toBe(DEFAULT_PROJECT_ID);
      expect(
        updated.document.projects.find((entry) => entry.id === SECOND_PROJECT_ID)?.archived,
      ).toBe(true);

      // Invalid references and duplicate project ids are refused closed.
      await expect(
        adapter.workspaces.update(
          { ...updated.document, defaultProjectId: '99999999-9999-4999-8999-999999999999' },
          updated.revision,
        ),
      ).rejects.toThrow(/invalid/i);
      await expect(
        adapter.workspaces.update(
          {
            ...updated.document,
            projects: [
              updated.document.projects[0]!,
              {
                id: DEFAULT_PROJECT_ID,
                name: 'Duplicate',
                archived: false,
                instructions: { agentsMd: null, notes: null },
              },
            ],
          },
          updated.revision,
        ),
      ).rejects.toThrow(/invalid/i);

      // Multi-workspace isolation: a project id from workspace A is not a valid
      // destination inside workspace B.
      await adapter.workspaces.create(workspaceDocument(WORKSPACE_B));
      const isolatedPayload = sessionPayload(WORKSPACE_B, SESSION_C, T4);
      await expect(
        adapter.sessions.createSession({
          workspaceId: WORKSPACE_B,
          sessionId: SESSION_C,
          payload: isolatedPayload.text,
          now: T4,
          projectId: SECOND_PROJECT_ID,
        }),
      ).rejects.toThrow(/project destination/i);
      expect((await adapter.workspaces.get(WORKSPACE_B)).document.sessionIndex).toEqual([]);
    });

    it('filters session pages by project membership and archived state', async () => {
      const document = workspaceDocument(WORKSPACE_A, {
        projects: [project('My chats'), project('School', SECOND_PROJECT_ID)],
        lastActiveProjectId: SECOND_PROJECT_ID,
      });
      await adapter.workspaces.create(document);
      const first = sessionPayload(WORKSPACE_A, SESSION_A, T1);
      const second = sessionPayload(WORKSPACE_A, SESSION_B, T2);
      const third = sessionPayload(WORKSPACE_A, SESSION_C, T3);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: first.text,
        now: T1,
      });
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: second.text,
        now: T2,
        projectId: SECOND_PROJECT_ID,
      });
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_C,
        payload: third.text,
        now: T3,
        projectId: SECOND_PROJECT_ID,
      });
      await adapter.sessions.setSessionArchived({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_C,
        expectedRevision: 1,
        now: T4,
        archived: true,
      });

      const firstProject = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 0,
        limit: 10,
        projectId: DEFAULT_PROJECT_ID,
      });
      expect(firstProject.items.map((entry) => entry.id)).toEqual([SESSION_A]);
      expect(firstProject.total).toBe(1);
      expect(firstProject.hasMore).toBe(false);

      const secondProject = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 0,
        limit: 10,
        projectId: SECOND_PROJECT_ID,
      });
      expect(secondProject.items.map((entry) => entry.id)).toEqual([SESSION_C, SESSION_B]);
      expect(secondProject.total).toBe(2);

      const activeOnly = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 0,
        limit: 10,
        projectId: SECOND_PROJECT_ID,
        includeArchived: false,
      });
      expect(activeOnly.items.map((entry) => entry.id)).toEqual([SESSION_B]);
      expect(activeOnly.total).toBe(1);
    });

    it('moves a session between projects without changing its payload bytes or session revision', async () => {
      await adapter.workspaces.create(
        workspaceDocument(WORKSPACE_A, {
          projects: [project('My chats'), project('School', SECOND_PROJECT_ID)],
        }),
      );
      const payload = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Keep my payload', now: T1 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: payload.text,
        now: T1,
      });
      const beforeSession = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
      const beforeWorkspace = await adapter.workspaces.get(WORKSPACE_A);
      const moved = moveSession(beforeWorkspace.document, {
        sessionId: SESSION_A,
        destinationProjectId: SECOND_PROJECT_ID,
      });
      if (!moved.ok) {
        throw new Error('expected move to succeed');
      }
      const updated = await adapter.workspaces.update(moved.document, beforeWorkspace.revision);
      expect(updated.revision).toBe(beforeWorkspace.revision + 1);

      const afterSession = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
      expect(afterSession.payload).toBe(beforeSession.payload);
      expect(afterSession.revision).toBe(beforeSession.revision);
      expect((await indexEntry(adapter, WORKSPACE_A, SESSION_A))?.projectId).toBe(
        SECOND_PROJECT_ID,
      );
      const source = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 0,
        limit: 10,
        projectId: DEFAULT_PROJECT_ID,
      });
      expect(source.items).toEqual([]);
      const destination = await adapter.sessions.listSessionsPage(WORKSPACE_A, {
        offset: 0,
        limit: 10,
        projectId: SECOND_PROJECT_ID,
      });
      expect(destination.items.map((entry) => entry.id)).toEqual([SESSION_A]);
    });

    it('atomically deletes a project and its contained sessions with rollback on stale or invalid input', async () => {
      await adapter.workspaces.create(
        workspaceDocument(WORKSPACE_A, {
          projects: [project('My chats'), project('School', SECOND_PROJECT_ID)],
        }),
      );
      const kept = sessionPayload(WORKSPACE_A, SESSION_A, T1);
      const removed = sessionPayload(WORKSPACE_A, SESSION_B, T2);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: kept.text,
        now: T1,
      });
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: removed.text,
        now: T2,
        projectId: SECOND_PROJECT_ID,
      });
      const beforeWorkspace = await adapter.workspaces.get(WORKSPACE_A);
      const deleted = deleteProject(beforeWorkspace.document, {
        projectId: SECOND_PROJECT_ID,
        sessions: { kind: 'delete' },
      });
      if (!deleted.ok) {
        throw new Error('expected project deletion to succeed');
      }
      expect(deleted.deletedSessionIds).toEqual([SESSION_B]);

      // Stale expected revision is a Conflict and leaves everything intact.
      await expect(
        adapter.workspaces.updateWithSessionDeletions(
          deleted.document,
          beforeWorkspace.revision - 1,
          deleted.deletedSessionIds,
        ),
      ).rejects.toBeInstanceOf(Conflict);
      expect(await adapter.sessions.getSession(WORKSPACE_A, SESSION_B)).toEqual({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: removed.text,
        revision: 1,
      });
      expect((await adapter.workspaces.get(WORKSPACE_A)).document.projects).toHaveLength(2);

      // A missing session id rolls back the workspace update too.
      await expect(
        adapter.workspaces.updateWithSessionDeletions(deleted.document, beforeWorkspace.revision, [
          '99999999-9999-4999-8999-999999999999',
        ]),
      ).rejects.toBeInstanceOf(NotFound);
      expect((await adapter.workspaces.get(WORKSPACE_A)).revision).toBe(beforeWorkspace.revision);
      expect((await adapter.workspaces.get(WORKSPACE_A)).document.projects).toHaveLength(2);

      // The next document must already exclude every deleted session.
      await expect(
        adapter.workspaces.updateWithSessionDeletions(
          beforeWorkspace.document,
          beforeWorkspace.revision,
          [SESSION_B],
        ),
      ).rejects.toThrow(/still lists/);

      const updated = await adapter.workspaces.updateWithSessionDeletions(
        deleted.document,
        beforeWorkspace.revision,
        deleted.deletedSessionIds,
      );
      expect(updated.revision).toBe(beforeWorkspace.revision + 1);
      expect(updated.document.projects.map((entry) => entry.id)).toEqual([DEFAULT_PROJECT_ID]);
      await expect(adapter.sessions.getSession(WORKSPACE_A, SESSION_B)).rejects.toBeInstanceOf(
        NotFound,
      );
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(kept.text);
      expect((await adapter.sessions.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
        SESSION_A,
      ]);
    });

    it('migrates a shipped pre-project workspace once, preserving sessions and Pi payloads', async () => {
      const workspace = workspaceDocument(WORKSPACE_A);
      await adapter.workspaces.create(workspace);
      const first = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'Legacy first chat', now: T1 },
      ]);
      const second = sessionPayload(WORKSPACE_A, SESSION_B, T2, [
        { role: 'user', text: 'Legacy second chat', now: T2 },
      ]);
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: first.text,
        now: T1,
      });
      await adapter.sessions.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: second.text,
        now: T2,
      });
      await adapter.sessions.setSessionArchived({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 1,
        now: T3,
        archived: true,
      });
      const beforePayload = (await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload;

      const legacy = {
        schemaVersion: 1,
        workspace_id: WORKSPACE_A,
        name: 'Legacy project-less workspace',
        icon: 'legacy-icon',
        source: { kind: 'manual', location: 'pi-mobile://conformance/legacy' },
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-a' },
        profile: 'general',
        thinking: { enabled: true, level: 'low' },
        useCase: 'general',
        fallbackModels: [],
        systemPrompt: 'Legacy prompt',
        instructions: { agentsMd: 'Legacy agents', notes: 'Legacy notes' },
        memoryScope: 'workspace',
        memory: 'workspace',
        trust: 'trusted',
        policy: { allowGlobalMemory: true, tools: null, preprocessing: null },
        sessionIndex: [
          {
            id: SESSION_A,
            title: 'Manual legacy title',
            updatedAt: T3,
            archived: true,
          },
          {
            id: SESSION_B,
            title: second.title,
            updatedAt: T2,
            archived: false,
          },
        ],
      };
      await adapter.seedRawWorkspace(legacy, 1);

      const migrated = await adapter.workspaces.get(WORKSPACE_A);
      expect(migrated.revision).toBe(2);
      const expectedProjectId =
        adapter.kind === 'sqlite' || adapter.kind === 'indexeddb' ? LEGACY_PROJECT_ID : '';
      expect(migrated.document.schemaVersion).toBe(2);
      expect(migrated.document.projects).toEqual([
        {
          id: expectedProjectId,
          name: 'My chats',
          archived: false,
          instructions: { agentsMd: null, notes: null },
        },
      ]);
      expect(migrated.document.defaultProjectId).toBe(expectedProjectId);
      expect(migrated.document.lastActiveProjectId).toBe(expectedProjectId);
      expect(migrated.document.name).toBe('Legacy project-less workspace');
      expect(migrated.document.icon).toBe('legacy-icon');
      expect(migrated.document.source).toEqual({
        kind: 'manual',
        location: 'pi-mobile://conformance/legacy',
      });
      expect(migrated.document.provider).toBe('provider-a');
      expect(migrated.document.model).toEqual({ provider: 'provider-a', model: 'model-a' });
      expect(migrated.document.systemPrompt).toBe('Legacy prompt');
      expect(migrated.document.instructions).toEqual({
        agentsMd: 'Legacy agents',
        notes: 'Legacy notes',
      });
      expect(migrated.document.trust).toBe('trusted');
      expect(migrated.document.memoryScope).toBe('workspace');
      expect(migrated.document.memory).toBe('workspace');
      expect(migrated.document.policy.allowGlobalMemory).toBe(true);
      expect(migrated.document.sessionIndex).toEqual([
        {
          id: SESSION_A,
          title: 'Manual legacy title',
          updatedAt: T3,
          archived: true,
          projectId: expectedProjectId,
        },
        {
          id: SESSION_B,
          title: second.title,
          updatedAt: T2,
          archived: false,
          projectId: expectedProjectId,
        },
      ]);
      // Session payload bytes are untouched by the workspace migration.
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(
        beforePayload,
      );
      expect((await adapter.sessions.getSession(WORKSPACE_A, SESSION_B)).payload).toBe(second.text);

      // Second read is idempotent: no second project and no further revision.
      const again = await adapter.workspaces.get(WORKSPACE_A);
      expect(again).toEqual(migrated);
      expect(again.document.projects).toHaveLength(1);

      // Restart keeps the exact same migration result.
      await adapter.restart('warm');
      expect(await adapter.workspaces.get(WORKSPACE_A)).toEqual(migrated);
    });

    it('refuses newer or invalid workspace documents and recovers from a failed legacy upgrade', async () => {
      const future = {
        schemaVersion: 3,
        workspace_id: WORKSPACE_A,
        name: 'Future workspace',
      };
      await adapter.seedRawWorkspace(future, 1);
      await expect(adapter.workspaces.get(WORKSPACE_A)).rejects.toThrow(/invalid/i);
      expect(await adapter.workspaceRecordRevision(WORKSPACE_A)).toBe(1);

      const invalidLegacy = {
        schemaVersion: 1,
        workspace_id: 'not-a-uuid',
        name: 'Broken legacy workspace',
      };
      await adapter.seedRawWorkspace(invalidLegacy, 1);
      await expect(adapter.workspaces.get('not-a-uuid')).rejects.toThrow(/invalid/i);
      expect(await adapter.workspaceRecordRevision('not-a-uuid')).toBe(1);

      // Replacing the failed record with valid legacy data recovers cleanly.
      const validLegacy = {
        schemaVersion: 1,
        workspace_id: WORKSPACE_A,
        name: 'Recovered legacy workspace',
        sessionIndex: [],
      };
      await adapter.seedRawWorkspace(validLegacy, 1);
      const recovered = await adapter.workspaces.get(WORKSPACE_A);
      expect(recovered.document.schemaVersion).toBe(2);
      expect(recovered.document.projects.map((entry) => entry.name)).toEqual(['My chats']);
      expect(recovered.document.defaultProjectId).toBe(LEGACY_PROJECT_ID);
      expect(recovered.revision).toBe(2);
    });

    describe('memory repository', () => {
      const MEMORY_A = 'memory-a';
      const MEMORY_B = 'memory-b';
      const MEMORY_C = 'memory-c';
      const memoryDocument = (label: string): string => `opaque memory document: ${label}`;

      it('creates and reads a memory record at revision 1', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        const created = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('first'),
        });
        expect(created).toEqual({
          ref: { workspaceId: WORKSPACE_A, memoryId: MEMORY_A, revision: 1 },
          document: memoryDocument('first'),
        });
        expect(await adapter.memories.getMemory(created.ref)).toEqual(created);
      });

      it('treats memory ids as one namespace across workspaces', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_B));
        const created = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('workspace a'),
        });

        // `memory_id` is the sole primary key: a duplicate in another
        // workspace is a Conflict and never overwrites the stored row.
        await expect(
          adapter.memories.createMemory({
            workspaceId: WORKSPACE_B,
            memoryId: MEMORY_A,
            document: memoryDocument('workspace b'),
          }),
        ).rejects.toBeInstanceOf(Conflict);

        expect(await adapter.memories.getMemory(created.ref)).toEqual(created);
        expect(await adapter.memories.listMemoryRefs(WORKSPACE_B)).toEqual([]);
      });

      it('lists by workspace and across all workspaces without crossing isolation', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_B));
        await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_B,
          document: memoryDocument('a-second'),
        });
        await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('a-first'),
        });
        await adapter.memories.createMemory({
          workspaceId: WORKSPACE_B,
          memoryId: MEMORY_C,
          document: memoryDocument('b-first'),
        });

        expect(
          (await adapter.memories.listMemoryRefs(WORKSPACE_A)).map((ref) => ref.memoryId),
        ).toEqual([MEMORY_A, MEMORY_B]);
        expect(await adapter.memories.listMemoryRefs(WORKSPACE_C)).toEqual([]);
        expect(
          (await adapter.memories.listMemoryRefs()).map(
            (ref) => `${ref.workspaceId}/${ref.memoryId}`,
          ),
        ).toEqual([
          `${WORKSPACE_A}/${MEMORY_A}`,
          `${WORKSPACE_A}/${MEMORY_B}`,
          `${WORKSPACE_B}/${MEMORY_C}`,
        ]);

        // A ref owned by workspace B is never returned by workspace A's list.
        expect(
          (await adapter.memories.listMemoryRefs(WORKSPACE_A)).map((ref) => ref.memoryId),
        ).not.toContain(MEMORY_C);
      });

      it('updates optimistically and rejects stale revisions with Conflict', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        const created = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('first'),
        });
        const updated = await adapter.memories.updateMemory({
          ref: created.ref,
          expectedRevision: 1,
          document: memoryDocument('second'),
        });
        expect(updated).toEqual({
          ref: { workspaceId: WORKSPACE_A, memoryId: MEMORY_A, revision: 2 },
          document: memoryDocument('second'),
        });
        expect(await adapter.memories.getMemory(updated.ref)).toEqual(updated);

        // A stale get ref is a Conflict with the stored revision, never an
        // authentication failure.
        await expect(adapter.memories.getMemory(created.ref)).rejects.toMatchObject({
          code: 'Conflict',
          expectedRevision: 1,
          actualRevision: 2,
        });
        await expect(
          adapter.memories.updateMemory({
            ref: created.ref,
            expectedRevision: 1,
            document: memoryDocument('stale'),
          }),
        ).rejects.toBeInstanceOf(Conflict);
        expect(await adapter.memories.getMemory(updated.ref)).toEqual(updated);
      });

      it('deletes only the expected revision and reports NotFound', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        const created = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('first'),
        });

        await expect(
          adapter.memories.getMemory({ ...created.ref, memoryId: 'missing-memory' }),
        ).rejects.toBeInstanceOf(NotFound);
        await expect(adapter.memories.deleteMemory(created.ref, 99)).rejects.toBeInstanceOf(
          Conflict,
        );
        expect(await adapter.memories.getMemory(created.ref)).toEqual(created);

        await adapter.memories.deleteMemory(created.ref, 1);
        await expect(adapter.memories.getMemory(created.ref)).rejects.toBeInstanceOf(NotFound);
        expect(await adapter.memories.listMemoryRefs(WORKSPACE_A)).toEqual([]);
      });

      it('preserves memory records across warm and cold restarts', async () => {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        const created = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('warm'),
        });

        await adapter.restart('warm');
        expect(await adapter.memories.getMemory(created.ref)).toEqual(created);

        const second = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_B,
          document: memoryDocument('cold'),
        });
        await adapter.restart('cold');
        expect(await adapter.memories.getMemory(created.ref)).toEqual(created);
        expect(await adapter.memories.getMemory(second.ref)).toEqual(second);
        expect(
          (await adapter.memories.listMemoryRefs(WORKSPACE_A)).map((ref) => ref.memoryId),
        ).toEqual([MEMORY_A, MEMORY_B]);
      });

      it('cascades memory records when a workspace is deleted', async () => {
        const workspace = await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_B));
        const removed = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_A,
          memoryId: MEMORY_A,
          document: memoryDocument('cascade'),
        });
        const kept = await adapter.memories.createMemory({
          workspaceId: WORKSPACE_B,
          memoryId: MEMORY_C,
          document: memoryDocument('kept'),
        });

        await adapter.workspaces.delete(WORKSPACE_A, workspace.revision);

        await expect(adapter.memories.getMemory(removed.ref)).rejects.toBeInstanceOf(NotFound);
        expect(await adapter.memories.listMemoryRefs(WORKSPACE_A)).toEqual([]);
        // Another workspace's records are untouched.
        expect(await adapter.memories.getMemory(kept.ref)).toEqual(kept);
      });
    });

    describe('search-audit repository', () => {
      function auditEvent(
        sessionRef: string,
        turnRef: string,
        patch: Partial<Parameters<typeof buildWebSearchAuditEvent>[0]> = {},
      ): WebSearchAuditEvent {
        const event = buildWebSearchAuditEvent({
          sessionRef,
          turnRef,
          providerId: 'provider-audit',
          timestamp: T1,
          outcome: 'completed',
          counts: { toolCalls: 2, sources: 2 },
          costBucket: 'medium',
          ...patch,
        });
        if (event === null) {
          throw new Error('invalid audit fixture');
        }
        return event;
      }

      async function setupSessions(): Promise<void> {
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_A));
        for (const sessionId of [SESSION_A, SESSION_B]) {
          await adapter.sessions.createSession({
            workspaceId: WORKSPACE_A,
            sessionId,
            payload: sessionPayload(WORKSPACE_A, sessionId, T1).text,
            now: T1,
          });
        }
      }

      it('appends, lists, validates and survives restarts with only opaque ids and ciphertext', async () => {
        await setupSessions();
        const eventA = auditEvent(SESSION_A, 'turn-a');
        const eventB = auditEvent(SESSION_A, 'turn-b', {
          outcome: 'no-sources',
          counts: { toolCalls: 1, sources: 0 },
          costBucket: 'low',
        });
        const stored = await adapter.audits.appendSearchAudit({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          event: eventA,
        });
        expect(stored).toEqual({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          event: eventA,
          revision: 1,
        });
        await adapter.audits.appendSearchAudit({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          event: eventB,
        });
        await expect(
          adapter.audits.appendSearchAudit({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            event: eventA,
          }),
        ).rejects.toBeInstanceOf(Conflict);
        await expect(
          adapter.audits.appendSearchAudit({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            event: { ...eventA, query: 'SECRET-QUERY-MARKER' } as unknown as WebSearchAuditEvent,
          }),
        ).rejects.toThrow('The search audit event is invalid.');
        await expect(
          adapter.audits.appendSearchAudit({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_B,
            event: auditEvent(SESSION_A, 'turn-mismatch'),
          }),
        ).rejects.toThrow('The search audit event is invalid.');

        const listWorkspace = await adapter.audits.listSearchAudits(WORKSPACE_A);
        expect(listWorkspace.map((entry) => entry.event)).toEqual([eventA, eventB]);
        expect(
          (await adapter.audits.listSearchAudits(WORKSPACE_A, SESSION_A)).map(
            (entry) => entry.event,
          ),
        ).toEqual([eventA, eventB]);
        expect(await adapter.audits.listSearchAudits(WORKSPACE_A, SESSION_B)).toEqual([]);

        const raw = await adapter.inspectRawSearchAuditStorage();
        expect(raw).toHaveLength(2);
        for (const row of raw) {
          expect(Object.keys(row).sort()).toEqual([
            'ciphertext',
            'nonce',
            'revision',
            'session_id',
            'tag',
            'turn_ref',
            'workspace_id',
          ]);
          const serialized = JSON.stringify(row, (_key, value) =>
            value instanceof Uint8Array ? Array.from(value) : value,
          );
          expect(serialized).not.toContain('provider-audit');
          expect(serialized).not.toContain('completed');
          expect(serialized).not.toContain('medium');
          expect(serialized).not.toContain(T1);
        }

        await adapter.copySearchAuditRecord(
          [WORKSPACE_A, SESSION_A, 'turn-a'],
          [WORKSPACE_A, SESSION_A, 'turn-copied'],
        );
        await expect(adapter.audits.listSearchAudits(WORKSPACE_A, SESSION_A)).rejects.toMatchObject(
          { code: 'RecordAuthenticationFailed' },
        );
        // Remove the deliberately rebound copy again through a fresh session
        // cascade proof in the dedicated case below; this case only proved
        // AAD binding. Delete the whole test workspace to leave state clean.
        const current = await adapter.workspaces.get(WORKSPACE_A);
        await adapter.workspaces.delete(WORKSPACE_A, current.revision);
      });

      it('removes audits when a session or workspace is deleted and preserves other owners across restart', async () => {
        await setupSessions();
        await adapter.audits.appendSearchAudit({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          event: auditEvent(SESSION_A, 'turn-a'),
        });
        await adapter.audits.appendSearchAudit({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_B,
          event: auditEvent(SESSION_B, 'turn-b'),
        });
        for (const mode of ['warm', 'cold'] as const) {
          await adapter.restart(mode);
          expect((await adapter.audits.listSearchAudits(WORKSPACE_A)).length).toBe(2);
        }
        const session = await adapter.sessions.getSession(WORKSPACE_A, SESSION_A);
        await adapter.sessions.deleteSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: session.revision,
        });
        expect(await adapter.audits.listSearchAudits(WORKSPACE_A, SESSION_A)).toEqual([]);
        expect(await adapter.audits.listSearchAudits(WORKSPACE_A, SESSION_B)).toHaveLength(1);

        const workspace = await adapter.workspaces.get(WORKSPACE_A);
        await adapter.workspaces.delete(WORKSPACE_A, workspace.revision);
        expect(await adapter.inspectRawSearchAuditStorage()).toEqual([]);
      });
    });

    describe('attachment repository', () => {
      const ATTACHMENT_RAW_MARKER = 'SECRET-ATTACHMENT-CONTENT-MARKER';
      const ATTACHMENT_FILENAME_MARKER = 'secret-attachment-report.pdf';
      const ATTACHMENT_THUMBNAIL_MARKER = 'SECRET-THUMBNAIL-MARKER';
      const PDF_BYTES = encodeUtf8(
        `%PDF-1.4\n1 0 obj\n<< /Note (${ATTACHMENT_RAW_MARKER}) >>\nendobj\n%%EOF\n`,
      );
      const THUMBNAIL_BYTES = encodeUtf8(ATTACHMENT_THUMBNAIL_MARKER);

      function descriptorFor(
        attachmentId: string,
        filename = ATTACHMENT_FILENAME_MARKER,
        bytes: Uint8Array = PDF_BYTES,
      ) {
        const result = validateAttachmentCandidate({
          attachmentId,
          filename,
          declaredMimeType: 'application/pdf',
          bytes,
        });
        if (!result.ok) {
          throw new Error(`invalid attachment fixture: ${result.error.code}`);
        }
        return result.value;
      }

      function metadataFor(
        attachmentId: string,
        state: 'ready' | 'retained' | 'removed' = 'ready',
        hasThumbnail = false,
      ) {
        return attachmentMetadataFromDescriptor({
          descriptor: descriptorFor(attachmentId),
          state,
          createdAt: T1,
          hasThumbnail,
        });
      }

      async function setupSession(
        workspaceId: string = WORKSPACE_A,
        sessionId: string = SESSION_A,
      ): Promise<void> {
        await adapter.workspaces.create(workspaceDocument(workspaceId));
        await adapter.sessions.createSession({
          workspaceId,
          sessionId,
          payload: sessionPayload(workspaceId, sessionId, T1).text,
          now: T1,
        });
      }

      function rawText(value: unknown): string {
        if (typeof value === 'string') {
          return value;
        }
        if (value instanceof Uint8Array) {
          return new TextDecoder('utf-8', { fatal: false }).decode(value);
        }
        return '';
      }

      function assertNoPlaintext(raw: {
        readonly manifests: readonly Record<string, unknown>[];
        readonly records: readonly Record<string, unknown>[];
        readonly blobs: readonly Record<string, unknown>[];
      }): void {
        for (const row of [...raw.manifests, ...raw.records, ...raw.blobs]) {
          for (const value of Object.values(row)) {
            const text = rawText(value);
            expect(text).not.toContain(ATTACHMENT_FILENAME_MARKER);
            expect(text).not.toContain(ATTACHMENT_RAW_MARKER);
            expect(text).not.toContain(ATTACHMENT_THUMBNAIL_MARKER);
            expect(text).not.toContain('application/pdf');
            expect(text).not.toContain('"state"');
          }
        }
        for (const row of raw.manifests) {
          expect(Object.keys(row).sort()).toEqual([
            'ciphertext',
            'nonce',
            'revision',
            'session_id',
            'tag',
            'workspace_id',
          ]);
        }
        for (const row of raw.records) {
          expect(Object.keys(row).sort()).toEqual([
            'attachment_id',
            'ciphertext',
            'nonce',
            'revision',
            'session_id',
            'tag',
            'workspace_id',
          ]);
        }
        for (const row of raw.blobs) {
          expect(Object.keys(row).sort()).toEqual([
            'attachment_id',
            'ciphertext',
            'nonce',
            'revision',
            'session_id',
            'tag',
            'variant',
            'workspace_id',
          ]);
        }
      }

      it('stores encrypted metadata, bytes and thumbnails with no plaintext and survives restarts', async () => {
        await setupSession();
        const metadata = metadataFor('att_store_1', 'ready', true);
        const written = await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata,
          original: PDF_BYTES,
          thumbnail: THUMBNAIL_BYTES,
          expectedManifestRevision: null,
        });
        expect(written.attachment).toEqual({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata,
          revision: 1,
        });
        expect(written.manifest.revision).toBe(1);
        expect(written.manifest.manifest.entries).toHaveLength(1);
        expect(written.manifest.manifest.entries[0]).toEqual(
          expect.objectContaining({
            attachmentId: 'att_store_1',
            filename: ATTACHMENT_FILENAME_MARKER,
            state: 'ready',
            hasThumbnail: true,
          }),
        );
        expect(
          await adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_store_1', 'original'),
        ).toEqual(PDF_BYTES);
        expect(
          await adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_store_1', 'thumbnail'),
        ).toEqual(THUMBNAIL_BYTES);
        expect(await adapter.attachments.listAttachments(WORKSPACE_A, SESSION_A)).toHaveLength(1);

        const raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toHaveLength(1);
        expect(raw.records).toHaveLength(1);
        expect(raw.blobs).toHaveLength(2);
        assertNoPlaintext(raw);

        await adapter.restart('warm');
        expect(
          await adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_store_1'),
        ).toEqual(written.attachment);
        expect(await adapter.attachments.getManifest(WORKSPACE_A, SESSION_A)).toEqual(
          written.manifest,
        );
        assertNoPlaintext(await adapter.inspectRawAttachmentStorage());

        await adapter.restart('cold');
        expect(
          await adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_store_1', 'original'),
        ).toEqual(PDF_BYTES);
        expect(
          await adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_store_1', 'thumbnail'),
        ).toEqual(THUMBNAIL_BYTES);
        assertNoPlaintext(await adapter.inspectRawAttachmentStorage());
      });

      it('binds copied ciphertext to its original workspace/session/attachment identity', async () => {
        await setupSession(WORKSPACE_A, SESSION_A);
        await adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_B,
          payload: sessionPayload(WORKSPACE_A, SESSION_B, T1).text,
          now: T1,
        });
        const metadata = metadataFor('att_bind_1');
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata,
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await adapter.copyAttachmentRecordAndBlob(
          [WORKSPACE_A, SESSION_A, 'att_bind_1'],
          [WORKSPACE_A, SESSION_B, 'att_bind_1'],
        );
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_B, 'att_bind_1'),
        ).rejects.toMatchObject({ code: 'RecordAuthenticationFailed' });
        await expect(
          adapter.attachments.readBlob(WORKSPACE_A, SESSION_B, 'att_bind_1', 'original'),
        ).rejects.toMatchObject({ code: 'RecordAuthenticationFailed' });
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_bind_1'),
        ).resolves.toMatchObject({ revision: 1 });
      });

      it('enforces lifecycle ready -> sent -> retained -> removed and keeps missing-file state', async () => {
        await setupSession();
        const metadata = metadataFor('att_life_1');
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata,
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await expect(
          adapter.attachments.transitionAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            attachmentId: 'att_life_1',
            expectedRevision: 99,
            nextState: 'sent',
          }),
        ).rejects.toBeInstanceOf(Conflict);
        await expect(
          adapter.attachments.transitionAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            attachmentId: 'att_life_1',
            expectedRevision: 1,
            nextState: 'retained',
          }),
        ).rejects.toThrow('Invalid attachment state transition.');

        const sent = await adapter.attachments.transitionAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_life_1',
          expectedRevision: 1,
          nextState: 'sent',
          now: T2,
        });
        expect(sent.attachment.metadata.state).toBe('sent');
        expect(sent.attachment.metadata.sentAt).toBe(T2);
        expect(sent.attachment.revision).toBe(2);
        expect(sent.manifest.manifest.entries[0]?.state).toBe('sent');

        const retained = await adapter.attachments.transitionAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_life_1',
          expectedRevision: 2,
          nextState: 'retained',
        });
        expect(retained.attachment.metadata.state).toBe('retained');
        expect(retained.manifest.manifest.entries[0]?.state).toBe('retained');

        const removed = await adapter.attachments.transitionAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_life_1',
          expectedRevision: 3,
          nextState: 'removed',
        });
        expect(removed.attachment.metadata.state).toBe('removed');
        expect(removed.manifest.manifest.entries[0]?.state).toBe('removed');
        await expect(
          adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_life_1', 'original'),
        ).rejects.toBeInstanceOf(NotFound);
        expect(resolveAttachmentAvailability(removed.manifest.manifest, new Set())).toEqual([
          { attachmentId: 'att_life_1', state: 'removed', availability: 'removed' },
        ]);
      });

      it('commits explicit send atomically (ready -> sent -> retained) and cancels only draft rows', async () => {
        await setupSession();
        for (const id of ['att_send_1', 'att_send_2']) {
          await adapter.attachments.putAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            metadata: metadataFor(id),
            original: PDF_BYTES,
            expectedManifestRevision: id === 'att_send_1' ? null : 1,
          });
        }
        const committed = await adapter.attachments.commitSentAttachments({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachments: [
            { attachmentId: 'att_send_1', expectedRevision: 1 },
            { attachmentId: 'att_send_2', expectedRevision: 1 },
          ],
          sentAt: T3,
        });
        expect(committed.attachments.map((entry) => entry.metadata.state)).toEqual([
          'retained',
          'retained',
        ]);
        expect(committed.attachments.map((entry) => entry.metadata.sentAt)).toEqual([T3, T3]);
        expect(
          committed.manifest.manifest.entries.every((entry) => entry.state === 'retained'),
        ).toBe(true);

        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_draft_1'),
          original: PDF_BYTES,
          expectedManifestRevision: 3,
        });
        const cancelled = await adapter.attachments.cancelDraftAttachments({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
        });
        expect(cancelled.deletedIds).toEqual(['att_draft_1']);
        expect(cancelled.manifest?.manifest.entries.map((entry) => entry.attachmentId)).toEqual([
          'att_send_1',
          'att_send_2',
        ]);
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_draft_1'),
        ).rejects.toBeInstanceOf(NotFound);
        await expect(
          adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_send_1', 'original'),
        ).resolves.toEqual(PDF_BYTES);
        const raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.records).toHaveLength(2);
        expect(raw.blobs).toHaveLength(2);
        expect(raw.manifests).toHaveLength(1);
      });

      it('cascades attachment rows on session, project-session and workspace deletes', async () => {
        await setupSession(WORKSPACE_A, SESSION_A);
        await adapter.sessions.createSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_B,
          payload: sessionPayload(WORKSPACE_A, SESSION_B, T1).text,
          now: T1,
        });
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_cascade_a'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_B,
          metadata: metadataFor('att_cascade_b'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await adapter.sessions.deleteSession({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          expectedRevision: 1,
        });
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_cascade_a'),
        ).rejects.toBeInstanceOf(NotFound);
        expect(await adapter.attachments.listAttachments(WORKSPACE_A, SESSION_B)).toHaveLength(1);

        // Project deletion with explicit chat deletion cascades in the same transaction.
        const workspace = await adapter.workspaces.get(WORKSPACE_A);
        await adapter.workspaces.updateWithSessionDeletions(
          { ...workspace.document, sessionIndex: [] },
          workspace.revision,
          [SESSION_B],
        );
        const afterProjectDelete = await adapter.inspectRawAttachmentStorage();
        expect(afterProjectDelete.manifests).toEqual([]);
        expect(afterProjectDelete.records).toEqual([]);
        expect(afterProjectDelete.blobs).toEqual([]);

        // Workspace deletion cascades every attachment row for that workspace.
        await adapter.workspaces.create(workspaceDocument(WORKSPACE_C));
        await adapter.sessions.createSession({
          workspaceId: WORKSPACE_C,
          sessionId: SESSION_C,
          payload: sessionPayload(WORKSPACE_C, SESSION_C, T1).text,
          now: T1,
        });
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_C,
          sessionId: SESSION_C,
          metadata: metadataFor('att_cascade_c'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        const workspaceC = await adapter.workspaces.get(WORKSPACE_C);
        await adapter.workspaces.delete(WORKSPACE_C, workspaceC.revision);
        const afterWorkspaceDelete = await adapter.inspectRawAttachmentStorage();
        expect(afterWorkspaceDelete.manifests).toEqual([]);
        expect(afterWorkspaceDelete.records).toEqual([]);
        expect(afterWorkspaceDelete.blobs).toEqual([]);
      });

      it('cleans orphan rows and rejects failed/conflicting writes without partial rows', async () => {
        await setupSession();
        const metadata = metadataFor('att_clean_1');
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata,
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });

        // Duplicate id and stale manifest revision fail closed with no extra row.
        await expect(
          adapter.attachments.putAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            metadata,
            original: PDF_BYTES,
            expectedManifestRevision: 1,
          }),
        ).rejects.toBeInstanceOf(Conflict);
        await expect(
          adapter.attachments.putAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            metadata: metadataFor('att_clean_2'),
            original: PDF_BYTES,
            expectedManifestRevision: 0,
          }),
        ).rejects.toBeInstanceOf(Conflict);
        await expect(
          adapter.attachments.putAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            metadata: { ...metadataFor('att_bad_meta'), byteLength: 1 },
            original: PDF_BYTES,
            expectedManifestRevision: 1,
          }),
        ).rejects.toThrow();
        let raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toHaveLength(1);
        expect(raw.records).toHaveLength(1);
        expect(raw.blobs).toHaveLength(1);

        await adapter.seedOrphanAttachmentSet(WORKSPACE_A, 'missing-session', 'att_orphan');
        raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toHaveLength(2);
        expect(raw.records).toHaveLength(2);
        expect(raw.blobs).toHaveLength(2);
        expect(await adapter.attachments.cleanupOrphanAttachments()).toEqual({
          deletedAttachments: 1,
          deletedBlobs: 1,
          deletedManifests: 1,
        });
        raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toHaveLength(1);
        expect(raw.records).toHaveLength(1);
        expect(raw.blobs).toHaveLength(1);
        expect(
          await adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_clean_1', 'original'),
        ).toEqual(PDF_BYTES);
      });

      it('cancels one never-sent draft attachment promptly while preserving other drafts and history', async () => {
        await setupSession();
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_single_draft'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        const single = await adapter.attachments.cancelDraftAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_single_draft',
          expectedRevision: 1,
        });
        expect(single).toEqual({ deletedId: 'att_single_draft', manifest: null });
        let raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toEqual([]);
        expect(raw.records).toEqual([]);
        expect(raw.blobs).toEqual([]);

        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_draft_a'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_draft_b'),
          original: PDF_BYTES,
          expectedManifestRevision: 1,
        });
        const committed = await adapter.attachments.commitSentAttachments({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachments: [{ attachmentId: 'att_draft_b', expectedRevision: 1 }],
          sentAt: T2,
        });
        expect(committed.attachments[0]?.metadata.state).toBe('retained');
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_draft_c'),
          original: PDF_BYTES,
          expectedManifestRevision: 3,
        });
        const cancelledA = await adapter.attachments.cancelDraftAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_draft_a',
          expectedRevision: 1,
        });
        expect(cancelledA.deletedId).toBe('att_draft_a');
        expect(
          cancelledA.manifest?.manifest.entries.map((entry) => [entry.attachmentId, entry.state]),
        ).toEqual([
          ['att_draft_b', 'retained'],
          ['att_draft_c', 'ready'],
        ]);
        await expect(
          adapter.attachments.transitionAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            attachmentId: 'att_draft_b',
            expectedRevision: 2,
            nextState: 'removed',
          }),
        ).resolves.toMatchObject({ attachment: { metadata: { state: 'removed' } } });
        await expect(
          adapter.attachments.readBlob(WORKSPACE_A, SESSION_A, 'att_draft_b', 'original'),
        ).rejects.toBeInstanceOf(NotFound);
        await expect(
          adapter.attachments.cancelDraftAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            attachmentId: 'att_draft_c',
            expectedRevision: 99,
          }),
        ).rejects.toBeInstanceOf(Conflict);
        await expect(
          adapter.attachments.cancelDraftAttachment({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_A,
            attachmentId: 'att_draft_b',
            expectedRevision: 3,
          }),
        ).rejects.toThrow('Attachment is not a draft.');
        const cancelledC = await adapter.attachments.cancelDraftAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_draft_c',
          expectedRevision: 1,
        });
        expect(cancelledC.manifest?.manifest.entries.map((entry) => entry.attachmentId)).toEqual([
          'att_draft_b',
        ]);
        raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toHaveLength(1);
        expect(raw.records).toHaveLength(1);
        expect(raw.blobs).toHaveLength(0);
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_draft_a'),
        ).rejects.toBeInstanceOf(NotFound);
        await expect(
          adapter.attachments.getAttachment(WORKSPACE_A, SESSION_A, 'att_draft_c'),
        ).rejects.toBeInstanceOf(NotFound);
      });

      it('leaves zero attachment artifacts on the incognito path', async () => {
        await setupSession();
        let tray = createAttachmentTrayState({ incognito: true });
        tray = attachmentTrayReducer(tray, {
          type: 'select',
          items: [
            {
              attachmentId: 'att_incognito_1',
              filename: ATTACHMENT_FILENAME_MARKER,
              declaredMimeType: 'application/pdf',
              sizeHint: PDF_BYTES.length,
            },
          ],
        });
        const epoch = tray.epoch;
        tray = attachmentTrayReducer(tray, {
          type: 'validation-result',
          epoch,
          accepted: [descriptorFor('att_incognito_1')],
          rejected: [],
        });
        tray = attachmentTrayReducer(tray, {
          type: 'remove',
          attachmentId: 'att_incognito_1',
        });
        expect(tray.entries).toEqual([]);
        const raw = await adapter.inspectRawAttachmentStorage();
        expect(raw.manifests).toEqual([]);
        expect(raw.records).toEqual([]);
        expect(raw.blobs).toEqual([]);
      });

      it('resolves historical Send bytes from the encrypted store and fails closed when missing or removed', async () => {
        await setupSession();
        const reference = portableAttachmentReferenceFromDescriptor(descriptorFor('att_send_1'));
        let payload = createSessionPayload({
          sessionId: SESSION_A,
          workspaceId: WORKSPACE_A,
          createdAt: T1,
        });
        payload = appendMessage(payload, {
          role: 'user',
          text: 'earlier attachment',
          attachments: [reference],
          now: T1,
        });
        await adapter.attachments.putAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          metadata: metadataFor('att_send_1'),
          original: PDF_BYTES,
          expectedManifestRevision: null,
        });
        await adapter.attachments.commitSentAttachments({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachments: [{ attachmentId: 'att_send_1', expectedRevision: 1 }],
          sentAt: T2,
        });
        const provider = {
          id: 'provider-a',
          name: 'Provider A',
          baseUrl: 'https://provider.example/v1',
          api: 'openai-completions' as const,
          allowLanHttp: false,
        };
        const model = {
          id: 'model-a',
          provider: 'provider-a',
          input: ['text', 'file'] as const,
          contextWindow: 8192,
          maxOutputTokens: 1024,
          source: 'declared' as const,
        };
        const loaded = await prepareAttachmentSend({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          payload,
          draft: [],
          incognito: false,
          repository: adapter.attachments,
          provider,
          model: { ...model, input: [...model.input] },
          textBytes: 100,
        });
        expect(loaded.ok).toBe(true);
        if (loaded.ok) {
          expect(loaded.historicalFiles).toEqual([reference]);
          expect(loaded.resend.fileCount).toBe(1);
          const resolution = loaded.resolutions.get('att_send_1');
          expect(resolution?.kind).toBe('resolved');
          if (resolution?.kind === 'resolved') {
            expect(resolution.bytes).toEqual(PDF_BYTES);
          }
        }
        const stored = await adapter.attachments.getAttachment(
          WORKSPACE_A,
          SESSION_A,
          'att_send_1',
        );
        await adapter.attachments.transitionAttachment({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          attachmentId: 'att_send_1',
          expectedRevision: stored.revision,
          nextState: 'removed',
        });
        const afterRemoval = await prepareAttachmentSend({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          payload,
          draft: [],
          incognito: false,
          repository: adapter.attachments,
          provider,
          model: { ...model, input: [...model.input] },
          textBytes: 100,
        });
        expect(afterRemoval.ok).toBe(true);
        if (afterRemoval.ok) {
          expect(afterRemoval.historicalFiles).toEqual([]);
          expect(afterRemoval.resolutions.get('att_send_1')?.kind).toBe('skip');
        }
        await adapter.attachments.deleteSessionAttachments(WORKSPACE_A, SESSION_A);
        const missing = await prepareAttachmentSend({
          workspaceId: WORKSPACE_A,
          sessionId: SESSION_A,
          payload,
          draft: [],
          incognito: false,
          repository: adapter.attachments,
          provider,
          model: { ...model, input: [...model.input] },
          textBytes: 100,
        });
        expect(missing.ok).toBe(false);
        if (!missing.ok) {
          expect(missing.code).toBe('missing-file');
        }
      });
    });
  });
}
