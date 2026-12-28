/**
 * Neutral persistence ports.
 *
 * This module is platform-free: it imports no Node, DOM, Expo, React Native or
 * adapter module, and it declares no clock or id generator. Callers pass
 * explicit `now` timestamps and ids, so behaviour stays deterministic and
 * testable. Platform adapters implement these interfaces from the `./web`,
 * `./expo` and `./node` entries.
 */
import type {
  ConfigCatalog,
  SessionIndexEntry,
  SecretRef,
  WorkspaceDocument,
} from '@pi-mobile/core';

// ---------------------------------------------------------------------------
// Crypto
// ---------------------------------------------------------------------------

/** An AES-256-GCM result. The 128-bit tag is separate and no key is returned. */
export interface EncryptedRecord {
  /** 96-bit nonce generated fresh by the adapter from its injected random port. */
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  /** 128-bit authentication tag. */
  readonly tag: Uint8Array;
}

export interface CryptoEncryptInput {
  readonly key: Uint8Array;
  readonly plaintext: Uint8Array;
  readonly aad: Uint8Array;
}

export interface CryptoDecryptInput {
  readonly key: Uint8Array;
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
  readonly aad: Uint8Array;
}

/**
 * Authenticated encryption capability.
 *
 * `encrypt` deliberately takes no nonce: the adapter always draws a fresh
 * 96-bit nonce from the injected random port, so a caller cannot request nonce
 * reuse. `decrypt` returns plaintext only and never a key.
 */
export interface CryptoPort {
  randomBytes(length: number): Uint8Array;
  encrypt(input: CryptoEncryptInput): Promise<EncryptedRecord>;
  decrypt(input: CryptoDecryptInput): Promise<Uint8Array>;
}

export interface KdfDeriveInput {
  readonly passphrase: string;
  readonly salt: Uint8Array;
  readonly iterations: number;
}

/**
 * Key derivation capability, separate from `CryptoPort`.
 *
 * Web/Node compose the WebCrypto PBKDF2-HMAC-SHA-256 port. Native has no KDF
 * (noble provides none) and therefore composes no `KdfPort`, refusing the
 * passphrase key source instead of falling back to a weaker derivation.
 */
export interface KdfPort {
  deriveKey(input: KdfDeriveInput): Promise<Uint8Array>;
}

// ---------------------------------------------------------------------------
// SQLite driver
// ---------------------------------------------------------------------------

/** A value bindable to a SQLite statement. BLOBs are `Uint8Array`. */
export type SQLiteValue = string | number | bigint | null | Uint8Array;
export type SQLiteParams = readonly SQLiteValue[];

export interface SQLiteRunResult {
  readonly changes: number;
  readonly lastInsertRowid: number | bigint;
}

/**
 * Statement surface available inside a transaction.
 *
 * A transaction callback receives only this handle: it cannot open, close or
 * nest another transaction, which keeps `transaction(fn)` exclusive.
 */
export interface SQLiteTransaction {
  exec(sql: string): Promise<void>;
  run(sql: string, params?: SQLiteParams): Promise<SQLiteRunResult>;
  all<Row = unknown>(sql: string, params?: SQLiteParams): Promise<Row[]>;
  get<Row = unknown>(sql: string, params?: SQLiteParams): Promise<Row | undefined>;
}

/**
 * Promise-based SQLite connection.
 *
 * `transaction(fn)` is exclusive: the adapter serializes or locks around the
 * callback, commits when it resolves and rolls back when it rejects.
 */
export interface SQLiteDriver extends SQLiteTransaction {
  open(): Promise<void>;
  transaction<Result>(fn: (transaction: SQLiteTransaction) => Promise<Result>): Promise<Result>;
  close(): Promise<void>;
}

// ---------------------------------------------------------------------------
// Secure key store
// ---------------------------------------------------------------------------

/** Durable key storage (SecureStore on mobile). Values are never logged. */
export interface SecureKeyStore {
  get(keyId: string): Promise<Uint8Array | null>;
  set(keyId: string, key: Uint8Array): Promise<void>;
  delete(keyId: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// Repositories
// ---------------------------------------------------------------------------

export interface StoredWorkspace {
  readonly document: WorkspaceDocument;
  readonly revision: number;
}

export interface StoredSession {
  readonly workspaceId: string;
  readonly sessionId: string;
  /** Pi JSONL session payload produced and consumed only through the F0 codec. */
  readonly payload: string;
  readonly revision: number;
}

/**
 * The session-list page size shared by the stores, the shells and the corpus
 * measurement. It is the default page length, not an upper bound on
 * `SessionPageRequest.limit`.
 */
export const SESSION_PAGE_SIZE = 50;

export interface SessionPageRequest {
  readonly offset: number;
  readonly limit: number;
}

export interface SessionPage {
  readonly items: readonly SessionIndexEntry[];
  readonly total: number;
  readonly hasMore: boolean;
}

export interface CreateSessionInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly payload: string;
  /** Explicit ISO timestamp; no wall clock is read. */
  readonly now: string;
}

export interface SessionRevisionInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly expectedRevision: number;
  /** Explicit ISO timestamp; no wall clock is read. */
  readonly now: string;
}

export interface RenameSessionInput extends SessionRevisionInput {
  readonly title: string;
}

export interface SetSessionArchivedInput extends SessionRevisionInput {
  readonly archived: boolean;
}

export interface AppendMessageInput extends SessionRevisionInput {
  /** The complete next payload, already encoded through the Pi codec. */
  readonly payload: string;
}

export interface DeleteSessionInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly expectedRevision: number;
}

/**
 * Encrypted workspace documents, including the session index.
 *
 * Every mutation is optimistic: it takes the revision the caller read and
 * fails with `Conflict` instead of overwriting a newer write. Listing decrypts
 * only the workspace document; no plaintext metadata is stored separately.
 */
export interface WorkspaceRepository {
  create(document: WorkspaceDocument): Promise<StoredWorkspace>;
  get(workspaceId: string): Promise<StoredWorkspace>;
  list(): Promise<readonly StoredWorkspace[]>;
  update(document: WorkspaceDocument, expectedRevision: number): Promise<StoredWorkspace>;
  delete(workspaceId: string, expectedRevision: number): Promise<void>;
}

/**
 * Encrypted session payloads plus the session index inside the workspace
 * document.
 *
 * Each mutation updates the index entry and the payload in one optimistic
 * transaction. `listSessions`/`listSessionsPage` decrypt only the small index
 * and never read a payload; ordering is `updatedAt DESC, id ASC`.
 */
export interface SessionRepository {
  createSession(input: CreateSessionInput): Promise<StoredSession>;
  getSession(workspaceId: string, sessionId: string): Promise<StoredSession>;
  listSessions(workspaceId: string): Promise<readonly SessionIndexEntry[]>;
  listSessionsPage(workspaceId: string, page: SessionPageRequest): Promise<SessionPage>;
  renameSession(input: RenameSessionInput): Promise<StoredSession>;
  setSessionArchived(input: SetSessionArchivedInput): Promise<StoredSession>;
  appendMessage(input: AppendMessageInput): Promise<StoredSession>;
  deleteSession(input: DeleteSessionInput): Promise<void>;
}

// ---------------------------------------------------------------------------
// Memory
// ---------------------------------------------------------------------------

/** Opaque identity of one stored memory record, including its revision. */
export interface MemoryRef {
  readonly workspaceId: string;
  readonly memoryId: string;
  readonly revision: number;
}

export interface StoredMemory {
  readonly ref: MemoryRef;
  /**
   * Opaque encoded text. The core memory codec owns its shape; storage never
   * parses, interprets or re-encodes it.
   */
  readonly document: string;
}

/**
 * Encrypted memory records.
 *
 * Only ciphertext plus the pre-existing columns (`memory_id`, `workspace_id`,
 * nonce/ciphertext/tag and the optimistic revision) are stored: there is no
 * plaintext title, scope, tag or body column, and `listMemoryRefs` returns no
 * title, scope or body. A record's AAD binds `${workspaceId}/${memoryId}` and
 * its stored revision, so a ciphertext moved to another workspace, id or
 * revision cannot authenticate.
 *
 * `memory_id` is the sole primary key, so ids share one namespace across every
 * workspace. `createMemory` is therefore fail-closed: a duplicate id in *any*
 * workspace is a `Conflict` and never overwrites the existing record.
 *
 * `getMemory` reads by workspace and memory id and builds the AAD from the
 * *stored* revision: a stale `ref.revision` is a `Conflict(ref.revision,
 * stored.revision)` (never an authentication error), and a missing row is
 * `NotFound('memory')`. `updateMemory`/`deleteMemory` are optimistic and fail
 * with `Conflict` instead of overwriting a newer write.
 */
export interface MemoryRepository {
  createMemory(input: {
    workspaceId: string;
    memoryId: string;
    document: string;
  }): Promise<StoredMemory>;
  getMemory(ref: MemoryRef): Promise<StoredMemory>;
  listMemoryRefs(workspaceId?: string): Promise<readonly MemoryRef[]>;
  updateMemory(input: {
    ref: MemoryRef;
    expectedRevision: number;
    document: string;
  }): Promise<StoredMemory>;
  deleteMemory(ref: MemoryRef, expectedRevision: number): Promise<void>;
}

// ---------------------------------------------------------------------------
// Providers and secrets
// ---------------------------------------------------------------------------

export interface StoredProviderCatalog {
  readonly catalog: ConfigCatalog;
  readonly revision: number;
}

export interface StoredProviderSecret {
  readonly ref: SecretRef;
  readonly secret: Uint8Array;
  readonly revision: number;
}

/**
 * The single encrypted global provider catalog.
 *
 * The catalog document is ordinary sensitive configuration, stored only as
 * ciphertext under AAD `{ kind: 'provider-catalog', id: 'global', revision }`.
 * `get` returns `null` before the first write. `put` with `null` inserts
 * revision 1; `put` with a revision updates optimistically to that revision + 1
 * and fails with `Conflict` instead of overwriting a newer write.
 */
export interface ProviderCatalogRepository {
  get(): Promise<StoredProviderCatalog | null>;
  put(catalog: ConfigCatalog, expectedRevision: number | null): Promise<StoredProviderCatalog>;
}

/**
 * Encrypted provider secrets keyed by an opaque app-issued `SecretRef`.
 *
 * Revisions are explicit: a first put inserts revision 1; an update encrypts
 * with AAD `{ kind: 'provider-secret', id: ref, revision: expected + 1 }` and
 * writes that revision atomically, so a stale expectation is a `Conflict` with
 * the stored row unchanged. `delete` is revision-checked too. `listRefs`
 * returns opaque ids only and never secret bytes.
 */
export interface ProviderSecretRepository {
  put(ref: SecretRef, secretBytes: Uint8Array, expectedRevision: number | null): Promise<number>;
  get(ref: SecretRef): Promise<StoredProviderSecret>;
  delete(ref: SecretRef, expectedRevision: number): Promise<void>;
  listRefs(): Promise<readonly SecretRef[]>;
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

export type VaultKeySource = 'passphrase' | 'secure-store';

export type VaultState = 'new' | 'locked' | 'unlocked';

export type VaultCreateOptions =
  | { readonly keySource: 'passphrase'; readonly passphrase: string }
  | { readonly keySource: 'secure-store'; readonly keyHandle: string };

export type VaultUnlockOptions =
  | { readonly keySource: 'passphrase'; readonly passphrase: string }
  | { readonly keySource: 'secure-store'; readonly keyHandle: string };

export interface VaultEncryptInput {
  readonly plaintext: Uint8Array;
  readonly aad: Uint8Array;
}

export interface VaultDecryptInput {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
  readonly aad: Uint8Array;
}

/**
 * Vault state machine and record encryption.
 *
 * `lock()` zero-fills and drops the data key; every later operation fails with
 * `VaultLocked`. A locked or uninitialized vault never returns plaintext or
 * stores plaintext.
 */
export interface Vault {
  readonly state: VaultState;
  create(options: VaultCreateOptions): Promise<void>;
  unlock(options: VaultUnlockOptions): Promise<void>;
  lock(): void;
  reset(confirmation: string): Promise<void>;
  encrypt(input: VaultEncryptInput): Promise<EncryptedRecord>;
  decrypt(input: VaultDecryptInput): Promise<Uint8Array>;
}

/**
 * Opaque secret slots.
 *
 * `issue` returns an app-issued `SecretRef`, `read` re-checks that this vault
 * owns the ref before returning bytes, and `revoke` removes the slot. No
 * operation puts a secret in an error.
 */
export interface SecretVault {
  issue(secret: Uint8Array): Promise<SecretRef>;
  read(ref: SecretRef): Promise<Uint8Array>;
  revoke(ref: SecretRef): Promise<void>;
  /** Zeroize and remove every session-only slot during a manual lock. */
  clear(): void;
}
