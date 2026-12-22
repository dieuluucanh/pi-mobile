/**
 * Confined check transport for the Test and Probe use cases (F2 Step 17).
 *
 * This is the only place the provider check opens a connection. It is a
 * minimal, bounded client:
 *
 * - **Test**: one streaming POST through the selected protocol with the fixed
 *   `ping` prompt and `max_tokens: 1`, a 15 s total deadline, a 64 KiB response
 *   cap, a bounded SSE event count, cancellation through the caller's signal,
 *   and no retry.
 * - **Probe**: one metadata GET (`{base}/models` for the OpenAI protocols,
 *   `/v1/models` for Anthropic with the configured version header), a 5 s
 *   deadline, a 32 KiB cap and at most 200 models. It never sends inference.
 *
 * All host access is injected (`fetch`, timer and abort-controller factory), so
 * the specs run offline against scripted fakes and no real provider is called.
 * Errors are the secret-free transport codes; header values are never logged
 * or returned.
 */

import {
  AnthropicMessagesStreamDecoder,
  OpenAiCompletionsStreamDecoder,
  OpenAiResponsesStreamDecoder,
  SseParser,
  Utf8Decoder,
  buildAnthropicMessagesRequest,
  buildOpenAiCompletionsRequest,
  buildOpenAiResponsesRequest,
  classifyEndpoint,
  createTransportError,
  type ProviderCheckOutcome,
  type ProviderCheckRequest,
  type ProviderCheckTransport,
  type ProviderDocument,
  type ProviderMetadataModel,
  type ProviderMetadataOutcome,
  type ProviderMetadataRequest,
  type ProviderMetadataTransport,
  type ProviderProtocol,
  type SseEvent,
  type StreamEvent,
  type TransportError,
  PROVIDER_PROBE_MAX_MODELS,
} from '@pi-mobile/core';

export type { ProviderCheckTransport, ProviderMetadataTransport } from '@pi-mobile/core';

/** Total deadline for one explicit Test request. */
export const PROVIDER_TEST_DEADLINE_MS = 15_000 as const;
/** Response cap for one Test request. */
export const PROVIDER_TEST_MAX_RESPONSE_BYTES = 64 * 1024;
/** Maximum dispatched SSE events for one Test request. */
export const PROVIDER_TEST_MAX_SSE_EVENTS = 64;

/** Total deadline for one Probe metadata request. */
export const PROVIDER_PROBE_DEADLINE_MS = 5_000;
/** Response cap for one Probe metadata request. */
export const PROVIDER_PROBE_MAX_RESPONSE_BYTES = 32 * 1024;

/**
 * Minimal abort signal shape. Storage's build tsconfig has no DOM library, so
 * the adapter declares only what it reads; the platform object satisfies it.
 */
export interface ProviderCheckAbortSignal {
  readonly aborted: boolean;
  readonly reason?: unknown;
  addEventListener(type: 'abort', listener: () => void, options?: { once?: boolean }): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

export interface ProviderCheckAbortController {
  readonly signal: ProviderCheckAbortSignal;
  abort(reason?: unknown): void;
}

/** Opaque timer handle: a browser returns a number, Node an object. */
export type ProviderCheckTimerHandle = number | object;

/** Injected timer, so tests can advance a deadline without waiting. */
export interface ProviderCheckTimer {
  setTimeout(handler: () => void, timeoutMs: number): ProviderCheckTimerHandle;
  clearTimeout(handle: ProviderCheckTimerHandle): void;
}

export interface ProviderCheckReadResult {
  readonly done: boolean;
  readonly value?: Uint8Array;
}

export interface ProviderCheckReader {
  read(): Promise<ProviderCheckReadResult>;
  cancel(reason?: unknown): Promise<void>;
}

export interface ProviderCheckBody {
  getReader(): ProviderCheckReader;
}

export interface ProviderCheckFetchResponse {
  readonly status: number;
  readonly body: ProviderCheckBody | null;
}

export interface ProviderCheckFetchInit {
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly signal: ProviderCheckAbortSignal;
  /** Redirects are refused rather than followed. */
  readonly redirect: 'error';
}

export type ProviderCheckFetch = (
  url: string,
  init: ProviderCheckFetchInit,
) => Promise<ProviderCheckFetchResponse>;

/** Host pieces the check needs; apps pass the platform implementations. */
export interface ProviderCheckRuntime {
  readonly fetch: ProviderCheckFetch;
  readonly timer: ProviderCheckTimer;
  readonly createAbortController: () => ProviderCheckAbortController;
}

interface BuiltRequest {
  readonly url: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body: string;
}

type BuildResult =
  | { readonly ok: true; readonly value: BuiltRequest }
  | { readonly ok: false; readonly error: TransportError };

function unsupportedProtocol(): BuildResult {
  return { ok: false, error: createTransportError('UnsupportedProtocol') };
}

function buildStreamingRequest(input: ProviderCheckRequest): BuildResult {
  const { request, credentials } = input;
  switch (request.provider.api) {
    case 'openai-completions': {
      const built = buildOpenAiCompletionsRequest(request, credentials);
      return {
        ok: true,
        value: { url: built.url, headers: built.headers, body: JSON.stringify(built.body) },
      };
    }
    case 'openai-responses': {
      const built = buildOpenAiResponsesRequest(request, credentials);
      return {
        ok: true,
        value: { url: built.url, headers: built.headers, body: JSON.stringify(built.body) },
      };
    }
    case 'anthropic-messages': {
      const built = buildAnthropicMessagesRequest(request, credentials);
      return {
        ok: true,
        value: { url: built.url, headers: built.headers, body: JSON.stringify(built.body) },
      };
    }
    default:
      return unsupportedProtocol();
  }
}

interface StreamDecoder {
  push(event: SseEvent): readonly StreamEvent[];
  finish(): readonly StreamEvent[];
}

function createDecoder(protocol: ProviderProtocol): StreamDecoder | null {
  switch (protocol) {
    case 'openai-completions':
      return new OpenAiCompletionsStreamDecoder();
    case 'openai-responses':
      return new OpenAiResponsesStreamDecoder();
    case 'anthropic-messages':
      return new AnthropicMessagesStreamDecoder();
    default:
      return null;
  }
}

/** The canonical origin of a URL string, without path, query or fragment. */
function originOf(url: string): string {
  const schemeEnd = url.indexOf('://');
  if (schemeEnd <= 0) {
    return '';
  }
  const after = url.slice(schemeEnd + 3);
  const pathStart = after.search(/[/?#]/);
  const authority = pathStart === -1 ? after : after.slice(0, pathStart);
  return `${url.slice(0, schemeEnd)}://${authority}`;
}

/**
 * Split a base URL into its raw authority and normalized path segments.
 * Query and fragment are dropped; `..` never climbs above the authority.
 */
function baseParts(
  baseUrl: string,
): { readonly origin: string; readonly segments: string[] } | null {
  const schemeEnd = baseUrl.indexOf('://');
  if (schemeEnd <= 0) {
    return null;
  }
  const scheme = baseUrl.slice(0, schemeEnd);
  const after = baseUrl.slice(schemeEnd + 3);
  const pathStart = after.search(/[/?#]/);
  const authority = pathStart === -1 ? after : after.slice(0, pathStart);
  if (authority.length === 0) {
    return null;
  }
  const rawPath = pathStart === -1 ? '' : (after.slice(pathStart).split(/[?#]/, 1)[0] ?? '');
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
  return { origin: `${scheme}://${authority}`, segments };
}

/** Read one configured string by case-insensitive own key from headers/options. */
function providerConfigString(provider: ProviderDocument, name: string): string | undefined {
  const records: ReadonlyArray<Record<string, unknown> | undefined> = [
    provider.headers,
    provider.options,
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

function metadataRequest(
  input: ProviderMetadataRequest,
): { readonly url: string; readonly headers: Record<string, string> } | null {
  const parts = baseParts(input.provider.baseUrl);
  if (parts === null) {
    return null;
  }
  const anthropic = input.provider.api === 'anthropic-messages';
  const path = anthropic
    ? 'v1/models'
    : [
        ...parts.segments,
        ...(parts.segments[parts.segments.length - 1] === 'models' ? [] : ['models']),
      ].join('/');

  const headers: Record<string, string> = { accept: 'application/json' };
  for (const name of input.credentials.headerNames) {
    const value = input.credentials.headers[name];
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  if (anthropic) {
    const version = providerConfigString(input.provider, 'anthropic-version');
    if (version !== undefined) {
      headers['anthropic-version'] = version;
    }
  }
  return { url: `${parts.origin}/${path}`, headers };
}

type ReadResult =
  | { readonly ok: true; readonly bytes: Uint8Array }
  | { readonly ok: false; readonly error: TransportError };

async function readCapped(
  reader: ProviderCheckReader,
  maxBytes: number,
  signal: ProviderCheckAbortSignal,
  timedOut: () => boolean,
): Promise<ReadResult> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    if (signal.aborted) {
      return {
        ok: false,
        error: createTransportError(timedOut() ? 'Timeout' : 'Aborted'),
      };
    }
    const result = await reader.read();
    if (result.done) {
      break;
    }
    const value = result.value;
    if (value === undefined) {
      continue;
    }
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      return { ok: false, error: createTransportError('ResponseTooLarge') };
    }
    chunks.push(value);
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes };
}

function abortError(signal: ProviderCheckAbortSignal, timedOut: boolean): TransportError {
  if (timedOut) {
    return createTransportError('Timeout');
  }
  if (signal.aborted) {
    return createTransportError('Aborted');
  }
  return createTransportError('Network');
}

interface Deadline {
  readonly signal: ProviderCheckAbortSignal;
  readonly timedOut: () => boolean;
  readonly dispose: () => void;
}

function startDeadline(
  runtime: ProviderCheckRuntime,
  caller: ProviderCheckAbortSignal,
  deadlineMs: number,
): Deadline {
  const controller = runtime.createAbortController();
  let timedOut = false;
  const onAbort = (): void => {
    controller.abort(caller.reason);
  };
  if (caller.aborted) {
    controller.abort(caller.reason);
  } else {
    caller.addEventListener('abort', onAbort, { once: true });
  }
  const handle = runtime.timer.setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, deadlineMs);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    dispose: () => {
      runtime.timer.clearTimeout(handle);
      caller.removeEventListener('abort', onAbort);
    },
  };
}

async function runCheck(
  runtime: ProviderCheckRuntime,
  input: ProviderCheckRequest,
): Promise<ProviderCheckOutcome> {
  const built = buildStreamingRequest(input);
  if (!built.ok) {
    return { ok: false, error: built.error };
  }
  const origin = originOf(built.value.url);
  const deadline = startDeadline(runtime, input.request.signal, PROVIDER_TEST_DEADLINE_MS);
  // Detach the injected fetch from the runtime object: the host `fetch` is a
  // global method and throws an illegal-invocation TypeError when called with
  // the runtime as its receiver.
  const fetchImpl = runtime.fetch;

  try {
    const response = await fetchImpl(built.value.url, {
      method: 'POST',
      headers: built.value.headers,
      body: built.value.body,
      signal: deadline.signal,
      redirect: 'error',
    });

    if (response.status !== 200 || response.body === null) {
      return {
        ok: true,
        status: response.status,
        origin,
        sseEvents: 0,
        terminalError: null,
        cleanEnd: response.status === 200,
      };
    }

    const read = await readCapped(
      response.body.getReader(),
      PROVIDER_TEST_MAX_RESPONSE_BYTES,
      deadline.signal,
      deadline.timedOut,
    );
    if (!read.ok) {
      return { ok: false, error: read.error };
    }

    const parser = new SseParser({
      maxEventBytes: PROVIDER_TEST_MAX_RESPONSE_BYTES,
      maxBufferedBytes: PROVIDER_TEST_MAX_RESPONSE_BYTES,
      maxEvents: PROVIDER_TEST_MAX_SSE_EVENTS,
    });
    const decoder = createDecoder(input.request.provider.api);
    if (decoder === null) {
      return { ok: false, error: createTransportError('UnsupportedProtocol') };
    }

    let sseEvents = 0;
    let terminalError: TransportError | null = null;
    const pushed = parser.push(read.bytes);
    for (const event of pushed.events) {
      sseEvents += 1;
      for (const normalized of decoder.push(event)) {
        if (normalized.type === 'error') {
          terminalError = normalized.error;
        }
      }
    }
    if (pushed.error !== null) {
      return { ok: false, error: pushed.error };
    }
    const finished = parser.finish();
    if (finished.error !== null) {
      return { ok: false, error: finished.error };
    }
    for (const normalized of decoder.finish()) {
      if (normalized.type === 'error') {
        terminalError = normalized.error;
      }
    }

    return {
      ok: true,
      status: response.status,
      origin,
      sseEvents,
      terminalError,
      cleanEnd: !deadline.signal.aborted && !deadline.timedOut(),
    };
  } catch {
    return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
  } finally {
    deadline.dispose();
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function firstPositive(
  record: Record<string, unknown>,
  names: readonly string[],
): number | undefined {
  for (const name of names) {
    const value = positiveInteger(record[name]);
    if (value !== undefined) {
      return value;
    }
  }
  return undefined;
}

function reportedModel(value: unknown): ProviderMetadataModel | null {
  if (!isRecord(value)) {
    return null;
  }
  const id = value['id'];
  if (typeof id !== 'string' || id.length === 0) {
    return null;
  }
  const contextWindow = firstPositive(value, [
    'context_window',
    'context_length',
    'max_context_tokens',
    'max_input_tokens',
  ]);
  const maxOutputTokens = firstPositive(value, ['max_output_tokens', 'max_tokens']);

  const model: { id: string; contextWindow?: number; maxOutputTokens?: number } = { id };
  if (contextWindow !== undefined) {
    model.contextWindow = contextWindow;
  }
  if (maxOutputTokens !== undefined) {
    model.maxOutputTokens = maxOutputTokens;
  }
  return model;
}

async function runMetadata(
  runtime: ProviderCheckRuntime,
  input: ProviderMetadataRequest,
): Promise<ProviderMetadataOutcome> {
  const built = metadataRequest(input);
  if (built === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }
  const classified = classifyEndpoint(input.provider.baseUrl, {
    allowLanHttp: input.provider.allowLanHttp,
  });
  const origin = classified.origin ?? originOf(built.url);
  const deadline = startDeadline(runtime, input.signal, PROVIDER_PROBE_DEADLINE_MS);
  // See runCheck: the injected fetch is called without a receiver.
  const fetchImpl = runtime.fetch;

  try {
    const response = await fetchImpl(built.url, {
      method: 'GET',
      headers: built.headers,
      signal: deadline.signal,
      redirect: 'error',
    });
    if (response.status !== 200 || response.body === null) {
      return { ok: true, status: response.status, origin, models: [] };
    }

    const read = await readCapped(
      response.body.getReader(),
      PROVIDER_PROBE_MAX_RESPONSE_BYTES,
      deadline.signal,
      deadline.timedOut,
    );
    if (!read.ok) {
      return { ok: false, error: read.error };
    }

    const decoder = new Utf8Decoder();
    const first = decoder.push(read.bytes);
    if (!first.ok) {
      return { ok: false, error: createTransportError('MalformedStream') };
    }
    const last = decoder.finish();
    if (!last.ok) {
      return { ok: false, error: createTransportError('MalformedStream') };
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(first.text + last.text);
    } catch {
      return { ok: false, error: createTransportError('MalformedStream') };
    }
    if (!isRecord(parsed) || !Array.isArray(parsed['data'])) {
      return { ok: false, error: createTransportError('MalformedStream') };
    }

    const models: ProviderMetadataModel[] = [];
    for (const entry of parsed['data']) {
      const model = reportedModel(entry);
      if (model !== null) {
        models.push(model);
      }
      if (models.length >= PROVIDER_PROBE_MAX_MODELS) {
        break;
      }
    }

    return { ok: true, status: response.status, origin, models };
  } catch {
    return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
  } finally {
    deadline.dispose();
  }
}

/** The bounded Test transport. */
export function createProviderCheckTransport(
  runtime: ProviderCheckRuntime,
): ProviderCheckTransport {
  return {
    check: (input) => runCheck(runtime, input),
  };
}

/** The bounded Probe metadata transport. */
export function createProviderMetadataTransport(
  runtime: ProviderCheckRuntime,
): ProviderMetadataTransport {
  return {
    fetchModels: (input) => runMetadata(runtime, input),
  };
}
