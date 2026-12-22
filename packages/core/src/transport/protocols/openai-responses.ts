/**
 * `openai-responses` protocol adapter (F2 Step 8).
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
 *   with `responses` (`..` segments are resolved, never escaping the origin;
 *   a query/fragment on the base URL is dropped). A base path already ending
 *   in `responses` is not appended twice, and a base ending in `v1` becomes
 *   `v1/responses`;
 * - auth and any other header come from `ProviderCredentials`, which keeps
 *   header values non-enumerable; the transport-only request description adds
 *   `content-type` and `accept`;
 * - the system prompt is the top-level `instructions` field, never an input
 *   item;
 * - `input` is the ordered message list as `{ role, content }` items. The
 *   Responses API has no `tool` message role, so a tool result is a `user`
 *   item;
 * - the body is `{ model, input, stream: true, max_output_tokens }`, plus
 *   `reasoning: { effort, summary: 'auto' }` only when thinking is enabled, a
 *   level is resolved and the model declares that level. `summary: 'auto'` is
 *   what makes the provider emit the reasoning-summary deltas decoded below.
 *
 * Stream decoding:
 * - `response.created` / `response.in_progress` -> `start`;
 * - `response.output_text.delta` -> `text-delta`;
 * - `response.reasoning_summary_text.delta` -> `thinking-delta`;
 * - `response.completed` / `response.incomplete` -> `usage` (when the
 *   response carries a usage object) then terminal `stop`; an incomplete
 *   response maps `max_output_tokens` to `length` and `content_filter` to
 *   `content-filter`;
 * - `response.failed` -> terminal `error` (`HttpStatus` when the carried error
 *   has a valid numeric status, otherwise `Network`);
 * - `error` -> terminal `error` from its error object;
 * - `response.output_item.*`, `response.content_part.*`, the `*.done` events
 *   and unknown event types are ignored;
 * - malformed JSON, a non-object frame or a wrongly typed known field ->
 *   terminal `error` (`MalformedStream`).
 *
 * The final response id is kept only as an opaque correlation value on the
 * decoder (`responseId`). It is never emitted as an event, put in an error or
 * persisted by this module.
 *
 * `abort()` maps an externally decided cancellation into the vocabulary as a
 * terminal `stop` with reason `aborted`; it does not cancel anything itself.
 */

import type { ThinkingLevel } from '../../contracts/index.js';
import { readProviderAuthority } from '../../contracts/authority.js';
import type { ProviderCredentials } from '../credentials.js';
import { createTransportError, type TransportError } from '../errors.js';
import type { StreamErrorEvent, StreamEvent, StreamStopReason, StreamUsage } from '../events.js';
import type { TransportMessageRole, TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';

/** The path appended to the provider base URL. */
const RESPONSES_SEGMENT = 'responses';

/** Input item role: the Responses API has no `tool` message role. */
export type OpenAiResponsesInputRole = Exclude<TransportMessageRole, 'tool'>;

/** One item in the Responses `input` array. */
export interface OpenAiResponsesInputItem {
  readonly role: OpenAiResponsesInputRole;
  readonly content: string;
}

/** Reasoning request fields, emitted only when fully resolved. */
export interface OpenAiResponsesReasoning {
  readonly effort: ThinkingLevel;
  readonly summary: 'auto';
}

/** Request body fields the adapter emits. Unknown fields are never added. */
export interface OpenAiResponsesBody {
  readonly model: string;
  readonly input: readonly OpenAiResponsesInputItem[];
  readonly stream: true;
  readonly max_output_tokens: number;
  readonly instructions?: string;
  readonly reasoning?: OpenAiResponsesReasoning;
}

/**
 * Transport-ready request description.
 *
 * `headers` is the only place a credential value lives; it is deliberately
 * not logged or serialized into a normalized event.
 */
export interface OpenAiResponsesRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: OpenAiResponsesBody;
}

/**
 * Join a provider base URL with `responses` without changing its origin.
 *
 * The raw string is split after its scheme so the path is taken verbatim
 * (WHATWG normalization would rewrite case and escapes). Empty and `.`
 * segments are dropped and `..` pops a segment, so the joined path can never
 * climb above the base path. A base path already ending in `responses` is not
 * appended twice. Query and fragment are dropped.
 *
 * An invalid base URL is a caller bug: provider records are validated through
 * `readProviderAuthority` before transport, so this throws `RangeError`
 * rather than inventing an endpoint.
 */
export function joinOpenAiResponsesUrl(baseUrl: string): string {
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

  if (segments[segments.length - 1] !== RESPONSES_SEGMENT) {
    segments.push(RESPONSES_SEGMENT);
  }

  return `${authority.value.origin}/${segments.join('/')}`;
}

/**
 * Resolve the thinking request to Responses reasoning settings.
 *
 * It is emitted only when thinking is enabled, a level is resolved and the
 * model's thinking map declares that level. Otherwise the field is absent so
 * a provider never receives a reasoning hint the model did not request.
 */
function reasoningConfig(request: TransportRequest): OpenAiResponsesReasoning | undefined {
  const { enabled, level } = request.thinking;
  if (!enabled || level === undefined) {
    return undefined;
  }
  const declared = request.model.thinking;
  if (declared === undefined || !Object.prototype.hasOwnProperty.call(declared, level)) {
    return undefined;
  }
  return { effort: level, summary: 'auto' };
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
export function buildOpenAiResponsesRequest(
  request: TransportRequest,
  credentials: ProviderCredentials,
): OpenAiResponsesRequest {
  const url = joinOpenAiResponsesUrl(request.provider.baseUrl);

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

  const input: OpenAiResponsesInputItem[] = request.messages.map((message) => ({
    role: message.role === 'assistant' ? 'assistant' : 'user',
    content: message.content,
  }));

  const maxOutputTokens = assertMaxOutputTokens(request.maxOutputTokens);
  const common = {
    model: request.model.id,
    input,
    stream: true as const,
    max_output_tokens: maxOutputTokens,
  };
  const withInstructions =
    request.systemPrompt !== undefined && request.systemPrompt.length > 0
      ? { ...common, instructions: request.systemPrompt }
      : common;
  const reasoning = reasoningConfig(request);
  const body: OpenAiResponsesBody =
    reasoning === undefined ? withInstructions : { ...withInstructions, reasoning };

  return { url, headers: Object.freeze(headers), body };
}

/**
 * Map a non-2xx HTTP status to a terminal error event.
 *
 * A 2xx status returns `null`: the stream decoder handles the body. The event
 * carries only the numeric status, never a status text, header or body.
 */
export function decodeOpenAiResponsesHttpStatus(status: number): StreamErrorEvent | null {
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

/**
 * Read a Responses usage object.
 *
 * Returns `undefined` when the field is absent or null (no usage event), and
 * `null` when the field is present but not an object (a malformed frame).
 * Only the declared normalized fields are copied; provider-specific details
 * are dropped and `totalTokens` is not invented.
 */
function decodeUsage(value: unknown): StreamUsage | undefined | null {
  if (value === undefined || value === null) {
    return undefined;
  }
  if (!isRecord(value)) {
    return null;
  }

  const inputDetails = isRecord(value['input_tokens_details'])
    ? value['input_tokens_details']
    : undefined;
  const input = numberField(value['input_tokens']);
  const output = numberField(value['output_tokens']);
  const totalTokens = numberField(value['total_tokens']);
  const cacheRead =
    inputDetails === undefined ? undefined : numberField(inputDetails['cached_tokens']);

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

/** Normalize an incomplete-response reason. Unknown values stay `unknown`. */
function mapIncompleteReason(reason: unknown): StreamStopReason {
  switch (reason) {
    case 'max_output_tokens':
      return 'length';
    case 'content_filter':
      return 'content-filter';
    default:
      return 'unknown';
  }
}

/**
 * Stateful decoder for one OpenAI Responses SSE stream.
 *
 * `push` is fed each parsed `SseEvent` in order and returns the normalized
 * events it produced; `finish` ends the stream and `abort` records an
 * external cancellation. Exactly one terminal `stop` or `error` event is
 * emitted, and nothing is emitted afterwards. Fed events are never retained:
 * only the start flag, the terminal flag, the last stop reason and the opaque
 * final response id are kept.
 */
export class OpenAiResponsesStreamDecoder {
  private started = false;
  private terminal = false;
  private stopReason: StreamStopReason | undefined;
  // A true private field keeps the id out of JSON serialization as well as
  // out of events and errors.
  #opaqueResponseId: string | undefined;

  /**
   * The final provider response id, kept only to correlate logs. It is
   * opaque, never persisted, and never placed in an event or error.
   */
  get responseId(): string | undefined {
    return this.#opaqueResponseId;
  }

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
      case 'response.created':
      case 'response.in_progress': {
        const events: StreamEvent[] = [];
        this.ensureStarted(events);
        return events;
      }
      case 'response.output_text.delta':
        return this.onTextDelta(parsed);
      case 'response.reasoning_summary_text.delta':
        return this.onReasoningSummaryDelta(parsed);
      case 'response.completed':
      case 'response.incomplete':
        return this.onResponseEnd(parsed, type === 'response.incomplete');
      case 'response.failed': {
        const response = parsed['response'];
        if (!isRecord(response)) {
          return this.fail('MalformedStream');
        }
        this.recordResponseId(response);
        const events: StreamEvent[] = [];
        this.ensureStarted(events);
        events.push({ type: 'error', error: this.mapProviderError(response['error']) });
        this.terminal = true;
        return events;
      }
      case 'error': {
        const responseId = parsed['response_id'];
        if (typeof responseId === 'string' && responseId.length > 0) {
          this.#opaqueResponseId = responseId;
        }
        const events: StreamEvent[] = [];
        this.ensureStarted(events);
        events.push({ type: 'error', error: this.mapProviderError(parsed['error']) });
        this.terminal = true;
        return events;
      }
      default:
        // Output-item, content-part, *.done and future event types carry no
        // normalized event of their own.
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

  private onTextDelta(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const delta = parsed['delta'];
    if (typeof delta !== 'string') {
      return this.fail('MalformedStream');
    }
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (delta.length > 0) {
      events.push({ type: 'text-delta', text: delta });
    }
    return events;
  }

  private onReasoningSummaryDelta(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const delta = parsed['delta'];
    if (typeof delta !== 'string') {
      return this.fail('MalformedStream');
    }
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (delta.length > 0) {
      events.push({ type: 'thinking-delta', thinking: delta });
    }
    return events;
  }

  private onResponseEnd(
    parsed: Record<string, unknown>,
    incomplete: boolean,
  ): readonly StreamEvent[] {
    const response = parsed['response'];
    if (!isRecord(response)) {
      return this.fail('MalformedStream');
    }
    const usage = decodeUsage(response['usage']);
    if (usage === null) {
      return this.fail('MalformedStream');
    }
    this.recordResponseId(response);

    let reason: StreamStopReason = incomplete ? 'unknown' : 'stop';
    if (incomplete) {
      const details = response['incomplete_details'];
      reason = mapIncompleteReason(isRecord(details) ? details['reason'] : undefined);
    }

    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (usage !== undefined) {
      events.push({ type: 'usage', usage });
    }
    return this.finishWith(events, reason);
  }

  /** Keep only the opaque id string; no other response field is retained. */
  private recordResponseId(response: Record<string, unknown>): void {
    const id = response['id'];
    if (typeof id === 'string' && id.length > 0) {
      this.#opaqueResponseId = id;
    }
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
