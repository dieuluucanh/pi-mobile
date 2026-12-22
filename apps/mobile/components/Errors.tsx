/**
 * Typed error to externalized message mapping.
 *
 * Storage failures carry a stable code and no free-form text, so the shell maps
 * the code to one catalog key and never renders an exception message.
 */
import { t, type MessageKey } from '@pi-mobile/core';
import { isStorageError, type StorageErrorCode } from '@pi-mobile/storage';

/** One catalog key per stable storage error code. */
const STORAGE_ERROR_MESSAGES = {
  Conflict: 'error.conflict',
  NotFound: 'error.notFound',
  UnsupportedSchemaVersion: 'error.unsupportedSchemaVersion',
  VaultLocked: 'error.vaultLocked',
  WrongPassphrase: 'error.wrongPassphrase',
  RecordAuthenticationFailed: 'error.recordAuthenticationFailed',
  VaultCorrupted: 'error.vaultCorrupted',
  VaultUnavailable: 'error.vaultUnavailable',
} satisfies Record<StorageErrorCode, MessageKey>;

/** The catalog key describing a thrown value, without trusting its message. */
export function mobileErrorMessageKey(error: unknown): MessageKey {
  if (isStorageError(error)) {
    return STORAGE_ERROR_MESSAGES[error.code];
  }
  return 'error.generic';
}

/** Render the mapped message for a thrown value. */
export function mobileErrorText(error: unknown): string {
  return t(mobileErrorMessageKey(error));
}
