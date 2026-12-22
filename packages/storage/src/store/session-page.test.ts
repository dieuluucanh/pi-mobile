/// <reference types="node" />
// The storage test config is platform-neutral by default. This file drives
// node:sqlite (SQLite adapter) and fake-indexeddb (IndexedDB adapter) directly,
// so it opts into Node types and installs the IndexedDB globals here.
import 'fake-indexeddb/auto';
import { DatabaseSync } from 'node:sqlite';

import {
  createSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from '../adapters/crypto/webcrypto.js';
import {
  SESSION_PAGE_SIZE,
  type SQLiteDriver,
  type SQLiteParams,
  type SQLiteRunResult,
  type SQLiteTransaction,
  type SessionRepository,
  type Vault,
  type WorkspaceRepository,
} from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createDurableMemoryKeyStore } from '../test-support/keys.js';
import { createVault, type VaultPersistence } from '../vault/index.js';
import { createIndexedDbStore, type IdbFactoryLike } from './indexeddb-store.js';
import { createSqliteStore } from './sqlite-store.js';

// ---------------------------------------------------------------------------
// Shared fixtures
// ---------------------------------------------------------------------------

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const BASE_TIME_MS = Date.parse('2026-03-01T00:00:00.000Z');
const TIME_GROUP_MS = 60_000;

function workspaceDocument(): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Page workspace',
  });
  if (!parsed.ok) {
    throw new Error('invalid workspace fixture');
  }
  return parsed.value;
}

function sessionId(index: number): string {
  return `session-${String(index).padStart(3, '0')}`;
}

/** Seven repeating timestamp groups so both order keys are exercised. */
function sessionTimestamp(index: number): string {
  return new Date(BASE_TIME_MS + (index % 7) * TIME_GROUP_MS).toISOString();
}

function sessionPayload(index: number): string {
  const encoded = encodeSessionPayload(
    createSessionPayload({
      sessionId: sessionId(index),
      workspaceId: WORKSPACE_ID,
      createdAt: sessionTimestamp(index),
    }),
  );
  if (!encoded.ok) {
    throw new Error('invalid session payload fixture');
  }
  return encoded.value;
}

/** Independent expected order: `updatedAt DESC, id ASC`. */
function expectedSessionIds(count: number): string[] {
  return Array.from({ length: count }, (_, index) => ({
    id: sessionId(index),
    updatedAt: sessionTimestamp(index),
  }))
    .sort((left, right) => {
      if (left.updatedAt !== right.updatedAt) {
        return left.updatedAt < right.updatedAt ? 1 : -1;
      }
      return left.id < right.id ? -1 : 1;
    })
    .map((entry) => entry.id);
}

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

interface PageHarness {
  readonly store: SessionRepository & WorkspaceRepository;
  resetObservations(): void;
  /** SQL statements (SQLite) or `mode:stores` descriptors (IndexedDB). */
  observedReads(): readonly string[];
}

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function createHarnessStore(): Promise<Vault> {
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    keyStore: createDurableMemoryKeyStore(),
    persistence: new MemoryVaultPersistence(),
  });
  await vault.create({ keySource: 'secure-store', keyHandle: 'test-key' });
  return vault;
}

async function populate(harness: PageHarness, count: number): Promise<void> {
  await harness.store.create(workspaceDocument());
  for (let index = 0; index < count; index += 1) {
    await harness.store.createSession({
      workspaceId: WORKSPACE_ID,
      sessionId: sessionId(index),
      payload: sessionPayload(index),
      now: sessionTimestamp(index),
    });
  }
}

/**
 * Seeds a large corpus with one workspace write.
 *
 * `listSessionsPage` reads only the encrypted workspace document's session
 * index (`readIndex`); the per-session payload rows are not part of the read
 * path under test here. Building the corpus one `createSession` at a time
 * re-seals the whole growing workspace document on every call (quadratic: the
 * 500th create rewrites an index of 500 entries), which pushed this test past
 * Vitest's 5000 ms timeout under full-suite load while its reads take ~20 ms.
 * Writing the same 500 index entries in a single `create` keeps the corpus at
 * 500 and the read path real (real adapter, real encrypted document, real
 * decryption) without the quadratic setup. The paging assertions and
 * `expectIndexOnlyReads` are unchanged, and the small-corpus tests above still
 * cover `createSession`.
 */
async function populateIndex(harness: PageHarness, count: number): Promise<void> {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Page workspace',
    sessionIndex: Array.from({ length: count }, (_, index) => ({
      id: sessionId(index),
      title: `Session ${index}`,
      updatedAt: sessionTimestamp(index),
      archived: false,
    })),
  });
  if (!parsed.ok) {
    throw new Error('invalid workspace fixture');
  }
  await harness.store.create(parsed.value);
}

/** Counter-based entropy: distinct nonces, no platform RNG, no wall clock. */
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

// ---------------------------------------------------------------------------
// SQLite adapter: the driver is the spy
// ---------------------------------------------------------------------------

interface RecordedCall {
  readonly sql: string;
  readonly params: readonly unknown[];
}

class RecordingDriver implements SQLiteDriver {
  readonly calls: RecordedCall[] = [];
  private readonly db: DatabaseSync;

  constructor(db: DatabaseSync) {
    this.db = db;
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async open(): Promise<void> {
    this.db.exec('PRAGMA foreign_keys = ON;');
  }

  async exec(sql: string): Promise<void> {
    this.calls.push({ sql, params: [] });
    this.db.exec(sql);
  }

  async run(sql: string, params: SQLiteParams = []): Promise<SQLiteRunResult> {
    this.calls.push({ sql, params: [...params] });
    const result = this.db.prepare(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    this.calls.push({ sql, params: [...params] });
    return this.db.prepare(sql).all(...params) as Row[];
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    this.calls.push({ sql, params: [...params] });
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  async transaction<Result>(
    fn: (transaction: SQLiteTransaction) => Promise<Result>,
  ): Promise<Result> {
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }
}

function schemaStore(driver: SQLiteDriver): SchemaStore {
  return {
    transaction: (fn) =>
      driver.transaction((tx) =>
        fn({
          readMeta: async (key) => {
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

async function createSqliteHarness(): Promise<PageHarness> {
  const db = new DatabaseSync(':memory:');
  const driver = new RecordingDriver(db);
  await driver.open();
  await openSchema(schemaStore(driver));

  const store = createSqliteStore({
    driver,
    vault: await createHarnessStore(),
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });

  cleanups.push(() => {
    db.close();
  });

  return {
    store,
    resetObservations: () => {
      driver.calls.length = 0;
    },
    observedReads: () => driver.calls.map((call) => call.sql),
  };
}

// ---------------------------------------------------------------------------
// IndexedDB adapter: the transaction spy is the spy
// ---------------------------------------------------------------------------

let databaseCounter = 0;

async function createIndexedDbHarness(): Promise<PageHarness> {
  databaseCounter += 1;
  const transactionSpy = vi.spyOn(IDBDatabase.prototype, 'transaction');
  const store = createIndexedDbStore({
    factory: indexedDB as unknown as IdbFactoryLike,
    name: `pi-mobile-session-page-${String(databaseCounter)}`,
    vault: await createHarnessStore(),
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();

  cleanups.push(() => {
    store.close();
  });

  return {
    store,
    resetObservations: () => {
      transactionSpy.mockClear();
    },
    observedReads: () =>
      transactionSpy.mock.calls.map((call) => {
        const stores = Array.isArray(call[0]) ? call[0].join(',') : String(call[0]);
        return `${call[1] ?? 'readonly'}:${stores}`;
      }),
  };
}

// ---------------------------------------------------------------------------
// Assertions
// ---------------------------------------------------------------------------

/**
 * The listing read only the workspace record: no session payload statement and
 * no plaintext metadata column/store. The workspace document's session index
 * is decrypted in memory after that single read.
 */
function expectIndexOnlyReads(harness: PageHarness): void {
  const reads = harness.observedReads();
  expect(reads.length).toBeGreaterThan(0);
  for (const read of reads) {
    expect(read).toMatch(/workspaces/);
    expect(read).not.toMatch(/sessions/i);
    expect(read).not.toMatch(/title|updated_at|archived|payload/i);
  }
}

const adapters = [
  ['sqlite', createSqliteHarness],
  ['indexeddb', createIndexedDbHarness],
] as const;

describe.each(adapters)('listSessionsPage over %s', (_label, createHarness) => {
  it('returns an empty page for zero sessions', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument());

    harness.resetObservations();
    const page = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 0,
      limit: SESSION_PAGE_SIZE,
    });

    expect(page).toEqual({ items: [], total: 0, hasMore: false });
    expectIndexOnlyReads(harness);
  });

  it('returns one session as the only page', async () => {
    const harness = await createHarness();
    await populate(harness, 1);

    harness.resetObservations();
    const page = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 0,
      limit: SESSION_PAGE_SIZE,
    });

    expect(page.total).toBe(1);
    expect(page.hasMore).toBe(false);
    expect(page.items.map((entry) => entry.id)).toEqual(expectedSessionIds(1));
    expectIndexOnlyReads(harness);
  });

  it('returns exactly one full page when the index holds exactly a page', async () => {
    const harness = await createHarness();
    await populate(harness, SESSION_PAGE_SIZE);

    harness.resetObservations();
    const first = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 0,
      limit: SESSION_PAGE_SIZE,
    });
    const second = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: SESSION_PAGE_SIZE,
      limit: SESSION_PAGE_SIZE,
    });

    expect(first.total).toBe(SESSION_PAGE_SIZE);
    expect(first.items).toHaveLength(SESSION_PAGE_SIZE);
    expect(first.items.map((entry) => entry.id)).toEqual(expectedSessionIds(SESSION_PAGE_SIZE));
    expect(first.hasMore).toBe(false);
    expect(second).toEqual({ items: [], total: SESSION_PAGE_SIZE, hasMore: false });
    expectIndexOnlyReads(harness);
  });

  it('pages the 500-session corpus in the documented order', async () => {
    const harness = await createHarness();
    await populateIndex(harness, 500);
    const expected = expectedSessionIds(500);

    harness.resetObservations();
    const first = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 0,
      limit: SESSION_PAGE_SIZE,
    });
    const middle = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 200,
      limit: SESSION_PAGE_SIZE,
    });
    const last = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 450,
      limit: SESSION_PAGE_SIZE,
    });
    const beyond = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 500,
      limit: SESSION_PAGE_SIZE,
    });
    const tail = await harness.store.listSessionsPage(WORKSPACE_ID, {
      offset: 499,
      limit: SESSION_PAGE_SIZE,
    });

    expect(first.total).toBe(500);
    expect(first.items).toHaveLength(SESSION_PAGE_SIZE);
    expect(first.items.map((entry) => entry.id)).toEqual(expected.slice(0, SESSION_PAGE_SIZE));
    expect(first.hasMore).toBe(true);

    expect(middle.items.map((entry) => entry.id)).toEqual(expected.slice(200, 250));
    expect(middle.hasMore).toBe(true);

    expect(last.items.map((entry) => entry.id)).toEqual(expected.slice(450, 500));
    expect(last.hasMore).toBe(false);

    expect(beyond).toEqual({ items: [], total: 500, hasMore: false });
    expect(tail.items.map((entry) => entry.id)).toEqual(expected.slice(499));

    expectIndexOnlyReads(harness);
  });
});
