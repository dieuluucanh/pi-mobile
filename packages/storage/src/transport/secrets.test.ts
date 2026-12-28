/// <reference types="node" />
// The storage test config is platform-neutral by default. This harness drives
// node:sqlite directly (like sqlite-store.test.ts), so it opts into Node types.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { parseConfigCatalogDocument, parseSecretRef, type ConfigCatalog } from '@pi-mobile/core';
import { afterAll, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { NotFound, VaultLocked, WrongPassphrase } from '../errors.js';
import { createNodeSqliteDriver } from '../node.js';
import type { CryptoPort, ProviderSecretRepository, SecretVault, SQLiteDriver } from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createSqliteStore, type SqliteStore } from '../store/sqlite-store.js';
import { createDurableMemoryKeyStore, type RestartableKeyStore } from '../test-support/keys.js';
import {
  createSecretVault,
  createVault,
  VAULT_RESET_CONFIRMATION,
  type VaultPersistence,
} from '../vault/index.js';
import {
  clearProviderSecretRecords,
  createSecretSources,
  issuePersistentRef,
  MissingSecret,
  type SecretSources,
} from './secrets.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

/**
 * Counter-based entropy with a process-wide counter: distinct nonces across
 * simulated restarts, no platform RNG and no wall clock.
 */
class CounterRandom implements RandomSource {
  private static counter = 0;

  randomBytes(length: number): Uint8Array {
    CounterRandom.counter += 1;
    const bytes = new Uint8Array(length);
    let value = CounterRandom.counter;
    for (let index = length - 1; index >= 0; index -= 1) {
      bytes[index] = value & 0xff;
      value = Math.floor(value / 256);
    }
    return bytes;
  }
}

/** Durable envelope storage; `onClear` models the protected-record reset. */
class MemoryVaultPersistence implements VaultPersistence {
  envelope: string | undefined;
  version: number | undefined;
  onClear: (() => Promise<void>) | undefined;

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
    await this.onClear?.();
  }
}

function schemaStore(driver: SQLiteDriver): SchemaStore {
  return {
    transaction: (callback) =>
      driver.transaction((transaction) =>
        callback({
          readMeta: async (key) => {
            const table = await transaction.get(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            );
            if (table === undefined) {
              return undefined;
            }
            const row = await transaction.get<{ value: string }>(
              'SELECT value FROM meta WHERE key = ?',
              [key],
            );
            return row?.value;
          },
          writeMeta: async (key, value) => {
            await transaction.run(
              'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
              [key, value],
            );
          },
          applyStep: async (step) => {
            for (const statement of step.sql) {
              await transaction.exec(statement);
            }
          },
        }),
      ),
  };
}

const KEY_HANDLE = 'pi-mobile.vault.secrets-spec';
const PASSPHRASE = 'correct horse battery staple';
const WRONG_PASSPHRASE = 'this is not the right passphrase';

interface Harness {
  readonly driver: SQLiteDriver;
  readonly vault: ReturnType<typeof createVault>;
  readonly store: SqliteStore;
  readonly session: SecretVault;
  readonly sources: SecretSources;
  readonly crypto: CryptoPort;
}

interface HarnessOptions {
  readonly path: string;
  readonly persistence: MemoryVaultPersistence;
  readonly keyStore: RestartableKeyStore;
  readonly keySource?: 'secure-store' | 'passphrase';
  /** Unlock an existing envelope (default true); false leaves it locked. */
  readonly unlock?: boolean;
}

const drivers: SQLiteDriver[] = [];
const directory = mkdtempSync(join(tmpdir(), 'pi-secrets-'));

afterAll(async () => {
  while (drivers.length > 0) {
    await drivers.pop()?.close();
  }
  rmSync(directory, { recursive: true, force: true });
});

let databaseCounter = 0;

function databasePath(): string {
  databaseCounter += 1;
  return join(directory, `secrets-${String(databaseCounter)}.sqlite`);
}

/**
 * Open (or re-open) one composition. Re-opening the same path with the same
 * persistence and key store simulates a process restart: the vault instance,
 * the session slot map and the SQLite connection are all new.
 */
async function openHarness(options: HarnessOptions): Promise<Harness> {
  const driver = createNodeSqliteDriver(options.path);
  await driver.open();
  drivers.push(driver);
  await openSchema(schemaStore(driver));

  const crypto = createWebCryptoCryptoPort(new CounterRandom());
  const vault = createVault({
    crypto,
    kdf: createWebCryptoKdfPort(),
    keyStore: options.keyStore,
    persistence: options.persistence,
  });
  await vault.load();
  if (vault.state === 'new') {
    if (options.keySource === 'passphrase') {
      await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
    } else {
      await vault.create({ keySource: 'secure-store', keyHandle: KEY_HANDLE });
    }
  } else if (vault.state === 'locked' && options.unlock !== false) {
    if (options.keySource === 'passphrase') {
      await vault.unlock({ keySource: 'passphrase', passphrase: PASSPHRASE });
    } else {
      await vault.unlock({ keySource: 'secure-store', keyHandle: KEY_HANDLE });
    }
  }

  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  const session = createSecretVault(crypto);
  const sources = createSecretSources({
    session,
    persistent: store.providerSecrets,
    crypto,
  });
  return { driver, vault, store, session, sources, crypto };
}

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

const SECRET_TEXT = 'sk-test-not-a-real-secret-7f21';
const OTHER_SECRET_TEXT = 'sk-test-not-a-real-secret-b40c';

function secretBytes(text: string = SECRET_TEXT): Uint8Array {
  return textEncoder.encode(text);
}

function catalogFixture(): ConfigCatalog {
  const result = parseConfigCatalogDocument({
    schemaVersion: 1,
    providers: [
      {
        id: 'provider-a',
        name: 'Provider A',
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

/** Every string an error exposes, without trusting its class. */
function exposedText(error: unknown): string {
  if (!(error instanceof Error)) {
    return String(error);
  }
  const record = error as unknown as Record<string, unknown>;
  return [
    error.name,
    error.message,
    typeof record['code'] === 'string' ? record['code'] : '',
    typeof record['resource'] === 'string' ? record['resource'] : '',
  ].join(' | ');
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('issuePersistentRef', () => {
  it('draws 24 random bytes into a valid, unique sref_ base64url reference', () => {
    const crypto = createWebCryptoCryptoPort(new CounterRandom());
    const first = issuePersistentRef(crypto);
    const second = issuePersistentRef(crypto);

    expect(first).toMatch(/^sref_[A-Za-z0-9_-]{32}$/);
    expect(parseSecretRef(first).ok).toBe(true);
    expect(second).not.toBe(first);
  });
});

describe('vault-backed secret sources', () => {
  it('reads a persistent ref with a new vault instance after restart (same ref, same value)', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createDurableMemoryKeyStore();

    const first = await openHarness({ path, persistence, keyStore });
    const ref = await first.sources.issuePersistent(secretBytes());
    expect(parseSecretRef(ref).ok).toBe(true);
    await first.driver.close();

    const second = await openHarness({ path, persistence, keyStore });
    expect(second.session).not.toBe(first.session);
    const read = await second.sources.read(ref);
    expect(textDecoder.decode(read)).toBe(SECRET_TEXT);
  });

  it('refuses a session-only ref after restart', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createDurableMemoryKeyStore();

    const first = await openHarness({ path, persistence, keyStore });
    const ref = await first.sources.issueSession(secretBytes());
    expect(textDecoder.decode(await first.sources.read(ref))).toBe(SECRET_TEXT);
    await first.driver.close();

    const second = await openHarness({ path, persistence, keyStore });
    let caught: unknown;
    try {
      await second.sources.read(ref);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(MissingSecret);
    expect(exposedText(caught)).not.toContain(SECRET_TEXT);
    expect(exposedText(caught)).not.toContain(ref);
  });

  it('gives no plaintext with a wrong passphrase and refuses as VaultLocked', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createDurableMemoryKeyStore();

    const first = await openHarness({
      path,
      persistence,
      keyStore,
      keySource: 'passphrase',
    });
    const ref = await first.sources.issuePersistent(secretBytes());
    await first.driver.close();

    const second = await openHarness({
      path,
      persistence,
      keyStore,
      keySource: 'passphrase',
      unlock: false,
    });
    await expect(
      second.vault.unlock({ keySource: 'passphrase', passphrase: WRONG_PASSPHRASE }),
    ).rejects.toBeInstanceOf(WrongPassphrase);
    expect(second.vault.state).toBe('locked');

    let caught: unknown;
    try {
      await second.sources.read(ref);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(VaultLocked);
    expect(exposedText(caught)).not.toContain(SECRET_TEXT);
    expect(exposedText(caught)).not.toContain(ref);
  });

  it('falls back from session to persistent only on NotFound', async () => {
    const ref = issuePersistentRef(createWebCryptoCryptoPort(new CounterRandom()));
    const persistentSecret = secretBytes();
    const persistent: ProviderSecretRepository = {
      put: async () => 1,
      get: async () => ({ ref, secret: persistentSecret, revision: 1 }),
      delete: async () => undefined,
      listRefs: async () => [ref],
    };

    const notFoundSession: SecretVault = {
      issue: async () => ref,
      read: async () => {
        throw new NotFound('secret');
      },
      revoke: async () => undefined,
      clear: () => undefined,
    };
    const fallingBack = createSecretSources({
      session: notFoundSession,
      persistent,
      crypto: createWebCryptoCryptoPort(new CounterRandom()),
    });
    expect(await fallingBack.read(ref)).toEqual(persistentSecret);

    const lockedSession: SecretVault = {
      issue: async () => ref,
      read: async () => {
        throw new VaultLocked();
      },
      revoke: async () => undefined,
      clear: () => undefined,
    };
    const refusing = createSecretSources({
      session: lockedSession,
      persistent,
      crypto: createWebCryptoCryptoPort(new CounterRandom()),
    });
    await expect(refusing.read(ref)).rejects.toBeInstanceOf(VaultLocked);
  });

  it('revokes a session slot and a persistent row, and all refs of a provider', async () => {
    const path = databasePath();
    const harness = await openHarness({
      path,
      persistence: new MemoryVaultPersistence(),
      keyStore: createDurableMemoryKeyStore(),
    });

    const sessionRef = await harness.sources.issueSession(secretBytes());
    const persistentRef = await harness.sources.issuePersistent(secretBytes(OTHER_SECRET_TEXT));
    expect(await harness.store.providerSecrets.listRefs()).toEqual([persistentRef]);

    await harness.sources.revoke(sessionRef);
    await expect(harness.session.read(sessionRef)).rejects.toBeInstanceOf(NotFound);

    await harness.sources.revoke(persistentRef);
    expect(await harness.store.providerSecrets.listRefs()).toEqual([]);

    const first = await harness.sources.issueSession(secretBytes());
    const second = await harness.sources.issuePersistent(secretBytes());
    await harness.sources.revokeProvider([first, second]);
    await expect(harness.session.read(first)).rejects.toBeInstanceOf(NotFound);
    expect(await harness.store.providerSecrets.listRefs()).toEqual([]);
  });

  it('clears the provider catalog and secret rows in the reset transaction', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const harness = await openHarness({
      path,
      persistence,
      keyStore: createDurableMemoryKeyStore(),
    });
    persistence.onClear = async () => {
      await harness.driver.transaction((transaction) => clearProviderSecretRecords(transaction));
    };

    await harness.store.providerCatalog.put(catalogFixture(), null);
    const ref = await harness.sources.issuePersistent(secretBytes());
    expect(await harness.store.providerSecrets.listRefs()).toEqual([ref]);

    await harness.vault.reset(VAULT_RESET_CONFIRMATION);

    expect(await harness.store.providerSecrets.listRefs()).toEqual([]);
    expect(await harness.store.providerCatalog.get()).toBeNull();
    await expect(harness.sources.read(ref)).rejects.toBeInstanceOf(MissingSecret);
  });
});
