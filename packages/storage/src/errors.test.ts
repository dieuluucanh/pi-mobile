import { describe, expect, it } from 'vitest';

import {
  Conflict,
  NotFound,
  RecordAuthenticationFailed,
  STORAGE_ERROR_CODES,
  StorageError,
  UnsupportedSchemaVersion,
  VaultCorrupted,
  VaultLocked,
  VaultUnavailable,
  WrongPassphrase,
  isStorageError,
  type StorageErrorCode,
} from './errors.js';

/**
 * Values that must never appear in a storage failure. The constructors accept
 * only fixed tokens and numbers, so this guards the boundary rather than any
 * particular call site.
 */
const FORBIDDEN_MATERIAL = [
  'correct horse battery staple',
  'sk-live-5f4dcc3b5aa765d61d8327deb882cf99',
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
  'q83vASNFZ4mrze8BI0VniavN7wEjRWeJq83v',
  'AAECAwQFBgcICQoLDA0ODw==',
];

/** One factory per code; the Record makes an omitted code a type error. */
const ERROR_FACTORIES: Record<StorageErrorCode, () => StorageError> = {
  UnsupportedSchemaVersion: () => new UnsupportedSchemaVersion(3, 2),
  Conflict: () => new Conflict(1, 2),
  VaultLocked: () => new VaultLocked(),
  WrongPassphrase: () => new WrongPassphrase(),
  RecordAuthenticationFailed: () => new RecordAuthenticationFailed(),
  VaultCorrupted: () => new VaultCorrupted(),
  VaultUnavailable: () => new VaultUnavailable('no-kdf'),
  NotFound: () => new NotFound('session'),
};

describe('storage errors', () => {
  it('declares exactly the documented codes', () => {
    expect([...STORAGE_ERROR_CODES].sort()).toEqual(Object.keys(ERROR_FACTORIES).sort());
  });

  it('maps every code to a typed Error with a stable name and non-empty message', () => {
    for (const [code, create] of Object.entries(ERROR_FACTORIES)) {
      const error = create();
      expect(error).toBeInstanceOf(Error);
      expect(error).toBeInstanceOf(StorageError);
      expect(error.code).toBe(code);
      expect(error.name).toBe(code);
      expect(error.message.length).toBeGreaterThan(0);
      expect(isStorageError(error)).toBe(true);
    }
  });

  it('never embeds a secret, key, passphrase or ciphertext in a message or stack', () => {
    for (const create of Object.values(ERROR_FACTORIES)) {
      const error = create();
      const surfaces = [
        error.message,
        error.name,
        error.stack ?? '',
        JSON.stringify(error),
        JSON.stringify(Object.entries(error)),
      ].join('\n');

      for (const material of FORBIDDEN_MATERIAL) {
        expect(surfaces).not.toContain(material);
      }
      // Long hex/base64url runs would indicate raw key or ciphertext material.
      expect(error.message).not.toMatch(/[0-9a-f]{32,}/i);
      expect(error.message).not.toMatch(/[A-Za-z0-9_-]{40,}/);
    }
  });

  it('keeps only fixed metadata on a failure', () => {
    const error = new Conflict(4, 5);
    expect(error.expectedRevision).toBe(4);
    expect(error.actualRevision).toBe(5);
    expect(error).not.toHaveProperty('cause');
    expect(Object.keys(error).sort()).toEqual([
      'actualRevision',
      'code',
      'expectedRevision',
      'name',
    ]);
  });

  it('rejects non-storage values through the guard', () => {
    expect(isStorageError(new Error('plain'))).toBe(false);
    expect(isStorageError('VaultLocked')).toBe(false);
    expect(isStorageError(null)).toBe(false);
    expect(isStorageError(undefined)).toBe(false);
  });
});
