/**
 * Vault-backed secret sources: session-only slots and persistent encrypted rows
 * behind one composition (F2 Step 13).
 *
 * The two sources have deliberately different lifetimes:
 *
 * - **Session-only** secrets live in `SecretVaultImpl` slots. A slot reference
 *   embeds that instance's random owner token, so a new process (a new
 *   instance with an empty slot map) refuses it by construction.
 * - **Persistent** references are issued here, never by `SecretVaultImpl`: 24
 *   random bytes from the injected `CryptoPort` become `sref_` + base64url and
 *   are validated with `parseSecretRef`. Durability comes from storing the
 *   reference in the provider catalog; ownership is the exact encrypted-row
 *   lookup plus the AAD binding in the store, not a shape check.
 *
 * `read` tries the session source first and falls back to the persistent source
 * only on `NotFound`; a locked vault therefore stays `VaultLocked` and never
 * falls back to plaintext. Errors never carry the secret or the reference.
 */
import { parseSecretRef, type SecretRef } from '@pi-mobile/core';

import { NotFound } from '../errors.js';
import type {
  CryptoPort,
  ProviderSecretRepository,
  SQLiteTransaction,
  SecretVault,
} from '../ports.js';
import { encodeBase64Url } from '../vault/base64url.js';

/** Entropy in a persistent reference body (192 bits, base64url-encoded). */
export const PERSISTENT_SECRET_REF_BYTES = 24 as const;

/**
 * The requested secret does not exist in either source.
 *
 * It is the storage-side spelling of the transport's `MissingSecret` code and
 * carries no reference, no bytes and no provider text.
 */
export class MissingSecret extends Error {
  readonly code = 'MissingSecret' as const;

  constructor() {
    super('The provider secret is missing.');
    this.name = 'MissingSecret';
  }
}

/**
 * Issue a durable secret reference.
 *
 * The body is 24 random bytes from the injected CSPRNG, so it is unguessable;
 * it is validated by the same shape parser every other reference passes. The
 * returned value is not a capability by itself: reading it still requires the
 * encrypted row (and an unlocked vault), which is the ownership check.
 */
export function issuePersistentRef(crypto: CryptoPort): SecretRef {
  const random = crypto.randomBytes(PERSISTENT_SECRET_REF_BYTES);
  const parsed = parseSecretRef(`sref_${encodeBase64Url(random)}`);
  if (!parsed.ok) {
    // The diagnostic never echoes the rejected value.
    throw new Error('The generated secret reference is invalid.');
  }
  return parsed.value;
}

/** The composed secret sources exposed to the app shell. */
export interface SecretSources {
  /** Store a secret in memory only; the reference dies with the process. */
  issueSession(secret: Uint8Array): Promise<SecretRef>;
  /** Encrypt a secret in the provider-secret store under a fresh durable ref. */
  issuePersistent(secret: Uint8Array): Promise<SecretRef>;
  /** Read from session first, then persistent, and only on `NotFound`. */
  read(ref: SecretRef): Promise<Uint8Array>;
  /** Delete both the persistent row (if any) and the session slot (if any). */
  revoke(ref: SecretRef): Promise<void>;
  /** Revoke every reference of a provider that is being deleted. */
  revokeProvider(refs: readonly SecretRef[]): Promise<void>;
  /** Clear all session-only plaintext slots during a manual lock. */
  clearSession(): void;
}

export interface SecretSourcesDependencies {
  readonly session: SecretVault;
  readonly persistent: ProviderSecretRepository;
  readonly crypto: CryptoPort;
}

async function ignoreNotFound(operation: () => Promise<void>): Promise<void> {
  try {
    await operation();
  } catch (error) {
    if (!(error instanceof NotFound)) {
      throw error;
    }
  }
}

/** Compose the session-only and persistent secret sources. */
export function createSecretSources(dependencies: SecretSourcesDependencies): SecretSources {
  const { session, persistent, crypto } = dependencies;

  return {
    async issueSession(secret: Uint8Array): Promise<SecretRef> {
      return session.issue(secret);
    },

    async issuePersistent(secret: Uint8Array): Promise<SecretRef> {
      const ref = issuePersistentRef(crypto);
      await persistent.put(ref, secret, null);
      return ref;
    },

    async read(ref: SecretRef): Promise<Uint8Array> {
      try {
        return await session.read(ref);
      } catch (error) {
        if (!(error instanceof NotFound)) {
          throw error;
        }
      }
      try {
        const stored = await persistent.get(ref);
        return stored.secret;
      } catch (error) {
        if (error instanceof NotFound) {
          throw new MissingSecret();
        }
        throw error;
      }
    },

    async revoke(ref: SecretRef): Promise<void> {
      // Both sources are addressed: a ref belongs to at most one of them, and
      // the other answers `NotFound`, which is expected and ignored.
      await ignoreNotFound(() => session.revoke(ref));
      await ignoreNotFound(async () => {
        const stored = await persistent.get(ref);
        await persistent.delete(ref, stored.revision);
      });
    },

    async revokeProvider(refs: readonly SecretRef[]): Promise<void> {
      for (const ref of refs) {
        await ignoreNotFound(() => session.revoke(ref));
        await ignoreNotFound(async () => {
          const stored = await persistent.get(ref);
          await persistent.delete(ref, stored.revision);
        });
      }
    },

    clearSession(): void {
      session.clear();
    },
  };
}

/**
 * Delete the provider catalog and provider-secret rows as part of a vault
 * reset transaction.
 *
 * The mobile `VaultPersistence.clear()` transaction calls this alongside the
 * workspace/session/memory deletes; the Web reset deletes the whole product
 * database instead. It is neutral on purpose: it takes only the transaction
 * handle, so both the app and the storage spec can run the same statements.
 */
export async function clearProviderSecretRecords(
  transaction: Pick<SQLiteTransaction, 'run'>,
): Promise<void> {
  await transaction.run('DELETE FROM provider_secrets');
  await transaction.run('DELETE FROM provider_catalog');
}
