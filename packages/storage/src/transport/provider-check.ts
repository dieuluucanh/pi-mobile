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
 *   `/v1/models` for Anthropic with the configured version and documented
 *   direct-browser headers), a 5 s deadline, a 32 KiB cap and at most 200
 *   models. It never sends inference.
 *
 * Test and Probe run through the same shared endpoint/policy gate
 * (`authorizeTransportRequest`), peer verifier (`authorizePeerConnection`) and
 * redirect check (`authorizeTransportResponse`) as Send, before the injected
 * fetch is called. The platform verifier is part of the runtime so literal HTTP
 * peers cannot bypass Web mixed-content or Expo cleartext refusal, and the
 * canonical destination origin always comes from the classifier, never the raw
 * URL or userinfo.
 *
 * All host access is injected (`fetch`, verifier, timer and abort-controller
 * factory), so the specs run offline against scripted fakes and no real
 * provider is called. Errors are the secret-free transport codes; header values
 * are never logged or returned.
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
  normalizeProviderEndpoint,
  type ProviderCheckOutcome,
  type ProviderCheckRequest,
  type ProviderCheckTransport,
  type ProviderDocument,
  type ProviderListedModel,
  type ProviderMetadataModel,
  type ProviderMetadataOutcome,
  type ProviderMetadataRequest,
  type ProviderMetadataTransport,
  type ProviderModelListRequest,
  type ProviderModelListTransportOutcome,
  type ProviderModelListingTransport,
  type ProviderProtocol,
  type SseEvent,
  type StreamEvent,
  type TransportError,
  PROVIDER_LIST_MAX_MODELS,
  PROVIDER_PROBE_MAX_MODELS,
} from '@pi-mobile/core';

import { authorizePeerConnection, type PeerVerifier } from './peer.js';
import { authorizeTransportRequest, authorizeTransportResponse } from './policy.js';

export type {
  ProviderCheckTransport,
  ProviderMetadataTransport,
  ProviderModelListingTransport,
} from '@pi-mobile/core';

/** Total deadline for one explicit Test request. */
export const PROVIDER_TEST_DEADLINE_MS = 15_000 as const;
/** Response cap for one Test request. */
export const PROVIDER_TEST_MAX_RESPONSE_BYTES = 64 * 1024;
/** Maximum dispatched SSE events for one Test request. */
export const PROVIDER_TEST_MAX_SSE_EVENTS = 64;

/** Total deadline for one Probe metadata request. */
export const PROVIDER_PROBE_DEADLINE_MS = 5_000;
/** Response cap for one Probe metadata request or one listing page. */
export const PROVIDER_PROBE_MAX_RESPONSE_BYTES = 32 * 1024;
/** Bounded page count for one explicit List models action (Anthropic paging). */
export const PROVIDER_LIST_MAX_PAGES = 4;
/** Page size requested from protocols that support pagination. */
export const PROVIDER_LIST_PAGE_SIZE = 50;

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
  readonly redirect: 'manual';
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
  /** Platform peer verifier carrying explicit runtime flags. */
  readonly verifier: PeerVerifier;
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
  try {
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
  } catch {
    // An invalid endpoint is refused by the offline classifier before this
    // point; a builder refusal still surfaces as a typed secret-free denial.
    return { ok: false, error: createTransportError('EndpointDenied') };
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

/**
 * Build the metadata URL from the canonical origin and the normalized base
 * path. No raw authority, userinfo, query or fragment participates.
 */
function metadataRequest(
  input: ProviderMetadataRequest,
  origin: string,
  options: { readonly page?: boolean; readonly cursor?: string | null } = {},
): { readonly url: string; readonly headers: Record<string, string> } | null {
  const normalized = normalizeProviderEndpoint(input.provider.baseUrl);
  if (!normalized.ok || !normalized.value.startsWith(origin)) {
    return null;
  }
  const segments = normalized.value
    .slice(origin.length)
    .split('/')
    .filter((segment) => segment.length > 0);
  if (input.provider.api === 'anthropic-messages') {
    if (segments[segments.length - 1] !== 'models') {
      const last = segments[segments.length - 1];
      if (last === 'v1' || segments.includes('v1')) {
        segments.push('models');
      } else {
        segments.push('v1', 'models');
      }
    }
  } else if (segments[segments.length - 1] !== 'models') {
    segments.push('models');
  }
  let path = segments.join('/');
  if (input.provider.api === 'anthropic-messages' && options.page === true) {
    const query = [`limit=${String(PROVIDER_LIST_PAGE_SIZE)}`];
    if (options.cursor !== undefined && options.cursor !== null) {
      query.push(`after_id=${encodeURIComponent(options.cursor)}`);
    }
    path = `${path}?${query.join('&')}`;
  }

  const headers: Record<string, string> = { accept: 'application/json' };
  for (const name of input.credentials.headerNames) {
    const value = input.credentials.headers[name];
    if (value !== undefined) {
      headers[name] = value;
    }
  }
  if (input.provider.api === 'anthropic-messages') {
    for (const name of [
      'anthropic-version',
      'anthropic-dangerous-direct-browser-access',
    ] as const) {
      const value = providerConfigString(input.provider, name);
      if (value !== undefined) {
        headers[name] = value;
      }
    }
  }
  return { url: `${origin}/${path}`, headers };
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

/** A deadline or caller abort won the race. */
class InterruptionError extends Error {
  readonly transportError: TransportError;

  constructor(transportError: TransportError) {
    super(transportError.message);
    this.name = 'InterruptionError';
    this.transportError = transportError;
  }
}

interface Deadline {
  readonly signal: ProviderCheckAbortSignal;
  readonly timedOut: () => boolean;
  readonly interruption: Promise<TransportError>;
  readonly dispose: () => void;
}

function startDeadline(
  runtime: ProviderCheckRuntime,
  caller: ProviderCheckAbortSignal,
  deadlineMs: number,
): Deadline {
  const controller = runtime.createAbortController();
  let timedOut = false;
  let settled = false;
  let settle!: (error: TransportError) => void;
  const interruption = new Promise<TransportError>((resolve) => {
    settle = resolve;
  });
  const interrupt = (error: TransportError): void => {
    if (settled) {
      return;
    }
    settled = true;
    settle(error);
    controller.abort(error);
  };
  const onAbort = (): void => {
    interrupt(createTransportError('Aborted'));
  };
  if (caller.aborted) {
    interrupt(createTransportError('Aborted'));
  } else {
    caller.addEventListener('abort', onAbort, { once: true });
  }
  const handle = runtime.timer.setTimeout(() => {
    timedOut = true;
    interrupt(createTransportError('Timeout'));
  }, deadlineMs);

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    interruption,
    dispose: () => {
      runtime.timer.clearTimeout(handle);
      caller.removeEventListener('abort', onAbort);
    },
  };
}

/** Race one async step against the deadline or caller abort. */
function raceInterruption<T>(work: Promise<T>, deadline: Deadline): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    deadline.interruption.then((error) => {
      if (settled) {
        return;
      }
      settled = true;
      reject(new InterruptionError(error));
    });
    work.then(
      (value) => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(value);
      },
      (error: unknown) => {
        if (settled) {
          return;
        }
        settled = true;
        reject(error);
      },
    );
  });
}

async function cancelBody(body: ProviderCheckBody | null): Promise<void> {
  if (body === null) {
    return;
  }
  try {
    await body.getReader().cancel('refused');
  } catch {
    // Releasing the body is best effort; the typed refusal is already known.
  }
}

/**
 * Refuse redirects and invalid statuses before reading a body byte.
 *
 * A browser manual redirect can arrive as an opaque response with status 0;
 * that is also refused as a redirect rather than guessed at.
 */
function dispatchStatusError(status: number): TransportError | null {
  if (status === 0) {
    return createTransportError('RedirectRefused');
  }
  const redirect = authorizeTransportResponse(status);
  if (redirect !== null) {
    return redirect;
  }
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return createTransportError('Network');
  }
  return null;
}

async function runCheck(
  runtime: ProviderCheckRuntime,
  input: ProviderCheckRequest,
): Promise<ProviderCheckOutcome> {
  const provider = input.request.provider;
  const callerSignal = input.request.signal;
  if (callerSignal.aborted) {
    return { ok: false, error: createTransportError('Aborted') };
  }

  // Shared offline endpoint classification paired with this exact provider
  // record; denied endpoints dispatch nothing.
  const classification = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }

  const built = buildStreamingRequest(input);
  if (!built.ok) {
    return { ok: false, error: built.error };
  }

  // Shared request policy gate: origin pin, consent pairing, no downgrade.
  const policy = authorizeTransportRequest({
    classification,
    requestUrl: built.value.url,
    provider,
  });
  if (!policy.ok) {
    return { ok: false, error: policy.error };
  }
  const origin = policy.origin;

  const deadline = startDeadline(runtime, callerSignal, PROVIDER_TEST_DEADLINE_MS);
  // Detach the injected fetch from the runtime object: the host `fetch` is a
  // global method and throws an illegal-invocation TypeError when called with
  // the runtime as its receiver.
  const fetchImpl = runtime.fetch;

  try {
    const peer = await raceInterruption(
      authorizePeerConnection({
        classification,
        requestUrl: built.value.url,
        verifier: runtime.verifier,
      }),
      deadline,
    );
    if (!peer.ok) {
      return { ok: false, error: peer.error };
    }
    if (deadline.signal.aborted) {
      return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
    }

    const response = await raceInterruption(
      fetchImpl(built.value.url, {
        method: 'POST',
        headers: built.value.headers,
        body: built.value.body,
        signal: deadline.signal,
        redirect: 'manual',
      }),
      deadline,
    );
    const refused = dispatchStatusError(response.status);
    if (refused !== null) {
      await cancelBody(response.body);
      return { ok: false, error: refused };
    }
    if (response.status !== 200 || response.body === null) {
      await cancelBody(response.body);
      return {
        ok: true,
        status: response.status,
        origin,
        sseEvents: 0,
        terminalError: null,
        cleanEnd: response.status === 200,
      };
    }

    const read = await raceInterruption(
      readCapped(
        response.body.getReader(),
        PROVIDER_TEST_MAX_RESPONSE_BYTES,
        deadline.signal,
        deadline.timedOut,
      ),
      deadline,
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
  } catch (error) {
    if (error instanceof InterruptionError) {
      return { ok: false, error: error.transportError };
    }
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

function listingCursor(value: unknown): string | null {
  if (typeof value !== 'string' || value.length === 0 || value.length > 200) {
    return null;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code >= 0x7f) {
      return null;
    }
  }
  return value;
}

function reportedModel(value: unknown): ProviderListedModel | null {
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
  const displayNameValue = value['display_name'] ?? value['name'];
  const displayName =
    typeof displayNameValue === 'string' && displayNameValue.length > 0
      ? displayNameValue
      : undefined;
  const rawInput = value['input'] ?? value['input_modalities'];
  const input = Array.isArray(rawInput)
    ? rawInput.filter(
        (
          entry,
        ): entry is ProviderListedModel['input'] extends readonly (infer T)[] | undefined
          ? T
          : never =>
          entry === 'text' ||
          entry === 'image' ||
          entry === 'audio' ||
          entry === 'video' ||
          entry === 'file',
      )
    : undefined;

  const model: {
    id: string;
    displayName?: string;
    contextWindow?: number;
    maxOutputTokens?: number;
    input?: readonly string[];
  } = { id };
  if (displayName !== undefined) {
    model.displayName = displayName;
  }
  if (contextWindow !== undefined) {
    model.contextWindow = contextWindow;
  }
  if (maxOutputTokens !== undefined) {
    model.maxOutputTokens = maxOutputTokens;
  }
  if (input !== undefined && input.length > 0) {
    model.input = input;
  }
  return model as ProviderListedModel;
}

function metadataModel(value: unknown): ProviderMetadataModel | null {
  const listed = reportedModel(value);
  if (listed === null) {
    return null;
  }
  const model: { id: string; contextWindow?: number; maxOutputTokens?: number } = { id: listed.id };
  if (listed.contextWindow !== undefined) {
    model.contextWindow = listed.contextWindow;
  }
  if (listed.maxOutputTokens !== undefined) {
    model.maxOutputTokens = listed.maxOutputTokens;
  }
  return model;
}

async function runMetadata(
  runtime: ProviderCheckRuntime,
  input: ProviderMetadataRequest,
): Promise<ProviderMetadataOutcome> {
  if (input.signal.aborted) {
    return { ok: false, error: createTransportError('Aborted') };
  }
  const classification = classifyEndpoint(input.provider.baseUrl, {
    allowLanHttp: input.provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }
  const built = metadataRequest(input, classification.origin);
  if (built === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }
  const policy = authorizeTransportRequest({
    classification,
    requestUrl: built.url,
    provider: input.provider,
  });
  if (!policy.ok) {
    return { ok: false, error: policy.error };
  }
  const origin = policy.origin;
  const deadline = startDeadline(runtime, input.signal, PROVIDER_PROBE_DEADLINE_MS);
  // See runCheck: the injected fetch is called without a receiver.
  const fetchImpl = runtime.fetch;

  try {
    const peer = await raceInterruption(
      authorizePeerConnection({
        classification,
        requestUrl: built.url,
        verifier: runtime.verifier,
      }),
      deadline,
    );
    if (!peer.ok) {
      return { ok: false, error: peer.error };
    }
    if (deadline.signal.aborted) {
      return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
    }

    const response = await raceInterruption(
      fetchImpl(built.url, {
        method: 'GET',
        headers: built.headers,
        signal: deadline.signal,
        redirect: 'manual',
      }),
      deadline,
    );
    const refused = dispatchStatusError(response.status);
    if (refused !== null) {
      await cancelBody(response.body);
      return { ok: false, error: refused };
    }
    if (response.status !== 200 || response.body === null) {
      await cancelBody(response.body);
      return { ok: true, status: response.status, origin, models: [] };
    }

    const read = await raceInterruption(
      readCapped(
        response.body.getReader(),
        PROVIDER_PROBE_MAX_RESPONSE_BYTES,
        deadline.signal,
        deadline.timedOut,
      ),
      deadline,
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
      const model = metadataModel(entry);
      if (model !== null) {
        models.push(model);
      }
      if (models.length >= PROVIDER_PROBE_MAX_MODELS) {
        break;
      }
    }

    return { ok: true, status: response.status, origin, models };
  } catch (error) {
    if (error instanceof InterruptionError) {
      return { ok: false, error: error.transportError };
    }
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

/**
 * One explicit bounded List models sequence.
 *
 * Every page rides the same endpoint classification, request policy, peer
 * verification, redirect refusal, 5 s total deadline and 32 KiB response cap
 * as Probe. Paging is used only where the protocol permits it (Anthropic
 * `has_more`/`after_id`), stops at the 200-model bound and never retries.
 */
async function runListing(
  runtime: ProviderCheckRuntime,
  input: ProviderModelListRequest,
): Promise<ProviderModelListTransportOutcome> {
  if (input.signal.aborted) {
    return { ok: false, error: createTransportError('Aborted') };
  }
  const classification = classifyEndpoint(input.provider.baseUrl, {
    allowLanHttp: input.provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }
  const metadataInput: ProviderMetadataRequest = {
    provider: input.provider,
    credentials: input.credentials,
    signal: input.signal,
  };
  const first = metadataRequest(metadataInput, classification.origin, { page: true });
  if (first === null) {
    return { ok: false, error: createTransportError('EndpointDenied') };
  }
  const deadline = startDeadline(runtime, input.signal, PROVIDER_PROBE_DEADLINE_MS);
  const fetchImpl = runtime.fetch;

  const models: ProviderListedModel[] = [];
  let invalidEntries = 0;
  let pages = 0;
  let bytes = 0;
  let truncated = false;
  let cursor: string | null = null;
  const seenCursors = new Set<string>();
  let origin = classification.origin;

  try {
    for (let page = 0; page < PROVIDER_LIST_MAX_PAGES; page += 1) {
      const built = metadataRequest(metadataInput, classification.origin, {
        page: true,
        cursor,
      });
      if (built === null) {
        return { ok: false, error: createTransportError('EndpointDenied') };
      }
      const policy = authorizeTransportRequest({
        classification,
        requestUrl: built.url,
        provider: input.provider,
      });
      if (!policy.ok) {
        return { ok: false, error: policy.error };
      }
      origin = policy.origin;
      const peer = await raceInterruption(
        authorizePeerConnection({
          classification,
          requestUrl: built.url,
          verifier: runtime.verifier,
        }),
        deadline,
      );
      if (!peer.ok) {
        return { ok: false, error: peer.error };
      }
      if (deadline.signal.aborted) {
        return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
      }
      const response = await raceInterruption(
        fetchImpl(built.url, {
          method: 'GET',
          headers: built.headers,
          signal: deadline.signal,
          redirect: 'manual',
        }),
        deadline,
      );
      const refused = dispatchStatusError(response.status);
      if (refused !== null) {
        await cancelBody(response.body);
        return { ok: false, error: refused };
      }
      if (response.status !== 200 || response.body === null) {
        await cancelBody(response.body);
        return {
          ok: true,
          status: response.status,
          origin,
          models: [],
          truncated: false,
          pages,
          bytes,
          invalidEntries,
        };
      }
      const read = await raceInterruption(
        readCapped(
          response.body.getReader(),
          PROVIDER_PROBE_MAX_RESPONSE_BYTES,
          deadline.signal,
          deadline.timedOut,
        ),
        deadline,
      );
      if (!read.ok) {
        return { ok: false, error: read.error };
      }
      pages += 1;
      bytes += read.bytes.byteLength;

      const decoder = new Utf8Decoder();
      const firstBytes = decoder.push(read.bytes);
      if (!firstBytes.ok) {
        return { ok: false, error: createTransportError('MalformedStream') };
      }
      const lastBytes = decoder.finish();
      if (!lastBytes.ok) {
        return { ok: false, error: createTransportError('MalformedStream') };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(firstBytes.text + lastBytes.text);
      } catch {
        return { ok: false, error: createTransportError('MalformedStream') };
      }
      if (!isRecord(parsed) || !Array.isArray(parsed['data'])) {
        return { ok: false, error: createTransportError('MalformedStream') };
      }

      const data = parsed['data'];
      let hasExtra = false;
      for (const entry of data) {
        const model = reportedModel(entry);
        if (model === null) {
          invalidEntries += 1;
          continue;
        }
        if (models.length >= PROVIDER_LIST_MAX_MODELS) {
          hasExtra = true;
          break;
        }
        models.push(model);
      }
      if (hasExtra) {
        truncated = true;
        break;
      }
      const hasMore = input.provider.api === 'anthropic-messages' && parsed['has_more'] === true;
      if (models.length >= PROVIDER_LIST_MAX_MODELS) {
        truncated = hasMore;
        break;
      }
      if (!hasMore) {
        break;
      }
      const nextCursor = listingCursor(parsed['last_id']);
      if (nextCursor === null || seenCursors.has(nextCursor)) {
        truncated = true;
        break;
      }
      if (page + 1 >= PROVIDER_LIST_MAX_PAGES) {
        truncated = true;
        break;
      }
      seenCursors.add(nextCursor);
      cursor = nextCursor;
    }

    return {
      ok: true,
      status: 200,
      origin,
      models,
      truncated,
      pages,
      bytes,
      invalidEntries,
    };
  } catch (error) {
    if (error instanceof InterruptionError) {
      return { ok: false, error: error.transportError };
    }
    return { ok: false, error: abortError(deadline.signal, deadline.timedOut()) };
  } finally {
    deadline.dispose();
  }
}

/** The bounded Probe metadata transport. */
export function createProviderMetadataTransport(
  runtime: ProviderCheckRuntime,
): ProviderMetadataTransport {
  return {
    fetchModels: (input) => runMetadata(runtime, input),
  };
}

/** The explicit bounded List models transport. */
export function createProviderListingTransport(
  runtime: ProviderCheckRuntime,
): ProviderModelListingTransport {
  return {
    listModels: (input) => runListing(runtime, input),
  };
}
