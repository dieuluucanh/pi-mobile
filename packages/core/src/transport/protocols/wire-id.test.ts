import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument, ProviderProtocol } from '../../contracts/index.js';
import type { ProviderCredentials } from '../credentials.js';
import type { TransportRequest } from '../port.js';
import { buildAnthropicMessagesRequest } from './anthropic-messages.js';
import { buildOpenAiCompletionsRequest } from './openai-completions.js';
import { buildOpenAiResponsesRequest } from './openai-responses.js';

function provider(protocol: ProviderProtocol): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://provider.example/v1',
    api: protocol,
    allowLanHttp: false,
  };
}

function model(): ModelDocument {
  return {
    id: 'vendor-model-abc12345',
    wireId: 'vendor/model',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
  };
}

function signal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  };
}

function request(protocol: ProviderProtocol): TransportRequest {
  return {
    provider: provider(protocol),
    model: model(),
    messages: [{ role: 'user', content: 'hello' }],
    thinking: { enabled: false },
    maxOutputTokens: 16,
    signal: signal(),
    correlationId: 'wire-id-test',
  };
}

function credentials(protocol: ProviderProtocol): ProviderCredentials {
  const headers = Object.freeze(
    protocol === 'anthropic-messages'
      ? { 'x-api-key': 'fake-key' }
      : { authorization: 'Bearer fake-key' },
  );
  const result = { headerNames: Object.freeze(Object.keys(headers)) } as ProviderCredentials;
  Object.defineProperty(result, 'headers', {
    value: headers,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(result);
}

describe('wire model id mapping in all three protocol builders', () => {
  it('sends the exact provider wire id instead of the internal id', () => {
    const completions = buildOpenAiCompletionsRequest(
      request('openai-completions'),
      credentials('openai-completions'),
    );
    expect(completions.body.model).toBe('vendor/model');

    const responses = buildOpenAiResponsesRequest(
      request('openai-responses'),
      credentials('openai-responses'),
    );
    expect(responses.body.model).toBe('vendor/model');

    const messages = buildAnthropicMessagesRequest(
      request('anthropic-messages'),
      credentials('anthropic-messages'),
    );
    expect(messages.body.model).toBe('vendor/model');
  });
});
