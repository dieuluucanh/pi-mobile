/**
 * Web transport composition.
 *
 * Wires the platform transport factories next to the vault/store ports:
 *
 * - the Web connection driver and peer verifier for the shared pipeline,
 * - the Web Test/Probe runtime (host `fetch`, timers and `AbortController`) and
 *   the bounded check/metadata transports built from it,
 * - the platform timer port the pipeline needs, and
 * - the canonical destination origin the UI shows before any send.
 *
 * This module never reaches for `fetch`, `XMLHttpRequest` or a socket: the
 * platform entry owns the network global, and the shared pipeline owns every
 * request, cap, timeout and refusal.
 */
import {
  CHAT_TRANSPORT_LIMITS,
  CHAT_TRANSPORT_TIMEOUTS,
  classifyEndpoint,
  prepareChatStream,
  type ChatStreamTurnInput,
  type ProviderDocument,
} from '@pi-mobile/core';
import {
  createProtocolBinding,
  createProviderCheckTransport,
  createProviderListingTransport,
  createProviderMetadataTransport,
  createWebConnectionDriver,
  createWebPeerVerifier,
  createWebProviderCheckRuntime,
  runTransportPipeline,
  type ConnectionDriver,
  type PeerVerifier,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type ProviderModelListingTransport,
  type TimerPort,
} from '@pi-mobile/storage/web';

/** The composed Web transport ports plus the origin the UI may display. */
export interface WebTransport {
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: TimerPort;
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

function hostTimers(): TimerPort {
  return {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => {
      globalThis.clearTimeout(handle as number);
    },
  };
}

/** Explicit page security posture shared by the driver, verifier and checks. */
function webSecureContext(): boolean {
  const location = (globalThis as { location?: { protocol?: string } }).location;
  return location?.protocol === 'https:';
}

/** Compose the Web transport ports. Nothing is sent until a caller asks. */
export function createWebTransport(): WebTransport {
  // Explicit runtime flags: the same secure-context flag reaches Send's driver
  // and Test/Probe's verifier so mixed content is refused before dispatch.
  const secureContext = webSecureContext();
  const driver = createWebConnectionDriver({ secureContext });
  const verifier = createWebPeerVerifier({ secureContext });
  const runtime = createWebProviderCheckRuntime({ verifier });
  const timers = hostTimers();
  return {
    driver,
    verifier,
    timers,
    check: createProviderCheckTransport(runtime),
    metadata: createProviderMetadataTransport(runtime),
    list: createProviderListingTransport(runtime),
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
          timeouts: prepared.plan.timeouts ?? CHAT_TRANSPORT_TIMEOUTS,
          limits: prepared.plan.limits ?? CHAT_TRANSPORT_LIMITS,
        },
      );
    },
    destinationOrigin,
  };
}
