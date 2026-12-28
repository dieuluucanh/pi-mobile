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
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  parseConfigCatalogDocument,
  parseWorkspaceDocument,
  sessionTitle,
  type ConfigCatalog,
  type SecretRef,
  type SessionIndexEntry,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from '../adapters/crypto/webcrypto.js';
import { Conflict, NotFound, UnsupportedSchemaVersion } from '../errors.js';
import type {
  MemoryRepository,
  ProviderCatalogRepository,
  ProviderSecretRepository,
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
  open(): Promise<void>;
  close(): Promise<void>;
  restart(mode: RestartMode): Promise<void>;
  /**
   * Replace the backing store with a revision-1 database holding `document`,
   * then reopen at the current revision so the real migration runs.
   */
  reopenFromRevision1(document: WorkspaceDocument): Promise<void>;
  /** Attempt to open a backing store recorded at a newer revision. */
  openNewerRevision(): Promise<NewerRevisionRefusal>;
  /** The stored schema revision. */
  readRevision(): Promise<number>;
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
          store: createSqliteStore({ driver, vault, encodeAad: encodeRecordAad }),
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

function workspaceDocument(id: string, overrides: Record<string, unknown> = {}): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: id,
    name: 'Conformance workspace',
    instructions: { agentsMd: 'Conformance agents', notes: 'Conformance notes' },
    systemPrompt: 'Conformance system prompt',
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
  });
}
