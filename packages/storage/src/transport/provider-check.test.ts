import { describe, expect, it } from 'vitest';

import {
  PROVIDER_PROBE_MAX_MODELS,
  createTransportError,
  type ModelDocument,
  type ProviderCheckRequest,
  type ProviderCredentials,
  type ProviderDocument,
  type TransportRequest,
} from '@pi-mobile/core';

import type { PeerVerifier } from './peer.js';
import { createWebPeerVerifier } from './web-peer.js';
import { createExpoPeerVerifier } from './expo-peer.js';
import { createNodePeerVerifier } from './node-peer.js';
import {
  PROVIDER_PROBE_MAX_RESPONSE_BYTES,
  PROVIDER_TEST_MAX_RESPONSE_BYTES,
  createProviderMetadataTransport,
  createProviderCheckTransport,
  type ProviderCheckAbortController,
  type ProviderCheckAbortSignal,
  type ProviderCheckBody,
  type ProviderCheckFetch,
  type ProviderCheckFetchInit,
  type ProviderCheckFetchResponse,
  type ProviderCheckRuntime,
  type ProviderCheckTimer,
} from './provider-check.js';

function textBytes(text: string): Uint8Array {
  return Uint8Array.from([...text].map((character) => character.charCodeAt(0)));
}

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    ...patch,
  };
}

function modelDocument(): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
  };
}

const credentials: ProviderCredentials = {
  headerNames: ['authorization'],
  headers: { authorization: 'Bearer fake-key' },
};

function transportRequest(patch: Partial<TransportRequest> = {}): TransportRequest {
  return {
    provider: providerDocument(),
    model: modelDocument(),
    messages: [{ role: 'user', content: 'ping' }],
    thinking: { enabled: false },
    maxOutputTokens: 1,
    signal: fakeSignal().signal as unknown as AbortSignal,
    correlationId: 'provider-test',
    ...patch,
  };
}

function checkRequest(patch: Partial<TransportRequest> = {}): ProviderCheckRequest {
  return { request: transportRequest(patch), credentials };
}

interface FakeSignal {
  readonly signal: ProviderCheckAbortSignal;
  abort(reason?: unknown): void;
}

function fakeSignal(): FakeSignal {
  const listeners: Array<() => void> = [];
  let aborted = false;
  let reason: unknown;
  const signal: ProviderCheckAbortSignal = {
    get aborted() {
      return aborted;
    },
    get reason() {
      return reason;
    },
    addEventListener(_type, listener) {
      listeners.push(listener);
    },
    removeEventListener(_type, listener) {
      const index = listeners.indexOf(listener);
      if (index >= 0) {
        listeners.splice(index, 1);
      }
    },
  };
  return {
    signal,
    abort(nextReason) {
      if (aborted) {
        return;
      }
      aborted = true;
      reason = nextReason;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

interface FakeTimer {
  readonly timer: ProviderCheckTimer;
  fireAll(): void;
  pending(): number;
}

function fakeTimer(): FakeTimer {
  const pending = new Map<number, () => void>();
  let nextId = 1;
  return {
    timer: {
      setTimeout(handler) {
        const id = nextId;
        nextId += 1;
        pending.set(id, handler);
        return id;
      },
      clearTimeout(handle) {
        pending.delete(handle as number);
      },
    },
    fireAll() {
      const handlers = [...pending.values()];
      pending.clear();
      for (const handler of handlers) {
        handler();
      }
    },
    pending() {
      return pending.size;
    },
  };
}

function bodyOf(chunks: readonly Uint8Array[]): ProviderCheckBody {
  return {
    getReader: () => {
      let index = 0;
      return {
        read: async () => {
          const chunk = chunks[index];
          index += 1;
          return chunk === undefined ? { done: true } : { done: false, value: chunk };
        },
        cancel: async () => undefined,
      };
    },
  };
}

function response(status: number, chunks: readonly Uint8Array[] = []): ProviderCheckFetchResponse {
  return { status, body: chunks.length === 0 ? null : bodyOf(chunks) };
}

interface Recorder {
  readonly calls: Array<{ url: string; init: ProviderCheckFetchInit }>;
  readonly fetch: ProviderCheckFetch;
}

function recorder(
  handler: (url: string, init: ProviderCheckFetchInit) => Promise<ProviderCheckFetchResponse>,
): Recorder {
  const calls: Array<{ url: string; init: ProviderCheckFetchInit }> = [];
  return {
    calls,
    fetch: async (url, init) => {
      calls.push({ url, init });
      return handler(url, init);
    },
  };
}

function testVerifier(): PeerVerifier {
  return {
    capabilities: () => ['tls', 'connected-address'],
    async verify(request) {
      if (request.kind === 'tls') {
        return { satisfiedBy: 'tls', hostname: request.hostname };
      }
      if (request.kind === 'url-literal') {
        return { satisfiedBy: 'url-literal', address: request.hostname };
      }
      return { satisfiedBy: 'connected-address', hostname: request.hostname, address: '127.0.0.1' };
    },
  };
}

async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

function runtime(
  fetch: ProviderCheckFetch,
  timer = fakeTimer(),
  verifier: PeerVerifier = testVerifier(),
): {
  runtime: ProviderCheckRuntime;
  timer: FakeTimer;
  controllers: ProviderCheckAbortController[];
} {
  const controllers: ProviderCheckAbortController[] = [];
  return {
    timer,
    controllers,
    runtime: {
      fetch,
      timer: timer.timer,
      verifier,
      createAbortController: () => {
        // A controller whose signal is driven by the same fake signal.
        const fake = fakeSignal();
        const controller: ProviderCheckAbortController = {
          signal: fake.signal,
          abort: (reason) => fake.abort(reason),
        };
        controllers.push(controller);
        return controller;
      },
    },
  };
}

const sseOk = textBytes('data: {"choices":[{"delta":{"content":"hi"}}]}\n\ndata: [DONE]\n\n');

describe('provider check transport', () => {
  it('sends exactly one streaming request and decodes a valid SSE event', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime, timer } = runtime(record.fetch);
    const transport = createProviderCheckTransport(checkRuntime);

    const outcome = await transport.check(checkRequest());

    expect(outcome).toMatchObject({
      ok: true,
      status: 200,
      sseEvents: 2,
      terminalError: null,
      cleanEnd: true,
    });
    expect(record.calls).toHaveLength(1);
    expect(record.calls[0]?.init.method).toBe('POST');
    expect(record.calls[0]?.init.redirect).toBe('manual');
    expect(timer.pending()).toBe(0);
  });

  it('calls the injected fetch without a receiver', async () => {
    // The host `fetch` is a global method: calling it as `runtime.fetch(...)`
    // gives it the runtime object as `this` and the browser throws an
    // illegal-invocation TypeError, which the transport would report as a
    // Network failure before any request is sent.
    const receivers: unknown[] = [];
    const detached = function (this: unknown): Promise<ProviderCheckFetchResponse> {
      receivers.push(this);
      return Promise.resolve(response(200, []));
    };
    const { runtime: checkRuntime } = runtime(detached);
    const transport = createProviderCheckTransport(checkRuntime);

    const outcome = await transport.check(checkRequest());

    expect(outcome).toMatchObject({ ok: true, status: 200 });
    expect(receivers).toEqual([undefined]);
  });

  it('accepts a clean end with no SSE event', async () => {
    const record = recorder(async () => response(200, []));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());
    expect(outcome).toMatchObject({ ok: true, sseEvents: 0, cleanEnd: true });
  });

  it('maps 401 and 404 responses to their numeric status', async () => {
    for (const status of [401, 404]) {
      const record = recorder(async () => response(status));
      const { runtime: checkRuntime } = runtime(record.fetch);
      const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());
      expect(outcome).toMatchObject({ ok: true, status, sseEvents: 0 });
      expect(record.calls).toHaveLength(1);
    }
  });

  it('returns a typed Timeout when the deadline fires', async () => {
    const record = recorder(
      async (_url, init) =>
        new Promise<ProviderCheckFetchResponse>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const timer = fakeTimer();
    const { runtime: checkRuntime } = runtime(record.fetch, timer);
    const pending = createProviderCheckTransport(checkRuntime).check(checkRequest());
    await settle();
    expect(record.calls).toHaveLength(1);
    timer.fireAll();
    const outcome = await pending;

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('Timeout');
    }
    expect(record.calls).toHaveLength(1);
    expect(timer.pending()).toBe(0);
  });

  it('returns a typed Aborted when the caller cancels and sends no second request', async () => {
    const caller = fakeSignal();
    const record = recorder(
      async (_url, init) =>
        new Promise<ProviderCheckFetchResponse>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const { runtime: checkRuntime } = runtime(record.fetch);
    const pending = createProviderCheckTransport(checkRuntime).check(
      checkRequest({ signal: caller.signal as unknown as AbortSignal }),
    );
    await settle();
    expect(record.calls).toHaveLength(1);
    caller.abort();
    const outcome = await pending;

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('Aborted');
    }
    expect(record.calls).toHaveLength(1);
  });

  it('refuses an oversized stream', async () => {
    const oversized = new Uint8Array(PROVIDER_TEST_MAX_RESPONSE_BYTES + 1);
    const record = recorder(async () => response(200, [oversized]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());

    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('ResponseTooLarge');
    }
  });

  it('reports a malformed frame as a terminal stream error', async () => {
    const malformed = textBytes('data: not-json\n\n');
    const record = recorder(async () => response(200, [malformed]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());

    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.terminalError?.code).toBe('MalformedStream');
    }
  });

  it('refuses a denied endpoint before dispatch', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({ provider: providerDocument({ baseUrl: 'http://169.254.169.254/latest' }) }),
    );

    expect(outcome).toEqual({ ok: false, error: createTransportError('EndpointDenied') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses LAN HTTP without consent before dispatch', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({ provider: providerDocument({ baseUrl: 'http://192.168.1.10:1234' }) }),
    );

    expect(outcome).toEqual({ ok: false, error: createTransportError('EndpointDenied') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses a redirect with a typed RedirectRefused and never reads the body', async () => {
    const record = recorder(async () => response(307, [sseOk]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());

    expect(outcome).toEqual({ ok: false, error: createTransportError('RedirectRefused') });
    expect(record.calls).toHaveLength(1);
    expect(record.calls[0]?.init.redirect).toBe('manual');
  });

  it('refuses Web mixed content before dispatch for a literal HTTP endpoint', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime } = runtime(
      record.fetch,
      fakeTimer(),
      createWebPeerVerifier({ secureContext: true }),
    );
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({ provider: providerDocument({ baseUrl: 'http://127.0.0.1:1234' }) }),
    );

    expect(outcome).toEqual({ ok: false, error: createTransportError('MixedContent') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses Expo cleartext-blocked literal HTTP before dispatch', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime } = runtime(
      record.fetch,
      fakeTimer(),
      createExpoPeerVerifier({ cleartextPermitted: false }),
    );
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({ provider: providerDocument({ baseUrl: 'http://127.0.0.1:1234' }) }),
    );

    expect(outcome).toEqual({ ok: false, error: createTransportError('PlatformBlocked') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses HTTPS when the Node verifier has no TLS capability', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const noTls: PeerVerifier = {
      capabilities: () => [],
      async verify(): Promise<never> {
        throw new Error('must not be called');
      },
    };
    const { runtime: checkRuntime } = runtime(record.fetch, fakeTimer(), noTls);
    const outcome = await createProviderCheckTransport(checkRuntime).check(checkRequest());

    expect(outcome).toEqual({ ok: false, error: createTransportError('PeerUnverifiable') });
    expect(record.calls).toHaveLength(0);
  });

  it('consults the verifier for a consented LAN literal and keeps the warning origin', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const calls: string[] = [];
    const verifier: PeerVerifier = {
      capabilities: () => ['tls'],
      async verify(request) {
        calls.push(request.kind);
        return { satisfiedBy: 'url-literal', address: request.hostname };
      },
    };
    const { runtime: checkRuntime } = runtime(record.fetch, fakeTimer(), verifier);
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({
        provider: providerDocument({
          baseUrl: 'http://192.168.1.10:1234',
          allowLanHttp: true,
        }),
      }),
    );

    expect(outcome).toMatchObject({ ok: true, status: 200, origin: 'http://192.168.1.10:1234' });
    expect(calls).toEqual(['url-literal']);
    expect(record.calls).toHaveLength(1);
  });

  it('reports the classifier canonical origin and never puts a key in the query string', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderCheckTransport(checkRuntime).check(
      checkRequest({
        provider: providerDocument({
          baseUrl: 'https://API.OpenAI.COM.:443/v1?key=secret-should-drop#fragment',
        }),
      }),
    );

    expect(outcome).toMatchObject({ ok: true, status: 200, origin: 'https://api.openai.com' });
    expect(record.calls[0]?.url).toBe('https://api.openai.com/v1/chat/completions');
    expect(record.calls[0]?.url).not.toContain('secret-should-drop');
    expect(record.calls[0]?.url).not.toContain('?');
    expect(record.calls[0]?.init.headers['authorization']).toBe('Bearer fake-key');
    expect(JSON.stringify(outcome)).not.toContain('fake-key');
  });

  it('times out during the peer check before dispatch', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const verifier: PeerVerifier = {
      capabilities: () => ['tls'],
      verify: () => new Promise<never>(() => undefined),
    };
    const timer = fakeTimer();
    const { runtime: checkRuntime } = runtime(record.fetch, timer, verifier);
    const pending = createProviderCheckTransport(checkRuntime).check(checkRequest());
    await settle();
    timer.fireAll();
    const outcome = await pending;

    expect(outcome).toEqual({ ok: false, error: createTransportError('Timeout') });
    expect(record.calls).toHaveLength(0);
    expect(timer.pending()).toBe(0);
  });

  it('aborts during the peer check before dispatch', async () => {
    const record = recorder(async () => response(200, [sseOk]));
    const verifier: PeerVerifier = {
      capabilities: () => ['tls'],
      verify: () => new Promise<never>(() => undefined),
    };
    const caller = fakeSignal();
    const { runtime: checkRuntime } = runtime(record.fetch, fakeTimer(), verifier);
    const pending = createProviderCheckTransport(checkRuntime).check(
      checkRequest({ signal: caller.signal as unknown as AbortSignal }),
    );
    await settle();
    caller.abort();
    const outcome = await pending;

    expect(outcome).toEqual({ ok: false, error: createTransportError('Aborted') });
    expect(record.calls).toHaveLength(0);
  });
});

describe('provider metadata transport', () => {
  const metadataJson = textBytes(
    JSON.stringify({
      data: [
        { id: 'model-1', context_window: 128000, max_output_tokens: 8192 },
        { id: 'model-2', context_length: 4096 },
        { id: 'model-3' },
      ],
    }),
  );

  it('GETs {base}/models for an OpenAI protocol and derives reported values', async () => {
    const record = recorder(async () => response(200, [metadataJson]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toMatchObject({ ok: true, status: 200 });
    if (outcome.ok) {
      expect(outcome.models).toEqual([
        { id: 'model-1', contextWindow: 128000, maxOutputTokens: 8192 },
        { id: 'model-2', contextWindow: 4096 },
        { id: 'model-3' },
      ]);
    }
    expect(record.calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(record.calls[0]?.init.method).toBe('GET');
    expect(record.calls[0]?.init.body).toBeUndefined();
  });

  it('GETs /v1/models for Anthropic with the configured version header', async () => {
    const record = recorder(async () => response(200, [textBytes('{"data":[]}')]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument({
        api: 'anthropic-messages',
        baseUrl: 'https://api.openai.com',
        headers: { 'anthropic-version': '2023-06-01' },
      }),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(record.calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(record.calls[0]?.init.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('caps the reported model list at 200', async () => {
    const many = {
      data: Array.from({ length: PROVIDER_PROBE_MAX_MODELS + 10 }, (_value, index) => ({
        id: `model-${index}`,
      })),
    };
    const record = recorder(async () => response(200, [textBytes(JSON.stringify(many))]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    expect(outcome.ok).toBe(true);
    if (outcome.ok) {
      expect(outcome.models).toHaveLength(PROVIDER_PROBE_MAX_MODELS);
    }
  });

  it('refuses an oversized metadata response', async () => {
    const oversized = new Uint8Array(PROVIDER_PROBE_MAX_RESPONSE_BYTES + 1);
    const record = recorder(async () => response(200, [oversized]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('ResponseTooLarge');
    }
  });

  it('returns a typed Timeout when the 5 s deadline fires', async () => {
    const record = recorder(
      async (_url, init) =>
        new Promise<ProviderCheckFetchResponse>((_resolve, reject) => {
          init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }),
    );
    const timer = fakeTimer();
    const { runtime: checkRuntime } = runtime(record.fetch, timer);
    const pending = createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    await settle();
    expect(record.calls).toHaveLength(1);
    timer.fireAll();
    const outcome = await pending;
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error.code).toBe('Timeout');
    }
    expect(record.calls).toHaveLength(1);
  });

  it('maps a non-200 metadata status without parsing a body', async () => {
    const record = recorder(async () => response(500));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    expect(outcome).toMatchObject({ ok: true, status: 500, models: [] });
  });

  it('does not send inference fields on the metadata request', async () => {
    const record = recorder(async () => response(200, [textBytes('{"data":[]}')]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    expect(record.calls[0]?.init.method).toBe('GET');
    expect(record.calls[0]?.init.body).toBeUndefined();
  });

  it('refuses a denied metadata endpoint before dispatch', async () => {
    const record = recorder(async () => response(200, [textBytes('{"data":[]}')]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument({ baseUrl: 'http://169.254.169.254/latest' }),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toEqual({ ok: false, error: createTransportError('EndpointDenied') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses a metadata redirect without reading the body', async () => {
    const record = recorder(async () => response(302, [metadataJson]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toEqual({ ok: false, error: createTransportError('RedirectRefused') });
    expect(record.calls).toHaveLength(1);
    expect(record.calls[0]?.init.redirect).toBe('manual');
  });

  it('refuses Web mixed content before dispatch on metadata', async () => {
    const record = recorder(async () => response(200, [metadataJson]));
    const { runtime: checkRuntime } = runtime(
      record.fetch,
      fakeTimer(),
      createWebPeerVerifier({ secureContext: true }),
    );
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument({ baseUrl: 'http://127.0.0.1:1234' }),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toEqual({ ok: false, error: createTransportError('MixedContent') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses Expo cleartext-blocked metadata before dispatch', async () => {
    const record = recorder(async () => response(200, [metadataJson]));
    const { runtime: checkRuntime } = runtime(
      record.fetch,
      fakeTimer(),
      createExpoPeerVerifier({ cleartextPermitted: false }),
    );
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument({ baseUrl: 'http://127.0.0.1:1234' }),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toEqual({ ok: false, error: createTransportError('PlatformBlocked') });
    expect(record.calls).toHaveLength(0);
  });

  it('refuses metadata when the Node verifier has no TLS capability', async () => {
    const record = recorder(async () => response(200, [metadataJson]));
    const noTls: PeerVerifier = {
      capabilities: () => [],
      async verify(): Promise<never> {
        throw new Error('must not be called');
      },
    };
    const { runtime: checkRuntime } = runtime(record.fetch, fakeTimer(), noTls);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toEqual({ ok: false, error: createTransportError('PeerUnverifiable') });
    expect(record.calls).toHaveLength(0);
  });

  it('drops base URL query/fragment, keeps the canonical origin and auth header for metadata', async () => {
    const record = recorder(async () => response(200, [textBytes('{"data":[]}')]));
    const { runtime: checkRuntime } = runtime(record.fetch);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument({
        baseUrl: 'https://API.OpenAI.COM.:443/v1?key=secret-should-drop#fragment',
      }),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });

    expect(outcome).toMatchObject({ ok: true, status: 200, origin: 'https://api.openai.com' });
    expect(record.calls[0]?.url).toBe('https://api.openai.com/v1/models');
    expect(record.calls[0]?.url).not.toContain('secret-should-drop');
    expect(record.calls[0]?.init.headers['authorization']).toBe('Bearer fake-key');
    expect(JSON.stringify(outcome)).not.toContain('fake-key');
  });

  it('uses the Node verifier directly for HTTPS metadata without a TLS bypass', async () => {
    const record = recorder(async () => response(200, [textBytes('{"data":[]}')]));
    const verifier = createNodePeerVerifier({
      resolve: async () => {
        throw new Error('TLS evidence must not resolve a name');
      },
      connect: async () => {
        throw new Error('TLS evidence must not open a socket');
      },
    });
    const { runtime: checkRuntime } = runtime(record.fetch, fakeTimer(), verifier);
    const outcome = await createProviderMetadataTransport(checkRuntime).fetchModels({
      provider: providerDocument(),
      credentials,
      signal: fakeSignal().signal as unknown as AbortSignal,
    });
    expect(outcome).toMatchObject({ ok: true, status: 200 });
    expect(record.calls).toHaveLength(1);
  });
});
