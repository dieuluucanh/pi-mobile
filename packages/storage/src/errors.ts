/**
 * Typed storage failures.
 *
 * Every failure has a machine-stable `code`. Constructors accept only fixed
 * tokens and numbers, never free-form text, so no message can embed a secret,
 * key, passphrase or ciphertext. A failure never carries raw parser, crypto or
 * platform error output.
 */

export const STORAGE_ERROR_CODES = [
  'UnsupportedSchemaVersion',
  'Conflict',
  'VaultLocked',
  'WrongPassphrase',
  'RecordAuthenticationFailed',
  'VaultCorrupted',
  'VaultUnavailable',
  'NotFound',
] as const;

export type StorageErrorCode = (typeof STORAGE_ERROR_CODES)[number];

/** Base class for every typed storage failure. */
export class StorageError extends Error {
  readonly code: StorageErrorCode;

  protected constructor(code: StorageErrorCode, message: string) {
    super(message);
    this.name = new.target.name;
    this.code = code;
  }
}

/**
 * The stored schema revision is newer than this build supports, or a requested
 * migration is a downgrade. The database is refused, never downgraded.
 */
export class UnsupportedSchemaVersion extends StorageError {
  readonly found: number | undefined;
  readonly supported: number | undefined;

  constructor(found?: number, supported?: number) {
    super('UnsupportedSchemaVersion', 'The stored schema version is not supported.');
    this.found = found;
    this.supported = supported;
  }
}

/** An optimistic write lost to a newer revision. */
export class Conflict extends StorageError {
  readonly expectedRevision: number | undefined;
  readonly actualRevision: number | undefined;

  constructor(expectedRevision?: number, actualRevision?: number) {
    super('Conflict', 'The record changed since it was read.');
    this.expectedRevision = expectedRevision;
    this.actualRevision = actualRevision;
  }
}

/** The vault is locked (or was locked mid-operation). */
export class VaultLocked extends StorageError {
  constructor() {
    super('VaultLocked', 'The vault is locked.');
  }
}

/** The passphrase failed to unwrap the data key. */
export class WrongPassphrase extends StorageError {
  constructor() {
    super('WrongPassphrase', 'The vault passphrase is incorrect.');
  }
}

/** A record's authentication tag did not verify. */
export class RecordAuthenticationFailed extends StorageError {
  constructor() {
    super('RecordAuthenticationFailed', 'The record could not be authenticated.');
  }
}

/** The vault envelope is malformed or its verifier failed. */
export class VaultCorrupted extends StorageError {
  constructor() {
    super('VaultCorrupted', 'The vault envelope is corrupted.');
  }
}

export type VaultUnavailableReason = 'missing-key' | 'crypto-unavailable' | 'no-kdf';

/** The vault cannot be opened in this composition or on this device. */
export class VaultUnavailable extends StorageError {
  readonly reason: VaultUnavailableReason;

  constructor(reason: VaultUnavailableReason) {
    super('VaultUnavailable', 'The vault is unavailable.');
    this.reason = reason;
  }
}

export type StorageResourceKind =
  | 'workspace'
  | 'session'
  | 'memory'
  | 'vault'
  | 'secret'
  | 'record'
  | 'attachment'
  | 'attachment-manifest'
  | 'attachment-blob';

/** A requested record does not exist (or is not visible in this workspace). */
export class NotFound extends StorageError {
  readonly resource: StorageResourceKind;

  constructor(resource: StorageResourceKind) {
    super('NotFound', `The requested ${resource} was not found.`);
    this.resource = resource;
  }
}

/** Narrow an unknown thrown value without trusting its message. */
export function isStorageError(value: unknown): value is StorageError {
  return value instanceof StorageError;
}
