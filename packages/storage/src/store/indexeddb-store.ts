/**
 * IndexedDB-backed workspace and session repositories.
 *
 * This is a real document store, not a SQL emulator: workspaces, sessions,
 * memory and the vault live in separate object stores, sessions use the
 * compound key `[workspace_id, session_id]`, and the workspace indexes are
 * IndexedDB indexes.
 *
 * Schema:
 *
 * - The database `version` equals the storage revision, and
 *   `onupgradeneeded` runs the ordered revision steps from the schema registry
 *   (`stepsBetween(oldVersion, newVersion)`), so a fresh open at version 2
 *   creates the v1 stores first and then the v2 stores/indexes.
 * - `meta.schema_revision` is the authoritative stored revision. A fresh
 *   database is initialized at the current revision; a newer existing
 *   database is refused with `UnsupportedSchemaVersion` and never downgraded
 *   (IndexedDB itself refuses to open a lower version, which we translate).
 *
 * Records use the same `{ nonce, ciphertext, tag, revision }` envelope as the
 * SQLite store. Every mutation is one `readwrite` transaction spanning every
 * store it touches; a workspace delete cascades `workspaces`, `sessions` and
 * `memory` in that single transaction.
 *
 * Ordering is never taken from an object store: listing decrypts the
 * workspace document and sorts its `sessionIndex` in memory
 * (`updatedAt DESC, id ASC`). Session payloads are fetched by primary key
 * only when a session is opened.
 *
 * The module is neutral: it declares the minimal structural IndexedDB surface
 * it uses instead of importing DOM types, so it typechecks under the neutral
 * `ES2022` library like the rest of `store/`.
 */
import {
  decodeSessionPayload,
  parseConfigCatalogDocument,
  parseWorkspaceDocument,
  sessionTitle,
  type ConfigCatalog,
  type SecretRef,
  type SessionIndexEntry,
  type SessionPayload,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { Conflict, NotFound, UnsupportedSchemaVersion } from '../errors.js';
import type {
  AppendMessageInput,
  CreateSessionInput,
  DeleteSessionInput,
  MemoryRef,
  MemoryRepository,
  ProviderCatalogRepository,
  ProviderSecretRepository,
  RenameSessionInput,
  SessionPage,
  SessionPageRequest,
  SessionRepository,
  SessionRevisionInput,
  SetSessionArchivedInput,
  StoredMemory,
  StoredProviderCatalog,
  StoredProviderSecret,
  StoredSession,
  StoredWorkspace,
  Vault,
  WorkspaceRepository,
} from '../ports.js';
import {
  assertSupportedRevision,
  CURRENT_SUPPORTED_REVISION,
  parseStoredRevision,
  SCHEMA_REVISION_KEY,
  stepsBetween,
} from '../schema.js';
import { encodeUtf8 } from '../vault/envelope.js';
import {
  compareSessionIndexEntries,
  MEMORY_RECORD_KIND,
  PROVIDER_CATALOG_RECORD_KIND,
  PROVIDER_CATALOG_SCOPE,
  PROVIDER_SECRET_RECORD_KIND,
  SESSION_RECORD_KIND,
  WORKSPACE_RECORD_KIND,
  type RecordAadEncoder,
} from './sqlite-store.js';

// ---------------------------------------------------------------------------
// Minimal structural IndexedDB surface
// ---------------------------------------------------------------------------

/** A key this store uses: a string or a compound `[workspace, session]` key. */
export type IdbKey = string | number | readonly (string | number)[];

/** The subset of an event we need: we never read it, only assign handlers. */
export interface IdbEventLike {
  readonly target?: unknown;
}

export interface IdbVersionChangeEventLike extends IdbEventLike {
  readonly oldVersion: number;
  readonly newVersion: number | null;
}

export interface IdbRequestLike<Result> {
  readonly result: Result;
  readonly error: unknown;
  onsuccess: ((event: IdbEventLike) => void) | null;
  onerror: ((event: IdbEventLike) => void) | null;
}

export interface IdbOpenRequestLike extends IdbRequestLike<IdbDatabaseLike> {
  readonly transaction: IdbTransactionLike | null;
  onupgradeneeded: ((event: IdbVersionChangeEventLike) => void) | null;
  onblocked: ((event: IdbEventLike) => void) | null;
}

export interface IdbIndexLike {
  getAllKeys(query?: IdbKey): IdbRequestLike<IdbKey[]>;
}

export interface IdbObjectStoreLike {
  get(key: IdbKey): IdbRequestLike<unknown>;
  getAll(): IdbRequestLike<unknown[]>;
  getAllKeys(query?: IdbKey): IdbRequestLike<IdbKey[]>;
  put(value: unknown): IdbRequestLike<IdbKey>;
  delete(key: IdbKey): IdbRequestLike<undefined>;
  createIndex(
    name: string,
    keyPath: string | readonly string[],
    options?: { readonly unique?: boolean },
  ): IdbIndexLike;
  index(name: string): IdbIndexLike;
}

export interface IdbTransactionLike {
  readonly error: unknown;
  oncomplete: ((event: IdbEventLike) => void) | null;
  onerror: ((event: IdbEventLike) => void) | null;
  onabort: ((event: IdbEventLike) => void) | null;
  objectStore(name: string): IdbObjectStoreLike;
  abort(): void;
}

export interface IdbDatabaseLike {
  readonly version: number;
  readonly objectStoreNames: { contains(name: string): boolean };
  createObjectStore(
    name: string,
    options: { readonly keyPath: string | readonly string[] },
  ): IdbObjectStoreLike;
  transaction(
    storeNames: string | readonly string[],
    mode: 'readonly' | 'readwrite',
  ): IdbTransactionLike;
  close(): void;
}

export interface IdbFactoryLike {
  open(name: string, version?: number): IdbOpenRequestLike;
}

// ---------------------------------------------------------------------------
// Options and records
// ---------------------------------------------------------------------------

export interface IndexedDbStoreOptions {
  /** The platform factory (`globalThis.indexedDB` on Web). */
  readonly factory: IdbFactoryLike;
  /** Database name. */
  readonly name: string;
  readonly vault: Vault;
  readonly encodeAad: RecordAadEncoder;
}

interface EncryptedFields {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
  readonly revision: number;
}

interface WorkspaceRecord extends EncryptedFields {
  readonly workspace_id: string;
}

interface SessionRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly session_id: string;
}

interface MemoryRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly memory_id: string;
}

interface ProviderCatalogRecord extends EncryptedFields {
  readonly scope: string;
}

interface ProviderSecretRecord extends EncryptedFields {
  readonly secret_ref: string;
}

interface WorkspaceSnapshot {
  readonly document: WorkspaceDocument;
  readonly revision: number;
}

interface SessionMutationContext {
  readonly workspace: WorkspaceDocument;
  readonly entry: SessionIndexEntry;
  readonly payload: SessionPayload;
}

interface SessionMutationResult {
  readonly entry: SessionIndexEntry;
  /** Omitted when the payload is unchanged. */
  readonly payload?: string;
}

const UTF8_REPLACEMENT = '\uFFFD';

/**
 * Decode UTF-8 without a host `TextDecoder`.
 *
 * Neutral modules run with only the ES2022 library on Web, Node and Hermes.
 * Invalid sequences become U+FFFD; the store only ever decodes bytes it wrote
 * itself, so this is a fail-safe path, not a parser.
 */
function decodeUtf8(bytes: Uint8Array): string {
  let text = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index]!;
    index += 1;
    if (first < 0x80) {
      text += String.fromCharCode(first);
      continue;
    }

    let codePoint: number;
    let continuation: number;
    if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      continuation = 1;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      continuation = 2;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      continuation = 3;
    } else {
      text += UTF8_REPLACEMENT;
      continue;
    }

    if (index + continuation > bytes.length) {
      text += UTF8_REPLACEMENT;
      break;
    }
    let valid = true;
    for (let offset = 0; offset < continuation; offset += 1) {
      const next = bytes[index]!;
      index += 1;
      if ((next & 0xc0) !== 0x80) {
        valid = false;
        break;
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (!valid || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      text += UTF8_REPLACEMENT;
      continue;
    }
    text += String.fromCodePoint(codePoint);
  }
  return text;
}

/** AAD id binding a session record to exactly one workspace. */
function sessionRecordId(workspaceId: string, sessionId: string): string {
  return `${workspaceId}/${sessionId}`;
}

/** AAD id binding a memory record to one workspace and one global memory id. */
function memoryRecordId(workspaceId: string, memoryId: string): string {
  return `${workspaceId}/${memoryId}`;
}

function isVersionError(error: unknown): boolean {
  return (error as { name?: unknown } | undefined)?.name === 'VersionError';
}

function requestResult<Result>(request: IdbRequestLike<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => {
      resolve(request.result);
    };
    request.onerror = () => {
      reject(request.error);
    };
  });
}

function transactionCompleted(transaction: IdbTransactionLike): Promise<void> {
  return new Promise((resolve, reject) => {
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
}

/**
 * Run one transaction.
 *
 * The callback may only await IndexedDB requests: awaiting anything else lets
 * the transaction auto-commit. Crypto work therefore happens before the
 * transaction starts.
 */
async function withTransaction<Result>(
  database: IdbDatabaseLike,
  storeNames: readonly string[],
  mode: 'readonly' | 'readwrite',
  callback: (transaction: IdbTransactionLike) => Promise<Result>,
): Promise<Result> {
  const transaction = database.transaction(storeNames, mode);
  const completed = transactionCompleted(transaction);
  try {
    const result = await callback(transaction);
    await completed;
    return result;
  } catch (error) {
    try {
      transaction.abort();
    } catch {
      // The transaction already finished or aborted.
    }
    await completed.catch(() => undefined);
    throw error;
  }
}

/**
 * Apply the ordered revision steps, then record the resulting revision.
 *
 * IndexedDB only changes structure inside `onupgradeneeded`, so this is the
 * document-adapter counterpart of the SQLite migration registry.
 */
function applyUpgrade(
  database: IdbDatabaseLike,
  transaction: IdbTransactionLike,
  oldVersion: number,
  newVersion: number,
): void {
  for (const step of stepsBetween(oldVersion, newVersion)) {
    for (const spec of step.objectStores) {
      if (spec.keyPath === null) {
        throw new Error('An IndexedDB object store requires a key path.');
      }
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
  }
  // The meta store exists after revision 1, which every upgrade includes.
  transaction.objectStore('meta').put({
    key: SCHEMA_REVISION_KEY,
    value: String(newVersion),
  });
}

// ---------------------------------------------------------------------------
// Store
// ---------------------------------------------------------------------------

/**
 * Workspace and session repositories over one IndexedDB database.
 *
 * One instance implements both ports because a session mutation spans the
 * workspace record (the index) and the session record (the payload) in one
 * transaction.
 */
export class IndexedDbStore implements WorkspaceRepository, SessionRepository, MemoryRepository {
  private readonly factory: IdbFactoryLike;
  private readonly name: string;
  private readonly vault: Vault;
  private readonly encodeAad: RecordAadEncoder;
  private database: IdbDatabaseLike | undefined;

  /** Encrypted global provider catalog (singleton). */
  readonly providerCatalog: ProviderCatalogRepository;
  /** Encrypted provider secrets keyed by opaque `SecretRef`. */
  readonly providerSecrets: ProviderSecretRepository;

  constructor(options: IndexedDbStoreOptions) {
    this.factory = options.factory;
    this.name = options.name;
    this.vault = options.vault;
    this.encodeAad = options.encodeAad;
    this.providerCatalog = {
      get: () => this.getProviderCatalog(),
      put: (catalog, expectedRevision) => this.putProviderCatalog(catalog, expectedRevision),
    };
    this.providerSecrets = {
      put: (ref, secretBytes, expectedRevision) =>
        this.putProviderSecret(ref, secretBytes, expectedRevision),
      get: (ref) => this.getProviderSecret(ref),
      delete: (ref, expectedRevision) => this.deleteProviderSecret(ref, expectedRevision),
      listRefs: () => this.listProviderSecretRefs(),
    };
  }

  // -------------------------------------------------------------------------
  // Lifecycle
  // -------------------------------------------------------------------------

  /**
   * Open (or create) the database at the current revision.
   *
   * A fresh database is upgraded through every revision step; an existing
   * older one is upgraded in order; a newer one is refused and left untouched.
   */
  async open(): Promise<void> {
    if (this.database !== undefined) {
      return;
    }

    let database: IdbDatabaseLike;
    try {
      database = await this.openDatabase(CURRENT_SUPPORTED_REVISION);
    } catch (error) {
      if (!isVersionError(error)) {
        throw error;
      }
      // IndexedDB refuses to open an existing database at a lower version.
      // Read its stored revision only to report it, then leave it untouched.
      const newer = await this.openDatabase();
      const stored = await readMetaRevision(newer);
      newer.close();
      const revision =
        stored === undefined ? undefined : (parseStoredRevision(stored) ?? undefined);
      throw new UnsupportedSchemaVersion(revision, CURRENT_SUPPORTED_REVISION);
    }

    try {
      const stored = parseStoredRevision(await readMetaRevision(database));
      if (stored === null) {
        // An existing database at a supported version without a revision row
        // is initialized at the current revision, but only when its structure
        // is complete; a partial database is refused rather than guessed at.
        assertSchemaObjects(database, CURRENT_SUPPORTED_REVISION);
        await writeMetaRevision(database, CURRENT_SUPPORTED_REVISION);
      } else {
        assertSupportedRevision(stored);
        if (stored !== database.version) {
          throw new UnsupportedSchemaVersion(stored, CURRENT_SUPPORTED_REVISION);
        }
        assertSchemaObjects(database, stored);
      }
    } catch (error) {
      database.close();
      throw error;
    }
    this.database = database;
  }

  /** Close the connection. Reopening is `open()` again. */
  close(): void {
    this.database?.close();
    this.database = undefined;
  }

  private async ready(): Promise<IdbDatabaseLike> {
    await this.open();
    const database = this.database;
    if (database === undefined) {
      throw new Error('The IndexedDB store is not open.');
    }
    return database;
  }

  private async readOnly<Result>(
    storeNames: readonly string[],
    callback: (transaction: IdbTransactionLike) => Promise<Result>,
  ): Promise<Result> {
    const database = await this.ready();
    return withTransaction(database, storeNames, 'readonly', callback);
  }

  private async readWrite<Result>(
    storeNames: readonly string[],
    callback: (transaction: IdbTransactionLike) => Promise<Result>,
  ): Promise<Result> {
    const database = await this.ready();
    return withTransaction(database, storeNames, 'readwrite', callback);
  }

  private openDatabase(version?: number): Promise<IdbDatabaseLike> {
    return new Promise((resolve, reject) => {
      const request =
        version === undefined
          ? this.factory.open(this.name)
          : this.factory.open(this.name, version);
      request.onupgradeneeded = (event) => {
        const transaction = request.transaction;
        if (transaction === null) {
          reject(new Error('The IndexedDB upgrade has no transaction.'));
          return;
        }
        try {
          applyUpgrade(
            request.result,
            transaction,
            event.oldVersion,
            event.newVersion ?? CURRENT_SUPPORTED_REVISION,
          );
        } catch (error) {
          transaction.abort();
          reject(error);
        }
      };
      request.onsuccess = () => {
        resolve(request.result);
      };
      request.onerror = () => {
        reject(request.error);
      };
      request.onblocked = () => {
        reject(new Error('The IndexedDB upgrade is blocked by another connection.'));
      };
    });
  }

  // -------------------------------------------------------------------------
  // Workspaces
  // -------------------------------------------------------------------------

  async create(document: WorkspaceDocument): Promise<StoredWorkspace> {
    const parsed = this.parseWorkspace(document);
    const revision = 1;
    const sealed = await this.seal(
      WORKSPACE_RECORD_KIND,
      parsed.workspace_id,
      revision,
      JSON.stringify(parsed),
    );
    return this.readWrite(['workspaces'], async (transaction) => {
      const store = transaction.objectStore('workspaces');
      const existing = asWorkspaceRecord(await requestResult(store.get(parsed.workspace_id)));
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      await requestResult(store.put({ workspace_id: parsed.workspace_id, ...sealed }));
      return { document: parsed, revision };
    });
  }

  async get(workspaceId: string): Promise<StoredWorkspace> {
    const row = await this.readOnly(['workspaces'], async (transaction) =>
      asWorkspaceRecord(
        await requestResult(transaction.objectStore('workspaces').get(workspaceId)),
      ),
    );
    if (row === undefined) {
      throw new NotFound('workspace');
    }
    return this.openWorkspace(row);
  }

  async list(): Promise<readonly StoredWorkspace[]> {
    const rows = await this.readOnly(['workspaces'], async (transaction) =>
      asWorkspaceRecords(await requestResult(transaction.objectStore('workspaces').getAll())),
    );
    rows.sort((left, right) =>
      left.workspace_id === right.workspace_id
        ? 0
        : left.workspace_id < right.workspace_id
          ? -1
          : 1,
    );
    const workspaces: StoredWorkspace[] = [];
    for (const row of rows) {
      workspaces.push(await this.openWorkspace(row));
    }
    return workspaces;
  }

  async update(document: WorkspaceDocument, expectedRevision: number): Promise<StoredWorkspace> {
    const parsed = this.parseWorkspace(document);
    const revision = expectedRevision + 1;
    const sealed = await this.seal(
      WORKSPACE_RECORD_KIND,
      parsed.workspace_id,
      revision,
      JSON.stringify(parsed),
    );
    return this.readWrite(['workspaces'], async (transaction) => {
      const store = transaction.objectStore('workspaces');
      const existing = asWorkspaceRecord(await requestResult(store.get(parsed.workspace_id)));
      if (existing === undefined) {
        throw new NotFound('workspace');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      await requestResult(store.put({ workspace_id: parsed.workspace_id, ...sealed }));
      return { document: parsed, revision };
    });
  }

  async delete(workspaceId: string, expectedRevision: number): Promise<void> {
    await this.readWrite(['workspaces', 'sessions', 'memory'], async (transaction) => {
      const workspaces = transaction.objectStore('workspaces');
      const existing = asWorkspaceRecord(await requestResult(workspaces.get(workspaceId)));
      if (existing === undefined) {
        throw new NotFound('workspace');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }

      const sessions = transaction.objectStore('sessions');
      const sessionKeys = await requestResult(
        sessions.index('workspace_id').getAllKeys(workspaceId),
      );
      for (const key of sessionKeys) {
        await requestResult(sessions.delete(key));
      }

      const memory = transaction.objectStore('memory');
      const memoryKeys = await requestResult(memory.index('workspace_id').getAllKeys(workspaceId));
      for (const key of memoryKeys) {
        await requestResult(memory.delete(key));
      }

      await requestResult(workspaces.delete(workspaceId));
    });
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  async createSession(input: CreateSessionInput): Promise<StoredSession> {
    const payload = this.parsePayload(input.payload);
    const title = sessionTitle(payload);
    const revision = 1;

    const snapshot = await this.readWorkspaceSnapshot(input.workspaceId);
    const existingEntry = snapshot.document.sessionIndex.find(
      (entry) => entry.id === input.sessionId,
    );
    const existingSession = await this.readSessionRecord(input.workspaceId, input.sessionId);
    if (existingEntry !== undefined || existingSession !== undefined) {
      throw new Conflict(undefined, existingSession?.revision);
    }

    const entry: SessionIndexEntry = {
      id: input.sessionId,
      title,
      updatedAt: input.now,
      archived: false,
    };
    const nextDocument = this.parseWorkspace({
      ...snapshot.document,
      sessionIndex: [...snapshot.document.sessionIndex, entry],
    });
    const nextWorkspaceRevision = snapshot.revision + 1;

    const sealedWorkspace = await this.seal(
      WORKSPACE_RECORD_KIND,
      input.workspaceId,
      nextWorkspaceRevision,
      JSON.stringify(nextDocument),
    );
    const sealedSession = await this.seal(
      SESSION_RECORD_KIND,
      sessionRecordId(input.workspaceId, input.sessionId),
      revision,
      input.payload,
    );

    await this.readWrite(['workspaces', 'sessions'], async (transaction) => {
      const workspaces = transaction.objectStore('workspaces');
      const workspace = asWorkspaceRecord(await requestResult(workspaces.get(input.workspaceId)));
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      if (workspace.revision !== snapshot.revision) {
        throw new Conflict(snapshot.revision, workspace.revision);
      }
      const sessions = transaction.objectStore('sessions');
      const existing = asSessionRecord(
        await requestResult(sessions.get([input.workspaceId, input.sessionId])),
      );
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      await requestResult(workspaces.put({ workspace_id: input.workspaceId, ...sealedWorkspace }));
      await requestResult(
        sessions.put({
          workspace_id: input.workspaceId,
          session_id: input.sessionId,
          ...sealedSession,
        }),
      );
    });

    return {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      payload: input.payload,
      revision,
    };
  }

  async getSession(workspaceId: string, sessionId: string): Promise<StoredSession> {
    const row = await this.readSessionRecord(workspaceId, sessionId);
    if (row === undefined) {
      throw new NotFound('session');
    }
    return this.openSession(row);
  }

  async listSessions(workspaceId: string): Promise<readonly SessionIndexEntry[]> {
    return (await this.readIndex(workspaceId)).sort(compareSessionIndexEntries);
  }

  async listSessionsPage(workspaceId: string, page: SessionPageRequest): Promise<SessionPage> {
    if (!Number.isSafeInteger(page.offset) || page.offset < 0) {
      throw new RangeError('The page offset must be a non-negative integer.');
    }
    if (!Number.isSafeInteger(page.limit) || page.limit < 1) {
      throw new RangeError('The page limit must be a positive integer.');
    }
    const index = (await this.readIndex(workspaceId)).sort(compareSessionIndexEntries);
    const items = index.slice(page.offset, page.offset + page.limit);
    return {
      items,
      total: index.length,
      hasMore: page.offset + items.length < index.length,
    };
  }

  async renameSession(input: RenameSessionInput): Promise<StoredSession> {
    return this.mutateSession(input, ({ entry }) => ({
      entry: { ...entry, title: input.title, updatedAt: input.now },
    }));
  }

  async setSessionArchived(input: SetSessionArchivedInput): Promise<StoredSession> {
    return this.mutateSession(input, ({ entry }) => ({
      entry: { ...entry, archived: input.archived, updatedAt: input.now },
    }));
  }

  async appendMessage(input: AppendMessageInput): Promise<StoredSession> {
    const next = this.parsePayload(input.payload);
    return this.mutateSession(input, ({ entry, payload }) => {
      const previousTitle = sessionTitle(payload);
      const nextTitle = sessionTitle(next);
      // A renamed entry no longer matches its payload-derived title, so the
      // first message only fills an auto title.
      const title = entry.title === previousTitle ? nextTitle : entry.title;
      return {
        entry: { ...entry, title, updatedAt: input.now },
        payload: input.payload,
      };
    });
  }

  async deleteSession(input: DeleteSessionInput): Promise<void> {
    const snapshot = await this.readWorkspaceSnapshot(input.workspaceId);
    const session = await this.readSessionRecord(input.workspaceId, input.sessionId);
    if (session === undefined) {
      throw new NotFound('session');
    }
    if (session.revision !== input.expectedRevision) {
      throw new Conflict(input.expectedRevision, session.revision);
    }

    const nextDocument = this.parseWorkspace({
      ...snapshot.document,
      sessionIndex: snapshot.document.sessionIndex.filter((entry) => entry.id !== input.sessionId),
    });
    const nextWorkspaceRevision = snapshot.revision + 1;
    const sealedWorkspace = await this.seal(
      WORKSPACE_RECORD_KIND,
      input.workspaceId,
      nextWorkspaceRevision,
      JSON.stringify(nextDocument),
    );

    await this.readWrite(['workspaces', 'sessions'], async (transaction) => {
      const workspaces = transaction.objectStore('workspaces');
      const workspace = asWorkspaceRecord(await requestResult(workspaces.get(input.workspaceId)));
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      if (workspace.revision !== snapshot.revision) {
        throw new Conflict(snapshot.revision, workspace.revision);
      }
      const sessions = transaction.objectStore('sessions');
      const current = asSessionRecord(
        await requestResult(sessions.get([input.workspaceId, input.sessionId])),
      );
      if (current === undefined) {
        throw new NotFound('session');
      }
      if (current.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, current.revision);
      }
      await requestResult(workspaces.put({ workspace_id: input.workspaceId, ...sealedWorkspace }));
      await requestResult(sessions.delete([input.workspaceId, input.sessionId]));
    });
  }

  // -------------------------------------------------------------------------
  // Memory
  // -------------------------------------------------------------------------

  async createMemory(input: {
    workspaceId: string;
    memoryId: string;
    document: string;
  }): Promise<StoredMemory> {
    const revision = 1;
    // Crypto runs before the transaction: awaiting it inside would let the
    // transaction auto-commit.
    const sealed = await this.seal(
      MEMORY_RECORD_KIND,
      memoryRecordId(input.workspaceId, input.memoryId),
      revision,
      input.document,
    );

    await this.readWrite(['workspaces', 'memory'], async (transaction) => {
      // Existence only: the workspace document is never decrypted here.
      const workspace = asWorkspaceRecord(
        await requestResult(transaction.objectStore('workspaces').get(input.workspaceId)),
      );
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      const memory = transaction.objectStore('memory');
      // `memory_id` is the sole primary key: the namespace is global, so a
      // duplicate in ANY workspace is a Conflict, never an overwrite.
      const existing = asMemoryRecord(await requestResult(memory.get(input.memoryId)));
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      await requestResult(
        memory.put({
          memory_id: input.memoryId,
          workspace_id: input.workspaceId,
          ...sealed,
        }),
      );
    });

    return {
      ref: { workspaceId: input.workspaceId, memoryId: input.memoryId, revision },
      document: input.document,
    };
  }

  async getMemory(ref: MemoryRef): Promise<StoredMemory> {
    const row = await this.readMemoryRecord(ref.memoryId);
    // The primary key is the memory id; a ref naming another workspace is the
    // same as a missing row, exactly like the SQLite workspace+id filter.
    if (row === undefined || row.workspace_id !== ref.workspaceId) {
      throw new NotFound('memory');
    }
    // The AAD comes from the stored revision, so a stale ref is a Conflict
    // instead of a misleading authentication failure.
    if (row.revision !== ref.revision) {
      throw new Conflict(ref.revision, row.revision);
    }
    const document = await this.openRecord(
      MEMORY_RECORD_KIND,
      memoryRecordId(row.workspace_id, row.memory_id),
      row,
    );
    return {
      ref: { workspaceId: row.workspace_id, memoryId: row.memory_id, revision: row.revision },
      document,
    };
  }

  async listMemoryRefs(workspaceId?: string): Promise<readonly MemoryRef[]> {
    const rows = await this.readOnly(['memory'], async (transaction) =>
      asMemoryRecords(await requestResult(transaction.objectStore('memory').getAll())),
    );
    return rows
      .filter((row) => workspaceId === undefined || row.workspace_id === workspaceId)
      .sort((left, right) => {
        if (left.workspace_id !== right.workspace_id) {
          return left.workspace_id < right.workspace_id ? -1 : 1;
        }
        if (left.memory_id === right.memory_id) {
          return 0;
        }
        return left.memory_id < right.memory_id ? -1 : 1;
      })
      .map((row) => ({
        workspaceId: row.workspace_id,
        memoryId: row.memory_id,
        revision: row.revision,
      }));
  }

  async updateMemory(input: {
    ref: MemoryRef;
    expectedRevision: number;
    document: string;
  }): Promise<StoredMemory> {
    const current = await this.readMemoryRecord(input.ref.memoryId);
    if (current === undefined || current.workspace_id !== input.ref.workspaceId) {
      throw new NotFound('memory');
    }
    if (current.revision !== input.expectedRevision) {
      throw new Conflict(input.expectedRevision, current.revision);
    }
    const revision = current.revision + 1;
    const sealed = await this.seal(
      MEMORY_RECORD_KIND,
      memoryRecordId(input.ref.workspaceId, input.ref.memoryId),
      revision,
      input.document,
    );

    await this.readWrite(['memory'], async (transaction) => {
      const memory = transaction.objectStore('memory');
      const row = asMemoryRecord(await requestResult(memory.get(input.ref.memoryId)));
      if (row === undefined || row.workspace_id !== input.ref.workspaceId) {
        throw new NotFound('memory');
      }
      if (row.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, row.revision);
      }
      await requestResult(
        memory.put({
          memory_id: input.ref.memoryId,
          workspace_id: input.ref.workspaceId,
          ...sealed,
        }),
      );
    });

    return {
      ref: { workspaceId: input.ref.workspaceId, memoryId: input.ref.memoryId, revision },
      document: input.document,
    };
  }

  async deleteMemory(ref: MemoryRef, expectedRevision: number): Promise<void> {
    await this.readWrite(['memory'], async (transaction) => {
      const memory = transaction.objectStore('memory');
      const row = asMemoryRecord(await requestResult(memory.get(ref.memoryId)));
      if (row === undefined || row.workspace_id !== ref.workspaceId) {
        throw new NotFound('memory');
      }
      if (row.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, row.revision);
      }
      await requestResult(memory.delete(ref.memoryId));
    });
  }

  // -------------------------------------------------------------------------
  // Provider catalog and secrets
  // -------------------------------------------------------------------------

  private async getProviderCatalog(): Promise<StoredProviderCatalog | null> {
    const row = await this.readOnly(['provider_catalog'], async (transaction) =>
      asProviderCatalogRecord(
        await requestResult(
          transaction.objectStore('provider_catalog').get(PROVIDER_CATALOG_SCOPE),
        ),
      ),
    );
    if (row === undefined) {
      return null;
    }
    return this.openProviderCatalog(row);
  }

  private async putProviderCatalog(
    catalog: ConfigCatalog,
    expectedRevision: number | null,
  ): Promise<StoredProviderCatalog> {
    const parsed = this.parseCatalog(catalog);
    const revision = expectedRevision === null ? 1 : expectedRevision + 1;
    const sealed = await this.seal(
      PROVIDER_CATALOG_RECORD_KIND,
      PROVIDER_CATALOG_SCOPE,
      revision,
      JSON.stringify(parsed),
    );

    await this.readWrite(['provider_catalog'], async (transaction) => {
      const store = transaction.objectStore('provider_catalog');
      const existing = asProviderCatalogRecord(
        await requestResult(store.get(PROVIDER_CATALOG_SCOPE)),
      );
      if (expectedRevision === null) {
        if (existing !== undefined) {
          throw new Conflict(undefined, existing.revision);
        }
      } else if (existing === undefined || existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing?.revision);
      }
      await requestResult(store.put({ scope: PROVIDER_CATALOG_SCOPE, ...sealed }));
    });

    return { catalog: parsed, revision };
  }

  private async putProviderSecret(
    ref: SecretRef,
    secretBytes: Uint8Array,
    expectedRevision: number | null,
  ): Promise<number> {
    const revision = expectedRevision === null ? 1 : expectedRevision + 1;
    const sealed = await this.sealBytes(PROVIDER_SECRET_RECORD_KIND, ref, revision, secretBytes);

    await this.readWrite(['provider_secrets'], async (transaction) => {
      const store = transaction.objectStore('provider_secrets');
      const existing = asProviderSecretRecord(await requestResult(store.get(ref)));
      if (expectedRevision === null) {
        if (existing !== undefined) {
          throw new Conflict(undefined, existing.revision);
        }
      } else if (existing === undefined || existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing?.revision);
      }
      await requestResult(store.put({ secret_ref: ref, ...sealed }));
    });

    return revision;
  }

  private async getProviderSecret(ref: SecretRef): Promise<StoredProviderSecret> {
    const row = await this.readOnly(['provider_secrets'], async (transaction) =>
      asProviderSecretRecord(
        await requestResult(transaction.objectStore('provider_secrets').get(ref)),
      ),
    );
    if (row === undefined) {
      throw new NotFound('secret');
    }
    const secret = await this.openBytes(PROVIDER_SECRET_RECORD_KIND, row.secret_ref, row);
    return { ref, secret, revision: row.revision };
  }

  private async deleteProviderSecret(ref: SecretRef, expectedRevision: number): Promise<void> {
    await this.readWrite(['provider_secrets'], async (transaction) => {
      const store = transaction.objectStore('provider_secrets');
      const existing = asProviderSecretRecord(await requestResult(store.get(ref)));
      if (existing === undefined) {
        throw new NotFound('secret');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      await requestResult(store.delete(ref));
    });
  }

  private async listProviderSecretRefs(): Promise<readonly SecretRef[]> {
    const keys = await this.readOnly(['provider_secrets'], async (transaction) =>
      requestResult(transaction.objectStore('provider_secrets').getAllKeys()),
    );
    return keys
      .map((key) => String(key) as SecretRef)
      .sort((left, right) => (left === right ? 0 : left < right ? -1 : 1));
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private parseWorkspace(input: unknown): WorkspaceDocument {
    const result = parseWorkspaceDocument(input);
    if (!result.ok) {
      throw new Error('The workspace document is invalid.');
    }
    return result.value;
  }

  private parsePayload(payload: string): SessionPayload {
    const result = decodeSessionPayload(payload);
    if (!result.ok) {
      throw new Error('The session payload is invalid.');
    }
    return result.value;
  }

  private parseCatalog(input: unknown): ConfigCatalog {
    const result = parseConfigCatalogDocument(input);
    if (!result.ok) {
      throw new Error('The provider catalog is invalid.');
    }
    return result.value;
  }

  private async openProviderCatalog(row: ProviderCatalogRecord): Promise<StoredProviderCatalog> {
    const text = await this.openRecord(PROVIDER_CATALOG_RECORD_KIND, PROVIDER_CATALOG_SCOPE, row);
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new Error('The provider catalog is invalid.');
    }
    return { catalog: this.parseCatalog(json), revision: row.revision };
  }

  private async seal(
    kind: string,
    id: string,
    revision: number,
    plaintext: string,
  ): Promise<EncryptedFields> {
    return this.sealBytes(kind, id, revision, encodeUtf8(plaintext));
  }

  private async sealBytes(
    kind: string,
    id: string,
    revision: number,
    plaintext: Uint8Array,
  ): Promise<EncryptedFields> {
    const sealed = await this.vault.encrypt({
      plaintext,
      aad: this.encodeAad({ kind, id, revision }),
    });
    return {
      nonce: sealed.nonce,
      ciphertext: sealed.ciphertext,
      tag: sealed.tag,
      revision,
    };
  }

  private async openRecord(kind: string, id: string, row: EncryptedFields): Promise<string> {
    return decodeUtf8(await this.openBytes(kind, id, row));
  }

  private async openBytes(kind: string, id: string, row: EncryptedFields): Promise<Uint8Array> {
    return this.vault.decrypt({
      nonce: row.nonce,
      ciphertext: row.ciphertext,
      tag: row.tag,
      aad: this.encodeAad({ kind, id, revision: row.revision }),
    });
  }

  private async openWorkspace(row: WorkspaceRecord): Promise<StoredWorkspace> {
    const text = await this.openRecord(WORKSPACE_RECORD_KIND, row.workspace_id, row);
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new Error('The workspace document is invalid.');
    }
    const document = this.parseWorkspace(json);
    if (document.workspace_id !== row.workspace_id) {
      throw new Error('The workspace document is invalid.');
    }
    return { document, revision: row.revision };
  }

  private async openSession(row: SessionRecord): Promise<StoredSession> {
    const payload = await this.openRecord(
      SESSION_RECORD_KIND,
      sessionRecordId(row.workspace_id, row.session_id),
      row,
    );
    // Validate on read as well: a payload is only ever Pi JSONL.
    this.parsePayload(payload);
    return {
      workspaceId: row.workspace_id,
      sessionId: row.session_id,
      payload,
      revision: row.revision,
    };
  }

  private async readWorkspaceSnapshot(workspaceId: string): Promise<WorkspaceSnapshot> {
    const row = await this.readOnly(['workspaces'], async (transaction) =>
      asWorkspaceRecord(
        await requestResult(transaction.objectStore('workspaces').get(workspaceId)),
      ),
    );
    if (row === undefined) {
      throw new NotFound('workspace');
    }
    return this.openWorkspace(row);
  }

  private async readSessionRecord(
    workspaceId: string,
    sessionId: string,
  ): Promise<SessionRecord | undefined> {
    return this.readOnly(['sessions'], async (transaction) =>
      asSessionRecord(
        await requestResult(transaction.objectStore('sessions').get([workspaceId, sessionId])),
      ),
    );
  }

  private async readMemoryRecord(memoryId: string): Promise<MemoryRecord | undefined> {
    return this.readOnly(['memory'], async (transaction) =>
      asMemoryRecord(await requestResult(transaction.objectStore('memory').get(memoryId))),
    );
  }

  private async readIndex(workspaceId: string): Promise<SessionIndexEntry[]> {
    const snapshot = await this.readWorkspaceSnapshot(workspaceId);
    return [...snapshot.document.sessionIndex];
  }

  /**
   * One optimistic transaction for rename/archive/append.
   *
   * Crypto happens before the transaction; the transaction re-reads both
   * revisions and writes the workspace record (index) and the session record
   * (payload) together, so a lost race rolls both back.
   */
  private async mutateSession(
    input: SessionRevisionInput,
    mutate: (context: SessionMutationContext) => SessionMutationResult,
  ): Promise<StoredSession> {
    const snapshot = await this.readWorkspaceSnapshot(input.workspaceId);
    const session = await this.readSessionRecord(input.workspaceId, input.sessionId);
    if (session === undefined) {
      throw new NotFound('session');
    }
    if (session.revision !== input.expectedRevision) {
      throw new Conflict(input.expectedRevision, session.revision);
    }
    const entry = snapshot.document.sessionIndex.find(
      (candidate) => candidate.id === input.sessionId,
    );
    if (entry === undefined) {
      throw new NotFound('session');
    }

    const payloadText = await this.openRecord(
      SESSION_RECORD_KIND,
      sessionRecordId(input.workspaceId, input.sessionId),
      session,
    );
    const payload = this.parsePayload(payloadText);
    const result = mutate({ workspace: snapshot.document, entry, payload });
    const nextPayload = result.payload ?? payloadText;

    const nextDocument = this.parseWorkspace({
      ...snapshot.document,
      sessionIndex: snapshot.document.sessionIndex.map((candidate) =>
        candidate.id === input.sessionId ? result.entry : candidate,
      ),
    });
    const nextWorkspaceRevision = snapshot.revision + 1;
    const nextSessionRevision = session.revision + 1;

    const sealedWorkspace = await this.seal(
      WORKSPACE_RECORD_KIND,
      input.workspaceId,
      nextWorkspaceRevision,
      JSON.stringify(nextDocument),
    );
    const sealedSession = await this.seal(
      SESSION_RECORD_KIND,
      sessionRecordId(input.workspaceId, input.sessionId),
      nextSessionRevision,
      nextPayload,
    );

    await this.readWrite(['workspaces', 'sessions'], async (transaction) => {
      const workspaces = transaction.objectStore('workspaces');
      const workspace = asWorkspaceRecord(await requestResult(workspaces.get(input.workspaceId)));
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      if (workspace.revision !== snapshot.revision) {
        throw new Conflict(snapshot.revision, workspace.revision);
      }
      const sessions = transaction.objectStore('sessions');
      const current = asSessionRecord(
        await requestResult(sessions.get([input.workspaceId, input.sessionId])),
      );
      if (current === undefined) {
        throw new NotFound('session');
      }
      if (current.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, current.revision);
      }
      await requestResult(workspaces.put({ workspace_id: input.workspaceId, ...sealedWorkspace }));
      await requestResult(
        sessions.put({
          workspace_id: input.workspaceId,
          session_id: input.sessionId,
          ...sealedSession,
        }),
      );
    });

    return {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      payload: nextPayload,
      revision: nextSessionRevision,
    };
  }
}

// ---------------------------------------------------------------------------
// Schema helpers
// ---------------------------------------------------------------------------

async function readMetaRevision(database: IdbDatabaseLike): Promise<string | undefined> {
  if (!database.objectStoreNames.contains('meta')) {
    return undefined;
  }
  const transaction = database.transaction('meta', 'readonly');
  const completed = transactionCompleted(transaction);
  const record = await requestResult(transaction.objectStore('meta').get(SCHEMA_REVISION_KEY));
  await completed;
  if (record === undefined) {
    return undefined;
  }
  const value = (record as { value?: unknown }).value;
  return typeof value === 'string' ? value : '';
}

async function writeMetaRevision(database: IdbDatabaseLike, revision: number): Promise<void> {
  await withTransaction(database, ['meta'], 'readwrite', async (transaction) => {
    await requestResult(
      transaction.objectStore('meta').put({
        key: SCHEMA_REVISION_KEY,
        value: String(revision),
      }),
    );
  });
}

/**
 * Fail closed when an existing database is missing a store or index its
 * recorded revision promises. Nothing is created outside an upgrade.
 */
function assertSchemaObjects(database: IdbDatabaseLike, revision: number): void {
  const stores = new Map<string, readonly string[]>();
  for (const step of stepsBetween(0, revision)) {
    for (const spec of step.objectStores) {
      stores.set(
        spec.name,
        (spec.indexes ?? []).map((index) => index.name),
      );
    }
    for (const creation of step.indexes) {
      const existing = stores.get(creation.store) ?? [];
      stores.set(creation.store, [...existing, creation.index.name]);
    }
  }
  for (const [name, indexes] of stores) {
    if (!database.objectStoreNames.contains(name)) {
      throw new UnsupportedSchemaVersion(revision, CURRENT_SUPPORTED_REVISION);
    }
    const store = database.transaction(name, 'readonly').objectStore(name);
    for (const index of indexes) {
      // `index()` throws NotFoundError when the index is missing.
      try {
        store.index(index);
      } catch {
        throw new UnsupportedSchemaVersion(revision, CURRENT_SUPPORTED_REVISION);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Record narrowing
// ---------------------------------------------------------------------------

function asWorkspaceRecord(value: unknown): WorkspaceRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as WorkspaceRecord;
}

function asWorkspaceRecords(value: unknown): WorkspaceRecord[] {
  return value as WorkspaceRecord[];
}

function asSessionRecord(value: unknown): SessionRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as SessionRecord;
}

function asMemoryRecord(value: unknown): MemoryRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as MemoryRecord;
}

function asMemoryRecords(value: unknown): MemoryRecord[] {
  return value as MemoryRecord[];
}

function asProviderCatalogRecord(value: unknown): ProviderCatalogRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as ProviderCatalogRecord;
}

function asProviderSecretRecord(value: unknown): ProviderSecretRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as ProviderSecretRecord;
}

/** Construct the IndexedDB repositories from a factory, a vault and the AAD encoder. */
export function createIndexedDbStore(options: IndexedDbStoreOptions): IndexedDbStore {
  return new IndexedDbStore(options);
}
