/// <reference types="node" />
// The storage test config is platform-neutral by default. This harness drives
// node:sqlite directly (like schema.test.ts), so it opts into Node types here.
import { DatabaseSync } from 'node:sqlite';

import {
  appendMessage,
  attachmentMetadataFromDescriptor,
  buildWebSearchAuditEvent,
  createSessionPayload,
  encodeSessionPayload,
  parseConfigCatalogDocument,
  parseWorkspaceDocument,
  sessionTitle,
  validateAttachmentCandidate,
  type ConfigCatalog,
  type SecretRef,
  type SessionIndexEntry,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterEach, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from '../adapters/crypto/webcrypto.js';
import { Conflict, NotFound, RecordAuthenticationFailed } from '../errors.js';
import type {
  SQLiteDriver,
  SQLiteParams,
  SQLiteRunResult,
  SQLiteTransaction,
  Vault,
} from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createDurableMemoryKeyStore } from '../test-support/keys.js';
import { createVault, type VaultPersistence } from '../vault/index.js';
import {
  clearSqliteProtectedRecords,
  createSqliteStore,
  type SqliteStore,
} from './sqlite-store.js';

// ---------------------------------------------------------------------------
// Harness: node:sqlite driver, recording driver, in-memory vault
// ---------------------------------------------------------------------------

interface RecordedCall {
  readonly sql: string;
  readonly params: readonly unknown[];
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

/**
 * A real promise-based driver over `DatabaseSync` that records every statement
 * and can be armed to fail one statement, proving transaction rollback.
 */
class RecordingDriver implements SQLiteDriver {
  readonly calls: RecordedCall[] = [];
  failWhen: ((sql: string) => boolean) | undefined;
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
    this.maybeFail(sql);
    const result = this.db.prepare(sql).run(...params);
    return {
      changes: Number(result.changes),
      lastInsertRowid: result.lastInsertRowid,
    };
  }

  async all<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row[]> {
    this.calls.push({ sql, params: [...params] });
    this.maybeFail(sql);
    return this.db.prepare(sql).all(...params) as Row[];
  }

  async get<Row = unknown>(sql: string, params: SQLiteParams = []): Promise<Row | undefined> {
    this.calls.push({ sql, params: [...params] });
    this.maybeFail(sql);
    return this.db.prepare(sql).get(...params) as Row | undefined;
  }

  async transaction<Result>(
    fn: (transaction: SQLiteTransaction) => Promise<Result>,
  ): Promise<Result> {
    // Markers make transaction boundaries visible to tests that assert ordering.
    this.calls.push({ sql: 'BEGIN', params: [] });
    this.db.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn(this);
      this.db.exec('COMMIT;');
      this.calls.push({ sql: 'COMMIT', params: [] });
      return result;
    } catch (error) {
      this.db.exec('ROLLBACK;');
      this.calls.push({ sql: 'ROLLBACK', params: [] });
      throw error;
    }
  }

  async close(): Promise<void> {
    this.db.close();
  }

  private maybeFail(sql: string): void {
    if (this.failWhen?.(sql) === true) {
      throw new Error('injected statement failure');
    }
  }
}

function schemaStore(driver: SQLiteDriver): SchemaStore {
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

interface Harness {
  readonly driver: RecordingDriver;
  readonly vault: Vault;
  readonly store: SqliteStore;
}

const openDatabases: DatabaseSync[] = [];

afterEach(() => {
  while (openDatabases.length > 0) {
    openDatabases.pop()?.close();
  }
});

async function createHarness(): Promise<Harness> {
  const db = new DatabaseSync(':memory:');
  openDatabases.push(db);
  const driver = new RecordingDriver(db);
  await driver.open();
  await openSchema(schemaStore(driver));

  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    keyStore: createDurableMemoryKeyStore(),
    persistence: new MemoryVaultPersistence(),
  });
  await vault.create({ keySource: 'secure-store', keyHandle: 'test-key' });

  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  return { driver, vault, store };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_C = '33333333-3333-4333-8333-333333333333';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const T3 = '2026-01-01T00:02:00.000Z';
const T4 = '2026-01-01T00:03:00.000Z';
const T5 = '2026-01-01T00:04:00.000Z';

/** Every marker must stay out of driver parameters and raw stored bytes. */
const SECRET_MARKERS = [
  'SECRET WORKSPACE NAME',
  'SECRET AGENTS MARKDOWN',
  'SECRET WORKSPACE NOTE',
  'SECRET SYSTEM PROMPT',
  'SECRET USER MESSAGE',
  'SECRET ASSISTANT REPLY',
] as const;

function workspaceDocument(id: string, overrides: Record<string, unknown> = {}): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: id,
    name: 'SECRET WORKSPACE NAME',
    instructions: { agentsMd: 'SECRET AGENTS MARKDOWN', notes: 'SECRET WORKSPACE NOTE' },
    systemPrompt: 'SECRET SYSTEM PROMPT',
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
  store: SqliteStore,
  workspaceId: string,
  sessionId: string,
): Promise<SessionIndexEntry | undefined> {
  const workspace = await store.get(workspaceId);
  return workspace.document.sessionIndex.find((entry) => entry.id === sessionId);
}

async function rowCount(
  driver: RecordingDriver,
  table:
    | 'workspaces'
    | 'sessions'
    | 'memory'
    | 'attachment_manifests'
    | 'attachment_records'
    | 'attachment_blobs'
    | 'search_audits',
): Promise<number> {
  const rows = await driver.all<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
  return rows[0]?.count ?? 0;
}

const textDecoder = new TextDecoder();

function asText(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof Uint8Array) {
    return textDecoder.decode(value);
  }
  return undefined;
}

/** No driver write ever receives the plaintext document or payload. */
function expectCiphertextOnly(driver: RecordingDriver): void {
  const writes = driver.calls.filter((call) => /^\s*(INSERT|UPDATE)/i.test(call.sql));
  expect(writes.length).toBeGreaterThan(0);
  for (const call of writes) {
    for (const param of call.params) {
      const text = asText(param);
      if (text === undefined) {
        continue;
      }
      for (const marker of SECRET_MARKERS) {
        expect(text).not.toContain(marker);
      }
      expect(text).not.toContain('"schemaVersion"');
      expect(text).not.toContain('"entries"');
    }
  }
}

/** The raw stored bytes hold no plaintext either. */
async function expectRawRecordsEncrypted(driver: RecordingDriver): Promise<void> {
  const rows = [
    ...(await driver.all<{ nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array }>(
      'SELECT nonce, ciphertext, tag FROM workspaces',
    )),
    ...(await driver.all<{ nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array }>(
      'SELECT nonce, ciphertext, tag FROM sessions',
    )),
  ];
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    for (const field of [row.nonce, row.ciphertext, row.tag]) {
      const text = textDecoder.decode(field);
      for (const marker of SECRET_MARKERS) {
        expect(text).not.toContain(marker);
      }
      expect(text).not.toContain('"schemaVersion"');
      expect(text).not.toContain('"entries"');
    }
  }
}

// ---------------------------------------------------------------------------
// Workspace repository
// ---------------------------------------------------------------------------

describe('SqliteStore workspaces', () => {
  it('creates, reads, lists, updates and deletes optimistically', async () => {
    const { store } = await createHarness();
    const document = workspaceDocument(WORKSPACE_A);

    const created = await store.create(document);
    expect(created).toEqual({ document, revision: 1 });
    expect(await store.get(WORKSPACE_A)).toEqual(created);
    expect(await store.list()).toEqual([created]);
    await expect(store.create(document)).rejects.toBeInstanceOf(Conflict);

    const renamed = workspaceDocument(WORKSPACE_A, { name: 'Second name' });
    const updated = await store.update(renamed, 1);
    expect(updated.revision).toBe(2);
    expect((await store.get(WORKSPACE_A)).document.name).toBe('Second name');

    // A stale revision is a Conflict and never overwrites the newer write.
    await expect(store.update(document, 1)).rejects.toBeInstanceOf(Conflict);
    expect((await store.get(WORKSPACE_A)).document.name).toBe('Second name');

    await store.delete(WORKSPACE_A, 2);
    await expect(store.get(WORKSPACE_A)).rejects.toBeInstanceOf(NotFound);
    await expect(store.delete(WORKSPACE_A, 2)).rejects.toBeInstanceOf(NotFound);
    expect(await store.list()).toEqual([]);
  });

  it('parses documents before encryption and after decryption', async () => {
    const { driver, store, vault } = await createHarness();

    const invalid = { ...workspaceDocument(WORKSPACE_A), name: 42 };
    await expect(store.create(invalid as unknown as WorkspaceDocument)).rejects.toThrow(
      'The workspace document is invalid.',
    );
    expect(await rowCount(driver, 'workspaces')).toBe(0);

    await store.create(workspaceDocument(WORKSPACE_B));

    // Replace the row with a correctly authenticated but contract-invalid doc.
    const badDocument = JSON.stringify({
      schemaVersion: 1,
      workspace_id: WORKSPACE_B,
      name: 42,
    });
    const sealed = await vault.encrypt({
      plaintext: new TextEncoder().encode(badDocument),
      aad: encodeAad({
        domain: AAD_DOMAIN,
        kind: 'workspace',
        id: WORKSPACE_B,
        revision: 1,
      }),
    });
    await driver.run(
      'UPDATE workspaces SET nonce = ?, ciphertext = ?, tag = ? WHERE workspace_id = ?',
      [sealed.nonce, sealed.ciphertext, sealed.tag, WORKSPACE_B],
    );
    await expect(store.get(WORKSPACE_B)).rejects.toThrow('The workspace document is invalid.');
  });

  it('refuses a tampered workspace ciphertext', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const row = await driver.get<{ ciphertext: Uint8Array }>(
      'SELECT ciphertext FROM workspaces WHERE workspace_id = ?',
      [WORKSPACE_A],
    );
    const tampered = row!.ciphertext.slice();
    tampered[0] = tampered[0]! ^ 0x01;
    await driver.run('UPDATE workspaces SET ciphertext = ? WHERE workspace_id = ?', [
      tampered,
      WORKSPACE_A,
    ]);
    await expect(store.get(WORKSPACE_A)).rejects.toBeInstanceOf(RecordAuthenticationFailed);
  });
});

// ---------------------------------------------------------------------------
// Session repository and index maintenance
// ---------------------------------------------------------------------------

describe('SqliteStore sessions', () => {
  it('keeps the index entry and payload consistent through every mutation', async () => {
    const { store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));

    const first = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first question', now: T1 },
    ]);
    const created = await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: first.text,
      now: T1,
    });
    expect(created.revision).toBe(1);
    const projectId = (await store.get(WORKSPACE_A)).document.defaultProjectId;
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual({
      id: 'session-one',
      title: first.title,
      updatedAt: T1,
      archived: false,
      projectId,
    });
    expect((await store.getSession(WORKSPACE_A, 'session-one')).payload).toBe(first.text);
    expect((await store.get(WORKSPACE_A)).revision).toBe(2);

    const renamed = await store.renameSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 1,
      title: 'Renamed session',
      now: T2,
    });
    expect(renamed.revision).toBe(2);
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual({
      id: 'session-one',
      title: 'Renamed session',
      updatedAt: T2,
      archived: false,
      projectId,
    });
    expect((await store.get(WORKSPACE_A)).revision).toBe(3);

    const second = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first question', now: T1 },
      { role: 'assistant', text: 'SECRET ASSISTANT REPLY', now: T3 },
    ]);
    const appended = await store.appendMessage({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 2,
      payload: second.text,
      now: T3,
    });
    expect(appended.revision).toBe(3);
    // A rename wins over the payload-derived title.
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual({
      id: 'session-one',
      title: 'Renamed session',
      updatedAt: T3,
      archived: false,
      projectId,
    });
    expect((await store.getSession(WORKSPACE_A, 'session-one')).payload).toBe(second.text);
    expect((await store.get(WORKSPACE_A)).revision).toBe(4);

    const archived = await store.setSessionArchived({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 3,
      archived: true,
      now: T4,
    });
    expect(archived.revision).toBe(4);
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual({
      id: 'session-one',
      title: 'Renamed session',
      updatedAt: T4,
      archived: true,
      projectId,
    });
    expect((await store.get(WORKSPACE_A)).revision).toBe(5);

    const unarchived = await store.setSessionArchived({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 4,
      archived: false,
      now: T5,
    });
    expect(unarchived.revision).toBe(5);
    expect((await indexEntry(store, WORKSPACE_A, 'session-one'))?.archived).toBe(false);
    expect((await store.get(WORKSPACE_A)).revision).toBe(6);

    await store.deleteSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 5,
    });
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toBeUndefined();
    await expect(store.getSession(WORKSPACE_A, 'session-one')).rejects.toBeInstanceOf(NotFound);
    expect((await store.get(WORKSPACE_A)).revision).toBe(7);
  });

  it('sets the title from the first message unless the session was renamed', async () => {
    const { store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));

    const empty = sessionPayload(WORKSPACE_A, 'session-one', T1);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: empty.text,
      now: T1,
    });
    expect((await indexEntry(store, WORKSPACE_A, 'session-one'))?.title).toBe(empty.title);

    const withFirst = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first question', now: T2 },
    ]);
    await store.appendMessage({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 1,
      payload: withFirst.text,
      now: T2,
    });
    expect((await indexEntry(store, WORKSPACE_A, 'session-one'))?.title).toBe(withFirst.title);

    await store.renameSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 2,
      title: 'Manual title',
      now: T3,
    });
    const withReply = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first question', now: T2 },
      { role: 'assistant', text: 'SECRET ASSISTANT REPLY', now: T4 },
    ]);
    await store.appendMessage({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 3,
      payload: withReply.text,
      now: T4,
    });
    expect((await indexEntry(store, WORKSPACE_A, 'session-one'))?.title).toBe('Manual title');
  });

  it('sorts the index in memory and never queries payloads when listing', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));

    const fixtures = [
      { id: 'session-a', now: T2 },
      { id: 'session-b', now: T1 },
      { id: 'session-c', now: T2 },
    ];
    for (const fixture of fixtures) {
      const payload = sessionPayload(WORKSPACE_A, fixture.id, fixture.now, [
        { role: 'user', text: `SECRET USER MESSAGE ${fixture.id}`, now: fixture.now },
      ]);
      await store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: fixture.id,
        payload: payload.text,
        now: fixture.now,
      });
    }

    driver.calls.length = 0;
    const listed = await store.listSessions(WORKSPACE_A);
    // updatedAt DESC, then id ASC.
    expect(listed.map((entry) => entry.id)).toEqual(['session-a', 'session-c', 'session-b']);
    expect(driver.calls.filter((call) => /sessions/i.test(call.sql))).toEqual([]);

    driver.calls.length = 0;
    const page = await store.listSessionsPage(WORKSPACE_A, { offset: 1, limit: 1 });
    expect(page.items.map((entry) => entry.id)).toEqual(['session-c']);
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(true);
    expect(driver.calls.filter((call) => /sessions/i.test(call.sql))).toEqual([]);

    const lastPage = await store.listSessionsPage(WORKSPACE_A, { offset: 2, limit: 2 });
    expect(lastPage.items.map((entry) => entry.id)).toEqual(['session-b']);
    expect(lastPage.hasMore).toBe(false);
  });

  it('isolates workspaces on every read and write', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    await store.create(workspaceDocument(WORKSPACE_B));
    await store.create(workspaceDocument(WORKSPACE_C));

    const alpha = sessionPayload(WORKSPACE_A, 'shared', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE alpha', now: T1 },
    ]);
    const beta = sessionPayload(WORKSPACE_B, 'shared', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE beta', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'shared',
      payload: alpha.text,
      now: T1,
    });
    await store.createSession({
      workspaceId: WORKSPACE_B,
      sessionId: 'shared',
      payload: beta.text,
      now: T1,
    });

    expect((await store.listSessions(WORKSPACE_A)).map((entry) => entry.title)).toEqual([
      alpha.title,
    ]);
    expect((await store.listSessions(WORKSPACE_B)).map((entry) => entry.title)).toEqual([
      beta.title,
    ]);
    expect(await store.listSessions(WORKSPACE_C)).toEqual([]);
    expect((await store.getSession(WORKSPACE_A, 'shared')).payload).toBe(alpha.text);
    expect((await store.getSession(WORKSPACE_B, 'shared')).payload).toBe(beta.text);

    // Copy B's encrypted payload into A's row: the workspace-bound AAD refuses it.
    const row = await driver.get<{
      nonce: Uint8Array;
      ciphertext: Uint8Array;
      tag: Uint8Array;
      revision: number;
    }>(
      'SELECT nonce, ciphertext, tag, revision FROM sessions WHERE workspace_id = ? AND session_id = ?',
      [WORKSPACE_B, 'shared'],
    );
    await driver.run(
      'UPDATE sessions SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND session_id = ?',
      [row!.nonce, row!.ciphertext, row!.tag, row!.revision, WORKSPACE_A, 'shared'],
    );
    await expect(store.getSession(WORKSPACE_A, 'shared')).rejects.toBeInstanceOf(
      RecordAuthenticationFailed,
    );
  });

  it('fails a stale revision without changing the index or the payload', async () => {
    const { store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const payload = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: payload.text,
      now: T1,
    });

    const beforePayload = await store.getSession(WORKSPACE_A, 'session-one');
    const beforeIndex = await indexEntry(store, WORKSPACE_A, 'session-one');
    const beforeWorkspace = await store.get(WORKSPACE_A);

    await expect(
      store.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        expectedRevision: 0,
        title: 'Stale',
        now: T2,
      }),
    ).rejects.toBeInstanceOf(Conflict);
    await expect(
      store.deleteSession({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        expectedRevision: 0,
      }),
    ).rejects.toBeInstanceOf(Conflict);

    expect(await store.getSession(WORKSPACE_A, 'session-one')).toEqual(beforePayload);
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual(beforeIndex);
    expect(await store.get(WORKSPACE_A)).toEqual(beforeWorkspace);
  });

  it('rolls back the index when the payload write fails after it', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const payload = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: payload.text,
      now: T1,
    });
    const beforePayload = await store.getSession(WORKSPACE_A, 'session-one');
    const beforeIndex = await indexEntry(store, WORKSPACE_A, 'session-one');
    const beforeWorkspace = await store.get(WORKSPACE_A);

    driver.failWhen = (sql) => sql.startsWith('UPDATE sessions');
    await expect(
      store.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        expectedRevision: 1,
        title: 'Never stored',
        now: T2,
      }),
    ).rejects.toThrow('injected statement failure');
    driver.failWhen = undefined;

    expect(await store.getSession(WORKSPACE_A, 'session-one')).toEqual(beforePayload);
    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual(beforeIndex);
    expect(await store.get(WORKSPACE_A)).toEqual(beforeWorkspace);
  });

  it('refuses duplicate creates and invalid payloads without touching the index', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));

    await expect(
      store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        payload: 'not a pi session',
        now: T1,
      }),
    ).rejects.toThrow('The session payload is invalid.');
    expect(await rowCount(driver, 'sessions')).toBe(0);
    expect((await store.get(WORKSPACE_A)).revision).toBe(1);
    expect((await store.get(WORKSPACE_A)).document.sessionIndex).toEqual([]);

    const payload = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: payload.text,
      now: T1,
    });
    const beforeIndex = await indexEntry(store, WORKSPACE_A, 'session-one');
    const beforePayload = await store.getSession(WORKSPACE_A, 'session-one');
    const beforeWorkspace = await store.get(WORKSPACE_A);

    await expect(
      store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        payload: payload.text,
        now: T2,
      }),
    ).rejects.toBeInstanceOf(Conflict);
    await expect(
      store.appendMessage({
        workspaceId: WORKSPACE_A,
        sessionId: 'session-one',
        expectedRevision: 1,
        payload: 'not a pi session',
        now: T2,
      }),
    ).rejects.toThrow('The session payload is invalid.');

    expect(await indexEntry(store, WORKSPACE_A, 'session-one')).toEqual(beforeIndex);
    expect(await store.getSession(WORKSPACE_A, 'session-one')).toEqual(beforePayload);
    expect(await store.get(WORKSPACE_A)).toEqual(beforeWorkspace);
  });
});

// ---------------------------------------------------------------------------
// Cascade and ciphertext-only driver input
// ---------------------------------------------------------------------------

describe('SqliteStore cascade and encryption boundary', () => {
  it('cascades a workspace delete to the index and every payload', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    for (const sessionId of ['session-one', 'session-two']) {
      const payload = sessionPayload(WORKSPACE_A, sessionId, T1, [
        { role: 'user', text: `SECRET USER MESSAGE ${sessionId}`, now: T1 },
      ]);
      await store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId,
        payload: payload.text,
        now: T1,
      });
    }
    expect(await rowCount(driver, 'sessions')).toBe(2);

    await store.delete(WORKSPACE_A, (await store.get(WORKSPACE_A)).revision);
    expect(await rowCount(driver, 'workspaces')).toBe(0);
    expect(await rowCount(driver, 'sessions')).toBe(0);
    await expect(store.get(WORKSPACE_A)).rejects.toBeInstanceOf(NotFound);
    await expect(store.getSession(WORKSPACE_A, 'session-one')).rejects.toBeInstanceOf(NotFound);
  });

  it('restores the cascade when the workspace delete fails', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const payload = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: payload.text,
      now: T1,
    });
    const revision = (await store.get(WORKSPACE_A)).revision;

    driver.failWhen = (sql) => sql.startsWith('DELETE FROM workspaces');
    await expect(store.delete(WORKSPACE_A, revision)).rejects.toThrow('injected statement failure');
    driver.failWhen = undefined;

    expect(await rowCount(driver, 'workspaces')).toBe(1);
    expect(await rowCount(driver, 'sessions')).toBe(1);
    expect((await store.get(WORKSPACE_A)).revision).toBe(revision);
    expect((await store.getSession(WORKSPACE_A, 'session-one')).payload).toBe(payload.text);
  });

  it('never passes a plaintext workspace or payload to the driver', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const first = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
    ]);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      payload: first.text,
      now: T1,
    });
    const second = sessionPayload(WORKSPACE_A, 'session-one', T1, [
      { role: 'user', text: 'SECRET USER MESSAGE first', now: T1 },
      { role: 'assistant', text: 'SECRET ASSISTANT REPLY', now: T2 },
    ]);
    await store.appendMessage({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 1,
      payload: second.text,
      now: T2,
    });
    await store.setSessionArchived({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-one',
      expectedRevision: 2,
      archived: true,
      now: T3,
    });

    expectCiphertextOnly(driver);
    await expectRawRecordsEncrypted(driver);

    // A workspace write always carries three encrypted fields, never the doc.
    const workspaceWrite = driver.calls.find((call) =>
      call.sql.startsWith('INSERT INTO workspaces'),
    );
    expect(workspaceWrite).toBeDefined();
    const blobs = workspaceWrite!.params.filter((param) => param instanceof Uint8Array);
    expect(blobs).toHaveLength(3);
    for (const blob of blobs) {
      expect((blob as Uint8Array).length).toBeGreaterThan(0);
    }
  });
});

// ---------------------------------------------------------------------------
// Memory repository: SQLite-specific statements only
// ---------------------------------------------------------------------------

const MEMORY_ONE = 'memory-one';
const MEMORY_DOCUMENT = 'opaque encoded memory document';

describe('SqliteStore memory (SQLite-specific)', () => {
  it('inserts a memory row with a plain INSERT and no overwrite clause', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    driver.calls.length = 0;

    await store.createMemory({
      workspaceId: WORKSPACE_A,
      memoryId: MEMORY_ONE,
      document: MEMORY_DOCUMENT,
    });

    const inserts = driver.calls.filter((call) => /^\s*INSERT INTO memory/i.test(call.sql));
    expect(inserts).toHaveLength(1);
    expect(inserts[0]!.sql).not.toMatch(/REPLACE|ON CONFLICT|UPSERT/i);
    const params = inserts[0]!.params;
    expect(params[0]).toBe(MEMORY_ONE);
    expect(params[1]).toBe(WORKSPACE_A);
    expect(params[5]).toBe(1);
    expect(params.filter((param) => param instanceof Uint8Array)).toHaveLength(3);
  });

  it('reads one memory row by workspace and memory id', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    await store.createMemory({
      workspaceId: WORKSPACE_A,
      memoryId: MEMORY_ONE,
      document: MEMORY_DOCUMENT,
    });
    driver.calls.length = 0;

    const stored = await store.getMemory({
      workspaceId: WORKSPACE_A,
      memoryId: MEMORY_ONE,
      revision: 1,
    });
    expect(stored.document).toBe(MEMORY_DOCUMENT);

    const selects = driver.calls.filter((call) =>
      /FROM memory WHERE workspace_id = \? AND memory_id = \?/i.test(call.sql),
    );
    expect(selects).toHaveLength(1);
    expect(selects[0]!.params).toEqual([WORKSPACE_A, MEMORY_ONE]);
  });

  it('reports a missing workspace as NotFound instead of a raw foreign-key error', async () => {
    const { driver, store } = await createHarness();

    const error = await store
      .createMemory({
        workspaceId: WORKSPACE_C,
        memoryId: MEMORY_ONE,
        document: MEMORY_DOCUMENT,
      })
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(NotFound);
    expect((error as NotFound).resource).toBe('workspace');
    expect(await rowCount(driver, 'memory')).toBe(0);
    expect(driver.calls.filter((call) => /^\s*INSERT INTO memory/i.test(call.sql))).toEqual([]);
  });

  it('deletes memory rows before the workspace row in the same transaction', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    await store.createMemory({
      workspaceId: WORKSPACE_A,
      memoryId: MEMORY_ONE,
      document: MEMORY_DOCUMENT,
    });
    const revision = (await store.get(WORKSPACE_A)).revision;
    driver.calls.length = 0;

    await store.delete(WORKSPACE_A, revision);

    const sqls = driver.calls.map((call) => call.sql);
    const begin = sqls.indexOf('BEGIN');
    const memoryDelete = sqls.findIndex((sql) =>
      /^DELETE FROM memory WHERE workspace_id = \?$/.test(sql),
    );
    const workspaceDelete = sqls.findIndex((sql) => /^DELETE FROM workspaces/i.test(sql));
    const commit = sqls.indexOf('COMMIT');
    expect(begin).toBeGreaterThanOrEqual(0);
    expect(memoryDelete).toBeGreaterThan(begin);
    expect(workspaceDelete).toBeGreaterThan(memoryDelete);
    expect(commit).toBeGreaterThan(workspaceDelete);
    expect(await rowCount(driver, 'memory')).toBe(0);
  });
});

describe('SqliteStore reset cleanup', () => {
  it('removes workspaces, sessions, attachments, search audits and provider records together', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const first = sessionPayload(WORKSPACE_A, 'session-reset', T1);
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-reset',
      payload: first.text,
      now: T1,
    });
    const event = buildWebSearchAuditEvent({
      sessionRef: 'session-reset',
      turnRef: 'turn-reset',
      providerId: 'provider-a',
      timestamp: T1,
      outcome: 'completed',
      counts: { toolCalls: 1, sources: 1 },
      costBucket: 'low',
    });
    if (event === null) throw new Error('invalid audit fixture');
    await store.searchAudits.appendSearchAudit({
      workspaceId: WORKSPACE_A,
      sessionId: 'session-reset',
      event,
    });
    expect(await rowCount(driver, 'search_audits')).toBe(1);

    await driver.transaction(async (transaction) => {
      await clearSqliteProtectedRecords(transaction);
    });

    expect(await rowCount(driver, 'workspaces')).toBe(0);
    expect(await rowCount(driver, 'search_audits')).toBe(0);
    expect(await driver.all('SELECT * FROM sessions')).toEqual([]);
    expect(await driver.all('SELECT * FROM provider_secrets')).toEqual([]);
    expect(await driver.all('SELECT * FROM vault')).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// Provider catalog and secrets
// ---------------------------------------------------------------------------

const SECRET_REF = 'sref_rawSqliteSecretRef1234' as SecretRef;

function catalogFixture(name: string): ConfigCatalog {
  const result = parseConfigCatalogDocument({
    schemaVersion: 1,
    providers: [
      { id: 'provider-a', name, baseUrl: 'https://api.example.com', api: 'openai-completions' },
    ],
    models: [],
  });
  if (!result.ok) {
    throw new Error('invalid catalog fixture');
  }
  return result.value;
}

describe('SqliteStore provider catalog and secrets', () => {
  it('stores catalog and secret rows as ciphertext with no plaintext substring', async () => {
    const { driver, store } = await createHarness();
    const providerName = 'SECRET PROVIDER NAME';
    const secretText = 'sk-test-not-a-real-secret-value';

    const catalog = await store.providerCatalog.put(catalogFixture(providerName), null);
    expect(catalog.revision).toBe(1);
    const secretBytes = new TextEncoder().encode(secretText);
    expect(await store.providerSecrets.put(SECRET_REF, secretBytes, null)).toBe(1);

    const rows = [
      ...(await driver.all<{ nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array }>(
        'SELECT nonce, ciphertext, tag FROM provider_catalog',
      )),
      ...(await driver.all<{ nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array }>(
        'SELECT nonce, ciphertext, tag FROM provider_secrets',
      )),
    ];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      for (const field of [row.nonce, row.ciphertext, row.tag]) {
        const text = textDecoder.decode(field);
        expect(text).not.toContain(providerName);
        expect(text).not.toContain('api.example.com');
        expect(text).not.toContain(secretText);
        expect(text).not.toContain('"schemaVersion"');
      }
    }

    // Only the opaque keys and revisions are plaintext columns.
    expect(await driver.all('SELECT scope, revision FROM provider_catalog')).toEqual([
      { scope: 'global', revision: 1 },
    ]);
    expect(await driver.all('SELECT secret_ref, revision FROM provider_secrets')).toEqual([
      { secret_ref: SECRET_REF, revision: 1 },
    ]);
    expect(await store.providerSecrets.listRefs()).toEqual([SECRET_REF]);
  });

  it('restores the catalog and secret rows when an optimistic write is rolled back', async () => {
    const { driver, store } = await createHarness();
    const catalog = await store.providerCatalog.put(catalogFixture('Race'), null);
    const original = new TextEncoder().encode('sk-test-not-a-real-secret-original');
    await store.providerSecrets.put(SECRET_REF, original, null);

    driver.failWhen = (sql) => sql.startsWith('UPDATE provider_secrets');
    await expect(
      store.providerSecrets.put(
        SECRET_REF,
        new TextEncoder().encode('sk-test-not-a-real-secret-next'),
        1,
      ),
    ).rejects.toThrow('injected statement failure');
    driver.failWhen = undefined;

    expect(await store.providerCatalog.get()).toEqual(catalog);
    expect(await store.providerSecrets.get(SECRET_REF)).toEqual({
      ref: SECRET_REF,
      secret: original,
      revision: 1,
    });
  });
});

describe('SqliteStore attachment writes', () => {
  it('rolls back manifest, metadata and blob rows when a write fails mid-transaction', async () => {
    const { driver, store } = await createHarness();
    await store.create(workspaceDocument(WORKSPACE_A));
    const sessionId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId,
      payload: sessionPayload(WORKSPACE_A, sessionId, T1).text,
      now: T1,
    });
    const validated = validateAttachmentCandidate({
      attachmentId: 'att_fail_1',
      filename: 'secret-report.pdf',
      declaredMimeType: 'application/pdf',
      bytes: new TextEncoder().encode('%PDF-1.4\nbody\n%%EOF\n'),
    });
    if (!validated.ok) {
      throw new Error('invalid attachment fixture');
    }
    const metadata = attachmentMetadataFromDescriptor({
      descriptor: validated.value,
      state: 'ready',
      createdAt: T1,
      hasThumbnail: false,
    });
    driver.failWhen = (sql) => sql.startsWith('INSERT INTO attachment_blobs');
    await expect(
      store.attachments.putAttachment({
        workspaceId: WORKSPACE_A,
        sessionId,
        metadata,
        original: new TextEncoder().encode('%PDF-1.4\nbody\n%%EOF\n'),
        expectedManifestRevision: null,
      }),
    ).rejects.toThrow('injected statement failure');
    driver.failWhen = undefined;
    expect(await rowCount(driver, 'attachment_manifests')).toBe(0);
    expect(await rowCount(driver, 'attachment_records')).toBe(0);
    expect(await rowCount(driver, 'attachment_blobs')).toBe(0);
  });
});
