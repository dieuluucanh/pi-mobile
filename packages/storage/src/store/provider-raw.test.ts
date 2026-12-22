/// <reference types="node" />
// Raw-store evidence for the provider catalog and provider secret rows: the
// actual SQLite rows/file bytes and the actual IndexedDB records are inspected
// directly, never only through the repository API. The only plaintext the
// schema is allowed to hold is the opaque primary key (`scope = 'global'` and
// the `secret_ref` column); endpoint, provider/model names, header values and
// secret values must exist only as ciphertext.
import 'fake-indexeddb/auto';

import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { parseConfigCatalogDocument, parseSecretRef, type ConfigCatalog } from '@pi-mobile/core';
import { afterAll, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { createNodeSqliteDriver } from '../node.js';
import type { SQLiteDriver } from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createIndexedDbStore, type IdbFactoryLike } from './indexeddb-store.js';
import { createSqliteStore, type SqliteStore } from './sqlite-store.js';
import { createVault, type VaultPersistence } from '../vault/index.js';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const PASSPHRASE = 'correct horse battery staple';

/**
 * Distinctive markers. A plaintext leak of any of these into a stored value
 * would be found by a raw substring search over the SQLite bytes or the
 * IndexedDB dump.
 */
const ENDPOINT_MARKER = 'endpoint-marker-6d1f';
const BASE_URL = `https://${ENDPOINT_MARKER}.example.com`;
const PROVIDER_NAME_MARKER = 'PROVIDER-NAME-MARKER-0a1b';
const MODEL_ID_MARKER = 'model-marker-9a2c';
const MODEL_NAME_MARKER = 'MODEL-NAME-MARKER-4d3e';
const HEADER_VALUE_MARKER = 'HEADER-VALUE-MARKER-8c9d';
const HEADER_REF = 'sref_headerSecretRef0000001';
const OPTION_REF = 'sref_optionSecretRef0000001';
const SECRET_ROW_REF = (() => {
  const parsed = parseSecretRef('sref_rawSecretRef000000001');
  if (!parsed.ok) {
    throw new Error('invalid secret reference fixture');
  }
  return parsed.value;
})();
const SECRET_TEXT = 'sk-test-not-a-real-secret-raw-7f21';

const PROVIDER_MARKERS = [
  ENDPOINT_MARKER,
  BASE_URL,
  PROVIDER_NAME_MARKER,
  MODEL_ID_MARKER,
  MODEL_NAME_MARKER,
  HEADER_VALUE_MARKER,
  HEADER_REF,
  OPTION_REF,
  SECRET_TEXT,
] as const;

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

function catalogFixture(): ConfigCatalog {
  const result = parseConfigCatalogDocument({
    schemaVersion: 1,
    providers: [
      {
        id: 'provider-raw',
        name: PROVIDER_NAME_MARKER,
        baseUrl: BASE_URL,
        api: 'openai-completions',
        headers: { authorization: HEADER_REF, 'x-client': HEADER_VALUE_MARKER },
        options: { apikey: OPTION_REF },
      },
    ],
    models: [
      {
        id: MODEL_ID_MARKER,
        provider: 'provider-raw',
        name: MODEL_NAME_MARKER,
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'user',
      },
    ],
  });
  if (!result.ok) {
    throw new Error('invalid catalog fixture');
  }
  return result.value;
}

const textEncoder = new TextEncoder();

// ---------------------------------------------------------------------------
// Raw value rendering
// ---------------------------------------------------------------------------

/** Keys that are opaque identifiers and therefore allowed to be plaintext. */
const OPAQUE_KEY_COLUMNS = new Set(['scope', 'secret_ref']);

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

/** Render every field except the allowed opaque key columns. */
function renderNonKey(values: readonly Record<string, unknown>[]): string {
  const out: string[] = [];
  for (const value of values) {
    for (const key of Object.keys(value).sort()) {
      if (OPAQUE_KEY_COLUMNS.has(key)) {
        continue;
      }
      out.push(key);
      flattenValue(value[key], out);
    }
  }
  return out.join('\n');
}

function expectNoProviderPlaintext(raw: string): void {
  for (const marker of PROVIDER_MARKERS) {
    expect(raw, `marker ${marker} leaked into raw storage`).not.toContain(marker);
  }
}

function expectOnlyOpaqueRefs(rawNonKey: string): void {
  expect(rawNonKey).not.toContain('sref_');
}

function expectCiphertextFields(row: Record<string, unknown>): void {
  for (const field of ['nonce', 'ciphertext', 'tag']) {
    expect(row[field], `${field} is a stored byte value`).toBeInstanceOf(Uint8Array);
    expect((row[field] as Uint8Array).length).toBeGreaterThan(0);
  }
  expect(typeof row['revision']).toBe('number');
  expect(row['revision']).toBe(1);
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

const directory = mkdtempSync(join(tmpdir(), 'pi-provider-raw-'));
let sqliteCounter = 0;
let idbCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

interface SqliteHarness {
  readonly driver: SQLiteDriver;
  readonly store: SqliteStore;
  readonly path: string;
}

async function openSqliteHarness(): Promise<SqliteHarness> {
  sqliteCounter += 1;
  const path = join(directory, `provider-raw-${String(sqliteCounter)}.sqlite`);
  const driver = createNodeSqliteDriver(path);
  await driver.open();
  await openSchema(sqliteSchemaStore(driver));
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    kdf: createWebCryptoKdfPort(),
    persistence: new MemoryVaultPersistence(),
  });
  await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
  const store = createSqliteStore({
    driver,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  return { driver, store, path };
}

/** Decode a base64 text artifact the way the storage-fixture tooling does. */
function decodeBase64Text(path: string): Buffer {
  return Buffer.from(readFileSync(path, 'utf8').replace(/\s+/g, ''), 'base64');
}

const fixtureRoot = fileURLToPath(new URL('../../../../fixtures/storage', import.meta.url));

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

interface IndexedDbHarness {
  readonly name: string;
  readonly store: ReturnType<typeof createIndexedDbStore>;
  readonly close: () => void;
}

async function openIndexedDbHarness(): Promise<IndexedDbHarness> {
  idbCounter += 1;
  const name = `pi-provider-raw-${String(idbCounter)}`;
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    kdf: createWebCryptoKdfPort(),
    persistence: new MemoryVaultPersistence(),
  });
  await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
  const store = createIndexedDbStore({
    // SAFETY: the platform IDBFactory is structurally the minimal factory the
    // store declares; the cast only drops the full DOM request type.
    factory: indexedDB as unknown as IdbFactoryLike,
    name,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();
  return { name, store, close: () => store.close() };
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

describe('provider raw store evidence', () => {
  it('SQLite holds the catalog and secret rows as ciphertext plus opaque keys only', async () => {
    const harness = await openSqliteHarness();
    try {
      const catalog = catalogFixture();
      await harness.store.providerCatalog.put(catalog, null);
      await harness.store.providerSecrets.put(
        SECRET_ROW_REF,
        textEncoder.encode(SECRET_TEXT),
        null,
      );

      // The schema itself has no plaintext column: only the opaque key, the
      // sealed fields and the optimistic-concurrency revision.
      const catalogColumns = (
        await harness.driver.all<{ name: string }>('PRAGMA table_info(provider_catalog)')
      )
        .map((column) => column.name)
        .sort();
      const secretColumns = (
        await harness.driver.all<{ name: string }>('PRAGMA table_info(provider_secrets)')
      )
        .map((column) => column.name)
        .sort();
      expect(catalogColumns).toEqual(['ciphertext', 'nonce', 'revision', 'scope', 'tag']);
      expect(secretColumns).toEqual(['ciphertext', 'nonce', 'revision', 'secret_ref', 'tag']);

      const catalogRows = await harness.driver.all<Record<string, unknown>>(
        'SELECT * FROM provider_catalog',
      );
      const secretRows = await harness.driver.all<Record<string, unknown>>(
        'SELECT * FROM provider_secrets',
      );
      expect(catalogRows).toHaveLength(1);
      expect(secretRows).toHaveLength(1);

      const catalogRow = catalogRows[0]!;
      const secretRow = secretRows[0]!;
      expect(Object.keys(catalogRow).sort()).toEqual([
        'ciphertext',
        'nonce',
        'revision',
        'scope',
        'tag',
      ]);
      expect(Object.keys(secretRow).sort()).toEqual([
        'ciphertext',
        'nonce',
        'revision',
        'secret_ref',
        'tag',
      ]);
      expect(catalogRow['scope']).toBe('global');
      expect(secretRow['secret_ref']).toBe(SECRET_ROW_REF);
      expectCiphertextFields(catalogRow);
      expectCiphertextFields(secretRow);

      // No marker and no reference beyond the opaque secret_ref column.
      const full = renderRaw([catalogRow, secretRow]);
      expectNoProviderPlaintext(full);
      expect(full).toContain(SECRET_ROW_REF);
      expectOnlyOpaqueRefs(renderNonKey([catalogRow, secretRow]));

      // The actual SQLite file bytes: the opaque key is stored as text, every
      // provider/secret marker is not.
      const fileText = readFileSync(harness.path).toString('latin1');
      expect(fileText).toContain(SECRET_ROW_REF);
      expectNoProviderPlaintext(fileText);
      expectOnlyOpaqueRefs(fileText.split(SECRET_ROW_REF).join(''));

      // Decryption through the repository returns the exact document, so the
      // absence above is ciphertext, not lost data.
      expect((await harness.store.providerCatalog.get())?.catalog).toEqual(catalog);
      expect((await harness.store.providerSecrets.get(SECRET_ROW_REF)).secret).toEqual(
        textEncoder.encode(SECRET_TEXT),
      );
    } finally {
      await harness.driver.close();
    }
  });

  it('IndexedDB holds the catalog and secret records as ciphertext plus opaque keys only', async () => {
    const harness = await openIndexedDbHarness();
    try {
      const catalog = catalogFixture();
      await harness.store.providerCatalog.put(catalog, null);
      await harness.store.providerSecrets.put(
        SECRET_ROW_REF,
        textEncoder.encode(SECRET_TEXT),
        null,
      );

      const { catalogRecords, secretRecords, storeNames } = await withRawDatabase(
        harness.name,
        async (database) => {
          const readAll = async (storeName: string) =>
            idbRequest(
              database
                .transaction(storeName, 'readonly')
                .objectStore(storeName)
                .getAll() as IDBRequest<Record<string, unknown>[]>,
            );
          return {
            storeNames: Array.from(database.objectStoreNames).sort(),
            catalogRecords: await readAll('provider_catalog'),
            secretRecords: await readAll('provider_secrets'),
          };
        },
      );

      expect(storeNames).toEqual(expect.arrayContaining(['provider_catalog', 'provider_secrets']));
      expect(catalogRecords).toHaveLength(1);
      expect(secretRecords).toHaveLength(1);
      const catalogRecord = catalogRecords[0]!;
      const secretRecord = secretRecords[0]!;
      expect(Object.keys(catalogRecord).sort()).toEqual([
        'ciphertext',
        'nonce',
        'revision',
        'scope',
        'tag',
      ]);
      expect(Object.keys(secretRecord).sort()).toEqual([
        'ciphertext',
        'nonce',
        'revision',
        'secret_ref',
        'tag',
      ]);
      expect(catalogRecord['scope']).toBe('global');
      expect(secretRecord['secret_ref']).toBe(SECRET_ROW_REF);
      expectCiphertextFields(catalogRecord);
      expectCiphertextFields(secretRecord);

      const full = renderRaw([catalogRecord, secretRecord]);
      expectNoProviderPlaintext(full);
      expect(full).toContain(SECRET_ROW_REF);
      expectOnlyOpaqueRefs(renderNonKey([catalogRecord, secretRecord]));

      // The repository API still returns the exact document.
      expect((await harness.store.providerCatalog.get())?.catalog).toEqual(catalog);
      expect((await harness.store.providerSecrets.get(SECRET_ROW_REF)).secret).toEqual(
        textEncoder.encode(SECRET_TEXT),
      );
    } finally {
      harness.close();
    }
  });

  it('the as-shipped v3 SQLite artifact stores no provider or secret plaintext', () => {
    const bytes = decodeBase64Text(join(fixtureRoot, 'v3-store.sqlite.b64'));
    const text = bytes.toString('latin1');
    expect(text).toContain('sref_fixtureSecretRef00000001');
    expectNoProviderPlaintext(text);
    for (const fixturePlaintext of [
      'sk-test-not-a-real-secret',
      'api.example.com',
      'fixture-provider',
      'fixture-model',
    ]) {
      expect(text, `fixture plaintext ${fixturePlaintext}`).not.toContain(fixturePlaintext);
    }
    expectOnlyOpaqueRefs(text.split('sref_fixtureSecretRef00000001').join(''));
  });

  it('the as-shipped v3 IndexedDB dump stores no provider or secret plaintext', () => {
    const text = readFileSync(join(fixtureRoot, 'v3-store.idb.json'), 'utf8');
    expect(text).toContain('sref_fixtureSecretRef00000001');
    expectNoProviderPlaintext(text);
    for (const fixturePlaintext of [
      'sk-test-not-a-real-secret',
      'api.example.com',
      'fixture-provider',
      'fixture-model',
    ]) {
      expect(text, `fixture plaintext ${fixturePlaintext}`).not.toContain(fixturePlaintext);
    }
    expectOnlyOpaqueRefs(text.split('sref_fixtureSecretRef00000001').join(''));
  });
});
