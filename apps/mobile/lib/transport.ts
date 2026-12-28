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

import {
  CHAT_TRANSPORT_LIMITS,
  CHAT_TRANSPORT_TIMEOUTS,
  classifyEndpoint,
  prepareChatStream,
  type ChatStreamTurnInput,
  type ProviderDocument,
} from '@pi-mobile/core';
import {
  createExpoConnectionDriver,
  createExpoPeerVerifier,
  createExpoProviderCheckRuntime,
  createProtocolBinding,
  createProviderCheckTransport,
  createProviderMetadataTransport,
  runTransportPipeline,
  type ConnectionDriver,
  type ExpoFetchLike,
  type PeerVerifier,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type TimerPort,
} from '@pi-mobile/storage/expo';

/** The composed mobile transport ports plus the origin the UI may display. */
export interface MobileTransport {
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: TimerPort;
  /** One bounded, user-triggered Test request. */
  readonly check: ProviderCheckTransport;
  /** One bounded metadata Probe request, only after a successful Test. */
  readonly metadata: ProviderMetadataTransport;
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

function hostTimers(): TimerPort {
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
  const cleartextPermitted = mobileCleartextPermitted();
  const verifier = createExpoPeerVerifier({ cleartextPermitted });
  const runtime = createExpoProviderCheckRuntime<AbortSignal>({ fetch: fetchImpl, verifier });
  const driver = createExpoConnectionDriver<AbortSignal>({ fetch: fetchImpl, cleartextPermitted });
  const timers = hostTimers();
  return {
    driver,
    verifier,
    timers,
    check: createProviderCheckTransport(runtime),
    metadata: createProviderMetadataTransport(runtime),
    async streamChat(input: ChatStreamTurnInput): Promise<void> {
      const prepared = await prepareChatStream(input);
      if (!prepared.ok) {
        input.onEvent({ type: 'error', error: prepared.error });
        return;
      }
      await runTransportPipeline(
        {
          provider: input.provider,
          classification: prepared.classification,
          request: {
            url: prepared.plan.url,
            method: prepared.plan.method,
            headers: prepared.plan.headers,
            body: prepared.plan.body,
          },
          protocol: createProtocolBinding(prepared.plan),
          signal: input.signal,
          onEvent: input.onEvent,
        },
        {
          driver,
          verifier,
          timers,
          timeouts: CHAT_TRANSPORT_TIMEOUTS,
          limits: CHAT_TRANSPORT_LIMITS,
        },
      );
    },
    destinationOrigin,
  };
}
