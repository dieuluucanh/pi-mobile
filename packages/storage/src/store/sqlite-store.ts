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

import { Conflict, NotFound } from '../errors.js';
import type {
  AppendMessageInput,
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
  SessionRevisionInput,
  SetSessionArchivedInput,
  SQLiteDriver,
  SQLiteTransaction,
  StoredMemory,
  StoredProviderCatalog,
  StoredProviderSecret,
  StoredSession,
  StoredWorkspace,
  Vault,
  WorkspaceRepository,
} from '../ports.js';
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

interface WorkspaceSnapshot {
  readonly document: WorkspaceDocument;
  readonly revision: number;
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
export class SqliteStore implements WorkspaceRepository, SessionRepository, MemoryRepository {
  private readonly driver: SQLiteDriver;
  private readonly vault: Vault;
  private readonly encodeAad: RecordAadEncoder;

  /** Encrypted global provider catalog (singleton). */
  readonly providerCatalog: ProviderCatalogRepository;
  /** Encrypted provider secrets keyed by opaque `SecretRef`. */
  readonly providerSecrets: ProviderSecretRepository;

  constructor(options: SqliteStoreOptions) {
    this.driver = options.driver;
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
    const row = await this.driver.get<WorkspaceRow>(WORKSPACE_SELECT_ONE, [workspaceId]);
    if (row === undefined) {
      throw new NotFound('workspace');
    }
    return this.openWorkspace(row);
  }

  async list(): Promise<readonly StoredWorkspace[]> {
    const rows = await this.driver.all<WorkspaceRow>(WORKSPACE_SELECT_ALL);
    const workspaces: StoredWorkspace[] = [];
    for (const row of rows) {
      workspaces.push(await this.openWorkspace(row));
    }
    return workspaces;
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

  async delete(workspaceId: string, expectedRevision: number): Promise<void> {
    await this.driver.transaction(async (tx) => {
      const existing = await tx.get<{ revision: number }>(WORKSPACE_REVISION, [workspaceId]);
      if (existing === undefined) {
        throw new NotFound('workspace');
      }
      if (existing.revision !== expectedRevision) {
        throw new Conflict(expectedRevision, existing.revision);
      }
      // The index lives in the workspace row, every payload in `sessions` and
      // every memory record in `memory`. Explicit deletes keep the cascade
      // atomic even without FK enforcement; memory goes first so no record
      // outlives the workspace row.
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

      const entry: SessionIndexEntry = {
        id: input.sessionId,
        title,
        updatedAt: input.now,
        archived: false,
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

  private async openWorkspace(row: WorkspaceRow): Promise<StoredWorkspace> {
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
    const row = await this.driver.get<WorkspaceRow>(WORKSPACE_SELECT_ONE, [workspaceId]);
    if (row === undefined) {
      throw new NotFound('workspace');
    }
    const workspace = await this.openWorkspace(row);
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

/** Construct the SQLite repositories from a driver, a vault and the AAD encoder. */
export function createSqliteStore(options: SqliteStoreOptions): SqliteStore {
  return new SqliteStore(options);
}
