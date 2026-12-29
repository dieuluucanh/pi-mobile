import { describe, expect, it } from 'vitest';

import {
  createTransportError,
  isTerminalStreamEvent,
  isTransportError,
  STREAM_EVENT_TYPES,
  STREAM_STOP_REASONS,
  TRANSPORT_ERROR_CODES,
  TRANSPORT_ERROR_MESSAGES,
  type ModelDocument,
  type ProviderDocument,
  type StreamEvent,
  type StreamHandlers,
  type StreamTransport,
  type TransportRequest,
} from '@pi-mobile/core';

/** A fixed, obviously fake secret used only to prove it cannot enter an error. */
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
    messages: [
      { role: 'user', content: 'hello' },
      { role: 'assistant', content: 'hi' },
    ],
    systemPrompt: 'be concise',
    thinking: { enabled: false },
    maxOutputTokens: 256,
    signal: fakeSignal(),
    correlationId: 'correlation-1',
    ...overrides,
  };
}

class FakeTransport implements StreamTransport {
  readonly requests: TransportRequest[] = [];

  async send(input: TransportRequest, handlers: StreamHandlers): Promise<void> {
    this.requests.push(input);
    handlers.onEvent({ type: 'start' });
    handlers.onEvent({ type: 'text-delta', text: 'hello' });
    handlers.onEvent({ type: 'thinking-delta', thinking: 'hmm' });
    handlers.onEvent({ type: 'usage', usage: { input: 3, output: 2, totalTokens: 5 } });
    handlers.onEvent({ type: 'stop', reason: 'stop' });
  }
}

describe('transport error codes', () => {
  it('declares exactly the stable plan codes', () => {
    expect([...TRANSPORT_ERROR_CODES]).toEqual([
      'EndpointDenied',
      'PeerUnverifiable',
      'RedirectRefused',
      'MixedContent',
      'PlatformBlocked',
      'Timeout',
      'Aborted',
      'HttpStatus',
      'MalformedStream',
      'ResponseTooLarge',
      'RequestTooLarge',
      'InvalidRequest',
      'Network',
      'MissingSecret',
      'UnsupportedProtocol',
      'StreamingUnsupported',
    ]);
  });

  it.each(TRANSPORT_ERROR_CODES.filter((code) => code !== 'HttpStatus'))(
    'round-trips %s through its fixed message',
    (code) => {
      const error = createTransportError(code);
      expect(error.code).toBe(code);
      expect(error.message).toBe(TRANSPORT_ERROR_MESSAGES[code]);
      expect(isTransportError(error)).toBe(true);
      expect(Object.keys(error).sort()).toEqual(['code', 'message']);
    },
  );

  it('round-trips HttpStatus with only the numeric status', () => {
    const error = createTransportError('HttpStatus', 404);
    expect(error.code).toBe('HttpStatus');
    expect(error.message).toBe(TRANSPORT_ERROR_MESSAGES.HttpStatus);
    expect(error.status).toBe(404);
    expect(isTransportError(error)).toBe(true);
    expect(Object.keys(error).sort()).toEqual(['code', 'message', 'status']);
    expect(() => createTransportError('HttpStatus', 99)).toThrow(RangeError);
    expect(() => createTransportError('HttpStatus', 600)).toThrow(RangeError);
  });

  it('carries no secret and no extra field for any code', () => {
    for (const code of TRANSPORT_ERROR_CODES) {
      const error =
        code === 'HttpStatus'
          ? createTransportError('HttpStatus', 401)
          : createTransportError(code);
      for (const [key, value] of Object.entries(error)) {
        if (typeof value === 'string') {
          if (key === 'message') {
            expect(value).toBe(TRANSPORT_ERROR_MESSAGES[code]);
          }
          expect(value).not.toContain(FAKE_SECRET);
        }
      }
      expect(JSON.stringify(error)).not.toContain(FAKE_SECRET);
    }
  });

  it('refuses a lookalike that carries a provider message, a header or an extra field', () => {
    expect(isTransportError({ code: 'Network', message: `failed: ${FAKE_SECRET}` })).toBe(false);
    expect(
      isTransportError({
        code: 'Network',
        message: TRANSPORT_ERROR_MESSAGES.Network,
        detail: FAKE_SECRET,
      }),
    ).toBe(false);
    expect(
      isTransportError({
        code: 'HttpStatus',
        message: TRANSPORT_ERROR_MESSAGES.HttpStatus,
        status: 401,
        headers: { authorization: FAKE_SECRET },
      }),
    ).toBe(false);
    expect(
      isTransportError({ code: 'Network', message: TRANSPORT_ERROR_MESSAGES.Network, status: 500 }),
    ).toBe(false);
    expect(isTransportError({ code: 'UnknownCode', message: 'x' })).toBe(false);
    expect(isTransportError('Network')).toBe(false);
  });

  it('refuses a status on a non-status code at the type level', () => {
    // @ts-expect-error only HttpStatus carries a status field.
    const error = createTransportError('Network', 500);
    expect(error.code).toBe('Network');
    expect(isTransportError(error)).toBe(true);
  });
});

describe('normalized stream events', () => {
  it('covers the closed event vocabulary', () => {
    const events: StreamEvent[] = [
      { type: 'start' },
      { type: 'text-delta', text: 'a' },
      { type: 'thinking-delta', thinking: 'b' },
      { type: 'usage', usage: { input: 1, output: 2, totalTokens: 3 } },
      { type: 'search-call' },
      { type: 'search-status', status: 'searching' },
      {
        type: 'source-annotation',
        annotation: {
          version: 1,
          title: 'Source',
          url: 'https://sources.example/a',
          startIndex: 0,
          endIndex: 1,
        },
      },
      { type: 'stop', reason: 'stop' },
      { type: 'error', error: createTransportError('Timeout') },
    ];
    expect(events.map((event) => event.type)).toEqual([...STREAM_EVENT_TYPES]);
    expect(events.filter(isTerminalStreamEvent).map((event) => event.type)).toEqual([
      'stop',
      'error',
    ]);
    expect([...STREAM_STOP_REASONS]).toEqual([
      'stop',
      'length',
      'tool-use',
      'content-filter',
      'aborted',
      'error',
      'unknown',
    ]);
  });

  it('keeps the error event secret-free', () => {
    const event: StreamEvent = { type: 'error', error: createTransportError('MissingSecret') };
    if (event.type !== 'error') {
      throw new Error('expected an error event');
    }
    expect(isTransportError(event.error)).toBe(true);
    expect(event.error.message).toBe(TRANSPORT_ERROR_MESSAGES.MissingSecret);
  });
});

describe('StreamTransport port', () => {
  it('receives the request unchanged and emits normalized events in order', async () => {
    const transport = new FakeTransport();
    const input = request();
    const events: StreamEvent[] = [];
    await transport.send(input, { onEvent: (event) => events.push(event) });

    expect(transport.requests).toEqual([input]);
    expect(events.map((event) => event.type)).toEqual([
      'start',
      'text-delta',
      'thinking-delta',
      'usage',
      'stop',
    ]);
    expect(isTerminalStreamEvent(events.at(-1) as StreamEvent)).toBe(true);
  });

  it('passes provider, model, ordering, thinking, limits, signal and correlation id', () => {
    const signal = fakeSignal();
    const input = request({
      signal,
      thinking: { enabled: true, level: 'high' },
      maxOutputTokens: 4096,
      correlationId: 'turn-7',
      messages: [
        { role: 'user', content: 'one' },
        { role: 'tool', content: 'two' },
        { role: 'assistant', content: 'three' },
      ],
    });

    expect(input.provider).toBe(PROVIDER);
    expect(input.model).toBe(MODEL);
    expect(input.messages.map((message) => message.role)).toEqual(['user', 'tool', 'assistant']);
    expect(input.systemPrompt).toBe('be concise');
    expect(input.thinking).toEqual({ enabled: true, level: 'high' });
    expect(input.maxOutputTokens).toBe(4096);
    expect(input.signal).toBe(signal);
    expect(input.correlationId).toBe('turn-7');
  });
});
