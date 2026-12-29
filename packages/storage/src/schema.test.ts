/// <reference types="node" />
// The storage test config does not grant Node globals by default. This harness
// deliberately drives node:sqlite, so it opts into Node types for this file.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

import { IDBFactory } from 'fake-indexeddb';
import { afterEach, describe, expect, it } from 'vitest';

import { UnsupportedSchemaVersion } from './errors.js';
import {
  CURRENT_SUPPORTED_REVISION,
  SCHEMA_REVISION_KEY,
  SCHEMA_STEPS,
  migrate,
  openSchema,
  parseStoredRevision,
  schemaStep,
  readStoredRevision,
  stepsBetween,
  type SchemaStep,
  type SchemaStore,
  type SchemaTransaction,
} from './schema.js';

// ---------------------------------------------------------------------------
// SQLite harness (minimal in-test driver over node:sqlite)
// ---------------------------------------------------------------------------

interface SQLiteOptions {
  readonly failOnSql?: string;
}

/** Fixed statements per known table, so no identifier is ever interpolated. */
const COUNT_SQL: Readonly<Record<string, string>> = {
  meta: 'SELECT COUNT(*) AS count FROM meta',
  workspaces: 'SELECT COUNT(*) AS count FROM workspaces',
  sessions: 'SELECT COUNT(*) AS count FROM sessions',
  vault: 'SELECT COUNT(*) AS count FROM vault',
  memory: 'SELECT COUNT(*) AS count FROM memory',
  provider_catalog: 'SELECT COUNT(*) AS count FROM provider_catalog',
  provider_secrets: 'SELECT COUNT(*) AS count FROM provider_secrets',
  attachment_manifests: 'SELECT COUNT(*) AS count FROM attachment_manifests',
  attachment_records: 'SELECT COUNT(*) AS count FROM attachment_records',
  attachment_blobs: 'SELECT COUNT(*) AS count FROM attachment_blobs',
  search_audits: 'SELECT COUNT(*) AS count FROM search_audits',
};

const COLUMN_SQL: Readonly<Record<string, string>> = {
  meta: 'PRAGMA table_info(meta)',
  workspaces: 'PRAGMA table_info(workspaces)',
  sessions: 'PRAGMA table_info(sessions)',
  vault: 'PRAGMA table_info(vault)',
  memory: 'PRAGMA table_info(memory)',
  provider_catalog: 'PRAGMA table_info(provider_catalog)',
  provider_secrets: 'PRAGMA table_info(provider_secrets)',
  attachment_manifests: 'PRAGMA table_info(attachment_manifests)',
  attachment_records: 'PRAGMA table_info(attachment_records)',
  attachment_blobs: 'PRAGMA table_info(attachment_blobs)',
  search_audits: 'PRAGMA table_info(search_audits)',
};

class SQLiteSchemaHarness implements SchemaStore {
  readonly db: DatabaseSync;
  private failOnSql: string | undefined;

  constructor(db: DatabaseSync, options: SQLiteOptions = {}) {
    this.db = db;
    this.failOnSql = options.failOnSql;
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  static open(path = ':memory:', options: SQLiteOptions = {}): SQLiteSchemaHarness {
    return new SQLiteSchemaHarness(new DatabaseSync(path), options);
  }

  async transaction<Result>(fn: (tx: SchemaTransaction) => Promise<Result>): Promise<Result> {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this.handle());
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  private handle(): SchemaTransaction {
    return {
      readMeta: async (key) => {
        if (!this.tableNames().includes('meta')) {
          return undefined;
        }
        const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key) as
          { value: string } | undefined;
        return row?.value;
      },
      writeMeta: async (key, value) => {
        this.db
          .prepare(
            'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
          )
          .run(key, value);
      },
      applyStep: async (step) => {
        for (const sql of step.sql) {
          if (this.failOnSql !== undefined && sql.includes(this.failOnSql)) {
            this.failOnSql = undefined;
            throw new Error('injected schema step failure');
          }
          this.db.exec(sql);
        }
      },
    };
  }

  tableNames(): string[] {
    return (
      this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
  }

  indexNames(): string[] {
    return (
      this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'index' AND name NOT LIKE 'sqlite_%' ORDER BY name",
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
  }

  columns(table: string): string[] {
    // Allowlisted table names only: no caller-controlled text reaches the SQL.
    const sql = COLUMN_SQL[table];
    if (sql === undefined) {
      throw new Error('unknown table');
    }
    return (this.db.prepare(sql).all() as { name: string }[]).map((row) => row.name);
  }

  revision(): string | undefined {
    if (!this.tableNames().includes('meta')) {
      return undefined;
    }
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(SCHEMA_REVISION_KEY) as
      { value: string } | undefined;
    return row?.value;
  }

  setRevision(raw: string): void {
    this.db
      .prepare(
        'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(SCHEMA_REVISION_KEY, raw);
  }

  seedV1Rows(): void {
    this.db
      .prepare(
        'INSERT INTO workspaces(workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)',
      )
      .run('ws-1', new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3]), 1);
    this.db
      .prepare(
        'INSERT INTO sessions(workspace_id, session_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
      )
      .run('ws-1', 'session-1', new Uint8Array([4]), new Uint8Array([5]), new Uint8Array([6]), 1);
    this.db
      .prepare('INSERT INTO vault(vault_id, envelope, version) VALUES(?, ?, ?)')
      .run(1, '{"version":1}', 1);
  }

  count(table: string): number {
    // Allowlisted table names only: no caller-controlled text reaches the SQL.
    const sql = COUNT_SQL[table];
    if (sql === undefined) {
      throw new Error('unknown table');
    }
    const row = this.db.prepare(sql).get() as { count: number };
    return row.count;
  }

  close(): void {
    this.db.close();
  }
}

/** Test-only setup of a pre-existing revision, never a product v0 migration. */
async function createAtRevision(harness: SQLiteSchemaHarness, revision: number): Promise<void> {
  await harness.transaction(async (tx) => {
    for (const step of stepsBetween(0, revision)) {
      await tx.applyStep(step);
    }
    await tx.writeMeta(SCHEMA_REVISION_KEY, String(revision));
  });
}

// ---------------------------------------------------------------------------
// IndexedDB harness (fake-indexeddb, same ordered registry steps)
// ---------------------------------------------------------------------------

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('transaction aborted'));
  });
}

interface IDBOpenOptions {
  /** Revision whose step throws after partially applying, to prove rollback. */
  readonly failOnStep?: number;
}

interface IDBHarnessOptions {
  readonly failOnStep?: number;
  /** Database name; the fixture proof uses the generator's name so the dump matches. */
  readonly name?: string;
}

class IndexedDBSchemaHarness {
  readonly factory: IDBFactory;
  readonly name: string;
  private db: IDBDatabase | undefined;
  private readonly failOnStep: number | undefined;

  constructor(options: IDBHarnessOptions = {}) {
    this.factory = new IDBFactory();
    this.name = options.name ?? 'pi-mobile-schema-test';
    this.failOnStep = options.failOnStep;
  }

  get version(): number {
    return this.db?.version ?? 0;
  }

  get database(): IDBDatabase {
    if (this.db === undefined) {
      throw new Error('database is not open');
    }
    return this.db;
  }

  async openAt(version: number, options: IDBOpenOptions = {}): Promise<IDBDatabase> {
    // Validate before touching the factory: never open a version we cannot represent.
    stepsBetween(this.version, version);
    const db = await this.openRaw(version, options);
    this.db = db;
    return db;
  }

  openRaw(version: number, options: IDBOpenOptions = {}): Promise<IDBDatabase> {
    const request = this.factory.open(this.name, version);
    request.onupgradeneeded = (event) => {
      const db = request.result;
      const tx = request.transaction;
      if (tx === null) {
        throw new Error('upgrade transaction is missing');
      }
      const from = event.oldVersion;
      const to = event.newVersion ?? version;
      // Synchronous on purpose: IndexedDB deactivates the versionchange
      // transaction as soon as the upgrade handler yields.
      for (const step of stepsBetween(from, to)) {
        this.applyStep(db, tx, step);
        if (options.failOnStep === step.revision || this.failOnStep === step.revision) {
          throw new Error('injected schema step failure');
        }
      }
      tx.objectStore('meta').put({ key: SCHEMA_REVISION_KEY, value: String(to) });
    };
    return new Promise<IDBDatabase>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('open blocked'));
    });
  }

  private applyStep(db: IDBDatabase, tx: IDBTransaction, step: SchemaStep): void {
    for (const spec of step.objectStores) {
      const store =
        spec.keyPath === null
          ? db.createObjectStore(spec.name, { autoIncrement: true })
          : db.createObjectStore(spec.name, { keyPath: spec.keyPath as string | string[] });
      for (const index of spec.indexes ?? []) {
        store.createIndex(index.name, index.keyPath as string | string[], {
          unique: index.unique ?? false,
        });
      }
    }
    for (const creation of step.indexes) {
      tx.objectStore(creation.store).createIndex(
        creation.index.name,
        creation.index.keyPath as string | string[],
        { unique: creation.index.unique ?? false },
      );
    }
  }

  async readRevision(db: IDBDatabase = this.database): Promise<string | undefined> {
    if (!db.objectStoreNames.contains('meta')) {
      return undefined;
    }
    const tx = db.transaction('meta', 'readonly');
    const record = await requestResult<{ key: string; value: string } | undefined>(
      tx.objectStore('meta').get(SCHEMA_REVISION_KEY),
    );
    return record?.value;
  }

  async writeRevision(raw: string, db: IDBDatabase = this.database): Promise<void> {
    const tx = db.transaction('meta', 'readwrite');
    tx.objectStore('meta').put({ key: SCHEMA_REVISION_KEY, value: raw });
    await transactionDone(tx);
  }

  storeNames(db: IDBDatabase = this.database): string[] {
    return Array.from(db.objectStoreNames).sort();
  }

  indexNames(store: string, db: IDBDatabase = this.database): string[] {
    const tx = db.transaction(store, 'readonly');
    return Array.from(tx.objectStore(store).indexNames).sort();
  }

  async put(store: string, value: unknown): Promise<void> {
    const tx = this.database.transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    await transactionDone(tx);
  }

  async get<T>(store: string, key: IDBValidKey): Promise<T | undefined> {
    const tx = this.database.transaction(store, 'readonly');
    return requestResult<T | undefined>(tx.objectStore(store).get(key));
  }

  async count(store: string): Promise<number> {
    const tx = this.database.transaction(store, 'readonly');
    return requestResult<number>(tx.objectStore(store).count());
  }

  close(): void {
    this.db?.close();
    this.db = undefined;
  }
}

// ---------------------------------------------------------------------------
// Checked-in fixture helpers (step 18 artifacts)
// ---------------------------------------------------------------------------

const STORAGE_FIXTURES = new URL('../../../fixtures/storage/', import.meta.url);

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Same canonical form as the fixture generator: sorted keys, byte arrays tagged. */
function canonical(value: unknown): string {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return JSON.stringify({ $integer: value.toString() });
  if (value instanceof Uint8Array) {
    return JSON.stringify({ $bytes: Buffer.from(value).toString('hex') });
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`;
  }
  throw new TypeError(`Unsupported canonical value: ${typeof value}`);
}

/** Decode the checked-in base64 SQLite fixture to a temp path for node:sqlite. */
function decodeV1Sqlite(target: string): void {
  const text = readFileSync(new URL('v1-store.sqlite.b64', STORAGE_FIXTURES), 'utf8');
  writeFileSync(target, Buffer.from(text.replaceAll(/\s+/g, ''), 'base64'));
}

/** Fixed statements per data table, so no identifier is ever interpolated. */
interface DataTableSql {
  readonly columns: string;
  readonly rows: string;
}

const DATA_TABLE_SQL: Readonly<Record<string, DataTableSql>> = {
  sessions: { columns: 'PRAGMA table_info(sessions)', rows: 'SELECT * FROM sessions' },
  vault: { columns: 'PRAGMA table_info(vault)', rows: 'SELECT * FROM vault' },
  workspaces: { columns: 'PRAGMA table_info(workspaces)', rows: 'SELECT * FROM workspaces' },
};

function dataTableSql(table: string): DataTableSql {
  const sql = DATA_TABLE_SQL[table];
  if (sql === undefined) {
    throw new Error('unknown data table');
  }
  return sql;
}

/** Canonical logical dump of one table: sorted column names and sorted rows. */
function canonicalSqliteTable(
  db: DatabaseSync,
  table: string,
): { columns: string[]; rows: string[] } {
  const sql = dataTableSql(table);
  const columns = (db.prepare(sql.columns).all() as { name: string }[])
    .map((column) => column.name)
    .sort();
  const rows = (db.prepare(sql.rows).all() as Record<string, unknown>[])
    .map((row) => canonical(Object.fromEntries(columns.map((column) => [column, row[column]]))))
    .sort();
  return { columns, rows };
}

/** Canonical row hashes of the encrypted data tables (meta changes by design). */
function dataRowHashes(db: DatabaseSync): Record<string, string> {
  const hashes: Record<string, string> = {};
  for (const table of ['workspaces', 'sessions', 'vault']) {
    hashes[table] = sha256(canonical(canonicalSqliteTable(db, table)));
  }
  return hashes;
}

function sqliteRows(db: DatabaseSync, table: string): Record<string, unknown>[] {
  return db.prepare(dataTableSql(table).rows).all() as Record<string, unknown>[];
}

function domStringList(list: DOMStringList): string[] {
  const values: string[] = [];
  for (let index = 0; index < list.length; index += 1) {
    values.push(list.item(index) as string);
  }
  return values;
}

/** Canonical IndexedDB dump in the fixture generator's logical format. */
async function dumpIndexedDb(harness: IndexedDBSchemaHarness): Promise<string> {
  const database = harness.database;
  const stores: unknown[] = [];
  for (const storeName of domStringList(database.objectStoreNames).sort()) {
    const tx = database.transaction([storeName], 'readonly');
    const store = tx.objectStore(storeName);
    const keys = await requestResult(store.getAllKeys());
    const values: unknown[] = await requestResult(store.getAll());
    const indexes = domStringList(store.indexNames)
      .sort()
      .map((indexName) => {
        const index = store.index(indexName);
        return { name: indexName, keyPath: index.keyPath, unique: index.unique };
      });
    const records = keys.map((key, position) => canonical({ key, value: values[position] })).sort();
    stores.push({ name: storeName, keyPath: store.keyPath, indexes, records });
  }
  return canonical({ database: database.name, version: database.version, stores });
}

const SQLITE_V2_TABLES = ['memory', 'meta', 'sessions', 'vault', 'workspaces'];
const SQLITE_V3_TABLES = [
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'sessions',
  'vault',
  'workspaces',
];
const SQLITE_V4_TABLES = [
  'attachment_blobs',
  'attachment_manifests',
  'attachment_records',
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'sessions',
  'vault',
  'workspaces',
];
const SQLITE_EXPECTED_TABLES = [
  'attachment_blobs',
  'attachment_manifests',
  'attachment_records',
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'search_audits',
  'sessions',
  'vault',
  'workspaces',
];
const SQLITE_V3_INDEXES = ['memory_workspace_idx', 'sessions_workspace_idx'];
const SQLITE_V4_INDEXES = [
  'attachment_blobs_session_idx',
  'attachment_blobs_workspace_idx',
  'attachment_manifests_workspace_idx',
  'attachment_records_session_idx',
  'attachment_records_workspace_idx',
  'memory_workspace_idx',
  'sessions_workspace_idx',
];
const SQLITE_EXPECTED_INDEXES = [
  'attachment_blobs_session_idx',
  'attachment_blobs_workspace_idx',
  'attachment_manifests_workspace_idx',
  'attachment_records_session_idx',
  'attachment_records_workspace_idx',
  'memory_workspace_idx',
  'search_audits_session_idx',
  'search_audits_workspace_idx',
  'sessions_workspace_idx',
];
const IDB_V2_STORES = ['memory', 'meta', 'sessions', 'vault', 'workspaces'];
const IDB_V3_STORES = [
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'sessions',
  'vault',
  'workspaces',
];
const IDB_V4_STORES = [
  'attachment_blobs',
  'attachment_manifests',
  'attachment_records',
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'sessions',
  'vault',
  'workspaces',
];
const IDB_EXPECTED_STORES = [
  'attachment_blobs',
  'attachment_manifests',
  'attachment_records',
  'memory',
  'meta',
  'provider_catalog',
  'provider_secrets',
  'search_audits',
  'sessions',
  'vault',
  'workspaces',
];

// Temp SQLite files shared by the SQLite and fixture proof suites.
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function tempDatabasePath(): string {
  const dir = mkdtempSync(join(tmpdir(), 'pi-mobile-schema-'));
  tempDirs.push(dir);
  return join(dir, 'store.sqlite');
}

// ---------------------------------------------------------------------------
// Registry
// ---------------------------------------------------------------------------

describe('schema revision registry', () => {
  it('declares ordered steps 1 through 5 with the current revision at 5', () => {
    expect(CURRENT_SUPPORTED_REVISION).toBe(5);
    expect(SCHEMA_STEPS.map((step) => step.revision)).toEqual([1, 2, 3, 4, 5]);
    expect(stepsBetween(0, 5).map((step) => step.revision)).toEqual([1, 2, 3, 4, 5]);
    expect(stepsBetween(1, 2).map((step) => step.revision)).toEqual([2]);
    expect(stepsBetween(2, 3).map((step) => step.revision)).toEqual([3]);
    expect(stepsBetween(3, 4).map((step) => step.revision)).toEqual([4]);
    expect(stepsBetween(4, 5).map((step) => step.revision)).toEqual([5]);
    expect(stepsBetween(5, 5)).toEqual([]);
  });

  it('never declares a plaintext title, archive or timestamp column', () => {
    const forbidden = /title|archive|timestamp|created_at|updated_at/i;
    for (const step of SCHEMA_STEPS) {
      for (const sql of step.sql) {
        expect(sql).not.toMatch(forbidden);
      }
      for (const store of step.objectStores) {
        expect(store.name).not.toMatch(forbidden);
        expect(String(store.keyPath)).not.toMatch(forbidden);
      }
      for (const creation of step.indexes) {
        expect(creation.index.name).not.toMatch(forbidden);
      }
    }
  });

  it('parses only canonical positive revisions and treats an absent row as fresh', () => {
    expect(parseStoredRevision(undefined)).toBeNull();
    expect(parseStoredRevision('1')).toBe(1);
    expect(parseStoredRevision('2')).toBe(2);
    expect(parseStoredRevision('3')).toBe(3);
    expect(parseStoredRevision('4')).toBe(4);
    expect(parseStoredRevision('5')).toBe(5);
    for (const raw of ['', '0', '-1', '1.5', '1e1', ' 2', '2 ', '02', 'abc', 'NaN']) {
      expect(() => parseStoredRevision(raw)).toThrow(UnsupportedSchemaVersion);
    }
  });

  it('reads a stored revision through a transaction handle', async () => {
    const tx: SchemaTransaction = {
      readMeta: async () => '5',
      writeMeta: async () => {},
      applyStep: async () => {},
    };
    await expect(readStoredRevision(tx)).resolves.toBe(5);
  });

  it('refuses a newer target and a downgrade without returning steps', () => {
    expect(() => stepsBetween(1, 6)).toThrow(UnsupportedSchemaVersion);
    expect(() => stepsBetween(5, 2)).toThrow(UnsupportedSchemaVersion);
    expect(() => stepsBetween(-1, 2)).toThrow(UnsupportedSchemaVersion);
    expect(() => stepsBetween(0, 0)).toThrow(UnsupportedSchemaVersion);
  });

  it('declares revision 5 identically for SQL and IndexedDB', () => {
    const step = schemaStep(5);
    expect(step).toBeDefined();
    expect(step?.objectStores.map((store) => store.name)).toEqual(['search_audits']);
    expect(step?.objectStores.map((store) => store.keyPath)).toEqual([
      ['workspace_id', 'session_id', 'turn_ref'],
    ]);
    expect(step?.objectStores.flatMap((store) => store.indexes ?? [])).toEqual([
      { name: 'workspace_id', keyPath: 'workspace_id' },
      { name: 'session', keyPath: ['workspace_id', 'session_id'] },
    ]);
    const tables = (step?.sql ?? [])
      .map((sql) => /CREATE TABLE (\w+)\(/.exec(sql)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(tables).toEqual(['search_audits']);
  });

  it('declares revision 4 identically for SQL and IndexedDB', () => {
    const step = schemaStep(4);
    expect(step).toBeDefined();
    expect(step?.objectStores.map((store) => store.name)).toEqual([
      'attachment_manifests',
      'attachment_records',
      'attachment_blobs',
    ]);
    expect(step?.objectStores.map((store) => store.keyPath)).toEqual([
      ['workspace_id', 'session_id'],
      ['workspace_id', 'session_id', 'attachment_id'],
      ['workspace_id', 'session_id', 'attachment_id', 'variant'],
    ]);
    const tables = (step?.sql ?? [])
      .map((sql) => /CREATE TABLE (\w+)\(/.exec(sql)?.[1])
      .filter((name): name is string => name !== undefined);
    expect(tables).toEqual(['attachment_manifests', 'attachment_records', 'attachment_blobs']);
  });

  it('declares revision 3 identically for SQL and IndexedDB', () => {
    const step = schemaStep(3);
    expect(step).toBeDefined();
    expect(step?.objectStores.map((store) => store.name)).toEqual([
      'provider_catalog',
      'provider_secrets',
    ]);
    expect(step?.objectStores.map((store) => store.keyPath)).toEqual(['scope', 'secret_ref']);
    expect(step?.objectStores.flatMap((store) => store.indexes ?? [])).toEqual([]);
    expect(step?.indexes).toEqual([]);
    // The same two logical tables, each keyed by its opaque id column.
    const tables = (step?.sql ?? []).map((sql) => /CREATE TABLE (\w+)\(/.exec(sql)?.[1]);
    expect(tables).toEqual(['provider_catalog', 'provider_secrets']);
    const primaryKeys = (step?.sql ?? []).map((sql) => /(\w+) TEXT PRIMARY KEY/.exec(sql)?.[1]);
    expect(primaryKeys).toEqual(['scope', 'secret_ref']);
  });
});

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

describe('schema migration on the SQLite harness', () => {
  it('fresh open initializes revision 5 in one transaction and survives reopen', async () => {
    const path = tempDatabasePath();
    const first = SQLiteSchemaHarness.open(path);
    await expect(openSchema(first)).resolves.toBe(5);
    expect(first.revision()).toBe('5');
    expect(first.tableNames()).toEqual(SQLITE_EXPECTED_TABLES);
    expect(first.indexNames()).toEqual(SQLITE_EXPECTED_INDEXES);
    first.close();

    const reopened = SQLiteSchemaHarness.open(path);
    await expect(openSchema(reopened)).resolves.toBe(5);
    expect(reopened.revision()).toBe('5');
    expect(reopened.tableNames()).toEqual(SQLITE_EXPECTED_TABLES);
    reopened.close();
  });

  it('stores no plaintext title, archive or timestamp column in any table', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);
    const forbidden = /title|archive|timestamp|created_at|updated_at/i;
    for (const table of SQLITE_EXPECTED_TABLES) {
      for (const column of harness.columns(table)) {
        expect(column).not.toMatch(forbidden);
      }
    }
    harness.close();
  });

  it('1 -> 2 adds the memory table and preserves every row', async () => {
    const harness = SQLiteSchemaHarness.open();
    await createAtRevision(harness, 1);
    harness.seedV1Rows();
    expect(harness.tableNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);

    await expect(migrate(harness, 2)).resolves.toBe(2);

    expect(harness.revision()).toBe('2');
    expect(harness.tableNames()).toEqual(SQLITE_V2_TABLES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    expect(harness.count('vault')).toBe(1);
    expect(harness.count('memory')).toBe(0);
    harness.close();
  });

  it('migrates the checked-in v1 fixture without changing a single workspace/session row', async () => {
    const path = tempDatabasePath();
    decodeV1Sqlite(path);
    const harness = SQLiteSchemaHarness.open(path);
    expect(harness.revision()).toBe('1');
    expect(harness.tableNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);
    const before = dataRowHashes(harness.db);

    await expect(migrate(harness, 3)).resolves.toBe(3);

    expect(harness.revision()).toBe('3');
    expect(harness.tableNames()).toEqual(SQLITE_V3_TABLES);
    expect(harness.indexNames()).toEqual(SQLITE_V3_INDEXES);
    // Before/after canonical row hashes are equal: every row survived verbatim.
    expect(dataRowHashes(harness.db)).toEqual(before);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    expect(harness.count('vault')).toBe(1);
    expect(harness.count('memory')).toBe(0);
    expect(harness.count('provider_catalog')).toBe(0);
    expect(harness.count('provider_secrets')).toBe(0);

    // The reserved memory table is empty after migration and writable only by
    // a fixture/test helper (F1 exposes no product memory write path).
    const workspaceId = (
      harness.db.prepare('SELECT workspace_id FROM workspaces').get() as { workspace_id: string }
    ).workspace_id;
    harness.db
      .prepare(
        'INSERT INTO memory(memory_id, workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
      )
      .run(
        'fixture-memory-1',
        workspaceId,
        new Uint8Array([7]),
        new Uint8Array([8]),
        new Uint8Array([9]),
        2,
      );
    expect(harness.count('memory')).toBe(1);
    // The workspace foreign key is enforced for that helper write.
    expect(() =>
      harness.db
        .prepare(
          'INSERT INTO memory(memory_id, workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
        )
        .run(
          'fixture-memory-2',
          'missing-workspace',
          new Uint8Array([7]),
          new Uint8Array([8]),
          new Uint8Array([9]),
          2,
        ),
    ).toThrow();
    harness.db.prepare('DELETE FROM memory WHERE memory_id = ?').run('fixture-memory-1');
    expect(harness.count('memory')).toBe(0);
    harness.close();
  });

  it('a failed fixture migration leaves the v1 rows and revision intact', async () => {
    const path = tempDatabasePath();
    decodeV1Sqlite(path);
    // Fails after `CREATE TABLE memory`, on the last statement of step 2.
    const harness = SQLiteSchemaHarness.open(path, {
      failOnSql: 'CREATE INDEX memory_workspace_idx',
    });
    const before = dataRowHashes(harness.db);

    await expect(migrate(harness, 2)).rejects.toThrow('injected schema step failure');

    expect(harness.revision()).toBe('1');
    expect(harness.tableNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);
    expect(harness.indexNames()).toEqual([]);
    expect(dataRowHashes(harness.db)).toEqual(before);
    harness.close();
  });

  it('a failing step rolls back to an intact revision 1', async () => {
    const harness = SQLiteSchemaHarness.open(undefined, {
      failOnSql: 'CREATE INDEX memory_workspace_idx',
    });
    await createAtRevision(harness, 1);
    harness.seedV1Rows();

    await expect(migrate(harness, 2)).rejects.toThrow('injected schema step failure');

    expect(harness.revision()).toBe('1');
    expect(harness.tableNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);
    expect(harness.indexNames()).toEqual([]);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    harness.close();
  });

  it('refuses revision 6 with no partial read or change', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);
    const before = harness.tableNames();

    await expect(migrate(harness, 6)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    expect(harness.revision()).toBe('5');
    expect(harness.tableNames()).toEqual(before);

    harness.setRevision('6');
    await expect(openSchema(harness)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    expect(harness.tableNames()).toEqual(before);
    harness.close();
  });

  it('refuses a downgrade and an invalid stored revision', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);

    await expect(migrate(harness, 1)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    expect(harness.revision()).toBe('5');

    for (const raw of ['0', '-1', '1.5', 'abc']) {
      harness.setRevision(raw);
      await expect(openSchema(harness)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
      expect(harness.tableNames()).toEqual(SQLITE_EXPECTED_TABLES);
    }
    harness.close();
  });

  it('2 -> 3 adds the provider tables as its own transaction and preserves every row', async () => {
    const harness = SQLiteSchemaHarness.open();
    await createAtRevision(harness, 2);
    harness.seedV1Rows();
    expect(harness.tableNames()).toEqual(SQLITE_V2_TABLES);

    await expect(migrate(harness, 3)).resolves.toBe(3);

    expect(harness.revision()).toBe('3');
    expect(harness.tableNames()).toEqual(SQLITE_V3_TABLES);
    expect(harness.indexNames()).toEqual(SQLITE_V3_INDEXES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    expect(harness.count('vault')).toBe(1);
    expect(harness.count('provider_catalog')).toBe(0);
    expect(harness.count('provider_secrets')).toBe(0);
    harness.close();
  });

  it('3 -> 4 adds the attachment tables as its own transaction and preserves every row', async () => {
    const harness = SQLiteSchemaHarness.open();
    await createAtRevision(harness, 3);
    harness.seedV1Rows();
    expect(harness.tableNames()).toEqual(SQLITE_V3_TABLES);

    await expect(migrate(harness, 4)).resolves.toBe(4);

    expect(harness.revision()).toBe('4');
    expect(harness.tableNames()).toEqual(SQLITE_V4_TABLES);
    expect(harness.indexNames()).toEqual(SQLITE_V4_INDEXES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    expect(harness.count('vault')).toBe(1);
    expect(harness.count('attachment_manifests')).toBe(0);
    expect(harness.count('attachment_records')).toBe(0);
    expect(harness.count('attachment_blobs')).toBe(0);
    harness.close();
  });

  it('4 -> 5 adds the search-audit table as its own transaction and preserves every row', async () => {
    const harness = SQLiteSchemaHarness.open();
    await createAtRevision(harness, 4);
    harness.seedV1Rows();
    expect(harness.tableNames()).toEqual(SQLITE_V4_TABLES);

    await expect(migrate(harness, 5)).resolves.toBe(5);

    expect(harness.revision()).toBe('5');
    expect(harness.tableNames()).toEqual(SQLITE_EXPECTED_TABLES);
    expect(harness.indexNames()).toEqual(SQLITE_EXPECTED_INDEXES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    expect(harness.count('vault')).toBe(1);
    expect(harness.count('search_audits')).toBe(0);
    harness.close();
  });

  it('a failing revision 5 step rolls back to an intact revision 4', async () => {
    const harness = SQLiteSchemaHarness.open(undefined, {
      failOnSql: 'CREATE INDEX search_audits_session_idx',
    });
    await createAtRevision(harness, 4);
    harness.seedV1Rows();

    await expect(migrate(harness, 5)).rejects.toThrow('injected schema step failure');

    expect(harness.revision()).toBe('4');
    expect(harness.tableNames()).not.toContain('search_audits');
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    harness.close();
  });

  it('stores only opaque search-audit ids and ciphertext envelopes in revision 5', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);
    expect(harness.columns('search_audits')).toEqual([
      'workspace_id',
      'session_id',
      'turn_ref',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);
    harness.close();
  });

  it('a failing revision 4 step rolls back to an intact revision 3', async () => {
    const harness = SQLiteSchemaHarness.open(undefined, {
      failOnSql: 'CREATE TABLE attachment_blobs',
    });
    await createAtRevision(harness, 3);
    harness.seedV1Rows();

    await expect(migrate(harness, 4)).rejects.toThrow('injected schema step failure');

    expect(harness.revision()).toBe('3');
    expect(harness.tableNames()).toEqual(SQLITE_V3_TABLES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    harness.close();
  });

  it('a failing revision 3 step rolls back to an intact revision 2', async () => {
    const harness = SQLiteSchemaHarness.open(undefined, {
      failOnSql: 'CREATE TABLE provider_secrets',
    });
    await createAtRevision(harness, 2);
    harness.seedV1Rows();

    await expect(migrate(harness, 3)).rejects.toThrow('injected schema step failure');

    expect(harness.revision()).toBe('2');
    expect(harness.tableNames()).toEqual(SQLITE_V2_TABLES);
    expect(harness.count('workspaces')).toBe(1);
    expect(harness.count('sessions')).toBe(1);
    harness.close();
  });

  it('stores only opaque attachment ids, fixed variants and ciphertext envelopes in revision 4', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);
    expect(harness.columns('attachment_manifests')).toEqual([
      'workspace_id',
      'session_id',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);
    expect(harness.columns('attachment_records')).toEqual([
      'workspace_id',
      'session_id',
      'attachment_id',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);
    expect(harness.columns('attachment_blobs')).toEqual([
      'workspace_id',
      'session_id',
      'attachment_id',
      'variant',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);
    harness.close();
  });

  it('stores only opaque provider keys and ciphertext envelopes in revision 3', async () => {
    const harness = SQLiteSchemaHarness.open();
    await openSchema(harness);
    const allowed = new Set(['scope', 'secret_ref', 'nonce', 'ciphertext', 'tag', 'revision']);
    for (const table of ['provider_catalog', 'provider_secrets']) {
      for (const column of harness.columns(table)) {
        expect(allowed.has(column)).toBe(true);
      }
    }
    expect(harness.columns('provider_catalog')).toEqual([
      'scope',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);
    expect(harness.columns('provider_secrets')).toEqual([
      'secret_ref',
      'nonce',
      'ciphertext',
      'tag',
      'revision',
    ]);

    const insertCatalog = harness.db.prepare(
      'INSERT INTO provider_catalog(scope, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)',
    );
    insertCatalog.run('global', new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3]), 1);
    expect(harness.count('provider_catalog')).toBe(1);
    // The single global scope is a SQL constraint, not an arbitrary key space.
    expect(() =>
      insertCatalog.run('other', new Uint8Array([1]), new Uint8Array([2]), new Uint8Array([3]), 1),
    ).toThrow();

    const insertSecret = harness.db.prepare(
      'INSERT INTO provider_secrets(secret_ref, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)',
    );
    insertSecret.run('sref_test', new Uint8Array([4]), new Uint8Array([5]), new Uint8Array([6]), 1);
    expect(harness.count('provider_secrets')).toBe(1);
    expect(() =>
      insertSecret.run(
        'sref_test',
        new Uint8Array([4]),
        new Uint8Array([5]),
        new Uint8Array([6]),
        2,
      ),
    ).toThrow();
    harness.close();
  });
});

// ---------------------------------------------------------------------------
// IndexedDB
// ---------------------------------------------------------------------------

describe('schema migration on the IndexedDB harness', () => {
  it('fresh open at version 5 creates every v1..v5 store/index and survives reopen', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(5);
    expect(harness.version).toBe(5);
    expect(await harness.readRevision()).toBe('5');
    expect(harness.storeNames()).toEqual(IDB_EXPECTED_STORES);
    expect(harness.indexNames('sessions')).toEqual(['workspace_id']);
    expect(harness.indexNames('memory')).toEqual(['workspace_id']);
    expect(harness.indexNames('provider_catalog')).toEqual([]);
    expect(harness.indexNames('provider_secrets')).toEqual([]);
    expect(harness.indexNames('attachment_manifests')).toEqual(['workspace_id']);
    expect(harness.indexNames('attachment_records')).toEqual(['session', 'workspace_id']);
    expect(harness.indexNames('attachment_blobs')).toEqual(['session', 'workspace_id']);
    expect(harness.indexNames('search_audits')).toEqual(['session', 'workspace_id']);
    harness.close();

    await harness.openAt(5);
    expect(harness.version).toBe(5);
    expect(await harness.readRevision()).toBe('5');
    expect(harness.storeNames()).toEqual(IDB_EXPECTED_STORES);
    harness.close();
  });

  it('1 -> 2 adds the memory store/index and preserves every row', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(1);
    expect(harness.storeNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });
    await harness.put('sessions', { workspace_id: 'ws-1', session_id: 's-1', revision: 1 });
    await harness.put('vault', { vault_id: 1, envelope: '{"version":1}', version: 1 });
    harness.close();

    await harness.openAt(2);
    expect(harness.version).toBe(2);
    expect(await harness.readRevision()).toBe('2');
    expect(harness.storeNames()).toEqual(IDB_V2_STORES);
    expect(harness.indexNames('sessions')).toEqual(['workspace_id']);
    expect(harness.indexNames('memory')).toEqual(['workspace_id']);
    expect(await harness.count('workspaces')).toBe(1);
    expect(await harness.count('sessions')).toBe(1);
    expect(await harness.count('vault')).toBe(1);
    expect(await harness.count('memory')).toBe(0);
    harness.close();
  });

  it('migrates the fixture v1 rows to the checked-in canonical v2 IndexedDB dump', async () => {
    const path = tempDatabasePath();
    decodeV1Sqlite(path);
    const sqlite = SQLiteSchemaHarness.open(path);
    const harness = new IndexedDBSchemaHarness({ name: 'pi-mobile-fixtures' });
    await harness.openAt(1);
    for (const table of ['workspaces', 'sessions', 'vault']) {
      for (const row of sqliteRows(sqlite.db, table)) {
        await harness.put(table, row);
      }
    }
    sqlite.close();
    harness.close();

    await harness.openAt(2);
    expect(harness.version).toBe(2);
    expect(await harness.readRevision()).toBe('2');
    expect(await harness.count('memory')).toBe(0);
    expect(await harness.count('workspaces')).toBe(1);
    expect(await harness.count('sessions')).toBe(1);

    // Identical canonical dump at revision 2: the checked-in v2 IDB fixture.
    const expected = JSON.parse(
      readFileSync(new URL('v2-store.idb.json', STORAGE_FIXTURES), 'utf8'),
    ) as unknown;
    expect(await dumpIndexedDb(harness)).toBe(canonical(expected));
    harness.close();
  });

  it('a failed fixture upgrade leaves the v1 IndexedDB rows and revision intact', async () => {
    const path = tempDatabasePath();
    decodeV1Sqlite(path);
    const sqlite = SQLiteSchemaHarness.open(path);
    // Fails after the memory store/index are created (end of step 2).
    const harness = new IndexedDBSchemaHarness({
      name: 'pi-mobile-fixtures',
      failOnStep: 2,
    });
    await harness.openAt(1);
    for (const table of ['workspaces', 'sessions', 'vault']) {
      for (const row of sqliteRows(sqlite.db, table)) {
        await harness.put(table, row);
      }
    }
    sqlite.close();
    const before = await dumpIndexedDb(harness);
    harness.close();

    await expect(harness.openAt(2)).rejects.toBeDefined();

    await harness.openAt(1);
    expect(harness.version).toBe(1);
    expect(await harness.readRevision()).toBe('1');
    expect(await dumpIndexedDb(harness)).toBe(before);
    harness.close();
  });

  it('a failing step aborts the upgrade and leaves an intact revision 1', async () => {
    const harness = new IndexedDBSchemaHarness({ failOnStep: 2 });
    await harness.openAt(1);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });
    await harness.put('sessions', { workspace_id: 'ws-1', session_id: 's-1', revision: 1 });
    harness.close();

    await expect(harness.openAt(2)).rejects.toBeDefined();

    await harness.openAt(1);
    expect(harness.version).toBe(1);
    expect(await harness.readRevision()).toBe('1');
    expect(harness.storeNames()).toEqual(['meta', 'sessions', 'vault', 'workspaces']);
    expect(await harness.count('workspaces')).toBe(1);
    expect(await harness.count('sessions')).toBe(1);
    harness.close();
  });

  it('refuses revision 6 with no partial read or change', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(5);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });

    await expect(harness.openAt(6)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    expect(harness.version).toBe(5);
    expect(await harness.readRevision()).toBe('5');
    expect(await harness.count('workspaces')).toBe(1);
    harness.close();
  });

  it('2 -> 3 adds the provider stores keyed by scope/secret_ref with no indexes', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(2);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });
    harness.close();

    await harness.openAt(3);
    expect(harness.version).toBe(3);
    expect(await harness.readRevision()).toBe('3');
    expect(harness.storeNames()).toEqual(IDB_V3_STORES);
    expect(harness.indexNames('provider_catalog')).toEqual([]);
    expect(harness.indexNames('provider_secrets')).toEqual([]);
    expect(await harness.count('workspaces')).toBe(1);

    await harness.put('provider_catalog', {
      scope: 'global',
      nonce: new Uint8Array([1]),
      ciphertext: new Uint8Array([2]),
      tag: new Uint8Array([3]),
      revision: 1,
    });
    await harness.put('provider_secrets', {
      secret_ref: 'sref_test',
      nonce: new Uint8Array([4]),
      ciphertext: new Uint8Array([5]),
      tag: new Uint8Array([6]),
      revision: 1,
    });
    expect(await harness.get('provider_catalog', 'global')).toBeDefined();
    expect(await harness.get('provider_secrets', 'sref_test')).toBeDefined();
    harness.close();
  });

  it('3 -> 4 adds the attachment stores and indexes while preserving rows', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(3);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });
    harness.close();

    await harness.openAt(4);
    expect(harness.version).toBe(4);
    expect(await harness.readRevision()).toBe('4');
    expect(harness.storeNames()).toEqual(IDB_V4_STORES);
    expect(harness.indexNames('attachment_records')).toEqual(['session', 'workspace_id']);
    expect(await harness.count('workspaces')).toBe(1);
    expect(await harness.count('attachment_manifests')).toBe(0);
    expect(await harness.count('attachment_records')).toBe(0);
    expect(await harness.count('attachment_blobs')).toBe(0);
    harness.close();
  });

  it('4 -> 5 adds the search_audits store and indexes while preserving rows', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(4);
    await harness.put('workspaces', { workspace_id: 'ws-1', revision: 1 });
    harness.close();

    await harness.openAt(5);
    expect(harness.version).toBe(5);
    expect(await harness.readRevision()).toBe('5');
    expect(harness.storeNames()).toEqual(IDB_EXPECTED_STORES);
    expect(harness.indexNames('search_audits')).toEqual(['session', 'workspace_id']);
    expect(await harness.count('workspaces')).toBe(1);
    expect(await harness.count('search_audits')).toBe(0);
    harness.close();
  });

  it('refuses a downgrade (VersionError) and an invalid stored revision', async () => {
    const harness = new IndexedDBSchemaHarness();
    await harness.openAt(5);

    await expect(harness.openAt(2)).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    harness.close();
    await expect(harness.openRaw(2)).rejects.toMatchObject({ name: 'VersionError' });

    await harness.openAt(5);
    for (const raw of ['0', '-1', '1.5', 'abc']) {
      await harness.writeRevision(raw);
      expect(() => parseStoredRevision(raw)).toThrow(UnsupportedSchemaVersion);
      // The stored value itself is what an adapter reads and validates at open.
      const stored = await harness.readRevision();
      expect(() => parseStoredRevision(stored)).toThrow(UnsupportedSchemaVersion);
    }
    expect(harness.storeNames()).toEqual(IDB_EXPECTED_STORES);
    harness.close();
  });
});
