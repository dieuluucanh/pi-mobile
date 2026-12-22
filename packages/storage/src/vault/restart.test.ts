/// <reference types="node" />
// Restart evidence: the same persisted bytes decrypt after a warm/cold store
// restart, after a Web re-unlock with the same passphrase, and after a mobile
// re-open with the durable SecureStore key. A lost SecureStore key fails closed.
import 'fake-indexeddb/auto';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IDBFactory } from 'fake-indexeddb';
import {
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterAll, describe, expect, it } from 'vitest';

import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { VaultLocked } from '../errors.js';
import { createNodeSqliteDriver } from '../node.js';
import { createDurableMemoryKeyStore, createLosingMemoryKeyStore } from '../test-support/keys.js';
import {
  createStoreAdapter,
  type RestartMode,
  type StoreAdapter,
} from '../test-support/store-conformance.js';
import { createVault, encodeUtf8, type VaultPersistence } from './index.js';

// ---------------------------------------------------------------------------
// Fixtures and fakes
// ---------------------------------------------------------------------------

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = '2026-01-01T00:00:00.000Z';
const PASSPHRASE = 'correct horse battery staple';
const KEY_HANDLE = 'pi-mobile.vault.restart';
const RECORD_MARKER = 'RESTART-RECORD-MARKER-d486';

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

function workspaceDocument(): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Restart workspace',
    instructions: { agentsMd: 'Restart agents', notes: 'Restart notes' },
    systemPrompt: 'Restart system prompt',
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
  document = appendMessage(document, { role: 'user', text: 'Restart question', now: NOW });
  const encoded = encodeSessionPayload(document);
  if (!encoded.ok) {
    throw new Error('invalid session fixture');
  }
  return encoded.value;
}

const directory = mkdtempSync(join(tmpdir(), 'pi-restart-'));
let sqliteCounter = 0;
let idbCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function sqliteAdapter(): StoreAdapter {
  sqliteCounter += 1;
  return createStoreAdapter('sqlite', {
    databasePath: join(directory, `restart-${String(sqliteCounter)}.sqlite`),
    createDriver: createNodeSqliteDriver,
  });
}

function indexedDbAdapter(): StoreAdapter {
  idbCounter += 1;
  return createStoreAdapter('indexeddb', {
    idbFactory: indexedDB,
    createIdbFactory: () => new IDBFactory(),
    databaseName: `pi-restart-${String(idbCounter)}`,
  });
}

/** Write records, restart the adapter, and read them back through the vault. */
async function expectRecordsSurvive(adapter: StoreAdapter, mode: RestartMode): Promise<void> {
  await adapter.open();
  try {
    await adapter.workspaces.create(workspaceDocument());
    const payload = sessionPayload();
    await adapter.sessions.createSession({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      payload,
      now: NOW,
    });
    // The session create updates the encrypted workspace session index too.
    const document = (await adapter.workspaces.get(WORKSPACE_ID)).document;

    await adapter.restart(mode);

    expect((await adapter.workspaces.get(WORKSPACE_ID)).document).toEqual(document);
    expect((await adapter.sessions.getSession(WORKSPACE_ID, SESSION_ID)).payload).toBe(payload);
    expect((await adapter.sessions.listSessions(WORKSPACE_ID)).map((entry) => entry.id)).toEqual([
      SESSION_ID,
    ]);
  } finally {
    await adapter.close();
  }
}

// ---------------------------------------------------------------------------
// Store restarts
// ---------------------------------------------------------------------------

describe('store restart', () => {
  it('SQLite survives a warm restart', async () => {
    await expectRecordsSurvive(sqliteAdapter(), 'warm');
  });

  it('SQLite survives a cold restart', async () => {
    await expectRecordsSurvive(sqliteAdapter(), 'cold');
  });

  it('IndexedDB survives a warm restart', async () => {
    await expectRecordsSurvive(indexedDbAdapter(), 'warm');
  });

  it('IndexedDB survives a cold restart', async () => {
    await expectRecordsSurvive(indexedDbAdapter(), 'cold');
  });
});

// ---------------------------------------------------------------------------
// Vault re-open
// ---------------------------------------------------------------------------

describe('vault re-open', () => {
  it('Web re-unlock with the same passphrase restores the record', async () => {
    const persistence = new MemoryVaultPersistence();
    const random = new CounterRandom();
    const openVault = () =>
      createVault({
        crypto: createWebCryptoCryptoPort(random),
        kdf: createWebCryptoKdfPort(),
        persistence,
      });
    const aad = encodeUtf8('pi-mobile:test:web-restart');

    const first = openVault();
    await first.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    const record = await first.encrypt({ plaintext: encodeUtf8(RECORD_MARKER), aad });
    first.lock();

    const reopened = openVault();
    await reopened.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE });
    const plaintext = await reopened.decrypt({
      nonce: record.nonce,
      ciphertext: record.ciphertext,
      tag: record.tag,
      aad,
    });
    expect(new TextDecoder().decode(plaintext)).toBe(RECORD_MARKER);
  });

  it('mobile re-open with the durable SecureStore key restores the record', async () => {
    const persistence = new MemoryVaultPersistence();
    const random = new CounterRandom();
    const keyStore = createDurableMemoryKeyStore();
    const openVault = (store = keyStore) =>
      createVault({ crypto: createWebCryptoCryptoPort(random), keyStore: store, persistence });
    const aad = encodeUtf8('pi-mobile:test:mobile-restart');

    const first = openVault();
    await first.create({ keySource: 'secure-store', keyHandle: KEY_HANDLE });
    const record = await first.encrypt({ plaintext: encodeUtf8(RECORD_MARKER), aad });
    first.lock();

    // A process restart keeps the platform keychain: a new store instance over
    // the same backing bytes.
    const reopened = openVault(keyStore.restart());
    await reopened.unlock({ keySource: 'secure-store', keyHandle: KEY_HANDLE });
    const plaintext = await reopened.decrypt({
      nonce: record.nonce,
      ciphertext: record.ciphertext,
      tag: record.tag,
      aad,
    });
    expect(new TextDecoder().decode(plaintext)).toBe(RECORD_MARKER);
  });

  it('mobile re-open with a lost SecureStore key fails closed', async () => {
    const persistence = new MemoryVaultPersistence();
    const random = new CounterRandom();
    const keyStore = createLosingMemoryKeyStore();
    const openVault = (store = keyStore) =>
      createVault({ crypto: createWebCryptoCryptoPort(random), keyStore: store, persistence });
    const aad = encodeUtf8('pi-mobile:test:lost-key');

    const first = openVault();
    await first.create({ keySource: 'secure-store', keyHandle: KEY_HANDLE });
    const record = await first.encrypt({ plaintext: encodeUtf8(RECORD_MARKER), aad });
    first.lock();

    const reopened = openVault(keyStore.restart());
    await expect(
      reopened.unlock({ keySource: 'secure-store', keyHandle: KEY_HANDLE }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'missing-key' });
    await expect(
      reopened.decrypt({
        nonce: record.nonce,
        ciphertext: record.ciphertext,
        tag: record.tag,
        aad,
      }),
    ).rejects.toBeInstanceOf(VaultLocked);
  });
});
