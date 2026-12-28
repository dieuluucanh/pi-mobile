/// <reference types="node" />
/**
 * Transport enforcement suite (F2 Step 23).
 *
 * Every refusal and success case runs through the shared pipeline against the
 * deterministic fake provider in `tooling/fake-provider` (plain HTTP on
 * loopback, no TLS) and asserts the server's request log contains exactly the
 * requests that were allowed to be sent.
 *
 * What is real here:
 *
 * - the fake provider is a real `node:http` server that records every request;
 * - the Node driver is the real driver over `node:http`, and the Web/Expo
 *   drivers are the real drivers with their injected fetch seam (the network
 *   sentinel forbids ambient fetch in tests);
 * - the peer verifiers are the real Node/Web/Expo verifiers;
 * - the pipeline, policy gate, SSE parser and `openai-completions` decoder are
 *   the product implementations.
 *
 * What is deliberately not claimed:
 *
 * - **No real TLS handshake happens anywhere.** The fake provider has no TLS
 *   listener and self-signed certificates are forbidden, so the "HTTPS path"
 *   case uses the Node driver's injectable request factory (the documented test
 *   seam) with a scripted connection. Certificate validation itself is covered
 *   by the platform and remains a named NOT RUN for a live endpoint (H6).
 */

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { networkInterfaces, tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  OpenAiCompletionsStreamDecoder,
  classifyEndpoint,
  decodeOpenAiCompletionsHttpStatus,
  type ProviderDocument,
  type StreamEvent,
  type TransportError,
} from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../../tooling/fake-provider/server.mjs';

import { createExpoConnectionDriver, type ExpoFetchLike } from './expo-driver.js';
import { createExpoPeerVerifier } from './expo-peer.js';
import {
  createNodeConnectionDriver,
  type NodeDriverIncomingMessage,
  type NodeDriverRequest,
  type NodeDriverRequestOptions,
  type NodeRequestFactory,
} from './node-driver.js';
import { createNodePeerVerifier } from './node-peer.js';
import { createProtocolBinding, runTransportPipeline } from './pipeline.js';
import type { PeerVerifier } from './peer.js';
import type { AbortSignalLike, ConnectionDriver, TimerPort } from './types.js';
import { createWebConnectionDriver, type WebFetchLike } from './web-driver.js';
import { createWebPeerVerifier } from './web-peer.js';

const encoder = new TextEncoder();

const OPENAI_BINDING = createProtocolBinding({
  decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
  createStreamDecoder: () => new OpenAiCompletionsStreamDecoder(),
});

/** One request as the fake provider records it: header names, never values. */
interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly origin: string | null;
  readonly headerNames: readonly string[];
}

interface FakeProvider {
  readonly requests: RecordedRequest[];
  listen(port?: number): Promise<string>;
  clearRequests(): void;
  close(): Promise<void>;
}

interface FakeProviderOptions {
  readonly appOrigin?: string;
  readonly defaultScenario?: string;
  readonly slowDelayMs?: number;
  readonly oversizedBytes?: number;
  readonly host?: string;
}

const startFakeProvider = createFakeProvider as (options?: FakeProviderOptions) => FakeProvider;

function providerFor(baseUrl: string, allowLanHttp = false): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl,
    api: 'openai-completions',
    allowLanHttp,
  };
}

function classificationOf(provider: ProviderDocument) {
  return classifyEndpoint(provider.baseUrl, { allowLanHttp: provider.allowLanHttp });
}

/**
 * First non-internal RFC 1918 IPv4 address of this host, or `null`.
 *
 * A private literal is the only endpoint row that can reach a real local
 * server over "LAN" HTTP with consent, and the address is discovered rather
 * than hard-coded so the test is not tied to one machine's interface layout.
 */
function privateIpv4Address(): string | null {
  for (const entries of Object.values(networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) {
        continue;
      }
      const classification = classifyEndpoint(`http://${entry.address}:1`, {
        allowLanHttp: true,
      });
      if (classification.kind === 'privateLiteral' && classification.decision === 'allow') {
        return entry.address;
      }
    }
  }
  return null;
}

const PRIVATE_ADDRESS = privateIpv4Address();

/** Minimal caller-owned signal; the pipeline never constructs a controller. */
class TestSignal implements AbortSignalLike {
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

/** Deterministic timer port: nothing fires until `fireAll`. */
class ManualTimers implements TimerPort<number> {
  private nextHandle = 1;
  private readonly pending = new Map<number, () => void>();

  setTimeout(callback: () => void, _delayMs: number): number {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.pending.set(handle, callback);
    return handle;
  }

  clearTimeout(handle: number): void {
    this.pending.delete(handle);
  }

  get pendingCount(): number {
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

function controller(): { signal: TestSignal; abort(): void } {
  const signal = new TestSignal();
  return { signal, abort: () => signal.abort() };
}

const UNUSED_VERIFIER: PeerVerifier = {
  capabilities: () => ['tls'],
  async verify(): Promise<never> {
    throw new Error('the peer verifier must not be called for this row');
  },
};

/** Allows a literal HTTP row while still proving the verifier was consulted. */
const LITERAL_VERIFIER: PeerVerifier = {
  capabilities: () => ['tls'],
  async verify(request) {
    if (request.kind === 'url-literal') {
      return { satisfiedBy: 'url-literal', address: request.hostname };
    }
    return { satisfiedBy: 'tls', hostname: request.hostname };
  },
};

interface RunOptions {
  readonly provider: ProviderDocument;
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: ManualTimers;
  readonly requestUrl?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly signal?: AbortSignalLike;
  readonly onEvent?: (event: StreamEvent) => void;
  readonly timeouts?: Partial<{
    connectMs: number;
    idleMs: number;
    totalMs: number;
  }>;
  readonly maxResponseBytes?: number;
}

async function runPipeline(options: RunOptions): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  const signal = options.signal ?? new TestSignal();
  await runTransportPipeline(
    {
      provider: options.provider,
      classification: classificationOf(options.provider),
      request: {
        url: options.requestUrl ?? `${options.provider.baseUrl}/v1/chat/completions`,
        method: 'POST',
        headers: options.headers ?? { 'content-type': 'application/json' },
        body: '{}',
      },
      protocol: OPENAI_BINDING,
      signal,
      onEvent: (event) => {
        events.push(event);
        options.onEvent?.(event);
      },
    },
    {
      driver: options.driver,
      verifier: options.verifier,
      timers: options.timers,
      timeouts: {
        connectMs: options.timeouts?.connectMs ?? 2000,
        idleMs: options.timeouts?.idleMs ?? 1000,
        totalMs: options.timeouts?.totalMs ?? 10000,
      },
      limits: {
        maxResponseBytes: options.maxResponseBytes ?? 4096,
        sse: { maxEventBytes: 1024, maxBufferedBytes: 4096, maxEvents: 32 },
      },
    },
  );
  return events;
}

function terminalError(events: readonly StreamEvent[]): TransportError {
  const last = events[events.length - 1];
  if (last === undefined || last.type !== 'error') {
    throw new Error(`expected a terminal error, got ${JSON.stringify(events)}`);
  }
  return last.error;
}

function textDeltas(events: readonly StreamEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'text-delta' ? [event.text] : []));
}

function terminalStopReason(events: readonly StreamEvent[]): string {
  const last = events[events.length - 1];
  if (last === undefined || last.type !== 'stop') {
    throw new Error(`expected a terminal stop, got ${JSON.stringify(events)}`);
  }
  return last.reason;
}

function countingDriver(inner: ConnectionDriver): {
  driver: ConnectionDriver;
  calls: () => number;
} {
  let calls = 0;
  return {
    driver: {
      async open(request, signal) {
        calls += 1;
        return inner.open(request, signal);
      },
    },
    calls: () => calls,
  };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 500; attempt += 1) {
    if (predicate()) {
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  throw new Error('condition was not met in time');
}

/** Scripted `node:http` request/response pair for the HTTPS test seam. */
class ScriptedNodeRequest implements NodeDriverRequest {
  readonly options: NodeDriverRequestOptions;
  private readonly message: NodeDriverIncomingMessage;
  private respond: ((message: NodeDriverIncomingMessage) => void) | null = null;

  constructor(options: NodeDriverRequestOptions, message: NodeDriverIncomingMessage) {
    this.options = options;
    this.message = message;
  }

  onResponse(listener: (message: NodeDriverIncomingMessage) => void): void {
    this.respond = listener;
  }

  onError(): void {
    // The scripted request never errors.
  }

  end(): void {
    queueMicrotask(() => this.respond?.(this.message));
  }

  destroy(): void {
    // Nothing to release.
  }
}

function scriptedMessage(chunks: readonly Uint8Array[]): NodeDriverIncomingMessage {
  return {
    statusCode: 200,
    headers: { 'content-type': 'text/event-stream' },
    socket: { remoteAddress: '127.0.0.1' },
    [Symbol.asyncIterator]() {
      let index = 0;
      return {
        async next() {
          const value = chunks[index];
          if (value === undefined) {
            return { done: true, value: undefined };
          }
          index += 1;
          return { done: false, value };
        },
      };
    },
    destroy() {
      // Nothing to release.
    },
  };
}

describe('transport enforcement against the fake provider', () => {
  it('denied endpoint sends nothing', async () => {
    const provider = await startFakeProvider();
    const { driver, calls } = countingDriver(
      createNodeConnectionDriver({
        resolve: async () => {
          throw new Error('a denied endpoint must not resolve');
        },
      }),
    );
    try {
      await provider.listen(0);
      const timers = new ManualTimers();
      const events = await runPipeline({
        provider: providerFor('http://example.com', false),
        driver,
        verifier: UNUSED_VERIFIER,
        timers,
      });

      expect(terminalError(events).code).toBe('EndpointDenied');
      expect(calls()).toBe(0);
      expect(provider.requests).toHaveLength(0);
      expect(timers.pendingCount).toBe(0);
    } finally {
      await provider.close();
    }
  });

  it('LAN HTTP to a private literal without consent sends nothing and reports lan-http', async () => {
    const provider = await startFakeProvider();
    const address = PRIVATE_ADDRESS ?? '192.168.1.10';
    const { driver, calls } = countingDriver(
      createNodeConnectionDriver({
        resolve: async () => {
          throw new Error('a refused endpoint must not resolve');
        },
      }),
    );
    try {
      const baseUrl = await provider.listen(0);
      const port = new URL(baseUrl).port;
      const record = providerFor(`http://${address}:${port}`, false);
      const classification = classificationOf(record);

      expect(classification.warning).toBe('lan-http');
      expect(classification.lanConsent).toBe('required');
      expect(classification.decision).toBe('deny');

      const timers = new ManualTimers();
      const events = await runPipeline({
        provider: record,
        driver,
        verifier: LITERAL_VERIFIER,
        timers,
      });

      expect(terminalError(events).code).toBe('EndpointDenied');
      expect(calls()).toBe(0);
      expect(provider.requests).toHaveLength(0);
      expect(timers.pendingCount).toBe(0);
    } finally {
      await provider.close();
    }
  });

  it.skipIf(PRIVATE_ADDRESS === null)(
    'LAN HTTP to a private literal with consent is allowed and reaches the server',
    async () => {
      const address = PRIVATE_ADDRESS;
      if (address === null) {
        return;
      }
      const provider = await startFakeProvider({ host: address });
      try {
        const baseUrl = await provider.listen(0);
        const record = providerFor(baseUrl, true);
        const classification = classificationOf(record);
        expect(classification.kind).toBe('privateLiteral');
        expect(classification.decision).toBe('allow');
        expect(classification.requiresPeerVerification).toBe(false);

        const timers = new ManualTimers();
        const events = await runPipeline({
          provider: record,
          driver: createNodeConnectionDriver({
            resolve: async () => {
              throw new Error('a literal address must not resolve');
            },
          }),
          verifier: LITERAL_VERIFIER,
          timers,
        });

        expect(textDeltas(events)).toEqual(['Héllo ', '😀 → done']);
        expect(terminalStopReason(events)).toBe('stop');
        expect(provider.requests).toHaveLength(1);
        expect(provider.requests[0]?.method).toBe('POST');
        expect(provider.requests[0]?.path).toBe('/v1/chat/completions');
        expect(timers.pendingCount).toBe(0);
      } finally {
        await provider.close();
      }
    },
  );

  it('*.local plaintext is refused PeerUnverifiable on Web and Expo and sends nothing', async () => {
    const provider = await startFakeProvider();
    try {
      const baseUrl = await provider.listen(0);
      const port = new URL(baseUrl).port;
      const record = providerFor(`http://printer.local:${port}`, true);
      expect(
        classifyEndpoint(record.baseUrl, { allowLanHttp: true }).requiresPeerVerification,
      ).toBe(true);

      let webFetchCalls = 0;
      const webFetch: WebFetchLike<TestSignal> = async () => {
        webFetchCalls += 1;
        throw new Error('Web must not fetch a *.local plaintext target');
      };
      const webEvents = await runPipeline({
        provider: record,
        driver: createWebConnectionDriver<TestSignal>({
          fetch: webFetch,
          createAbortController: controller,
          secureContext: false,
        }),
        verifier: createWebPeerVerifier({ secureContext: false }),
        timers: new ManualTimers(),
      });

      let expoFetchCalls = 0;
      const expoFetch: ExpoFetchLike<TestSignal> = async () => {
        expoFetchCalls += 1;
        throw new Error('Expo must not fetch a *.local plaintext target');
      };
      const expoEvents = await runPipeline({
        provider: record,
        driver: createExpoConnectionDriver<TestSignal>({
          fetch: expoFetch,
          createAbortController: controller,
          cleartextPermitted: true,
        }),
        verifier: createExpoPeerVerifier({ cleartextPermitted: true }),
        timers: new ManualTimers(),
      });

      expect(terminalError(webEvents).code).toBe('PeerUnverifiable');
      expect(terminalError(expoEvents).code).toBe('PeerUnverifiable');
      expect(webFetchCalls).toBe(0);
      expect(expoFetchCalls).toBe(0);
      expect(provider.requests).toHaveLength(0);
    } finally {
      await provider.close();
    }
  });

  it('succeeds on the HTTPS path (Node driver, scripted request factory; no TLS handshake)', async () => {
    const seen: NodeDriverRequestOptions[] = [];
    const chunks = [
      encoder.encode('data: {"choices":[{"delta":{"content":"secure"}}]}\n\n'),
      encoder.encode('data: [DONE]\n\n'),
    ];
    const request: NodeRequestFactory = (options) => {
      seen.push(options);
      return new ScriptedNodeRequest(options, scriptedMessage(chunks));
    };
    const driver = createNodeConnectionDriver({
      resolve: async () => {
        throw new Error('a literal address must not resolve');
      },
      request,
    });
    const timers = new ManualTimers();
    const events = await runPipeline({
      provider: providerFor('https://127.0.0.1:8443'),
      driver,
      verifier: createNodePeerVerifier({
        resolve: async () => {
          throw new Error('TLS evidence must not resolve a name');
        },
        connect: async () => {
          throw new Error('TLS evidence must not open a second socket');
        },
      }),
      timers,
    });

    expect(seen).toHaveLength(1);
    expect(seen[0]?.url.toString()).toBe('https://127.0.0.1:8443/v1/chat/completions');
    expect(textDeltas(events)).toEqual(['secure']);
    expect(terminalStopReason(events)).toBe('stop');
    expect(timers.pendingCount).toBe(0);
  });

  it('Web refuses mixed content (HTTPS page to HTTP provider) before fetch', async () => {
    const provider = await startFakeProvider();
    try {
      const baseUrl = await provider.listen(0);
      let fetchCalls = 0;
      const fetchImpl: WebFetchLike<TestSignal> = async () => {
        fetchCalls += 1;
        throw new Error('mixed content must not fetch');
      };
      const events = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createWebConnectionDriver<TestSignal>({
          fetch: fetchImpl,
          createAbortController: controller,
          secureContext: true,
        }),
        verifier: createWebPeerVerifier({ secureContext: true }),
        timers: new ManualTimers(),
      });

      expect(terminalError(events).code).toBe('MixedContent');
      expect(fetchCalls).toBe(0);
      expect(provider.requests).toHaveLength(0);
    } finally {
      await provider.close();
    }
  });

  it('refuses same-origin and cross-origin redirects without following them', async () => {
    for (const scenario of ['redirect', 'cross-origin-redirect'] as const) {
      const provider = await startFakeProvider();
      try {
        const baseUrl = await provider.listen(0);
        const events = await runPipeline({
          provider: providerFor(baseUrl, false),
          driver: createNodeConnectionDriver({
            resolve: async () => {
              throw new Error('a literal address must not resolve');
            },
          }),
          verifier: LITERAL_VERIFIER,
          timers: new ManualTimers(),
          requestUrl: `${baseUrl}/v1/chat/completions?scenario=${scenario}`,
        });

        expect(terminalError(events).code).toBe('RedirectRefused');
        // The redirect response was sent once and its target was never opened.
        expect(provider.requests).toHaveLength(1);
        expect(provider.requests[0]?.path).toBe('/v1/chat/completions');
      } finally {
        await provider.close();
      }
    }
  });

  it('refuses an HTTPS to HTTP downgrade before send', async () => {
    const provider = await startFakeProvider();
    const { driver, calls } = countingDriver(
      createNodeConnectionDriver({
        resolve: async () => {
          throw new Error('a downgrade must not resolve');
        },
      }),
    );
    try {
      const baseUrl = await provider.listen(0);
      const port = new URL(baseUrl).port;
      const events = await runPipeline({
        provider: providerFor(`https://127.0.0.1:${port}`, false),
        requestUrl: `http://127.0.0.1:${port}/v1/chat/completions`,
        driver,
        verifier: UNUSED_VERIFIER,
        timers: new ManualTimers(),
      });

      expect(terminalError(events).code).toBe('MixedContent');
      expect(calls()).toBe(0);
      expect(provider.requests).toHaveLength(0);
    } finally {
      await provider.close();
    }
  });

  it('times out with a typed error and no duplicate request', async () => {
    const provider = await startFakeProvider({ slowDelayMs: 200 });
    try {
      const baseUrl = await provider.listen(0);
      const timers = new ManualTimers();
      const running = runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createNodeConnectionDriver({
          resolve: async () => {
            throw new Error('a literal address must not resolve');
          },
        }),
        verifier: LITERAL_VERIFIER,
        timers,
        requestUrl: `${baseUrl}/v1/chat/completions?scenario=slow`,
        timeouts: { connectMs: 5000, idleMs: 5000, totalMs: 5000 },
      });

      await waitFor(() => provider.requests.length === 1);
      timers.fireAll();
      const events = await running;

      expect(terminalError(events).code).toBe('Timeout');
      expect(provider.requests).toHaveLength(1);
      expect(timers.pendingCount).toBe(0);
    } finally {
      await provider.close();
    }
  });

  it('aborts mid-stream once, returning the partial text once', async () => {
    const provider = await startFakeProvider({ slowDelayMs: 50 });
    try {
      const baseUrl = await provider.listen(0);
      const signal = new TestSignal();
      const events = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createNodeConnectionDriver({
          resolve: async () => {
            throw new Error('a literal address must not resolve');
          },
        }),
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
        signal,
        requestUrl: `${baseUrl}/v1/chat/completions?scenario=slow`,
        onEvent: (event) => {
          if (event.type === 'text-delta') {
            signal.abort();
          }
        },
      });

      expect(textDeltas(events)).toEqual(['Héllo ']);
      expect(terminalStopReason(events)).toBe('aborted');
      expect(provider.requests).toHaveLength(1);
    } finally {
      await provider.close();
    }
  });

  it('caps an oversized body with a typed error and no duplicate request', async () => {
    const provider = await startFakeProvider({ oversizedBytes: 64 * 1024 });
    try {
      const baseUrl = await provider.listen(0);
      const events = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createNodeConnectionDriver({
          resolve: async () => {
            throw new Error('a literal address must not resolve');
          },
        }),
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
        requestUrl: `${baseUrl}/v1/chat/completions?scenario=oversized`,
        maxResponseBytes: 512,
      });

      expect(terminalError(events).code).toBe('ResponseTooLarge');
      expect(provider.requests).toHaveLength(1);
    } finally {
      await provider.close();
    }
  });

  it('maps 401 and 404 to HttpStatus without echoing headers', async () => {
    for (const status of [401, 404] as const) {
      const provider = await startFakeProvider();
      try {
        const baseUrl = await provider.listen(0);
        const events = await runPipeline({
          provider: providerFor(baseUrl, false),
          driver: createNodeConnectionDriver({
            resolve: async () => {
              throw new Error('a literal address must not resolve');
            },
          }),
          verifier: LITERAL_VERIFIER,
          timers: new ManualTimers(),
          requestUrl: `${baseUrl}/v1/chat/completions?scenario=${status}`,
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer fake-marker-secret',
          },
        });

        const error = terminalError(events);
        expect(error.code).toBe('HttpStatus');
        if (error.code === 'HttpStatus') {
          expect(error.status).toBe(status);
        }
        expect(provider.requests).toHaveLength(1);
        // The header was sent (name recorded) but its value was never stored,
        // and nothing from the response headers is echoed into the event.
        expect(provider.requests[0]?.headerNames).toContain('authorization');
        const serialized = JSON.stringify(events);
        expect(serialized).not.toContain('fake-marker-secret');
        expect(serialized).not.toContain('authorization');
        expect(serialized).not.toContain('www-authenticate');
      } finally {
        await provider.close();
      }
    }
  });

  it('closes mid-stream with a typed error, one request and no duplicated text', async () => {
    const provider = await startFakeProvider();
    try {
      const baseUrl = await provider.listen(0);
      const events = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createNodeConnectionDriver({
          resolve: async () => {
            throw new Error('a literal address must not resolve');
          },
        }),
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
        requestUrl: `${baseUrl}/v1/chat/completions?scenario=mid-stream-close`,
      });

      // A reset socket may drop the already-written partial frame, so the
      // count is 0 or 1 here; what must hold is that nothing is duplicated.
      const deltas = textDeltas(events);
      expect(deltas.length).toBeLessThanOrEqual(1);
      expect(new Set(deltas).size).toBe(deltas.length);
      expect(terminalError(events).code).toBe('Network');
      expect(provider.requests).toHaveLength(1);
    } finally {
      await provider.close();
    }
  });

  it('returns partial text once before a malformed-stream error', async () => {
    const provider = await startFakeProvider();
    try {
      const baseUrl = await provider.listen(0);
      const events = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createNodeConnectionDriver({
          resolve: async () => {
            throw new Error('a literal address must not resolve');
          },
        }),
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
        requestUrl: `${baseUrl}/v1/chat/completions?scenario=malformed`,
      });

      expect(textDeltas(events)).toEqual(['partial']);
      expect(terminalError(events).code).toBe('MalformedStream');
      expect(provider.requests).toHaveLength(1);
    } finally {
      await provider.close();
    }
  });

  it('records exactly the allowed requests and never a refused one', async () => {
    const provider = await startFakeProvider();
    try {
      const baseUrl = await provider.listen(0);
      const port = new URL(baseUrl).port;
      const nodeDriver = createNodeConnectionDriver({
        resolve: async () => {
          throw new Error('a literal address must not resolve');
        },
      });

      const first = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: nodeDriver,
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
      });
      expect(textDeltas(first)).toEqual(['Héllo ', '😀 → done']);

      const { driver: deniedDriver, calls } = countingDriver(nodeDriver);
      await runPipeline({
        provider: providerFor('http://example.com', false),
        driver: deniedDriver,
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
      });
      expect(calls()).toBe(0);

      let webFetchCalls = 0;
      await runPipeline({
        provider: providerFor(`http://printer.local:${port}`, true),
        driver: createWebConnectionDriver<TestSignal>({
          fetch: async () => {
            webFetchCalls += 1;
            throw new Error('must not fetch');
          },
          createAbortController: controller,
          secureContext: false,
        }),
        verifier: createWebPeerVerifier({ secureContext: false }),
        timers: new ManualTimers(),
      });
      expect(webFetchCalls).toBe(0);

      await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: createWebConnectionDriver<TestSignal>({
          fetch: async () => {
            webFetchCalls += 1;
            throw new Error('mixed content must not fetch');
          },
          createAbortController: controller,
          secureContext: true,
        }),
        verifier: createWebPeerVerifier({ secureContext: true }),
        timers: new ManualTimers(),
      });
      expect(webFetchCalls).toBe(0);

      const second = await runPipeline({
        provider: providerFor(baseUrl, false),
        driver: nodeDriver,
        verifier: LITERAL_VERIFIER,
        timers: new ManualTimers(),
      });
      expect(textDeltas(second)).toEqual(['Héllo ', '😀 → done']);

      expect(provider.requests.map((request) => request.method)).toEqual(['POST', 'POST']);
      expect(provider.requests.map((request) => request.path)).toEqual([
        '/v1/chat/completions',
        '/v1/chat/completions',
      ]);

      // Disposable temp fixture: persist the log, read it back, then remove it.
      const directory = await mkdtemp(join(tmpdir(), 'pi-mobile-enforcement-'));
      try {
        const path = join(directory, 'requests.json');
        await writeFile(path, JSON.stringify(provider.requests), 'utf8');
        const persisted = JSON.parse(await readFile(path, 'utf8')) as RecordedRequest[];
        expect(persisted.map((request) => request.path)).toEqual([
          '/v1/chat/completions',
          '/v1/chat/completions',
        ]);
      } finally {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      await provider.close();
    }
  });
});
