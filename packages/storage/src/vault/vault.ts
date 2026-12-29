/**
 * Vault state machine, passphrase policy, reset/lock semantics and the opaque
 * secret slot store.
 *
 * A vault starts `new` (no envelope), becomes `locked` once an envelope is
 * loaded and `unlocked` only after the data key is recovered and the verifier
 * confirms it. The data key lives in memory only: `lock()` zero-fills and drops
 * it, and every later operation fails with `VaultLocked`. There is no
 * plaintext fallback: without a crypto port or (for a passphrase envelope) a
 * KDF port the vault refuses with `VaultUnavailable`.
 */
import { isSecretRef, type SecretRef } from '@pi-mobile/core';

import {
  NotFound,
  RecordAuthenticationFailed,
  VaultCorrupted,
  VaultLocked,
  VaultUnavailable,
  WrongPassphrase,
} from '../errors.js';
import type {
  CryptoPort,
  EncryptedRecord,
  KdfPort,
  HistoryKeyStore,
  SecretVault,
  SecureKeyStore,
  Vault,
  VaultCreateOptions,
  VaultDecryptInput,
  VaultEncryptInput,
  VaultState,
  VaultUnlockOptions,
} from '../ports.js';
import { decodeBase64Url, encodeBase64Url } from './base64url.js';
import {
  VAULT_DATA_KEY_BYTES,
  VAULT_ENVELOPE_VERSION,
  VAULT_KDF_ID,
  VAULT_KDF_ITERATIONS,
  VAULT_SALT_BYTES,
  VAULT_VERIFIER_AAD,
  VAULT_VERIFIER_CHECK_VALUE,
  VAULT_WRAP_AAD,
  decodeEnvelopeCiphertext,
  decodeEnvelopeWrap,
  encodeEnvelopeCiphertext,
  encodeUtf8,
  parseVaultEnvelope,
  serializeVaultEnvelope,
  type EnvelopeCiphertext,
  type HistoryKeyVaultEnvelope,
  type PassphraseVaultEnvelope,
  type SecureStoreVaultEnvelope,
  type VaultEnvelope,
} from './envelope.js';

// ---------------------------------------------------------------------------
// Policy constants
// ---------------------------------------------------------------------------

/** Minimum passphrase length in Unicode code points. */
export const MIN_PASSPHRASE_CODE_POINTS = 12 as const;

/** Documented defaults that are always refused, whatever their length. */
export const DEFAULT_PASSPHRASES: readonly string[] = ['password', 'passphrase', 'changeme'];

/** The exact token a destructive reset requires. */
export const VAULT_RESET_CONFIRMATION = 'reset-vault' as const;

export type PassphrasePolicyReason = 'empty' | 'too-short' | 'default';

/**
 * A passphrase was refused by policy.
 *
 * The reason is a fixed token and the message never contains the passphrase.
 */
export class PassphrasePolicyError extends Error {
  readonly code = 'PassphrasePolicyError' as const;
  readonly reason: PassphrasePolicyReason;

  constructor(reason: PassphrasePolicyReason) {
    super('The passphrase does not meet the vault policy.');
    this.name = 'PassphrasePolicyError';
    this.reason = reason;
  }
}

export type VaultConfirmationPurpose = 'create' | 'reset';

/** A confirmation was missing or did not match exactly. */
export class VaultConfirmationError extends Error {
  readonly code = 'VaultConfirmationError' as const;
  readonly purpose: VaultConfirmationPurpose;

  constructor(purpose: VaultConfirmationPurpose) {
    super('The vault confirmation did not match.');
    this.name = 'VaultConfirmationError';
    this.purpose = purpose;
  }
}

/** `create` was called on a vault that already has an envelope. */
export class VaultAlreadyInitialized extends Error {
  readonly code = 'VaultAlreadyInitialized' as const;

  constructor() {
    super('The vault is already initialized.');
    this.name = 'VaultAlreadyInitialized';
  }
}

/**
 * Enforce the passphrase policy.
 *
 * Empty or whitespace-only, fewer than 12 code points and the documented
 * defaults are refused. The passphrase is never trimmed or rewritten: the
 * checks only inspect it, and derivation always uses the exact string.
 */
export function assertPassphrasePolicy(passphrase: string): void {
  if (passphrase.trim().length === 0) {
    throw new PassphrasePolicyError('empty');
  }
  if ([...passphrase].length < MIN_PASSPHRASE_CODE_POINTS) {
    throw new PassphrasePolicyError('too-short');
  }
  if (DEFAULT_PASSPHRASES.includes(passphrase.trim().toLowerCase())) {
    throw new PassphrasePolicyError('default');
  }
}

// ---------------------------------------------------------------------------
// Persistence and dependencies
// ---------------------------------------------------------------------------

/**
 * Vault metadata persistence.
 *
 * `clear()` is one transaction: it removes the envelope and every protected
 * record the vault owns. The implementation is the storage adapter; the vault
 * never issues partial deletes.
 */
export interface VaultPersistence {
  readEnvelope(): Promise<string | undefined>;
  writeEnvelope(envelope: string, version: number): Promise<void>;
  clear(): Promise<void>;
}

/** Backwards-compatible alias used by adapter code. */
export type VaultStore = VaultPersistence;

export interface VaultDependencies {
  /** AES-GCM + random source. Absent means the vault refuses, never plaintext. */
  readonly crypto?: CryptoPort | undefined;
  /** PBKDF2 port. Native composes none, so passphrase envelopes are refused. */
  readonly kdf?: KdfPort | undefined;
  /** SecureStore-backed data key (mobile). */
  readonly keyStore?: SecureKeyStore | undefined;
  /** Handle-based origin history key (Web, ADR 0006). */
  readonly historyKeys?: HistoryKeyStore | undefined;
  /** Envelope/protected-record persistence. */
  readonly persistence?: VaultPersistence | undefined;
}

// ---------------------------------------------------------------------------
// Small pure helpers
// ---------------------------------------------------------------------------

function zeroize(bytes: Uint8Array | undefined): void {
  bytes?.fill(0);
}

function utf8(text: string): Uint8Array {
  return encodeUtf8(text);
}

function equalBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.length !== right.length) {
    return false;
  }
  let difference = 0;
  for (let index = 0; index < left.length; index += 1) {
    difference |= left[index]! ^ right[index]!;
  }
  return difference === 0;
}

// ---------------------------------------------------------------------------
// Vault
// ---------------------------------------------------------------------------

export class VaultImpl implements Vault {
  private readonly dependencies: VaultDependencies;
  private envelopeValue: VaultEnvelope | undefined;
  private dataKeyValue: Uint8Array | undefined;
  private historyHandleValue: string | undefined;
  private stateValue: VaultState = 'new';

  constructor(dependencies: VaultDependencies = {}) {
    this.dependencies = dependencies;
  }

  get state(): VaultState {
    return this.stateValue;
  }

  /** Load the persisted envelope (if any) and move to `locked` or `new`. */
  async load(): Promise<VaultState> {
    const persistence = this.requirePersistence();
    const raw = await persistence.readEnvelope();
    if (raw === undefined) {
      this.envelopeValue = undefined;
      this.stateValue = 'new';
      return this.stateValue;
    }
    this.envelopeValue = parseVaultEnvelope(raw);
    this.stateValue = 'locked';
    return this.stateValue;
  }

  /**
   * Create a new vault.
   *
   * A passphrase vault requires the exact confirmation as the second argument
   * (or as `confirmation` on the options object) and enforces the passphrase
   * policy before anything is written.
   */
  async create(options: VaultCreateOptions, confirmation?: string): Promise<void> {
    if (this.envelopeValue !== undefined) {
      throw new VaultAlreadyInitialized();
    }
    const crypto = this.requireCrypto();
    const persistence = this.requirePersistence();

    let envelope: VaultEnvelope;
    let dataKey: Uint8Array | undefined;
    let historyHandle: string | undefined;
    let historyKeyCreated = false;

    if (options.keySource === 'passphrase') {
      assertPassphrasePolicy(options.passphrase);
      const supplied =
        confirmation ??
        ('confirmation' in options && typeof options.confirmation === 'string'
          ? options.confirmation
          : undefined);
      if (supplied === undefined || supplied !== options.passphrase) {
        throw new VaultConfirmationError('create');
      }
      const kdf = this.requireKdf();
      const salt = crypto.randomBytes(VAULT_SALT_BYTES);
      const kek = await kdf.deriveKey({
        passphrase: options.passphrase,
        salt,
        iterations: VAULT_KDF_ITERATIONS,
      });
      dataKey = crypto.randomBytes(VAULT_DATA_KEY_BYTES);
      let wrap: EncryptedRecord;
      try {
        wrap = await crypto.encrypt({
          key: kek,
          plaintext: dataKey,
          aad: utf8(VAULT_WRAP_AAD),
        });
      } finally {
        zeroize(kek);
      }
      const verifier = await this.createVerifier(crypto, dataKey);
      const passphraseEnvelope: PassphraseVaultEnvelope = {
        version: VAULT_ENVELOPE_VERSION,
        keySource: 'passphrase',
        kdf: {
          id: VAULT_KDF_ID,
          salt: encodeBase64Url(salt),
          iterations: VAULT_KDF_ITERATIONS,
        },
        wrap: {
          nonce: encodeBase64Url(wrap.nonce),
          wrappedDataKey: encodeBase64Url(wrap.ciphertext),
          tag: encodeBase64Url(wrap.tag),
          aad: VAULT_WRAP_AAD,
        },
        verifier,
      };
      envelope = passphraseEnvelope;
    } else if (options.keySource === 'secure-store') {
      const keyStore = this.requireKeyStore();
      if (options.keyHandle.length === 0) {
        throw new VaultConfirmationError('create');
      }
      dataKey = crypto.randomBytes(VAULT_DATA_KEY_BYTES);
      const verifier = await this.createVerifier(crypto, dataKey);
      const secureStoreEnvelope: SecureStoreVaultEnvelope = {
        version: VAULT_ENVELOPE_VERSION,
        keySource: 'secure-store',
        keyHandle: options.keyHandle,
        verifier,
      };
      envelope = secureStoreEnvelope;
      await keyStore.set(options.keyHandle, dataKey);
    } else {
      const historyKeys = this.requireHistoryKeys();
      if (options.keyHandle.length === 0) {
        throw new VaultConfirmationError('create');
      }
      // Key creation is idempotent and race-safe: an interrupted previous
      // attempt reuses the existing non-extractable handle instead of
      // replacing it. Only a record this call created is removed on failure.
      const outcome = await historyKeys.create(options.keyHandle);
      historyKeyCreated = outcome.created;
      let verifier: EnvelopeCiphertext;
      try {
        const encrypted = await historyKeys.encrypt({
          handle: options.keyHandle,
          plaintext: VAULT_VERIFIER_CHECK_VALUE,
          aad: utf8(VAULT_VERIFIER_AAD),
        });
        verifier = encodeEnvelopeCiphertext(encrypted);
      } catch (error) {
        if (outcome.created) {
          await historyKeys.delete(options.keyHandle).catch(() => undefined);
        }
        throw error;
      }
      const historyEnvelope: HistoryKeyVaultEnvelope = {
        version: VAULT_ENVELOPE_VERSION,
        keySource: 'history-key',
        keyHandle: options.keyHandle,
        verifier,
      };
      envelope = historyEnvelope;
      historyHandle = options.keyHandle;
    }

    try {
      await persistence.writeEnvelope(serializeVaultEnvelope(envelope), envelope.version);
    } catch (error) {
      if (envelope.keySource === 'secure-store') {
        await this.dependencies.keyStore?.delete(envelope.keyHandle);
      } else if (
        envelope.keySource === 'history-key' &&
        historyKeyCreated &&
        historyHandle !== undefined
      ) {
        await this.dependencies.historyKeys?.delete(historyHandle).catch(() => undefined);
      }
      zeroize(dataKey);
      throw error;
    }
    this.envelopeValue = envelope;
    this.dataKeyValue = dataKey;
    this.historyHandleValue = historyHandle;
    this.stateValue = 'unlocked';
  }

  /** Unlock with the passphrase or the durable secure-store key. */
  async unlock(options: VaultUnlockOptions): Promise<void> {
    const persistence = this.requirePersistence();
    const raw = await persistence.readEnvelope();
    if (raw === undefined) {
      this.envelopeValue = undefined;
      this.stateValue = 'new';
      throw new NotFound('vault');
    }
    this.envelopeValue = parseVaultEnvelope(raw);
    this.stateValue = 'locked';
    const envelope = this.envelopeValue;
    const crypto = this.requireCrypto();

    if (envelope.keySource === 'passphrase') {
      if (options.keySource !== 'passphrase') {
        throw new VaultCorrupted();
      }
      const kdf = this.requireKdf();
      const kek = await kdf.deriveKey({
        passphrase: options.passphrase,
        salt: decodeBase64Url(envelope.kdf.salt),
        iterations: envelope.kdf.iterations,
      });
      let dataKey: Uint8Array;
      try {
        const wrap = decodeEnvelopeWrap(envelope.wrap);
        dataKey = await crypto.decrypt({
          key: kek,
          nonce: wrap.nonce,
          ciphertext: wrap.ciphertext,
          tag: wrap.tag,
          aad: utf8(VAULT_WRAP_AAD),
        });
      } catch {
        throw new WrongPassphrase();
      } finally {
        zeroize(kek);
      }
      if (dataKey.length !== VAULT_DATA_KEY_BYTES) {
        zeroize(dataKey);
        throw new VaultCorrupted();
      }
      await this.verifyDataKey(crypto, dataKey, envelope.verifier);
      this.dataKeyValue = dataKey;
      this.stateValue = 'unlocked';
      return;
    }

    if (envelope.keySource === 'history-key') {
      if (options.keySource !== 'history-key') {
        throw new VaultCorrupted();
      }
      const historyKeys = this.requireHistoryKeys();
      if (!(await historyKeys.has(envelope.keyHandle))) {
        throw new VaultUnavailable('missing-key');
      }
      await this.verifyHistoryHandle(historyKeys, envelope.keyHandle, envelope.verifier);
      this.historyHandleValue = envelope.keyHandle;
      this.dataKeyValue = undefined;
      this.stateValue = 'unlocked';
      return;
    }

    if (envelope.keySource !== 'secure-store') {
      throw new VaultCorrupted();
    }
    if (options.keySource !== 'secure-store') {
      throw new VaultCorrupted();
    }
    const keyStore = this.requireKeyStore();
    const dataKey = await keyStore.get(envelope.keyHandle);
    if (dataKey === null) {
      throw new VaultUnavailable('missing-key');
    }
    if (dataKey.length !== VAULT_DATA_KEY_BYTES) {
      zeroize(dataKey);
      throw new VaultCorrupted();
    }
    await this.verifyDataKey(crypto, dataKey, envelope.verifier);
    this.dataKeyValue = dataKey;
    this.historyHandleValue = undefined;
    this.stateValue = 'unlocked';
  }

  /** Zero-fill and drop the live key. Later operations fail `VaultLocked`. */
  lock(): void {
    zeroize(this.dataKeyValue);
    this.dataKeyValue = undefined;
    this.historyHandleValue = undefined;
    this.stateValue = this.envelopeValue === undefined ? 'new' : 'locked';
  }

  /**
   * Destructively reset the vault.
   *
   * Requires the exact confirmation token. The envelope and every protected
   * record are removed in one transaction; a mobile secure-store key is then
   * deleted. The vault returns to the `new` state.
   */
  async reset(confirmation: string): Promise<void> {
    if (confirmation !== VAULT_RESET_CONFIRMATION) {
      throw new VaultConfirmationError('reset');
    }
    const persistence = this.requirePersistence();
    if (this.envelopeValue === undefined) {
      const raw = await persistence.readEnvelope();
      this.envelopeValue = raw === undefined ? undefined : parseVaultEnvelope(raw);
    }
    const envelope = this.envelopeValue;
    const keyStore = this.dependencies.keyStore;
    if (envelope?.keySource === 'secure-store' && keyStore === undefined) {
      throw new VaultUnavailable('missing-key');
    }
    const historyKeys = this.dependencies.historyKeys;
    if (envelope?.keySource === 'history-key' && historyKeys === undefined) {
      throw new VaultUnavailable('missing-key');
    }

    await persistence.clear();
    if (envelope?.keySource === 'secure-store' && keyStore !== undefined) {
      await keyStore.delete(envelope.keyHandle);
    }
    if (envelope?.keySource === 'history-key' && historyKeys !== undefined) {
      await historyKeys.delete(envelope.keyHandle);
    }

    zeroize(this.dataKeyValue);
    this.dataKeyValue = undefined;
    this.historyHandleValue = undefined;
    this.envelopeValue = undefined;
    this.stateValue = 'new';
  }

  async encrypt(input: VaultEncryptInput): Promise<EncryptedRecord> {
    if (this.envelopeValue?.keySource === 'history-key') {
      const historyKeys = this.requireHistoryKeys();
      const handle = this.requireHistoryHandle();
      return historyKeys.encrypt({ handle, plaintext: input.plaintext, aad: input.aad });
    }
    const key = this.requireDataKey();
    const crypto = this.requireCrypto();
    return crypto.encrypt({ key, plaintext: input.plaintext, aad: input.aad });
  }

  async decrypt(input: VaultDecryptInput): Promise<Uint8Array> {
    if (this.envelopeValue?.keySource === 'history-key') {
      const historyKeys = this.requireHistoryKeys();
      const handle = this.requireHistoryHandle();
      try {
        return await historyKeys.decrypt({
          handle,
          nonce: input.nonce,
          ciphertext: input.ciphertext,
          tag: input.tag,
          aad: input.aad,
        });
      } catch {
        throw new RecordAuthenticationFailed();
      }
    }
    const key = this.requireDataKey();
    const crypto = this.requireCrypto();
    try {
      return await crypto.decrypt({
        key,
        nonce: input.nonce,
        ciphertext: input.ciphertext,
        tag: input.tag,
        aad: input.aad,
      });
    } catch {
      throw new RecordAuthenticationFailed();
    }
  }

  private requireDataKey(): Uint8Array {
    const key = this.dataKeyValue;
    if (key === undefined) {
      throw new VaultLocked();
    }
    return key;
  }

  private requireHistoryHandle(): string {
    const handle = this.historyHandleValue;
    if (handle === undefined) {
      throw new VaultLocked();
    }
    return handle;
  }

  private requireHistoryKeys(): HistoryKeyStore {
    const historyKeys = this.dependencies.historyKeys;
    if (historyKeys === undefined) {
      throw new VaultUnavailable('missing-key');
    }
    return historyKeys;
  }

  private requireCrypto(): CryptoPort {
    const crypto = this.dependencies.crypto;
    if (crypto === undefined) {
      throw new VaultUnavailable('crypto-unavailable');
    }
    return crypto;
  }

  private requireKdf(): KdfPort {
    const kdf = this.dependencies.kdf;
    if (kdf === undefined) {
      throw new VaultUnavailable('no-kdf');
    }
    return kdf;
  }

  private requireKeyStore(): SecureKeyStore {
    const keyStore = this.dependencies.keyStore;
    if (keyStore === undefined) {
      throw new VaultUnavailable('missing-key');
    }
    return keyStore;
  }

  private requirePersistence(): VaultPersistence {
    const persistence = this.dependencies.persistence;
    if (persistence === undefined) {
      throw new NotFound('vault');
    }
    return persistence;
  }

  private async createVerifier(
    crypto: CryptoPort,
    dataKey: Uint8Array,
  ): Promise<EnvelopeCiphertext> {
    const verifier = await crypto.encrypt({
      key: dataKey,
      plaintext: VAULT_VERIFIER_CHECK_VALUE,
      aad: utf8(VAULT_VERIFIER_AAD),
    });
    return encodeEnvelopeCiphertext(verifier);
  }

  private async verifyHistoryHandle(
    historyKeys: HistoryKeyStore,
    handle: string,
    verifier: EnvelopeCiphertext,
  ): Promise<void> {
    let check: Uint8Array;
    try {
      check = await historyKeys.decrypt({
        handle,
        ...decodeEnvelopeCiphertext(verifier),
        aad: utf8(VAULT_VERIFIER_AAD),
      });
    } catch {
      throw new VaultCorrupted();
    }
    const matches = equalBytes(check, VAULT_VERIFIER_CHECK_VALUE);
    zeroize(check);
    if (!matches) {
      throw new VaultCorrupted();
    }
  }

  private async verifyDataKey(
    crypto: CryptoPort,
    dataKey: Uint8Array,
    verifier: EnvelopeCiphertext,
  ): Promise<void> {
    let check: Uint8Array;
    try {
      check = await crypto.decrypt({
        key: dataKey,
        ...decodeEnvelopeCiphertext(verifier),
        aad: utf8(VAULT_VERIFIER_AAD),
      });
    } catch {
      throw new VaultCorrupted();
    }
    const matches = equalBytes(check, VAULT_VERIFIER_CHECK_VALUE);
    zeroize(check);
    if (!matches) {
      throw new VaultCorrupted();
    }
  }
}

/** Construct a vault from its ports. */
export function createVault(dependencies: VaultDependencies = {}): VaultImpl {
  return new VaultImpl(dependencies);
}

// ---------------------------------------------------------------------------
// Secret slots
// ---------------------------------------------------------------------------

const SECRET_OWNER_BYTES = 12 as const;
const SECRET_SLOT_BYTES = 12 as const;

/**
 * Opaque secret slots owned by exactly one vault instance.
 *
 * A reference embeds this instance's random owner token, so a reference issued
 * by another vault is refused even when its shape is valid. Errors are
 * `NotFound('secret')` and never echo the reference or the secret.
 */
export class SecretVaultImpl implements SecretVault {
  private readonly slots = new Map<string, Uint8Array>();
  private readonly ownerToken: string;
  private readonly crypto: CryptoPort;

  constructor(crypto: CryptoPort) {
    this.crypto = crypto;
    this.ownerToken = encodeBase64Url(crypto.randomBytes(SECRET_OWNER_BYTES));
  }

  async issue(secret: Uint8Array): Promise<SecretRef> {
    const slot = encodeBase64Url(this.crypto.randomBytes(SECRET_SLOT_BYTES));
    const ref = `sref_${this.ownerToken}${slot}` as SecretRef;
    this.slots.set(ref, new Uint8Array(secret));
    return ref;
  }

  async read(ref: SecretRef): Promise<Uint8Array> {
    const slot = this.requireSlot(ref);
    return new Uint8Array(slot);
  }

  async revoke(ref: SecretRef): Promise<void> {
    const slot = this.requireSlot(ref);
    zeroize(slot);
    this.slots.delete(ref);
  }

  /** Destroy every session-only plaintext slot during a manual lock. */
  clear(): void {
    for (const slot of this.slots.values()) {
      zeroize(slot);
    }
    this.slots.clear();
  }

  private requireSlot(ref: SecretRef): Uint8Array {
    if (!isSecretRef(ref) || !ref.startsWith(`sref_${this.ownerToken}`)) {
      throw new NotFound('secret');
    }
    const slot = this.slots.get(ref);
    if (slot === undefined) {
      throw new NotFound('secret');
    }
    return slot;
  }
}

/** Construct an independent secret slot store. */
export function createSecretVault(crypto: CryptoPort): SecretVaultImpl {
  return new SecretVaultImpl(crypto);
}
