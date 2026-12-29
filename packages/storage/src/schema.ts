/**
 * Storage database schema, revisions and the fail-closed migration registry.
 *
 * This module is neutral: it describes the logical schema once, as ordered
 * revision steps, and knows nothing about SQLite or IndexedDB. Each step
 * carries both representations of the same logical change:
 *
 * - `sql` for relational adapters (SQLite), executed statement by statement.
 * - `objectStores` / `indexes` for document adapters (IndexedDB), applied in
 *   `onupgradeneeded` because IndexedDB changes structure only on a version
 *   change, never inside an ordinary transaction.
 *
 * The revision is stored in `meta.schema_revision`. A database with no such row
 * is **fresh**, never a "version 0" database: it is initialized at
 * `CURRENT_SUPPORTED_REVISION` by running steps `1..CURRENT` in one transaction.
 * A newer database, a downgrade request or a present-but-invalid revision is
 * refused. Nothing is ever downgraded or guessed at.
 */
import { UnsupportedSchemaVersion } from './errors.js';

/** `meta` key holding the storage database revision. */
export const SCHEMA_REVISION_KEY = 'schema_revision' as const;

/** The newest storage revision this build can open and migrate to. */
export const CURRENT_SUPPORTED_REVISION = 5 as const;

export interface IndexSpec {
  readonly name: string;
  readonly keyPath: string | readonly string[];
  readonly unique?: boolean;
}

export interface ObjectStoreSpec {
  readonly name: string;
  readonly keyPath: string | readonly string[] | null;
  readonly indexes?: readonly IndexSpec[];
}

export interface IndexCreation {
  readonly store: string;
  readonly index: IndexSpec;
}

/** One ordered revision step, expressed for both adapter families. */
export interface SchemaStep {
  readonly revision: number;
  readonly sql: readonly string[];
  readonly objectStores: readonly ObjectStoreSpec[];
  readonly indexes: readonly IndexCreation[];
}

/**
 * Ordered revision steps. Revision 1 creates the baseline tables/stores,
 * revision 2 adds the reserved memory table/store plus the workspace indexes,
 * revision 3 adds the encrypted provider catalog and provider-secret stores,
 * revision 4 adds the encrypted attachment manifest, metadata and blob
 * stores, and revision 5 adds the append-only encrypted search-audit store.
 * No step stores a plaintext title, archive flag or timestamp: session
 * metadata lives inside the encrypted workspace document. Revision 3 likewise
 * stores no plaintext endpoint, model, consent flag or secret value: only the
 * opaque `scope`/`secret_ref` keys and ciphertext envelope columns exist.
 * Revision 4 stores only opaque workspace/session/attachment IDs plus the
 * fixed `original`/`thumbnail` variant token and ciphertext envelopes: no
 * filename, MIME type, dimension, lifecycle state or bytes are plaintext.
 * Revision 5 stores only opaque workspace/session/turn references plus
 * ciphertext envelopes: no query, provider text, page content or timestamp is
 * plaintext.
 */
export const SCHEMA_STEPS: readonly SchemaStep[] = [
  {
    revision: 1,
    sql: [
      'CREATE TABLE meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);',
      [
        'CREATE TABLE workspaces(',
        '  workspace_id TEXT PRIMARY KEY,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL',
        ');',
      ].join('\n'),
      [
        'CREATE TABLE sessions(',
        '  workspace_id TEXT NOT NULL,',
        '  session_id TEXT NOT NULL,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  PRIMARY KEY(workspace_id, session_id),',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      [
        'CREATE TABLE vault(',
        '  vault_id INTEGER PRIMARY KEY CHECK(vault_id = 1),',
        '  envelope TEXT NOT NULL,',
        '  version INTEGER NOT NULL',
        ');',
      ].join('\n'),
    ],
    objectStores: [
      { name: 'meta', keyPath: 'key' },
      { name: 'workspaces', keyPath: 'workspace_id' },
      { name: 'sessions', keyPath: ['workspace_id', 'session_id'] },
      { name: 'vault', keyPath: 'vault_id' },
    ],
    indexes: [],
  },
  {
    revision: 2,
    sql: [
      [
        'CREATE TABLE memory(',
        '  memory_id TEXT PRIMARY KEY,',
        '  workspace_id TEXT NOT NULL,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      'CREATE INDEX sessions_workspace_idx ON sessions(workspace_id);',
      'CREATE INDEX memory_workspace_idx ON memory(workspace_id);',
    ],
    objectStores: [{ name: 'memory', keyPath: 'memory_id' }],
    indexes: [
      { store: 'sessions', index: { name: 'workspace_id', keyPath: 'workspace_id' } },
      { store: 'memory', index: { name: 'workspace_id', keyPath: 'workspace_id' } },
    ],
  },
  // Director storage-v3 decision: provider configuration and secret rows are
  // encrypted. Only opaque scope/secret_ref keys plus nonce/ciphertext/tag and
  // the per-row optimistic-concurrency revision are stored, never plaintext.
  {
    revision: 3,
    sql: [
      [
        'CREATE TABLE provider_catalog(',
        "  scope TEXT PRIMARY KEY CHECK(scope = 'global'),",
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL',
        ');',
      ].join('\n'),
      [
        'CREATE TABLE provider_secrets(',
        '  secret_ref TEXT PRIMARY KEY,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL',
        ');',
      ].join('\n'),
    ],
    objectStores: [
      { name: 'provider_catalog', keyPath: 'scope' },
      { name: 'provider_secrets', keyPath: 'secret_ref' },
    ],
    indexes: [],
  },
  {
    revision: 4,
    sql: [
      [
        'CREATE TABLE attachment_manifests(',
        '  workspace_id TEXT NOT NULL,',
        '  session_id TEXT NOT NULL,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  PRIMARY KEY(workspace_id, session_id),',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      [
        'CREATE TABLE attachment_records(',
        '  workspace_id TEXT NOT NULL,',
        '  session_id TEXT NOT NULL,',
        '  attachment_id TEXT NOT NULL,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  PRIMARY KEY(workspace_id, session_id, attachment_id),',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      [
        'CREATE TABLE attachment_blobs(',
        '  workspace_id TEXT NOT NULL,',
        '  session_id TEXT NOT NULL,',
        '  attachment_id TEXT NOT NULL,',
        "  variant TEXT NOT NULL CHECK(variant IN ('original', 'thumbnail')),",
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  PRIMARY KEY(workspace_id, session_id, attachment_id, variant),',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      'CREATE INDEX attachment_manifests_workspace_idx ON attachment_manifests(workspace_id);',
      'CREATE INDEX attachment_records_workspace_idx ON attachment_records(workspace_id);',
      'CREATE INDEX attachment_records_session_idx ON attachment_records(workspace_id, session_id);',
      'CREATE INDEX attachment_blobs_workspace_idx ON attachment_blobs(workspace_id);',
      'CREATE INDEX attachment_blobs_session_idx ON attachment_blobs(workspace_id, session_id);',
    ],
    objectStores: [
      {
        name: 'attachment_manifests',
        keyPath: ['workspace_id', 'session_id'],
        indexes: [{ name: 'workspace_id', keyPath: 'workspace_id' }],
      },
      {
        name: 'attachment_records',
        keyPath: ['workspace_id', 'session_id', 'attachment_id'],
        indexes: [
          { name: 'workspace_id', keyPath: 'workspace_id' },
          { name: 'session', keyPath: ['workspace_id', 'session_id'] },
        ],
      },
      {
        name: 'attachment_blobs',
        keyPath: ['workspace_id', 'session_id', 'attachment_id', 'variant'],
        indexes: [
          { name: 'workspace_id', keyPath: 'workspace_id' },
          { name: 'session', keyPath: ['workspace_id', 'session_id'] },
        ],
      },
    ],
    indexes: [],
  },
  {
    revision: 5,
    sql: [
      [
        'CREATE TABLE search_audits(',
        '  workspace_id TEXT NOT NULL,',
        '  session_id TEXT NOT NULL,',
        '  turn_ref TEXT NOT NULL,',
        '  nonce BLOB NOT NULL,',
        '  ciphertext BLOB NOT NULL,',
        '  tag BLOB NOT NULL,',
        '  revision INTEGER NOT NULL,',
        '  PRIMARY KEY(workspace_id, session_id, turn_ref),',
        '  FOREIGN KEY(workspace_id) REFERENCES workspaces(workspace_id) ON DELETE CASCADE',
        ');',
      ].join('\n'),
      'CREATE INDEX search_audits_workspace_idx ON search_audits(workspace_id);',
      'CREATE INDEX search_audits_session_idx ON search_audits(workspace_id, session_id);',
    ],
    objectStores: [
      {
        name: 'search_audits',
        keyPath: ['workspace_id', 'session_id', 'turn_ref'],
        indexes: [
          { name: 'workspace_id', keyPath: 'workspace_id' },
          { name: 'session', keyPath: ['workspace_id', 'session_id'] },
        ],
      },
    ],
    indexes: [],
  },
];

/**
 * A transaction handle a schema adapter exposes to the registry.
 *
 * `applyStep` receives the whole logical step: a relational adapter executes
 * `step.sql`, a document adapter creates `step.objectStores`/`step.indexes`.
 * `readMeta` returns `undefined` when the meta store/table or the key does not
 * exist yet (a fresh database).
 */
export interface SchemaTransaction {
  readMeta(key: string): Promise<string | undefined>;
  writeMeta(key: string, value: string): Promise<void>;
  applyStep(step: SchemaStep): Promise<void>;
}

/** An exclusive transaction runner. The callback commits or rolls back whole. */
export interface SchemaStore {
  transaction<Result>(fn: (tx: SchemaTransaction) => Promise<Result>): Promise<Result>;
}

/** The step for one revision, or `undefined` when no such revision exists. */
export function schemaStep(revision: number): SchemaStep | undefined {
  return SCHEMA_STEPS.find((step) => step.revision === revision);
}

/**
 * Ordered steps strictly after `from` and up to `to`.
 *
 * `from = 0` is IndexedDB's "no database yet" marker for a fresh upgrade; it is
 * not a stored revision and never a v0 schema. Refuses a target newer than this
 * build (`UnsupportedSchemaVersion`) and a downgrade when `to < from`.
 */
export function stepsBetween(from: number, to: number): readonly SchemaStep[] {
  if (!Number.isInteger(from) || from < 0) {
    throw new UnsupportedSchemaVersion(undefined, CURRENT_SUPPORTED_REVISION);
  }
  if (!Number.isInteger(to) || to < 1 || to > CURRENT_SUPPORTED_REVISION) {
    throw new UnsupportedSchemaVersion(to, CURRENT_SUPPORTED_REVISION);
  }
  if (to < from) {
    throw new UnsupportedSchemaVersion(from, to);
  }
  return SCHEMA_STEPS.filter((step) => step.revision > from && step.revision <= to);
}

/**
 * Parse the raw `meta.schema_revision` value.
 *
 * `undefined` means fresh. A present value must be the canonical decimal form
 * of a positive safe integer: `0`, a negative number, a fraction, whitespace or
 * any other text is corrupt and refused with `UnsupportedSchemaVersion` rather
 * than coerced.
 */
export function parseStoredRevision(raw: string | undefined): number | null {
  if (raw === undefined) {
    return null;
  }
  if (!/^(?:[1-9]\d*)$/.test(raw)) {
    throw new UnsupportedSchemaVersion(undefined, CURRENT_SUPPORTED_REVISION);
  }
  const revision = Number(raw);
  if (!Number.isSafeInteger(revision)) {
    throw new UnsupportedSchemaVersion(undefined, CURRENT_SUPPORTED_REVISION);
  }
  return revision;
}

/** Refuse a stored revision this build cannot represent or is older than. */
export function assertSupportedRevision(revision: number): void {
  if (!Number.isInteger(revision) || revision < 1) {
    throw new UnsupportedSchemaVersion(undefined, CURRENT_SUPPORTED_REVISION);
  }
  if (revision > CURRENT_SUPPORTED_REVISION) {
    throw new UnsupportedSchemaVersion(revision, CURRENT_SUPPORTED_REVISION);
  }
}

/** Read and validate the stored revision inside a transaction. */
export async function readStoredRevision(tx: SchemaTransaction): Promise<number | null> {
  return parseStoredRevision(await tx.readMeta(SCHEMA_REVISION_KEY));
}

/**
 * Migrate an existing database to `to`.
 *
 * A fresh database (no revision row) is always initialized at
 * `CURRENT_SUPPORTED_REVISION` in one transaction, so there is no migration
 * "from 0"; `to` only applies to an existing database. For an existing
 * database every step `from + 1 .. to` runs in its own exclusive transaction
 * and records its revision in that same transaction. A downgrade, a newer
 * stored revision or an invalid stored revision is refused before any step
 * runs. Returns the resulting revision.
 */
export async function migrate(store: SchemaStore, to: number): Promise<number> {
  if (!Number.isInteger(to) || to < 1 || to > CURRENT_SUPPORTED_REVISION) {
    throw new UnsupportedSchemaVersion(to, CURRENT_SUPPORTED_REVISION);
  }

  const from = await store.transaction((tx) => readStoredRevision(tx));

  if (from === null) {
    await store.transaction(async (tx) => {
      for (const step of stepsBetween(0, CURRENT_SUPPORTED_REVISION)) {
        await tx.applyStep(step);
      }
      await tx.writeMeta(SCHEMA_REVISION_KEY, String(CURRENT_SUPPORTED_REVISION));
    });
    return CURRENT_SUPPORTED_REVISION;
  }

  assertSupportedRevision(from);
  if (to < from) {
    throw new UnsupportedSchemaVersion(from, to);
  }

  for (const step of stepsBetween(from, to)) {
    await store.transaction(async (tx) => {
      await tx.applyStep(step);
      await tx.writeMeta(SCHEMA_REVISION_KEY, String(step.revision));
    });
  }
  return to;
}

/**
 * Open (or create) a database at the current revision.
 *
 * Fresh databases are initialized at the current revision, older ones are
 * migrated forward, and a newer or corrupt revision is refused. The database is
 * never downgraded.
 */
export async function openSchema(store: SchemaStore): Promise<number> {
  return migrate(store, CURRENT_SUPPORTED_REVISION);
}
