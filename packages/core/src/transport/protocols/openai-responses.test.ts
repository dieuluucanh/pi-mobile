import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../../contracts/index.js';
import type { ProviderCredentials } from '../credentials.js';
import { isTransportError } from '../errors.js';
import type { StreamEvent } from '../events.js';
import type { TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';
import {
  buildOpenAiResponsesRequest,
  decodeOpenAiResponsesHttpStatus,
  joinOpenAiResponsesUrl,
  OpenAiResponsesStreamDecoder,
} from './openai-responses.js';

/** An obviously fake secret used only to prove it stays in the header. */
const FAKE_SECRET = 'sk-responses-test-not-a-real-secret';

const PROVIDER: ProviderDocument = {
  id: 'fake-responses',
  name: 'Fake Responses',
  baseUrl: 'https://api.responses.example',
  api: 'openai-responses',
  allowLanHttp: false,
};

const MODEL: ModelDocument = {
  id: 'fake-gpt',
  provider: 'fake-responses',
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
function credentials(name = 'authorization', value = `Bearer ${FAKE_SECRET}`): ProviderCredentials {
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

describe('joinOpenAiResponsesUrl', () => {
  it('appends the responses path to a bare origin', () => {
    expect(joinOpenAiResponsesUrl('https://api.responses.example')).toBe(
      'https://api.responses.example/responses',
    );
  });

  it('preserves a base path and drops trailing slashes', () => {
    expect(joinOpenAiResponsesUrl('https://api.responses.example/v1/')).toBe(
      'https://api.responses.example/v1/responses',
    );
    expect(joinOpenAiResponsesUrl('https://api.responses.example/openai/v1')).toBe(
      'https://api.responses.example/openai/v1/responses',
    );
  });

  it('does not append the path twice when the base already ends with it', () => {
    expect(joinOpenAiResponsesUrl('https://api.responses.example/v1/responses')).toBe(
      'https://api.responses.example/v1/responses',
    );
    expect(joinOpenAiResponsesUrl('https://api.responses.example/v1/responses/')).toBe(
      'https://api.responses.example/v1/responses',
    );
  });

  it('keeps the origin and explicit port', () => {
    expect(joinOpenAiResponsesUrl('http://127.0.0.1:1234/v1')).toBe(
      'http://127.0.0.1:1234/v1/responses',
    );
    expect(joinOpenAiResponsesUrl('http://[::1]:8080')).toBe('http://[::1]:8080/responses');
  });

  it('drops a base query and fragment', () => {
    expect(joinOpenAiResponsesUrl('https://api.responses.example/v1?key=value#fragment')).toBe(
      'https://api.responses.example/v1/responses',
    );
  });

  it('resolves dot segments without escaping the base path', () => {
    expect(joinOpenAiResponsesUrl('https://api.responses.example/v1/../v2')).toBe(
      'https://api.responses.example/v2/responses',
    );
    expect(joinOpenAiResponsesUrl('https://api.responses.example/../../v1')).toBe(
      'https://api.responses.example/v1/responses',
    );
  });

  it('refuses an invalid base URL as a caller bug', () => {
    expect(() => joinOpenAiResponsesUrl('not a url')).toThrow(RangeError);
    expect(() => joinOpenAiResponsesUrl('https://user:pass@api.responses.example/v1')).toThrow(
      RangeError,
    );
  });
});

describe('buildOpenAiResponsesRequest', () => {
  it('maps instructions, input and the body without a system input item', () => {
    const mapped = buildOpenAiResponsesRequest(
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

    expect(mapped.url).toBe('https://api.responses.example/responses');
    expect(mapped.body).toEqual({
      model: 'fake-gpt',
      input: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
      ],
      stream: true,
      max_output_tokens: 321,
      instructions: 'be brief',
    });
    expect(mapped.body.input).not.toContainEqual(expect.objectContaining({ role: 'system' }));
    expect('reasoning' in mapped.body).toBe(false);
  });

  it('omits instructions when the prompt is absent or empty', () => {
    expect(buildOpenAiResponsesRequest(request(), credentials()).body.instructions).toBeUndefined();
    expect(
      buildOpenAiResponsesRequest(request({ systemPrompt: '' }), credentials()).body.instructions,
    ).toBeUndefined();
    expect(
      buildOpenAiResponsesRequest(request({ systemPrompt: '   ' }), credentials()).body
        .instructions,
    ).toBe('   ');
  });

  it('maps a tool message to a user item because Responses has no tool role', () => {
    const mapped = buildOpenAiResponsesRequest(
      request({ messages: [{ role: 'tool', content: 'tool result' }] }),
      credentials(),
    );
    expect(mapped.body.input).toEqual([{ role: 'user', content: 'tool result' }]);
  });

  it('carries credential headers without spreading them and adds transport headers', () => {
    const mapped = buildOpenAiResponsesRequest(request(), credentials());

    expect(mapped.headers).toEqual({
      authorization: `Bearer ${FAKE_SECRET}`,
      'content-type': 'application/json',
      accept: 'text/event-stream',
    });
    // The credential record itself stays non-enumerable.
    expect(JSON.stringify(credentials())).not.toContain(FAKE_SECRET);
  });

  it('adds reasoning only when enabled, declared and level-resolved', () => {
    const enabled = buildOpenAiResponsesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true, level: 'high' } }),
      credentials(),
    );
    expect(enabled.body.reasoning).toEqual({ effort: 'high', summary: 'auto' });

    const disabled = buildOpenAiResponsesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: false, level: 'high' } }),
      credentials(),
    );
    expect('reasoning' in disabled.body).toBe(false);

    const undeclared = buildOpenAiResponsesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true, level: 'medium' } }),
      credentials(),
    );
    expect('reasoning' in undeclared.body).toBe(false);

    const noLevel = buildOpenAiResponsesRequest(
      request({ model: THINKING_MODEL, thinking: { enabled: true } }),
      credentials(),
    );
    expect('reasoning' in noLevel.body).toBe(false);

    const noMap = buildOpenAiResponsesRequest(
      request({ thinking: { enabled: true, level: 'high' } }),
      credentials(),
    );
    expect('reasoning' in noMap.body).toBe(false);
  });

  it('refuses a non-positive or non-integer max output budget', () => {
    for (const value of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() =>
        buildOpenAiResponsesRequest(request({ maxOutputTokens: value }), credentials()),
      ).toThrow(RangeError);
    }
  });
});

describe('decodeOpenAiResponsesHttpStatus', () => {
  it('passes 2xx through to the stream decoder', () => {
    expect(decodeOpenAiResponsesHttpStatus(200)).toBeNull();
    expect(decodeOpenAiResponsesHttpStatus(204)).toBeNull();
  });

  it('maps a non-2xx status to a typed error carrying only the number', () => {
    for (const status of [401, 404, 500]) {
      const event = decodeOpenAiResponsesHttpStatus(status);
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

describe('OpenAiResponsesStreamDecoder', () => {
  it('decodes created, text and reasoning summary deltas, completion usage and stop', () => {
    const decoder = new OpenAiResponsesStreamDecoder();

    expect(decoder.push(frame({ type: 'response.created', response: { id: 'resp_1' } }))).toEqual([
      { type: 'start' },
    ]);

    expect(
      decoder.push(
        frame({
          type: 'response.output_text.delta',
          item_id: 'msg_1',
          output_index: 0,
          content_index: 0,
          delta: 'Hel',
        }),
      ),
    ).toEqual([{ type: 'text-delta', text: 'Hel' }]);

    expect(
      decoder.push(
        frame({
          type: 'response.reasoning_summary_text.delta',
          item_id: 'rs_1',
          summary_index: 0,
          delta: 'why',
        }),
      ),
    ).toEqual([{ type: 'thinking-delta', thinking: 'why' }]);

    expect(
      decoder.push(
        frame({
          type: 'response.completed',
          response: {
            id: 'resp_1',
            status: 'completed',
            usage: {
              input_tokens: 10,
              input_tokens_details: { cached_tokens: 3 },
              output_tokens: 5,
              total_tokens: 15,
            },
          },
        }),
      ),
    ).toEqual([
      { type: 'usage', usage: { input: 10, output: 5, cacheRead: 3, totalTokens: 15 } },
      { type: 'stop', reason: 'stop' },
    ]);

    // Terminal: later frames and finish are ignored.
    expect(decoder.push(frame({ type: 'response.output_text.delta', delta: 'x' }))).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('keeps the final response id as opaque correlation only', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = [
      ...decoder.push(
        frame({ type: 'response.created', response: { id: 'resp_opaque-correlation' } }),
      ),
      ...decoder.push(
        frame({
          type: 'response.completed',
          response: { id: 'resp_opaque-correlation', usage: { output_tokens: 1 } },
        }),
      ),
    ];

    expect(decoder.responseId).toBe('resp_opaque-correlation');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('resp_opaque-correlation');
    expect(JSON.stringify(decoder)).not.toContain('resp_opaque-correlation');
  });

  it('completes without a usage event when the response carries no usage', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    expect(decoder.push(frame({ type: 'response.completed', response: { id: 'resp_2' } }))).toEqual(
      [{ type: 'start' }, { type: 'stop', reason: 'stop' }],
    );
  });

  it.each([
    ['max_output_tokens', 'length'],
    ['content_filter', 'content-filter'],
    ['something_else', 'unknown'],
  ])('maps an incomplete response reason %s to %s', (reason, expected) => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'response.incomplete',
        response: { id: 'resp_3', incomplete_details: { reason } },
      }),
    );
    expect(events).toEqual([{ type: 'start' }, { type: 'stop', reason: expected }]);
  });

  it('maps a failed response to a typed error without carrying its message or id', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'response.failed',
        response: {
          id: 'resp_failed-id',
          error: { code: 'server_error', message: `boom ${FAKE_SECRET}` },
        },
      }),
    );

    expect(events.map((event) => event.type)).toEqual(['start', 'error']);
    expect(errorCode(events)).toBe('Network');
    expect(decoder.responseId).toBe('resp_failed-id');
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain('server_error');
    expect(serialized).not.toContain('boom');
    expect(serialized).not.toContain('resp_failed-id');
  });

  it('maps a failed response with a numeric status to HttpStatus', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'response.failed',
        response: { error: { status: 500, message: 'internal' } },
      }),
    );
    const last = events[events.length - 1];
    expect(last?.type).toBe('error');
    if (last?.type !== 'error' || last.error.code !== 'HttpStatus') {
      throw new Error('expected an HttpStatus error');
    }
    expect(last.error.status).toBe(500);
    expect(JSON.stringify(events)).not.toContain('internal');
  });

  it('maps an error event to Network and one with a numeric status to HttpStatus', () => {
    const plain = new OpenAiResponsesStreamDecoder();
    const plainEvents = plain.push(
      frame({ type: 'error', code: 'server_error', message: `bad ${FAKE_SECRET}` }),
    );
    expect(errorCode(plainEvents)).toBe('Network');
    expect(JSON.stringify(plainEvents)).not.toContain(FAKE_SECRET);

    const rated = new OpenAiResponsesStreamDecoder();
    const ratedEvents = rated.push(
      frame({ type: 'error', error: { status: 429, message: 'slow down' } }),
    );
    const last = ratedEvents[ratedEvents.length - 1];
    expect(last?.type).toBe('error');
    if (last?.type !== 'error' || last.error.code !== 'HttpStatus') {
      throw new Error('expected an HttpStatus error');
    }
    expect(last.error.status).toBe(429);
    expect(JSON.stringify(ratedEvents)).not.toContain('slow down');
  });

  it('records a response id carried by a terminal error event', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    decoder.push(frame({ type: 'error', response_id: 'resp_error-id', message: 'x' }));
    expect(decoder.responseId).toBe('resp_error-id');
  });

  it('maps an external abort to a terminal aborted stop', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    decoder.push(frame({ type: 'response.created', response: {} }));
    decoder.push(frame({ type: 'response.output_text.delta', delta: 'partial' }));

    expect(decoder.abort()).toEqual([{ type: 'stop', reason: 'aborted' }]);
    expect(decoder.push(frame({ type: 'response.completed', response: {} }))).toEqual([]);
    expect(decoder.abort()).toEqual([]);
    expect(decoder.finish()).toEqual([]);
  });

  it('aborting a fresh stream still emits start then aborted', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    expect(decoder.abort()).toEqual([{ type: 'start' }, { type: 'stop', reason: 'aborted' }]);
  });

  it('emits start then an unknown stop for an empty stream', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    expect(decoder.finish()).toEqual([{ type: 'start' }, { type: 'stop', reason: 'unknown' }]);
    expect(decoder.finish()).toEqual([]);
  });

  it('finishes after deltas without a completion using the unknown reason', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    decoder.push(frame({ type: 'response.output_text.delta', delta: 'x' }));
    expect(decoder.finish()).toEqual([{ type: 'stop', reason: 'unknown' }]);
  });

  it('ignores empty deltas, output-item/content-part events and unknown types', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    expect(decoder.push(frame({ type: 'response.output_item.added', item: { id: 'x' } }))).toEqual(
      [],
    );
    expect(
      decoder.push(frame({ type: 'response.content_part.done', part: { text: 'x' } })),
    ).toEqual([]);
    expect(decoder.push(frame({ type: 'response.output_text.done', text: 'x' }))).toEqual([]);
    expect(decoder.push(frame({ type: 'future_event', payload: 'secret' }))).toEqual([]);
    expect(decoder.push(frame({ type: 'response.output_text.delta', delta: '' }))).toEqual([
      { type: 'start' },
    ]);
  });

  it.each([
    ['invalid JSON', raw('{not json')],
    ['a non-object frame', frame([1, 2, 3])],
    ['a missing type', frame({ response: {} })],
    ['a non-string type', frame({ type: 5 })],
    ['a text delta without string delta', frame({ type: 'response.output_text.delta', delta: 5 })],
    [
      'a reasoning summary delta without string delta',
      frame({ type: 'response.reasoning_summary_text.delta', delta: 5 }),
    ],
    ['response.completed without a response object', frame({ type: 'response.completed' })],
    [
      'response.completed with a non-object usage',
      frame({ type: 'response.completed', response: { usage: 'nope' } }),
    ],
    ['response.incomplete without a response object', frame({ type: 'response.incomplete' })],
    ['response.failed without a response object', frame({ type: 'response.failed' })],
  ])('maps %s to a terminal MalformedStream', (_label, event) => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(event);
    expect(errorCode(events)).toBe('MalformedStream');
    const last = events[events.length - 1];
    expect(last?.type === 'error' && isTransportError(last.error)).toBe(true);
    expect(decoder.push(frame({ type: 'response.completed', response: {} }))).toEqual([]);
  });

  it('drops unknown frame fields from the normalized stream', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    const events = decoder.push(
      frame({
        type: 'response.output_text.delta',
        item_id: 'msg_secret',
        provider_metadata: 'secret-metadata',
        delta: 'x',
        logprobs: [{ token: 'x' }],
      }),
    );

    expect(events).toEqual([{ type: 'start' }, { type: 'text-delta', text: 'x' }]);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('secret-metadata');
    expect(serialized).not.toContain('logprobs');
    expect(serialized).not.toContain('msg_secret');
  });

  it('accepts the SSE event name as decoration and dispatches on the payload type', () => {
    const decoder = new OpenAiResponsesStreamDecoder();
    expect(
      decoder.push({
        event: 'response.output_text.delta',
        data: JSON.stringify({ type: 'response.output_text.delta', delta: 'x' }),
      }),
    ).toEqual([{ type: 'start' }, { type: 'text-delta', text: 'x' }]);
  });
});
