#!/usr/bin/env node
/**
 * Deterministic storage fixture generator and checker.
 *
 * This tooling is the only place the storage fixture corpus is produced. It is
 * generation-only: the counter-based random port below exists so that AES-GCM
 * nonces, salts and keys are reproducible byte for byte, and it is never
 * exported to product code. The product always injects a platform entropy
 * source; nothing in `packages/` imports this module.
 *
 * What it does
 * ------------
 * 1. Builds a populated schema-revision-1 SQLite store in a temp directory:
 *    the baseline tables from the schema registry, one workspace document, one
 *    Pi JSONL session payload and one passphrase vault envelope, all written
 *    through the real vault and repositories.
 * 2. Writes the plaintext v1 fixtures (`v1-workspace.json`, `v1-session.jsonl`,
 *    `v1-vault-envelope.json`) and the base64 SQLite bytes
 *    (`v1-store.sqlite.b64`).
 * 3. Seeds a fake IndexedDB at revision 1 from the same encrypted rows, runs
 *    the real v1 -> v2 migration for both adapter families, and writes
 *    `v2-store.sqlite.b64` and `v2-store.idb.json`.
 * 4. Builds the populated revision 3 artifacts (provider catalog + fake
 *    secret), the empty revision 4 artifacts (attachment tables/stores) and
 *    the empty revision 5 artifacts (search-audit table/store) through the
 *    real migrations; writes the v3/v4/v5 files.
 * 5. Records `manifest.json`: per-entry path, bytes, kind and, for SQLite and
 *    IndexedDB artifacts, the canonical logical SHA-256 (sorted table rows /
 *    canonical JSON). Raw artifact bytes are checked in for tests but are
 *    never compared across environments: the SQLite header embeds the library
 *    version.
 *
 * `--check` reads the checked-in v1 bytes, migrates them with the same
 * deterministic port, rebuilds the canonical dumps and compares them with the
 * manifest. `--target <dir>` points it at a copy of the fixture directory (used
 * for the negative controls); it never writes outside a temp directory.
 *
 * The public fake passphrase is a code constant documented as non-secret in
 * `fixtures/storage/PROVENANCE.md`. It is never written into a fixture file.
 */
import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TextEncoder } from 'node:util';

// ---------------------------------------------------------------------------
// Paths and imports
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const storageDist = path.join(repoRoot, 'packages/storage/dist');
const coreDist = path.join(repoRoot, 'packages/core/dist');

const importDist = (packageDir, entry) => import(pathToFileURL(path.join(packageDir, entry)).href);

const { createVault } = await importDist(storageDist, 'index.js');
const { createNodeSqliteDriver } = await importDist(storageDist, 'node.js');
const { AAD_DOMAIN, encodeAad, createWebCryptoCryptoPort, createWebCryptoKdfPort } =
  await importDist(storageDist, 'web.js');
const { CURRENT_SUPPORTED_REVISION, migrate, SCHEMA_STEPS, stepsBetween } = await importDist(
  storageDist,
  'schema.js',
);
const { createSqliteStore } = await importDist(storageDist, 'store/sqlite-store.js');
const {
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  parseConfigCatalogDocument,
  parseSecretRef,
} = await importDist(coreDist, 'index.js');

// `fake-indexeddb` is a dev dependency of the storage package, not of the
// repository root, so it is resolved from that package instead of relying on
// hoisting.
const rootRequire = createRequire(path.join(repoRoot, 'package.json'));
const storageRequire = createRequire(path.join(repoRoot, 'packages/storage/package.json'));
const fakeIndexedDb = await import(pathToFileURL(storageRequire.resolve('fake-indexeddb')).href);
const IDBFactory = fakeIndexedDb.IDBFactory ?? fakeIndexedDb.default?.IDBFactory;
const prettierModule = await import(pathToFileURL(rootRequire.resolve('prettier')).href);
const prettier = prettierModule.default ?? prettierModule;

// ---------------------------------------------------------------------------
// Fixture constants (all synthetic)
// ---------------------------------------------------------------------------

/**
 * Public fake passphrase. It is a documented non-secret code constant: the
 * fixtures contain no real credential, and this string is never written into a
 * fixture file (only the derived envelope is).
 */
const FIXTURE_PASSPHRASE = 'fixture-passphrase-public-not-secret';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const SESSION_ID = '9b2f6c1a-7d3e-4a58-8c90-1f2e3d4c5b6a';
const IDB_NAME = 'pi-mobile-fixtures';
const CREATED_AT = '2026-01-02T03:04:05.000Z';

/**
 * Public fake provider secret and its opaque reference. Neither is a real
 * credential: the value is an obvious test string and the reference is a
 * fixed shape-valid id. The value is only ever stored encrypted.
 */
const FAKE_SECRET_REF_TEXT = 'sref_fixtureSecretRef00000001';
const FAKE_SECRET_TEXT = 'sk-test-not-a-real-secret';

/** One provider catalog document, inserted through the real repository. */
const CATALOG_DOCUMENT = {
  schemaVersion: 2,
  providers: [
    {
      id: 'fixture-provider',
      name: 'Fixture provider',
      baseUrl: 'https://api.example.com',
      api: 'openai-completions',
      headers: { authorization: FAKE_SECRET_REF_TEXT },
      allowLanHttp: false,
    },
  ],
  models: [
    {
      id: 'fixture-model',
      provider: 'fixture-provider',
      input: ['text'],
      contextWindow: 8192,
      maxOutputTokens: 1024,
      source: 'declared',
    },
  ],
};

/** The store's record AAD encoder: the canonical domain tag plus the record fields. */
const encodeRecordAad = (input) => encodeAad({ domain: AAD_DOMAIN, ...input });

// ---------------------------------------------------------------------------
// Deterministic random port (generation-only)
// ---------------------------------------------------------------------------

/**
 * Counter-based deterministic byte stream.
 *
 * Each byte is the low byte of a SplitMix-style mix of a monotonically
 * increasing counter, so the stream never repeats a value for the life of the
 * process and the vault's nonce tracker never sees a collision. It is a
 * fixture generator, not cryptography, and it is never used by product code.
 */
class CounterRandomSource {
  #counter = 0;

  randomBytes(length) {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new RangeError('The random byte length must be a non-negative integer.');
    }
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) {
      this.#counter += 1;
      let value = (this.#counter + 0x9e3779b9) >>> 0;
      value = Math.imul(value ^ (value >>> 16), 0x21f0aaad) >>> 0;
      value = Math.imul(value ^ (value >>> 15), 0x735a2d97) >>> 0;
      bytes[index] = (value ^ (value >>> 15)) & 0xff;
    }
    return bytes;
  }
}

// ---------------------------------------------------------------------------
// Canonical encoding
// ---------------------------------------------------------------------------

function hex(bytes) {
  return Buffer.from(bytes).toString('hex');
}

/**
 * Canonical JSON: object keys sorted, arrays in order, byte arrays tagged.
 *
 * This is the logical form hashed for SQLite and IndexedDB artifacts. It is
 * independent of the SQLite file header, page layout and library version.
 */
function canonical(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') return Number.isFinite(value) ? JSON.stringify(value) : 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'bigint') return JSON.stringify({ $integer: value.toString() });
  if (value instanceof Uint8Array) return JSON.stringify({ $bytes: hex(value) });
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (typeof value === 'object') {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`Unsupported canonical value: ${typeof value}`);
}

function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** JSON artifacts are written in the repository's Prettier form. */
async function formatJson(text) {
  return prettier.format(text, { parser: 'json', printWidth: 100 });
}

// ---------------------------------------------------------------------------
// SQLite helpers
// ---------------------------------------------------------------------------

function quoteIdentifier(name) {
  return `"${name.replaceAll('"', '""')}"`;
}

function sqliteVersion() {
  const db = new DatabaseSync(':memory:');
  try {
    return String(db.prepare('SELECT sqlite_version() AS version').get().version);
  } finally {
    db.close();
  }
}

/**
 * Canonical logical dump of a SQLite database: every user table with sorted
 * column names and canonically sorted rows. Row order, page layout and the
 * header (which embeds the SQLite version) are deliberately excluded.
 */
function dumpSqlite(databasePath) {
  const db = new DatabaseSync(databasePath);
  try {
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
      )
      .all()
      .map((row) => String(row.name));
    const dump = { kind: 'sqlite-logical', tables: [] };
    for (const table of tables) {
      const columns = db
        .prepare(`PRAGMA table_info(${quoteIdentifier(table)})`)
        .all()
        .map((column) => String(column.name))
        .sort();
      const rows = db
        .prepare(`SELECT * FROM ${quoteIdentifier(table)}`)
        .all()
        .map((row) =>
          canonical(Object.fromEntries(columns.map((column) => [column, row[column]]))),
        );
      rows.sort();
      dump.tables.push({ name: table, columns, rows });
    }
    return canonical(dump);
  } finally {
    db.close();
  }
}

function readTableRows(databasePath, table) {
  const db = new DatabaseSync(databasePath);
  try {
    return db.prepare(`SELECT * FROM ${quoteIdentifier(table)}`).all();
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// IndexedDB helpers
// ---------------------------------------------------------------------------

function domStringList(list) {
  const values = [];
  for (let index = 0; index < list.length; index += 1) {
    values.push(list.item(index));
  }
  return values;
}

function requestResult(request) {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function openDatabase(factory, name, version, upgrade) {
  return new Promise((resolve, reject) => {
    const request = version === undefined ? factory.open(name) : factory.open(name, version);
    request.onupgradeneeded = (event) => {
      try {
        upgrade(request.result, request.transaction, event);
      } catch (error) {
        request.transaction.abort();
        reject(error);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The IndexedDB upgrade is blocked.'));
  });
}

/**
 * Canonical logical dump of an IndexedDB database: stores sorted by name,
 * indexes sorted by name, records sorted by their canonical key.
 */
async function dumpIndexedDb(factory, name) {
  const database = await openDatabase(factory, name, undefined);
  try {
    const stores = [];
    for (const storeName of domStringList(database.objectStoreNames).sort()) {
      const transaction = database.transaction([storeName], 'readonly');
      const store = transaction.objectStore(storeName);
      const keys = await requestResult(store.getAllKeys());
      const values = await requestResult(store.getAll());
      const indexes = domStringList(store.indexNames)
        .sort()
        .map((indexName) => {
          const index = store.index(indexName);
          return { name: indexName, keyPath: index.keyPath, unique: index.unique };
        });
      const records = keys
        .map((key, position) => canonical({ key, value: values[position] }))
        .sort();
      stores.push({ name: storeName, keyPath: store.keyPath, indexes, records });
    }
    return canonical({ database: name, version: database.version, stores });
  } finally {
    database.close();
  }
}

// ---------------------------------------------------------------------------
// Fixture construction
// ---------------------------------------------------------------------------

function createVaultPorts(envelope) {
  const random = new CounterRandomSource();
  const persistence = {
    envelope,
    version: envelope === undefined ? undefined : 1,
    async readEnvelope() {
      return this.envelope;
    },
    async writeEnvelope(envelope, version) {
      this.envelope = envelope;
      this.version = version;
    },
    async clear() {
      this.envelope = undefined;
      this.version = undefined;
    },
  };
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(random),
    kdf: createWebCryptoKdfPort(),
    persistence,
  });
  return { vault, persistence, random };
}

/** Unlock the checked-in fixture vault so the real repositories can write. */
async function unlockFixtureVault(envelope) {
  const { vault } = createVaultPorts(envelope);
  await vault.unlock({ keySource: 'passphrase', passphrase: FIXTURE_PASSPHRASE });
  return vault;
}

function fixtureCatalog() {
  const result = parseConfigCatalogDocument(CATALOG_DOCUMENT);
  if (!result.ok) {
    throw new Error(`The fixture catalog is invalid: ${canonical(result.error)}`);
  }
  return result.value;
}

function fixtureSecretRef() {
  const result = parseSecretRef(FAKE_SECRET_REF_TEXT);
  if (!result.ok) {
    throw new Error('The fixture secret reference is invalid.');
  }
  return result.value;
}

/** Insert one catalog document and one persistent fake secret, in that order. */
async function populateProviderRecords(store) {
  await store.providerCatalog.put(fixtureCatalog(), null);
  const revision = await store.providerSecrets.put(
    fixtureSecretRef(),
    new TextEncoder().encode(FAKE_SECRET_TEXT),
    null,
  );
  if (revision !== 1) {
    throw new Error(`The fixture secret was stored at revision ${revision}, expected 1.`);
  }
}

function encodeSession(document) {
  const result = encodeSessionPayload(document);
  if (!result.ok) {
    throw new Error(`The fixture session payload is invalid: ${canonical(result.error)}`);
  }
  return result.value;
}

/**
 * Build the populated v1 SQLite store and its plaintext fixtures.
 * Returns the temp database path plus the plaintext payloads.
 */
async function buildV1Store(tempDir) {
  const databasePath = path.join(tempDir, 'v1-store.sqlite');
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  try {
    const step = SCHEMA_STEPS[0];
    await driver.transaction(async (transaction) => {
      for (const statement of step.sql) {
        await transaction.exec(statement);
      }
      await transaction.run('INSERT INTO meta(key, value) VALUES(?, ?)', ['schema_revision', '1']);
    });

    const { vault, persistence } = createVaultPorts();
    await vault.create(
      { keySource: 'passphrase', passphrase: FIXTURE_PASSPHRASE },
      FIXTURE_PASSPHRASE,
    );
    const envelope = persistence.envelope;
    const encoder = new TextEncoder();

    // This fixture is the exact as-shipped pre-project (schemaVersion 1)
    // workspace. It is encrypted directly so a later product schema bump does
    // not rewrite the historical bytes; the migration test reads these bytes.
    const baseWorkspace = {
      schemaVersion: 1,
      workspace_id: WORKSPACE_ID,
      name: 'Fixture workspace',
      icon: null,
      source: { kind: 'manual', location: 'pi-mobile://fixtures/storage' },
      instructions: { agentsMd: null, notes: null },
      memoryScope: 'workspace',
      sessionIndex: [],
      trust: 'untrusted',
      policy: {
        allowGlobalMemory: false,
        tools: null,
        preprocessing: null,
      },
    };
    const payload = encodeSession(
      appendMessage(
        appendMessage(
          createSessionPayload({
            sessionId: SESSION_ID,
            workspaceId: WORKSPACE_ID,
            createdAt: CREATED_AT,
          }),
          {
            role: 'user',
            text: 'Summarize the fixture workspace.',
            now: '2026-01-02T03:04:06.000Z',
          },
        ),
        {
          role: 'assistant',
          text: 'The fixture workspace is synthetic and contains no user data.',
          now: '2026-01-02T03:04:07.000Z',
        },
      ),
    );
    const finalWorkspace = {
      ...baseWorkspace,
      sessionIndex: [
        {
          id: SESSION_ID,
          title: 'Summarize the fixture workspace.',
          updatedAt: '2026-01-02T03:04:08.000Z',
          archived: false,
        },
      ],
    };

    // Consume the same nonce sequence the original store wrote: workspace v1
    // record at revision 1, updated workspace at revision 2, session revision 1.
    await vault.encrypt({
      plaintext: encoder.encode(JSON.stringify(baseWorkspace)),
      aad: encodeRecordAad({ kind: 'workspace', id: WORKSPACE_ID, revision: 1 }),
    });
    const sealedWorkspace = await vault.encrypt({
      plaintext: encoder.encode(JSON.stringify(finalWorkspace)),
      aad: encodeRecordAad({ kind: 'workspace', id: WORKSPACE_ID, revision: 2 }),
    });
    const sealedSession = await vault.encrypt({
      plaintext: encoder.encode(payload),
      aad: encodeRecordAad({
        kind: 'session',
        id: `${WORKSPACE_ID}/${SESSION_ID}`,
        revision: 1,
      }),
    });
    await driver.run(
      'INSERT INTO workspaces(workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)',
      [WORKSPACE_ID, sealedWorkspace.nonce, sealedWorkspace.ciphertext, sealedWorkspace.tag, 2],
    );
    await driver.run(
      'INSERT INTO sessions(workspace_id, session_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)',
      [
        WORKSPACE_ID,
        SESSION_ID,
        sealedSession.nonce,
        sealedSession.ciphertext,
        sealedSession.tag,
        1,
      ],
    );
    await driver.run('INSERT INTO vault(vault_id, envelope, version) VALUES(?, ?, ?)', [
      1,
      envelope,
      1,
    ]);

    return {
      databasePath,
      envelope,
      workspaceJson: `${JSON.stringify(finalWorkspace, null, 2)}\n`,
      sessionJsonl: payload,
    };
  } finally {
    await driver.close();
  }
}

/** Seed a fake IndexedDB at revision 1 from the encrypted SQLite rows. */
async function seedIndexedDb(factory, databasePath) {
  const database = await openDatabase(factory, IDB_NAME, 1, (db, transaction) => {
    for (const spec of SCHEMA_STEPS[0].objectStores) {
      db.createObjectStore(spec.name, { keyPath: spec.keyPath });
    }
    transaction.objectStore('meta').put({ key: 'schema_revision', value: '1' });
    for (const row of readTableRows(databasePath, 'workspaces')) {
      transaction.objectStore('workspaces').put(row);
    }
    for (const row of readTableRows(databasePath, 'sessions')) {
      transaction.objectStore('sessions').put(row);
    }
    for (const row of readTableRows(databasePath, 'vault')) {
      transaction.objectStore('vault').put(row);
    }
  });
  database.close();
}

/** The schema registry handle over a SQLite driver (the real migration port). */
function sqliteSchemaStore(driver) {
  return {
    transaction: (callback) =>
      driver.transaction((transaction) =>
        callback({
          readMeta: async (key) =>
            (await transaction.get('SELECT value FROM meta WHERE key = ?', [key]))?.value,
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

/** Apply ordered schema steps inside an IndexedDB upgrade transaction. */
function applyIndexedDbSteps(database, transaction, from, to) {
  for (const step of stepsBetween(from, to)) {
    for (const spec of step.objectStores) {
      const store = database.createObjectStore(spec.name, { keyPath: spec.keyPath });
      for (const index of spec.indexes ?? []) {
        store.createIndex(index.name, index.keyPath, { unique: index.unique === true });
      }
    }
    for (const creation of step.indexes) {
      transaction
        .objectStore(creation.store)
        .createIndex(creation.index.name, creation.index.keyPath, {
          unique: creation.index.unique === true,
        });
    }
    transaction.objectStore('meta').put({ key: 'schema_revision', value: String(step.revision) });
  }
}

/** Run the real v1 -> v2 migration for both adapter families. */
async function migrateToV2(databasePath) {
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  try {
    await migrate(sqliteSchemaStore(driver), 2);
  } finally {
    await driver.close();
  }

  const factory = new IDBFactory();
  await seedIndexedDb(factory, databasePath);
  // The document adapter migrates inside its version-change upgrade. Pin the
  // target to 2 so the v2 artifact never drifts when the current revision
  // grows (the production store opens at CURRENT_SUPPORTED_REVISION).
  const database = await openDatabase(factory, IDB_NAME, 2, (db, transaction, event) => {
    applyIndexedDbSteps(db, transaction, event.oldVersion, event.newVersion ?? 2);
  });
  database.close();
  return { factory, indexedDbDump: await dumpIndexedDb(factory, IDB_NAME) };
}

/** Revive the byte arrays tagged by the canonical dump. */
function reviveCanonical(value) {
  if (Array.isArray(value)) {
    return value.map(reviveCanonical);
  }
  if (value !== null && typeof value === 'object') {
    if (typeof value.$bytes === 'string') {
      return Uint8Array.from(Buffer.from(value.$bytes, 'hex'));
    }
    return Object.fromEntries(
      Object.entries(value).map(([key, entry]) => [key, reviveCanonical(entry)]),
    );
  }
  return value;
}

/** Open a checked-in IndexedDB dump as a live database at its recorded version. */
async function seedIndexedDbFromDump(factory, name, dump) {
  const database = await openDatabase(factory, name, dump.version, (db, transaction) => {
    for (const storeDump of dump.stores) {
      const store = db.createObjectStore(storeDump.name, { keyPath: storeDump.keyPath });
      for (const index of storeDump.indexes) {
        store.createIndex(index.name, index.keyPath, { unique: index.unique === true });
      }
    }
    for (const storeDump of dump.stores) {
      for (const recordText of storeDump.records) {
        const record = JSON.parse(recordText);
        transaction.objectStore(storeDump.name).put(reviveCanonical(record.value));
      }
    }
  });
  database.close();
}

/**
 * Build the as-shipped v3 SQLite store: open the checked-in v2 bytes at
 * revision 2, run the real migrate(store, 3), insert the catalog document and
 * the persistent fake secret through the real repositories, then dump.
 */
async function buildV3Sqlite(directory, tempDir) {
  const databasePath = path.join(tempDir, 'v3-store.sqlite');
  decodeBase64File(directory, 'v2-store.sqlite.b64', databasePath);
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  try {
    const vaultRow = await driver.get('SELECT envelope FROM vault WHERE vault_id = 1');
    if (typeof vaultRow?.envelope !== 'string') {
      throw new Error('The v2 SQLite fixture vault is missing.');
    }
    await migrate(sqliteSchemaStore(driver), 3);
    const vault = await unlockFixtureVault(vaultRow.envelope);
    const store = createSqliteStore({ driver, vault, encodeAad: encodeRecordAad });
    await populateProviderRecords(store);
  } finally {
    await driver.close();
  }
  return { databasePath, dump: dumpSqlite(databasePath) };
}

/**
 * Build the as-shipped v3 IndexedDB store from the checked-in v2 dump: open it
 * at revision 3 with the real 2 -> 3 upgrade pinned (never drifting when the
 * current revision grows), copy the encrypted provider rows produced by the
 * real v3 SQLite build, then dump canonically.
 */
async function buildV3IndexedDb(directory, tempDir) {
  const dump = JSON.parse(fs.readFileSync(path.join(directory, 'v2-store.idb.json'), 'utf8'));
  const factory = new IDBFactory();
  await seedIndexedDbFromDump(factory, IDB_NAME, dump);
  const migrated = await openDatabase(factory, IDB_NAME, 3, (db, transaction, event) => {
    applyIndexedDbSteps(db, transaction, event.oldVersion, event.newVersion ?? 3);
  });
  migrated.close();
  const v3 = await buildV3Sqlite(directory, tempDir);
  const catalogRows = readTableRows(v3.databasePath, 'provider_catalog');
  const secretRows = readTableRows(v3.databasePath, 'provider_secrets');
  const database = await openDatabase(factory, IDB_NAME, undefined, () => {});
  try {
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(
        ['provider_catalog', 'provider_secrets'],
        'readwrite',
      );
      for (const row of catalogRows) {
        transaction.objectStore('provider_catalog').put(row);
      }
      for (const row of secretRows) {
        transaction.objectStore('provider_secrets').put(row);
      }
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
  return { factory, dump: await dumpIndexedDb(factory, IDB_NAME) };
}

/** Build the revision 4 SQLite store from the checked-in populated v3 bytes. */
async function buildV4Sqlite(directory, tempDir) {
  const databasePath = path.join(tempDir, 'v4-store.sqlite');
  decodeBase64File(directory, 'v3-store.sqlite.b64', databasePath);
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  try {
    await migrate(sqliteSchemaStore(driver), 4);
  } finally {
    await driver.close();
  }
  return { databasePath, dump: dumpSqlite(databasePath) };
}

/** Build the revision 4 IndexedDB store from the checked-in v3 dump. */
async function buildV4IndexedDb(directory) {
  const dump = JSON.parse(fs.readFileSync(path.join(directory, 'v3-store.idb.json'), 'utf8'));
  const factory = new IDBFactory();
  await seedIndexedDbFromDump(factory, IDB_NAME, dump);
  // Pin the target to 4 so the v4 artifact never drifts when the current
  // revision grows; it adds the empty attachment tables/stores.
  const migrated = await openDatabase(factory, IDB_NAME, 4, (db, transaction, event) => {
    applyIndexedDbSteps(db, transaction, event.oldVersion, event.newVersion ?? 4);
  });
  migrated.close();
  return { factory, dump: await dumpIndexedDb(factory, IDB_NAME) };
}

/** Build the revision 5 SQLite store from the checked-in v4 bytes. */
async function buildV5Sqlite(directory, tempDir) {
  const databasePath = path.join(tempDir, 'v5-store.sqlite');
  decodeBase64File(directory, 'v4-store.sqlite.b64', databasePath);
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  try {
    await migrate(sqliteSchemaStore(driver), 5);
  } finally {
    await driver.close();
  }
  return { databasePath, dump: dumpSqlite(databasePath) };
}

/** Build the revision 5 IndexedDB store from the checked-in v4 dump. */
async function buildV5IndexedDb(directory) {
  const dump = JSON.parse(fs.readFileSync(path.join(directory, 'v4-store.idb.json'), 'utf8'));
  const factory = new IDBFactory();
  await seedIndexedDbFromDump(factory, IDB_NAME, dump);
  const migrated = await openDatabase(factory, IDB_NAME, 5, (db, transaction, event) => {
    applyIndexedDbSteps(db, transaction, event.oldVersion, event.newVersion ?? 5);
  });
  migrated.close();
  return { factory, dump: await dumpIndexedDb(factory, IDB_NAME) };
}

// ---------------------------------------------------------------------------
// Fixture files
// ---------------------------------------------------------------------------

function fixtureEntries(directory, logical) {
  const read = (name) => fs.readFileSync(path.join(directory, name));
  const entry = (name, kind, extra = {}) => {
    const bytes = read(name);
    return { path: name, bytes: bytes.length, kind, ...extra };
  };
  return [
    entry('v1-workspace.json', 'json', {
      sha256: sha256(read('v1-workspace.json').toString('utf8')),
    }),
    entry('v1-session.jsonl', 'jsonl', {
      sha256: sha256(read('v1-session.jsonl').toString('utf8')),
    }),
    entry('v1-vault-envelope.json', 'json', {
      sha256: sha256(read('v1-vault-envelope.json').toString('utf8')),
    }),
    entry('v1-store.sqlite.b64', 'sqlite-base64', { logicalSha256: logical.v1 }),
    entry('v2-store.sqlite.b64', 'sqlite-base64', { logicalSha256: logical.v2 }),
    entry('v2-store.idb.json', 'indexeddb-json', { logicalSha256: logical.idb }),
    entry('v3-store.sqlite.b64', 'sqlite-base64', { logicalSha256: logical.v3 }),
    entry('v3-store.idb.json', 'indexeddb-json', { logicalSha256: logical.v3Idb }),
    entry('v4-store.sqlite.b64', 'sqlite-base64', { logicalSha256: logical.v4 }),
    entry('v4-store.idb.json', 'indexeddb-json', { logicalSha256: logical.v4Idb }),
    entry('v5-store.sqlite.b64', 'sqlite-base64', { logicalSha256: logical.v5 }),
    entry('v5-store.idb.json', 'indexeddb-json', { logicalSha256: logical.v5Idb }),
  ];
}

async function writeManifest(directory, logical) {
  const manifest = {
    fixtureSet: 'storage',
    schemaRevision: CURRENT_SUPPORTED_REVISION,
    generator: { node: process.version, sqlite: sqliteVersion() },
    deterministicPort:
      'counter-based SplitMix-style byte stream; generation-only and never used by product code',
    logicalHash:
      'SHA-256 over sorted SQLite table rows or canonical IndexedDB JSON; raw artifact bytes are never compared across environments',
    entries: fixtureEntries(directory, logical),
  };
  fs.writeFileSync(
    path.join(directory, 'manifest.json'),
    await formatJson(JSON.stringify(manifest)),
    'utf8',
  );
}

function decodeBase64File(directory, name, target) {
  const text = fs.readFileSync(path.join(directory, name), 'utf8');
  fs.writeFileSync(target, Buffer.from(text.replaceAll(/\s+/g, ''), 'base64'));
}

// ---------------------------------------------------------------------------
// Generate
// ---------------------------------------------------------------------------

async function generate() {
  const directory = path.join(repoRoot, 'fixtures/storage');
  fs.mkdirSync(directory, { recursive: true });
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-storage-fixtures-'));
  try {
    const v1 = await buildV1Store(tempDir);
    const v1Dump = dumpSqlite(v1.databasePath);
    fs.writeFileSync(
      path.join(directory, 'v1-workspace.json'),
      await formatJson(v1.workspaceJson),
      'utf8',
    );
    fs.writeFileSync(path.join(directory, 'v1-session.jsonl'), v1.sessionJsonl, 'utf8');
    fs.writeFileSync(
      path.join(directory, 'v1-vault-envelope.json'),
      await formatJson(v1.envelope),
      'utf8',
    );
    fs.writeFileSync(
      path.join(directory, 'v1-store.sqlite.b64'),
      `${fs.readFileSync(v1.databasePath).toString('base64')}\n`,
      'utf8',
    );

    const { indexedDbDump } = await migrateToV2(v1.databasePath);
    const v2Dump = dumpSqlite(v1.databasePath);
    fs.writeFileSync(
      path.join(directory, 'v2-store.sqlite.b64'),
      `${fs.readFileSync(v1.databasePath).toString('base64')}\n`,
      'utf8',
    );
    fs.writeFileSync(
      path.join(directory, 'v2-store.idb.json'),
      await formatJson(indexedDbDump),
      'utf8',
    );

    // Revision 3 is built from the v2 artifacts just written, exactly as a
    // later run would read the checked-in copies: real migration, then the
    // real repositories, then the manifest hashes after population.
    const v3 = await buildV3Sqlite(directory, tempDir);
    fs.writeFileSync(
      path.join(directory, 'v3-store.sqlite.b64'),
      `${fs.readFileSync(v3.databasePath).toString('base64')}\n`,
      'utf8',
    );
    const v3Idb = await buildV3IndexedDb(directory, tempDir);
    fs.writeFileSync(
      path.join(directory, 'v3-store.idb.json'),
      await formatJson(v3Idb.dump),
      'utf8',
    );
    const v4 = await buildV4Sqlite(directory, tempDir);
    fs.writeFileSync(
      path.join(directory, 'v4-store.sqlite.b64'),
      `${fs.readFileSync(v4.databasePath).toString('base64')}\n`,
      'utf8',
    );
    const v4Idb = await buildV4IndexedDb(directory);
    fs.writeFileSync(
      path.join(directory, 'v4-store.idb.json'),
      await formatJson(v4Idb.dump),
      'utf8',
    );
    const v5 = await buildV5Sqlite(directory, tempDir);
    fs.writeFileSync(
      path.join(directory, 'v5-store.sqlite.b64'),
      `${fs.readFileSync(v5.databasePath).toString('base64')}\n`,
      'utf8',
    );
    const v5Idb = await buildV5IndexedDb(directory);
    fs.writeFileSync(
      path.join(directory, 'v5-store.idb.json'),
      await formatJson(v5Idb.dump),
      'utf8',
    );
    await writeManifest(directory, {
      v1: sha256(v1Dump),
      v2: sha256(v2Dump),
      idb: sha256(indexedDbDump),
      v3: sha256(v3.dump),
      v3Idb: sha256(v3Idb.dump),
      v4: sha256(v4.dump),
      v4Idb: sha256(v4Idb.dump),
      v5: sha256(v5.dump),
      v5Idb: sha256(v5Idb.dump),
    });
    console.log(`ok    generated storage fixtures in ${path.relative(repoRoot, directory)}`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

function checkFailure(message) {
  console.log(`FAIL  ${message}`);
  process.exitCode = 1;
}

async function check(directory) {
  const manifestPath = path.join(directory, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    checkFailure('manifest.json is unreadable or invalid');
    return;
  }

  const actualBytes = (name) => {
    try {
      return fs.statSync(path.join(directory, name)).size;
    } catch {
      return undefined;
    }
  };
  for (const entry of manifest.entries ?? []) {
    const bytes = actualBytes(entry.path);
    if (bytes === undefined) {
      checkFailure(`${entry.path}: missing`);
    } else if (bytes !== entry.bytes) {
      checkFailure(`${entry.path}: ${bytes} bytes, manifest records ${entry.bytes}`);
    }
  }

  const byPath = new Map((manifest.entries ?? []).map((entry) => [entry.path, entry]));
  if (manifest.schemaRevision !== CURRENT_SUPPORTED_REVISION) {
    checkFailure(
      `manifest.json: schemaRevision ${String(manifest.schemaRevision)} is not ${CURRENT_SUPPORTED_REVISION}`,
    );
  }
  for (const entry of manifest.entries ?? []) {
    if (entry.kind === 'json' || entry.kind === 'jsonl') {
      const text = fs.readFileSync(path.join(directory, entry.path), 'utf8');
      if (sha256(text) !== entry.sha256) {
        checkFailure(`${entry.path}: content hash changed`);
      }
    }
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-storage-fixtures-check-'));
  try {
    const v1Path = path.join(tempDir, 'v1-store.sqlite');
    decodeBase64File(directory, 'v1-store.sqlite.b64', v1Path);
    const v1Dump = dumpSqlite(v1Path);
    if (byPath.get('v1-store.sqlite.b64')?.logicalSha256 !== sha256(v1Dump)) {
      checkFailure('v1-store.sqlite.b64: logical dump changed');
    }

    const { indexedDbDump } = await migrateToV2(v1Path);
    const v2Dump = dumpSqlite(v1Path);
    if (byPath.get('v2-store.sqlite.b64')?.logicalSha256 !== sha256(v2Dump)) {
      checkFailure('v2-store.sqlite.b64: migrated logical dump changed');
    }
    if (byPath.get('v2-store.idb.json')?.logicalSha256 !== sha256(indexedDbDump)) {
      checkFailure('v2-store.idb.json: migrated logical dump changed');
    }

    // The checked-in v2 raw artifact is verified logically too: a SQLite
    // header difference (library version) must not fail, a row change must.
    const v2Path = path.join(tempDir, 'v2-store.sqlite');
    decodeBase64File(directory, 'v2-store.sqlite.b64', v2Path);
    if (byPath.get('v2-store.sqlite.b64')?.logicalSha256 !== sha256(dumpSqlite(v2Path))) {
      checkFailure('v2-store.sqlite.b64: checked-in artifact logical dump changed');
    }

    const idbPath = path.join(directory, 'v2-store.idb.json');
    const idbFile = JSON.parse(fs.readFileSync(idbPath, 'utf8'));
    if (byPath.get('v2-store.idb.json')?.logicalSha256 !== sha256(canonical(idbFile))) {
      checkFailure('v2-store.idb.json: checked-in artifact logical dump changed');
    }

    // v3: rebuild from the checked-in v2 artifacts with the real migration and
    // repositories, then verify both checked-in v3 artifacts logically too.
    try {
      const v3 = await buildV3Sqlite(directory, tempDir);
      if (byPath.get('v3-store.sqlite.b64')?.logicalSha256 !== sha256(v3.dump)) {
        checkFailure('v3-store.sqlite.b64: populated logical dump changed');
      }
      const v3Idb = await buildV3IndexedDb(directory, tempDir);
      if (byPath.get('v3-store.idb.json')?.logicalSha256 !== sha256(v3Idb.dump)) {
        checkFailure('v3-store.idb.json: populated logical dump changed');
      }
    } catch (error) {
      checkFailure(`v3: the checked-in v2 artifact was refused (${error.name}: ${error.message})`);
    }

    const v3Path = path.join(tempDir, 'v3-check.sqlite');
    decodeBase64File(directory, 'v3-store.sqlite.b64', v3Path);
    if (byPath.get('v3-store.sqlite.b64')?.logicalSha256 !== sha256(dumpSqlite(v3Path))) {
      checkFailure('v3-store.sqlite.b64: checked-in artifact logical dump changed');
    }
    const v3IdbFile = JSON.parse(
      fs.readFileSync(path.join(directory, 'v3-store.idb.json'), 'utf8'),
    );
    if (byPath.get('v3-store.idb.json')?.logicalSha256 !== sha256(canonical(v3IdbFile))) {
      checkFailure('v3-store.idb.json: checked-in artifact logical dump changed');
    }

    // v4: rebuild from the checked-in v3 artifacts with the real 3 -> 4
    // migration (attachment tables/stores) and verify both artifacts too.
    try {
      const v4 = await buildV4Sqlite(directory, tempDir);
      if (byPath.get('v4-store.sqlite.b64')?.logicalSha256 !== sha256(v4.dump)) {
        checkFailure('v4-store.sqlite.b64: migrated logical dump changed');
      }
      const v4Idb = await buildV4IndexedDb(directory);
      if (byPath.get('v4-store.idb.json')?.logicalSha256 !== sha256(v4Idb.dump)) {
        checkFailure('v4-store.idb.json: migrated logical dump changed');
      }
    } catch (error) {
      checkFailure(`v4: the checked-in v3 artifact was refused (${error.name}: ${error.message})`);
    }
    const v4Path = path.join(tempDir, 'v4-check.sqlite');
    decodeBase64File(directory, 'v4-store.sqlite.b64', v4Path);
    if (byPath.get('v4-store.sqlite.b64')?.logicalSha256 !== sha256(dumpSqlite(v4Path))) {
      checkFailure('v4-store.sqlite.b64: checked-in artifact logical dump changed');
    }
    const v4IdbFile = JSON.parse(
      fs.readFileSync(path.join(directory, 'v4-store.idb.json'), 'utf8'),
    );
    if (byPath.get('v4-store.idb.json')?.logicalSha256 !== sha256(canonical(v4IdbFile))) {
      checkFailure('v4-store.idb.json: checked-in artifact logical dump changed');
    }

    // v5: rebuild from the checked-in v4 artifacts with the real 4 -> 5
    // migration (search-audit table/store) and verify both artifacts too.
    try {
      const v5 = await buildV5Sqlite(directory, tempDir);
      if (byPath.get('v5-store.sqlite.b64')?.logicalSha256 !== sha256(v5.dump)) {
        checkFailure('v5-store.sqlite.b64: migrated logical dump changed');
      }
      const v5Idb = await buildV5IndexedDb(directory);
      if (byPath.get('v5-store.idb.json')?.logicalSha256 !== sha256(v5Idb.dump)) {
        checkFailure('v5-store.idb.json: migrated logical dump changed');
      }
    } catch (error) {
      checkFailure(`v5: the checked-in v4 artifact was refused (${error.name}: ${error.message})`);
    }
    const v5Path = path.join(tempDir, 'v5-check.sqlite');
    decodeBase64File(directory, 'v5-store.sqlite.b64', v5Path);
    if (byPath.get('v5-store.sqlite.b64')?.logicalSha256 !== sha256(dumpSqlite(v5Path))) {
      checkFailure('v5-store.sqlite.b64: checked-in artifact logical dump changed');
    }
    const v5IdbFile = JSON.parse(
      fs.readFileSync(path.join(directory, 'v5-store.idb.json'), 'utf8'),
    );
    if (byPath.get('v5-store.idb.json')?.logicalSha256 !== sha256(canonical(v5IdbFile))) {
      checkFailure('v5-store.idb.json: checked-in artifact logical dump changed');
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (process.exitCode !== 1) {
    console.log(
      `ok    ${path.relative(repoRoot, directory)} matches the manifest (${manifest.entries.length} entries)`,
    );
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function parseArguments(argv) {
  let target = path.join(repoRoot, 'fixtures/storage');
  let mode = 'generate';
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--check') {
      mode = 'check';
    } else if (argument === '--target') {
      const value = argv[index + 1];
      if (!value) throw new Error('--target requires a value');
      target = path.resolve(value);
      index += 1;
    } else if (argument.startsWith('--target=')) {
      target = path.resolve(argument.slice('--target='.length));
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return { mode, target };
}

const { mode, target } = parseArguments(process.argv.slice(2));
if (mode === 'check') {
  await check(target);
} else {
  await generate();
}

if (process.exitCode === 1) {
  console.log('\nStorage fixture check failed.');
}
