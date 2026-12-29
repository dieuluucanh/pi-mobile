import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../../contracts/index.js';
import type { ProviderCredentials } from '../credentials.js';
import { isTransportError } from '../errors.js';
import type { StreamEvent } from '../events.js';
import type { TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';
import {
  AnthropicMessagesStreamDecoder,
  buildAnthropicMessagesRequest,
  decodeAnthropicMessagesHttpStatus,
  joinAnthropicMessagesUrl,
} from './anthropic-messages.js';

/** An obviously fake secret used only to prove it stays in the header. */
const FAKE_SECRET = 'sk-ant-test-not-a-real-secret';

const PROVIDER: ProviderDocument = {
  id: 'fake-anthropic',
  name: 'Fake Anthropic',
  baseUrl: 'https://api.anthropic.example',
  api: 'anthropic-messages',
  allowLanHttp: false,
};

const MODEL: ModelDocument = {
  id: 'fake-claude',
  provider: 'fake-anthropic',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
};

/** A model that declares the thinking levels it supports, with token budgets. */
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
function credentials(name = 'x-api-key', value = FAKE_SECRET): ProviderCredentials {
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

describe('joinAnthropicMessagesUrl', () => {
  it('appends the messages path to a bare origin', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example')).toBe(
      'https://api.anthropic.example/v1/messages',
    );
  });

  it('preserves a base path and drops trailing slashes', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/anthropic/')).toBe(
      'https://api.anthropic.example/anthropic/v1/messages',
    );
  });

  it('does not duplicate a base path that already ends in v1', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/v1/')).toBe(
      'https://api.anthropic.example/v1/messages',
    );
  });

  it('does not append the path twice when the base already ends with it', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/v1/messages')).toBe(
      'https://api.anthropic.example/v1/messages',
    );
  });

  it('keeps the origin and explicit port', () => {
    expect(joinAnthropicMessagesUrl('http://127.0.0.1:1234')).toBe(
      'http://127.0.0.1:1234/v1/messages',
    );
    expect(joinAnthropicMessagesUrl('http://[::1]:8080/v1')).toBe('http://[::1]:8080/v1/messages');
  });

  it('drops a base query and fragment', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/v1?key=value#fragment')).toBe(
      'https://api.anthropic.example/v1/messages',
    );
  });

  it('resolves dot segments without escaping the base path', () => {
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/v1/../v2')).toBe(
      'https://api.anthropic.example/v2/v1/messages',
    );
    expect(joinAnthropicMessagesUrl('https://api.anthropic.example/../../v1')).toBe(
      'https://api.anthropic.example/v1/messages',
    );
  });

  it('refuses an invalid base URL as a caller bug', () => {
    expect(() => joinAnthropicMessagesUrl('not a url')).toThrow(RangeError);
    expect(() => joinAnthropicMessagesUrl('https://user:pass@api.anthropic.example/v1')).toThrow(
      RangeError,
    );
  });
});

describe('buildAnthropicMessagesRequest', () => {
  it('separates the system prompt from the messages and maps the body', () => {
    const mapped = buildAnthropicMessagesRequest(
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

    expect(mapped.url).toBe('https://api.anthropic.example/v1/messages');
    expect(mapped.body).toEqual({
      model: 'fake-claude',
      max_tokens: 321,
      stream: true,
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      system: 'be brief',
    });
    expect(mapped.body.messages).not.toContainEqual(expect.objectContaining({ role: 'system' }));
    expect('thinking' in mapped.body).toBe(false);
  });

  it('omits the system field when the prompt is absent or empty', () => {
    expect(buildAnthropicMessagesRequest(request(), credentials()).body.system).toBeUndefined();
    expect(
      buildAnthropicMessagesRequest(request({ systemPrompt: '' }), credentials()).body.system,
    ).toBeUndefined();
    expect(
      buildAnthropicMessagesRequest(request({ systemPrompt: '   ' }), credentials()).body.system,
    ).toBe('   ');
  });

  it('maps a tool message to a user turn because Anthropic has no tool role', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({ messages: [{ role: 'tool', content: 'tool result' }] }),
      credentials(),
    );
    expect(mapped.body.messages).toEqual([{ role: 'user', content: 'tool result' }]);
  });

  it('carries credential headers without spreading them and adds transport headers', () => {
    const mapped = buildAnthropicMessagesRequest(request(), credentials());

    expect(mapped.headers).toEqual({
      'x-api-key': FAKE_SECRET,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    });
    // The credential record itself stays non-enumerable.
    expect(JSON.stringify(credentials())).not.toContain(FAKE_SECRET);
  });

  it('does not invent an anthropic-version header when none is configured', () => {
    const mapped = buildAnthropicMessagesRequest(request(), credentials());
    expect('anthropic-version' in mapped.headers).toBe(false);
  });

  it('copies anthropic-version from the provider header when present', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({ provider: { ...PROVIDER, headers: { 'anthropic-version': '2023-06-01' } } }),
      credentials(),
    );
    expect(mapped.headers['anthropic-version']).toBe('2023-06-01');
  });

  it('copies only the reviewed non-secret direct-browser header when configured', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({
        provider: {
          ...PROVIDER,
          headers: {
            'Anthropic-Version': '2023-06-01',
            'Anthropic-Dangerous-Direct-Browser-Access': 'true',
            'x-not-reviewed': 'ignored',
          },
        },
      }),
      credentials(),
    );
    expect(mapped.headers['anthropic-version']).toBe('2023-06-01');
    expect(mapped.headers['anthropic-dangerous-direct-browser-access']).toBe('true');
    expect('x-not-reviewed' in mapped.headers).toBe(false);

    const absent = buildAnthropicMessagesRequest(request(), credentials());
    expect('anthropic-dangerous-direct-browser-access' in absent.headers).toBe(false);
  });

  it('copies anthropic-version from the provider option when present', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({ provider: { ...PROVIDER, options: { 'anthropic-version': '2024-01-01' } } }),
      credentials(),
    );
    expect(mapped.headers['anthropic-version']).toBe('2024-01-01');
  });

  it('prefers the header over the option and matches the name case-insensitively', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({
        provider: {
          ...PROVIDER,
          headers: { 'Anthropic-Version': 'from-header' },
          options: { 'anthropic-version': 'from-option' },
        },
      }),
      credentials(),
    );
    expect(mapped.headers['anthropic-version']).toBe('from-header');
  });

  it('ignores an empty or non-string configured version instead of guessing', () => {
    const empty = buildAnthropicMessagesRequest(
      request({ provider: { ...PROVIDER, headers: { 'anthropic-version': '' } } }),
      credentials(),
    );
    expect('anthropic-version' in empty.headers).toBe(false);

    const numeric = buildAnthropicMessagesRequest(
      request({ provider: { ...PROVIDER, options: { 'anthropic-version': 5 } } }),
      credentials(),
    );
    expect('anthropic-version' in numeric.headers).toBe(false);
  });

  it('adds thinking only when enabled, declared and budgeted below max tokens', () => {
    const enabled = buildAnthropicMessagesRequest(
      request({
        model: THINKING_MODEL,
        thinking: { enabled: true, level: 'high' },
        maxOutputTokens: 5000,
      }),
      credentials(),
    );
    expect(enabled.body.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });

    const tooSmall = buildAnthropicMessagesRequest(
      request({
        model: THINKING_MODEL,
        thinking: { enabled: true, level: 'high' },
        maxOutputTokens: 4096,
      }),
      credentials(),
    );
    expect('thinking' in tooSmall.body).toBe(false);

    const disabled = buildAnthropicMessagesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: false, level: 'high' } }),
      credentials(),
    );
    expect('thinking' in disabled.body).toBe(false);

    const undeclared = buildAnthropicMessagesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true, level: 'medium' } }),
      credentials(),
    );
    expect('thinking' in undeclared.body).toBe(false);

    const noLevel = buildAnthropicMessagesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true } }),
      credentials(),
    );
    expect('thinking' in noLevel.body).toBe(false);

    const noMap = buildAnthropicMessagesRequest(
      request({ thinking: { enabled: true, level: 'high' } }),
      credentials(),
    );
    expect('thinking' in noMap.body).toBe(false);
  });

  it('refuses a non-numeric thinking budget instead of sending it', () => {
    const mapped = buildAnthropicMessagesRequest(
      request({
        model: { ...MODEL, thinking: { high: 'lots' } },
        thinking: { enabled: true, level: 'high' },
        maxOutputTokens: 5000,
      }),
      credentials(),
    );
    expect('thinking' in mapped.body).toBe(false);
  });

  it('refuses a non-positive or non-integer max output budget', () => {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        buildAnthropicMessagesRequest(request({ maxOutputTokens: value }), credentials()),
      ).toThrow(RangeError);
    }
  });
});

describe('decodeAnthropicMessagesHttpStatus', () => {
  it('passes 2xx through to the stream decoder', () => {
    expect(decodeAnthropicMessagesHttpStatus(200)).toBeNull();
    expect(decodeAnthropicMessagesHttpStatus(204)).toBeNull();
  });

  it('maps a non-2xx status to a typed error carrying only the number', () => {
    for (const status of [401, 404, 500]) {
      const event = decodeAnthropicMessagesHttpStatus(status);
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

describe('AnthropicMessagesStreamDecoder', () => {
  it('decodes message_start, block deltas, message_delta usage and message_stop', () => {
    const decoder = new AnthropicMessagesStreamDecoder();

    expect(
      decoder.push(
        frame({
          type: 'message_start',
          message: {
            id: 'msg_secret-id',
            model: 'fake-claude',
            usage: {
              input_tokens: 10,
              cache_read_input_tokens: 3,
              cache_creation_input_tokens: 2,
            },
          },
        }),
      ),
    ).toEqual([
      { type: 'start' },
      { type: 'usage', usage: { input: 10, cacheRead: 3, cacheWrite: 2 } },
    ]);

    expect(
      decoder.push(
        frame({ type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }),
      ),
    ).toEqual([]);
    expect(
      decoder.push(
        frame({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'text_delta', text: 'Hel' },
        }),
      ),
    ).toEqual([{ type: 'text-delta', text: 'Hel' }]);
    expect(
      decoder.push(
        frame({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'lo' } }),
      ),
    ).toEqual([{ type: 'text-delta', text: 'lo' }]);
    expect(decoder.push(frame({ type: 'content_block_stop', index: 0 }))).toEqual([]);

    expect(
      decoder.push(
        frame({
          type: 'content_block_start',
          index: 1,
          content_block: { type: 'thinking', thinking: 'why' },
        }),
      ),
    ).toEqual([{ type: 'thinking-delta', thinking: 'why' }]);
    expect(
      decoder.push(
        frame({
          type: 'content_block_delta',
          index: 1,
          delta: { type: 'thinking_delta', thinking: ' more' },
        }),
      ),
    ).toEqual([{ type: 'thinking-delta', thinking: ' more' }]);

    expect(
      decoder.push(
        frame({
          type: 'message_delta',
          delta: { stop_reason: 'end_turn', stop_sequence: null },
          usage: { output_tokens: 5 },
        }),
      ),
    ).toEqual([{ type: 'usage', usage: { output: 5 } }]);

    expect(decoder.push(frame({ type: 'message_stop' }))).toEqual([
      { type: 'stop', reason: 'stop' },
    ]);

    // Terminal: later frames and finish are ignored.
    expect(
      decoder.push(
        frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'x' } }),
      ),
    ).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('ignores ping and content_block_stop before any message_start', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    expect(decoder.push(frame({ type: 'ping' }))).toEqual([]);
    expect(decoder.push(frame({ type: 'content_block_stop', index: 0 }))).toEqual([]);
    expect(decoder.push(frame({ type: 'future_event', payload: 'secret' }))).toEqual([]);
  });

  it('ignores tool-use blocks and signature/tool-input deltas', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    decoder.push(frame({ type: 'message_start', message: {} }));
    expect(
      decoder.push(
        frame({
          type: 'content_block_start',
          index: 0,
          content_block: { type: 'tool_use', id: 'tool_secret', name: 'lookup', input: {} },
        }),
      ),
    ).toEqual([]);
    expect(
      decoder.push(
        frame({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'input_json_delta', partial_json: '{"q":' },
        }),
      ),
    ).toEqual([]);
    expect(
      decoder.push(
        frame({
          type: 'content_block_delta',
          index: 0,
          delta: { type: 'signature_delta', signature: 'sig_secret' },
        }),
      ),
    ).toEqual([]);
  });

  it.each([
    ['end_turn', 'stop'],
    ['stop_sequence', 'stop'],
    ['max_tokens', 'length'],
    ['tool_use', 'tool-use'],
    ['refusal', 'content-filter'],
    ['pause_turn', 'unknown'],
    ['something_else', 'unknown'],
  ])('maps stop_reason %s to %s', (stopReason, expected) => {
    const decoder = new AnthropicMessagesStreamDecoder();
    decoder.push(frame({ type: 'message_delta', delta: { stop_reason: stopReason } }));
    expect(decoder.push(frame({ type: 'message_stop' }))).toEqual([
      { type: 'stop', reason: expected },
    ]);
  });

  it('emits a stop with the recorded reason when the stream ends without message_stop', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    decoder.push(
      frame({
        type: 'message_delta',
        delta: { stop_reason: 'max_tokens' },
        usage: { output_tokens: 2 },
      }),
    );
    expect(decoder.finish()).toEqual([{ type: 'stop', reason: 'length' }]);
    expect(decoder.finish()).toEqual([]);
  });

  it('emits start then an unknown stop for an empty stream', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    expect(decoder.finish()).toEqual([{ type: 'start' }, { type: 'stop', reason: 'unknown' }]);
  });

  it('maps an error event to a typed event without carrying its type, message or secret', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'error',
        error: {
          type: 'authentication_error',
          message: `bad key ${FAKE_SECRET}`,
        },
      }),
    );

    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(errorCode(events)).toBe('Network');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain('authentication_error');
    expect(serialized).not.toContain('bad key');
    expect(decoder.push(frame({ type: 'message_stop' }))).toEqual([]);
  });

  it('maps an error event with a numeric status to HttpStatus', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'error',
        error: { type: 'rate_limit_error', status: 429, message: 'slow down' },
      }),
    );
    const last = events[events.length - 1];
    expect(last?.type).toBe('error');
    if (last?.type !== 'error' || last.error.code !== 'HttpStatus') {
      throw new Error('expected an HttpStatus error');
    }
    expect(last.error.status).toBe(429);
    expect(JSON.stringify(events)).not.toContain('slow down');
  });

  it('maps an external abort to a terminal aborted stop', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    decoder.push(frame({ type: 'message_start', message: {} }));
    decoder.push(
      frame({ type: 'content_block_delta', delta: { type: 'text_delta', text: 'partial' } }),
    );

    expect(decoder.abort()).toEqual([{ type: 'stop', reason: 'aborted' }]);
    expect(decoder.push(frame({ type: 'message_stop' }))).toEqual([]);
    expect(decoder.abort()).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('aborting a fresh stream still emits start then aborted', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    expect(decoder.abort()).toEqual([{ type: 'start' }, { type: 'stop', reason: 'aborted' }]);
  });

  it.each([
    ['invalid JSON', raw('{not json')],
    ['a non-object frame', frame([1, 2, 3])],
    ['a missing type', frame({ message: {} })],
    ['a non-string type', frame({ type: 5 })],
    ['message_start without a message object', frame({ type: 'message_start' })],
    [
      'message_start with a non-object usage',
      frame({ type: 'message_start', message: { usage: 'nope' } }),
    ],
    ['content_block_start without a block object', frame({ type: 'content_block_start' })],
    [
      'content_block_start with a non-string type',
      frame({ type: 'content_block_start', content_block: { type: 5 } }),
    ],
    [
      'a text block with a non-string text',
      frame({ type: 'content_block_start', content_block: { type: 'text', text: 5 } }),
    ],
    [
      'a thinking block with a non-string thinking',
      frame({ type: 'content_block_start', content_block: { type: 'thinking', thinking: 5 } }),
    ],
    [
      'content_block_delta without a delta object',
      frame({ type: 'content_block_delta', delta: 'nope' }),
    ],
    ['content_block_delta without a delta type', frame({ type: 'content_block_delta', delta: {} })],
    [
      'a text_delta without string text',
      frame({ type: 'content_block_delta', delta: { type: 'text_delta' } }),
    ],
    [
      'a thinking_delta without string thinking',
      frame({ type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 5 } }),
    ],
    ['message_delta without a delta object', frame({ type: 'message_delta', delta: null })],
    ['a non-string stop reason', frame({ type: 'message_delta', delta: { stop_reason: 5 } })],
    [
      'message_delta with a non-object usage',
      frame({ type: 'message_delta', delta: {}, usage: 'nope' }),
    ],
  ])('maps %s to a terminal MalformedStream', (_label, event) => {
    const decoder = new AnthropicMessagesStreamDecoder();
    const events = decoder.push(event);
    expect(errorCode(events)).toBe('MalformedStream');
    const last = events[events.length - 1];
    expect(last?.type === 'error' && isTransportError(last.error)).toBe(true);
    expect(decoder.push(frame({ type: 'message_stop' }))).toEqual([]);
  });

  it('drops unknown frame and delta fields from the normalized stream', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'content_block_delta',
        index: 0,
        provider_metadata: 'secret-metadata',
        delta: { type: 'text_delta', text: 'x', logprob: -0.5 },
      }),
    );

    expect(events).toEqual([{ type: 'start' }, { type: 'text-delta', text: 'x' }]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('secret-metadata');
    expect(serialized).not.toContain('logprob');
  });

  it('accepts the SSE event name as decoration and dispatches on the payload type', () => {
    const decoder = new AnthropicMessagesStreamDecoder();
    expect(
      decoder.push({
        event: 'message_start',
        data: JSON.stringify({ type: 'message_start', message: {} }),
      }),
    ).toEqual([{ type: 'start' }]);
  });
});
