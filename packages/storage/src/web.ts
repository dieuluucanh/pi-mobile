/**
 * Web entry point.
 *
 * Exports only the Web platform adapters: the IndexedDB store, the WebCrypto
 * AES-256-GCM and PBKDF2 ports, the canonical AAD encoder and the Web
 * `crypto.getRandomValues` entropy source. The neutral root entry never
 * imports this module, so the mobile bundle can never pull IndexedDB, and this
 * entry pulls no Expo, SecureStore or `node:sqlite`.
 */
import type { RandomSource } from './adapters/crypto/shared.js';
import { VaultUnavailable } from './errors.js';

export {
  createIndexedDbStore,
  IndexedDbStore,
  type IdbDatabaseLike,
  type IdbFactoryLike,
  type IdbKey,
  type IndexedDbStoreOptions,
} from './store/indexeddb-store.js';
export { AAD_DOMAIN, encodeAad } from './adapters/crypto/aad.js';
export { createWebCryptoCryptoPort, createWebCryptoKdfPort } from './adapters/crypto/webcrypto.js';
export {
  createWebHistoryKeyStore,
  WEB_HISTORY_KEY_DATABASE_NAME,
  WEB_HISTORY_KEY_HANDLE,
  WEB_HISTORY_KEY_STORE_NAME,
  type WebHistoryKeyStore,
  type WebHistoryKeyStoreOptions,
  type WebHistoryProfile,
} from './adapters/web-history-key.js';
export type { RandomSource } from './adapters/crypto/shared.js';
export {
  createWebConnectionDriver,
  createWebProviderCheckRuntime,
  type WebAbortControllerLike,
  type WebBodyLike,
  type WebBodyReaderLike,
  type WebDriverRuntime,
  type WebFetchInit,
  type WebFetchLike,
  type WebFetchResponseLike,
  type WebProviderCheckRuntimeOptions,
} from './transport/web-driver.js';
export { createWebPeerVerifier, type WebPeerRuntime } from './transport/web-peer.js';
export type { PeerVerifier } from './transport/peer.js';
export { createProtocolBinding, runTransportPipeline } from './transport/pipeline.js';
export {
  createProviderCheckTransport,
  createProviderListingTransport,
  createProviderMetadataTransport,
  type ProviderCheckAbortController,
  type ProviderCheckAbortSignal,
  type ProviderCheckFetch,
  type ProviderCheckRuntime,
  type ProviderCheckTimer,
  type ProviderCheckTimerHandle,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type ProviderModelListingTransport,
} from './transport/provider-check.js';
export type {
  ConnectionDriver,
  ProtocolBinding,
  TimerPort,
  TransportLimits,
  TransportPipelineOptions,
  TransportPipelineRequest,
  TransportTimeouts,
} from './transport/types.js';

class WebRandomSource implements RandomSource {
  randomBytes(length: number): Uint8Array {
    if (!Number.isSafeInteger(length) || length < 0) {
      throw new RangeError('The random byte length must be a non-negative integer.');
    }
    const crypto = (globalThis as { crypto?: { getRandomValues?: (bytes: Uint8Array) => void } })
      .crypto;
    if (crypto?.getRandomValues === undefined) {
      throw new VaultUnavailable('crypto-unavailable');
    }
    const bytes = new Uint8Array(length);
    crypto.getRandomValues(bytes);
    return bytes;
  }
}

/** The Web entropy source backed by `crypto.getRandomValues`. */
export function createWebRandomSource(): RandomSource {
  return new WebRandomSource();
}
