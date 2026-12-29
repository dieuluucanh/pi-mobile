/**
 * Mobile transport composition.
 *
 * Wires the platform transport factories next to the vault/store ports:
 *
 * - the Expo connection driver and peer verifier for the shared pipeline,
 * - the Expo Test/Probe runtime and the bounded check/metadata transports
 *   built from it,
 * - the platform timer port the pipeline needs, and
 * - the canonical destination origin the UI shows before any send.
 *
 * `expo/fetch` is the streaming platform primitive the shell injects into the
 * storage adapter; this module never calls it and never reaches for a global
 * `fetch`, `XMLHttpRequest` or socket. The shared pipeline owns every request,
 * cap, timeout and refusal.
 */
import { fetch as platformFetch } from 'expo/fetch';
import { Platform } from 'react-native';

import { classifyEndpoint, type ChatStreamTurnInput, type ProviderDocument } from '@pi-mobile/core';
import {
  createExpoTransportComposition,
  type ConnectionDriver,
  type ExpoFetchLike,
  type PeerVerifier,
  type ProviderCheckTimer,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type ProviderModelListingTransport,
} from '@pi-mobile/storage/expo';

/** The composed mobile transport ports plus the origin the UI may display. */
export interface MobileTransport {
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: ProviderCheckTimer;
  /** One bounded, user-triggered Test request. */
  readonly check: ProviderCheckTransport;
  /** One bounded metadata Probe request, only after a successful Test. */
  readonly metadata: ProviderMetadataTransport;
  /** One explicit user-initiated bounded List models sequence. */
  readonly list: ProviderModelListingTransport;
  /** One bounded streaming chat turn, never retried here. */
  streamChat(input: ChatStreamTurnInput): Promise<void>;
  /**
   * Canonical origin for the provider's endpoint, or `null` when the endpoint
   * is denied. It never contains userinfo, path, query or fragment.
   */
  destinationOrigin(provider: ProviderDocument): string | null;
}

function destinationOrigin(provider: ProviderDocument): string | null {
  const classified = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  return classified.decision === 'allow' ? classified.origin : null;
}

function hostTimers(): ProviderCheckTimer {
  return {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => {
      globalThis.clearTimeout(handle as number);
    },
  };
}

/**
 * Explicit native cleartext posture shared by the driver, verifier and checks.
 *
 * `app.json` carries the scoped iOS `NSAllowsLocalNetworking` exception and no
 * Android cleartext flag, so Android keeps its default release posture
 * (cleartext blocked). The verifier refuses HTTP before dispatch on Android;
 * iOS keeps the explicit LAN opt-in policy and warning.
 */
function mobileCleartextPermitted(): boolean {
  return Platform.OS === 'ios';
}

/** Compose the mobile transport ports. Nothing is sent until a caller asks. */
export function createMobileTransport(): MobileTransport {
  // SAFETY: `expo/fetch` is the streaming fetch the shell must inject; the
  // storage driver declares only the response/init surface it actually reads.
  const fetchImpl = platformFetch as unknown as ExpoFetchLike<AbortSignal>;
  const composition = createExpoTransportComposition<AbortSignal>({
    fetch: fetchImpl,
    cleartextPermitted: mobileCleartextPermitted(),
    timers: hostTimers(),
  });
  return {
    driver: composition.driver,
    verifier: composition.verifier,
    timers: composition.timers,
    check: composition.check,
    metadata: composition.metadata,
    list: composition.list,
    streamChat: (input) => composition.streamChat(input),
    destinationOrigin,
  };
}
