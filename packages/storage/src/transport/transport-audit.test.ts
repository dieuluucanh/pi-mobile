/// <reference types="node" />
/**
 * Cross-operation transport audit (family-chat step 27).
 *
 * Every operation that exists today — Test, Probe and Send — shares the same
 * endpoint, peer, TLS, origin, redirect, timeout and byte policy. These specs
 * prove the shared enforcement against the real loopback fake provider:
 *
 * - Test streams from the actual fake-provider origin with header names only
 *   recorded (never a credential value) and the canonical origin reported;
 * - Probe reads metadata JSON from a loopback origin and maps the fake
 *   provider's 404 error status honestly;
 * - preflight OPTIONS on the actual origin allows only the app origin;
 * - Test and Probe platform refusals happen before dispatch on Web, Expo and
 *   Node;
 * - Send refuses redirects, downgrades, cross-origin URLs, oversize bodies,
 *   timeouts and cancellation on the three runtimes.
 *
 * List models, attachments and provider web search are owner-gated and not
 * implemented; no test here claims them.
 */

import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  OpenAiCompletionsStreamDecoder,
  classifyEndpoint,
  decodeOpenAiCompletionsHttpStatus,
  type ModelDocument,
  type ProviderCredentials,
  type ProviderDocument,
  type StreamEvent,
  type TransportRequest,
} from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../../tooling/fake-provider/server.mjs';

import { createExpoConnectionDriver, type ExpoFetchLike } from './expo-driver.js';
import { createExpoPeerVerifier } from './expo-peer.js';
import { createNodePeerVerifier } from './node-peer.js';
import { createProtocolBinding, runTransportPipeline } from './pipeline.js';
import type { PeerVerifier } from './peer.js';
import {
  createProviderCheckTransport,
  createProviderMetadataTransport,
  type ProviderCheckBody,
  type ProviderCheckFetch,
} from './provider-check.js';
import { createNodeProviderCheckRuntime } from './node-driver.js';
import type {
  AbortSignalLike,
  ByteChunk,
  ByteStream,
  ByteStreamReader,
  ConnectionDriver,
  TimerPort,
} from './types.js';
import { createWebConnectionDriver, type WebFetchLike } from './web-driver.js';
import { createWebPeerVerifier } from './web-peer.js';

const encoder = new TextEncoder();

interface FakeProvider {
  readonly requests: Array<{
    readonly method: string;
    readonly path: string;
    readonly origin: string | null;
    readonly headerNames: readonly string[];
  }>;
  readonly appOrigin: string;
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}

const startFakeProvider = createFakeProvider as (options?: {
  defaultScenario?: string;
}) => FakeProvider;

const MODEL: ModelDocument = {
  id: 'fake-model',
  provider: 'provider-a',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'declared',
};

function providerFor(baseUrl: string, patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl,
    api: 'openai-completions',
    allowLanHttp: false,
    ...patch,
  };
}

function credentials(secret: string): ProviderCredentials {
  return { headerNames: ['authorization'], headers: { authorization: `Bearer ${secret}` } };
}

function checkRequest(
  provider: ProviderDocument,
  secret: string,
): {
  request: TransportRequest;
  credentials: ProviderCredentials;
} {
  return {
    request: {
      provider,
      model: MODEL,
      messages: [{ role: 'user', content: 'ping' }],
      thinking: { enabled: false },
      maxOutputTokens: 1,
      signal: new AbortController().signal,
      correlationId: 'provider-test',
    },
    credentials: credentials(secret),
  };
}

interface SeenCheckRequest {
  readonly url: string;
  readonly method: string;
  readonly headerNames: readonly string[];
}

/** A real `node:http` streaming fetch adapter for the ProviderCheck port. */
function httpProviderCheckFetch(seen: SeenCheckRequest[]): ProviderCheckFetch {
  return (url, init) =>
    new Promise((resolve, reject) => {
      const target = new URL(url);
      seen.push({ url, method: init.method, headerNames: Object.keys(init.headers).sort() });
      const request = httpRequest(
        target,
        { method: init.method, headers: { ...init.headers } },
        (response) => {
          const iterator = response[Symbol.asyncIterator]();
          let ended = false;
          const body: ProviderCheckBody = {
            getReader: () => ({
              async read() {
                if (ended) {
                  return { done: true };
                }
                const next = await iterator.next();
                if (next.done === true) {
                  ended = true;
                  return { done: true };
                }
                return { done: false, value: next.value as Uint8Array };
              },
              async cancel() {
                if (ended) {
                  return;
                }
                ended = true;
                response.destroy();
              },
            }),
          };
          resolve({ status: response.statusCode ?? 0, body });
        },
      );
      request.on('error', (error) => reject(error));
      init.signal.addEventListener('abort', () => request.destroy(new Error('aborted')), {
        once: true,
      });
      request.end(init.body);
    });
}

function literalNodeVerifier(): PeerVerifier {
  return createNodePeerVerifier({
    resolve: async () => {
      throw new Error('a literal address must not resolve');
    },
    connect: async () => {
      throw new Error('a literal address must not open a second socket');
    },
  });
}

function rawRequest(
  baseUrl: string,
  path: string,
  options: { readonly method?: string; readonly headers?: Record<string, string> } = {},
): Promise<{ status: number; headers: Record<string, string | string[] | undefined> }> {
  return new Promise((resolve, reject) => {
    const request = httpRequest(
      new URL(path, baseUrl),
      { method: options.method ?? 'GET', headers: options.headers ?? {} },
      (response) => {
        response.resume();
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, headers: response.headers }),
        );
      },
    );
    request.on('error', reject);
    request.end();
  });
}

function startMetadataServer(seen: SeenCheckRequest[]): Promise<{
  baseUrl: string;
  close(): Promise<void>;
}> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    seen.push({
      url: request.url ?? '/',
      method: request.method ?? '',
      headerNames: Object.keys(request.headers).sort(),
    });
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ data: [{ id: 'model-1', context_window: 128000 }] }));
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as AddressInfo;
      resolve({
        baseUrl: `http://127.0.0.1:${address.port}`,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

describe('Test and Probe against the actual loopback fake-provider origin', () => {
  it('Test streams with auth headers, canonical origin and no credential in URL or outcome', async () => {
    const fake = startFakeProvider();
    const seen: SeenCheckRequest[] = [];
    try {
      const baseUrl = await fake.listen(0);
      const origin = new URL(baseUrl).origin;
      const runtime = createNodeProviderCheckRuntime({
        verifier: literalNodeVerifier(),
        fetch: httpProviderCheckFetch(seen),
      });
      const secret = 'sk-fake-audit-secret';
      const outcome = await createProviderCheckTransport(runtime).check(
        checkRequest(providerFor(`${baseUrl}/v1`), secret),
      );

      expect(outcome).toMatchObject({
        ok: true,
        status: 200,
        origin,
        terminalError: null,
        cleanEnd: true,
      });
      if (outcome.ok) {
        expect(outcome.sseEvents).toBeGreaterThan(0);
      }
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]).toMatchObject({
        method: 'POST',
        path: '/v1/chat/completions',
      });
      expect(fake.requests[0]?.headerNames).toEqual(
        expect.arrayContaining(['accept', 'authorization', 'content-type']),
      );
      expect(seen[0]).toEqual({
        url: `${baseUrl}/v1/chat/completions`,
        method: 'POST',
        headerNames: ['accept', 'authorization', 'content-type'],
      });
      expect(seen[0]?.url).not.toContain(secret);
      expect(JSON.stringify(outcome)).not.toContain(secret);
      expect(JSON.stringify(fake.requests)).not.toContain(secret);
    } finally {
      await fake.close();
    }
  });

  it('Probe maps the fake provider 404 error status from the actual origin', async () => {
    const fake = startFakeProvider();
    const seen: SeenCheckRequest[] = [];
    try {
      const baseUrl = await fake.listen(0);
      const origin = new URL(baseUrl).origin;
      const runtime = createNodeProviderCheckRuntime({
        verifier: literalNodeVerifier(),
        fetch: httpProviderCheckFetch(seen),
      });
      const secret = 'sk-fake-probe-secret';
      const outcome = await createProviderMetadataTransport(runtime).fetchModels({
        provider: providerFor(`${baseUrl}/scenario-404/v1`),
        credentials: credentials(secret),
        signal: new AbortController().signal,
      });

      expect(outcome).toEqual({ ok: true, status: 404, origin, models: [] });
      expect(fake.requests).toHaveLength(1);
      expect(fake.requests[0]).toMatchObject({ method: 'GET', path: '/scenario-404/v1/models' });
      expect(fake.requests[0]?.headerNames).toEqual(
        expect.arrayContaining(['accept', 'authorization']),
      );
      expect(seen[0]?.url).toBe(`${baseUrl}/scenario-404/v1/models`);
      expect(seen[0]?.url).not.toContain(secret);
      expect(JSON.stringify(outcome)).not.toContain(secret);
    } finally {
      await fake.close();
    }
  });

  it('Probe reads metadata JSON from a loopback origin with the auth header only', async () => {
    const seen: SeenCheckRequest[] = [];
    const server = await startMetadataServer(seen);
    try {
      const runtime = createNodeProviderCheckRuntime({
        verifier: literalNodeVerifier(),
        fetch: httpProviderCheckFetch([]),
      });
      const secret = 'sk-meta-audit-secret';
      const outcome = await createProviderMetadataTransport(runtime).fetchModels({
        provider: providerFor(`${server.baseUrl}/v1`),
        credentials: credentials(secret),
        signal: new AbortController().signal,
      });

      expect(outcome).toEqual({
        ok: true,
        status: 200,
        origin: server.baseUrl,
        models: [{ id: 'model-1', contextWindow: 128000 }],
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({ url: '/v1/models', method: 'GET' });
      expect(seen[0]?.headerNames).toEqual(expect.arrayContaining(['accept', 'authorization']));
      expect(seen[0]?.url).not.toContain(secret);
      expect(JSON.stringify(outcome)).not.toContain(secret);
    } finally {
      await server.close();
    }
  });

  it('preflight OPTIONS on the actual origin grants only the app origin and allowed headers', async () => {
    const fake = startFakeProvider();
    try {
      const baseUrl = await fake.listen(0);
      const preflight = await rawRequest(baseUrl, '/v1/chat/completions', {
        method: 'OPTIONS',
        headers: {
          origin: fake.appOrigin,
          'access-control-request-method': 'POST',
          'access-control-request-headers': 'authorization, content-type',
        },
      });

      expect(preflight.status).toBe(204);
      expect(preflight.headers['access-control-allow-origin']).toBe(fake.appOrigin);
      expect(String(preflight.headers['access-control-allow-methods'])).toContain('POST');
      expect(String(preflight.headers['access-control-allow-headers']).toLowerCase()).toContain(
        'authorization',
      );

      const foreign = await rawRequest(baseUrl, '/v1/chat/completions', {
        method: 'OPTIONS',
        headers: {
          origin: 'http://127.0.0.1:9999',
          'access-control-request-method': 'POST',
        },
      });
      expect(foreign.headers['access-control-allow-origin']).toBeUndefined();
      expect(fake.requests.map((entry) => entry.method)).toEqual(['OPTIONS', 'OPTIONS']);
      expect(fake.requests[0]).toMatchObject({
        method: 'OPTIONS',
        path: '/v1/chat/completions',
        origin: fake.appOrigin,
      });
    } finally {
      await fake.close();
    }
  });
});

/** Minimal caller signal for the Send pipeline proofs. */
class AuditSignal implements AbortSignalLike {
  private abortedFlag = false;
  private readonly listeners = new Set<() => void>();

  get aborted(): boolean {
    return this.abortedFlag;
  }

  addEventListener(type: 'abort', listener: () => void): void {
    if (type === 'abort' && !this.abortedFlag) {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'abort', listener: () => void): void {
    if (type === 'abort') {
      this.listeners.delete(listener);
    }
  }

  abort(): void {
    if (this.abortedFlag) {
      return;
    }
    this.abortedFlag = true;
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const listener of listeners) {
      listener();
    }
  }
}

class AuditTimers implements TimerPort<number> {
  private nextId = 1;
  private readonly pending = new Map<number, () => void>();

  setTimeout(callback: () => void): number {
    const id = this.nextId;
    this.nextId += 1;
    this.pending.set(id, callback);
    return id;
  }

  clearTimeout(handle: number): void {
    this.pending.delete(handle);
  }

  get size(): number {
    return this.pending.size;
  }

  fireAll(): void {
    const callbacks = [...this.pending.values()];
    this.pending.clear();
    for (const callback of callbacks) {
      callback();
    }
  }
}

interface ScriptedBody {
  readonly body: ByteStream;
  readonly reads: number;
  readonly cancels: string[];
}

function scriptedBody(chunks: readonly Uint8Array[], hangAfterChunks = false): ScriptedBody {
  const cancels: string[] = [];
  let index = 0;
  let reads = 0;
  const reader: ByteStreamReader = {
    async read(): Promise<ByteChunk> {
      reads += 1;
      if (index < chunks.length) {
        const value = chunks[index];
        index += 1;
        if (value === undefined) {
          return { done: true };
        }
        return { done: false, value };
      }
      if (hangAfterChunks) {
        return new Promise<ByteChunk>(() => undefined);
      }
      return { done: true };
    },
    async cancel(reason?: unknown): Promise<void> {
      cancels.push(String(reason));
    },
  };
  return {
    body: { getReader: () => reader },
    get reads() {
      return reads;
    },
    cancels,
  };
}

function scriptedFetch(
  status: number,
  body: ScriptedBody | null,
): {
  calls: number;
  init(): readonly {
    url: string;
    redirect: string | undefined;
  }[];
  web: WebFetchLike<AbortSignal>;
  expo: ExpoFetchLike<AbortSignal>;
} {
  let calls = 0;
  const seen: Array<{ url: string; redirect: string | undefined }> = [];
  const make = async (url: string, init: { redirect?: string }) => {
    calls += 1;
    seen.push({ url, redirect: init.redirect });
    return {
      status,
      headers: { get: () => null },
      body: body === null ? null : { getReader: () => body.body.getReader() },
    };
  };
  return {
    get calls() {
      return calls;
    },
    init: () => seen,
    web: make,
    expo: make,
  };
}

const OPENAI_BINDING = createProtocolBinding({
  decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
  createStreamDecoder: () => new OpenAiCompletionsStreamDecoder(),
});

function sendTimeout() {
  return { connectMs: 1000, idleMs: 500, totalMs: 5000 };
}

function sendLimits(maxResponseBytes = 1024) {
  return {
    maxResponseBytes,
    sse: { maxEventBytes: 512, maxBufferedBytes: 1024, maxEvents: 10 },
  };
}

async function runSend(input: {
  readonly provider: ProviderDocument;
  readonly requestUrl: string;
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: TimerPort<number>;
  readonly signal?: AbortSignalLike;
  readonly limits?: ReturnType<typeof sendLimits>;
}): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  await runTransportPipeline(
    {
      provider: input.provider,
      classification: classifyEndpoint(input.provider.baseUrl, {
        allowLanHttp: input.provider.allowLanHttp === true,
      }),
      request: {
        url: input.requestUrl,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
      protocol: OPENAI_BINDING,
      signal: input.signal ?? new AuditSignal(),
      onEvent: (event) => events.push(event),
    },
    {
      driver: input.driver,
      verifier: input.verifier,
      timers: input.timers,
      timeouts: sendTimeout(),
      limits: input.limits ?? sendLimits(),
    },
  );
  return events;
}

function terminalCode(events: readonly StreamEvent[]): string {
  const last = events.at(-1);
  if (last?.type === 'error') {
    return last.error.code;
  }
  if (last?.type === 'stop') {
    return `stop:${last.reason}`;
  }
  return 'none';
}

function literalProvider(url = 'http://127.0.0.1:1234'): ProviderDocument {
  return providerFor(url);
}

describe('Send enforcement matrix across Web, Expo and Node', () => {
  const runtimes = [
    {
      name: 'web',
      verifier: () => createWebPeerVerifier({ secureContext: false }),
      webFlags: { secureContext: false },
      expoFlags: null,
    },
    {
      name: 'expo',
      verifier: () => createExpoPeerVerifier({ cleartextPermitted: true }),
      webFlags: null,
      expoFlags: { cleartextPermitted: true },
    },
    {
      name: 'node',
      verifier: () => literalNodeVerifier(),
      webFlags: null,
      expoFlags: null,
    },
  ] as const;

  it.each(runtimes)(
    '$name refuses a cross-origin request URL before opening a driver',
    async (runtime) => {
      let opens = 0;
      const driver: ConnectionDriver = {
        async open() {
          opens += 1;
          throw new Error('must not open');
        },
      };
      const events = await runSend({
        provider: literalProvider(),
        requestUrl: 'http://127.0.0.1:1234.evil.test/v1/chat/completions',
        driver,
        verifier: runtime.verifier(),
        timers: new AuditTimers(),
      });

      expect(terminalCode(events)).toBe('EndpointDenied');
      expect(opens).toBe(0);
    },
  );

  it.each(runtimes)(
    '$name refuses an HTTPS to HTTP downgrade before opening a driver',
    async (runtime) => {
      let opens = 0;
      const driver: ConnectionDriver = {
        async open() {
          opens += 1;
          throw new Error('must not open');
        },
      };
      const provider = providerFor('https://127.0.0.1:8443/v1');
      const events = await runSend({
        provider,
        requestUrl: 'http://127.0.0.1:8443/v1/chat/completions',
        driver,
        verifier: runtime.verifier(),
        timers: new AuditTimers(),
      });

      expect(terminalCode(events)).toBe('MixedContent');
      expect(opens).toBe(0);
    },
  );

  it('Web and Expo drivers refuse a redirect before reading the response body', async () => {
    for (const runtime of ['web', 'expo'] as const) {
      const body = scriptedBody([encoder.encode('data: [DONE]\n\n')]);
      const fetch = scriptedFetch(307, body);
      const provider = literalProvider();
      const driver =
        runtime === 'web'
          ? createWebConnectionDriver<AbortSignal>({
              fetch: fetch.web,
              createAbortController: () => new AbortController(),
              secureContext: false,
            })
          : createExpoConnectionDriver<AbortSignal>({
              fetch: fetch.expo,
              createAbortController: () => new AbortController(),
              cleartextPermitted: true,
            });
      const verifier =
        runtime === 'web'
          ? createWebPeerVerifier({ secureContext: false })
          : createExpoPeerVerifier({ cleartextPermitted: true });
      const events = await runSend({
        provider,
        requestUrl: `${provider.baseUrl}/v1/chat/completions`,
        driver,
        verifier,
        timers: new AuditTimers(),
      });

      expect(terminalCode(events)).toBe('RedirectRefused');
      expect(fetch.calls).toBe(1);
      expect(fetch.init()[0]?.redirect).toBe('manual');
      expect(body.reads).toBe(0);
      expect(body.cancels).toEqual(['redirect']);
    }
  });

  it('Web and Expo cap oversized bodies and cancel the reader', async () => {
    for (const runtime of ['web', 'expo'] as const) {
      const body = scriptedBody([
        encoder.encode('data: {"choices":[{"delta":{"content":"too much"}}]}\n\n'),
      ]);
      const fetch = scriptedFetch(200, body);
      const provider = literalProvider();
      const driver =
        runtime === 'web'
          ? createWebConnectionDriver<AbortSignal>({
              fetch: fetch.web,
              createAbortController: () => new AbortController(),
              secureContext: false,
            })
          : createExpoConnectionDriver<AbortSignal>({
              fetch: fetch.expo,
              createAbortController: () => new AbortController(),
              cleartextPermitted: true,
            });
      const verifier =
        runtime === 'web'
          ? createWebPeerVerifier({ secureContext: false })
          : createExpoPeerVerifier({ cleartextPermitted: true });
      const events = await runSend({
        provider,
        requestUrl: `${provider.baseUrl}/v1/chat/completions`,
        driver,
        verifier,
        timers: new AuditTimers(),
        limits: sendLimits(8),
      });

      expect(terminalCode(events)).toBe('ResponseTooLarge');
      expect(fetch.calls).toBe(1);
      expect(body.cancels).toEqual(['byte-cap']);
    }
  });

  it('Web and Expo time out a hung body once and cancel the reader', async () => {
    for (const runtime of ['web', 'expo'] as const) {
      const body = scriptedBody([], true);
      const fetch = scriptedFetch(200, body);
      const provider = literalProvider();
      const driver =
        runtime === 'web'
          ? createWebConnectionDriver<AbortSignal>({
              fetch: fetch.web,
              createAbortController: () => new AbortController(),
              secureContext: false,
            })
          : createExpoConnectionDriver<AbortSignal>({
              fetch: fetch.expo,
              createAbortController: () => new AbortController(),
              cleartextPermitted: true,
            });
      const verifier =
        runtime === 'web'
          ? createWebPeerVerifier({ secureContext: false })
          : createExpoPeerVerifier({ cleartextPermitted: true });
      const timers = new AuditTimers();
      const running = runSend({
        provider,
        requestUrl: `${provider.baseUrl}/v1/chat/completions`,
        driver,
        verifier,
        timers,
      });
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve();
      }
      expect(body.reads).toBeGreaterThan(0);
      timers.fireAll();
      const events = await running;

      expect(terminalCode(events)).toBe('Timeout');
      expect(fetch.calls).toBe(1);
      expect(body.cancels).toEqual(['interrupted']);
      expect(timers.size).toBe(0);
    }
  });

  it('Web and Expo map a caller abort mid-stream to one aborted stop and cancel the reader', async () => {
    for (const runtime of ['web', 'expo'] as const) {
      const body = scriptedBody([], true);
      const fetch = scriptedFetch(200, body);
      const provider = literalProvider();
      const driver =
        runtime === 'web'
          ? createWebConnectionDriver<AbortSignal>({
              fetch: fetch.web,
              createAbortController: () => new AbortController(),
              secureContext: false,
            })
          : createExpoConnectionDriver<AbortSignal>({
              fetch: fetch.expo,
              createAbortController: () => new AbortController(),
              cleartextPermitted: true,
            });
      const verifier =
        runtime === 'web'
          ? createWebPeerVerifier({ secureContext: false })
          : createExpoPeerVerifier({ cleartextPermitted: true });
      const signal = new AuditSignal();
      const running = runSend({
        provider,
        requestUrl: `${provider.baseUrl}/v1/chat/completions`,
        driver,
        verifier,
        timers: new AuditTimers(),
        signal,
      });
      for (let index = 0; index < 20; index += 1) {
        await Promise.resolve();
      }
      expect(body.reads).toBeGreaterThan(0);
      signal.abort();
      const events = await running;

      expect(terminalCode(events)).toBe('stop:aborted');
      expect(fetch.calls).toBe(1);
      expect(body.cancels).toEqual(['interrupted']);
    }
  });
});
