/**
 * Mobile/Expo transport composition shared by the shell and offline
 * composition tests (plan step 18).
 *
 * Wires the injected `expo/fetch` seam into the Expo connection driver, peer
 * verifier, Test/Probe bounded transports, explicit List models transport and
 * one-shot chat stream pipeline. Nothing here reads a host global fetch: the
 * shell passes `expo/fetch` and a Platform-derived cleartext flag, while the
 * native-injected tests pass a loopback fake transport with the SAME
 * composition code. No ambient network, retry, background request or ledger
 * is created by this module.
 */
import {
  CHAT_TRANSPORT_LIMITS,
  CHAT_TRANSPORT_TIMEOUTS,
  prepareChatStream,
  type ChatStreamTurnInput,
} from '@pi-mobile/core';

import {
  createExpoConnectionDriver,
  createExpoProviderCheckRuntime,
  type ExpoAbortControllerLike,
  type ExpoFetchLike,
} from './expo-driver.js';
import { createExpoPeerVerifier } from './expo-peer.js';
import type { PeerVerifier } from './peer.js';
import { createProtocolBinding, runTransportPipeline } from './pipeline.js';
import {
  createProviderCheckTransport,
  createProviderListingTransport,
  createProviderMetadataTransport,
  type ProviderCheckRuntime,
  type ProviderCheckTimer,
  type ProviderCheckTransport,
  type ProviderMetadataTransport,
  type ProviderModelListingTransport,
} from './provider-check.js';
import type { ConnectionDriver } from './types.js';

export interface ExpoTransportCompositionRuntime<Signal = unknown> {
  /** Injected `expo/fetch`-shaped platform primitive. */
  readonly fetch: ExpoFetchLike<Signal>;
  /** Optional synthetic controller factory; defaults to the host controller. */
  readonly createAbortController?: () => ExpoAbortControllerLike<Signal>;
  /** OS cleartext HTTP posture (false blocks HTTP before dispatch). */
  readonly cleartextPermitted: boolean;
  /** Caller-owned timers for the bounded check/stream deadlines. */
  readonly timers: ProviderCheckTimer;
}

export interface ExpoTransportComposition {
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: ProviderCheckTimer;
  readonly check: ProviderCheckTransport;
  readonly metadata: ProviderMetadataTransport;
  readonly list: ProviderModelListingTransport;
  streamChat(input: ChatStreamTurnInput): Promise<void>;
}

/** Compose the Expo transport ports over the injected runtime pieces. */
export function createExpoTransportComposition<Signal = unknown>(
  runtime: ExpoTransportCompositionRuntime<Signal>,
): ExpoTransportComposition {
  const verifier = createExpoPeerVerifier({ cleartextPermitted: runtime.cleartextPermitted });
  const checkRuntime: ProviderCheckRuntime = createExpoProviderCheckRuntime<Signal>({
    fetch: runtime.fetch,
    verifier,
    timer: runtime.timers,
    ...(runtime.createAbortController === undefined
      ? {}
      : { createAbortController: runtime.createAbortController }),
  });
  const driver = createExpoConnectionDriver<Signal>({
    fetch: runtime.fetch,
    cleartextPermitted: runtime.cleartextPermitted,
    ...(runtime.createAbortController === undefined
      ? {}
      : { createAbortController: runtime.createAbortController }),
  });
  return {
    driver,
    verifier,
    timers: runtime.timers,
    check: createProviderCheckTransport(checkRuntime),
    metadata: createProviderMetadataTransport(checkRuntime),
    list: createProviderListingTransport(checkRuntime),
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
          timers: runtime.timers,
          timeouts: prepared.plan.timeouts ?? CHAT_TRANSPORT_TIMEOUTS,
          limits: prepared.plan.limits ?? CHAT_TRANSPORT_LIMITS,
        },
      );
    },
  };
}
