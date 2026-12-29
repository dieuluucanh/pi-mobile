/**
 * Destination-bound credential save and cleanup (ADR 0008 item 1).
 *
 * The pure save orchestration shared by the Web and mobile provider screens:
 *
 * 1. any destination/location change detaches every credential slot before a
 *    replacement is issued, so a blank key box can never reuse a stored key
 *    across origins/paths/protocols;
 * 2. a new key is issued before the optimistic catalog write and attached to
 *    the exact destination being saved;
 * 3. the write uses the caller's expected catalog revision, so a concurrent
 *    edit conflicts instead of silently overwriting;
 * 4. on failed save only the newly issued slot is revoked;
 * 5. on successful commit only previously referenced slots that are no longer
 *    referenced by ANY provider in the committed catalog are revoked;
 * 6. cleanup failures return a fixed, redacted recovery state (message key and
 *    phase only, never a reference, secret or host error text).
 *
 * Pure over injected ports: no storage, crypto, network or clock access.
 */

import type { ConfigCatalog, ProviderDocument } from '../contracts/index.js';
import type { SecretRef } from '../security/secret-ref.js';
import {
  detachProviderCredentials,
  providerCredentialRefs,
  sameProviderLocation,
  withProviderCredential,
} from './rules.js';

export type ProviderSecretMode = 'session' | 'encrypted';

/** The narrow secret-source port the save orchestration needs. */
export interface ProviderSecretOperations {
  issueSession(secret: Uint8Array): Promise<SecretRef>;
  issuePersistent(secret: Uint8Array): Promise<SecretRef>;
  revoke(ref: SecretRef): Promise<void>;
  revokeProvider(refs: readonly SecretRef[]): Promise<void>;
}

/** The narrow optimistic catalog port the save orchestration needs. */
export interface ProviderCatalogWriter {
  put(
    catalog: ConfigCatalog,
    expectedRevision: number | null,
  ): Promise<{ readonly catalog: ConfigCatalog; readonly revision: number }>;
}

export type ProviderRecoveryMessageKey =
  'providers.cleanupFailedSaved' | 'providers.cleanupFailedUnsaved';

/** Redacted cleanup outcome: never carries refs, secrets or error text. */
export type ProviderRecoveryState =
  | { readonly status: 'clean' }
  | {
      readonly status: 'failed';
      readonly phase: 'new-slot' | 'old-slot';
      readonly messageKey: ProviderRecoveryMessageKey;
    };

const CLEAN: ProviderRecoveryState = Object.freeze({ status: 'clean' });

export interface ProviderSecretInput {
  readonly bytes: Uint8Array;
  readonly mode: ProviderSecretMode;
}

export interface SaveProviderInput {
  readonly catalog: ConfigCatalog;
  readonly expectedRevision: number | null;
  readonly currentProvider: ProviderDocument | null;
  /** The provider built from the form (already canonicalized by the rules). */
  readonly nextProvider: ProviderDocument;
  /** Present only when the write-only key box had a non-empty value. */
  readonly secret: ProviderSecretInput | null;
  readonly store: ProviderCatalogWriter;
  readonly secrets: ProviderSecretOperations;
}

export type SaveProviderResult =
  | {
      readonly ok: true;
      readonly provider: ProviderDocument;
      readonly catalog: ConfigCatalog;
      readonly revision: number;
      readonly recovery: ProviderRecoveryState;
    }
  | {
      readonly ok: false;
      readonly error: unknown;
      readonly recovery: ProviderRecoveryState;
    };

/** Insert or replace one provider in a catalog value without mutating it. */
export function upsertProviderInCatalog(
  catalog: ConfigCatalog,
  provider: ProviderDocument,
): ConfigCatalog {
  const exists = catalog.providers.some((candidate) => candidate.id === provider.id);
  if (!exists) {
    return { ...catalog, providers: [...catalog.providers, provider] };
  }
  return {
    ...catalog,
    providers: catalog.providers.map((candidate) =>
      candidate.id === provider.id ? provider : candidate,
    ),
  };
}

/** Every reference still referenced by any provider in a catalog. */
function referencedRefs(catalog: ConfigCatalog): Set<SecretRef> {
  const refs = new Set<SecretRef>();
  for (const provider of catalog.providers) {
    for (const ref of providerCredentialRefs(provider)) {
      refs.add(ref);
    }
  }
  return refs;
}

async function revokeUnreferenced(
  catalog: ConfigCatalog,
  candidates: readonly SecretRef[],
  secrets: ProviderSecretOperations,
): Promise<ProviderRecoveryState> {
  const referenced = referencedRefs(catalog);
  const obsolete = candidates.filter((ref) => !referenced.has(ref));
  if (obsolete.length === 0) {
    return CLEAN;
  }
  try {
    await secrets.revokeProvider(obsolete);
    return CLEAN;
  } catch {
    return Object.freeze({
      status: 'failed',
      phase: 'old-slot',
      messageKey: 'providers.cleanupFailedSaved',
    });
  }
}

/**
 * Save one provider with an optional replacement credential.
 *
 * The input `secret.bytes` buffer is zero-filled before this function returns
 * on every path. Errors from the catalog/secret ports are returned opaquely
 * (never serialized by this module) so callers map only stable error codes.
 */
export async function saveProviderWithCredential(
  input: SaveProviderInput,
): Promise<SaveProviderResult> {
  const { catalog, expectedRevision, currentProvider, nextProvider, secret, store, secrets } =
    input;

  let provider = nextProvider;
  if (currentProvider !== null && !sameProviderLocation(currentProvider, provider)) {
    // Blank key on a destination edit: never reuse a stored credential.
    provider = detachProviderCredentials(provider);
  }

  const previousRefs = currentProvider === null ? [] : providerCredentialRefs(currentProvider);
  let issued: SecretRef | null = null;

  if (secret !== null) {
    try {
      if (secret.bytes.length > 0) {
        issued =
          secret.mode === 'session'
            ? await secrets.issueSession(secret.bytes)
            : await secrets.issuePersistent(secret.bytes);
        provider = withProviderCredential(provider, issued);
      }
    } catch (error) {
      return { ok: false, error, recovery: CLEAN };
    } finally {
      secret.bytes.fill(0);
    }
  }

  const nextCatalog = upsertProviderInCatalog(catalog, provider);
  let stored: { readonly catalog: ConfigCatalog; readonly revision: number };
  try {
    stored = await store.put(nextCatalog, expectedRevision);
  } catch (error) {
    if (issued === null) {
      return { ok: false, error, recovery: CLEAN };
    }
    try {
      await secrets.revoke(issued);
      return { ok: false, error, recovery: CLEAN };
    } catch {
      return {
        ok: false,
        error,
        recovery: Object.freeze({
          status: 'failed',
          phase: 'new-slot',
          messageKey: 'providers.cleanupFailedUnsaved',
        }),
      };
    }
  }

  const savedProvider =
    stored.catalog.providers.find((candidate) => candidate.id === provider.id) ?? provider;
  const recovery = await revokeUnreferenced(stored.catalog, previousRefs, secrets);

  return {
    ok: true,
    provider: savedProvider,
    catalog: stored.catalog,
    revision: stored.revision,
    recovery,
  };
}

/**
 * Revoke previously referenced slots after a successful delete/remove commit,
 * skipping any reference another provider still references.
 */
export async function cleanupProviderSecretsAfterCommit(
  catalog: ConfigCatalog,
  candidates: readonly SecretRef[],
  secrets: ProviderSecretOperations,
): Promise<ProviderRecoveryState> {
  return revokeUnreferenced(catalog, candidates, secrets);
}
