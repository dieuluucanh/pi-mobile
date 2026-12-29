/**
 * `openai-completions` protocol adapter (F2 Step 6).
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
 *   with `chat/completions` (`..` segments are resolved, never escaping the
 *   origin; a query/fragment on the base URL is dropped);
 * - auth and any other header come from `ProviderCredentials`, which keeps
 *   header values non-enumerable; the transport-only request description adds
 *   `content-type` and `accept`;
 * - the body is `{ model, messages, stream: true, max_tokens, stream_options }`
 *   with the system prompt as a leading `system` message, and
 *   `reasoning_effort` only when thinking is enabled, a level is resolved and
 *   the model declares that level in its thinking map.
 *
 * Stream decoding:
 * - `choices[0].delta.content` -> `text-delta`;
 * - `choices[0].delta.reasoning` (or `reasoning_content`) -> `thinking-delta`;
 * - `choices[0].finish_reason` -> the normalized stop reason, emitted on
 *   `[DONE]` or at `finish()`;
 * - the chunk-level `usage` object -> `usage` (prompt/completion/total and
 *   cached prompt tokens only);
 * - `[DONE]` -> terminal `stop`;
 * - an in-stream `error` object -> terminal `error` (`HttpStatus` when the
 *   object carries a valid numeric status, otherwise `Network`; the provider
 *   message is never carried);
 * - malformed JSON, a non-object frame or a wrongly typed known field ->
 *   terminal `error` (`MalformedStream`).
 *
 * `abort()` maps an externally decided cancellation into the vocabulary as a
 * terminal `stop` with reason `aborted`; it does not cancel anything itself.
 */

import type { ThinkingLevel } from '../../contracts/index.js';
import { readProviderAuthority } from '../../contracts/authority.js';
import { modelWireId } from '../../providers/model-identity.js';
import { resolveRequestThinking } from '../../providers/capabilities.js';
import type { ProviderCredentials } from '../credentials.js';
import { createTransportError, type TransportError } from '../errors.js';
import type { StreamErrorEvent, StreamEvent, StreamStopReason, StreamUsage } from '../events.js';
import { encodeBase64 } from '../base64.js';
import { normalizeTransportContent, validateTransportMessageParts } from '../parts.js';
import type { TransportMessage, TransportMessageRole, TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';

/** Versioned typed-part encoder contract (ADR 0009 Decision 6). */
export const OPENAI_COMPLETIONS_ENCODER_VERSION = 1 as const;

/** The path appended to the provider base URL. */
const CHAT_COMPLETIONS_SEGMENTS: readonly string[] = Object.freeze(['chat', 'completions']);

/** The `[DONE]` sentinel that terminates an OpenAI-compatible stream. */
export const OPENAI_COMPLETIONS_DONE = '[DONE]' as const;

/** One ordered typed content part in an OpenAI chat-completions message. */
export type OpenAiCompletionsContentPart =
  | { readonly type: 'text'; readonly text: string }
  | {
      readonly type: 'image_url';
      readonly image_url: { readonly url: string };
    }
  | {
      readonly type: 'file';
      readonly file: { readonly filename: string; readonly file_data: string };
    };

/** One message in the OpenAI chat-completions request body. */
export interface OpenAiCompletionsMessage {
  readonly role: TransportMessageRole | 'system';
  readonly content: string | readonly OpenAiCompletionsContentPart[];
}

/** Request body fields the adapter emits. Unknown fields are never added. */
export interface OpenAiCompletionsBody {
  readonly model: string;
  readonly messages: readonly OpenAiCompletionsMessage[];
  readonly stream: true;
  readonly max_tokens: number;
  readonly stream_options: { readonly include_usage: true };
  readonly reasoning_effort?: ThinkingLevel;
}

/**
 * Transport-ready request description.
 *
 * `headers` is the only place a credential value lives; it is deliberately
 * not logged or serialized into a normalized event.
 */
export interface OpenAiCompletionsRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: OpenAiCompletionsBody;
}

/**
 * Join a provider base URL with `chat/completions` without changing its
 * origin.
 *
 * The raw string is split after its scheme so the path is taken verbatim
 * (WHATWG normalization would rewrite case and escapes). Empty and `.`
 * segments are dropped and `..` pops a segment, so the joined path can never
 * climb above the base path. A base URL that already ends with
 * `chat/completions` is not appended twice. Query and fragment are dropped.
 *
 * An invalid base URL is a caller bug: provider records are validated through
 * `readProviderAuthority` before transport, so this throws `RangeError`
 * rather than inventing an endpoint.
 */
export function joinOpenAiCompletionsUrl(baseUrl: string): string {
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
    segments[last - 1] === CHAT_COMPLETIONS_SEGMENTS[0] &&
    segments[last] === CHAT_COMPLETIONS_SEGMENTS[1];
  if (!alreadyJoined) {
    segments.push(...CHAT_COMPLETIONS_SEGMENTS);
  }

  return `${authority.value.origin}/${segments.join('/')}`;
}

/**
 * Resolve the thinking request to an OpenAI `reasoning_effort` value.
 *
 * It is emitted only when thinking is enabled, a level is resolved and the
 * model's thinking map declares that level. Otherwise the field is absent so
 * a provider never receives a reasoning hint the model did not request.
 */
function reasoningEffort(request: TransportRequest): ThinkingLevel | undefined {
  const resolved = resolveRequestThinking(request.provider, request.model, request.thinking);
  if (resolved.invalid || resolved.mode === 'provider-default' || resolved.native === undefined) {
    return undefined;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(resolved.native) ? resolved.native : undefined;
}

function encodeCompletionsContent(
  message: TransportMessage,
): string | readonly OpenAiCompletionsContentPart[] {
  if (typeof message.content === 'string') {
    return message.content;
  }
  const validation = validateTransportMessageParts(message);
  if (!validation.ok) {
    throw new RangeError('Unsupported attachment content part.');
  }
  const parts = normalizeTransportContent(message.content);
  return parts.map((part): OpenAiCompletionsContentPart => {
    if (part.type === 'text') {
      return { type: 'text', text: part.text };
    }
    const reference = part.attachment.reference;
    if (part.type === 'image') {
      if (reference.format !== 'jpeg' || reference.mimeType !== 'image/jpeg') {
        throw new RangeError('Unsupported attachment content part.');
      }
      return {
        type: 'image_url',
        image_url: { url: `data:image/jpeg;base64,${encodeBase64(part.attachment.bytes)}` },
      };
    }
    if (reference.format !== 'pdf' || reference.mimeType !== 'application/pdf') {
      throw new RangeError('Unsupported attachment content part.');
    }
    return {
      type: 'file',
      file: {
        filename: reference.filename,
        file_data: encodeBase64(part.attachment.bytes),
      },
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
export function buildOpenAiCompletionsRequest(
  request: TransportRequest,
  credentials: ProviderCredentials,
): OpenAiCompletionsRequest {
  const url = joinOpenAiCompletionsUrl(request.provider.baseUrl);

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

  const messages: OpenAiCompletionsMessage[] = [];
  if (request.systemPrompt !== undefined && request.systemPrompt.length > 0) {
    messages.push({ role: 'system', content: request.systemPrompt });
  }
  for (const message of request.messages) {
    messages.push({ role: message.role, content: encodeCompletionsContent(message) });
  }

  const maxTokens = assertMaxOutputTokens(request.maxOutputTokens);
  const effort = reasoningEffort(request);
  const common = {
    model: modelWireId(request.model),
    messages,
    stream: true as const,
    max_tokens: maxTokens,
    stream_options: { include_usage: true as const },
  };
  const body: OpenAiCompletionsBody =
    effort === undefined ? common : { ...common, reasoning_effort: effort };

  return { url, headers: Object.freeze(headers), body };
}

/**
 * Map a non-2xx HTTP status to a terminal error event.
 *
 * A 2xx status returns `null`: the stream decoder handles the body. The event
 * carries only the numeric status, never a status text, header or body.
 */
export function decodeOpenAiCompletionsHttpStatus(status: number): StreamErrorEvent | null {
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

/** Normalize an OpenAI finish reason. Unknown values stay `unknown`. */
function mapFinishReason(reason: string): StreamStopReason {
  switch (reason) {
    case 'stop':
      return 'stop';
    case 'length':
      return 'length';
    case 'tool_calls':
    case 'function_call':
      return 'tool-use';
    case 'content_filter':
      return 'content-filter';
    default:
      return 'unknown';
  }
}

/**
 * Read the chunk-level `usage` object.
 *
 * Returns `undefined` when the field is absent or null (no usage event), and
 * `null` when the field is present but not an object (a malformed frame).
 * Only the declared normalized fields are copied; provider-specific usage
 * details are dropped.
 */
function decodeUsage(value: unknown): StreamUsage | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    return null;
  }

  const promptDetails = isRecord(value['prompt_tokens_details'])
    ? value['prompt_tokens_details']
    : undefined;
  const input = numberField(value['prompt_tokens']);
  const output = numberField(value['completion_tokens']);
  const totalTokens = numberField(value['total_tokens']);
  const cacheRead =
    promptDetails === undefined ? undefined : numberField(promptDetails['cached_tokens']);

  const usage: {
    input?: number;
    output?: number;
    cacheRead?: number;
    totalTokens?: number;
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
  if (totalTokens !== undefined) {
    usage.totalTokens = totalTokens;
  }
  return Object.keys(usage).length === 0 ? undefined : usage;
}

/**
 * Stateful decoder for one OpenAI-compatible SSE stream.
 *
 * `push` is fed each parsed `SseEvent` in order and returns the normalized
 * events it produced; `finish` ends the stream. Exactly one terminal `stop`
 * or `error` event is emitted, and nothing is emitted afterwards. Fed events
 * are never retained: only the start flag, the terminal flag and the last
 * finish reason are kept.
 */
export class OpenAiCompletionsStreamDecoder {
  private started = false;
  private terminal = false;
  private stopReason: StreamStopReason | undefined;

  push(event: SseEvent): readonly StreamEvent[] {
    if (this.terminal) {
      return [];
    }

    if (event.data === OPENAI_COMPLETIONS_DONE) {
      const events: StreamEvent[] = [];
      this.ensureStarted(events);
      return this.finishWith(events, this.stopReason ?? 'stop');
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

    const providerError = parsed['error'];
    if (providerError !== undefined && providerError !== null) {
      const events: StreamEvent[] = [];
      this.ensureStarted(events);
      events.push({ type: 'error', error: this.mapProviderError(providerError) });
      this.terminal = true;
      return events;
    }

    const choices = parsed['choices'];
    if (choices !== undefined && !Array.isArray(choices)) {
      return this.fail('MalformedStream');
    }

    const events: StreamEvent[] = [];
    this.ensureStarted(events);

    const choice: unknown = Array.isArray(choices) ? choices[0] : undefined;
    if (choice !== undefined && !isRecord(choice)) {
      return this.fail('MalformedStream');
    }
    if (choice !== undefined) {
      const deltaResult = this.appendDelta(choice['delta'], events);
      if (!deltaResult) {
        return this.fail('MalformedStream');
      }
      const finishReason = choice['finish_reason'];
      if (finishReason !== undefined && finishReason !== null) {
        if (typeof finishReason !== 'string') {
          return this.fail('MalformedStream');
        }
        this.stopReason = mapFinishReason(finishReason);
      }
    }

    const usage = decodeUsage(parsed['usage']);
    if (usage === null) {
      return this.fail('MalformedStream');
    }
    if (usage !== undefined) {
      events.push({ type: 'usage', usage });
    }

    return events;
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

  private appendDelta(delta: unknown, events: StreamEvent[]): boolean {
    if (delta === undefined || delta === null) {
      return true;
    }
    if (!isRecord(delta)) {
      return false;
    }

    const content = delta['content'];
    if (content !== undefined && content !== null) {
      if (typeof content !== 'string') {
        return false;
      }
      if (content.length > 0) {
        events.push({ type: 'text-delta', text: content });
      }
    }

    const reasoning = delta['reasoning'] ?? delta['reasoning_content'];
    if (reasoning !== undefined && reasoning !== null) {
      if (typeof reasoning !== 'string') {
        return false;
      }
      if (reasoning.length > 0) {
        events.push({ type: 'thinking-delta', thinking: reasoning });
      }
    }

    return true;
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
