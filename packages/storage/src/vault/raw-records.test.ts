/// <reference types="node" />
// Raw-record evidence: the bytes actually persisted by the SQLite and
// IndexedDB stores are inspected directly. Markers placed in a workspace name,
// its instructions, a session message and a reserved memory body must never
// appear in plaintext, while decryption through the vault returns the expected
// records. A wrong passphrase must leave every ciphertext byte unchanged.
import 'fake-indexeddb/auto';

import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterAll, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { createWebHistoryKeyStore, WEB_HISTORY_KEY_HANDLE } from '../adapters/web-history-key.js';
import {
  VaultLocked,
  VaultUnavailable,
  WrongPassphrase,
  RecordAuthenticationFailed,
} from '../errors.js';
import { createNodeSqliteDriver } from '../node.js';
import type { SQLiteDriver, Vault, WorkspaceRepository, SessionRepository } from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createIndexedDbStore, type IdbFactoryLike } from '../store/indexeddb-store.js';
import { createSqliteStore } from '../store/sqlite-store.js';
import { createVault, encodeUtf8, type VaultPersistence } from './index.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_OTHER_ID = '22222222-2222-4222-8222-222222222222';
const SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMORY_ID = 'memory-fixture-1';
const MEMORY_OTHER_ID = 'memory-fixture-2';
const PROJECT_ID = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d';
const NOW = '2026-01-01T00:00:00.000Z';
const PASSPHRASE = 'correct horse battery staple';
const WRONG_PASSPHRASE = 'a completely different passphrase';

/**
 * Distinctive markers. They are ordinary text, so a plaintext leak anywhere in
 * a stored value would be found by a raw substring search.
 */
const MARKERS = {
  workspaceName: 'WS-NAME-MARKER-7f3a',
  agentsMd: 'AGENTS-MD-MARKER-8b21',
  notes: 'WORKSPACE-NOTES-MARKER-9c42',
  systemPrompt: 'SYSTEM-PROMPT-MARKER-a153',
  sessionMessage: 'SESSION-MESSAGE-MARKER-b264',
  memoryBody: 'MEMORY-BODY-MARKER-c375',
  memoryOtherBody: 'MEMORY-OTHER-BODY-MARKER-d486',
  projectName: 'PROJECT-NAME-MARKER-e597',
  projectInstructions: 'PROJECT-INSTRUCTIONS-MARKER-f6a8',
} as const;

const ALL_MARKERS = Object.values(MARKERS);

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

interface SealedRecord {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
}

interface MemoryRecord extends SealedRecord {
  readonly workspaceId: string;
  readonly memoryId: string;
  readonly revision: number;
}

interface RawTarget {
  writeMemory(input: {
    readonly memoryId: string;
    readonly workspaceId: string;
    readonly sealed: SealedRecord;
  }): Promise<void>;
  readMemory(memoryId: string): Promise<MemoryRecord>;
  rawText(): Promise<string>;
  ciphertexts(): Promise<readonly Uint8Array[]>;
}

interface Harness {
  readonly vault: Vault;
  readonly persistence: MemoryVaultPersistence;
  readonly workspaces: WorkspaceRepository;
  readonly sessions: SessionRepository;
  readonly target: RawTarget;
  close(): Promise<void>;
}

function workspaceDocument(id: string = WORKSPACE_ID): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: id,
    name: MARKERS.workspaceName,
    instructions: { agentsMd: MARKERS.agentsMd, notes: MARKERS.notes },
    systemPrompt: MARKERS.systemPrompt,
    projects: [
      {
        id: PROJECT_ID,
        name: MARKERS.projectName,
        archived: false,
        instructions: { agentsMd: MARKERS.projectInstructions, notes: null },
      },
    ],
    defaultProjectId: PROJECT_ID,
    lastActiveProjectId: PROJECT_ID,
  });
  if (!result.ok) {
    throw new Error('invalid workspace fixture');
  }
  return result.value;
}

function sessionPayload(): string {
  let document = createSessionPayload({
    workspaceId: WORKSPACE_ID,
    sessionId: SESSION_ID,
    createdAt: NOW,
  });
  document = appendMessage(document, { role: 'user', text: MARKERS.sessionMessage, now: NOW });
  const encoded = encodeSessionPayload(document);
  if (!encoded.ok) {
    throw new Error('invalid session fixture');
  }
  return encoded.value;
}

function recordAad(kind: string, id: string, revision: number): Uint8Array {
  return encodeAad({ domain: AAD_DOMAIN, kind, id, revision });
}

function memoryAad(workspaceId: string, memoryId: string, revision: number): Uint8Array {
  return recordAad('memory', `${workspaceId}/${memoryId}`, revision);
}

// ---------------------------------------------------------------------------
// Raw value rendering
// ---------------------------------------------------------------------------

function flattenValue(value: unknown, out: string[]): void {
  if (value instanceof Uint8Array) {
    // Both the printable byte view and the hex view, so a marker split across
    // fields is still visible to the substring search.
    out.push(Buffer.from(value).toString('latin1'));
    out.push(Buffer.from(value).toString('hex'));
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      flattenValue(item, out);
    }
    return;
  }
  if (value !== null && typeof value === 'object') {
    for (const key of Object.keys(value).sort()) {
      out.push(key);
      flattenValue((value as Record<string, unknown>)[key], out);
    }
    return;
  }
  out.push(String(value));
}

function renderRaw(values: readonly unknown[]): string {
  const out: string[] = [];
  for (const value of values) {
    flattenValue(value, out);
  }
  return out.join('\n');
}

function hashCiphertexts(parts: readonly Uint8Array[], envelope: string | undefined): string {
  const hash = createHash('sha256');
  hash.update(envelope ?? '');
  for (const part of parts) {
    hash.update(`:${String(part.length)}:`);
    hash.update(part);
  }
  return hash.digest('hex');
}

// ---------------------------------------------------------------------------
// SQLite harness
// ---------------------------------------------------------------------------

function sqliteSchemaStore(driver: SQLiteDriver): SchemaStore {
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

class SqliteRawTarget implements RawTarget {
  constructor(private readonly driver: SQLiteDriver) {}

  async writeMemory(input: {
    readonly memoryId: string;
    readonly workspaceId: string;
    readonly sealed: SealedRecord;
  }): Promise<void> {
    await this.driver.run(
      'INSERT INTO memory(memory_id, workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
      [
        input.memoryId,
        input.workspaceId,
        input.sealed.nonce,
        input.sealed.ciphertext,
        input.sealed.tag,
        1,
      ],
    );
  }

  async readMemory(memoryId: string): Promise<MemoryRecord> {
    const row = await this.driver.get<
      SealedRecord & { workspace_id: string; memory_id: string; revision: number }
    >(
      'SELECT workspace_id, memory_id, nonce, ciphertext, tag, revision FROM memory WHERE memory_id = ?',
      [memoryId],
    );
    if (row === undefined) {
      throw new Error('memory record missing');
    }
    return {
      workspaceId: row.workspace_id,
      memoryId: row.memory_id,
      revision: row.revision,
      nonce: row.nonce,
      ciphertext: row.ciphertext,
      tag: row.tag,
    };
  }

  async rawText(): Promise<string> {
    const values: unknown[] = [];
    for (const table of ['meta', 'workspaces', 'sessions', 'vault', 'memory']) {
      values.push(...(await this.driver.all<Record<string, unknown>>(`SELECT * FROM ${table}`)));
    }
    return renderRaw(values);
  }

  async ciphertexts(): Promise<readonly Uint8Array[]> {
    const statements = [
      'SELECT nonce, ciphertext, tag FROM workspaces ORDER BY workspace_id',
      'SELECT nonce, ciphertext, tag FROM sessions ORDER BY workspace_id, session_id',
      'SELECT nonce, ciphertext, tag FROM memory ORDER BY memory_id',
    ];
    const parts: Uint8Array[] = [];
    for (const sql of statements) {
      for (const row of await this.driver.all<SealedRecord>(sql)) {
        parts.push(row.nonce, row.ciphertext, row.tag);
      }
    }
    return parts;
  }
}

// ---------------------------------------------------------------------------
// IndexedDB harness
// ---------------------------------------------------------------------------

function idbRequest<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error);
    };
  });
}

async function withRawDatabase<Result>(
  name: string,
  fn: (database: IDBDatabase) => Promise<Result>,
): Promise<Result> {
  const database = await idbRequest(indexedDB.open(name));
  try {
    return await fn(database);
  } finally {
    database.close();
  }
}

class IndexedDbRawTarget implements RawTarget {
  constructor(private readonly name: string) {}

  async writeMemory(input: {
    readonly memoryId: string;
    readonly workspaceId: string;
    readonly sealed: SealedRecord;
  }): Promise<void> {
    await withRawDatabase(this.name, async (database) => {
      await new Promise<void>((resolve, reject) => {
        const transaction = database.transaction('memory', 'readwrite');
        transaction.objectStore('memory').put({
          memory_id: input.memoryId,
          workspace_id: input.workspaceId,
          nonce: input.sealed.nonce,
          ciphertext: input.sealed.ciphertext,
          tag: input.sealed.tag,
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
    });
  }

  async readMemory(memoryId: string): Promise<MemoryRecord> {
    const row = await withRawDatabase(this.name, (database) =>
      idbRequest(
        database
          .transaction('memory', 'readonly')
          .objectStore('memory')
          .get(memoryId) as IDBRequest<
          (SealedRecord & { workspace_id: string; memory_id: string; revision: number }) | undefined
        >,
      ),
    );
    if (row === undefined) {
      throw new Error('memory record missing');
    }
    return {
      workspaceId: row.workspace_id,
      memoryId: row.memory_id,
      revision: row.revision,
      nonce: row.nonce,
      ciphertext: row.ciphertext,
      tag: row.tag,
    };
  }

  async rawText(): Promise<string> {
    const values = await withRawDatabase(this.name, async (database) => {
      const collected: unknown[] = [];
      for (const storeName of Array.from(database.objectStoreNames).sort()) {
        const records = await idbRequest(
          database.transaction(storeName, 'readonly').objectStore(storeName).getAll(),
        );
        collected.push(storeName, ...records);
      }
      return collected;
    });
    return renderRaw(values);
  }

  async ciphertexts(): Promise<readonly Uint8Array[]> {
    return withRawDatabase(this.name, async (database) => {
      const parts: Uint8Array[] = [];
      for (const storeName of ['memory', 'sessions', 'workspaces']) {
        const records = await idbRequest(
          database.transaction(storeName, 'readonly').objectStore(storeName).getAll() as IDBRequest<
            SealedRecord[]
          >,
        );
        for (const record of records) {
          parts.push(record.nonce, record.ciphertext, record.tag);
        }
      }
      return parts;
    });
  }
}

// ---------------------------------------------------------------------------
// Harness construction
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), 'pi-raw-records-'));
let sqliteCounter = 0;
let historyCounter = 0;
let idbCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function createPassphraseVault(
  persistence: MemoryVaultPersistence,
  random: RandomSource,
): ReturnType<typeof createVault> {
  return createVault({
    crypto: createWebCryptoCryptoPort(random),
    kdf: createWebCryptoKdfPort(),
    persistence,
  });
}

async function openSqliteHarness(
  vault: Vault,
  persistence: MemoryVaultPersistence,
): Promise<Harness> {
  sqliteCounter += 1;
  const driver = createNodeSqliteDriver(join(directory, `raw-${String(sqliteCounter)}.sqlite`));
  await driver.open();
  await openSchema(sqliteSchemaStore(driver));
  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  return {
    vault,
    persistence,
    workspaces: store,
    sessions: store,
    target: new SqliteRawTarget(driver),
    close: () => driver.close(),
  };
}

async function openIndexedDbHarness(
  vault: Vault,
  persistence: MemoryVaultPersistence,
): Promise<Harness> {
  idbCounter += 1;
  const name = `pi-raw-records-${String(idbCounter)}`;
  const store = createIndexedDbStore({
    // SAFETY: the platform IDBFactory is structurally the minimal factory the
    // store declares; the cast only drops the full DOM request type.
    factory: indexedDB as unknown as IdbFactoryLike,
    name,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();
  return {
    vault,
    persistence,
    workspaces: store,
    sessions: store,
    target: new IndexedDbRawTarget(name),
    close: async () => {
      store.close();
    },
  };
}

// ---------------------------------------------------------------------------
// The shared scenario
// ---------------------------------------------------------------------------

async function expectNoPlaintextLeak(harness: Harness): Promise<void> {
  const raw = await harness.target.rawText();
  for (const marker of ALL_MARKERS) {
    expect(raw, `marker ${marker} leaked into raw storage`).not.toContain(marker);
  }
  for (const projectMarker of [
    PROJECT_ID,
    'defaultProjectId',
    'lastActiveProjectId',
    'projectId',
  ]) {
    expect(raw, `project metadata ${projectMarker} leaked into raw storage`).not.toContain(
      projectMarker,
    );
  }
}

async function runRawRecordEvidence(kind: 'sqlite' | 'indexeddb'): Promise<void> {
  const persistence = new MemoryVaultPersistence();
  const random = new CounterRandom();
  const vault = createPassphraseVault(persistence, random);
  const harness =
    kind === 'sqlite'
      ? await openSqliteHarness(vault, persistence)
      : await openIndexedDbHarness(vault, persistence);

  try {
    await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);

    const document = workspaceDocument();
    await harness.workspaces.create(document);
    const payload = sessionPayload();
    await harness.sessions.createSession({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      payload,
      now: NOW,
    });

    // The reserved memory record has no product write path in F1: this fixture
    // helper writes it directly, exactly like a future memory repository would.
    const sealedMemory = await vault.encrypt({
      plaintext: encodeUtf8(MARKERS.memoryBody),
      aad: memoryAad(WORKSPACE_ID, MEMORY_ID, 1),
    });
    await harness.target.writeMemory({
      memoryId: MEMORY_ID,
      workspaceId: WORKSPACE_ID,
      sealed: sealedMemory,
    });

    // 1. No marker is visible in the raw stored values.
    await expectNoPlaintextLeak(harness);

    // 2. Decryption yields the expected records.
    const storedDocument = (await harness.workspaces.get(WORKSPACE_ID)).document;
    expect(storedDocument.name).toBe(MARKERS.workspaceName);
    expect(storedDocument.instructions).toEqual(document.instructions);
    expect(storedDocument.systemPrompt).toBe(MARKERS.systemPrompt);
    expect(storedDocument.projects.map((entry) => entry.name)).toEqual([MARKERS.projectName]);
    expect(storedDocument.projects[0]?.instructions.agentsMd).toBe(MARKERS.projectInstructions);
    expect(storedDocument.defaultProjectId).toBe(PROJECT_ID);
    expect(storedDocument.lastActiveProjectId).toBe(PROJECT_ID);
    expect(storedDocument.sessionIndex.map((entry) => entry.id)).toEqual([SESSION_ID]);
    expect(storedDocument.sessionIndex[0]?.projectId).toBe(PROJECT_ID);
    expect((await harness.sessions.getSession(WORKSPACE_ID, SESSION_ID)).payload).toBe(payload);
    const memory = await harness.target.readMemory(MEMORY_ID);
    const memoryPlaintext = await vault.decrypt({
      nonce: memory.nonce,
      ciphertext: memory.ciphertext,
      tag: memory.tag,
      aad: memoryAad(memory.workspaceId, memory.memoryId, memory.revision),
    });
    expect(new TextDecoder().decode(memoryPlaintext)).toBe(MARKERS.memoryBody);

    // 3. A wrong passphrase leaves every ciphertext byte unchanged and yields
    //    no plaintext.
    const before = hashCiphertexts(await harness.target.ciphertexts(), persistence.envelope);
    vault.lock();
    await expect(
      vault.unlock({ keySource: 'passphrase', passphrase: WRONG_PASSPHRASE }),
    ).rejects.toBeInstanceOf(WrongPassphrase);
    const after = hashCiphertexts(await harness.target.ciphertexts(), persistence.envelope);
    expect(after).toBe(before);
    expect(vault.state).toBe('locked');
    await expect(
      vault.decrypt({
        nonce: memory.nonce,
        ciphertext: memory.ciphertext,
        tag: memory.tag,
        aad: memoryAad(memory.workspaceId, memory.memoryId, memory.revision),
      }),
    ).rejects.toBeInstanceOf(VaultLocked);
    await expectNoPlaintextLeak(harness);

    // 4. Web re-unlock with the same passphrase restores the data.
    await vault.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE });
    expect(vault.state).toBe('unlocked');
    expect((await harness.workspaces.get(WORKSPACE_ID)).document.name).toBe(MARKERS.workspaceName);
    expect((await harness.sessions.getSession(WORKSPACE_ID, SESSION_ID)).payload).toBe(payload);

    // 5. The memory AAD binds workspace, id, revision and kind: swapping any
    //    bound field, or opening the ciphertext as another record kind, fails
    //    authentication instead of returning plaintext.
    await harness.workspaces.create(workspaceDocument(WORKSPACE_OTHER_ID));
    const sealedOtherMemory = await vault.encrypt({
      plaintext: encodeUtf8(MARKERS.memoryOtherBody),
      aad: memoryAad(WORKSPACE_OTHER_ID, MEMORY_OTHER_ID, 1),
    });
    await harness.target.writeMemory({
      memoryId: MEMORY_OTHER_ID,
      workspaceId: WORKSPACE_OTHER_ID,
      sealed: sealedOtherMemory,
    });

    const firstMemory = await harness.target.readMemory(MEMORY_ID);
    const otherMemory = await harness.target.readMemory(MEMORY_OTHER_ID);
    const expectRejected = async (record: MemoryRecord, aad: Uint8Array): Promise<void> => {
      await expect(
        vault.decrypt({
          nonce: record.nonce,
          ciphertext: record.ciphertext,
          tag: record.tag,
          aad,
        }),
      ).rejects.toBeInstanceOf(RecordAuthenticationFailed);
    };

    // Across memory ids in the same workspace and revision.
    await expectRejected(
      firstMemory,
      memoryAad(firstMemory.workspaceId, otherMemory.memoryId, firstMemory.revision),
    );
    // Across workspaces for the same memory id and revision.
    await expectRejected(
      firstMemory,
      memoryAad(otherMemory.workspaceId, firstMemory.memoryId, firstMemory.revision),
    );
    // Across revisions.
    await expectRejected(
      firstMemory,
      memoryAad(firstMemory.workspaceId, firstMemory.memoryId, firstMemory.revision + 1),
    );
    // Cross-kind: a memory ciphertext is not a workspace or session record.
    await expectRejected(firstMemory, recordAad('workspace', WORKSPACE_ID, 1));
    await expectRejected(firstMemory, recordAad('session', `${WORKSPACE_ID}/${SESSION_ID}`, 1));
  } finally {
    await harness.close();
  }
}

describe('raw record evidence', () => {
  it('SQLite rows carry only ciphertext for workspace, session and memory records', async () => {
    await runRawRecordEvidence('sqlite');
  });

  it('IndexedDB values carry only ciphertext for workspace, session and memory records', async () => {
    await runRawRecordEvidence('indexeddb');
  });

  it('history-key IndexedDB keeps a non-extractable key handle and only ciphertext records', async () => {
    historyCounter += 1;
    const databaseName = `pi-raw-history-vault-${String(historyCounter)}`;
    const storeName = `pi-raw-history-store-${String(historyCounter)}`;
    const random = new CounterRandom();
    const historyKeys = createWebHistoryKeyStore({
      factory: indexedDB as unknown as IdbFactoryLike,
      databaseName,
      random,
      newId: () => '77777777-7777-4777-8777-777777777777',
    });
    const persistence = new MemoryVaultPersistence();
    const vault = createVault({
      crypto: createWebCryptoCryptoPort(random),
      historyKeys,
      persistence,
    });
    await historyKeys.ensureProfile(WEB_HISTORY_KEY_HANDLE);
    await vault.create({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    const store = createIndexedDbStore({
      factory: indexedDB as unknown as IdbFactoryLike,
      name: storeName,
      vault,
      encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
    });
    await store.open();
    try {
      await store.create(workspaceDocument());
      await store.createSession({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        payload: sessionPayload(),
        now: NOW,
      });
      const vaultRows = await new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open(databaseName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('vault', 'readonly');
          const all = tx.objectStore('vault').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(all.result);
          };
          all.onerror = () => reject(all.error);
        };
      });
      const keyRecord = vaultRows.find(
        (row) =>
          typeof row === 'object' &&
          row !== null &&
          (row as Record<string, unknown>)['vault_id'] === `history-key:${WEB_HISTORY_KEY_HANDLE}`,
      ) as { readonly key?: { readonly extractable?: boolean } } | undefined;
      expect(keyRecord?.key?.extractable).toBe(false);
      // No method returns the raw key; the record only carries the CryptoKey handle.
      expect(JSON.stringify(Object.keys(keyRecord ?? {}).sort())).not.toContain('raw');

      const productRows = await new Promise<unknown[]>((resolve, reject) => {
        const request = indexedDB.open(storeName);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction(['workspaces', 'sessions'], 'readonly');
          const workspaces = tx.objectStore('workspaces').getAll();
          const sessions = tx.objectStore('sessions').getAll();
          tx.oncomplete = () => {
            db.close();
            resolve([...workspaces.result, ...sessions.result]);
          };
          tx.onerror = () => reject(tx.error);
        };
      });
      const raw = renderRaw([...vaultRows, ...productRows]);
      for (const marker of ALL_MARKERS) {
        expect(raw).not.toContain(marker);
      }
      expect(persistence.envelope).toContain('"keySource":"history-key"');
      expect(persistence.envelope).not.toContain(MARKERS.workspaceName);
    } finally {
      store.close();
    }
  });

  it('a crypto-unavailable port refuses to create instead of storing plaintext', async () => {
    const persistence = new MemoryVaultPersistence();
    const vaultWithoutCrypto = createVault({
      kdf: createWebCryptoKdfPort(),
      persistence,
    });

    // A real, empty SQLite database is the witness: nothing is written.
    sqliteCounter += 1;
    const driver = createNodeSqliteDriver(join(directory, `raw-${String(sqliteCounter)}.sqlite`));
    await driver.open();
    try {
      await openSchema(sqliteSchemaStore(driver));
      await expect(
        vaultWithoutCrypto.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE),
      ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'crypto-unavailable' });
      await expect(
        vaultWithoutCrypto.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE),
      ).rejects.toBeInstanceOf(VaultUnavailable);

      expect(persistence.envelope).toBeUndefined();
      expect(vaultWithoutCrypto.state).toBe('new');
      for (const table of ['workspaces', 'sessions', 'memory']) {
        const row = await driver.get<{ count: number }>(`SELECT COUNT(*) AS count FROM ${table}`);
        expect(row?.count).toBe(0);
      }
      const raw = renderRaw([
        ...(await driver.all<Record<string, unknown>>('SELECT * FROM workspaces')),
        ...(await driver.all<Record<string, unknown>>('SELECT * FROM sessions')),
        ...(await driver.all<Record<string, unknown>>('SELECT * FROM memory')),
      ]);
      for (const marker of ALL_MARKERS) {
        expect(raw).not.toContain(marker);
      }
    } finally {
      await driver.close();
    }
  });
});
