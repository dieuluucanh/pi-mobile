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

import {
  ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
  attachmentRouteRejection,
  estimateAttachmentTokens,
  validateSendAttachmentSet,
  type PortableAttachmentReference,
} from '../attachments/index.js';
import { classifyEndpoint, type EndpointClassification } from '../endpoints/classify.js';
import { utf8ByteLength } from '../pi/text.js';
import { resolveModelCapabilities } from '../providers/capabilities.js';
import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import {
  resolveWebSearchTurn,
  type WebSearchTransportConfig,
  type WebSearchTurnInput,
} from '../skills/web-search.js';
import {
  resolveProviderCredentials,
  type ProviderCredentials,
  type SecretSource,
} from '../transport/credentials.js';
import { createTransportError, type TransportError } from '../transport/errors.js';
import type { StreamErrorEvent, StreamEvent } from '../transport/events.js';
import { requestHasAttachmentParts, validateTransportMessages } from '../transport/parts.js';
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
  /** Optional tighter deadlines for an approved search-enabled turn. */
  readonly timeouts?: ChatTransportTimeouts;
  /** Optional tighter response limits for an approved search-enabled turn. */
  readonly limits?: ChatTransportLimits;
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
  /**
   * Request the one reviewed provider-hosted web-search skill for this turn.
   * Omitted means search is off (default deny, byte-compatible text body). If
   * present, the dedicated per-turn resolver must allow it or, before any
   * secret read/network I/O, the request is refused with zero tool calls.
   */
  readonly webSearch?: WebSearchTurnInput;
}

/** One streaming turn as a shell starts it: preparation input plus a sink. */
export interface ChatStreamTurnInput extends PrepareChatStreamInput {
  readonly onEvent: (event: StreamEvent) => void;
}

/** Maximum encoded request body bytes accepted before any network I/O. */
export const CHAT_REQUEST_MAX_BYTES = 1_048_576 as const;

function estimatedTokens(text: string): number {
  // Conservative deterministic estimate: one token per four UTF-8 bytes.
  return Math.ceil(utf8ByteLength(text) / 4);
}

/** Validate request budgets/ceilings before any secret read or network I/O. */
function validateRequestBudget(input: PrepareChatStreamInput): TransportError | null {
  const { provider, model, messages, systemPrompt, maxOutputTokens } = input;
  if (!Number.isSafeInteger(maxOutputTokens) || maxOutputTokens <= 0) {
    return createTransportError('RequestTooLarge');
  }
  const partValidation = validateTransportMessages(messages);
  if (!partValidation.ok) {
    return createTransportError(
      partValidation.code === 'encoded-request-too-large' ||
        partValidation.code === 'context-budget-exceeded' ||
        partValidation.code === 'total-too-large' ||
        partValidation.code === 'file-too-large'
        ? 'RequestTooLarge'
        : 'InvalidRequest',
    );
  }
  const capabilities = resolveModelCapabilities(provider, model);
  if (maxOutputTokens > capabilities.requestBudget.maxOutputTokens) {
    return createTransportError('RequestTooLarge');
  }
  if (
    capabilities.maxOutputTokens.value !== null &&
    maxOutputTokens > capabilities.maxOutputTokens.value
  ) {
    return createTransportError('RequestTooLarge');
  }
  let promptTokens = systemPrompt === undefined ? 0 : estimatedTokens(systemPrompt) + 4;
  let textBytes = systemPrompt === undefined ? 0 : utf8ByteLength(systemPrompt);
  const references: PortableAttachmentReference[] = [];
  const bytesById = new Map<string, Uint8Array>();
  for (const message of messages) {
    if (typeof message.content === 'string') {
      promptTokens += estimatedTokens(message.content) + 4;
      textBytes += utf8ByteLength(message.content);
      continue;
    }
    for (const part of message.content) {
      if (part.type === 'text') {
        promptTokens += estimatedTokens(part.text) + 4;
        textBytes += utf8ByteLength(part.text);
      } else {
        const route = attachmentRouteRejection(part.attachment.reference, provider, model);
        if (route !== null) {
          return createTransportError('InvalidRequest');
        }
        promptTokens += estimateAttachmentTokens(part.attachment.reference) + 4;
        references.push(part.attachment.reference);
        bytesById.set(part.attachment.reference.attachmentId, part.attachment.bytes);
      }
    }
  }
  if (references.length > 0) {
    const validated = validateSendAttachmentSet({
      references,
      bytesById,
      provider,
      model,
      textBytes,
      maxEncodedRequestBytes: ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
    });
    if (!validated.ok) {
      const code = validated.rejection.code;
      return createTransportError(
        code === 'encoded-request-too-large' ||
          code === 'context-budget-exceeded' ||
          code === 'total-too-large' ||
          code === 'file-too-large'
          ? 'RequestTooLarge'
          : 'InvalidRequest',
      );
    }
  }
  if (promptTokens + maxOutputTokens > capabilities.requestBudget.contextWindow) {
    return createTransportError('RequestTooLarge');
  }
  return null;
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

/**
 * Character count of the current turn's user query only.
 *
 * The wire transcript carries the whole conversation, but ADR 0010's 4,000
 * character bound applies to the query this turn sends, not to the sum of
 * every historical user message. This conservative fallback takes the last
 * user message (the one appended for this turn) and counts its text parts;
 * callers that know the draft can still pass `queryChars` explicitly.
 */
function currentTurnQueryCharacterCount(messages: readonly TransportMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message === undefined || message.role !== 'user') {
      continue;
    }
    if (typeof message.content === 'string') {
      return message.content.length;
    }
    let length = 0;
    for (const part of message.content) {
      if (part.type === 'text') {
        length += part.text.length;
      }
    }
    return length;
  }
  return 0;
}

function searchPlanTimeouts(search: WebSearchTransportConfig): ChatTransportTimeouts {
  const totalMs = Math.min(CHAT_TRANSPORT_TIMEOUTS.totalMs, search.maxWallClockMs);
  return Object.freeze({
    connectMs: Math.min(CHAT_TRANSPORT_TIMEOUTS.connectMs, totalMs),
    idleMs: Math.min(CHAT_TRANSPORT_TIMEOUTS.idleMs, totalMs),
    totalMs,
  });
}

function searchPlanLimits(search: WebSearchTransportConfig): ChatTransportLimits {
  return Object.freeze({
    maxResponseBytes: Math.min(CHAT_TRANSPORT_LIMITS.maxResponseBytes, search.maxResponseBytes),
    sse: CHAT_TRANSPORT_LIMITS.sse,
  });
}

function planFor(
  request: TransportRequest,
  credentials: ProviderCredentials,
):
  | { readonly ok: true; readonly plan: ChatStreamPlan }
  | { readonly ok: false; readonly error: TransportError } {
  try {
    if (request.search !== undefined && request.provider.api !== 'openai-responses') {
      return { ok: false, error: createTransportError('InvalidRequest') };
    }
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
        const search = request.search;
        return {
          ok: true,
          plan: {
            url: built.url,
            method: 'POST',
            headers: built.headers,
            body: JSON.stringify(built.body),
            ...(search === undefined
              ? {}
              : {
                  timeouts: searchPlanTimeouts(search),
                  limits: searchPlanLimits(search),
                }),
            decodeHttpStatus: decodeOpenAiResponsesHttpStatus,
            createStreamDecoder: () =>
              new OpenAiResponsesStreamDecoder({ searchRequested: search !== undefined }),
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
  } catch {
    return { ok: false, error: createTransportError('InvalidRequest') };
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

  const budgetError = validateRequestBudget(input);
  if (budgetError !== null) {
    return { ok: false, error: budgetError };
  }

  let searchConfig: WebSearchTransportConfig | undefined;
  if (input.webSearch !== undefined) {
    const requested = input.webSearch;
    const resolution = resolveWebSearchTurn({
      provider,
      model,
      turnRef: correlationId,
      ...(requested.permission === undefined ? {} : { permission: requested.permission }),
      ...(requested.incognito === undefined ? {} : { incognito: requested.incognito }),
      ...(requested.nowMs === undefined ? {} : { nowMs: requested.nowMs }),
      queryChars: requested.queryChars ?? currentTurnQueryCharacterCount(messages),
    });
    if (!resolution.allowed) {
      return { ok: false, error: createTransportError('InvalidRequest') };
    }
    searchConfig = resolution.transport;
  }

  const classification = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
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
    ...(searchConfig === undefined ? {} : { search: searchConfig }),
  });
  // Validate the exact encoded body size before reading any secret or doing
  // network I/O: an oversized request is refused with RequestTooLarge.
  const maxBodyBytes = requestHasAttachmentParts(messages)
    ? ATTACHMENT_MAX_ENCODED_REQUEST_BYTES
    : CHAT_REQUEST_MAX_BYTES;
  const provisional = planFor(request, { headerNames: [], headers: {} });
  if (!provisional.ok) {
    return { ok: false, error: provisional.error };
  }
  if (utf8ByteLength(provisional.plan.body) > maxBodyBytes) {
    return { ok: false, error: createTransportError('RequestTooLarge') };
  }

  const resolved = await resolveProviderCredentials(provider, input.secretSource);
  if (!resolved.ok) {
    return { ok: false, error: resolved.error };
  }

  const planned = planFor(request, resolved.credentials);
  if (!planned.ok) {
    return { ok: false, error: planned.error };
  }
  if (utf8ByteLength(planned.plan.body) > maxBodyBytes) {
    return { ok: false, error: createTransportError('RequestTooLarge') };
  }
  return { ok: true, request, classification, plan: planned.plan };
}
