/**
 * Pure preparation for one streaming chat request (F2 Step 27).
 *
 * The shell owns the connection; this module owns the decisions that must be
 * identical on Web and Mobile:
 *
 * 1. classify exactly the effective provider's endpoint (deny sends nothing);
 * 2. resolve its declared credential slot through the injected secret source;
 * 3. build the `TransportRequest` and map it with the protocol adapter into
 *    the HTTP request the platform pipeline will send;
 * 4. expose the protocol's status mapping and a fresh stream decoder.
 *
 * It reads no clock, opens no connection and constructs no abort controller:
 * the caller supplies the signal, the platform pipeline supplies the driver,
 * timers and peer verifier.
 */

import { classifyEndpoint, type EndpointClassification } from '../endpoints/classify.js';
import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import {
  resolveProviderCredentials,
  type ProviderCredentials,
  type SecretSource,
} from '../transport/credentials.js';
import { createTransportError, type TransportError } from '../transport/errors.js';
import type { StreamErrorEvent, StreamEvent } from '../transport/events.js';
import type { TransportMessage, TransportRequest, TransportThinking } from '../transport/port.js';
import type { SseEvent } from '../transport/sse.js';
import {
  AnthropicMessagesStreamDecoder,
  buildAnthropicMessagesRequest,
  decodeAnthropicMessagesHttpStatus,
} from '../transport/protocols/anthropic-messages.js';
import {
  OpenAiCompletionsStreamDecoder,
  buildOpenAiCompletionsRequest,
  decodeOpenAiCompletionsHttpStatus,
} from '../transport/protocols/openai-completions.js';
import {
  OpenAiResponsesStreamDecoder,
  buildOpenAiResponsesRequest,
  decodeOpenAiResponsesHttpStatus,
} from '../transport/protocols/openai-responses.js';

/** One protocol decoder, as the platform pipeline consumes it. */
export interface ChatStreamDecoder {
  push(event: SseEvent): readonly StreamEvent[];
  finish(): readonly StreamEvent[];
  abort(): readonly StreamEvent[];
}

/** Everything the platform pipeline needs for this request. */
export interface ChatStreamPlan {
  readonly url: string;
  readonly method: 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
  decodeHttpStatus(status: number): StreamErrorEvent | null;
  createStreamDecoder(): ChatStreamDecoder;
}

export interface PrepareChatStreamInput {
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  readonly messages: readonly TransportMessage[];
  readonly systemPrompt?: string;
  readonly thinking: TransportThinking;
  readonly maxOutputTokens: number;
  readonly signal: AbortSignal;
  readonly correlationId: string;
  readonly secretSource: SecretSource;
}

/** One streaming turn as a shell starts it: preparation input plus a sink. */
export interface ChatStreamTurnInput extends PrepareChatStreamInput {
  readonly onEvent: (event: StreamEvent) => void;
}

export type PrepareChatStreamResult =
  | {
      readonly ok: true;
      readonly request: TransportRequest;
      readonly classification: EndpointClassification;
      readonly plan: ChatStreamPlan;
    }
  | { readonly ok: false; readonly error: TransportError };

/** Deadlines the platform pipeline enforces for one chat turn, in ms. */
export interface ChatTransportTimeouts {
  readonly connectMs: number;
  readonly idleMs: number;
  readonly totalMs: number;
}

/** Explicit response and SSE bounds for one chat turn. */
export interface ChatTransportLimits {
  readonly maxResponseBytes: number;
  readonly sse: {
    readonly maxEventBytes: number;
    readonly maxBufferedBytes: number;
    readonly maxEvents: number;
  };
}

/**
 * Explicit bounds for one chat turn.
 *
 * They are generous for a long answer but still finite: the pipeline owns the
 * deadlines, the byte cap and the SSE budget, and never retries.
 */
export const CHAT_TRANSPORT_TIMEOUTS: ChatTransportTimeouts = Object.freeze({
  connectMs: 15_000,
  idleMs: 120_000,
  totalMs: 600_000,
});

export const CHAT_TRANSPORT_LIMITS: ChatTransportLimits = Object.freeze({
  maxResponseBytes: 8 * 1024 * 1024,
  sse: Object.freeze({
    maxEventBytes: 1024 * 1024,
    maxBufferedBytes: 2 * 1024 * 1024,
    maxEvents: 100_000,
  }),
});

function planFor(
  request: TransportRequest,
  credentials: ProviderCredentials,
):
  | { readonly ok: true; readonly plan: ChatStreamPlan }
  | { readonly ok: false; readonly error: TransportError } {
  switch (request.provider.api) {
    case 'openai-completions': {
      const built = buildOpenAiCompletionsRequest(request, credentials);
      return {
        ok: true,
        plan: {
          url: built.url,
          method: 'POST',
          headers: built.headers,
          body: JSON.stringify(built.body),
          decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
          createStreamDecoder: () => new OpenAiCompletionsStreamDecoder(),
        },
      };
    }
    case 'openai-responses': {
      const built = buildOpenAiResponsesRequest(request, credentials);
      return {
        ok: true,
        plan: {
          url: built.url,
          method: 'POST',
          headers: built.headers,
          body: JSON.stringify(built.body),
          decodeHttpStatus: decodeOpenAiResponsesHttpStatus,
          createStreamDecoder: () => new OpenAiResponsesStreamDecoder(),
        },
      };
    }
    case 'anthropic-messages': {
      const built = buildAnthropicMessagesRequest(request, credentials);
      return {
        ok: true,
        plan: {
          url: built.url,
          method: 'POST',
          headers: built.headers,
          body: JSON.stringify(built.body),
          decodeHttpStatus: decodeAnthropicMessagesHttpStatus,
          createStreamDecoder: () => new AnthropicMessagesStreamDecoder(),
        },
      };
    }
    default:
      return { ok: false, error: createTransportError('UnsupportedProtocol') };
  }
}

/**
 * Prepare one request without sending it.
 *
 * A denied endpoint or a missing secret returns a typed failure and no plan,
 * so the caller emits exactly one terminal error event and opens nothing.
 */
export async function prepareChatStream(
  input: PrepareChatStreamInput,
): Promise<PrepareChatStreamResult> {
  const {
    provider,
    model,
    messages,
    systemPrompt,
    thinking,
    maxOutputTokens,
    signal,
    correlationId,
  } = input;

  const classification = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }

  const resolved = await resolveProviderCredentials(provider, input.secretSource);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const request: TransportRequest = Object.freeze({
    provider,
    model,
    messages,
    ...(systemPrompt === undefined ? {} : { systemPrompt }),
    thinking,
    maxOutputTokens,
    signal,
    correlationId,
  });
  const planned = planFor(request, resolved.credentials);
  if (!planned.ok) {
    return { ok: false, error: planned.error };
  }
  return { ok: true, request, classification, plan: planned.plan };
}
