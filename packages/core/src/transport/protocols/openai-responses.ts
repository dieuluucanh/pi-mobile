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
 *   When (and only when) the dedicated per-turn policy approved the one
 *   reviewed web-search skill, the body also carries `tools: [{ type:
 *   'web_search' }]` and `max_tool_calls: 5`; text-only bodies stay
 *   byte-compatible and never include either field;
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
 * - `response.web_search_call.*` / `web_search_call` output items emit a
 *   bounded `search-status: searching` and enforce the client-side cap;
 *   `response.output_text.annotation.added` and completed `output` message
 *   annotations become validated `source-annotation` events bound to returned
 *   text, deduped across stream/completed output; fabricated, unsafe or
 *   malformed citations/tool events fail closed (`MalformedStream`);
 * - a search that completes with no citation emits `no-sources`; an aborted
 *   or early-closed search emits `stopped`; a provider/rate/budget failure on
 *   a search-enabled request emits `unavailable` before the terminal error;
 * - `response.content_part.*`, the `*.done` events and unknown event types
 *   are ignored; provider query text and continuation state are never kept
 *   cross-turn;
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
import { modelWireId } from '../../providers/model-identity.js';
import { resolveRequestThinking } from '../../providers/capabilities.js';
import { WEB_SEARCH_LIMITS } from '../../skills/registry.js';
import { parseOpenAiUrlCitation } from '../../skills/web-search.js';
import type { WebSearchSourceAnnotation } from '../../skills/types.js';
import type { ProviderCredentials } from '../credentials.js';
import { createTransportError, type TransportError } from '../errors.js';
import type { StreamErrorEvent, StreamEvent, StreamStopReason, StreamUsage } from '../events.js';
import { encodeBase64 } from '../base64.js';
import { normalizeTransportContent, validateTransportMessageParts } from '../parts.js';
import type { TransportMessage, TransportMessageRole, TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';

/** Versioned typed-part encoder contract (ADR 0009 Decision 6). */
export const OPENAI_RESPONSES_ENCODER_VERSION = 1 as const;

/** The path appended to the provider base URL. */
const RESPONSES_SEGMENT = 'responses';

/** Input item role: the Responses API has no `tool` message role. */
export type OpenAiResponsesInputRole = Exclude<TransportMessageRole, 'tool'>;

/** One ordered typed content item in a Responses input item. */
export type OpenAiResponsesContentPart =
  | { readonly type: 'input_text'; readonly text: string }
  | { readonly type: 'input_image'; readonly image_url: string }
  | { readonly type: 'input_file'; readonly filename: string; readonly file_data: string };

/** One item in the Responses `input` array. */
export interface OpenAiResponsesInputItem {
  readonly role: OpenAiResponsesInputRole;
  readonly content: string | readonly OpenAiResponsesContentPart[];
}

/** Reasoning request fields, emitted only when fully resolved. */
export interface OpenAiResponsesReasoning {
  readonly effort: ThinkingLevel;
  readonly summary?: 'auto';
}

/** Provider-hosted web search tool request shape (ADR 0010). */
export interface OpenAiResponsesWebSearchTool {
  readonly type: 'web_search';
}

export const OPENAI_RESPONSES_WEB_SEARCH_TOOL: OpenAiResponsesWebSearchTool = Object.freeze({
  type: 'web_search',
});

/** Request body fields the adapter emits. Unknown fields are never added. */
export interface OpenAiResponsesBody {
  readonly model: string;
  readonly input: readonly OpenAiResponsesInputItem[];
  readonly stream: true;
  readonly max_output_tokens: number;
  readonly instructions?: string;
  readonly reasoning?: OpenAiResponsesReasoning;
  readonly tools?: readonly OpenAiResponsesWebSearchTool[];
  readonly max_tool_calls?: number;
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
  const resolved = resolveRequestThinking(request.provider, request.model, request.thinking);
  if (resolved.invalid || resolved.mode === 'provider-default' || resolved.native === undefined) {
    return undefined;
  }
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(resolved.native)) {
    return undefined;
  }
  return resolved.mode === 'off'
    ? { effort: resolved.native }
    : { effort: resolved.native, summary: 'auto' };
}

function encodeResponsesContent(
  message: TransportMessage,
): string | readonly OpenAiResponsesContentPart[] {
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
  return parts.map((part): OpenAiResponsesContentPart => {
    if (part.type === 'text') {
      return { type: 'input_text', text: part.text };
    }
    const reference = part.attachment.reference;
    if (part.type === 'image') {
      if (reference.format !== 'jpeg' || reference.mimeType !== 'image/jpeg') {
        throw new RangeError('Unsupported attachment content part.');
      }
      return {
        type: 'input_image',
        image_url: `data:image/jpeg;base64,${encodeBase64(part.attachment.bytes)}`,
      };
    }
    if (reference.format !== 'pdf' || reference.mimeType !== 'application/pdf') {
      throw new RangeError('Unsupported attachment content part.');
    }
    return {
      type: 'input_file',
      filename: reference.filename,
      file_data: encodeBase64(part.attachment.bytes),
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
    content: encodeResponsesContent(message),
  }));

  const maxOutputTokens = assertMaxOutputTokens(request.maxOutputTokens);
  const common = {
    model: modelWireId(request.model),
    input,
    stream: true as const,
    max_output_tokens: maxOutputTokens,
  };
  const withInstructions =
    request.systemPrompt !== undefined && request.systemPrompt.length > 0
      ? { ...common, instructions: request.systemPrompt }
      : common;
  const reasoning = reasoningConfig(request);
  const withReasoning: OpenAiResponsesBody =
    reasoning === undefined ? withInstructions : { ...withInstructions, reasoning };
  const search = request.search;
  let body: OpenAiResponsesBody = withReasoning;
  if (search !== undefined) {
    if (
      search.tool !== 'web_search' ||
      search.skillId !== 'provider-web-search' ||
      search.skillVersion !== 1 ||
      search.maxToolCalls !== WEB_SEARCH_LIMITS.maxToolCallsPerTurn ||
      search.maxWallClockMs !== WEB_SEARCH_LIMITS.maxWallClockMs ||
      search.maxResponseBytes !== WEB_SEARCH_LIMITS.maxResponseBytes ||
      search.maxSources !== WEB_SEARCH_LIMITS.maxSources ||
      search.maxQueryChars !== WEB_SEARCH_LIMITS.maxQueryChars
    ) {
      throw new RangeError('Invalid approved web-search request configuration.');
    }
    body = {
      ...withReasoning,
      tools: [{ type: 'web_search' }],
      max_tool_calls: search.maxToolCalls,
    };
  }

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

/** Optional search-aware decoder policy (defaults preserve prior behavior). */
export interface OpenAiResponsesStreamDecoderOptions {
  /** True when this turn explicitly enabled the approved web-search tool. */
  readonly searchRequested?: boolean;
  /** Client-side guard; never allows more than the approved registry bound. */
  readonly maxToolCalls?: number;
  /** Maximum validated source annotations accepted per stream. */
  readonly maxSources?: number;
}

function isSafeStreamId(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length > 256) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return false;
    }
  }
  return true;
}

function annotationKey(annotation: WebSearchSourceAnnotation): string {
  return `${annotation.url}\u0000${annotation.title}\u0000${String(annotation.startIndex)}\u0000${String(annotation.endIndex)}`;
}

/**
 * Stateful decoder for one OpenAI Responses SSE stream.
 *
 * `push` is fed each parsed `SseEvent` in order and returns the normalized
 * events it produced; `finish` ends the stream and `abort` records an
 * external cancellation. Exactly one terminal `stop` or `error` event is
 * emitted, and nothing is emitted afterwards. Fed frames are never retained:
 * only the start/terminal flags, the stop reason, the opaque final response
 * id, the returned-text length, bounded opaque search-call ids and deduped
 * source keys are kept. Provider query text, item payloads and error messages
 * never survive into events.
 */
export class OpenAiResponsesStreamDecoder {
  private started = false;
  private terminal = false;
  private stopReason: StreamStopReason | undefined;
  // A true private field keeps the id out of JSON serialization as well as
  // out of events and errors.
  #opaqueResponseId: string | undefined;

  private readonly searchRequested: boolean;
  private readonly maxToolCalls: number;
  private readonly maxSources: number;
  private returnedTextLength = 0;
  private searchStarted = false;
  private searchingEmitted = false;
  private unavailableEmitted = false;
  private readonly searchCallIds = new Set<string>();
  private readonly sourceKeys = new Set<string>();
  private sourceCount = 0;

  constructor(options: OpenAiResponsesStreamDecoderOptions = {}) {
    const maxToolCalls = options.maxToolCalls ?? WEB_SEARCH_LIMITS.maxToolCallsPerTurn;
    if (
      !Number.isSafeInteger(maxToolCalls) ||
      maxToolCalls < 1 ||
      maxToolCalls > WEB_SEARCH_LIMITS.maxToolCallsPerTurn
    ) {
      throw new RangeError('maxToolCalls must be between 1 and the approved registry bound.');
    }
    const maxSources = options.maxSources ?? WEB_SEARCH_LIMITS.maxSources;
    if (
      !Number.isSafeInteger(maxSources) ||
      maxSources < 1 ||
      maxSources > WEB_SEARCH_LIMITS.maxSources
    ) {
      throw new RangeError('maxSources must be between 1 and the approved registry bound.');
    }
    this.searchRequested = options.searchRequested === true;
    this.maxToolCalls = maxToolCalls;
    this.maxSources = maxSources;
  }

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
      case 'response.web_search_call.in_progress':
      case 'response.web_search_call.searching':
      case 'response.web_search_call.completed':
        return this.onWebSearchCallEvent(parsed);
      case 'response.output_item.added':
      case 'response.output_item.done':
        return this.onOutputItem(parsed);
      case 'response.output_text.annotation.added':
        return this.onAnnotationEvent(parsed);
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
        this.appendSearchUnavailable(events);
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
        this.appendSearchUnavailable(events);
        events.push({ type: 'error', error: this.mapProviderError(parsed['error']) });
        this.terminal = true;
        return events;
      }
      default:
        // Content-part, *.done and future event types carry no normalized
        // event of their own.
        return [];
    }
  }

  finish(): readonly StreamEvent[] {
    if (this.terminal) {
      return [];
    }
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (this.searchStarted) {
      events.push({ type: 'search-status', status: 'stopped' });
    }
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
    if (this.searchRequested || this.searchStarted) {
      events.push({ type: 'search-status', status: 'stopped' });
    }
    return this.finishWith(events, 'aborted');
  }

  private onTextDelta(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const delta = parsed['delta'];
    if (typeof delta !== 'string') {
      return this.fail('MalformedStream');
    }
    const nextLength = this.returnedTextLength + delta.length;
    if (!Number.isSafeInteger(nextLength)) {
      return this.fail('MalformedStream');
    }
    this.returnedTextLength = nextLength;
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

  private onWebSearchCallEvent(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const itemId = parsed['item_id'];
    const outputIndex = parsed['output_index'];
    if (
      !isSafeStreamId(itemId) ||
      (outputIndex !== undefined &&
        (typeof outputIndex !== 'number' || !Number.isSafeInteger(outputIndex) || outputIndex < 0))
    ) {
      return this.fail('MalformedStream');
    }
    const events: StreamEvent[] = [];
    if (!this.registerSearchCall(itemId, events)) {
      return this.failWith(events, 'MalformedStream');
    }
    return events;
  }

  private onOutputItem(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const item = parsed['item'];
    if (!isRecord(item) || item['type'] !== 'web_search_call') {
      return [];
    }
    const id = item['id'];
    const status = item['status'];
    if (
      !isSafeStreamId(id) ||
      (status !== undefined && (typeof status !== 'string' || status.length === 0))
    ) {
      return this.fail('MalformedStream');
    }
    const events: StreamEvent[] = [];
    if (!this.registerSearchCall(id, events)) {
      return this.failWith(events, 'MalformedStream');
    }
    return events;
  }

  private onAnnotationEvent(parsed: Record<string, unknown>): readonly StreamEvent[] {
    const events: StreamEvent[] = [];
    this.ensureStarted(events);
    if (!this.acceptAnnotation(events, parsed['annotation'])) {
      return this.failWith(events, 'MalformedStream');
    }
    return events;
  }

  private registerSearchCall(itemId: string, events: StreamEvent[]): boolean {
    this.ensureStarted(events);
    if (!this.searchCallIds.has(itemId)) {
      if (this.searchCallIds.size >= this.maxToolCalls) {
        return false;
      }
      this.searchCallIds.add(itemId);
      // Emit one opaque count event per distinct provider call; no query,
      // arguments or provider ids leave this decoder.
      events.push({ type: 'search-call' });
    }
    this.searchStarted = true;
    if (!this.searchingEmitted) {
      this.searchingEmitted = true;
      events.push({ type: 'search-status', status: 'searching' });
    }
    return true;
  }

  private acceptAnnotation(events: StreamEvent[], raw: unknown): boolean {
    const parsed = parseOpenAiUrlCitation(raw, this.returnedTextLength);
    if (!parsed.ok) {
      return false;
    }
    if (!this.searchStarted) {
      // A citation bound to no actual provider search call is fabricated.
      return false;
    }
    const key = annotationKey(parsed.value);
    if (this.sourceKeys.has(key)) {
      return true;
    }
    if (this.sourceCount >= this.maxSources) {
      return false;
    }
    this.sourceKeys.add(key);
    this.sourceCount += 1;
    events.push({ type: 'source-annotation', annotation: parsed.value });
    return true;
  }

  private collectCompletedOutput(output: unknown, events: StreamEvent[]): boolean {
    if (output === undefined || output === null) {
      return true;
    }
    if (!Array.isArray(output)) {
      return false;
    }
    // First pass registers any web_search_call items, so a message annotation
    // later in the same output array is bound to the search that produced it.
    for (const item of output) {
      if (!isRecord(item)) {
        return false;
      }
      if (item['type'] !== 'web_search_call') {
        continue;
      }
      const id = item['id'];
      const status = item['status'];
      if (
        !isSafeStreamId(id) ||
        (status !== undefined && (typeof status !== 'string' || status.length === 0))
      ) {
        return false;
      }
      if (!this.registerSearchCall(id, events)) {
        return false;
      }
    }
    for (const item of output) {
      if (!isRecord(item) || item['type'] !== 'message') {
        continue;
      }
      const content = item['content'];
      if (content === undefined) {
        continue;
      }
      if (!Array.isArray(content)) {
        return false;
      }
      for (const part of content) {
        if (!isRecord(part) || part['type'] !== 'output_text') {
          continue;
        }
        const annotations = part['annotations'];
        if (annotations === undefined) {
          continue;
        }
        if (!Array.isArray(annotations)) {
          return false;
        }
        for (const raw of annotations) {
          if (!this.acceptAnnotation(events, raw)) {
            return false;
          }
        }
      }
    }
    return true;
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
    if (!this.collectCompletedOutput(response['output'], events)) {
      return this.failWith(events, 'MalformedStream');
    }
    if (this.searchStarted && this.sourceCount === 0) {
      events.push({
        type: 'search-status',
        status: incomplete ? 'stopped' : 'no-sources',
      });
    }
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

  private appendSearchUnavailable(events: StreamEvent[]): void {
    if ((this.searchRequested || this.searchStarted) && !this.unavailableEmitted) {
      this.unavailableEmitted = true;
      events.push({ type: 'search-status', status: 'unavailable' });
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
    return this.failWith(events, code);
  }

  private failWith(events: StreamEvent[], code: 'MalformedStream'): readonly StreamEvent[] {
    this.appendSearchUnavailable(events);
    events.push({ type: 'error', error: createTransportError(code) });
    this.terminal = true;
    return events;
  }
}
