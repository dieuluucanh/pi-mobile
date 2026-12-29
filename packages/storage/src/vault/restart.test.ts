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
import { createWebHistoryKeyStore, WEB_HISTORY_KEY_HANDLE } from '../adapters/web-history-key.js';
import { VaultCorrupted, VaultLocked, VaultUnavailable } from '../errors.js';
import type { IdbFactoryLike } from '../store/indexeddb-store.js';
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

// ---------------------------------------------------------------------------
// Origin history key (ADR 0006)
// ---------------------------------------------------------------------------

describe('history key re-open and separation', () => {
  let factoryCounter = 0;
  function historySetup() {
    factoryCounter += 1;
    const factory = new IDBFactory() as unknown as IdbFactoryLike;
    const random = new CounterRandom();
    const databaseName = `pi-history-key-${String(factoryCounter)}`;
    let idCounter = 0;
    const newId = () => `00000000-0000-4000-8000-${String((idCounter += 1)).padStart(12, '0')}`;
    const makeKeys = () => createWebHistoryKeyStore({ factory, databaseName, random, newId });
    const persistence = new MemoryVaultPersistence();
    const openVault = (historyKeys = makeKeys()) =>
      createVault({
        crypto: createWebCryptoCryptoPort(random),
        kdf: createWebCryptoKdfPort(),
        historyKeys,
        persistence,
      });
    return { factory, databaseName, random, newId, makeKeys, persistence, openVault };
  }

  it('persists a non-extractable origin key and restores the encrypted record', async () => {
    const setup = historySetup();
    const historyKeys = setup.makeKeys();
    const aad = encodeUtf8('pi-mobile:test:history-restart');
    const first = setup.openVault(historyKeys);
    const ensured = await historyKeys.ensureProfile(WEB_HISTORY_KEY_HANDLE);
    expect(ensured.created).toBe(true);
    await first.create({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    const record = await first.encrypt({ plaintext: encodeUtf8(RECORD_MARKER), aad });
    first.lock();

    // Restart: a new adapter over the same origin IndexedDB backing.
    const reopened = setup.openVault(setup.makeKeys());
    await reopened.unlock({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    const plaintext = await reopened.decrypt({
      nonce: record.nonce,
      ciphertext: record.ciphertext,
      tag: record.tag,
      aad,
    });
    expect(new TextDecoder().decode(plaintext)).toBe(RECORD_MARKER);
  });

  it('a history key cannot decrypt a passphrase-vault credential record', async () => {
    const setup = historySetup();
    const passphraseVault = createVault({
      crypto: createWebCryptoCryptoPort(setup.random),
      kdf: createWebCryptoKdfPort(),
      persistence: new MemoryVaultPersistence(),
    });
    await passphraseVault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    const aad = encodeUtf8('pi-mobile:provider-secret:test');
    const credential = await passphraseVault.encrypt({
      plaintext: encodeUtf8('SYNTHETIC-CREDENTIAL-MARKER'),
      aad,
    });

    const historyKeys = setup.makeKeys();
    const historyVault = setup.openVault(historyKeys);
    await historyKeys.ensureProfile(WEB_HISTORY_KEY_HANDLE);
    await historyVault.create({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    await expect(
      historyVault.decrypt({
        nonce: credential.nonce,
        ciphertext: credential.ciphertext,
        tag: credential.tag,
        aad,
      }),
    ).rejects.toMatchObject({ code: 'RecordAuthenticationFailed' });
  });

  it('concurrent profile creation converges on ONE key record and ID pair', async () => {
    const setup = historySetup();
    const [a, b] = await Promise.all([
      setup.makeKeys().ensureProfile(WEB_HISTORY_KEY_HANDLE),
      setup.makeKeys().ensureProfile(WEB_HISTORY_KEY_HANDLE),
    ]);
    expect(a.profile).toEqual(b.profile);
    expect([a.created, b.created].filter(Boolean)).toHaveLength(1);
  });

  it('missing key fails closed and leaves ciphertext unchanged; cancelled reset keeps data', async () => {
    const setup = historySetup();
    const historyKeys = setup.makeKeys();
    const first = setup.openVault(historyKeys);
    await historyKeys.ensureProfile(WEB_HISTORY_KEY_HANDLE);
    await first.create({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    const aad = encodeUtf8('pi-mobile:test:history-missing');
    const record = await first.encrypt({ plaintext: encodeUtf8(RECORD_MARKER), aad });
    const original = { ...record, ciphertext: Uint8Array.from(record.ciphertext) };
    first.lock();

    await expect(first.reset('not-the-token')).rejects.toMatchObject({
      code: 'VaultConfirmationError',
    });
    const stillThere = setup.openVault(setup.makeKeys());
    await stillThere.unlock({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE });
    expect(new TextDecoder().decode(await stillThere.decrypt({ ...record, aad }))).toBe(
      RECORD_MARKER,
    );
    stillThere.lock();

    await historyKeys.delete(WEB_HISTORY_KEY_HANDLE);
    const missing = setup.openVault(setup.makeKeys());
    await expect(
      missing.unlock({ keySource: 'history-key', keyHandle: WEB_HISTORY_KEY_HANDLE }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'missing-key' });
    expect(record.ciphertext).toEqual(original.ciphertext);

    // Confirmed reset removes both envelope and key record.
    await historyKeys.create(WEB_HISTORY_KEY_HANDLE);
    await stillThere.reset('reset-vault');
    expect(setup.persistence.envelope).toBeUndefined();
    expect(await historyKeys.has(WEB_HISTORY_KEY_HANDLE)).toBe(false);
  });

  it('refuses a newer envelope version closed without rewriting it', async () => {
    const setup = historySetup();
    const newer = JSON.stringify({ version: 2, keySource: 'history-key', keyHandle: 'x' });
    setup.persistence.envelope = newer;
    const vault = setup.openVault();
    await expect(vault.load()).rejects.toBeInstanceOf(VaultCorrupted);
    expect(setup.persistence.envelope).toBe(newer);
    expect(await setup.makeKeys().has(WEB_HISTORY_KEY_HANDLE)).toBe(false);
    // Missing key helper type import is exercised through the adapter.
    expect(typeof VaultUnavailable).toBe('function');
  });
});
