import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument, ResolvedConfig } from '../contracts/index.js';
import { resolveConfig } from '../contracts/config.js';
import { parseSecretRef } from '../security/secret-ref.js';
import type { SecretRef } from '../security/secret-ref.js';
import type { SecretSource } from '../transport/credentials.js';
import { createTransportError } from '../transport/errors.js';
import type { ProviderCheckOutcome, ProviderCheckRequest } from './test.js';
import { testProvider } from './test.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000000';

function secretRef(body = 'a'.repeat(16)): SecretRef {
  const parsed = parseSecretRef(`sref_${body}`);
  if (!parsed.ok) {
    throw new Error('invalid test secret reference');
  }
  return parsed.value;
}

function textBytes(text: string): Uint8Array {
  return Uint8Array.from([...text].map((character) => character.charCodeAt(0)));
}

interface FakeController {
  readonly signal: AbortSignal;
  abort(): void;
}

function fakeController(): FakeController {
  const listeners: Array<() => void> = [];
  let aborted = false;
  const signal: AbortSignal = {
    get aborted() {
      return aborted;
    },
    reason: undefined,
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
    abort() {
      if (aborted) {
        return;
      }
      aborted = true;
      for (const listener of [...listeners]) {
        listener();
      }
    },
  };
}

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    headers: { authorization: secretRef() },
    ...patch,
  };
}

function modelDocument(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...patch,
  };
}

function resolvedConfig(
  provider: ProviderDocument = providerDocument(),
  model: ModelDocument = modelDocument(),
): ResolvedConfig {
  const result = resolveConfig({
    workspace: {
      schemaVersion: 1,
      workspace_id: WORKSPACE_ID,
      name: 'Workspace',
      provider: provider.id,
      model: { provider: provider.id, model: model.id },
    },
    catalog: { schemaVersion: 1, providers: [provider], models: [model] },
  });
  if (!result.ok) {
    throw new Error('invalid test configuration fixture');
  }
  return result.value;
}

function secretSource(bytes = textBytes('fake-key')): SecretSource {
  return {
    read: async () => Uint8Array.from(bytes),
  };
}

interface RecordedTransport {
  readonly requests: ProviderCheckRequest[];
  readonly transport: {
    check(request: ProviderCheckRequest): Promise<ProviderCheckOutcome>;
  };
}

function recordedTransport(outcome: ProviderCheckOutcome): RecordedTransport {
  const requests: ProviderCheckRequest[] = [];
  return {
    requests,
    transport: {
      check: async (request) => {
        requests.push(request);
        return outcome;
      },
    },
  };
}

const successOutcome: ProviderCheckOutcome = {
  ok: true,
  status: 200,
  origin: 'https://api.example.com',
  sseEvents: 1,
  terminalError: null,
  cleanEnd: true,
};

function clock(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index] ?? values[values.length - 1] ?? 0;
    index += 1;
    return value;
  };
}

describe('testProvider', () => {
  it('sends exactly one request and reports status, origin and latency', async () => {
    const recorded = recordedTransport(successOutcome);
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([100, 175]),
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      origin: 'https://api.openai.com',
      latencyMs: 75,
    });
    expect(recorded.requests).toHaveLength(1);
    const request = recorded.requests[0];
    expect(request?.request.messages).toEqual([{ role: 'user', content: 'ping' }]);
    expect(request?.request.maxOutputTokens).toBe(1);
    expect(request?.request.thinking).toEqual({ enabled: false });
  });

  it('accepts a clean stream end without an SSE event', async () => {
    const recorded = recordedTransport({ ...successOutcome, sseEvents: 0 });
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(true);
  });

  it('refuses a 200 response with neither an event nor a clean end', async () => {
    const recorded = recordedTransport({ ...successOutcome, sseEvents: 0, cleanEnd: false });
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('MalformedStream');
    }
  });

  it('maps a non-200 status to HttpStatus without echoing the secret', async () => {
    const recorded = recordedTransport({ ...successOutcome, status: 401 });
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: 'HttpStatus', status: 401 });
    }
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain('fake-key');
    expect(serialized).not.toContain('sref_');
  });

  it('forwards a terminal stream error', async () => {
    const terminal = createTransportError('MalformedStream');
    const recorded = recordedTransport({ ...successOutcome, terminalError: terminal });
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(terminal);
    }
  });

  it('forwards a transport failure', async () => {
    const recorded = recordedTransport({ ok: false, error: createTransportError('Timeout') });
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('Timeout');
    }
  });

  it('sends nothing for a denied endpoint', async () => {
    const recorded = recordedTransport(successOutcome);
    const config = resolvedConfig(
      providerDocument({ baseUrl: 'http://192.168.1.10:1234', allowLanHttp: false }),
    );
    const result = await testProvider({
      config,
      model: modelDocument(),
      secretSource: secretSource(),
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('EndpointDenied');
    }
    expect(recorded.requests).toHaveLength(0);
  });

  it('sends nothing when the secret is missing', async () => {
    const recorded = recordedTransport(successOutcome);
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: { read: async () => Promise.reject(new Error('not found')) },
      transport: recorded.transport,
      signal: fakeController().signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('MissingSecret');
    }
    expect(recorded.requests).toHaveLength(0);
  });

  it('does not retry after an abort', async () => {
    const controller = fakeController();
    const requests: ProviderCheckRequest[] = [];
    const transport = {
      check: async (request: ProviderCheckRequest): Promise<ProviderCheckOutcome> => {
        requests.push(request);
        controller.abort();
        return { ok: false, error: createTransportError('Aborted') };
      },
    };
    const result = await testProvider({
      config: resolvedConfig(),
      model: modelDocument(),
      secretSource: secretSource(),
      transport,
      signal: controller.signal,
      now: clock([0, 1]),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('Aborted');
    }
    expect(requests).toHaveLength(1);
  });
});
