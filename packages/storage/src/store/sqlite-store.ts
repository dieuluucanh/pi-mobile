/**
 * SQLite-backed workspace and session repositories.
 *
 * The store keeps every workspace document (including its `sessionIndex`) in
 * one encrypted row and every Pi JSONL session payload in a separate encrypted
 * row. The SQL tables hold only ciphertext plus the opaque record ids and a
 * revision; there is no plaintext title, archive flag or timestamp column.
 *
 * Index-maintenance contract:
 *
 * - Every session mutation (create, rename, archive/unarchive, appendMessage,
 *   delete) is one optimistic driver transaction. It reads the encrypted
 *   workspace document and its revision, mutates exactly one `sessionIndex`
 *   entry and the session payload together, then writes both with
 *   `WHERE revision = expected`. A lost race is a `Conflict` and the driver
 *   rolls the whole transaction back, restoring both records.
 * - `updatedAt` always comes from the injected `now`; no wall clock is read.
 * - The first message sets the title through `sessionTitle` unless the entry
 *   was renamed (its title no longer matches the payload-derived title).
 * - Workspace delete removes the workspace row (the index) and every session
 *   payload in one transaction.
 * - `listSessions`/`listSessionsPage` read only the workspace document and
 *   sort its index in memory by `updatedAt DESC, id ASC`; they never query the
 *   payload table.
 *
 * Workspace documents are parsed with `parseWorkspaceDocument` before
 * encryption and after decryption, and session payloads go through the Pi
 * codec in both directions, so the core contracts stay the single schema
 * authority. Workspace isolation is part of every key and of the record AAD:
 * a session record is bound to `<workspaceId>/<sessionId>`, so a payload
 * copied to another workspace cannot authenticate.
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

import { Conflict, NotFound } from '../errors.js';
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
  RenameSessionInput,
  SessionPage,
  SessionPageRequest,
  SessionRepository,
  ProviderCatalogRepository,
  ProviderSecretRepository,
  PutAttachmentInput,
  SearchAuditRepository,
  SessionRevisionInput,
  SetSessionArchivedInput,
  SQLiteDriver,
  SQLiteTransaction,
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
import { encodeUtf8 } from '../vault/envelope.js';

/** AAD kind for an encrypted workspace document. */
export const WORKSPACE_RECORD_KIND = 'workspace' as const;

/** AAD kind for an encrypted session payload. */
export const SESSION_RECORD_KIND = 'session' as const;

/** AAD kind for an encrypted memory document. */
export const MEMORY_RECORD_KIND = 'memory' as const;

/** AAD kind for the encrypted global provider catalog. */
export const PROVIDER_CATALOG_RECORD_KIND = 'provider-catalog' as const;

/** AAD kind for an encrypted provider secret. */
export const PROVIDER_SECRET_RECORD_KIND = 'provider-secret' as const;

/** The catalog is a singleton; its AAD id is always `global`.
 * The SQL table also enforces `scope = 'global'`.
 */
export const PROVIDER_CATALOG_SCOPE = 'global' as const;

/** AAD field for one stored record. */
export interface RecordAad {
  readonly kind: string;
  readonly id: string;
  readonly revision: number;
}

/**
 * Encodes the canonical record AAD.
 *
 * Injected instead of imported because the canonical encoder lives in the
 * crypto adapter area and this neutral module may not import an adapter. The
 * Web/Node composition passes `encodeAad` from the crypto adapter.
 */
export type RecordAadEncoder = (input: RecordAad) => Uint8Array;

export interface SqliteStoreOptions {
  readonly driver: SQLiteDriver;
  readonly vault: Vault;
  readonly encodeAad: RecordAadEncoder;
  /** Injected opaque UUID generator for one-time legacy project migration. */
  readonly generateProjectId?: () => string;
}

interface EncryptedRow {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
  readonly revision: number;
}

interface WorkspaceRow extends EncryptedRow {
  readonly workspace_id: string;
}

interface SessionRow extends EncryptedRow {
  readonly workspace_id: string;
  readonly session_id: string;
}

interface MemoryRow extends EncryptedRow {
  readonly workspace_id: string;
  readonly memory_id: string;
}

interface MemoryRefRow {
  readonly workspace_id: string;
  readonly memory_id: string;
  readonly revision: number;
}

interface ProviderCatalogRow extends EncryptedRow {
  readonly scope: string;
}

interface ProviderSecretRow extends EncryptedRow {
  readonly secret_ref: string;
}

interface AttachmentManifestRow extends EncryptedRow {
  readonly workspace_id: string;
  readonly session_id: string;
}

interface AttachmentRecordRow extends EncryptedRow {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly attachment_id: string;
}

interface AttachmentBlobRow extends EncryptedRow {
  readonly workspace_id: string;
  readonly session_id: string;
  readonly attachment_id: string;
  readonly variant: string;
}

interface SearchAuditRow extends EncryptedRow {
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
  readonly workspaceRevision: number;
  readonly entry: SessionIndexEntry;
  readonly sessionRevision: number;
  readonly payload: SessionPayload;
  readonly payloadText: string;
}

interface SessionMutationResult {
  readonly entry: SessionIndexEntry;
  /** Omitted when the payload is unchanged. */
  readonly payload?: string;
}

const WORKSPACE_SELECT_ONE =
  'SELECT workspace_id, nonce, ciphertext, tag, revision FROM workspaces WHERE workspace_id = ?';
const WORKSPACE_SELECT_ALL =
  'SELECT workspace_id, nonce, ciphertext, tag, revision FROM workspaces ORDER BY workspace_id';
const WORKSPACE_INSERT =
  'INSERT INTO workspaces(workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)';
const WORKSPACE_UPDATE =
  'UPDATE workspaces SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND revision = ?';
const WORKSPACE_DELETE = 'DELETE FROM workspaces WHERE workspace_id = ? AND revision = ?';
const WORKSPACE_REVISION = 'SELECT revision FROM workspaces WHERE workspace_id = ?';

const SESSION_SELECT_ONE =
  'SELECT workspace_id, session_id, nonce, ciphertext, tag, revision FROM sessions WHERE workspace_id = ? AND session_id = ?';
const SESSION_INSERT =
  'INSERT INTO sessions(workspace_id, session_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)';
const SESSION_UPDATE =
  'UPDATE sessions SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND session_id = ? AND revision = ?';
const SESSION_DELETE =
  'DELETE FROM sessions WHERE workspace_id = ? AND session_id = ? AND revision = ?';
const SESSION_DELETE_BY_ID = 'DELETE FROM sessions WHERE workspace_id = ? AND session_id = ?';
const SESSION_DELETE_WORKSPACE = 'DELETE FROM sessions WHERE workspace_id = ?';
const SESSION_REVISION = 'SELECT revision FROM sessions WHERE workspace_id = ? AND session_id = ?';

const MEMORY_SELECT_ONE =
  'SELECT workspace_id, memory_id, nonce, ciphertext, tag, revision FROM memory WHERE workspace_id = ? AND memory_id = ?';
const MEMORY_SELECT_REFS =
  'SELECT workspace_id, memory_id, revision FROM memory WHERE workspace_id = ? ORDER BY memory_id';
const MEMORY_SELECT_REFS_ALL =
  'SELECT workspace_id, memory_id, revision FROM memory ORDER BY workspace_id, memory_id';
const MEMORY_INSERT =
  'INSERT INTO memory(memory_id, workspace_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)';
const MEMORY_UPDATE =
  'UPDATE memory SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND memory_id = ? AND revision = ?';
const MEMORY_DELETE =
  'DELETE FROM memory WHERE workspace_id = ? AND memory_id = ? AND revision = ?';
const MEMORY_DELETE_WORKSPACE = 'DELETE FROM memory WHERE workspace_id = ?';
const MEMORY_REVISION = 'SELECT workspace_id, revision FROM memory WHERE memory_id = ?';

const CATALOG_SELECT_ONE =
  'SELECT scope, nonce, ciphertext, tag, revision FROM provider_catalog WHERE scope = ?';
const CATALOG_INSERT =
  'INSERT INTO provider_catalog(scope, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)';
const CATALOG_UPDATE =
  'UPDATE provider_catalog SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE scope = ? AND revision = ?';

const SECRET_SELECT_ONE =
  'SELECT secret_ref, nonce, ciphertext, tag, revision FROM provider_secrets WHERE secret_ref = ?';
const SECRET_INSERT =
  'INSERT INTO provider_secrets(secret_ref, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?)';
const SECRET_UPDATE =
  'UPDATE provider_secrets SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE secret_ref = ? AND revision = ?';
const SECRET_DELETE = 'DELETE FROM provider_secrets WHERE secret_ref = ? AND revision = ?';
const SECRET_LIST_REFS = 'SELECT secret_ref FROM provider_secrets ORDER BY secret_ref';

const ATTACHMENT_MANIFEST_SELECT_ONE =
  'SELECT workspace_id, session_id, nonce, ciphertext, tag, revision FROM attachment_manifests WHERE workspace_id = ? AND session_id = ?';
const ATTACHMENT_MANIFEST_SELECT_ALL =
  'SELECT workspace_id, session_id, nonce, ciphertext, tag, revision FROM attachment_manifests';
const ATTACHMENT_MANIFEST_INSERT =
  'INSERT INTO attachment_manifests(workspace_id, session_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?)';
const ATTACHMENT_MANIFEST_UPDATE =
  'UPDATE attachment_manifests SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND session_id = ? AND revision = ?';
const ATTACHMENT_MANIFEST_DELETE =
  'DELETE FROM attachment_manifests WHERE workspace_id = ? AND session_id = ?';
const ATTACHMENT_MANIFEST_DELETE_WORKSPACE =
  'DELETE FROM attachment_manifests WHERE workspace_id = ?';

const ATTACHMENT_RECORD_SELECT_ONE =
  'SELECT workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision FROM attachment_records WHERE workspace_id = ? AND session_id = ? AND attachment_id = ?';
const ATTACHMENT_RECORD_SELECT_SESSION =
  'SELECT workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision FROM attachment_records WHERE workspace_id = ? AND session_id = ? ORDER BY attachment_id';
const ATTACHMENT_RECORD_SELECT_ALL =
  'SELECT workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision FROM attachment_records';
const ATTACHMENT_RECORD_INSERT =
  'INSERT INTO attachment_records(workspace_id, session_id, attachment_id, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?)';
const ATTACHMENT_RECORD_UPDATE =
  'UPDATE attachment_records SET nonce = ?, ciphertext = ?, tag = ?, revision = ? WHERE workspace_id = ? AND session_id = ? AND attachment_id = ? AND revision = ?';
const ATTACHMENT_RECORD_DELETE =
  'DELETE FROM attachment_records WHERE workspace_id = ? AND session_id = ? AND attachment_id = ?';
const ATTACHMENT_RECORD_DELETE_SESSION =
  'DELETE FROM attachment_records WHERE workspace_id = ? AND session_id = ?';
const ATTACHMENT_RECORD_DELETE_WORKSPACE = 'DELETE FROM attachment_records WHERE workspace_id = ?';

const ATTACHMENT_BLOB_SELECT_ONE =
  'SELECT workspace_id, session_id, attachment_id, variant, nonce, ciphertext, tag, revision FROM attachment_blobs WHERE workspace_id = ? AND session_id = ? AND attachment_id = ? AND variant = ?';
const ATTACHMENT_BLOB_SELECT_ALL =
  'SELECT workspace_id, session_id, attachment_id, variant, nonce, ciphertext, tag, revision FROM attachment_blobs';
const ATTACHMENT_BLOB_INSERT =
  'INSERT INTO attachment_blobs(workspace_id, session_id, attachment_id, variant, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?, ?)';
const ATTACHMENT_BLOB_DELETE =
  'DELETE FROM attachment_blobs WHERE workspace_id = ? AND session_id = ? AND attachment_id = ? AND variant = ?';
const ATTACHMENT_BLOB_DELETE_ATTACHMENT =
  'DELETE FROM attachment_blobs WHERE workspace_id = ? AND session_id = ? AND attachment_id = ?';
const ATTACHMENT_BLOB_DELETE_SESSION =
  'DELETE FROM attachment_blobs WHERE workspace_id = ? AND session_id = ?';
const ATTACHMENT_BLOB_DELETE_WORKSPACE = 'DELETE FROM attachment_blobs WHERE workspace_id = ?';
const SEARCH_AUDIT_SELECT_ONE =
  'SELECT workspace_id, session_id, turn_ref, nonce, ciphertext, tag, revision FROM search_audits WHERE workspace_id = ? AND session_id = ? AND turn_ref = ?';
const SEARCH_AUDIT_SELECT_WORKSPACE =
  'SELECT workspace_id, session_id, turn_ref, nonce, ciphertext, tag, revision FROM search_audits WHERE workspace_id = ? ORDER BY session_id, turn_ref';
const SEARCH_AUDIT_SELECT_SESSION =
  'SELECT workspace_id, session_id, turn_ref, nonce, ciphertext, tag, revision FROM search_audits WHERE workspace_id = ? AND session_id = ? ORDER BY turn_ref';
const SEARCH_AUDIT_INSERT =
  'INSERT INTO search_audits(workspace_id, session_id, turn_ref, nonce, ciphertext, tag, revision) VALUES(?, ?, ?, ?, ?, ?, ?)';
const SEARCH_AUDIT_DELETE_SESSION =
  'DELETE FROM search_audits WHERE workspace_id = ? AND session_id = ?';
const SEARCH_AUDIT_DELETE_WORKSPACE = 'DELETE FROM search_audits WHERE workspace_id = ?';
const SESSION_EXISTS_ONE =
  'SELECT 1 AS present FROM sessions WHERE workspace_id = ? AND session_id = ?';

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

/** Apply the optional project/archive page filters, then the stable ordering. */
export function filterSessionPage(
  entries: readonly SessionIndexEntry[],
  page: SessionPageRequest,
): SessionIndexEntry[] {
  return entries
    .filter(
      (entry) =>
        (page.projectId === undefined || entry.projectId === page.projectId) &&
        (page.includeArchived !== false || !entry.archived),
    )
    .sort(compareSessionIndexEntries);
}

/** Order the session index: newest `updatedAt` first, then id ascending. */
export function compareSessionIndexEntries(
  left: SessionIndexEntry,
  right: SessionIndexEntry,
): number {
  if (left.updatedAt !== right.updatedAt) {
    return left.updatedAt < right.updatedAt ? 1 : -1;
  }
  if (left.id === right.id) {
    return 0;
  }
  return left.id < right.id ? -1 : 1;
}

/** AAD id binding a session record to exactly one workspace. */
function sessionRecordId(workspaceId: string, sessionId: string): string {
  return `${workspaceId}/${sessionId}`;
}

/** AAD id binding a memory record to one workspace and one global memory id. */
function memoryRecordId(workspaceId: string, memoryId: string): string {
  return `${workspaceId}/${memoryId}`;
}

/**
 * Workspace and session repositories over one `SQLiteDriver`.
 *
 * One instance implements both ports because a session mutation spans the
 * workspace row (the index) and the session row (the payload) in one
 * transaction.
 */
export class SqliteStore
  implements WorkspaceRepository, SessionRepository, MemoryRepository, WorkspaceImportRepository
{
  private readonly driver: SQLiteDriver;
  private readonly vault: Vault;
  private readonly encodeAad: RecordAadEncoder;
  private readonly generateProjectId: (() => string) | undefined;

  /** Encrypted global provider catalog (singleton). */
  readonly providerCatalog: ProviderCatalogRepository;
  /** Encrypted provider secrets keyed by opaque `SecretRef`. */
  readonly providerSecrets: ProviderSecretRepository;
  /** Encrypted attachment manifests, metadata, blobs and thumbnails. */
  readonly attachments: AttachmentRepository;
  /** Append-only encrypted redacted search-audit records. */
  readonly searchAudits: SearchAuditRepository;

  constructor(options: SqliteStoreOptions) {
    this.driver = options.driver;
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
      deleteSessionAttachments: async (workspaceId, sessionId) => {
        await this.driver.transaction(async (tx) => {
          await this.deleteSessionAttachmentRows(tx, workspaceId, sessionId);
        });
      },
      cleanupOrphanAttachments: () => this.cleanupOrphanAttachments(),
    };
    this.searchAudits = {
      appendSearchAudit: (input) => this.appendSearchAudit(input),
      listSearchAudits: (workspaceId, sessionId) => this.listSearchAudits(workspaceId, sessionId),
    };
  }

  // -------------------------------------------------------------------------
  // Workspaces
  // -------------------------------------------------------------------------

  async create(document: WorkspaceDocument): Promise<StoredWorkspace> {
    const parsed = this.parseWorkspace(document);
    const revision = 1;
    return this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
        parsed.workspace_id,
      ]);
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      const sealed = await this.seal(
        WORKSPACE_RECORD_KIND,
        parsed.workspace_id,
        revision,
        JSON.stringify(parsed),
      );
      await tx.run(WORKSPACE_INSERT, [
        parsed.workspace_id,
        sealed.nonce,
        sealed.ciphertext,
        sealed.tag,
        revision,
      ]);
      return { document: parsed, revision };
    });
  }

  async get(workspaceId: string): Promise<StoredWorkspace> {
    return this.driver.transaction(async (tx) => {
      const row = await tx.get<WorkspaceRow>(WORKSPACE_SELECT_ONE, [workspaceId]);
      if (row === undefined) {
        throw new NotFound('workspace');
      }
      const decoded = await this.decodeWorkspace(row);
      if (!decoded.migrated) {
        return { document: decoded.document, revision: row.revision };
      }
      const nextRevision = row.revision + 1;
      const sealed = await this.seal(
        WORKSPACE_RECORD_KIND,
        workspaceId,
        nextRevision,
        JSON.stringify(decoded.document),
      );
      await this.writeWorkspace(tx, workspaceId, row.revision, sealed);
      return { document: decoded.document, revision: nextRevision };
    });
  }

  async list(): Promise<readonly StoredWorkspace[]> {
    return this.driver.transaction(async (tx) => {
      const rows = await tx.all<WorkspaceRow>(WORKSPACE_SELECT_ALL);
      const workspaces: StoredWorkspace[] = [];
      for (const row of rows) {
        const decoded = await this.decodeWorkspace(row);
        if (!decoded.migrated) {
          workspaces.push({ document: decoded.document, revision: row.revision });
          continue;
        }
        const nextRevision = row.revision + 1;
        const sealed = await this.seal(
          WORKSPACE_RECORD_KIND,
          row.workspace_id,
          nextRevision,
          JSON.stringify(decoded.document),
        );
        await this.writeWorkspace(tx, row.workspace_id, row.revision, sealed);
        workspaces.push({ document: decoded.document, revision: nextRevision });
      }
      return workspaces;
    });
  }

  async update(document: WorkspaceDocument, expectedRevision: number): Promise<StoredWorkspace> {
    const parsed = this.parseWorkspace(document);
    return this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
        parsed.workspace_id,
      ]);
      if (existing === undefined) {
        throw new NotFound('workspace');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      const revision = expectedRevision + 1;
      const sealed = await this.seal(
        WORKSPACE_RECORD_KIND,
        parsed.workspace_id,
        revision,
        JSON.stringify(parsed),
      );
      await this.writeWorkspace(tx, parsed.workspace_id, expectedRevision, sealed);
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
    return this.driver.transaction(async (tx) => {
      const workspace = await this.readWorkspace(tx, parsed.workspace_id);
      if (workspace.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, workspace.revision);
      }
      const indexed = new Set(workspace.document.sessionIndex.map((entry) => entry.id));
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
      for (const id of uniqueIds) {
        await tx.run(SEARCH_AUDIT_DELETE_SESSION, [parsed.workspace_id, id]);
        await this.deleteSessionAttachmentRows(tx, parsed.workspace_id, id);
        const deleted = await tx.run(SESSION_DELETE_BY_ID, [parsed.workspace_id, id]);
        if (deleted.changes !== 1) {
          throw new NotFound('session');
        }
      }
      await this.writeWorkspace(tx, parsed.workspace_id, expectedRevision, sealed);
      return { document: parsed, revision };
    });
  }

  async delete(workspaceId: string, expectedRevision: number): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [workspaceId]);
      if (existing === undefined) {
        throw new NotFound('workspace');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      // The index lives in the workspace row, every payload in `sessions`,
      // every memory record in `memory` and every attachment in the
      // attachment tables. Explicit deletes keep the cascade atomic even
      // without FK enforcement; children go first so no record outlives the
      // workspace row.
      await tx.run(SEARCH_AUDIT_DELETE_WORKSPACE, [workspaceId]);
      await tx.run(ATTACHMENT_BLOB_DELETE_WORKSPACE, [workspaceId]);
      await tx.run(ATTACHMENT_RECORD_DELETE_WORKSPACE, [workspaceId]);
      await tx.run(ATTACHMENT_MANIFEST_DELETE_WORKSPACE, [workspaceId]);
      await tx.run(MEMORY_DELETE_WORKSPACE, [workspaceId]);
      await tx.run(SESSION_DELETE_WORKSPACE, [workspaceId]);
      const deleted = await tx.run(WORKSPACE_DELETE, [workspaceId, expectedRevision]);
      if (deleted.changes !== 1) {
        throw new Conflict(expectedRevision, undefined);
      }
    });
  }

  // -------------------------------------------------------------------------
  // Sessions
  // -------------------------------------------------------------------------

  async createSession(input: CreateSessionInput): Promise<StoredSession> {
    const payload = this.parsePayload(input.payload);
    const title = sessionTitle(payload);
    const revision = 1;

    return this.driver.transaction(async (tx) => {
      const workspace = await this.readWorkspace(tx, input.workspaceId);

      const existingPayload = await tx.get<{ revision: number }>(SESSION_REVISION, [
        input.workspaceId,
        input.sessionId,
      ]);
      const existingEntry = workspace.document.sessionIndex.find(
        (entry) => entry.id === input.sessionId,
      );
      if (existingPayload !== undefined || existingEntry !== undefined) {
        throw new Conflict(undefined, existingPayload?.revision);
      }

      const projectId = input.projectId ?? workspace.document.defaultProjectId;
      const destination = workspace.document.projects.find((project) => project.id === projectId);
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
        ...workspace.document,
        sessionIndex: [...workspace.document.sessionIndex, entry],
      });
      const nextWorkspaceRevision = workspace.revision + 1;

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

      await this.writeWorkspace(tx, input.workspaceId, workspace.revision, sealedWorkspace);
      await tx.run(SESSION_INSERT, [
        input.workspaceId,
        input.sessionId,
        sealedSession.nonce,
        sealedSession.ciphertext,
        sealedSession.tag,
        revision,
      ]);

      return {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        payload: input.payload,
        revision,
      };
    });
  }

  async getSession(workspaceId: string, sessionId: string): Promise<StoredSession> {
    const row = await this.driver.get<SessionRow>(SESSION_SELECT_ONE, [workspaceId, sessionId]);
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
    await this.driver.transaction(async (tx) => {
      const workspace = await this.readWorkspace(tx, input.workspaceId);
      const session = await tx.get<{ revision: number }>(SESSION_REVISION, [
        input.workspaceId,
        input.sessionId,
      ]);
      if (session === undefined) {
        throw new NotFound('session');
      }
      if (session.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, session.revision);
      }

      const nextDocument = this.parseWorkspace({
        ...workspace.document,
        sessionIndex: workspace.document.sessionIndex.filter(
          (entry) => entry.id !== input.sessionId,
        ),
      });
      const nextWorkspaceRevision = workspace.revision + 1;
      const sealedWorkspace = await this.seal(
        WORKSPACE_RECORD_KIND,
        input.workspaceId,
        nextWorkspaceRevision,
        JSON.stringify(nextDocument),
      );

      await this.writeWorkspace(tx, input.workspaceId, workspace.revision, sealedWorkspace);
      await tx.run(SEARCH_AUDIT_DELETE_SESSION, [input.workspaceId, input.sessionId]);
      await this.deleteSessionAttachmentRows(tx, input.workspaceId, input.sessionId);
      const deleted = await tx.run(SESSION_DELETE, [
        input.workspaceId,
        input.sessionId,
        input.expectedRevision,
      ]);
      if (deleted.changes !== 1) {
        throw new Conflict(input.expectedRevision, undefined);
      }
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
    const sealed = await this.seal(
      MEMORY_RECORD_KIND,
      memoryRecordId(input.workspaceId, input.memoryId),
      revision,
      input.document,
    );

    return this.driver.transaction(async (tx) => {
      // Existence only: the workspace document is never decrypted here.
      const workspace = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [input.workspaceId]);
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      // `memory_id` is the sole primary key: the namespace is global, so a
      // duplicate in ANY workspace is a Conflict, never an overwrite.
      const existing = await tx.get<MemoryRefRow>(MEMORY_REVISION, [input.memoryId]);
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      try {
        await tx.run(MEMORY_INSERT, [
          input.memoryId,
          input.workspaceId,
          sealed.nonce,
          sealed.ciphertext,
          sealed.tag,
          revision,
        ]);
      } catch {
        // A primary-key violation that raced the check above fails closed.
        throw new Conflict(undefined, undefined);
      }
      return {
        ref: { workspaceId: input.workspaceId, memoryId: input.memoryId, revision },
        document: input.document,
      };
    });
  }

  async getMemory(ref: MemoryRef): Promise<StoredMemory> {
    const row = await this.driver.get<MemoryRow>(MEMORY_SELECT_ONE, [
      ref.workspaceId,
      ref.memoryId,
    ]);
    if (row === undefined) {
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
    const rows =
      workspaceId === undefined
        ? await this.driver.all<MemoryRefRow>(MEMORY_SELECT_REFS_ALL)
        : await this.driver.all<MemoryRefRow>(MEMORY_SELECT_REFS, [workspaceId]);
    return rows.map((row) => ({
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
    return this.driver.transaction(async (tx) => {
      const row = await tx.get<MemoryRow>(MEMORY_SELECT_ONE, [
        input.ref.workspaceId,
        input.ref.memoryId,
      ]);
      if (row === undefined) {
        throw new NotFound('memory');
      }
      if (row.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, row.revision);
      }
      const revision = row.revision + 1;
      const sealed = await this.seal(
        MEMORY_RECORD_KIND,
        memoryRecordId(input.ref.workspaceId, input.ref.memoryId),
        revision,
        input.document,
      );
      const updated = await tx.run(MEMORY_UPDATE, [
        sealed.nonce,
        sealed.ciphertext,
        sealed.tag,
        revision,
        input.ref.workspaceId,
        input.ref.memoryId,
        input.expectedRevision,
      ]);
      if (updated.changes !== 1) {
        throw new Conflict(input.expectedRevision, undefined);
      }
      return {
        ref: { workspaceId: input.ref.workspaceId, memoryId: input.ref.memoryId, revision },
        document: input.document,
      };
    });
  }

  async deleteMemory(ref: MemoryRef, expectedRevision: number): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const row = await tx.get<MemoryRow>(MEMORY_SELECT_ONE, [ref.workspaceId, ref.memoryId]);
      if (row === undefined) {
        throw new NotFound('memory');
      }
      if (row.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, row.revision);
      }
      const deleted = await tx.run(MEMORY_DELETE, [
        ref.workspaceId,
        ref.memoryId,
        expectedRevision,
      ]);
      if (deleted.changes !== 1) {
        throw new Conflict(expectedRevision, undefined);
      }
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
    return this.driver.transaction(async (tx) => {
      let workspaceResult: StoredWorkspace | undefined;
      let workspaceDocument: WorkspaceDocument | undefined;
      if (batch.workspace !== undefined) {
        const document = this.parseWorkspace(batch.workspace.document);
        workspaceDocument = document;
        if (batch.workspace.mode === 'create') {
          const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
            document.workspace_id,
          ]);
          if (existing !== undefined) {
            throw new Conflict(undefined, existing.revision);
          }
          const sealed = await this.seal(
            WORKSPACE_RECORD_KIND,
            document.workspace_id,
            1,
            JSON.stringify(document),
          );
          await tx.run(WORKSPACE_INSERT, [
            document.workspace_id,
            sealed.nonce,
            sealed.ciphertext,
            sealed.tag,
            1,
          ]);
          workspaceResult = { document, revision: 1 };
        } else {
          const expected = batch.workspace.expectedRevision;
          if (expected === undefined) {
            throw new Error('A workspace import update needs an expected revision.');
          }
          const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
            document.workspace_id,
          ]);
          if (existing === undefined) {
            throw new NotFound('workspace');
          }
          if (existing.revision !== expected) {
            throw new Conflict(expected, existing.revision);
          }
          const revision = expected + 1;
          const sealed = await this.seal(
            WORKSPACE_RECORD_KIND,
            document.workspace_id,
            revision,
            JSON.stringify(document),
          );
          await this.writeWorkspace(tx, document.workspace_id, expected, sealed);
          workspaceResult = { document, revision };
        }
      }
      const targetWorkspaceId = workspaceId!;
      if (batch.sessions !== undefined && batch.sessions.length > 0) {
        if (workspaceDocument === undefined) {
          const row = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [targetWorkspaceId]);
          if (row === undefined) {
            throw new NotFound('workspace');
          }
        }
        const indexed = new Set((workspaceDocument?.sessionIndex ?? []).map((entry) => entry.id));
        const seen = new Set<string>();
        for (const session of batch.sessions) {
          if (seen.has(session.sessionId)) {
            throw new Conflict(undefined, undefined);
          }
          seen.add(session.sessionId);
          if (workspaceDocument !== undefined && !indexed.has(session.sessionId)) {
            throw new Error('The import session is not in the workspace index.');
          }
          const existing = await tx.get<{ revision: number }>(SESSION_REVISION, [
            targetWorkspaceId,
            session.sessionId,
          ]);
          if (existing !== undefined) {
            throw new Conflict(undefined, existing.revision);
          }
          // Parse inside the transaction so a late invalid payload rolls back
          // the workspace and every earlier row written by this batch.
          this.parsePayload(session.payload);
          const sealed = await this.seal(
            SESSION_RECORD_KIND,
            sessionRecordId(targetWorkspaceId, session.sessionId),
            1,
            session.payload,
          );
          await tx.run(SESSION_INSERT, [
            targetWorkspaceId,
            session.sessionId,
            sealed.nonce,
            sealed.ciphertext,
            sealed.tag,
            1,
          ]);
        }
      }
      if (batch.memories !== undefined && batch.memories.length > 0) {
        const workspace = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
          targetWorkspaceId,
        ]);
        if (workspace === undefined) {
          throw new NotFound('workspace');
        }
        const seen = new Set<string>();
        for (const memory of batch.memories) {
          if (seen.has(memory.memoryId)) {
            throw new Conflict(undefined, undefined);
          }
          seen.add(memory.memoryId);
          const existing = await tx.get<MemoryRefRow>(MEMORY_REVISION, [memory.memoryId]);
          if (existing !== undefined) {
            throw new Conflict(undefined, existing.revision);
          }
          const sealed = await this.seal(
            MEMORY_RECORD_KIND,
            memoryRecordId(targetWorkspaceId, memory.memoryId),
            1,
            memory.document,
          );
          await tx.run(MEMORY_INSERT, [
            memory.memoryId,
            targetWorkspaceId,
            sealed.nonce,
            sealed.ciphertext,
            sealed.tag,
            1,
          ]);
        }
      }
      const attachmentIds: string[] = [];
      if (batch.attachments !== undefined && batch.attachments.length > 0) {
        const workspace = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [
          targetWorkspaceId,
        ]);
        if (workspace === undefined) {
          throw new NotFound('workspace');
        }
        const manifestsBySession = new Map<string, AttachmentManifest>();
        for (const attachment of batch.attachments) {
          const session = await tx.get<{ present: number }>(SESSION_EXISTS_ONE, [
            targetWorkspaceId,
            attachment.sessionId,
          ]);
          if (session === undefined) {
            throw new NotFound('session');
          }
          const existing = await tx.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
            targetWorkspaceId,
            attachment.sessionId,
            attachment.attachmentId,
          ]);
          if (existing !== undefined) {
            throw new Conflict(undefined, existing.revision);
          }
          if (attachment.metadata.attachmentId !== attachment.attachmentId) {
            throw new Error('The attachment id does not match its metadata.');
          }
          validateAttachmentWrite(
            attachment.metadata,
            attachment.original,
            attachment.thumbnail ?? null,
          );
          const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
            targetWorkspaceId,
            attachment.sessionId,
          ]);
          if (manifestRow !== undefined && !manifestsBySession.has(attachment.sessionId)) {
            throw new Conflict(undefined, manifestRow.revision);
          }
          const baseManifest =
            manifestsBySession.get(attachment.sessionId) ??
            emptyManifestFor(targetWorkspaceId, attachment.sessionId);
          manifestsBySession.set(
            attachment.sessionId,
            manifestWithReference(
              baseManifest,
              targetWorkspaceId,
              attachment.sessionId,
              attachment.metadata,
            ),
          );
          const sealedRecord = await this.seal(
            ATTACHMENT_RECORD_KIND,
            attachmentRecordId(targetWorkspaceId, attachment.sessionId, attachment.attachmentId),
            1,
            serializeAttachmentMetadata(attachment.metadata),
          );
          const sealedOriginal = await this.sealBytes(
            ATTACHMENT_BLOB_RECORD_KIND,
            attachmentBlobRecordId(
              targetWorkspaceId,
              attachment.sessionId,
              attachment.attachmentId,
              'original',
            ),
            1,
            attachment.original,
          );
          await tx.run(ATTACHMENT_RECORD_INSERT, [
            targetWorkspaceId,
            attachment.sessionId,
            attachment.attachmentId,
            sealedRecord.nonce,
            sealedRecord.ciphertext,
            sealedRecord.tag,
            1,
          ]);
          await tx.run(ATTACHMENT_BLOB_INSERT, [
            targetWorkspaceId,
            attachment.sessionId,
            attachment.attachmentId,
            'original',
            sealedOriginal.nonce,
            sealedOriginal.ciphertext,
            sealedOriginal.tag,
            1,
          ]);
          const thumbnail = attachment.thumbnail ?? null;
          if (thumbnail !== null) {
            const sealedThumbnail = await this.sealBytes(
              ATTACHMENT_BLOB_RECORD_KIND,
              attachmentBlobRecordId(
                targetWorkspaceId,
                attachment.sessionId,
                attachment.attachmentId,
                'thumbnail',
              ),
              1,
              thumbnail,
            );
            await tx.run(ATTACHMENT_BLOB_INSERT, [
              targetWorkspaceId,
              attachment.sessionId,
              attachment.attachmentId,
              'thumbnail',
              sealedThumbnail.nonce,
              sealedThumbnail.ciphertext,
              sealedThumbnail.tag,
              1,
            ]);
          }
          attachmentIds.push(attachment.attachmentId);
        }
        for (const [sessionId, manifest] of [...manifestsBySession.entries()].sort(
          ([left], [right]) => (left < right ? -1 : left > right ? 1 : 0),
        )) {
          const sealedManifest = await this.seal(
            ATTACHMENT_MANIFEST_RECORD_KIND,
            attachmentManifestRecordId(targetWorkspaceId, sessionId),
            1,
            serializeAttachmentManifest(manifest),
          );
          await tx.run(ATTACHMENT_MANIFEST_INSERT, [
            targetWorkspaceId,
            sessionId,
            sealedManifest.nonce,
            sealedManifest.ciphertext,
            sealedManifest.tag,
            1,
          ]);
        }
      }
      let catalogResult: StoredProviderCatalog | undefined;
      if (batch.catalog !== undefined) {
        const catalog = this.parseCatalog(batch.catalog.catalog);
        const expected = batch.catalog.expectedRevision;
        const existing = await tx.get<ProviderCatalogRow>(CATALOG_SELECT_ONE, [
          PROVIDER_CATALOG_SCOPE,
        ]);
        if (expected === null) {
          if (existing !== undefined) {
            throw new Conflict(undefined, existing.revision);
          }
        } else if (existing === undefined || existing.revision !== expected) {
          throw new Conflict(expected, existing?.revision);
        }
        const revision = expected === null ? 1 : expected + 1;
        const sealed = await this.seal(
          PROVIDER_CATALOG_RECORD_KIND,
          PROVIDER_CATALOG_SCOPE,
          revision,
          JSON.stringify(catalog),
        );
        if (expected === null) {
          await tx.run(CATALOG_INSERT, [
            PROVIDER_CATALOG_SCOPE,
            sealed.nonce,
            sealed.ciphertext,
            sealed.tag,
            revision,
          ]);
        } else {
          const updated = await tx.run(CATALOG_UPDATE, [
            sealed.nonce,
            sealed.ciphertext,
            sealed.tag,
            revision,
            PROVIDER_CATALOG_SCOPE,
            expected,
          ]);
          if (updated.changes !== 1) {
            throw new Conflict(expected, undefined);
          }
        }
        catalogResult = { catalog, revision };
      }
      return {
        ...(workspaceResult === undefined ? {} : { workspace: workspaceResult }),
        sessionIds: (batch.sessions ?? []).map((session) => session.sessionId),
        memoryIds: (batch.memories ?? []).map((memory) => memory.memoryId),
        attachmentIds,
        ...(catalogResult === undefined ? {} : { catalog: catalogResult }),
      };
    });
  }

  // -------------------------------------------------------------------------
  // Provider catalog and secrets
  // -------------------------------------------------------------------------

  private async getProviderCatalog(): Promise<StoredProviderCatalog | null> {
    const row = await this.driver.get<ProviderCatalogRow>(CATALOG_SELECT_ONE, [
      PROVIDER_CATALOG_SCOPE,
    ]);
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

    return this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(
        'SELECT revision FROM provider_catalog WHERE scope = ?',
        [PROVIDER_CATALOG_SCOPE],
      );
      if (expectedRevision === null) {
        if (existing !== undefined) {
          throw new Conflict(undefined, existing.revision);
        }
        await tx.run(CATALOG_INSERT, [
          PROVIDER_CATALOG_SCOPE,
          sealed.nonce,
          sealed.ciphertext,
          sealed.tag,
          revision,
        ]);
        return { catalog: parsed, revision };
      }
      if (existing === undefined || existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing?.revision);
      }
      const updated = await tx.run(CATALOG_UPDATE, [
        sealed.nonce,
        sealed.ciphertext,
        sealed.tag,
        revision,
        PROVIDER_CATALOG_SCOPE,
        expectedRevision,
      ]);
      if (updated.changes !== 1) {
        throw new Conflict(expectedRevision, undefined);
      }
      return { catalog: parsed, revision };
    });
  }

  private async putProviderSecret(
    ref: SecretRef,
    secretBytes: Uint8Array,
    expectedRevision: number | null,
  ): Promise<number> {
    const revision = expectedRevision === null ? 1 : expectedRevision + 1;
    const sealed = await this.sealBytes(PROVIDER_SECRET_RECORD_KIND, ref, revision, secretBytes);

    return this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(
        'SELECT revision FROM provider_secrets WHERE secret_ref = ?',
        [ref],
      );
      if (expectedRevision === null) {
        if (existing !== undefined) {
          throw new Conflict(undefined, existing.revision);
        }
        await tx.run(SECRET_INSERT, [ref, sealed.nonce, sealed.ciphertext, sealed.tag, revision]);
        return revision;
      }
      if (existing === undefined || existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing?.revision);
      }
      const updated = await tx.run(SECRET_UPDATE, [
        sealed.nonce,
        sealed.ciphertext,
        sealed.tag,
        revision,
        ref,
        expectedRevision,
      ]);
      if (updated.changes !== 1) {
        throw new Conflict(expectedRevision, undefined);
      }
      return revision;
    });
  }

  private async getProviderSecret(ref: SecretRef): Promise<StoredProviderSecret> {
    const row = await this.driver.get<ProviderSecretRow>(SECRET_SELECT_ONE, [ref]);
    if (row === undefined) {
      throw new NotFound('secret');
    }
    const secret = await this.openBytes(PROVIDER_SECRET_RECORD_KIND, row.secret_ref, row);
    return { ref, secret, revision: row.revision };
  }

  private async deleteProviderSecret(ref: SecretRef, expectedRevision: number): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(
        'SELECT revision FROM provider_secrets WHERE secret_ref = ?',
        [ref],
      );
      if (existing === undefined) {
        throw new NotFound('secret');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      const deleted = await tx.run(SECRET_DELETE, [ref, expectedRevision]);
      if (deleted.changes !== 1) {
        throw new Conflict(expectedRevision, undefined);
      }
    });
  }

  private async listProviderSecretRefs(): Promise<readonly SecretRef[]> {
    const rows = await this.driver.all<{ secret_ref: string }>(SECRET_LIST_REFS);
    return rows.map((row) => row.secret_ref as SecretRef);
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
    return this.driver.transaction(async (tx) => {
      const workspace = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [input.workspaceId]);
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      const session = await tx.get<{ present: number }>(SESSION_EXISTS_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      if (session === undefined) {
        throw new NotFound('session');
      }
      const existing = await tx.get<SearchAuditRow>(SEARCH_AUDIT_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
        input.event.turnRef,
      ]);
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      const sealed = await this.seal(
        SEARCH_AUDIT_RECORD_KIND,
        searchAuditRecordId(input.workspaceId, input.sessionId, input.event.turnRef),
        revision,
        JSON.stringify(input.event),
      );
      try {
        await tx.run(SEARCH_AUDIT_INSERT, [
          input.workspaceId,
          input.sessionId,
          input.event.turnRef,
          sealed.nonce,
          sealed.ciphertext,
          sealed.tag,
          revision,
        ]);
      } catch {
        throw new Conflict(undefined, undefined);
      }
      return {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        event: input.event,
        revision,
      };
    });
  }

  private async openSearchAudit(row: SearchAuditRow): Promise<StoredSearchAudit> {
    const text = await this.openRecord(
      SEARCH_AUDIT_RECORD_KIND,
      searchAuditRecordId(row.workspace_id, row.session_id, row.turn_ref),
      row,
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
    const rows =
      sessionId === undefined
        ? await this.driver.all<SearchAuditRow>(SEARCH_AUDIT_SELECT_WORKSPACE, [workspaceId])
        : await this.driver.all<SearchAuditRow>(SEARCH_AUDIT_SELECT_SESSION, [
            workspaceId,
            sessionId,
          ]);
    const audits: StoredSearchAudit[] = [];
    for (const row of rows) {
      audits.push(await this.openSearchAudit(row));
    }
    return audits;
  }

  // -------------------------------------------------------------------------
  // Attachments
  // -------------------------------------------------------------------------

  private async openAttachmentRecord(row: AttachmentRecordRow): Promise<StoredAttachment> {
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
    row: AttachmentManifestRow,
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

  private async deleteSessionAttachmentRows(
    executor: Pick<SQLiteTransaction, 'run'>,
    workspaceId: string,
    sessionId: string,
  ): Promise<void> {
    await executor.run(ATTACHMENT_BLOB_DELETE_SESSION, [workspaceId, sessionId]);
    await executor.run(ATTACHMENT_RECORD_DELETE_SESSION, [workspaceId, sessionId]);
    await executor.run(ATTACHMENT_MANIFEST_DELETE, [workspaceId, sessionId]);
  }

  private async putAttachment(input: PutAttachmentInput): Promise<StoredAttachmentWrite> {
    const thumbnail = input.thumbnail ?? null;
    validateAttachmentWrite(input.metadata, input.original, thumbnail);
    return this.driver.transaction(async (tx) => {
      const workspace = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [input.workspaceId]);
      if (workspace === undefined) {
        throw new NotFound('workspace');
      }
      const session = await tx.get<{ present: number }>(SESSION_EXISTS_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      if (session === undefined) {
        throw new NotFound('session');
      }
      const existing = await tx.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
        input.metadata.attachmentId,
      ]);
      if (existing !== undefined) {
        throw new Conflict(undefined, existing.revision);
      }
      const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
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
      if (manifestRow === undefined) {
        await tx.run(ATTACHMENT_MANIFEST_INSERT, [
          input.workspaceId,
          input.sessionId,
          sealedManifest.nonce,
          sealedManifest.ciphertext,
          sealedManifest.tag,
          manifestRevision,
        ]);
      } else {
        const updated = await tx.run(ATTACHMENT_MANIFEST_UPDATE, [
          sealedManifest.nonce,
          sealedManifest.ciphertext,
          sealedManifest.tag,
          manifestRevision,
          input.workspaceId,
          input.sessionId,
          manifestRow.revision,
        ]);
        if (updated.changes !== 1) {
          throw new Conflict(manifestRow.revision, undefined);
        }
      }
      await tx.run(ATTACHMENT_RECORD_INSERT, [
        input.workspaceId,
        input.sessionId,
        input.metadata.attachmentId,
        sealedRecord.nonce,
        sealedRecord.ciphertext,
        sealedRecord.tag,
        1,
      ]);
      await tx.run(ATTACHMENT_BLOB_INSERT, [
        input.workspaceId,
        input.sessionId,
        input.metadata.attachmentId,
        'original',
        sealedOriginal.nonce,
        sealedOriginal.ciphertext,
        sealedOriginal.tag,
        1,
      ]);
      if (sealedThumbnail !== null) {
        await tx.run(ATTACHMENT_BLOB_INSERT, [
          input.workspaceId,
          input.sessionId,
          input.metadata.attachmentId,
          'thumbnail',
          sealedThumbnail.nonce,
          sealedThumbnail.ciphertext,
          sealedThumbnail.tag,
          1,
        ]);
      }
      return {
        attachment: {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          metadata: input.metadata,
          revision: 1,
        },
        manifest: { manifest: nextManifest, revision: manifestRevision },
      };
    });
  }

  private async getAttachment(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
  ): Promise<StoredAttachment> {
    const row = await this.driver.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
      workspaceId,
      sessionId,
      attachmentId,
    ]);
    if (row === undefined) {
      throw new NotFound('attachment');
    }
    return this.openAttachmentRecord(row);
  }

  private async listAttachments(
    workspaceId: string,
    sessionId: string,
  ): Promise<readonly StoredAttachment[]> {
    const rows = await this.driver.all<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_SESSION, [
      workspaceId,
      sessionId,
    ]);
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
    const row = await this.driver.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
      workspaceId,
      sessionId,
    ]);
    return row === undefined ? null : this.openAttachmentManifest(row);
  }

  private async readAttachmentBlob(
    workspaceId: string,
    sessionId: string,
    attachmentId: string,
    variant: AttachmentBlobVariant,
  ): Promise<Uint8Array> {
    const row = await this.driver.get<AttachmentBlobRow>(ATTACHMENT_BLOB_SELECT_ONE, [
      workspaceId,
      sessionId,
      attachmentId,
      variant,
    ]);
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
    return this.driver.transaction(async (tx) => {
      const row = await tx.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
        input.attachmentId,
      ]);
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
      const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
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
      const updated = await tx.run(ATTACHMENT_RECORD_UPDATE, [
        sealedRecord.nonce,
        sealedRecord.ciphertext,
        sealedRecord.tag,
        nextRevision,
        input.workspaceId,
        input.sessionId,
        input.attachmentId,
        input.expectedRevision,
      ]);
      if (updated.changes !== 1) {
        throw new Conflict(input.expectedRevision, undefined);
      }
      const updatedManifest = await tx.run(ATTACHMENT_MANIFEST_UPDATE, [
        sealedManifest.nonce,
        sealedManifest.ciphertext,
        sealedManifest.tag,
        manifestRevision,
        input.workspaceId,
        input.sessionId,
        manifestRow.revision,
      ]);
      if (updatedManifest.changes !== 1) {
        throw new Conflict(manifestRow.revision, undefined);
      }
      if (input.nextState === 'removed') {
        await tx.run(ATTACHMENT_BLOB_DELETE_ATTACHMENT, [
          input.workspaceId,
          input.sessionId,
          input.attachmentId,
        ]);
      }
      return {
        attachment: {
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          metadata: nextMetadata,
          revision: nextRevision,
        },
        manifest: { manifest: nextManifest, revision: manifestRevision },
      };
    });
  }

  private async commitSentAttachments(input: CommitSentAttachmentsInput): Promise<{
    readonly attachments: readonly StoredAttachment[];
    readonly manifest: StoredAttachmentManifest;
  }> {
    return this.driver.transaction(async (tx) => {
      const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      if (manifestRow === undefined) {
        throw new NotFound('attachment-manifest');
      }
      const currentManifest = await this.openAttachmentManifest(manifestRow);
      let nextManifest = currentManifest.manifest;
      const updates: Array<{
        readonly row: AttachmentRecordRow;
        readonly metadata: AttachmentMetadata;
        readonly revision: number;
        readonly sealed: EncryptedRow;
      }> = [];
      for (const requested of input.attachments) {
        const row = await tx.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
          input.workspaceId,
          input.sessionId,
          requested.attachmentId,
        ]);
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
      if (updates.length > 0) {
        const sealedManifest = await this.seal(
          ATTACHMENT_MANIFEST_RECORD_KIND,
          attachmentManifestRecordId(input.workspaceId, input.sessionId),
          manifestRevision,
          serializeAttachmentManifest(nextManifest),
        );
        const updatedManifest = await tx.run(ATTACHMENT_MANIFEST_UPDATE, [
          sealedManifest.nonce,
          sealedManifest.ciphertext,
          sealedManifest.tag,
          manifestRevision,
          input.workspaceId,
          input.sessionId,
          manifestRow.revision,
        ]);
        if (updatedManifest.changes !== 1) {
          throw new Conflict(manifestRow.revision, undefined);
        }
      }
      const attachments: StoredAttachment[] = [];
      for (const update of updates) {
        const updated = await tx.run(ATTACHMENT_RECORD_UPDATE, [
          update.sealed.nonce,
          update.sealed.ciphertext,
          update.sealed.tag,
          update.revision,
          input.workspaceId,
          input.sessionId,
          update.metadata.attachmentId,
          update.row.revision,
        ]);
        if (updated.changes !== 1) {
          throw new Conflict(update.row.revision, undefined);
        }
        attachments.push({
          workspaceId: input.workspaceId,
          sessionId: input.sessionId,
          metadata: update.metadata,
          revision: update.revision,
        });
      }
      return {
        attachments,
        manifest:
          updates.length === 0
            ? currentManifest
            : { manifest: nextManifest, revision: manifestRevision },
      };
    });
  }

  private async cancelDraftAttachment(input: CancelDraftAttachmentInput): Promise<{
    readonly deletedId: string;
    readonly manifest: StoredAttachmentManifest | null;
  }> {
    return this.driver.transaction(async (tx) => {
      const row = await tx.get<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
        input.attachmentId,
      ]);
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
      const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      let manifest: StoredAttachmentManifest | null = null;
      if (manifestRow !== undefined) {
        const currentManifest = await this.openAttachmentManifest(manifestRow);
        const nextManifest = manifestAfterRemoval(currentManifest.manifest, input.attachmentId);
        if (nextManifest.entries.length === 0) {
          await tx.run(ATTACHMENT_MANIFEST_DELETE, [input.workspaceId, input.sessionId]);
        } else {
          const manifestRevision = manifestRow.revision + 1;
          const sealedManifest = await this.seal(
            ATTACHMENT_MANIFEST_RECORD_KIND,
            attachmentManifestRecordId(input.workspaceId, input.sessionId),
            manifestRevision,
            serializeAttachmentManifest(nextManifest),
          );
          const updatedManifest = await tx.run(ATTACHMENT_MANIFEST_UPDATE, [
            sealedManifest.nonce,
            sealedManifest.ciphertext,
            sealedManifest.tag,
            manifestRevision,
            input.workspaceId,
            input.sessionId,
            manifestRow.revision,
          ]);
          if (updatedManifest.changes !== 1) {
            throw new Conflict(manifestRow.revision, undefined);
          }
          manifest = { manifest: nextManifest, revision: manifestRevision };
        }
      }
      await tx.run(ATTACHMENT_BLOB_DELETE_ATTACHMENT, [
        input.workspaceId,
        input.sessionId,
        input.attachmentId,
      ]);
      await tx.run(ATTACHMENT_RECORD_DELETE, [
        input.workspaceId,
        input.sessionId,
        input.attachmentId,
      ]);
      return { deletedId: input.attachmentId, manifest };
    });
  }

  private async cancelDraftAttachments(input: CancelDraftAttachmentsInput): Promise<{
    readonly deletedIds: readonly string[];
    readonly manifest: StoredAttachmentManifest | null;
  }> {
    return this.driver.transaction(async (tx) => {
      const manifestRow = await tx.get<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      const currentManifest =
        manifestRow === undefined ? null : await this.openAttachmentManifest(manifestRow);
      const rows = await tx.all<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_SESSION, [
        input.workspaceId,
        input.sessionId,
      ]);
      const deletedIds: string[] = [];
      let nextManifest = currentManifest?.manifest ?? null;
      for (const row of rows) {
        const current = await this.openAttachmentRecord(row);
        const removableDraft =
          isDraftAttachmentState(current.metadata.state) ||
          (current.metadata.state === 'removed' && current.metadata.sentAt === undefined);
        if (!removableDraft) {
          continue;
        }
        deletedIds.push(row.attachment_id);
        await tx.run(ATTACHMENT_BLOB_DELETE_ATTACHMENT, [
          input.workspaceId,
          input.sessionId,
          row.attachment_id,
        ]);
        await tx.run(ATTACHMENT_RECORD_DELETE, [
          input.workspaceId,
          input.sessionId,
          row.attachment_id,
        ]);
        if (nextManifest !== null) {
          nextManifest = manifestAfterRemoval(nextManifest, row.attachment_id);
        }
      }
      if (deletedIds.length === 0) {
        return { deletedIds, manifest: currentManifest };
      }
      if (nextManifest === null || nextManifest.entries.length === 0) {
        await tx.run(ATTACHMENT_MANIFEST_DELETE, [input.workspaceId, input.sessionId]);
        return { deletedIds, manifest: null };
      }
      if (manifestRow === undefined) {
        throw new NotFound('attachment-manifest');
      }
      const manifestRevision = manifestRow.revision + 1;
      const sealedManifest = await this.seal(
        ATTACHMENT_MANIFEST_RECORD_KIND,
        attachmentManifestRecordId(input.workspaceId, input.sessionId),
        manifestRevision,
        serializeAttachmentManifest(nextManifest),
      );
      const updatedManifest = await tx.run(ATTACHMENT_MANIFEST_UPDATE, [
        sealedManifest.nonce,
        sealedManifest.ciphertext,
        sealedManifest.tag,
        manifestRevision,
        input.workspaceId,
        input.sessionId,
        manifestRow.revision,
      ]);
      if (updatedManifest.changes !== 1) {
        throw new Conflict(manifestRow.revision, undefined);
      }
      return {
        deletedIds,
        manifest: { manifest: nextManifest, revision: manifestRevision },
      };
    });
  }

  private async cleanupOrphanAttachments(): Promise<AttachmentOrphanCleanupResult> {
    return this.driver.transaction(async (tx) => {
      const workspaceRows = await tx.all<{ workspace_id: string }>(
        'SELECT workspace_id FROM workspaces',
      );
      const workspaces = new Set(workspaceRows.map((row) => row.workspace_id));
      const sessionRows = await tx.all<{ workspace_id: string; session_id: string }>(
        'SELECT workspace_id, session_id FROM sessions',
      );
      const sessions = new Set(sessionRows.map((row) => `${row.workspace_id}/${row.session_id}`));
      const recordRows = await tx.all<AttachmentRecordRow>(ATTACHMENT_RECORD_SELECT_ALL);
      const orphanRecords: AttachmentRecordRow[] = [];
      const remainingRecords = new Set<string>();
      const remainingSessions = new Set<string>();
      for (const row of recordRows) {
        const sessionKey = `${row.workspace_id}/${row.session_id}`;
        if (!workspaces.has(row.workspace_id) || !sessions.has(sessionKey)) {
          orphanRecords.push(row);
        } else {
          remainingRecords.add(`${sessionKey}/${row.attachment_id}`);
          remainingSessions.add(sessionKey);
        }
      }
      const blobRows = await tx.all<AttachmentBlobRow>(ATTACHMENT_BLOB_SELECT_ALL);
      let deletedBlobs = 0;
      for (const row of blobRows) {
        const sessionKey = `${row.workspace_id}/${row.session_id}`;
        const recordKey = `${sessionKey}/${row.attachment_id}`;
        if (
          !workspaces.has(row.workspace_id) ||
          !sessions.has(sessionKey) ||
          !remainingRecords.has(recordKey)
        ) {
          await tx.run(ATTACHMENT_BLOB_DELETE, [
            row.workspace_id,
            row.session_id,
            row.attachment_id,
            row.variant,
          ]);
          deletedBlobs += 1;
        }
      }
      let deletedAttachments = 0;
      for (const row of orphanRecords) {
        await tx.run(ATTACHMENT_RECORD_DELETE, [
          row.workspace_id,
          row.session_id,
          row.attachment_id,
        ]);
        deletedAttachments += 1;
      }
      const manifestRows = await tx.all<AttachmentManifestRow>(ATTACHMENT_MANIFEST_SELECT_ALL);
      let deletedManifests = 0;
      for (const row of manifestRows) {
        const sessionKey = `${row.workspace_id}/${row.session_id}`;
        if (
          !workspaces.has(row.workspace_id) ||
          !sessions.has(sessionKey) ||
          !remainingSessions.has(sessionKey)
        ) {
          await tx.run(ATTACHMENT_MANIFEST_DELETE, [row.workspace_id, row.session_id]);
          deletedManifests += 1;
        }
      }
      return { deletedAttachments, deletedBlobs, deletedManifests };
    });
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private parseWorkspace(input: unknown): WorkspaceDocument {
    const result = parseWorkspaceDocument(input, {
      ...(this.generateProjectId === undefined
        ? {}
        : { generateProjectId: this.generateProjectId }),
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

  private async openProviderCatalog(row: ProviderCatalogRow): Promise<StoredProviderCatalog> {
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
  ): Promise<EncryptedRow> {
    return this.sealBytes(kind, id, revision, encodeUtf8(plaintext));
  }

  private async sealBytes(
    kind: string,
    id: string,
    revision: number,
    plaintext: Uint8Array,
  ): Promise<EncryptedRow> {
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

  private async openRecord(kind: string, id: string, row: EncryptedRow): Promise<string> {
    return decodeUtf8(await this.openBytes(kind, id, row));
  }

  private async openBytes(kind: string, id: string, row: EncryptedRow): Promise<Uint8Array> {
    return this.vault.decrypt({
      nonce: row.nonce,
      ciphertext: row.ciphertext,
      tag: row.tag,
      aad: this.encodeAad({ kind, id, revision: row.revision }),
    });
  }

  private async decodeWorkspace(row: WorkspaceRow): Promise<DecodedWorkspace> {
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
    const document = this.parseWorkspace(json);
    if (document.workspace_id !== row.workspace_id) {
      throw new Error('The workspace document is invalid.');
    }
    return {
      document,
      migrated: typeof rawVersion === 'number' && rawVersion < PRODUCT_SCHEMA_VERSION,
    };
  }

  private async openWorkspace(row: WorkspaceRow): Promise<StoredWorkspace> {
    const decoded = await this.decodeWorkspace(row);
    return { document: decoded.document, revision: row.revision };
  }

  private async openSession(row: SessionRow): Promise<StoredSession> {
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

  private async readWorkspace(
    tx: SQLiteTransaction,
    workspaceId: string,
  ): Promise<WorkspaceSnapshot> {
    const row = await tx.get<WorkspaceRow>(WORKSPACE_SELECT_ONE, [workspaceId]);
    if (row === undefined) {
      throw new NotFound('workspace');
    }
    return this.openWorkspace(row);
  }

  private async readIndex(workspaceId: string): Promise<SessionIndexEntry[]> {
    const workspace = await this.get(workspaceId);
    return [...workspace.document.sessionIndex];
  }

  private async writeWorkspace(
    tx: SQLiteTransaction,
    workspaceId: string,
    expectedRevision: number,
    sealed: EncryptedRow,
  ): Promise<void> {
    const updated = await tx.run(WORKSPACE_UPDATE, [
      sealed.nonce,
      sealed.ciphertext,
      sealed.tag,
      sealed.revision,
      workspaceId,
      expectedRevision,
    ]);
    if (updated.changes !== 1) {
      throw new Conflict(expectedRevision, undefined);
    }
  }

  /**
   * One optimistic transaction for rename/archive/append.
   *
   * The workspace row (index) is written first, then the session row
   * (payload), both guarded by their read revisions. A failure after either
   * write rejects the transaction, so the driver restores both.
   */
  private async mutateSession(
    input: SessionRevisionInput,
    mutate: (context: SessionMutationContext) => SessionMutationResult,
  ): Promise<StoredSession> {
    return this.driver.transaction(async (tx) => {
      const workspace = await this.readWorkspace(tx, input.workspaceId);
      const session = await tx.get<SessionRow>(SESSION_SELECT_ONE, [
        input.workspaceId,
        input.sessionId,
      ]);
      if (session === undefined) {
        throw new NotFound('session');
      }
      if (session.revision !== input.expectedRevision) {
        throw new Conflict(input.expectedRevision, session.revision);
      }
      const entry = workspace.document.sessionIndex.find(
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
      const result = mutate({
        workspace: workspace.document,
        workspaceRevision: workspace.revision,
        entry,
        sessionRevision: session.revision,
        payload,
        payloadText,
      });
      const nextPayload = result.payload ?? payloadText;

      const nextDocument = this.parseWorkspace({
        ...workspace.document,
        sessionIndex: workspace.document.sessionIndex.map((candidate) =>
          candidate.id === input.sessionId ? result.entry : candidate,
        ),
      });
      const nextWorkspaceRevision = workspace.revision + 1;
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

      await this.writeWorkspace(tx, input.workspaceId, workspace.revision, sealedWorkspace);
      const updated = await tx.run(SESSION_UPDATE, [
        sealedSession.nonce,
        sealedSession.ciphertext,
        sealedSession.tag,
        nextSessionRevision,
        input.workspaceId,
        input.sessionId,
        input.expectedRevision,
      ]);
      if (updated.changes !== 1) {
        throw new Conflict(input.expectedRevision, undefined);
      }

      return {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        payload: nextPayload,
        revision: nextSessionRevision,
      };
    });
  }
}

/**
 * Remove every protected encrypted record in one transaction.
 *
 * Used by the vault reset lifecycle so a confirmed reset leaves no workspace,
 * session, memory, attachment, search-audit, provider or vault row behind.
 * Children go before parents even when foreign-key enforcement is off.
 */
export async function clearSqliteProtectedRecords(
  executor: Pick<SQLiteTransaction, 'run'>,
): Promise<void> {
  await executor.run('DELETE FROM vault');
  await executor.run('DELETE FROM search_audits');
  await executor.run('DELETE FROM attachment_blobs');
  await executor.run('DELETE FROM attachment_records');
  await executor.run('DELETE FROM attachment_manifests');
  await executor.run('DELETE FROM memory');
  await executor.run('DELETE FROM workspaces');
  await executor.run('DELETE FROM provider_secrets');
  await executor.run('DELETE FROM provider_catalog');
}

/** Construct the SQLite repositories from a driver, a vault and the AAD encoder. */
export function createSqliteStore(options: SqliteStoreOptions): SqliteStore {
  return new SqliteStore(options);
}
