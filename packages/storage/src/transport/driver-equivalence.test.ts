/**
 * Driver-equivalence specs (F2 Step 21).
 *
 * The same scripted SSE bytes are pushed through the Node, Web and Expo
 * drivers and then through the one shared pipeline, and the normalized event
 * sequences must be identical. The Node driver talks to a loopback
 * `node:http` server, the Web driver uses the host global `fetch`, and the Expo
 * driver gets an injected `expo/fetch`-shaped fake. No external network is
 * used.
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  OpenAiCompletionsStreamDecoder,
  classifyEndpoint,
  decodeOpenAiCompletionsHttpStatus,
  type ProviderDocument,
  type StreamEvent,
} from '@pi-mobile/core';

import { createExpoConnectionDriver, type ExpoFetchLike } from './expo-driver.js';
import { createNodeConnectionDriver } from './node-driver.js';
import { createProtocolBinding, runTransportPipeline } from './pipeline.js';
import type { PeerVerifier } from './peer.js';
import { type AbortSignalLike, type ConnectionDriver, type TimerPort } from './types.js';
import { createWebConnectionDriver, type WebFetchInit, type WebFetchLike } from './web-driver.js';

const SCRIPT = [
  'data: {"choices":[{"delta":{"content":"Hel"}}]}\n\n',
  'data: {"choices":[{"delta":{"content":"lo"}}]}\n\n',
  'data: [DONE]\n\n',
].join('');

const SCRIPT_BYTES = new TextEncoder().encode(SCRIPT);
const CHUNKS: readonly Uint8Array[] = Array.from(
  { length: Math.ceil(SCRIPT_BYTES.length / 7) },
  (_, index) => SCRIPT_BYTES.slice(index * 7, index * 7 + 7),
);

const EXPECTED_EVENTS: readonly StreamEvent[] = [
  { type: 'start' },
  { type: 'text-delta', text: 'Hel' },
  { type: 'text-delta', text: 'lo' },
  { type: 'stop', reason: 'stop' },
];

function idleSignal(): AbortSignalLike {
  return {
    aborted: false,
    addEventListener(): void {
      // Nothing aborts in these specs.
    },
    removeEventListener(): void {
      // Nothing aborts in these specs.
    },
  };
}

const LITERAL_VERIFIER: PeerVerifier = {
  capabilities: () => ['tls'],
  async verify(request) {
    if (request.kind === 'url-literal') {
      return { satisfiedBy: 'url-literal', address: request.hostname };
    }
    return { satisfiedBy: 'tls', hostname: request.hostname };
  },
};

const TIMERS: TimerPort<ReturnType<typeof setTimeout>> = {
  setTimeout: (callback, delayMs) => setTimeout(callback, delayMs),
  clearTimeout: (handle) => clearTimeout(handle),
};

function providerFor(port: number): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: `http://127.0.0.1:${port}`,
    api: 'openai-completions',
    allowLanHttp: false,
  };
}

async function startServer(): Promise<{ close(): Promise<void>; port: number }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    for (const chunk of CHUNKS) {
      response.write(chunk);
    }
    response.end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function collect(
  driver: ConnectionDriver,
  provider: ProviderDocument,
): Promise<StreamEvent[]> {
  const events: StreamEvent[] = [];
  await runTransportPipeline(
    {
      provider,
      classification: classifyEndpoint(provider.baseUrl, { allowLanHttp: false }),
      request: {
        url: `${provider.baseUrl}/v1/chat/completions`,
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: '{}',
      },
      protocol: createProtocolBinding({
        decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
        createStreamDecoder: () => new OpenAiCompletionsStreamDecoder(),
      }),
      signal: idleSignal(),
      onEvent: (event) => events.push(event),
    },
    {
      driver,
      verifier: LITERAL_VERIFIER,
      timers: TIMERS,
      timeouts: { connectMs: 2000, idleMs: 1000, totalMs: 10000 },
      limits: {
        maxResponseBytes: 4096,
        sse: { maxEventBytes: 1024, maxBufferedBytes: 4096, maxEvents: 20 },
      },
    },
  );
  return events;
}

/** An `expo/fetch`-shaped fake: same scripted bytes, no Expo dependency. */
function scriptedReader() {
  let index = 0;
  return {
    async read() {
      const value = CHUNKS[index];
      if (value === undefined) {
        return { done: true };
      }
      index += 1;
      return { done: false, value };
    },
    async cancel() {
      index = CHUNKS.length;
    },
  };
}

/** A `fetch`-shaped fake; the network sentinel forbids ambient fetch in tests. */
function scriptedWebFetch(): WebFetchLike<AbortSignal> {
  return async () => ({
    status: 200,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null),
    },
    body: { getReader: scriptedReader },
  });
}

function scriptedExpoFetch(): ExpoFetchLike<AbortSignal> {
  return async () => ({
    status: 200,
    headers: {
      get: (name: string) => (name.toLowerCase() === 'content-type' ? 'text/event-stream' : null),
    },
    body: { getReader: scriptedReader },
  });
}

describe('driver equivalence', () => {
  it('pushes the same scripted SSE bytes through all three drivers', async () => {
    const server = await startServer();
    try {
      const provider = providerFor(server.port);
      const nodeDriver = createNodeConnectionDriver({
        resolve: async () => {
          throw new Error('a literal address must not be resolved');
        },
      });
      const webDriver = createWebConnectionDriver<AbortSignal>({
        fetch: scriptedWebFetch(),
        createAbortController: () => new AbortController(),
        secureContext: false,
      });
      const expoDriver = createExpoConnectionDriver<AbortSignal>({
        fetch: scriptedExpoFetch(),
        createAbortController: () => new AbortController(),
        cleartextPermitted: true,
      });

      const node = await collect(nodeDriver, provider);
      const web = await collect(webDriver, provider);
      const expo = await collect(expoDriver, provider);

      expect(node).toEqual(EXPECTED_EVENTS);
      expect(web).toEqual(node);
      expect(expo).toEqual(node);
    } finally {
      await server.close();
    }
  });
});

describe('driver platform refusals', () => {
  it('Web refuses mixed content before send', async () => {
    let calls = 0;
    const fetchImpl: WebFetchLike<AbortSignal> = async () => {
      calls += 1;
      throw new Error('fetch must not be called for mixed content');
    };
    const driver = createWebConnectionDriver<AbortSignal>({
      fetch: fetchImpl,
      createAbortController: () => new AbortController(),
      secureContext: true,
    });

    await expect(
      driver.open(
        { url: 'http://127.0.0.1:8080/v1/models', method: 'GET', headers: {} },
        idleSignal(),
      ),
    ).rejects.toMatchObject({ error: { code: 'MixedContent' } });
    expect(calls).toBe(0);
  });

  it('Web asks fetch not to follow redirects', async () => {
    let init: WebFetchInit<AbortSignal> | undefined;
    const fetchImpl: WebFetchLike<AbortSignal> = async (_url, value) => {
      init = value;
      return { status: 200, headers: { get: () => null }, body: null };
    };
    const driver = createWebConnectionDriver<AbortSignal>({
      fetch: fetchImpl,
      createAbortController: () => new AbortController(),
      secureContext: false,
    });

    const response = await driver.open(
      { url: 'http://127.0.0.1:8080/v1/models', method: 'GET', headers: {} },
      idleSignal(),
    );

    expect(init?.redirect).toBe('manual');
    expect(response.peerEvidence).toEqual({
      satisfiedBy: 'url-literal',
      address: '127.0.0.1',
    });
  });

  it('Expo maps a plaintext OS refusal to PlatformBlocked before send', async () => {
    let calls = 0;
    const fetchImpl: ExpoFetchLike<AbortSignal> = async () => {
      calls += 1;
      throw new Error('the OS refused cleartext');
    };
    const driver = createExpoConnectionDriver<AbortSignal>({
      fetch: fetchImpl,
      cleartextPermitted: false,
    });

    await expect(
      driver.open(
        { url: 'http://127.0.0.1:8080/v1/models', method: 'GET', headers: {} },
        idleSignal(),
      ),
    ).rejects.toMatchObject({ error: { code: 'PlatformBlocked' } });
    expect(calls).toBe(0);
  });

  it('Expo fails StreamingUnsupported when the body cannot stream', async () => {
    const driver = createExpoConnectionDriver<AbortSignal>({
      fetch: async () => ({ status: 200, headers: { get: () => null }, body: null }),
      createAbortController: () => new AbortController(),
      cleartextPermitted: true,
    });

    await expect(
      driver.open(
        { url: 'http://127.0.0.1:8080/v1/models', method: 'GET', headers: {} },
        idleSignal(),
      ),
    ).rejects.toMatchObject({ error: { code: 'StreamingUnsupported' } });
  });
});
