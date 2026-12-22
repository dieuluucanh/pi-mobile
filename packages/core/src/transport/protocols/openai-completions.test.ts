import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../../contracts/index.js';
import type { ProviderCredentials } from '../credentials.js';
import { isTransportError } from '../errors.js';
import type { StreamEvent } from '../events.js';
import {
  buildOpenAiCompletionsRequest,
  decodeOpenAiCompletionsHttpStatus,
  joinOpenAiCompletionsUrl,
  OpenAiCompletionsStreamDecoder,
} from './openai-completions.js';
import type { TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';

/** An obviously fake secret used only to prove it stays in the header. */
const FAKE_SECRET = 'sk-test-not-a-real-secret';

const PROVIDER: ProviderDocument = {
  id: 'fake-provider',
  name: 'Fake Provider',
  baseUrl: 'https://provider.example',
  api: 'openai-completions',
  allowLanHttp: false,
};

const MODEL: ModelDocument = {
  id: 'fake-model',
  provider: 'fake-provider',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
};

/** A model that declares the thinking levels it supports. */
const THINKING_MODEL: ModelDocument = {
  ...MODEL,
  thinking: { low: '1024', high: '4096' },
};

function fakeSignal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  };
}

function request(overrides: Partial<TransportRequest> = {}): TransportRequest {
  return {
    provider: PROVIDER,
    model: MODEL,
    messages: [{ role: 'user', content: 'hello' }],
    thinking: { enabled: false },
    maxOutputTokens: 100,
    signal: fakeSignal(),
    correlationId: 'correlation-1',
    ...overrides,
  };
}

/**
 * Resolved credentials with non-enumerable header values, matching the
 * production record. A spread therefore cannot carry the secret; the adapter
 * must read it through `headerNames`.
 */
function credentials(
  name = 'authorization',
  value = `Bearer ${FAKE_SECRET}`,
): ProviderCredentials {
  const headers = Object.freeze({ [name]: value });
  const result = { headerNames: Object.freeze([name]) } as ProviderCredentials;
  Object.defineProperty(result, 'headers', {
    value: headers,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(result);
}

function frame(value: unknown): SseEvent {
  return { data: JSON.stringify(value) };
}

function raw(data: string): SseEvent {
  return { data };
}

function errorCode(events: readonly StreamEvent[]): string | undefined {
  const last = events[events.length - 1];
  return last?.type === 'error' ? last.error.code : undefined;
}

describe('joinOpenAiCompletionsUrl', () => {
  it('appends the chat completions path to a bare origin', () => {
    expect(joinOpenAiCompletionsUrl('https://provider.example')).toBe(
      'https://provider.example/chat/completions',
    );
  });

  it('preserves the base path and drops trailing slashes', () => {
    expect(joinOpenAiCompletionsUrl('https://provider.example/v1/')).toBe(
      'https://provider.example/v1/chat/completions',
    );
    expect(joinOpenAiCompletionsUrl('https://provider.example/openai/v1')).toBe(
      'https://provider.example/openai/v1/chat/completions',
    );
  });

  it('keeps the origin and explicit port', () => {
    expect(joinOpenAiCompletionsUrl('http://127.0.0.1:1234/v1')).toBe(
      'http://127.0.0.1:1234/v1/chat/completions',
    );
    expect(joinOpenAiCompletionsUrl('http://[::1]:8080/v1')).toBe(
      'http://[::1]:8080/v1/chat/completions',
    );
  });

  it('drops a base query and fragment', () => {
    expect(joinOpenAiCompletionsUrl('https://provider.example/v1?key=value#fragment')).toBe(
      'https://provider.example/v1/chat/completions',
    );
  });

  it('resolves dot segments without escaping the base path', () => {
    expect(joinOpenAiCompletionsUrl('https://provider.example/v1/../v2')).toBe(
      'https://provider.example/v2/chat/completions',
    );
    expect(joinOpenAiCompletionsUrl('https://provider.example/../../v1')).toBe(
      'https://provider.example/v1/chat/completions',
    );
  });

  it('does not append the path twice when the base already ends with it', () => {
    expect(joinOpenAiCompletionsUrl('https://provider.example/v1/chat/completions')).toBe(
      'https://provider.example/v1/chat/completions',
    );
  });

  it('refuses an invalid base URL as a caller bug', () => {
    expect(() => joinOpenAiCompletionsUrl('not a url')).toThrow(RangeError);
    expect(() => joinOpenAiCompletionsUrl('https://user:pass@provider.example/v1')).toThrow(
      RangeError,
    );
  });
});

describe('buildOpenAiCompletionsRequest', () => {
  it('maps model, system prompt, messages, stream, max tokens and stream options', () => {
    const mapped = buildOpenAiCompletionsRequest(
      request({
        systemPrompt: 'be brief',
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: 'hello' },
        ],
        maxOutputTokens: 321,
      }),
      credentials(),
    );

    expect(mapped.url).toBe('https://provider.example/chat/completions');
    expect(mapped.body).toEqual({
      model: 'fake-model',
      messages: [
        { role: 'system', content: 'be brief' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      stream: true,
      max_tokens: 321,
      stream_options: { include_usage: true },
    });
    expect('reasoning_effort' in mapped.body).toBe(false);
  });

  it('omits the system message when the prompt is absent or empty', () => {
    expect(
      buildOpenAiCompletionsRequest(request(), credentials()).body.messages,
    ).toEqual([{ role: 'user', content: 'hello' }]);
    expect(
      buildOpenAiCompletionsRequest(request({ systemPrompt: '' }), credentials()).body.messages,
    ).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('carries credential headers without spreading them and adds transport headers', () => {
    const mapped = buildOpenAiCompletionsRequest(
      request(),
      credentials('x-api-key', FAKE_SECRET),
    );

    expect(mapped.headers).toEqual({
      'x-api-key': FAKE_SECRET,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    });
    // The credential record itself stays non-enumerable.
    expect(JSON.stringify(credentials())).not.toContain(FAKE_SECRET);
  });

  it('adds reasoning_effort only when thinking is requested and the model declares the level', () => {
    const enabled = buildOpenAiCompletionsRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true, level: 'high' } }),
      credentials(),
    );
    expect(enabled.body.reasoning_effort).toBe('high');

    const undeclared = buildOpenAiCompletionsRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true, level: 'medium' } }),
      credentials(),
    );
    expect('reasoning_effort' in undeclared.body).toBe(false);

    const disabled = buildOpenAiCompletionsRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: false, level: 'high' } }),
      credentials(),
    );
    expect('reasoning_effort' in disabled.body).toBe(false);

    const noLevel = buildOpenAiCompletionsRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true } }),
      credentials(),
    );
    expect('reasoning_effort' in noLevel.body).toBe(false);

    const noMap = buildOpenAiCompletionsRequest(
      request({ thinking: { enabled: true, level: 'high' } }),
      credentials(),
    );
    expect('reasoning_effort' in noMap.body).toBe(false);
  });

  it('refuses a non-positive or non-integer max output budget', () => {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        buildOpenAiCompletionsRequest(request({ maxOutputTokens: value }), credentials()),
      ).toThrow(RangeError);
    }
  });
});

describe('decodeOpenAiCompletionsHttpStatus', () => {
  it('passes 2xx through to the stream decoder', () => {
    expect(decodeOpenAiCompletionsHttpStatus(200)).toBeNull();
    expect(decodeOpenAiCompletionsHttpStatus(204)).toBeNull();
  });

  it('maps a non-2xx status to a typed error carrying only the number', () => {
    for (const status of [401, 404, 500]) {
      const event = decodeOpenAiCompletionsHttpStatus(status);
      expect(event?.type).toBe('error');
      if (event?.type !== 'error' || event.error.code !== 'HttpStatus') {
        throw new Error('expected an HttpStatus error');
      }
      expect(event.error.status).toBe(status);
      expect(isTransportError(event.error)).toBe(true);
      expect(JSON.stringify(event)).not.toContain('Unauthorized');
    }
  });
});

describe('OpenAiCompletionsStreamDecoder', () => {
  it('decodes content and reasoning deltas, finish reason, usage and [DONE]', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();

    expect(decoder.push(frame({ choices: [{ delta: { content: 'Hel' } }] }))).toEqual([
      { type: 'start' },
      { type: 'text-delta', text: 'Hel' },
    ]);
    expect(decoder.push(frame({ choices: [{ delta: { content: 'lo' } }] }))).toEqual([
      { type: 'text-delta', text: 'lo' },
    ]);
    expect(decoder.push(frame({ choices: [{ delta: { reasoning: 'thinking' } }] }))).toEqual([
      { type: 'thinking-delta', thinking: 'thinking' },
    ]);
    expect(decoder.push(frame({ choices: [{ delta: {}, finish_reason: 'stop' }] }))).toEqual([]);
    expect(
      decoder.push(
        frame({
          choices: [],
          usage: {
            prompt_tokens: 10,
            completion_tokens: 5,
            total_tokens: 15,
            prompt_tokens_details: { cached_tokens: 3 },
          },
        }),
      ),
    ).toEqual([
      { type: 'usage', usage: { input: 10, output: 5, cacheRead: 3, totalTokens: 15 } },
    ]);
    expect(decoder.push(raw('[DONE]'))).toEqual([{ type: 'stop', reason: 'stop' }]);

    // Terminal: later frames and finish are ignored.
    expect(decoder.push(frame({ choices: [{ delta: { content: 'x' } }] }))).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('accepts reasoning_content as the reasoning delta alias', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    expect(decoder.push(frame({ choices: [{ delta: { reasoning_content: 'why' } }] }))).toEqual([
      { type: 'start' },
      { type: 'thinking-delta', thinking: 'why' },
    ]);
  });

  it.each([
    ['stop', 'stop'],
    ['length', 'length'],
    ['tool_calls', 'tool-use'],
    ['function_call', 'tool-use'],
    ['content_filter', 'content-filter'],
    ['something_else', 'unknown'],
  ])('maps finish_reason %s to %s', (finishReason, expected) => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    decoder.push(frame({ choices: [{ delta: {}, finish_reason: finishReason }] }));
    expect(decoder.push(raw('[DONE]'))).toEqual([
      { type: 'stop', reason: expected },
    ]);
  });

  it('emits a stop with the recorded reason when the stream ends without [DONE]', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    decoder.push(frame({ choices: [{ delta: { content: 'x' }, finish_reason: 'length' }] }));
    expect(decoder.finish()).toEqual([{ type: 'stop', reason: 'length' }]);
    expect(decoder.finish()).toEqual([]);
  });

  it('emits start then an unknown stop for an empty stream', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    expect(decoder.finish()).toEqual([
      { type: 'start' },
      { type: 'stop', reason: 'unknown' },
    ]);
  });

  it('maps an external abort to a terminal aborted stop and ignores later frames', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    decoder.push(frame({ choices: [{ delta: { content: 'partial' } }] }));
    expect(decoder.abort()).toEqual([{ type: 'stop', reason: 'aborted' }]);
    expect(decoder.push(frame({ choices: [{ delta: { content: 'later' } }] }))).toEqual([]);
    expect(decoder.push(raw('[DONE]'))).toEqual([]);
    expect(decoder.abort()).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('defaults [DONE] to stop when no finish reason was seen', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    expect(decoder.push(raw('[DONE]'))).toEqual([
      { type: 'start' },
      { type: 'stop', reason: 'stop' },
    ]);
  });

  it('maps an in-stream error object to a typed event without carrying its message', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    const events = decoder.push(
      frame({ error: { message: `bad key ${FAKE_SECRET}`, type: 'authentication_error' } }),
    );

    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(errorCode(events)).toBe('Network');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain('authentication_error');
    expect(serialized).not.toContain('bad key');
    expect(decoder.push(raw('[DONE]'))).toEqual([]);
  });

  it('maps an in-stream error with a numeric status to HttpStatus', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    const events = decoder.push(
      frame({ error: { status: 429, message: 'rate limited', type: 'rate_limit' } }),
    );
    const last = events[events.length - 1];
    expect(last?.type).toBe('error');
    if (last?.type !== 'error' || last.error.code !== 'HttpStatus') {
      throw new Error('expected an HttpStatus error');
    }
    expect(last.error.status).toBe(429);
    expect(JSON.stringify(events)).not.toContain('rate limited');
  });

  it.each([
    ['invalid JSON', raw('{not json')],
    ['a non-object frame', frame([1, 2, 3])],
    ['a non-array choices field', frame({ choices: 'nope' })],
    ['a non-object choice', frame({ choices: [42] })],
    ['a non-object delta', frame({ choices: [{ delta: 'nope' }] })],
    ['a non-string content', frame({ choices: [{ delta: { content: 5 } }] })],
    ['a non-string reasoning', frame({ choices: [{ delta: { reasoning: 5 } }] })],
    ['a non-string finish reason', frame({ choices: [{ delta: {}, finish_reason: 5 }] })],
    ['a non-object usage', frame({ choices: [], usage: 'nope' })],
  ])('maps %s to a terminal MalformedStream', (_label, event) => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    const events = decoder.push(event);
    expect(errorCode(events)).toBe('MalformedStream');
    const last = events[events.length - 1];
    expect(last?.type === 'error' && isTransportError(last.error)).toBe(true);
    expect(decoder.push(raw('[DONE]'))).toEqual([]);
  });

  it('drops unknown frame and delta fields from the normalized stream', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    const events = decoder.push(
      frame({
        id: 'chatcmpl-secret-id',
        object: 'chat.completion.chunk',
        created: 1,
        model: 'fake-model',
        system_fingerprint: 'fp_secret',
        choices: [
          {
            index: 0,
            logprobs: { content: [{ token: 'x' }] },
            delta: { content: 'x', provider_metadata: 'secret-metadata' },
          },
        ],
      }),
    );

    expect(events).toEqual([{ type: 'start' }, { type: 'text-delta', text: 'x' }]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('chatcmpl-secret-id');
    expect(serialized).not.toContain('fp_secret');
    expect(serialized).not.toContain('secret-metadata');
    expect(serialized).not.toContain('logprobs');
  });

  it('ignores a null delta and a null finish reason', () => {
    const decoder = new OpenAiCompletionsStreamDecoder();
    expect(decoder.push(frame({ choices: [{ delta: null, finish_reason: null }] }))).toEqual([
      { type: 'start' },
    ]);
  });
});
