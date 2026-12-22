/// <reference types="node" />
// Secret-lifetime evidence: the durable **data key** is what survives a
// restart, and the provider secret's lifetime is independent of it.
//
// - A persistent provider secret reopens under the vault key after a restart.
// - A session-only secret is gone after a restart by construction.
// - Without the durable data key the persistent row stays ciphertext and is
//   refused (`VaultLocked`), never decrypted.
// - Revoke deletes the row, and a locked vault refuses before any decryption.
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { NotFound, VaultLocked } from '../errors.js';
import { createNodeSqliteDriver } from '../node.js';
import type {
  CryptoPort,
  CryptoDecryptInput,
  CryptoEncryptInput,
  EncryptedRecord,
  SecretVault,
  SQLiteDriver,
} from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createSqliteStore, type SqliteStore } from '../store/sqlite-store.js';
import {
  createDurableMemoryKeyStore,
  createLosingMemoryKeyStore,
  type RestartableKeyStore,
} from '../test-support/keys.js';
import { createSecretVault, createVault, type VaultPersistence } from '../vault/index.js';
import { createSecretSources, MissingSecret, type SecretSources } from './secrets.js';

// ---------------------------------------------------------------------------
// Harness
// ---------------------------------------------------------------------------

const KEY_HANDLE = 'pi-mobile.vault.secret-lifetime';
const PASSPHRASE = 'correct horse battery staple';
const SECRET_TEXT = 'sk-test-not-a-real-secret-lifetime-5e18';
const OTHER_SECRET_TEXT = 'sk-test-not-a-real-secret-lifetime-b02d';

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function secretBytes(text: string = SECRET_TEXT): Uint8Array {
  return textEncoder.encode(text);
}

/** Counter-based entropy with a process-wide counter, no platform RNG. */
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

/**
 * Pass-through crypto port that counts `decrypt` calls, so a refusal can be
 * shown to happen *before* any decryption rather than after a failed one.
 */
class CountingCrypto implements CryptoPort {
  decryptCalls = 0;

  constructor(private readonly inner: CryptoPort) {}

  randomBytes(length: number): Uint8Array {
    return this.inner.randomBytes(length);
  }

  encrypt(input: CryptoEncryptInput): Promise<EncryptedRecord> {
    return this.inner.encrypt(input);
  }

  decrypt(input: CryptoDecryptInput): Promise<Uint8Array> {
    this.decryptCalls += 1;
    return this.inner.decrypt(input);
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

interface Harness {
  readonly path: string;
  readonly driver: SQLiteDriver;
  readonly vault: ReturnType<typeof createVault>;
  readonly store: SqliteStore;
  readonly session: SecretVault;
  readonly sources: SecretSources;
  readonly crypto: CountingCrypto;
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
const directory = mkdtempSync(join(tmpdir(), 'pi-secret-lifetime-'));

afterAll(async () => {
  while (drivers.length > 0) {
    await drivers.pop()?.close();
  }
  rmSync(directory, { recursive: true, force: true });
});

let databaseCounter = 0;

function databasePath(): string {
  databaseCounter += 1;
  return join(directory, `lifetime-${String(databaseCounter)}.sqlite`);
}

/**
 * Open one composition. Re-opening the same path with the same persistence and
 * key store simulates a process restart: a new vault instance, a new session
 * slot map and a new SQLite connection.
 */
async function openHarness(options: HarnessOptions): Promise<Harness> {
  const driver = createNodeSqliteDriver(options.path);
  await driver.open();
  drivers.push(driver);
  await openSchema(schemaStore(driver));

  const crypto = new CountingCrypto(createWebCryptoCryptoPort(new CounterRandom()));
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
  const sources = createSecretSources({ session, persistent: store.providerSecrets, crypto });
  return { path: options.path, driver, vault, store, session, sources, crypto };
}

// ---------------------------------------------------------------------------
// Raw SQLite inspection
// ---------------------------------------------------------------------------

async function secretRowCount(driver: SQLiteDriver): Promise<number> {
  const row = await driver.get<{ count: number }>('SELECT COUNT(*) AS count FROM provider_secrets');
  return row?.count ?? 0;
}

async function rawProviderText(driver: SQLiteDriver): Promise<string> {
  const parts: string[] = [];
  for (const table of ['provider_catalog', 'provider_secrets']) {
    for (const row of await driver.all<Record<string, unknown>>(`SELECT * FROM ${table}`)) {
      for (const [key, value] of Object.entries(row)) {
        parts.push(key);
        if (value instanceof Uint8Array) {
          parts.push(Buffer.from(value).toString('latin1'), Buffer.from(value).toString('hex'));
        } else {
          parts.push(String(value));
        }
      }
    }
  }
  return parts.join('\n');
}

/** Every byte of the SQLite file itself, as a printable string. */
function fileText(path: string): string {
  return readFileSync(path).toString('latin1');
}

async function ciphertextHash(driver: SQLiteDriver, ref: string): Promise<string> {
  const row = await driver.get<{ nonce: Uint8Array; ciphertext: Uint8Array; tag: Uint8Array }>(
    'SELECT nonce, ciphertext, tag FROM provider_secrets WHERE secret_ref = ?',
    [ref],
  );
  if (row === undefined) {
    throw new Error('secret row missing');
  }
  const hash = createHash('sha256');
  for (const part of [row.nonce, row.ciphertext, row.tag]) {
    hash.update(`:${String(part.length)}:`);
    hash.update(part);
  }
  return hash.digest('hex');
}

function expectNoSecretPlaintext(raw: string): void {
  expect(raw).not.toContain(SECRET_TEXT);
  expect(raw).not.toContain(OTHER_SECRET_TEXT);
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('secret lifetime across restart', () => {
  it('reopens a persistent secret after restart with the durable data key', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createDurableMemoryKeyStore();

    const first = await openHarness({ path, persistence, keyStore });
    const ref = await first.sources.issuePersistent(secretBytes());
    expect(await secretRowCount(first.driver)).toBe(1);
    await first.driver.close();

    // A brand-new vault, session slot map and SQLite connection: only the
    // durable data key in the key store bridges the restart.
    const second = await openHarness({ path, persistence, keyStore: keyStore.restart() });
    expect(second.vault).not.toBe(first.vault);
    expect(second.session).not.toBe(first.session);
    expect(second.vault.state).toBe('unlocked');
    expect(textDecoder.decode(await second.sources.read(ref))).toBe(SECRET_TEXT);
  });

  it('refuses the persistent secret after a restart that lost the durable data key', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createLosingMemoryKeyStore();

    const first = await openHarness({ path, persistence, keyStore });
    const ref = await first.sources.issuePersistent(secretBytes());
    await first.driver.close();

    // The envelope and the encrypted row both survive; the data key does not.
    const second = await openHarness({
      path,
      persistence,
      keyStore: keyStore.restart(),
      unlock: false,
    });
    await expect(
      second.vault.unlock({ keySource: 'secure-store', keyHandle: KEY_HANDLE }),
    ).rejects.toMatchObject({ code: 'VaultUnavailable', reason: 'missing-key' });
    expect(second.vault.state).toBe('locked');

    const decryptCallsBefore = second.crypto.decryptCalls;
    await expect(second.sources.read(ref)).rejects.toBeInstanceOf(VaultLocked);
    expect(second.crypto.decryptCalls).toBe(decryptCallsBefore);

    // The row is still there as ciphertext, and no plaintext is anywhere.
    expect(await secretRowCount(second.driver)).toBe(1);
    expectNoSecretPlaintext(await rawProviderText(second.driver));
    expectNoSecretPlaintext(fileText(path));
  });

  it('loses a session-only secret on restart while the persistent one stays readable', async () => {
    const path = databasePath();
    const persistence = new MemoryVaultPersistence();
    const keyStore = createDurableMemoryKeyStore();

    const first = await openHarness({ path, persistence, keyStore });
    const sessionRef = await first.sources.issueSession(secretBytes(OTHER_SECRET_TEXT));
    const persistentRef = await first.sources.issuePersistent(secretBytes());
    expect(textDecoder.decode(await first.sources.read(sessionRef))).toBe(OTHER_SECRET_TEXT);
    await first.driver.close();

    const second = await openHarness({ path, persistence, keyStore: keyStore.restart() });
    await expect(second.sources.read(sessionRef)).rejects.toBeInstanceOf(MissingSecret);
    expect(textDecoder.decode(await second.sources.read(persistentRef))).toBe(SECRET_TEXT);
  });
});

describe('secret revocation and lock', () => {
  it('revoke deletes the row and leaves no plaintext', async () => {
    const path = databasePath();
    const harness = await openHarness({
      path,
      persistence: new MemoryVaultPersistence(),
      keyStore: createDurableMemoryKeyStore(),
    });

    const ref = await harness.sources.issuePersistent(secretBytes());
    expect(await harness.store.providerSecrets.listRefs()).toEqual([ref]);
    expect(await secretRowCount(harness.driver)).toBe(1);

    await harness.sources.revoke(ref);

    expect(await harness.store.providerSecrets.listRefs()).toEqual([]);
    expect(await secretRowCount(harness.driver)).toBe(0);
    await expect(harness.store.providerSecrets.get(ref)).rejects.toBeInstanceOf(NotFound);
    expectNoSecretPlaintext(await rawProviderText(harness.driver));
    expectNoSecretPlaintext(fileText(path));
  });

  it('a locked vault refuses before any decryption and leaves the ciphertext unchanged', async () => {
    const path = databasePath();
    const harness = await openHarness({
      path,
      persistence: new MemoryVaultPersistence(),
      keyStore: createDurableMemoryKeyStore(),
    });

    const ref = await harness.sources.issuePersistent(secretBytes());
    const before = await ciphertextHash(harness.driver, ref);

    harness.vault.lock();
    expect(harness.vault.state).toBe('locked');

    const decryptCallsBefore = harness.crypto.decryptCalls;
    await expect(harness.sources.read(ref)).rejects.toBeInstanceOf(VaultLocked);
    // `VaultImpl.decrypt` checks the data key first: the refusal is not a
    // failed decryption attempt.
    expect(harness.crypto.decryptCalls).toBe(decryptCallsBefore);
    await expect(harness.store.providerSecrets.get(ref)).rejects.toBeInstanceOf(VaultLocked);

    expect(await ciphertextHash(harness.driver, ref)).toBe(before);
    expectNoSecretPlaintext(await rawProviderText(harness.driver));
    expectNoSecretPlaintext(fileText(path));
  });

  it('a wrong passphrase leaves the row encrypted and the vault without plaintext', async () => {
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
    const before = await ciphertextHash(first.driver, ref);
    await first.driver.close();

    const second = await openHarness({
      path,
      persistence,
      keyStore: keyStore.restart(),
      keySource: 'passphrase',
      unlock: false,
    });
    await expect(
      second.vault.unlock({ keySource: 'passphrase', passphrase: 'not the right passphrase' }),
    ).rejects.toMatchObject({ code: 'WrongPassphrase' });
    expect(second.vault.state).toBe('locked');

    await expect(second.sources.read(ref)).rejects.toBeInstanceOf(VaultLocked);
    expect(await ciphertextHash(second.driver, ref)).toBe(before);
    expectNoSecretPlaintext(await rawProviderText(second.driver));
    expectNoSecretPlaintext(fileText(path));
  });
});
