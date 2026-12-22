/// <reference types="node" />
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  parseConfigCatalogDocument,
  parseSecretRef,
  type ConfigCatalog,
  type SecretRef,
} from '@pi-mobile/core';
import { afterAll, describe, expect, it } from 'vitest';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { createNodeSqliteDriver } from '../node.js';
import type { ProviderCatalogRepository, SQLiteDriver } from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createSqliteStore, type SqliteStore } from '../store/sqlite-store.js';
import { createVault, type VaultPersistence } from '../vault/index.js';
import {
  createConfigExportService,
  EMPTY_CONFIG_CATALOG,
  type ConfigExportService,
} from './export-service.js';

const PASSPHRASE = 'correct horse battery staple';
const HEADER_REF = 'sref_headerSecretRef0000001';
const OPTION_REF = 'sref_optionSecretRef0000001';
/** Fake value only: never a real credential. */
const PERSISTED_SECRET = 'sk-test-not-a-real-secret-storage-7f21';

const textEncoder = new TextEncoder();
const SECRET_ROW_REF: SecretRef = (() => {
  const parsed = parseSecretRef(HEADER_REF);
  if (!parsed.ok) {
    throw new Error('invalid secret reference fixture');
  }
  return parsed.value;
})();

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
        id: 'provider-a',
        name: 'Provider A',
        baseUrl: 'https://api.example.com',
        api: 'openai-completions',
        headers: { authorization: HEADER_REF },
        options: { apikey: OPTION_REF },
        allowLanHttp: true,
      },
    ],
    models: [
      {
        id: 'model-a',
        provider: 'provider-a',
        name: 'Model A',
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

const directory = mkdtempSync(join(tmpdir(), 'pi-config-export-'));
let sqliteCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

interface SqliteHarness {
  readonly driver: SQLiteDriver;
  readonly store: SqliteStore;
}

async function openSqliteHarness(): Promise<SqliteHarness> {
  sqliteCounter += 1;
  const path = join(directory, `config-export-${String(sqliteCounter)}.sqlite`);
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
  return { driver, store };
}

describe('createConfigExportService', () => {
  it('exports the catalog refs and consent flags without a persisted secret value', async () => {
    const harness = await openSqliteHarness();
    try {
      const catalog = catalogFixture();
      await harness.store.providerCatalog.put(catalog, null);
      await harness.store.providerSecrets.put(
        SECRET_ROW_REF,
        textEncoder.encode(PERSISTED_SECRET),
        null,
      );

      const service = createConfigExportService({ catalog: harness.store.providerCatalog });
      const result = await service.exportConfig();

      expect(result.ok).toBe(true);
      if (!result.ok) {
        return;
      }
      const { text, document } = result.value;
      expect(text).toContain(HEADER_REF);
      expect(text).toContain(OPTION_REF);
      expect(text).not.toContain(PERSISTED_SECRET);
      expect(text).not.toContain('vault');
      expect(text).not.toContain('envelope');
      expect(document.providers[0]?.allowLanHttp).toBe(true);
      expect(document.providers[0]?.headers?.['authorization']).toBe(HEADER_REF);
      expect(document.providers[0]?.options?.['apikey']).toBe(OPTION_REF);
      expect(document).toEqual(catalog);

      // The secret row is still there; the export simply never read it.
      expect((await harness.store.providerSecrets.get(SECRET_ROW_REF)).secret).toEqual(
        textEncoder.encode(PERSISTED_SECRET),
      );
    } finally {
      await harness.driver.close();
    }
  });

  it('exports the empty catalog before the first provider is stored', async () => {
    const catalog: ProviderCatalogRepository = {
      get: async () => null,
      put: async () => {
        throw new Error('not used');
      },
    };
    const service: ConfigExportService = createConfigExportService({ catalog });
    const result = await service.exportConfig();

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.document).toEqual(EMPTY_CONFIG_CATALOG);
    }
  });
});
