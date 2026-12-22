#!/usr/bin/env node
/**
 * Deterministic 500-session corpus generator and checker.
 *
 * This tooling is the only place the F1 corpus is produced. It is
 * generation-only: the seeded random port below exists so that vault salts,
 * data keys, AES-GCM nonces and ids are reproducible byte for byte, and it is
 * never exported to product code. The product always injects a platform
 * entropy source; nothing in `packages/` imports this module.
 *
 * What it does
 * ------------
 * 1. Builds a real SQLite store at the current schema revision in a target
 *    directory (default `artifacts/corpus`, which stays git-ignored).
 * 2. Creates 10 synthetic workspaces with 50 Pi JSONL sessions each (500
 *    total), using deterministic ids and timestamps. Every workspace document
 *    and session payload is encrypted through the real vault with a fixed,
 *    public fake passphrase, so the database contains only ciphertext.
 * 3. Writes the plaintext synthetic session payloads under `sessions/**` and
 *    records `tooling/corpus/manifest.json`: the seed, counts, page size,
 *    per-artifact bytes, the canonical logical SHA-256 of `corpus.sqlite`
 *    (sorted table rows, never raw file bytes, whose header embeds the SQLite
 *    library version), the SHA-256 of the JSONL session files and the
 *    generating Node/SQLite versions.
 *
 * `--check` regenerates the corpus in a temp directory and compares it with
 * the checked-in manifest logically: the SQLite header (and therefore the
 * Node/SQLite version that wrote it) is never compared, while a changed row,
 * session file or count fails. `--self-test` proves those two controls:
 * patching only the SQLite header version still matches, changing one row does
 * not.
 *
 * The public fake passphrase is a code constant documented as non-secret. It
 * is never written into an artifact or the manifest.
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

// ---------------------------------------------------------------------------
// Paths and imports
// ---------------------------------------------------------------------------

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, '../..');
const defaultTarget = path.join(repoRoot, 'artifacts/corpus');
const manifestPath = path.join(here, 'manifest.json');
const storageDist = path.join(repoRoot, 'packages/storage/dist');
const coreDist = path.join(repoRoot, 'packages/core/dist');

const importDist = (packageDir, entry) => import(pathToFileURL(path.join(packageDir, entry)).href);

const { createVault } = await importDist(storageDist, 'index.js');
const { createNodeSqliteDriver } = await importDist(storageDist, 'node.js');
const { AAD_DOMAIN, encodeAad, createWebCryptoCryptoPort, createWebCryptoKdfPort } =
  await importDist(storageDist, 'web.js');
const { migrate, CURRENT_SUPPORTED_REVISION } = await importDist(storageDist, 'schema.js');
const { createSqliteStore } = await importDist(storageDist, 'store/sqlite-store.js');
const { appendMessage, createSessionPayload, encodeSessionPayload, parseWorkspaceDocument } =
  await importDist(coreDist, 'index.js');

const rootRequire = createRequire(path.join(repoRoot, 'package.json'));
const prettierModule = await import(pathToFileURL(rootRequire.resolve('prettier')).href);
const prettier = prettierModule.default ?? prettierModule;

// ---------------------------------------------------------------------------
// Corpus constants (all synthetic)
// ---------------------------------------------------------------------------

/** The single seed every deterministic value derives from. */
const SEED = 'pi-mobile-f1-corpus-v1';

const WORKSPACE_COUNT = 10;
const SESSIONS_PER_WORKSPACE = 50;
const SESSION_COUNT = WORKSPACE_COUNT * SESSIONS_PER_WORKSPACE;

/** The page size the corpus is shaped for (step 22 uses it for paging). */
const PAGE_SIZE = 50;

/**
 * Public fake passphrase. It is a documented non-secret code constant: the
 * corpus contains no real credential and this string is never written into an
 * artifact or the manifest (only the derived envelope is).
 */
const CORPUS_PASSPHRASE = 'corpus-passphrase-public-not-secret';

/** First deterministic timestamp; every other timestamp is derived from it. */
const BASE_TIME_MS = Date.parse('2026-02-01T00:00:00.000Z');
const SESSION_TIME_STEP_MS = 60 * 60 * 1000;
const MESSAGE_TIME_STEP_MS = 30 * 1000;

// ---------------------------------------------------------------------------
// Deterministic sources (generation-only)
// ---------------------------------------------------------------------------

const MASK_64 = (1n << 64n) - 1n;

function seedState(seed) {
  return createHash('sha256').update(seed, 'utf8').digest().readBigUInt64BE(0);
}

/**
 * Seeded SplitMix64-style byte stream.
 *
 * The state advances once per byte and never repeats, so the vault's nonce
 * tracker never sees a collision. This is a deterministic fixture generator,
 * not cryptography, and it is never used by product code.
 */
class SeededRandomSource {
  #state;

  constructor(seed) {
    this.#state = seedState(seed);
  }

  randomBytes(length) {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new RangeError('The random byte length must be a non-negative integer.');
    }
    const bytes = new Uint8Array(length);
    for (let index = 0; index < length; index += 1) {
      this.#state = (this.#state + 0x9e3779b97f4a7c15n) & MASK_64;
      let value = this.#state;
      value = ((value ^ (value >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK_64;
      value = ((value ^ (value >> 27n)) * 0x94d049bb133111ebn) & MASK_64;
      value ^= value >> 31n;
      bytes[index] = Number(value & 0xffn);
    }
    return bytes;
  }
}

/** A deterministic UUID-shaped id derived from the seed and a purpose key. */
function deterministicUuid(...parts) {
  const digest = createHash('sha256')
    .update([SEED, ...parts].join('/'), 'utf8')
    .digest();
  const bytes = Uint8Array.from(digest.subarray(0, 16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const text = Buffer.from(bytes).toString('hex');
  return `${text.slice(0, 8)}-${text.slice(8, 12)}-${text.slice(12, 16)}-${text.slice(
    16,
    20,
  )}-${text.slice(20)}`;
}

function pad(value, width) {
  return String(value).padStart(width, '0');
}

function timestampAt(index, offsetMs = 0) {
  return new Date(BASE_TIME_MS + index * SESSION_TIME_STEP_MS + offsetMs).toISOString();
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
 * This is the logical form hashed for SQLite artifacts. It is independent of
 * the SQLite file header, page layout and library version.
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

/** A real schema store over the Node driver, so the corpus uses the real migration. */
function schemaStoreFor(driver) {
  return {
    transaction: (callback) =>
      driver.transaction((transaction) =>
        callback({
          readMeta: async (key) => {
            // A fresh database has no meta table yet: that is "fresh", not an error.
            const table = await transaction.get(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            );
            if (table === undefined) {
              return undefined;
            }
            return (await transaction.get('SELECT value FROM meta WHERE key = ?', [key]))?.value;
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

// ---------------------------------------------------------------------------
// Corpus construction
// ---------------------------------------------------------------------------

function createVaultPorts() {
  const random = new SeededRandomSource(`${SEED}/vault`);
  const persistence = {
    envelope: undefined,
    version: undefined,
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
  return { vault, persistence };
}

function parseWorkspace(input) {
  const result = parseWorkspaceDocument(input);
  if (!result.ok) {
    throw new Error(`The corpus workspace document is invalid: ${canonical(result.error)}`);
  }
  return result.value;
}

function encodeSession(document) {
  const result = encodeSessionPayload(document);
  if (!result.ok) {
    throw new Error(`The corpus session payload is invalid: ${canonical(result.error)}`);
  }
  return result.value;
}

/** Synthetic, obviously fake message text; never derived from user content. */
function syntheticMessages(workspaceIndex, sessionIndex) {
  const pairCount = 1 + ((workspaceIndex + sessionIndex) % 2);
  const messages = [];
  for (let pair = 0; pair < pairCount; pair += 1) {
    const turn = pair + 1;
    messages.push({
      role: 'user',
      text: `Synthetic question ${turn} for workspace ${workspaceIndex + 1}, session ${
        sessionIndex + 1
      }: list placeholder item ${turn}.`,
    });
    messages.push({
      role: 'assistant',
      text: `Synthetic answer ${turn}: placeholder item ${turn} is generated corpus text and contains no user data.`,
    });
  }
  return messages;
}

/**
 * Build the corpus under `targetDir` and return its logical manifest.
 *
 * The SQLite file, the vault envelope and the JSONL session files are all
 * produced here; only `generate()` writes the checked-in manifest.
 */
async function buildCorpus(targetDir) {
  const sessionsDir = path.join(targetDir, 'sessions');
  fs.rmSync(targetDir, { recursive: true, force: true });
  fs.mkdirSync(sessionsDir, { recursive: true });

  const databasePath = path.join(targetDir, 'corpus.sqlite');
  const driver = createNodeSqliteDriver(databasePath);
  await driver.open();
  const sessionFiles = [];
  try {
    await migrate(schemaStoreFor(driver), CURRENT_SUPPORTED_REVISION);

    const { vault, persistence } = createVaultPorts();
    await vault.create(
      { keySource: 'passphrase', passphrase: CORPUS_PASSPHRASE },
      CORPUS_PASSPHRASE,
    );
    const store = createSqliteStore({
      driver,
      vault,
      encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
    });

    for (let workspaceIndex = 0; workspaceIndex < WORKSPACE_COUNT; workspaceIndex += 1) {
      const workspaceId = deterministicUuid('workspace', workspaceIndex);
      const workspace = parseWorkspace({
        schemaVersion: 1,
        workspace_id: workspaceId,
        name: `Corpus workspace ${pad(workspaceIndex + 1, 2)}`,
        source: {
          kind: 'manual',
          location: `pi-mobile://corpus/workspace-${pad(workspaceIndex + 1, 2)}`,
        },
        memoryScope: 'workspace',
      });
      await store.create(workspace);

      const workspaceSessionsDir = path.join(sessionsDir, `w${pad(workspaceIndex + 1, 2)}`);
      fs.mkdirSync(workspaceSessionsDir, { recursive: true });

      for (let sessionIndex = 0; sessionIndex < SESSIONS_PER_WORKSPACE; sessionIndex += 1) {
        const index = workspaceIndex * SESSIONS_PER_WORKSPACE + sessionIndex;
        const sessionId = deterministicUuid('session', workspaceIndex, sessionIndex);
        const createdAt = timestampAt(index);
        let payload = createSessionPayload({ sessionId, workspaceId, createdAt });
        for (const [messageIndex, message] of syntheticMessages(
          workspaceIndex,
          sessionIndex,
        ).entries()) {
          payload = appendMessage(payload, {
            ...message,
            now: timestampAt(index, (messageIndex + 1) * MESSAGE_TIME_STEP_MS),
          });
        }
        const payloadText = encodeSession(payload);
        const updatedAt = timestampAt(
          index,
          (syntheticMessages(workspaceIndex, sessionIndex).length + 1) * MESSAGE_TIME_STEP_MS,
        );
        await store.createSession({
          workspaceId,
          sessionId,
          payload: payloadText,
          now: updatedAt,
        });

        const relativePath = `sessions/w${pad(workspaceIndex + 1, 2)}/s${pad(
          sessionIndex + 1,
          3,
        )}.jsonl`;
        fs.writeFileSync(path.join(targetDir, relativePath), payloadText, 'utf8');
        sessionFiles.push({
          path: relativePath,
          bytes: Buffer.byteLength(payloadText, 'utf8'),
          sha256: sha256(payloadText),
        });
      }
    }

    await driver.run('INSERT INTO vault(vault_id, envelope, version) VALUES(?, ?, ?)', [
      1,
      persistence.envelope,
      1,
    ]);
  } finally {
    await driver.close();
  }

  sessionFiles.sort((left, right) => left.path.localeCompare(right.path));
  const databaseBytes = fs.statSync(databasePath).size;
  const logicalSha256 = sha256(dumpSqlite(databasePath));
  const sessionBytes = sessionFiles.reduce((total, file) => total + file.bytes, 0);
  const sessionDigest = sha256(
    sessionFiles.map((file) => `${file.path}\0${file.sha256}\n`).join(''),
  );

  return {
    corpus: 'f1-500-sessions',
    seed: SEED,
    counts: {
      workspaces: WORKSPACE_COUNT,
      sessionsPerWorkspace: SESSIONS_PER_WORKSPACE,
      sessions: SESSION_COUNT,
    },
    pageSize: PAGE_SIZE,
    generator: { node: process.version, sqlite: sqliteVersion() },
    deterministicPort:
      'seeded SplitMix64-style byte stream; generation-only and never used by product code',
    logicalHash:
      'SHA-256 over sorted SQLite table rows; raw artifact bytes and the SQLite header are never compared',
    artifacts: {
      'corpus.sqlite': { bytes: databaseBytes, logicalSha256 },
      sessions: { files: sessionFiles.length, bytes: sessionBytes, sha256: sessionDigest },
    },
    sessionFiles,
  };
}

// ---------------------------------------------------------------------------
// Generate
// ---------------------------------------------------------------------------

async function generate() {
  const manifest = await buildCorpus(defaultTarget);
  fs.writeFileSync(manifestPath, await formatJson(JSON.stringify(manifest)), 'utf8');
  console.log(
    `ok    generated ${manifest.counts.sessions} sessions in ${manifest.counts.workspaces} workspaces at ${path.relative(
      repoRoot,
      defaultTarget,
    )}`,
  );
  console.log(`ok    wrote ${path.relative(repoRoot, manifestPath)}`);
}

// ---------------------------------------------------------------------------
// Check
// ---------------------------------------------------------------------------

function checkFailure(message) {
  console.log(`FAIL  ${message}`);
  process.exitCode = 1;
}

function compareValue(label, recorded, actual) {
  if (canonical(recorded) !== canonical(actual)) {
    checkFailure(
      `${label}: manifest records ${canonical(recorded)}, generated ${canonical(actual)}`,
    );
  }
}

async function check() {
  let recorded;
  try {
    recorded = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
  } catch {
    checkFailure('manifest.json is unreadable or invalid');
    return;
  }

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-corpus-check-'));
  try {
    const generated = await buildCorpus(tempDir);

    compareValue('seed', recorded.seed, generated.seed);
    compareValue('counts', recorded.counts, generated.counts);
    compareValue('pageSize', recorded.pageSize, generated.pageSize);
    compareValue(
      'corpus.sqlite logicalSha256',
      recorded.artifacts?.['corpus.sqlite']?.logicalSha256,
      generated.artifacts['corpus.sqlite'].logicalSha256,
    );
    compareValue('sessions aggregate', recorded.artifacts?.sessions, generated.artifacts.sessions);
    compareValue('sessionFiles', recorded.sessionFiles, generated.sessionFiles);

    // The generator versions are recorded but deliberately not compared: a
    // different Node or SQLite version changes only the header and is not a
    // logical corpus change.
    if (
      recorded.generator?.sqlite !== generated.generator.sqlite ||
      recorded.generator?.node !== generated.generator.node
    ) {
      console.log(
        `note  generator differs (manifest ${recorded.generator?.node}/${
          recorded.generator?.sqlite
        }, runtime ${generated.generator.node}/${generated.generator.sqlite}); header-only, ignored`,
      );
    }

    if (
      generated.counts.workspaces !== WORKSPACE_COUNT ||
      generated.counts.sessions !== SESSION_COUNT
    ) {
      checkFailure(`counts must be exactly ${WORKSPACE_COUNT}/${SESSION_COUNT}`);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  if (process.exitCode !== 1) {
    console.log(
      `ok    corpus matches the manifest (${WORKSPACE_COUNT} workspaces, ${SESSION_COUNT} sessions)`,
    );
  }
}

// ---------------------------------------------------------------------------
// Self-test: header-only change passes, content change fails
// ---------------------------------------------------------------------------

async function selfTest() {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pi-corpus-self-test-'));
  try {
    await buildCorpus(path.join(tempDir, 'corpus'));
    const databasePath = path.join(tempDir, 'corpus/corpus.sqlite');
    const baseline = sha256(dumpSqlite(databasePath));

    // Header-only change: patch the SQLite library version fields (header
    // offsets 92 and 96) exactly as a different SQLite build would write them.
    const headerPath = path.join(tempDir, 'header.sqlite');
    const headerBytes = fs.readFileSync(databasePath);
    headerBytes.writeUInt32BE(3_999_999, 92);
    headerBytes.writeUInt32BE(3_999_999, 96);
    fs.writeFileSync(headerPath, headerBytes);
    if (sha256(dumpSqlite(headerPath)) !== baseline) {
      throw new Error('a header-only SQLite version change must not change the logical hash');
    }

    // Content change: one row differs, so the logical hash must differ.
    const contentPath = path.join(tempDir, 'content.sqlite');
    fs.copyFileSync(databasePath, contentPath);
    const db = new DatabaseSync(contentPath);
    try {
      db.prepare('UPDATE sessions SET revision = revision + 1 WHERE rowid = 1').run();
    } finally {
      db.close();
    }
    if (sha256(dumpSqlite(contentPath)) === baseline) {
      throw new Error('a row content change must change the logical hash');
    }

    console.log('ok    self-test: header-only version change matches, content change differs');
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

function parseArguments(argv) {
  let mode = 'generate';
  for (const argument of argv) {
    if (argument === '--check') {
      mode = 'check';
    } else if (argument === '--self-test') {
      mode = 'self-test';
    } else {
      throw new Error(`unknown argument: ${argument}`);
    }
  }
  return mode;
}

const mode = parseArguments(process.argv.slice(2));
if (mode === 'check') {
  await check();
} else if (mode === 'self-test') {
  await selfTest();
} else {
  await generate();
}

if (process.exitCode === 1) {
  console.log('\nCorpus check failed.');
}
