/**
 * `anthropic-messages` protocol adapter (F2 Step 7).
 *
 * Pure mapping only: a `TransportRequest` plus already-resolved credentials
 * become an HTTP request description, and parsed SSE frames become the
 * normalized `StreamEvent` vocabulary. The adapter performs no I/O, reads no
 * clock, opens no connection and constructs no abort controller. Raw frames,
 * provider ids, headers and error messages never survive into the normalized
 * stream: every event carries only the fields declared in `events.ts`.
 *
 * Request mapping:
 * - the provider `baseUrl` origin is preserved and its path is joined safely
 *   with `v1/messages` (`..` segments are resolved, never escaping the
 *   origin; a query/fragment on the base URL is dropped). A base path already
 *   ending in `v1` gets only `messages`, and one ending in `v1/messages` is
 *   not appended twice;
 * - auth and any other header come from `ProviderCredentials`, which keeps
 *   header values non-enumerable; the transport-only request description adds
 *   `content-type` and `accept`;
 * - the documented non-secret Anthropic headers `anthropic-version` and
 *   `anthropic-dangerous-direct-browser-access` are copied from the provider
 *   document's header or option of that name **only when present** (a
 *   non-empty string). No default version or browser directive is ever
 *   invented, and no other configured provider header is forwarded;
 * - the system prompt is the top-level `system` field, never a message;
 * - the body is `{ model, max_tokens, stream: true, messages }`, plus
 *   `thinking: { type: 'enabled', budget_tokens }` only when thinking is
 *   enabled, a level is resolved, the model declares that level and the
 *   declared budget is a positive integer below `max_tokens`.
 *
 * Stream decoding:
 * - `message_start` -> `start` (plus `usage` when its `message.usage` carries
 *   recognizable fields);
 * - `content_block_start` text/thinking content -> the matching delta event;
 * - `content_block_delta` `text_delta` -> `text-delta`, `thinking_delta` ->
 *   `thinking-delta`; signature and tool-input deltas are ignored;
 * - `message_delta` -> the normalized stop reason and `usage`;
 * - `message_stop` -> terminal `stop`;
 * - `ping`, `content_block_stop` and unknown event types are ignored;
 * - an `error` event -> terminal `error` (`HttpStatus` when the error object
 *   carries a valid numeric status, otherwise `Network`; the provider error
 *   type and message are never carried);
 * - malformed JSON, a non-object frame or a wrongly typed known field ->
 *   terminal `error` (`MalformedStream`).
 *
 * `abort()` maps an externally decided cancellation into the vocabulary as a
 * terminal `stop` with reason `aborted`; it does not cancel anything itself.
 */

import { readProviderAuthority } from '../../contracts/authority.js';
import { modelWireId } from '../../providers/model-identity.js';
import {
  capabilityThinkingEncodable,
  resolveRequestThinking,
} from '../../providers/capabilities.js';
import type { ProviderCredentials } from '../credentials.js';
import { createTransportError, type TransportError } from '../errors.js';
import type { StreamErrorEvent, StreamEvent, StreamStopReason, StreamUsage } from '../events.js';
import { encodeBase64 } from '../base64.js';
import { normalizeTransportContent, validateTransportMessageParts } from '../parts.js';
import type { TransportMessage, TransportMessageRole, TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';

/** Versioned typed-part encoder contract (ADR 0009 Decision 6). */
export const ANTHROPIC_MESSAGES_ENCODER_VERSION = 1 as const;

/** The path appended to the provider base URL. */
const MESSAGES_SEGMENTS = Object.freeze(['v1', 'messages'] as const);

/** Reviewed non-secret Anthropic configuration headers forwarded as-is. */
const ANTHROPIC_CONFIG_HEADER_NAMES = Object.freeze([
  'anthropic-version',
  'anthropic-dangerous-direct-browser-access',
] as const);

/** One ordered typed content block in an Anthropic messages request body. */
export type AnthropicMessagesContentBlock =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image';
      readonly source: {
        readonly type: 'base64';
        readonly media_type: 'image/jpeg';
        readonly data: string;
      };
    }
  | {
      readonly type: 'document';
      readonly source: {
        readonly type: 'base64';
        readonly media_type: 'application/pdf';
        readonly data: string;
      };
      readonly title: string;
    };

/** One message in the Anthropic messages request body. */
export interface AnthropicMessagesMessage {
  readonly role: Exclude<TransportMessageRole, 'tool'>;
  readonly content: string | readonly AnthropicMessagesContentBlock[];
}

/** Extended-thinking request fields, emitted only when fully resolved. */
export type AnthropicMessagesThinking =
  { readonly type: 'enabled'; readonly budget_tokens: number } | { readonly type: 'disabled' };

/** Request body fields the adapter emits. Unknown fields are never added. */
export interface AnthropicMessagesBody {
  readonly model: string;
  readonly max_tokens: number;
  readonly stream: true;
  readonly messages: readonly AnthropicMessagesMessage[];
  readonly system?: string;
  readonly thinking?: AnthropicMessagesThinking;
}

/**
 * Transport-ready request description.
 *
 * `headers` is the only place a credential value lives; it is deliberately
 * not logged or serialized into a normalized event.
 */
export interface AnthropicMessagesRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: AnthropicMessagesBody;
}

/**
 * Join a provider base URL with `v1/messages` without changing its origin.
 *
 * The raw string is split after its scheme so the path is taken verbatim
 * (WHATWG normalization would rewrite case and escapes). Empty and `.`
 * segments are dropped and `..` pops a segment, so the joined path can never
 * climb above the base path. A base path ending in `v1` gets only `messages`;
 * one already ending in `v1/messages` is left unchanged. Query and fragment
 * are dropped.
 *
 * An invalid base URL is a caller bug: provider records are validated through
 * `readProviderAuthority` before transport, so this throws `RangeError`
 * rather than inventing an endpoint.
 */
export function joinAnthropicMessagesUrl(baseUrl: string): string {
  const authority = readProviderAuthority(baseUrl);
  if (!authority.ok) {
    throw new RangeError('The provider base URL is not a valid absolute URL.');
  }

  const schemeEnd = baseUrl.indexOf('://');
  const afterScheme = schemeEnd === -1 ? '' : baseUrl.slice(schemeEnd + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  const afterAuthority = pathStart === -1 ? '' : afterScheme.slice(pathStart);
  const rawPath = afterAuthority.split(/[?#]/, 1)[0] ?? '';

  const segments: string[] = [];
  for (const segment of rawPath.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }

  const last = segments.length - 1;
  const alreadyJoined =
    segments[last - 1] === MESSAGES_SEGMENTS[0] && segments[last] === MESSAGES_SEGMENTS[1];
  if (!alreadyJoined) {
    if (segments[last] === MESSAGES_SEGMENTS[0]) {
      segments.push(MESSAGES_SEGMENTS[1]);
    } else {
      segments.push(...MESSAGES_SEGMENTS);
    }
  }

  return `${authority.value.origin}/${segments.join('/')}`;
}

/**
 * Read a provider configuration string by case-insensitive own key.
 *
 * Headers are searched first, then options. Only an own data property holding
 * a non-empty string is accepted: an accessor is never invoked, and a
 * present-but-unusable value is skipped rather than guessed at. This keeps
 * `anthropic-version` a configured value, never an invented default.
 */
function providerConfigString(request: TransportRequest, name: string): string | undefined {
  const records: ReadonlyArray<Record<string, unknown> | undefined> = [
    request.provider.headers,
    request.provider.options,
  ];
  for (const record of records) {
    if (record === undefined) {
      continue;
    }
    const key = Object.getOwnPropertyNames(record).find(
      (candidate) => candidate.toLowerCase() === name,
    );
    if (key === undefined) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined || !('value' in descriptor)) {
      continue;
    }
    const value: unknown = descriptor.value;
    if (typeof value === 'string' && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

/**
 * Resolve the thinking request to an Anthropic budget.
 *
 * It is emitted only when thinking is enabled, a level is resolved, the model
 * declares that level, the declared budget is a positive safe integer and the
 * budget leaves room for at least one output token (`budget < max_tokens`).
 * Otherwise the field is absent so the provider never receives an invalid or
 * unrequested thinking configuration.
 */
function thinkingConfig(
  request: TransportRequest,
  maxTokens: number,
): AnthropicMessagesThinking | undefined {
  const resolved = resolveRequestThinking(request.provider, request.model, request.thinking);
  if (!capabilityThinkingEncodable('anthropic-messages', resolved, maxTokens)) {
    return undefined;
  }
  if (resolved.mode === 'off') {
    return { type: 'disabled' };
  }
  if (resolved.native === undefined) {
    return undefined;
  }
  const budget = Number(resolved.native);
  if (!Number.isSafeInteger(budget)) {
    return undefined;
  }
  return { type: 'enabled', budget_tokens: budget };
}

function encodeAnthropicContent(
  message: TransportMessage,
): string | readonly AnthropicMessagesContentBlock[] {
  if (typeof message.content === 'string') {
    return message.content;
  }
  const validation = validateTransportMessageParts(message);
  if (!validation.ok) {
    throw new RangeError('Unsupported attachment content part.');
  }
  if (message.role !== 'user') {
    throw new RangeError('Unsupported attachment content part.');
  }
  const parts = normalizeTransportContent(message.content);
  return parts.map((part): AnthropicMessagesContentBlock => {
    if (part.type === 'text') {
      return { type: 'text', text: part.text };
    }
    const reference = part.attachment.reference;
    if (part.type === 'image') {
      if (reference.format !== 'jpeg' || reference.mimeType !== 'image/jpeg') {
        throw new RangeError('Unsupported attachment content part.');
      }
      return {
        type: 'image',
        source: {
          type: 'base64',
          media_type: 'image/jpeg',
          data: encodeBase64(part.attachment.bytes),
        },
      };
    }
    if (reference.format !== 'pdf' || reference.mimeType !== 'application/pdf') {
      throw new RangeError('Unsupported attachment content part.');
    }
    return {
      type: 'document',
      source: {
        type: 'base64',
        media_type: 'application/pdf',
        data: encodeBase64(part.attachment.bytes),
      },
      title: reference.filename,
    };
  });
}

function assertMaxOutputTokens(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError('maxOutputTokens must be a positive safe integer.');
  }
  return value;
}

/**
 * Map a `TransportRequest` and resolved credentials to an HTTP request
 * description. Credential values are read by header name, never spread: the
 * `headers` field of `ProviderCredentials` is non-enumerable.
 */
export function buildAnthropicMessagesRequest(
  request: TransportRequest,
  credentials: ProviderCredentials,
): AnthropicMessagesRequest {
  const url = joinAnthropicMessagesUrl(request.provider.baseUrl);

  const headers: Record<string, string> = {
    'content-type': 'application/json',
    accept: 'text/event-stream',
  };
  for (const name of credentials.headerNames) {
    const value = credentials.headers[name];
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  for (const name of ANTHROPIC_CONFIG_HEADER_NAMES) {
    const value = providerConfigString(request, name);
    if (value !== undefined) {
      headers[name] = value;
    }
  }

  const messages: AnthropicMessagesMessage[] = request.messages.map((message) => ({
    // Anthropic has no `tool` role: a tool result is a user turn.
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: encodeAnthropicContent(message),
  }));

  const maxTokens = assertMaxOutputTokens(request.maxOutputTokens);
  const common = {
    model: modelWireId(request.model),
    max_tokens: maxTokens,
    stream: true as const,
    messages,
  };
  const withSystem =
    request.systemPrompt !== undefined && request.systemPrompt.length > 0
      ? { ...common, system: request.systemPrompt }
      : common;
  const thinking = thinkingConfig(request, maxTokens);
  const body: AnthropicMessagesBody =
    thinking === undefined ? withSystem : { ...withSystem, thinking };

  return { url, headers: Object.freeze(headers), body };
}

/**
 * Map a non-2xx HTTP status to a terminal error event.
 *
 * A 2xx status returns `null`: the stream decoder handles the body. The event
 * carries only the numeric status, never a status text, header or body.
 */
export function decodeAnthropicMessagesHttpStatus(status: number): StreamErrorEvent | null {
  if (status >= 200 && status < 300) {
    return null;
  }
  return { type: 'error', error: createTransportError('HttpStatus', status) };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberField(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** Normalize an Anthropic stop reason. Unknown values stay `unknown`. */
function mapStopReason(reason: string): StreamStopReason {
  switch (reason) {
    case 'end_turn':
    case 'stop_sequence':
      return 'stop';
    case 'max_tokens':
      return 'length';
    case 'tool_use':
      return 'tool-use';
    case 'refusal':
      return 'content-filter';
    default:
      return 'unknown';
  }
}

/**
 * Read an Anthropic usage object.
 *
 * Returns `undefined` when the field is absent or null (no usage event), and
 * `null` when the field is present but not an object (a malformed frame).
 * Only the declared normalized fields are copied; provider-specific usage
 * details are dropped and `totalTokens` is not invented.
 */
function decodeUsage(value: unknown): StreamUsage | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    return null;
  }

  const input = numberField(value['input_tokens']);
  const output = numberField(value['output_tokens']);
  const cacheRead = numberField(value['cache_read_input_tokens']);
  const cacheWrite = numberField(value['cache_creation_input_tokens']);

  const usage: {
    input?: number;
    output?: number;
    cacheRead?: number;
    cacheWrite?: number;
  } = {};
  if (input !== undefined) {
    usage.input = input;
  }
  if (output !== undefined) {
    usage.output = output;
  }
  if (cacheRead !== undefined) {
    usage.cacheRead = cacheRead;
  }
  if (cacheWrite !== undefined) {
    usage.cacheWrite = cacheWrite;
  }
  return Object.keys(usage).length === 0 ? undefined : usage;
}

/**
 * Stateful decoder for one Anthropic messages SSE stream.
 *
 * `push` is fed each parsed `SseEvent` in order and returns the normalized
 * events it produced; `finish` ends the stream and `abort` records an
 * external cancellation. Exactly one terminal `stop` or `error` event is
 * emitted, and nothing is emitted afterwards. Fed events are never retained:
 * only the start flag, the terminal flag and the last stop reason are kept.
 */
export class AnthropicMessagesStreamDecoder {
  private started = false;
  private terminal = false;
  private stopReason: StreamStopReason | undefined;

  push(event: SseEvent): readonly StreamEvent[] {
    if (this.terminal) {
      return [];
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(event.data);
    } catch {
      return this.fail('MalformedStream');
    }
    if (!isRecord(parsed)) {
      return this.fail('MalformedStream');
    }

    const type = parsed['type'];
    if (typeof type !== 'string') {
      return this.fail('MalformedStream');
    }

    switch (type) {
      case 'ping':
      case 'content_block_stop':
        return [];
      case 'message_start':
        return this.onMessageStart(parsed);
      case 'content_block_start':
        return this.onContentBlockStart(parsed);
      case 'content_block_delta':
        return this.onContentBlockDelta(parsed);
      case 'message_delta':
        return this.onMessageDelta(parsed);
      case 'message_stop': {
        const events: StreamEvent[] = [];
        this.ensureStarted(events);
        return this.finishWith(events, this.stopReason ?? 'stop');
      }
      case 'error': {
        const events: StreamEvent[] = [];
        this.ensureStarted(events);
        events.push({ type: 'error', error: this.mapProviderError(parsed['error']) });
        this.terminal = true;
        return events;
      }
      default:
        // Unknown event types are ignored for forward compatibility.
        return [];
    }
  }

  finish(): readonly StreamEvent[] {
    if (this.terminal) {
      return [];
    }
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    return this.finishWith(events, this.stopReason ?? 'unknown');
  }

  /**
   * Map an external cancellation decision to a terminal `aborted` stop.
   * Nothing is cancelled here; the caller/transport owns the request.
   */
  abort(): readonly StreamEvent[] {
    if (this.terminal) {
      return [];
    }
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    return this.finishWith(events, 'aborted');
  }

  private onMessageStart(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const message = parsed['message'];
    if (!isRecord(message)) {
      return this.fail('MalformedStream');
    }
    const usage = decodeUsage(message['usage']);
    if (usage === null) {
      return this.fail('MalformedStream');
    }

    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (usage !== undefined) {
      events.push({ type: 'usage', usage });
    }
    return events;
  }

  private onContentBlockStart(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const block = parsed['content_block'];
    if (!isRecord(block)) {
      return this.fail('MalformedStream');
    }
    const blockType = block['type'];
    if (typeof blockType !== 'string') {
      return this.fail('MalformedStream');
    }

    let text: string | undefined;
    let thinking: string | undefined;
    if (blockType === 'text') {
      const value = block['text'];
      if (value !== undefined && typeof value !== 'string') {
        return this.fail('MalformedStream');
      }
      text = value;
    } else if (blockType === 'thinking') {
      const value = block['thinking'];
      if (value !== undefined && typeof value !== 'string') {
        return this.fail('MalformedStream');
      }
      thinking = value;
    } else {
      // Tool-use and other block types have no normalized event.
      return [];
    }

    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (text !== undefined && text.length > 0) {
      events.push({ type: 'text-delta', text });
    }
    if (thinking !== undefined && thinking.length > 0) {
      events.push({ type: 'thinking-delta', thinking });
    }
    return events;
  }

  private onContentBlockDelta(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const delta = parsed['delta'];
    if (!isRecord(delta)) {
      return this.fail('MalformedStream');
    }
    const deltaType = delta['type'];
    if (typeof deltaType !== 'string') {
      return this.fail('MalformedStream');
    }

    if (deltaType === 'text_delta') {
      const text = delta['text'];
      if (typeof text !== 'string') {
        return this.fail('MalformedStream');
      }
      const events: StreamEvent[] = [];
      this.ensureStarted(events);
      if (text.length > 0) {
        events.push({ type: 'text-delta', text });
      }
      return events;
    }

    if (deltaType === 'thinking_delta') {
      const thinking = delta['thinking'];
      if (typeof thinking !== 'string') {
        return this.fail('MalformedStream');
      }
      const events: StreamEvent[] = [];
      this.ensureStarted(events);
      if (thinking.length > 0) {
        events.push({ type: 'thinking-delta', thinking });
      }
      return events;
    }

    // signature_delta, input_json_delta and unknown delta types carry no
    // normalized event.
    return [];
  }

  private onMessageDelta(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const delta = parsed['delta'];
    if (!isRecord(delta)) {
      return this.fail('MalformedStream');
    }
    const stopReason = delta['stop_reason'];
    if (stopReason !== undefined && stopReason !== null && typeof stopReason !== 'string') {
      return this.fail('MalformedStream');
    }
    const usage = decodeUsage(parsed['usage']);
    if (usage === null) {
      return this.fail('MalformedStream');
    }

    if (typeof stopReason === 'string') {
      this.stopReason = mapStopReason(stopReason);
    }

    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (usage !== undefined) {
      events.push({ type: 'usage', usage });
    }
    return events;
  }

  private mapProviderError(providerError: unknown): TransportError {
    const status = isRecord(providerError) ? providerError['status'] : undefined;
    if (typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599) {
      return createTransportError('HttpStatus', status);
    }
    return createTransportError('Network');
  }

  private ensureStarted(events: StreamEvent[]): void {
    if (!this.started) {
      this.started = true;
      events.push({ type: 'start' });
    }
  }

  private finishWith(events: StreamEvent[], reason: StreamStopReason): readonly StreamEvent[] {
    this.terminal = true;
    events.push({ type: 'stop', reason });
    return events;
  }

  private fail(code: 'MalformedStream'): readonly StreamEvent[] {
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    events.push({ type: 'error', error: createTransportError(code) });
    this.terminal = true;
    return events;
  }
}
