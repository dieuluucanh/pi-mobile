import { describe, expect, it, vi } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import type { SecretSource } from '../transport/credentials.js';
import { CHAT_REQUEST_MAX_BYTES, prepareChatStream } from './stream.js';

const PROVIDER: ProviderDocument = {
  id: 'provider-a',
  name: 'Provider A',
  baseUrl: 'https://api.openai.com/v1',
  api: 'openai-completions',
  allowLanHttp: false,
  headers: { authorization: 'sref_aaaaaaaaaaaaaaaa' },
};

function model(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 4096,
    maxOutputTokens: 512,
    source: 'user',
    wireId: 'vendor/model',
    ...patch,
  };
}

function signal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  } as unknown as AbortSignal;
}

function input(
  patch: Partial<Parameters<typeof prepareChatStream>[0]> = {},
): Parameters<typeof prepareChatStream>[0] {
  return {
    provider: PROVIDER,
    model: model(),
    messages: [{ role: 'user', content: 'hello' }],
    thinking: { enabled: false },
    maxOutputTokens: 64,
    signal: signal(),
    correlationId: 'corr-1',
    secretSource: { read: async () => new Uint8Array([1, 2, 3]) },
    ...patch,
  };
}

describe('prepareChatStream request validation', () => {
  it('rejects a request over the context budget before reading a secret or network I/O', async () => {
    const read = vi.fn(async () => new Uint8Array([1]));
    const result = await prepareChatStream(
      input({
        messages: [{ role: 'user', content: 'x'.repeat(20_000) }],
        secretSource: { read } satisfies SecretSource,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('RequestTooLarge');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects an output ceiling above the model budget before network I/O', async () => {
    const read = vi.fn(async () => new Uint8Array([1]));
    const result = await prepareChatStream(
      input({
        maxOutputTokens: 513,
        secretSource: { read } satisfies SecretSource,
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('RequestTooLarge');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('rejects an encoded body over the explicit request byte cap before reading a secret', async () => {
    const read = vi.fn(async () => new Uint8Array([1]));
    const hugeModel = model({ contextWindow: 10_000_000, maxOutputTokens: 1024 });
    const result = await prepareChatStream(
      input({
        model: hugeModel,
        maxOutputTokens: 64,
        messages: [{ role: 'user', content: 'x'.repeat(CHAT_REQUEST_MAX_BYTES + 1000) }],
        secretSource: { read } satisfies SecretSource,
      }),
    );
    // Either the token-budget check or the exact byte-cap check refuses it;
    // both happen before the secret read and before any network I/O.
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('RequestTooLarge');
    }
    expect(read).not.toHaveBeenCalled();
  });

  it('keeps exact wire ids and validates the request body fields', async () => {
    const result = await prepareChatStream(input());
    expect(result.ok).toBe(true);
    if (result.ok) {
      const body = JSON.parse(result.plan.body) as Record<string, unknown>;
      expect(body.model).toBe('vendor/model');
      expect(body.max_tokens).toBe(64);
      expect(body.stream).toBe(true);
      expect('reasoning_effort' in body).toBe(false);
    }
  });
});
