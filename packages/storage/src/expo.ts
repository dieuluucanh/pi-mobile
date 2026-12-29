/**
 * Expo entry point.
 *
 * Exports only the Expo platform adapters: the SQLite driver, the SecureStore
 * key store, the native random source and the pure-JS AES-GCM port. The neutral
 * root entry never imports this module, so a Web bundle can never pull
 * `expo-sqlite`, `expo-secure-store` or `@noble/ciphers` through it, and this
 * entry pulls no IndexedDB or `node:sqlite`.
 *
 * Plugin decisions recorded here:
 *
 * - `expo-secure-store` is declared in `apps/mobile/app.json` with
 *   `configureAndroidBackup: true` (`SECURE_STORE_PLUGIN_CONFIG`), and every
 *   SecureStore call passes the iOS
 *   `keychainAccessible: WHEN_UNLOCKED_THIS_DEVICE_ONLY` option
 *   (`SECURE_STORE_OPTIONS`).
 * - `expo-sqlite` is **not** declared: `EXPO_SQLITE_PLUGIN_REQUIRED` is `false`
 *   because its plugin only sets optional native build flags (FTS, SQLCipher,
 *   libSQL, sqlite-vec) that the product does not use.
 */
export {
  createExpoSqliteDriver,
  EXPO_SQLITE_DEFAULT_DATABASE_NAME,
  EXPO_SQLITE_PLUGIN_REQUIRED,
  ExpoSqliteDriver,
} from './adapters/expo-sqlite.js';
export {
  createExpoSecureKeyStore,
  SECURE_STORE_KEYCHAIN_ACCESSIBLE,
  SECURE_STORE_MAX_VALUE_BYTES,
  SECURE_STORE_OPTIONS,
  SECURE_STORE_PLUGIN_CONFIG,
} from './adapters/secure-store/expo-secure-store.js';
export { createExpoRandomSource, EXPO_RANDOM_MAX_BYTES } from './adapters/crypto/expo-random.js';
export {
  createExpoConnectionDriver,
  createExpoProviderCheckRuntime,
  type ExpoAbortControllerLike,
  type ExpoBodyLike,
  type ExpoBodyReaderLike,
  type ExpoDriverRuntime,
  type ExpoFetchInit,
  type ExpoFetchLike,
  type ExpoFetchResponseLike,
  type ExpoProviderCheckRuntimeOptions,
} from './transport/expo-driver.js';
export { createExpoPeerVerifier, type ExpoPeerRuntime } from './transport/expo-peer.js';
export {
  createExpoTransportComposition,
  type ExpoTransportComposition,
  type ExpoTransportCompositionRuntime,
} from './transport/expo-composition.js';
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
export { AAD_DOMAIN, encodeAad } from './adapters/crypto/aad.js';
export { createNobleAesGcmCryptoPort } from './adapters/crypto/noble-aes-gcm.js';
export type { RandomSource } from './adapters/crypto/shared.js';
