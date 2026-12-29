// IndexedDB has no Node implementation, so the tests run against
// fake-indexeddb. `auto` installs the DOM-shaped globals; each test uses a
// unique database name so no state leaks between cases.
import 'fake-indexeddb/auto';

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
import { afterEach, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from '../adapters/crypto/webcrypto.js';
import {
  Conflict,
  NotFound,
  RecordAuthenticationFailed,
  UnsupportedSchemaVersion,
} from '../errors.js';
import type { Vault } from '../ports.js';
import { SCHEMA_REVISION_KEY } from '../schema.js';
import { createDurableMemoryKeyStore } from '../test-support/keys.js';
import { createVault, type VaultPersistence } from '../vault/index.js';
import {
  createIndexedDbStore,
  type IdbFactoryLike,
  type IndexedDbStore,
} from './indexeddb-store.js';

// ---------------------------------------------------------------------------
// Harness: fake IndexedDB, in-memory vault, WebCrypto
// ---------------------------------------------------------------------------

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

interface Harness {
  readonly name: string;
  readonly vault: Vault;
  readonly store: IndexedDbStore;
}

const openStores: IndexedDbStore[] = [];
let databaseCounter = 0;

afterEach(() => {
  while (openStores.length > 0) {
    openStores.pop()?.close();
  }
});

function newDatabaseName(): string {
  databaseCounter += 1;
  return `pi-mobile-storage-test-${String(databaseCounter)}`;
}

async function createTestVault(): Promise<Vault> {
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    keyStore: createDurableMemoryKeyStore(),
    persistence: new MemoryVaultPersistence(),
  });
  await vault.create({ keySource: 'secure-store', keyHandle: 'test-key' });
  return vault;
}

async function createHarness(name = newDatabaseName()): Promise<Harness> {
  const vault = await createTestVault();
  const store = createIndexedDbStore({
    factory: indexedDB as unknown as IdbFactoryLike,
    name,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();
  openStores.push(store);
  return { name, vault, store };
}

// ---------------------------------------------------------------------------
// Raw database helpers (inspection only, never the store's own path)
// ---------------------------------------------------------------------------

function openRaw(name: string, version?: number): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? indexedDB.open(name) : indexedDB.open(name, version);
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error);
    };
  });
}

async function readAll<Row>(name: string, storeName: string): Promise<Row[]> {
  const database = await openRaw(name);
  try {
    return await new Promise<Row[]>((resolve, reject) => {
      const request = database.transaction(storeName, 'readonly').objectStore(storeName).getAll();
      request.onsuccess = () => {
        resolve(request.result as Row[]);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  } finally {
    database.close();
  }
}

async function readMetaValue(name: string): Promise<string | undefined> {
  const database = await openRaw(name);
  try {
    return await new Promise<string | undefined>((resolve, reject) => {
      const request = database
        .transaction('meta', 'readonly')
        .objectStore('meta')
        .get(SCHEMA_REVISION_KEY);
      request.onsuccess = () => {
        const row = request.result as { value?: unknown } | undefined;
        resolve(typeof row?.value === 'string' ? row.value : undefined);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
  } finally {
    database.close();
  }
}

/** Copy one raw session record under another workspace key. */
async function copySessionRecord(
  name: string,
  from: readonly [string, string],
  to: readonly [string, string],
): Promise<void> {
  const database = await openRaw(name);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('sessions', 'readwrite');
      const store = transaction.objectStore('sessions');
      const request = store.get([...from]);
      request.onsuccess = () => {
        const row = request.result as Record<string, unknown>;
        store.put({ ...row, workspace_id: to[0], session_id: to[1] });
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

/** Write a reserved memory record directly: there is no memory repository. */
async function putMemoryRecord(name: string, memoryId: string, workspaceId: string): Promise<void> {
  const database = await openRaw(name);
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction('memory', 'readwrite');
      transaction.objectStore('memory').put({
        memory_id: memoryId,
        workspace_id: workspaceId,
        nonce: new Uint8Array(12),
        ciphertext: new Uint8Array([1, 2, 3]),
        tag: new Uint8Array(16),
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

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';

const SESSION_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_C = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const T3 = '2026-01-01T00:02:00.000Z';
const T4 = '2026-01-01T00:03:00.000Z';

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
  store: IndexedDbStore,
  workspaceId: string,
  sessionId: string,
): Promise<SessionIndexEntry | undefined> {
  const workspace = await store.get(workspaceId);
  return workspace.document.sessionIndex.find((entry) => entry.id === sessionId);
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

// ---------------------------------------------------------------------------
// Schema and lifecycle
// ---------------------------------------------------------------------------

describe('IndexedDB schema', () => {
  it('initializes a fresh database at the current revision with every v1..v5 store and index', async () => {
    const harness = await createHarness();

    const database = await openRaw(harness.name);
    try {
      expect(database.version).toBe(5);
      for (const name of [
        'meta',
        'workspaces',
        'sessions',
        'memory',
        'vault',
        'provider_catalog',
        'provider_secrets',
        'attachment_manifests',
        'attachment_records',
        'attachment_blobs',
        'search_audits',
      ]) {
        expect(database.objectStoreNames.contains(name)).toBe(true);
      }
      const workspaces = database.transaction('workspaces').objectStore('workspaces');
      expect(workspaces.keyPath).toBe('workspace_id');
      const sessions = database.transaction('sessions').objectStore('sessions');
      expect(sessions.keyPath).toEqual(['workspace_id', 'session_id']);
      expect(sessions.indexNames.contains('workspace_id')).toBe(true);
      const memory = database.transaction('memory').objectStore('memory');
      expect(memory.keyPath).toBe('memory_id');
      expect(memory.indexNames.contains('workspace_id')).toBe(true);
      expect(database.transaction('vault').objectStore('vault').keyPath).toBe('vault_id');
      expect(database.transaction('meta').objectStore('meta').keyPath).toBe('key');
    } finally {
      database.close();
    }

    expect(await readMetaValue(harness.name)).toBe('5');

    // A reopen keeps the revision and the data.
    harness.store.close();
    await harness.store.open();
    expect(await readMetaValue(harness.name)).toBe('5');
    expect(await harness.store.list()).toHaveLength(0);
  });

  it('refuses a newer existing database and never downgrades it', async () => {
    const name = newDatabaseName();
    const newer = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name, 6);
      request.onupgradeneeded = () => {
        request.result
          .createObjectStore('meta', { keyPath: 'key' })
          .put({ key: SCHEMA_REVISION_KEY, value: '6' });
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error);
      };
    });
    newer.close();

    const vault = await createTestVault();
    const store = createIndexedDbStore({
      factory: indexedDB as unknown as IdbFactoryLike,
      name,
      vault,
      encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
    });
    await expect(store.open()).rejects.toBeInstanceOf(UnsupportedSchemaVersion);
    openStores.push(store);

    const untouched = await openRaw(name);
    try {
      expect(untouched.version).toBe(6);
    } finally {
      untouched.close();
    }
    expect(await readMetaValue(name)).toBe('6');
  });
});

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------

describe('IndexedDB workspaces', () => {
  it('supports workspace CRUD and refuses a stale update', async () => {
    const harness = await createHarness();
    const document = workspaceDocument(WORKSPACE_A);

    const created = await harness.store.create(document);
    expect(created.revision).toBe(1);
    expect((await harness.store.get(WORKSPACE_A)).document.name).toBe('SECRET WORKSPACE NAME');

    const updated = await harness.store.update(
      workspaceDocument(WORKSPACE_A, { name: 'Renamed workspace' }),
      1,
    );
    expect(updated.revision).toBe(2);
    expect((await harness.store.get(WORKSPACE_A)).document.name).toBe('Renamed workspace');

    await expect(harness.store.update(document, 1)).rejects.toBeInstanceOf(Conflict);

    const listed = await harness.store.list();
    expect(listed.map((workspace) => workspace.document.workspace_id)).toEqual([WORKSPACE_A]);

    await harness.store.delete(WORKSPACE_A, 2);
    await expect(harness.store.get(WORKSPACE_A)).rejects.toBeInstanceOf(NotFound);
  });
});

// ---------------------------------------------------------------------------
// Sessions
// ---------------------------------------------------------------------------

describe('IndexedDB sessions', () => {
  it('supports session CRUD and keeps the index and payload consistent', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));
    const first = sessionPayload(WORKSPACE_A, SESSION_A, T1);

    const created = await harness.store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: first.text,
      now: T1,
    });
    expect(created.revision).toBe(1);
    expect((await harness.store.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(first.text);
    const projectId = (await harness.store.get(WORKSPACE_A)).document.defaultProjectId;
    expect(await indexEntry(harness.store, WORKSPACE_A, SESSION_A)).toEqual({
      id: SESSION_A,
      title: first.title,
      updatedAt: T1,
      archived: false,
      projectId,
    });

    const renamed = await harness.store.renameSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      expectedRevision: 1,
      now: T2,
      title: 'Custom title',
    });
    expect(renamed.revision).toBe(2);
    expect((await indexEntry(harness.store, WORKSPACE_A, SESSION_A))?.title).toBe('Custom title');

    const archived = await harness.store.setSessionArchived({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      expectedRevision: 2,
      now: T3,
      archived: true,
    });
    expect(archived.revision).toBe(3);
    expect((await indexEntry(harness.store, WORKSPACE_A, SESSION_A))?.archived).toBe(true);

    const withMessage = sessionPayload(WORKSPACE_A, SESSION_A, T1, [
      { role: 'user', text: 'SECRET USER MESSAGE', now: T4 },
    ]);
    const appended = await harness.store.appendMessage({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      expectedRevision: 3,
      now: T4,
      payload: withMessage.text,
    });
    expect(appended.revision).toBe(4);
    expect((await harness.store.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(withMessage.text);

    await harness.store.deleteSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      expectedRevision: 4,
    });
    await expect(harness.store.getSession(WORKSPACE_A, SESSION_A)).rejects.toBeInstanceOf(NotFound);
    expect(await harness.store.listSessions(WORKSPACE_A)).toHaveLength(0);
  });

  it('orders listings in memory by updatedAt DESC then id ASC', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));

    const create = async (sessionId: string, now: string): Promise<void> => {
      await harness.store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId,
        payload: sessionPayload(WORKSPACE_A, sessionId, now).text,
        now,
      });
    };
    await create(SESSION_C, T2);
    await create(SESSION_A, T2);
    await create(SESSION_B, T1);

    expect((await harness.store.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
      SESSION_A,
      SESSION_C,
      SESSION_B,
    ]);

    const page = await harness.store.listSessionsPage(WORKSPACE_A, { offset: 1, limit: 1 });
    expect(page.items.map((entry) => entry.id)).toEqual([SESSION_C]);
    expect(page.total).toBe(3);
    expect(page.hasMore).toBe(true);

    // A newer timestamp for B moves it to the front.
    await harness.store.renameSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_B,
      expectedRevision: 1,
      now: T3,
      title: 'Moved',
    });
    expect((await harness.store.listSessions(WORKSPACE_A)).map((entry) => entry.id)).toEqual([
      SESSION_B,
      SESSION_A,
      SESSION_C,
    ]);
  });

  it('isolates workspaces and binds a session record to its workspace', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));
    await harness.store.create(workspaceDocument(WORKSPACE_B));
    await harness.store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: sessionPayload(WORKSPACE_A, SESSION_A, T1).text,
      now: T1,
    });

    expect(await harness.store.listSessions(WORKSPACE_B)).toHaveLength(0);
    await expect(harness.store.getSession(WORKSPACE_B, SESSION_A)).rejects.toBeInstanceOf(NotFound);

    // Copying the ciphertext under another workspace key cannot authenticate:
    // the AAD binds domain/kind/id/revision.
    await copySessionRecord(harness.name, [WORKSPACE_A, SESSION_A], [WORKSPACE_B, SESSION_A]);
    await expect(harness.store.getSession(WORKSPACE_B, SESSION_A)).rejects.toBeInstanceOf(
      RecordAuthenticationFailed,
    );
  });

  it('fails a stale session revision without changing the index or the payload', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));
    await harness.store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: sessionPayload(WORKSPACE_A, SESSION_A, T1).text,
      now: T1,
    });
    const beforePayload = (await harness.store.getSession(WORKSPACE_A, SESSION_A)).payload;
    const beforeIndex = await harness.store.listSessions(WORKSPACE_A);

    await expect(
      harness.store.renameSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        expectedRevision: 99,
        now: T2,
        title: 'Stale',
      }),
    ).rejects.toBeInstanceOf(Conflict);

    expect((await harness.store.getSession(WORKSPACE_A, SESSION_A)).payload).toBe(beforePayload);
    expect(await harness.store.listSessions(WORKSPACE_A)).toEqual(beforeIndex);
  });
});

// ---------------------------------------------------------------------------
// Cascade and ciphertext-only storage
// ---------------------------------------------------------------------------

describe('IndexedDB storage invariants', () => {
  it('cascades a workspace delete across workspaces, sessions and memory', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));
    await harness.store.create(workspaceDocument(WORKSPACE_B));
    await harness.store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: sessionPayload(WORKSPACE_A, SESSION_A, T1).text,
      now: T1,
    });
    await harness.store.createSession({
      workspaceId: WORKSPACE_B,
      sessionId: SESSION_B,
      payload: sessionPayload(WORKSPACE_B, SESSION_B, T1).text,
      now: T1,
    });
    await putMemoryRecord(harness.name, 'memory-a', WORKSPACE_A);
    await putMemoryRecord(harness.name, 'memory-b', WORKSPACE_B);

    const workspace = await harness.store.get(WORKSPACE_A);
    await harness.store.delete(WORKSPACE_A, workspace.revision);

    expect(
      (await readAll<{ workspace_id: string }>(harness.name, 'workspaces')).map(
        (row) => row.workspace_id,
      ),
    ).toEqual([WORKSPACE_B]);
    expect(
      (await readAll<{ workspace_id: string }>(harness.name, 'sessions')).map(
        (row) => row.workspace_id,
      ),
    ).toEqual([WORKSPACE_B]);
    expect(
      (await readAll<{ workspace_id: string }>(harness.name, 'memory')).map(
        (row) => row.workspace_id,
      ),
    ).toEqual([WORKSPACE_B]);
  });

  it('stores only encrypted envelopes, never plaintext metadata or payloads', async () => {
    const harness = await createHarness();
    await harness.store.create(workspaceDocument(WORKSPACE_A));
    await harness.store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: sessionPayload(WORKSPACE_A, SESSION_A, T1, [
        { role: 'user', text: 'SECRET USER MESSAGE', now: T2 },
        { role: 'assistant', text: 'SECRET ASSISTANT REPLY', now: T3 },
      ]).text,
      now: T1,
    });

    const rows = [
      ...(await readAll<Record<string, unknown>>(harness.name, 'workspaces')),
      ...(await readAll<Record<string, unknown>>(harness.name, 'sessions')),
    ];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row['nonce']).toBeInstanceOf(Uint8Array);
      expect(row['ciphertext']).toBeInstanceOf(Uint8Array);
      expect(row['tag']).toBeInstanceOf(Uint8Array);
      expect(typeof row['revision']).toBe('number');
      const text = asText(row['ciphertext']);
      expect(text).toBeDefined();
      for (const marker of SECRET_MARKERS) {
        expect(text).not.toContain(marker);
      }
      expect(text).not.toContain('"sessionIndex"');
      expect(text).not.toContain('"entries"');
    }
  });
});

// ---------------------------------------------------------------------------
// Provider catalog and secrets
// ---------------------------------------------------------------------------

const SECRET_REF = 'sref_rawIndexedDbSecretRef1234' as SecretRef;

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

describe('IndexedDB provider catalog and secrets', () => {
  it('stores catalog and secret records as ciphertext with no plaintext substring', async () => {
    const harness = await createHarness();
    const providerName = 'SECRET PROVIDER NAME';
    const secretText = 'sk-test-not-a-real-secret-value';

    const catalog = await harness.store.providerCatalog.put(catalogFixture(providerName), null);
    expect(catalog.revision).toBe(1);
    const secretBytes = new TextEncoder().encode(secretText);
    expect(await harness.store.providerSecrets.put(SECRET_REF, secretBytes, null)).toBe(1);

    const rows = [
      ...(await readAll<Record<string, unknown>>(harness.name, 'provider_catalog')),
      ...(await readAll<Record<string, unknown>>(harness.name, 'provider_secrets')),
    ];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      expect(row['nonce']).toBeInstanceOf(Uint8Array);
      expect(row['ciphertext']).toBeInstanceOf(Uint8Array);
      expect(row['tag']).toBeInstanceOf(Uint8Array);
      expect(typeof row['revision']).toBe('number');
      for (const field of ['nonce', 'ciphertext', 'tag'] as const) {
        const text = asText(row[field]);
        expect(text).toBeDefined();
        expect(text).not.toContain(providerName);
        expect(text).not.toContain('api.example.com');
        expect(text).not.toContain(secretText);
        expect(text).not.toContain('"schemaVersion"');
      }
    }

    // Only the opaque keys and revisions are plaintext.
    const catalogRows = await readAll<Record<string, unknown>>(harness.name, 'provider_catalog');
    expect(catalogRows.map((row) => [row['scope'], row['revision']])).toEqual([['global', 1]]);
    const secretRows = await readAll<Record<string, unknown>>(harness.name, 'provider_secrets');
    expect(secretRows.map((row) => [row['secret_ref'], row['revision']])).toEqual([
      [SECRET_REF, 1],
    ]);
    expect(await harness.store.providerSecrets.listRefs()).toEqual([SECRET_REF]);
  });
});
