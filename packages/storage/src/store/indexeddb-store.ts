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
  PRODUCT_SCHEMA_VERSION,
  canTransitionAttachment,
  decodeSessionPayload,
  explicitSendSequence,
  isDraftAttachmentState,
  isWebSearchAuditEvent,
  parseConfigCatalogDocument,
  parseWorkspaceDocument,
  readSessionMetadata,
  sessionTitle,
  type AttachmentBlobVariant,
  type AttachmentManifest,
  type AttachmentMetadata,
  type ConfigCatalog,
  type SecretRef,
  type SessionIndexEntry,
  type SessionPayload,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { Conflict, NotFound, UnsupportedSchemaVersion } from '../errors.js';
import type {
  AppendMessageInput,
  AttachmentOrphanCleanupResult,
  AppendSearchAuditInput,
  AttachmentRepository,
  CancelDraftAttachmentsInput,
  CancelDraftAttachmentInput,
  CommitSentAttachmentsInput,
  CreateSessionInput,
  DeleteSessionInput,
  MemoryRef,
  MemoryRepository,
  ProviderCatalogRepository,
  ProviderSecretRepository,
  PutAttachmentInput,
  SearchAuditRepository,
  RenameSessionInput,
  SessionPage,
  SessionPageRequest,
  SessionRepository,
  SessionRevisionInput,
  SetSessionArchivedInput,
  StoredAttachment,
  StoredAttachmentManifest,
  StoredAttachmentWrite,
  StoredMemory,
  StoredProviderCatalog,
  StoredProviderSecret,
  StoredSearchAudit,
  StoredSession,
  StoredWorkspace,
  TransitionAttachmentInput,
  Vault,
  WorkspaceImportBatch,
  WorkspaceImportCommitResult,
  WorkspaceImportRepository,
  WorkspaceRepository,
} from '../ports.js';
import {
  attachmentBlobRecordId,
  attachmentManifestRecordId,
  attachmentRecordId,
  ATTACHMENT_BLOB_RECORD_KIND,
  ATTACHMENT_MANIFEST_RECORD_KIND,
  ATTACHMENT_RECORD_KIND,
  decodeUtf8Attachment,
  emptyManifestFor,
  manifestAfterRemoval,
  manifestWithReference,
  parseStoredAttachmentManifest,
  parseStoredAttachmentMetadata,
  serializeAttachmentManifest,
  serializeAttachmentMetadata,
  updatedMetadataForState,
  validateAttachmentWrite,
} from './attachment-records.js';
import { SEARCH_AUDIT_RECORD_KIND, searchAuditRecordId } from './search-audit-records.js';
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
  filterSessionPage,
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
  getAll(query?: IdbKey): IdbRequestLike<unknown[]>;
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
  /** Injected opaque UUID generator for one-time legacy project migration. */
  readonly generateProjectId?: () => string;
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

interface AttachmentManifestRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly session_id: string;
}

interface AttachmentRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly attachment_id: string;
}

interface AttachmentBlobRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly attachment_id: string;
  readonly variant: string;
}

interface SearchAuditRecord extends EncryptedFields {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly turn_ref: string;
}

interface WorkspaceSnapshot {
  readonly document: WorkspaceDocument;
  readonly revision: number;
}

interface DecodedWorkspace {
  readonly document: WorkspaceDocument;
  readonly migrated: boolean;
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
export class IndexedDbStore
  implements WorkspaceRepository, SessionRepository, MemoryRepository, WorkspaceImportRepository
{
  private readonly factory: IdbFactoryLike;
  private readonly name: string;
  private readonly vault: Vault;
  private readonly encodeAad: RecordAadEncoder;
  private readonly generateProjectId: (() => string) | undefined;
  private database: IdbDatabaseLike | undefined;

  /** Encrypted global provider catalog (singleton). */
  readonly providerCatalog: ProviderCatalogRepository;
  /** Encrypted provider secrets keyed by opaque `SecretRef`. */
  readonly providerSecrets: ProviderSecretRepository;
  /** Encrypted attachment manifests, metadata, blobs and thumbnails. */
  readonly attachments: AttachmentRepository;
  /** Append-only encrypted redacted search-audit records. */
  readonly searchAudits: SearchAuditRepository;

  constructor(options: IndexedDbStoreOptions) {
    this.factory = options.factory;
    this.name = options.name;
    this.vault = options.vault;
    this.encodeAad = options.encodeAad;
    this.generateProjectId = options.generateProjectId;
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
    this.attachments = {
      putAttachment: (input) => this.putAttachment(input),
      getAttachment: (workspaceId, sessionId, attachmentId) =>
        this.getAttachment(workspaceId, sessionId, attachmentId),
      listAttachments: (workspaceId, sessionId) => this.listAttachments(workspaceId, sessionId),
      getManifest: (workspaceId, sessionId) => this.getAttachmentManifest(workspaceId, sessionId),
      readBlob: (workspaceId, sessionId, attachmentId, variant) =>
        this.readAttachmentBlob(workspaceId, sessionId, attachmentId, variant),
      transitionAttachment: (input) => this.transitionAttachment(input),
      commitSentAttachments: (input) => this.commitSentAttachments(input),
      cancelDraftAttachments: (input) => this.cancelDraftAttachments(input),
      cancelDraftAttachment: (input) => this.cancelDraftAttachment(input),
      deleteSessionAttachments: (workspaceId, sessionId) =>
        this.deleteSessionAttachmentsNow(workspaceId, sessionId),
      cleanupOrphanAttachments: () => this.cleanupOrphanAttachments(),
    };
    this.searchAudits = {
      appendSearchAudit: (input) => this.appendSearchAudit(input),
      listSearchAudits: (workspaceId, sessionId) => this.listSearchAudits(workspaceId, sessionId),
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
    const snapshot = await this.readWorkspaceSnapshot(workspaceId);
    return { document: snapshot.document, revision: snapshot.revision };
  }

  async list(): Promise<readonly StoredWorkspace[]> {
    const rows = await this.readOnly(['workspaces'], async (transaction) =>
      asWorkspaceRecords(await requestResult(transaction.objectStore('workspaces').getAll())),
    );
    const ids = rows
      .map((row) => row.workspace_id)
      .sort((left, right) => (left === right ? 0 : left < right ? -1 : 1));
    const workspaces: StoredWorkspace[] = [];
    for (const id of ids) {
      workspaces.push(await this.get(id));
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

  async updateWithSessionDeletions(
    document: WorkspaceDocument,
    expectedRevision: number,
    sessionIds: readonly string[],
  ): Promise<StoredWorkspace> {
    const parsed = this.parseWorkspace(document);
    const uniqueIds = [...new Set(sessionIds)];
    if (uniqueIds.some((id) => parsed.sessionIndex.some((entry) => entry.id === id))) {
      throw new Error('The workspace document still lists a session marked for deletion.');
    }
    const snapshot = await this.readWorkspaceSnapshot(parsed.workspace_id);
    if (snapshot.revision !== expectedRevision) {
      throw new Conflict(expectedRevision, snapshot.revision);
    }
    const indexed = new Set(snapshot.document.sessionIndex.map((entry) => entry.id));
    for (const id of uniqueIds) {
      if (!indexed.has(id)) {
        throw new NotFound('session');
      }
    }
    const revision = expectedRevision + 1;
    const sealed = await this.seal(
      WORKSPACE_RECORD_KIND,
      parsed.workspace_id,
      revision,
      JSON.stringify(parsed),
    );
    return this.readWrite(
      [
        'workspaces',
        'sessions',
        'attachment_manifests',
        'attachment_records',
        'attachment_blobs',
        'search_audits',
      ],
      async (transaction) => {
        const workspaces = transaction.objectStore('workspaces');
        const workspace = asWorkspaceRecord(
          await requestResult(workspaces.get(parsed.workspace_id)),
        );
        if (workspace === undefined) {
          throw new NotFound('workspace');
        }
        if (workspace.revision !== expectedRevision) {
          throw new Conflict(expectedRevision, workspace.revision);
        }
        const sessions = transaction.objectStore('sessions');
        for (const id of uniqueIds) {
          const record = asSessionRecord(
            await requestResult(sessions.get([parsed.workspace_id, id])),
          );
          if (record === undefined) {
            throw new NotFound('session');
          }
          await deleteSearchAuditSessionKeys(transaction, parsed.workspace_id, id);
          await deleteAttachmentSessionKeys(transaction, parsed.workspace_id, id);
          await requestResult(sessions.delete([parsed.workspace_id, id]));
        }
        await requestResult(workspaces.put({ workspace_id: parsed.workspace_id, ...sealed }));
        return { document: parsed, revision };
      },
    );
  }

  async delete(workspaceId: string, expectedRevision: number): Promise<void> {
    await this.readWrite(
      [
        'workspaces',
        'sessions',
        'memory',
        'attachment_manifests',
        'attachment_records',
        'attachment_blobs',
        'search_audits',
      ],
      async (transaction) => {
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
        const memoryKeys = await requestResult(
          memory.index('workspace_id').getAllKeys(workspaceId),
        );
        for (const key of memoryKeys) {
          await requestResult(memory.delete(key));
        }

        await deleteSearchAuditWorkspaceKeys(transaction, workspaceId);
        await deleteAttachmentWorkspaceKeys(transaction, workspaceId);
        await requestResult(workspaces.delete(workspaceId));
      },
    );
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

    const projectId = input.projectId ?? snapshot.document.defaultProjectId;
    const destination = snapshot.document.projects.find((project) => project.id === projectId);
    if (destination === undefined || destination.archived) {
      throw new Error('The session project destination is invalid.');
    }
    const entry: SessionIndexEntry = {
      id: input.sessionId,
      title,
      updatedAt: input.now,
      archived: false,
      projectId,
      ...(input.destination === undefined ? {} : { lastDestination: input.destination }),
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
    const index = filterSessionPage(await this.readIndex(workspaceId), page);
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
        entry: {
          ...entry,
          title,
          updatedAt: input.now,
          ...(input.destination === undefined ? {} : { lastDestination: input.destination }),
        },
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

    await this.readWrite(
      [
        'workspaces',
        'sessions',
        'attachment_manifests',
        'attachment_records',
        'attachment_blobs',
        'search_audits',
      ],
      async (transaction) => {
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
        await deleteSearchAuditSessionKeys(transaction, input.workspaceId, input.sessionId);
        await deleteAttachmentSessionKeys(transaction, input.workspaceId, input.sessionId);
        await requestResult(
          workspaces.put({ workspace_id: input.workspaceId, ...sealedWorkspace }),
        );
        await requestResult(sessions.delete([input.workspaceId, input.sessionId]));
      },
    );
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
  // Atomic workspace import (plan step 21)
  // -------------------------------------------------------------------------

  async commitImport(batch: WorkspaceImportBatch): Promise<WorkspaceImportCommitResult> {
    const workspaceId = batch.workspaceId ?? batch.workspace?.document.workspace_id;
    const hasScopedRows =
      (batch.sessions?.length ?? 0) > 0 ||
      (batch.memories?.length ?? 0) > 0 ||
      (batch.attachments?.length ?? 0) > 0;
    if (hasScopedRows && workspaceId === undefined) {
      throw new Error('The import batch needs a target workspace id.');
    }
    if (
      batch.workspace !== undefined &&
      workspaceId !== undefined &&
      batch.workspace.document.workspace_id !== workspaceId
    ) {
      throw new Error('The import workspace id does not match the batch.');
    }
    const targetWorkspaceId = workspaceId!;

    // All validation and crypto run before the transaction: awaiting crypto
    // inside an IndexedDB transaction would let it auto-commit.
    let workspaceDocument: WorkspaceDocument | undefined;
    let workspaceRevision = 1;
    let workspaceSealed: EncryptedFields | undefined;
    if (batch.workspace !== undefined) {
      workspaceDocument = this.parseWorkspace(batch.workspace.document);
      if (batch.workspace.mode === 'update') {
        if (batch.workspace.expectedRevision === undefined) {
          throw new Error('A workspace import update needs an expected revision.');
        }
        workspaceRevision = batch.workspace.expectedRevision + 1;
      }
      workspaceSealed = await this.seal(
        WORKSPACE_RECORD_KIND,
        workspaceDocument.workspace_id,
        workspaceRevision,
        JSON.stringify(workspaceDocument),
      );
    }
    const sessionSealed: { readonly sessionId: string; readonly sealed: EncryptedFields }[] = [];
    for (const session of batch.sessions ?? []) {
      this.parsePayload(session.payload);
      sessionSealed.push({
        sessionId: session.sessionId,
        sealed: await this.seal(
          SESSION_RECORD_KIND,
          sessionRecordId(targetWorkspaceId, session.sessionId),
          1,
          session.payload,
        ),
      });
    }
    const memorySealed: { readonly memoryId: string; readonly sealed: EncryptedFields }[] = [];
    for (const memory of batch.memories ?? []) {
      memorySealed.push({
        memoryId: memory.memoryId,
        sealed: await this.seal(
          MEMORY_RECORD_KIND,
          memoryRecordId(targetWorkspaceId, memory.memoryId),
          1,
          memory.document,
        ),
      });
    }
    const attachmentPrepared: {
      readonly sessionId: string;
      readonly attachmentId: string;
      readonly record: EncryptedFields;
      readonly original: EncryptedFields;
      readonly thumbnail: EncryptedFields | null;
    }[] = [];
    const manifestInputs = new Map<string, AttachmentManifest>();
    for (const attachment of batch.attachments ?? []) {
      if (attachment.metadata.attachmentId !== attachment.attachmentId) {
        throw new Error('The attachment id does not match its metadata.');
      }
      const thumbnail = attachment.thumbnail ?? null;
      validateAttachmentWrite(attachment.metadata, attachment.original, thumbnail);
      const baseManifest =
        manifestInputs.get(attachment.sessionId) ??
        emptyManifestFor(targetWorkspaceId, attachment.sessionId);
      manifestInputs.set(
        attachment.sessionId,
        manifestWithReference(
          baseManifest,
          targetWorkspaceId,
          attachment.sessionId,
          attachment.metadata,
        ),
      );
      attachmentPrepared.push({
        sessionId: attachment.sessionId,
        attachmentId: attachment.attachmentId,
        record: await this.seal(
          ATTACHMENT_RECORD_KIND,
          attachmentRecordId(targetWorkspaceId, attachment.sessionId, attachment.attachmentId),
          1,
          serializeAttachmentMetadata(attachment.metadata),
        ),
        original: await this.sealBytes(
          ATTACHMENT_BLOB_RECORD_KIND,
          attachmentBlobRecordId(
            targetWorkspaceId,
            attachment.sessionId,
            attachment.attachmentId,
            'original',
          ),
          1,
          attachment.original,
        ),
        thumbnail:
          thumbnail === null
            ? null
            : await this.sealBytes(
                ATTACHMENT_BLOB_RECORD_KIND,
                attachmentBlobRecordId(
                  targetWorkspaceId,
                  attachment.sessionId,
                  attachment.attachmentId,
                  'thumbnail',
                ),
                1,
                thumbnail,
              ),
      });
    }
    const manifestsPrepared: {
      readonly sessionId: string;
      readonly sealed: EncryptedFields;
    }[] = [];
    for (const [sessionId, manifest] of manifestInputs) {
      manifestsPrepared.push({
        sessionId,
        sealed: await this.seal(
          ATTACHMENT_MANIFEST_RECORD_KIND,
          attachmentManifestRecordId(targetWorkspaceId, sessionId),
          1,
          serializeAttachmentManifest(manifest),
        ),
      });
    }
    let catalogPrepared:
      | {
          readonly catalog: ConfigCatalog;
          readonly revision: number;
          readonly sealed: EncryptedFields;
        }
      | undefined;
    if (batch.catalog !== undefined) {
      const catalog = this.parseCatalog(batch.catalog.catalog);
      const revision =
        batch.catalog.expectedRevision === null ? 1 : batch.catalog.expectedRevision + 1;
      catalogPrepared = {
        catalog,
        revision,
        sealed: await this.seal(
          PROVIDER_CATALOG_RECORD_KIND,
          PROVIDER_CATALOG_SCOPE,
          revision,
          JSON.stringify(catalog),
        ),
      };
    }

    let workspaceResult: StoredWorkspace | undefined;
    let catalogResult: StoredProviderCatalog | undefined;
    await this.readWrite(
      [
        'workspaces',
        'sessions',
        'memory',
        'attachment_manifests',
        'attachment_records',
        'attachment_blobs',
        'provider_catalog',
      ],
      async (transaction) => {
        const workspaces = transaction.objectStore('workspaces');
        if (
          batch.workspace !== undefined &&
          workspaceSealed !== undefined &&
          workspaceDocument !== undefined
        ) {
          const existing = asWorkspaceRecord(
            await requestResult(workspaces.get(workspaceDocument.workspace_id)),
          );
          if (batch.workspace.mode === 'create') {
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
          } else {
            const expected = batch.workspace.expectedRevision;
            if (existing === undefined) {
              throw new NotFound('workspace');
            }
            if (existing.revision !== expected) {
              throw new Conflict(expected, existing.revision);
            }
          }
          await requestResult(
            workspaces.put({
              workspace_id: workspaceDocument.workspace_id,
              ...workspaceSealed,
              revision: workspaceRevision,
            }),
          );
          workspaceResult = { document: workspaceDocument, revision: workspaceRevision };
        }
        if (sessionSealed.length > 0) {
          const workspaceRecord = asWorkspaceRecord(
            await requestResult(workspaces.get(targetWorkspaceId)),
          );
          if (workspaceRecord === undefined) {
            throw new NotFound('workspace');
          }
          const sessions = transaction.objectStore('sessions');
          for (const session of sessionSealed) {
            const existing = asSessionRecord(
              await requestResult(sessions.get([targetWorkspaceId, session.sessionId])),
            );
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
            await requestResult(
              sessions.put({
                workspace_id: targetWorkspaceId,
                session_id: session.sessionId,
                ...session.sealed,
              }),
            );
          }
        }
        if (memorySealed.length > 0) {
          const workspaceRecord = asWorkspaceRecord(
            await requestResult(workspaces.get(targetWorkspaceId)),
          );
          if (workspaceRecord === undefined) {
            throw new NotFound('workspace');
          }
          const memory = transaction.objectStore('memory');
          for (const entry of memorySealed) {
            const existing = asMemoryRecord(await requestResult(memory.get(entry.memoryId)));
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
            await requestResult(
              memory.put({
                memory_id: entry.memoryId,
                workspace_id: targetWorkspaceId,
                ...entry.sealed,
              }),
            );
          }
        }
        if (attachmentPrepared.length > 0) {
          const workspaceRecord = asWorkspaceRecord(
            await requestResult(workspaces.get(targetWorkspaceId)),
          );
          if (workspaceRecord === undefined) {
            throw new NotFound('workspace');
          }
          const sessions = transaction.objectStore('sessions');
          const manifests = transaction.objectStore('attachment_manifests');
          const records = transaction.objectStore('attachment_records');
          const blobs = transaction.objectStore('attachment_blobs');
          for (const attachment of attachmentPrepared) {
            const session = await requestResult(
              sessions.get([targetWorkspaceId, attachment.sessionId]),
            );
            if (session === undefined) {
              throw new NotFound('session');
            }
            const existing = asAttachmentRecord(
              await requestResult(
                records.get([targetWorkspaceId, attachment.sessionId, attachment.attachmentId]),
              ),
            );
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
            await requestResult(
              records.put({
                workspace_id: targetWorkspaceId,
                session_id: attachment.sessionId,
                attachment_id: attachment.attachmentId,
                ...attachment.record,
              }),
            );
            await requestResult(
              blobs.put({
                workspace_id: targetWorkspaceId,
                session_id: attachment.sessionId,
                attachment_id: attachment.attachmentId,
                variant: 'original',
                ...attachment.original,
              }),
            );
            if (attachment.thumbnail !== null) {
              await requestResult(
                blobs.put({
                  workspace_id: targetWorkspaceId,
                  session_id: attachment.sessionId,
                  attachment_id: attachment.attachmentId,
                  variant: 'thumbnail',
                  ...attachment.thumbnail,
                }),
              );
            }
          }
          for (const prepared of manifestsPrepared) {
            const existing = asAttachmentManifestRecord(
              await requestResult(manifests.get([targetWorkspaceId, prepared.sessionId])),
            );
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
            await requestResult(
              manifests.put({
                workspace_id: targetWorkspaceId,
                session_id: prepared.sessionId,
                ...prepared.sealed,
              }),
            );
          }
        }
        if (batch.catalog !== undefined && catalogPrepared !== undefined) {
          const store = transaction.objectStore('provider_catalog');
          const existing = asProviderCatalogRecord(
            await requestResult(store.get(PROVIDER_CATALOG_SCOPE)),
          );
          if (batch.catalog.expectedRevision === null) {
            if (existing !== undefined) {
              throw new Conflict(undefined, existing.revision);
            }
          } else if (
            existing === undefined ||
            existing.revision !== batch.catalog.expectedRevision
          ) {
            throw new Conflict(batch.catalog.expectedRevision, existing?.revision);
          }
          await requestResult(
            store.put({
              scope: PROVIDER_CATALOG_SCOPE,
              ...catalogPrepared.sealed,
              revision: catalogPrepared.revision,
            }),
          );
          catalogResult = {
            catalog: catalogPrepared.catalog,
            revision: catalogPrepared.revision,
          };
        }
      },
    );
    return {
      ...(workspaceResult === undefined ? {} : { workspace: workspaceResult }),
      sessionIds: (batch.sessions ?? []).map((session) => session.sessionId),
      memoryIds: (batch.memories ?? []).map((memory) => memory.memoryId),
      attachmentIds: (batch.attachments ?? []).map((attachment) => attachment.attachmentId),
      ...(catalogResult === undefined ? {} : { catalog: catalogResult }),
    };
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
  // Search audits
  // -------------------------------------------------------------------------

  private validateSearchAuditInput(input: AppendSearchAuditInput): void {
    if (
      typeof input.workspaceId !== 'string' ||
      input.workspaceId.length === 0 ||
      input.workspaceId.length > 128 ||
      typeof input.sessionId !== 'string' ||
      input.sessionId.length === 0 ||
      input.sessionId.length > 128 ||
      !isWebSearchAuditEvent(input.event) ||
      input.event.sessionRef !== input.sessionId
    ) {
      throw new Error('The search audit event is invalid.');
    }
  }

  private async appendSearchAudit(input: AppendSearchAuditInput): Promise<StoredSearchAudit> {
    this.validateSearchAuditInput(input);
    const revision = 1;
    const sealed = await this.seal(
      SEARCH_AUDIT_RECORD_KIND,
      searchAuditRecordId(input.workspaceId, input.sessionId, input.event.turnRef),
      revision,
      JSON.stringify(input.event),
    );
    await this.readWrite(['workspaces', 'sessions', 'search_audits'], async (transaction) => {
      const workspace = asWorkspaceRecord(
        await requestResult(transaction.objectStore('workspaces').get(input.workspaceId)),
      );
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      const session = await requestResult(
        transaction.objectStore('sessions').get([input.workspaceId, input.sessionId]),
      );
      if (session === undefined) {
        throw new NotFound('session');
      }
      const audits = transaction.objectStore('search_audits');
      const existing = asSearchAuditRecord(
        await requestResult(audits.get([input.workspaceId, input.sessionId, input.event.turnRef])),
      );
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      await requestResult(
        audits.put({
          workspace_id: input.workspaceId,
          session_id: input.sessionId,
          turn_ref: input.event.turnRef,
          ...sealed,
        }),
      );
    });
    return {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      event: input.event,
      revision,
    };
  }

  private async openSearchAudit(row: SearchAuditRecord): Promise<StoredSearchAudit> {
    const text = decodeUtf8(
      await this.openBytes(
        SEARCH_AUDIT_RECORD_KIND,
        searchAuditRecordId(row.workspace_id, row.session_id, row.turn_ref),
        row,
      ),
    );
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new Error('The search audit record is invalid.');
    }
    if (
      !isWebSearchAuditEvent(json) ||
      json.sessionRef !== row.session_id ||
      json.turnRef !== row.turn_ref
    ) {
      throw new Error('The search audit record is invalid.');
    }
    return {
      workspaceId: row.workspace_id,
      sessionId: row.session_id,
      event: json,
      revision: row.revision,
    };
  }

  private async listSearchAudits(
    workspaceId: string,
    sessionId?: string,
  ): Promise<readonly StoredSearchAudit[]> {
    const rows = await this.readOnly(['search_audits'], async (transaction) => {
      const store = transaction.objectStore('search_audits');
      const request =
        sessionId === undefined
          ? store.index('workspace_id').getAll(workspaceId)
          : store.index('session').getAll([workspaceId, sessionId]);
      return asSearchAuditRecords(await requestResult(request));
    });
    rows.sort((left, right) => {
      const sessionOrder =
        left.session_id < right.session_id ? -1 : left.session_id > right.session_id ? 1 : 0;
      if (sessionOrder !== 0) return sessionOrder;
      return left.turn_ref < right.turn_ref ? -1 : left.turn_ref > right.turn_ref ? 1 : 0;
    });
    const audits: StoredSearchAudit[] = [];
    for (const row of rows) {
      audits.push(await this.openSearchAudit(row));
    }
    return audits;
  }

  // -------------------------------------------------------------------------
  // Attachments
  // -------------------------------------------------------------------------

  private async openAttachmentRecord(row: AttachmentRecord): Promise<StoredAttachment> {
    const text = decodeUtf8Attachment(
      await this.openBytes(
        ATTACHMENT_RECORD_KIND,
        attachmentRecordId(row.workspace_id, row.session_id, row.attachment_id),
        row,
      ),
    );
    const metadata = parseStoredAttachmentMetadata(text);
    if (metadata.attachmentId !== row.attachment_id) {
      throw new Error('The attachment metadata is invalid.');
    }
    return {
      workspaceId: row.workspace_id,
      sessionId: row.session_id,
      metadata,
      revision: row.revision,
    };
  }

  private async openAttachmentManifest(
    row: AttachmentManifestRecord,
  ): Promise<StoredAttachmentManifest> {
    const text = decodeUtf8Attachment(
      await this.openBytes(
        ATTACHMENT_MANIFEST_RECORD_KIND,
        attachmentManifestRecordId(row.workspace_id, row.session_id),
        row,
      ),
    );
    const manifest = parseStoredAttachmentManifest(text);
    if (manifest.workspaceId !== row.workspace_id || manifest.sessionId !== row.session_id) {
      throw new Error('The attachment manifest is invalid.');
    }
    return { manifest, revision: row.revision };
  }

  private async readAttachmentManifestRow(
    workspaceId: string,
    sessionId: string,
  ): Promise<AttachmentManifestRecord | undefined> {
    return this.readOnly(['attachment_manifests'], async (transaction) =>
      asAttachmentManifestRecord(
        await requestResult(
          transaction.objectStore('attachment_manifests').get([workspaceId, sessionId]),
        ),
      ),
    );
  }

  private async readAttachmentRecordRow(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
  ): Promise<AttachmentRecord | undefined> {
    return this.readOnly(['attachment_records'], async (transaction) =>
      asAttachmentRecord(
        await requestResult(
          transaction.objectStore('attachment_records').get([workspaceId, sessionId, attachmentId]),
        ),
      ),
    );
  }

  private async readAttachmentRecordRows(
    workspaceId: string,
    sessionId: string,
  ): Promise<AttachmentRecord[]> {
    return this.readOnly(['attachment_records'], async (transaction) =>
      asAttachmentRecords(
        await requestResult(
          transaction
            .objectStore('attachment_records')
            .index('session')
            .getAll([workspaceId, sessionId]),
        ),
      ),
    );
  }

  private async deleteSessionAttachmentsNow(workspaceId: string, sessionId: string): Promise<void> {
    await this.readWrite(
      ['attachment_manifests', 'attachment_records', 'attachment_blobs'],
      async (transaction) => {
        await deleteAttachmentSessionKeys(transaction, workspaceId, sessionId);
      },
    );
  }

  private async putAttachment(input: PutAttachmentInput): Promise<StoredAttachmentWrite> {
    const thumbnail = input.thumbnail ?? null;
    validateAttachmentWrite(input.metadata, input.original, thumbnail);
    const manifestRow = await this.readAttachmentManifestRow(input.workspaceId, input.sessionId);
    let manifest: AttachmentManifest;
    let manifestRevision: number;
    if (manifestRow === undefined) {
      if (input.expectedManifestRevision !== null) {
        throw new Conflict(input.expectedManifestRevision, undefined);
      }
      manifest = emptyManifestFor(input.workspaceId, input.sessionId);
      manifestRevision = 1;
    } else {
      if (
        input.expectedManifestRevision === null ||
        manifestRow.revision !== input.expectedManifestRevision
      ) {
        throw new Conflict(input.expectedManifestRevision ?? undefined, manifestRow.revision);
      }
      manifest = (await this.openAttachmentManifest(manifestRow)).manifest;
      manifestRevision = manifestRow.revision + 1;
    }
    const nextManifest = manifestWithReference(
      manifest,
      input.workspaceId,
      input.sessionId,
      input.metadata,
    );
    const sealedManifest = await this.seal(
      ATTACHMENT_MANIFEST_RECORD_KIND,
      attachmentManifestRecordId(input.workspaceId, input.sessionId),
      manifestRevision,
      serializeAttachmentManifest(nextManifest),
    );
    const sealedRecord = await this.seal(
      ATTACHMENT_RECORD_KIND,
      attachmentRecordId(input.workspaceId, input.sessionId, input.metadata.attachmentId),
      1,
      serializeAttachmentMetadata(input.metadata),
    );
    const sealedOriginal = await this.sealBytes(
      ATTACHMENT_BLOB_RECORD_KIND,
      attachmentBlobRecordId(
        input.workspaceId,
        input.sessionId,
        input.metadata.attachmentId,
        'original',
      ),
      1,
      input.original,
    );
    const sealedThumbnail =
      thumbnail === null
        ? null
        : await this.sealBytes(
            ATTACHMENT_BLOB_RECORD_KIND,
            attachmentBlobRecordId(
              input.workspaceId,
              input.sessionId,
              input.metadata.attachmentId,
              'thumbnail',
            ),
            1,
            thumbnail,
          );

    await this.readWrite(
      ['workspaces', 'sessions', 'attachment_manifests', 'attachment_records', 'attachment_blobs'],
      async (transaction) => {
        const workspace = asWorkspaceRecord(
          await requestResult(transaction.objectStore('workspaces').get(input.workspaceId)),
        );
        if (workspace === undefined) {
          throw new NotFound('workspace');
        }
        const session = await requestResult(
          transaction.objectStore('sessions').get([input.workspaceId, input.sessionId]),
        );
        if (session === undefined) {
          throw new NotFound('session');
        }
        const records = transaction.objectStore('attachment_records');
        const existing = asAttachmentRecord(
          await requestResult(
            records.get([input.workspaceId, input.sessionId, input.metadata.attachmentId]),
          ),
        );
        if (existing !== undefined) {
          throw new Conflict(undefined, existing.revision);
        }
        const manifests = transaction.objectStore('attachment_manifests');
        const currentManifest = asAttachmentManifestRecord(
          await requestResult(manifests.get([input.workspaceId, input.sessionId])),
        );
        if (manifestRow === undefined) {
          if (currentManifest !== undefined) {
            throw new Conflict(undefined, currentManifest.revision);
          }
          await requestResult(
            manifests.put({
              workspace_id: input.workspaceId,
              session_id: input.sessionId,
              ...sealedManifest,
            }),
          );
        } else {
          if (currentManifest === undefined || currentManifest.revision !== manifestRow.revision) {
            throw new Conflict(manifestRow.revision, currentManifest?.revision);
          }
          await requestResult(
            manifests.put({
              workspace_id: input.workspaceId,
              session_id: input.sessionId,
              ...sealedManifest,
            }),
          );
        }
        await requestResult(
          records.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            attachment_id: input.metadata.attachmentId,
            ...sealedRecord,
          }),
        );
        const blobs = transaction.objectStore('attachment_blobs');
        await requestResult(
          blobs.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            attachment_id: input.metadata.attachmentId,
            variant: 'original',
            ...sealedOriginal,
          }),
        );
        if (sealedThumbnail !== null) {
          await requestResult(
            blobs.put({
              workspace_id: input.workspaceId,
              session_id: input.sessionId,
              attachment_id: input.metadata.attachmentId,
              variant: 'thumbnail',
              ...sealedThumbnail,
            }),
          );
        }
      },
    );
    return {
      attachment: {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        metadata: input.metadata,
        revision: 1,
      },
      manifest: { manifest: nextManifest, revision: manifestRevision },
    };
  }

  private async getAttachment(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
  ): Promise<StoredAttachment> {
    const row = await this.readAttachmentRecordRow(workspaceId, sessionId, attachmentId);
    if (row === undefined) {
      throw new NotFound('attachment');
    }
    return this.openAttachmentRecord(row);
  }

  private async listAttachments(
    workspaceId: string,
    sessionId: string,
  ): Promise<readonly StoredAttachment[]> {
    const rows = await this.readAttachmentRecordRows(workspaceId, sessionId);
    const attachments: StoredAttachment[] = [];
    for (const row of rows) {
      attachments.push(await this.openAttachmentRecord(row));
    }
    return attachments.sort((left, right) => {
      if (left.metadata.createdAt !== right.metadata.createdAt) {
        return left.metadata.createdAt < right.metadata.createdAt ? -1 : 1;
      }
      return left.metadata.attachmentId.localeCompare(right.metadata.attachmentId);
    });
  }

  private async getAttachmentManifest(
    workspaceId: string,
    sessionId: string,
  ): Promise<StoredAttachmentManifest | null> {
    const row = await this.readAttachmentManifestRow(workspaceId, sessionId);
    return row === undefined ? null : this.openAttachmentManifest(row);
  }

  private async readAttachmentBlob(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
    variant: AttachmentBlobVariant,
  ): Promise<Uint8Array> {
    const row = await this.readOnly(['attachment_blobs'], async (transaction) =>
      asAttachmentBlobRecord(
        await requestResult(
          transaction
            .objectStore('attachment_blobs')
            .get([workspaceId, sessionId, attachmentId, variant]),
        ),
      ),
    );
    if (row === undefined) {
      throw new NotFound('attachment-blob');
    }
    return this.openBytes(
      ATTACHMENT_BLOB_RECORD_KIND,
      attachmentBlobRecordId(workspaceId, sessionId, attachmentId, variant),
      row,
    );
  }

  private async transitionAttachment(
    input: TransitionAttachmentInput,
  ): Promise<StoredAttachmentWrite> {
    const row = await this.readAttachmentRecordRow(
      input.workspaceId,
      input.sessionId,
      input.attachmentId,
    );
    if (row === undefined) {
      throw new NotFound('attachment');
    }
    if (row.revision !== input.expectedRevision) {
      throw new Conflict(input.expectedRevision, row.revision);
    }
    const current = await this.openAttachmentRecord(row);
    if (!canTransitionAttachment(current.metadata.state, input.nextState)) {
      throw new Error('Invalid attachment state transition.');
    }
    const nextMetadata = updatedMetadataForState(
      current.metadata,
      input.nextState,
      input.now,
      current.metadata.hasThumbnail,
    );
    const nextRevision = row.revision + 1;
    const manifestRow = await this.readAttachmentManifestRow(input.workspaceId, input.sessionId);
    if (manifestRow === undefined) {
      throw new NotFound('attachment-manifest');
    }
    const currentManifest = await this.openAttachmentManifest(manifestRow);
    const nextManifest = manifestWithReference(
      currentManifest.manifest,
      input.workspaceId,
      input.sessionId,
      nextMetadata,
    );
    const manifestRevision = manifestRow.revision + 1;
    const sealedRecord = await this.seal(
      ATTACHMENT_RECORD_KIND,
      attachmentRecordId(input.workspaceId, input.sessionId, input.attachmentId),
      nextRevision,
      serializeAttachmentMetadata(nextMetadata),
    );
    const sealedManifest = await this.seal(
      ATTACHMENT_MANIFEST_RECORD_KIND,
      attachmentManifestRecordId(input.workspaceId, input.sessionId),
      manifestRevision,
      serializeAttachmentManifest(nextManifest),
    );
    await this.readWrite(
      ['attachment_records', 'attachment_manifests', 'attachment_blobs'],
      async (transaction) => {
        const records = transaction.objectStore('attachment_records');
        const currentRecord = asAttachmentRecord(
          await requestResult(
            records.get([input.workspaceId, input.sessionId, input.attachmentId]),
          ),
        );
        if (currentRecord === undefined) {
          throw new NotFound('attachment');
        }
        if (currentRecord.revision !== input.expectedRevision) {
          throw new Conflict(input.expectedRevision, currentRecord.revision);
        }
        const manifests = transaction.objectStore('attachment_manifests');
        const currentManifestRow = asAttachmentManifestRecord(
          await requestResult(manifests.get([input.workspaceId, input.sessionId])),
        );
        if (currentManifestRow === undefined) {
          throw new NotFound('attachment-manifest');
        }
        if (currentManifestRow.revision !== manifestRow.revision) {
          throw new Conflict(manifestRow.revision, currentManifestRow.revision);
        }
        await requestResult(
          records.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            attachment_id: input.attachmentId,
            ...sealedRecord,
          }),
        );
        await requestResult(
          manifests.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            ...sealedManifest,
          }),
        );
        if (input.nextState === 'removed') {
          const blobs = transaction.objectStore('attachment_blobs');
          await requestResult(
            blobs.delete([input.workspaceId, input.sessionId, input.attachmentId, 'original']),
          );
          await requestResult(
            blobs.delete([input.workspaceId, input.sessionId, input.attachmentId, 'thumbnail']),
          );
        }
      },
    );
    return {
      attachment: {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        metadata: nextMetadata,
        revision: nextRevision,
      },
      manifest: { manifest: nextManifest, revision: manifestRevision },
    };
  }

  private async commitSentAttachments(input: CommitSentAttachmentsInput): Promise<{
    readonly attachments: readonly StoredAttachment[];
    readonly manifest: StoredAttachmentManifest;
  }> {
    const manifestRow = await this.readAttachmentManifestRow(input.workspaceId, input.sessionId);
    if (manifestRow === undefined) {
      throw new NotFound('attachment-manifest');
    }
    const currentManifest = await this.openAttachmentManifest(manifestRow);
    let nextManifest = currentManifest.manifest;
    const updates: Array<{
      readonly row: AttachmentRecord;
      readonly metadata: AttachmentMetadata;
      readonly revision: number;
      readonly sealed: EncryptedFields;
    }> = [];
    for (const requested of input.attachments) {
      const row = await this.readAttachmentRecordRow(
        input.workspaceId,
        input.sessionId,
        requested.attachmentId,
      );
      if (row === undefined) {
        throw new NotFound('attachment');
      }
      if (row.revision !== requested.expectedRevision) {
        throw new Conflict(requested.expectedRevision, row.revision);
      }
      const current = await this.openAttachmentRecord(row);
      if (explicitSendSequence(current.metadata.state) === null) {
        throw new Error('Invalid attachment state transition.');
      }
      const nextMetadata = updatedMetadataForState(
        current.metadata,
        'retained',
        input.sentAt,
        current.metadata.hasThumbnail,
      );
      const revision = row.revision + 1;
      const sealed = await this.seal(
        ATTACHMENT_RECORD_KIND,
        attachmentRecordId(input.workspaceId, input.sessionId, requested.attachmentId),
        revision,
        serializeAttachmentMetadata(nextMetadata),
      );
      nextManifest = manifestWithReference(
        nextManifest,
        input.workspaceId,
        input.sessionId,
        nextMetadata,
      );
      updates.push({ row, metadata: nextMetadata, revision, sealed });
    }
    const manifestRevision = manifestRow.revision + 1;
    const sealedManifest =
      updates.length === 0
        ? null
        : await this.seal(
            ATTACHMENT_MANIFEST_RECORD_KIND,
            attachmentManifestRecordId(input.workspaceId, input.sessionId),
            manifestRevision,
            serializeAttachmentManifest(nextManifest),
          );
    await this.readWrite(['attachment_records', 'attachment_manifests'], async (transaction) => {
      const manifests = transaction.objectStore('attachment_manifests');
      const currentManifestRow = asAttachmentManifestRecord(
        await requestResult(manifests.get([input.workspaceId, input.sessionId])),
      );
      if (currentManifestRow === undefined) {
        throw new NotFound('attachment-manifest');
      }
      if (currentManifestRow.revision !== manifestRow.revision) {
        throw new Conflict(manifestRow.revision, currentManifestRow.revision);
      }
      const records = transaction.objectStore('attachment_records');
      for (const update of updates) {
        const currentRecord = asAttachmentRecord(
          await requestResult(
            records.get([input.workspaceId, input.sessionId, update.metadata.attachmentId]),
          ),
        );
        if (currentRecord === undefined) {
          throw new NotFound('attachment');
        }
        if (currentRecord.revision !== update.row.revision) {
          throw new Conflict(update.row.revision, currentRecord.revision);
        }
        await requestResult(
          records.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            attachment_id: update.metadata.attachmentId,
            ...update.sealed,
          }),
        );
      }
      if (sealedManifest !== null) {
        await requestResult(
          manifests.put({
            workspace_id: input.workspaceId,
            session_id: input.sessionId,
            ...sealedManifest,
          }),
        );
      }
    });
    return {
      attachments: updates.map((update) => ({
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        metadata: update.metadata,
        revision: update.revision,
      })),
      manifest:
        sealedManifest === null
          ? currentManifest
          : { manifest: nextManifest, revision: manifestRevision },
    };
  }

  private async cancelDraftAttachment(input: CancelDraftAttachmentInput): Promise<{
    readonly deletedId: string;
    readonly manifest: StoredAttachmentManifest | null;
  }> {
    const row = await this.readAttachmentRecordRow(
      input.workspaceId,
      input.sessionId,
      input.attachmentId,
    );
    if (row === undefined) {
      throw new NotFound('attachment');
    }
    if (row.revision !== input.expectedRevision) {
      throw new Conflict(input.expectedRevision, row.revision);
    }
    const current = await this.openAttachmentRecord(row);
    const removableDraft =
      isDraftAttachmentState(current.metadata.state) ||
      (current.metadata.state === 'removed' && current.metadata.sentAt === undefined);
    if (!removableDraft) {
      throw new Error('Attachment is not a draft.');
    }
    const manifestRow = await this.readAttachmentManifestRow(input.workspaceId, input.sessionId);
    let nextManifest: AttachmentManifest | null =
      manifestRow === undefined ? null : (await this.openAttachmentManifest(manifestRow)).manifest;
    let manifestRevision = 0;
    let sealedManifest: EncryptedFields | null = null;
    let deleteManifest = false;
    if (manifestRow !== undefined && nextManifest !== null) {
      const updated = manifestAfterRemoval(nextManifest, input.attachmentId);
      if (updated.entries.length === 0) {
        deleteManifest = true;
        nextManifest = updated;
      } else {
        manifestRevision = manifestRow.revision + 1;
        sealedManifest = await this.seal(
          ATTACHMENT_MANIFEST_RECORD_KIND,
          attachmentManifestRecordId(input.workspaceId, input.sessionId),
          manifestRevision,
          serializeAttachmentManifest(updated),
        );
        nextManifest = updated;
      }
    }
    let resultManifest: StoredAttachmentManifest | null = null;
    await this.readWrite(
      ['attachment_records', 'attachment_manifests', 'attachment_blobs'],
      async (transaction) => {
        const records = transaction.objectStore('attachment_records');
        const currentRecord = asAttachmentRecord(
          await requestResult(
            records.get([input.workspaceId, input.sessionId, input.attachmentId]),
          ),
        );
        if (currentRecord === undefined) {
          throw new NotFound('attachment');
        }
        if (currentRecord.revision !== input.expectedRevision) {
          throw new Conflict(input.expectedRevision, currentRecord.revision);
        }
        const manifests = transaction.objectStore('attachment_manifests');
        const currentManifestRow = asAttachmentManifestRecord(
          await requestResult(manifests.get([input.workspaceId, input.sessionId])),
        );
        if (manifestRow !== undefined) {
          if (
            currentManifestRow === undefined ||
            currentManifestRow.revision !== manifestRow.revision
          ) {
            throw new Conflict(manifestRow.revision, currentManifestRow?.revision);
          }
        } else if (currentManifestRow !== undefined) {
          throw new Conflict(undefined, currentManifestRow.revision);
        }
        const blobs = transaction.objectStore('attachment_blobs');
        await requestResult(
          blobs.delete([input.workspaceId, input.sessionId, input.attachmentId, 'original']),
        );
        await requestResult(
          blobs.delete([input.workspaceId, input.sessionId, input.attachmentId, 'thumbnail']),
        );
        await requestResult(
          records.delete([input.workspaceId, input.sessionId, input.attachmentId]),
        );
        if (manifestRow !== undefined) {
          if (deleteManifest) {
            await requestResult(manifests.delete([input.workspaceId, input.sessionId]));
            resultManifest = null;
          } else if (sealedManifest !== null && nextManifest !== null) {
            await requestResult(
              manifests.put({
                workspace_id: input.workspaceId,
                session_id: input.sessionId,
                ...sealedManifest,
              }),
            );
            resultManifest = { manifest: nextManifest, revision: manifestRevision };
          }
        }
      },
    );
    return { deletedId: input.attachmentId, manifest: resultManifest };
  }

  private async cancelDraftAttachments(input: CancelDraftAttachmentsInput): Promise<{
    readonly deletedIds: readonly string[];
    readonly manifest: StoredAttachmentManifest | null;
  }> {
    const manifestRow = await this.readAttachmentManifestRow(input.workspaceId, input.sessionId);
    const currentManifest =
      manifestRow === undefined ? null : await this.openAttachmentManifest(manifestRow);
    const rows = await this.readAttachmentRecordRows(input.workspaceId, input.sessionId);
    const draftRows: Array<{
      readonly row: AttachmentRecord;
      readonly metadata: AttachmentMetadata;
    }> = [];
    let nextManifest = currentManifest?.manifest ?? null;
    for (const row of rows) {
      const current = await this.openAttachmentRecord(row);
      const removableDraft =
        isDraftAttachmentState(current.metadata.state) ||
        (current.metadata.state === 'removed' && current.metadata.sentAt === undefined);
      if (!removableDraft) {
        continue;
      }
      draftRows.push({ row, metadata: current.metadata });
      if (nextManifest !== null) {
        nextManifest = manifestAfterRemoval(nextManifest, row.attachment_id);
      }
    }
    if (draftRows.length === 0) {
      return { deletedIds: [], manifest: currentManifest };
    }
    const deleteManifest = nextManifest === null || nextManifest.entries.length === 0;
    const manifestRevision = manifestRow === undefined ? 0 : manifestRow.revision + 1;
    const sealedManifest =
      deleteManifest || nextManifest === null || manifestRow === undefined
        ? null
        : await this.seal(
            ATTACHMENT_MANIFEST_RECORD_KIND,
            attachmentManifestRecordId(input.workspaceId, input.sessionId),
            manifestRevision,
            serializeAttachmentManifest(nextManifest),
          );
    await this.readWrite(
      ['attachment_records', 'attachment_manifests', 'attachment_blobs'],
      async (transaction) => {
        const manifests = transaction.objectStore('attachment_manifests');
        const currentManifestRow = asAttachmentManifestRecord(
          await requestResult(manifests.get([input.workspaceId, input.sessionId])),
        );
        if (manifestRow !== undefined) {
          if (
            currentManifestRow === undefined ||
            currentManifestRow.revision !== manifestRow.revision
          ) {
            throw new Conflict(manifestRow.revision, currentManifestRow?.revision);
          }
        } else if (currentManifestRow !== undefined) {
          throw new Conflict(undefined, currentManifestRow.revision);
        }
        const records = transaction.objectStore('attachment_records');
        const blobs = transaction.objectStore('attachment_blobs');
        for (const draft of draftRows) {
          const currentRecord = asAttachmentRecord(
            await requestResult(
              records.get([input.workspaceId, input.sessionId, draft.row.attachment_id]),
            ),
          );
          if (currentRecord === undefined) {
            throw new NotFound('attachment');
          }
          if (currentRecord.revision !== draft.row.revision) {
            throw new Conflict(draft.row.revision, currentRecord.revision);
          }
          await requestResult(
            blobs.delete([input.workspaceId, input.sessionId, draft.row.attachment_id, 'original']),
          );
          await requestResult(
            blobs.delete([
              input.workspaceId,
              input.sessionId,
              draft.row.attachment_id,
              'thumbnail',
            ]),
          );
          await requestResult(
            records.delete([input.workspaceId, input.sessionId, draft.row.attachment_id]),
          );
        }
        if (deleteManifest) {
          await requestResult(manifests.delete([input.workspaceId, input.sessionId]));
        } else if (sealedManifest !== null) {
          await requestResult(
            manifests.put({
              workspace_id: input.workspaceId,
              session_id: input.sessionId,
              ...sealedManifest,
            }),
          );
        }
      },
    );
    return {
      deletedIds: draftRows.map((draft) => draft.row.attachment_id),
      manifest:
        deleteManifest || nextManifest === null
          ? null
          : { manifest: nextManifest, revision: manifestRevision },
    };
  }

  private async cleanupOrphanAttachments(): Promise<AttachmentOrphanCleanupResult> {
    const snapshot = await this.readOnly(
      ['workspaces', 'sessions', 'attachment_manifests', 'attachment_records', 'attachment_blobs'],
      async (transaction) => {
        const workspaces = await requestResult(transaction.objectStore('workspaces').getAllKeys());
        const sessions = await requestResult(transaction.objectStore('sessions').getAllKeys());
        const records = asAttachmentRecords(
          await requestResult(transaction.objectStore('attachment_records').getAll()),
        );
        const blobs = asAttachmentBlobs(
          await requestResult(transaction.objectStore('attachment_blobs').getAll()),
        );
        const manifests = asAttachmentManifestRecords(
          await requestResult(transaction.objectStore('attachment_manifests').getAll()),
        );
        return { workspaces, sessions, records, blobs, manifests };
      },
    );
    const workspaceIds = new Set(snapshot.workspaces.map((key) => String(key)));
    const sessionKeys = new Set(
      snapshot.sessions.map((key) => {
        const pair = key as readonly (string | number)[];
        return `${String(pair[0])}/${String(pair[1])}`;
      }),
    );
    const orphanRecords: AttachmentRecord[] = [];
    const remainingRecords = new Set<string>();
    const remainingSessions = new Set<string>();
    for (const row of snapshot.records) {
      const sessionKey = `${row.workspace_id}/${row.session_id}`;
      if (!workspaceIds.has(row.workspace_id) || !sessionKeys.has(sessionKey)) {
        orphanRecords.push(row);
      } else {
        remainingRecords.add(`${sessionKey}/${row.attachment_id}`);
        remainingSessions.add(sessionKey);
      }
    }
    const orphanBlobs = snapshot.blobs.filter((row) => {
      const sessionKey = `${row.workspace_id}/${row.session_id}`;
      return (
        !workspaceIds.has(row.workspace_id) ||
        !sessionKeys.has(sessionKey) ||
        !remainingRecords.has(`${sessionKey}/${row.attachment_id}`)
      );
    });
    const orphanManifests = snapshot.manifests.filter((row) => {
      const sessionKey = `${row.workspace_id}/${row.session_id}`;
      return (
        !workspaceIds.has(row.workspace_id) ||
        !sessionKeys.has(sessionKey) ||
        !remainingSessions.has(sessionKey)
      );
    });
    if (orphanRecords.length > 0 || orphanBlobs.length > 0 || orphanManifests.length > 0) {
      await this.readWrite(
        ['attachment_manifests', 'attachment_records', 'attachment_blobs'],
        async (transaction) => {
          const blobs = transaction.objectStore('attachment_blobs');
          for (const row of orphanBlobs) {
            await requestResult(
              blobs.delete([row.workspace_id, row.session_id, row.attachment_id, row.variant]),
            );
          }
          const records = transaction.objectStore('attachment_records');
          for (const row of orphanRecords) {
            await requestResult(
              records.delete([row.workspace_id, row.session_id, row.attachment_id]),
            );
          }
          const manifests = transaction.objectStore('attachment_manifests');
          for (const row of orphanManifests) {
            await requestResult(manifests.delete([row.workspace_id, row.session_id]));
          }
        },
      );
    }
    return {
      deletedAttachments: orphanRecords.length,
      deletedBlobs: orphanBlobs.length,
      deletedManifests: orphanManifests.length,
    };
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private parseWorkspace(input: unknown, generateProjectId?: () => string): WorkspaceDocument {
    const generator = generateProjectId ?? this.generateProjectId;
    const result = parseWorkspaceDocument(input, {
      ...(generator === undefined ? {} : { generateProjectId: generator }),
    });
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
    // Absent product metadata is a readable legacy payload; present metadata
    // must pass the closed session-metadata schema (newer versions refuse).
    const metadata = readSessionMetadata(result.value);
    if (!metadata.ok) {
      throw new Error('The session payload metadata is invalid or unsupported.');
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

  private async decodeWorkspace(
    row: WorkspaceRecord,
    generateProjectId?: () => string,
  ): Promise<DecodedWorkspace> {
    const text = await this.openRecord(WORKSPACE_RECORD_KIND, row.workspace_id, row);
    let json: unknown;
    try {
      json = JSON.parse(text) as unknown;
    } catch {
      throw new Error('The workspace document is invalid.');
    }
    const rawVersion =
      typeof json === 'object' && json !== null && !Array.isArray(json)
        ? (json as { schemaVersion?: unknown }).schemaVersion
        : undefined;
    const document = this.parseWorkspace(json, generateProjectId);
    if (document.workspace_id !== row.workspace_id) {
      throw new Error('The workspace document is invalid.');
    }
    return {
      document,
      migrated: typeof rawVersion === 'number' && rawVersion < PRODUCT_SCHEMA_VERSION,
    };
  }

  private async openWorkspace(row: WorkspaceRecord): Promise<StoredWorkspace> {
    const decoded = await this.decodeWorkspace(row);
    return { document: decoded.document, revision: row.revision };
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
    let migrationProjectId: string | undefined;
    let generated = false;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const row = await this.readOnly(['workspaces'], async (transaction) =>
        asWorkspaceRecord(
          await requestResult(transaction.objectStore('workspaces').get(workspaceId)),
        ),
      );
      if (row === undefined) {
        throw new NotFound('workspace');
      }
      const decodeGenerator =
        migrationProjectId === undefined
          ? this.generateProjectId === undefined
            ? undefined
            : () => {
                if (!generated) {
                  migrationProjectId = this.generateProjectId?.();
                  generated = true;
                }
                return migrationProjectId as string;
              }
          : () => migrationProjectId as string;
      const decoded = await this.decodeWorkspace(row, decodeGenerator);
      if (!decoded.migrated) {
        return { document: decoded.document, revision: row.revision };
      }
      const nextRevision = row.revision + 1;
      // All crypto/sealing happens before the transaction: awaiting it inside
      // would let the IndexedDB transaction auto-commit.
      const sealed = await this.seal(
        WORKSPACE_RECORD_KIND,
        workspaceId,
        nextRevision,
        JSON.stringify(decoded.document),
      );
      const persisted = await this.readWrite(['workspaces'], async (transaction) => {
        const store = transaction.objectStore('workspaces');
        const current = asWorkspaceRecord(await requestResult(store.get(workspaceId)));
        if (current === undefined) {
          throw new NotFound('workspace');
        }
        if (current.revision !== row.revision) {
          return false;
        }
        await requestResult(
          store.put({ workspace_id: workspaceId, ...sealed, revision: nextRevision }),
        );
        return true;
      });
      if (persisted) {
        return { document: decoded.document, revision: nextRevision };
      }
    }
    throw new Conflict(undefined, undefined);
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

function asAttachmentManifestRecord(value: unknown): AttachmentManifestRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as AttachmentManifestRecord;
}

function asAttachmentManifestRecords(value: unknown): AttachmentManifestRecord[] {
  return value as AttachmentManifestRecord[];
}

function asAttachmentRecord(value: unknown): AttachmentRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as AttachmentRecord;
}

function asAttachmentRecords(value: unknown): AttachmentRecord[] {
  return value as AttachmentRecord[];
}

function asAttachmentBlobRecord(value: unknown): AttachmentBlobRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as AttachmentBlobRecord;
}

function asAttachmentBlobs(value: unknown): AttachmentBlobRecord[] {
  return value as AttachmentBlobRecord[];
}

async function deleteAttachmentSessionKeys(
  transaction: IdbTransactionLike,
  workspaceId: string,
  sessionId: string,
): Promise<void> {
  await requestResult(
    transaction.objectStore('attachment_manifests').delete([workspaceId, sessionId]),
  );
  for (const storeName of ['attachment_records', 'attachment_blobs'] as const) {
    const store = transaction.objectStore(storeName);
    const keys = await requestResult(store.index('session').getAllKeys([workspaceId, sessionId]));
    for (const key of keys) {
      await requestResult(store.delete(key));
    }
  }
}

async function deleteAttachmentWorkspaceKeys(
  transaction: IdbTransactionLike,
  workspaceId: string,
): Promise<void> {
  for (const storeName of [
    'attachment_manifests',
    'attachment_records',
    'attachment_blobs',
  ] as const) {
    const store = transaction.objectStore(storeName);
    const keys = await requestResult(store.index('workspace_id').getAllKeys(workspaceId));
    for (const key of keys) {
      await requestResult(store.delete(key));
    }
  }
}

function asSearchAuditRecord(value: unknown): SearchAuditRecord | undefined {
  if (value === undefined) {
    return undefined;
  }
  return value as SearchAuditRecord;
}

function asSearchAuditRecords(value: unknown): SearchAuditRecord[] {
  return value as SearchAuditRecord[];
}

async function deleteSearchAuditSessionKeys(
  transaction: IdbTransactionLike,
  workspaceId: string,
  sessionId: string,
): Promise<void> {
  const store = transaction.objectStore('search_audits');
  const keys = await requestResult(store.index('session').getAllKeys([workspaceId, sessionId]));
  for (const key of keys) {
    await requestResult(store.delete(key));
  }
}

async function deleteSearchAuditWorkspaceKeys(
  transaction: IdbTransactionLike,
  workspaceId: string,
): Promise<void> {
  const store = transaction.objectStore('search_audits');
  const keys = await requestResult(store.index('workspace_id').getAllKeys(workspaceId));
  for (const key of keys) {
    await requestResult(store.delete(key));
  }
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
