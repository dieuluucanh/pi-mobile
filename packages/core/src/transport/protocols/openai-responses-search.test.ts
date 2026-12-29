import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../../contracts/index.js';
import { grantWebSearchTurnPermission, resolveWebSearchTurn } from '../../skills/web-search.js';
import type { ProviderCredentials } from '../credentials.js';
import { isTransportError } from '../errors.js';
import type { StreamEvent } from '../events.js';
import type { TransportRequest } from '../port.js';
import type { SseEvent } from '../sse.js';
import { buildOpenAiResponsesRequest, OpenAiResponsesStreamDecoder } from './openai-responses.js';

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

const SECRET = 'sk-search-test-not-a-real-secret';

function signal(): AbortSignal {
  return {
    aborted: false,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  };
}

function credentials(): ProviderCredentials {
  const headers = Object.freeze({ authorization: `Bearer ${SECRET}` });
  const result = { headerNames: Object.freeze(['authorization']) } as ProviderCredentials;
  Object.defineProperty(result, 'headers', {
    value: headers,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(result);
}

function approvedSearch() {
  const permission = grantWebSearchTurnPermission({
    turnRef: 'turn-1',
    provider: PROVIDER,
    model: MODEL,
  });
  const resolution = resolveWebSearchTurn({
    provider: PROVIDER,
    model: MODEL,
    permission,
    turnRef: 'turn-1',
  });
  if (!resolution.allowed) throw new Error('expected approved search');
  return resolution.transport;
}

function request(patch: Partial<TransportRequest> = {}): TransportRequest {
  return {
    provider: PROVIDER,
    model: MODEL,
    messages: [{ role: 'user', content: 'current question' }],
    thinking: { enabled: false },
    maxOutputTokens: 100,
    signal: signal(),
    correlationId: 'turn-1',
    ...patch,
  };
}

function frame(value: unknown): SseEvent {
  return { data: JSON.stringify(value) };
}

function errorCode(events: readonly StreamEvent[]): string | undefined {
  const last = events[events.length - 1];
  return last?.type === 'error' ? last.error.code : undefined;
}

function statuses(events: readonly StreamEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'search-status' ? [event.status] : []));
}

function annotations(events: readonly StreamEvent[]) {
  return events.flatMap((event) => (event.type === 'source-annotation' ? [event.annotation] : []));
}

const TEXT = 'Fake cited answer.';

describe('OpenAI Responses web-search request encoding', () => {
  it('keeps the text-only body byte-compatible when search is off', () => {
    const mapped = buildOpenAiResponsesRequest(request(), credentials());
    expect(JSON.stringify(mapped.body)).toBe(
      JSON.stringify({
        model: 'fake-gpt',
        input: [{ role: 'user', content: 'current question' }],
        stream: true,
        max_output_tokens: 100,
      }),
    );
    expect('tools' in mapped.body).toBe(false);
    expect('max_tool_calls' in mapped.body).toBe(false);
  });

  it('pins the exact provider-hosted web_search tool and max_tool_calls body', () => {
    const mapped = buildOpenAiResponsesRequest(
      request({ search: approvedSearch(), systemPrompt: 'be brief' }),
      credentials(),
    );
    expect(JSON.parse(JSON.stringify(mapped.body))).toEqual({
      model: 'fake-gpt',
      input: [{ role: 'user', content: 'current question' }],
      stream: true,
      max_output_tokens: 100,
      instructions: 'be brief',
      tools: [{ type: 'web_search' }],
      max_tool_calls: 5,
    });
    expect(JSON.stringify(mapped.body)).toBe(
      JSON.stringify({
        model: 'fake-gpt',
        input: [{ role: 'user', content: 'current question' }],
        stream: true,
        max_output_tokens: 100,
        instructions: 'be brief',
        tools: [{ type: 'web_search' }],
        max_tool_calls: 5,
      }),
    );
  });

  it('fails closed on a forged or widened search config', () => {
    const valid = approvedSearch();
    for (const forged of [
      { ...valid, tool: 'other' },
      { ...valid, skillId: 'other-skill' },
      { ...valid, skillVersion: 2 },
      { ...valid, maxToolCalls: 9 },
      { ...valid, maxWallClockMs: 120_000 },
      { ...valid, maxResponseBytes: 100 * 1024 * 1024 },
    ]) {
      expect(() =>
        buildOpenAiResponsesRequest(
          request({ search: forged as unknown as typeof valid }),
          credentials(),
        ),
      ).toThrow(RangeError);
    }
  });
});

describe('OpenAI Responses web-search stream decoding', () => {
  it('emits searching, validated citations and deduped completed annotations', () => {
    const decoder = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const events: StreamEvent[] = [];
    events.push(...decoder.push(frame({ type: 'response.created', response: { id: 'resp_1' } })));
    events.push(
      ...decoder.push(
        frame({
          type: 'response.output_item.added',
          item: { type: 'web_search_call', id: 'ws_1', status: 'in_progress' },
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.web_search_call.searching',
          item_id: 'ws_1',
          output_index: 0,
        }),
      ),
    );
    events.push(...decoder.push(frame({ type: 'response.output_text.delta', delta: 'Fake ' })));
    events.push(...decoder.push(frame({ type: 'response.output_text.delta', delta: 'cited ' })));
    events.push(...decoder.push(frame({ type: 'response.output_text.delta', delta: 'answer.' })));
    const citationA = {
      type: 'url_citation',
      title: 'Source A',
      url: 'https://sources.example/a',
      start_index: 0,
      end_index: 4,
    };
    const citationB = {
      type: 'url_citation',
      title: 'Source B',
      url: 'https://sources.example/b',
      start_index: 5,
      end_index: 10,
    };
    events.push(
      ...decoder.push(
        frame({
          type: 'response.output_text.annotation.added',
          annotation: citationA,
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.output_text.annotation.added',
          annotation: citationB,
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.completed',
          response: {
            id: 'resp_1',
            output: [
              { type: 'web_search_call', id: 'ws_1', status: 'completed' },
              {
                type: 'message',
                id: 'msg_1',
                role: 'assistant',
                content: [
                  {
                    type: 'output_text',
                    text: TEXT,
                    annotations: [citationA, citationB],
                  },
                ],
              },
            ],
            usage: { input_tokens: 10, output_tokens: 5, total_tokens: 15 },
          },
        }),
      ),
    );

    expect(statuses(events)).toEqual(['searching']);
    expect(annotations(events)).toEqual([
      {
        version: 1,
        title: 'Source A',
        url: 'https://sources.example/a',
        startIndex: 0,
        endIndex: 4,
      },
      {
        version: 1,
        title: 'Source B',
        url: 'https://sources.example/b',
        startIndex: 5,
        endIndex: 10,
      },
    ]);
    expect(events.filter((event) => event.type === 'source-annotation')).toHaveLength(2);
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain(SECRET);
    expect(serialized).not.toContain('resp_1');
    expect(events.at(-1)).toEqual({ type: 'stop', reason: 'stop' });
  });

  it('emits one opaque search-call event per distinct provider call and dedupes repeats', () => {
    const decoder = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const events: StreamEvent[] = [];
    events.push(
      ...decoder.push(
        frame({
          type: 'response.web_search_call.in_progress',
          item_id: 'ws_1',
          output_index: 0,
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.web_search_call.completed',
          item_id: 'ws_1',
          output_index: 0,
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.output_item.added',
          item: { type: 'web_search_call', id: 'ws_1', status: 'completed' },
        }),
      ),
    );
    events.push(
      ...decoder.push(
        frame({
          type: 'response.web_search_call.in_progress',
          item_id: 'ws_2',
          output_index: 1,
        }),
      ),
    );
    expect(events.filter((event) => event.type === 'search-call')).toHaveLength(2);
    expect(JSON.stringify(events)).not.toContain('ws_1');
    expect(JSON.stringify(events)).not.toContain('ws_2');
  });

  it('reports no-sources for a search that returns no citations and emits nothing for stable answers', () => {
    const searched = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const noSources = [
      ...searched.push(
        frame({
          type: 'response.web_search_call.in_progress',
          item_id: 'ws_1',
          output_index: 0,
        }),
      ),
      ...searched.push(frame({ type: 'response.output_text.delta', delta: 'answer' })),
      ...searched.push(
        frame({
          type: 'response.completed',
          response: { id: 'resp_2', output: [{ type: 'web_search_call', id: 'ws_1' }] },
        }),
      ),
    ];
    expect(statuses(noSources)).toEqual(['searching', 'no-sources']);
    expect(annotations(noSources)).toEqual([]);
    expect(noSources.at(-1)).toEqual({ type: 'stop', reason: 'stop' });

    const stable = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const stableEvents = [
      ...stable.push(frame({ type: 'response.created', response: { id: 'resp_3' } })),
      ...stable.push(frame({ type: 'response.output_text.delta', delta: 'stable answer' })),
      ...stable.push(frame({ type: 'response.completed', response: { id: 'resp_3', usage: {} } })),
    ];
    expect(statuses(stableEvents)).toEqual([]);
    expect(annotations(stableEvents)).toEqual([]);
  });

  it('fails closed on fabricated, malformed or unsupported annotations', () => {
    const citation = {
      type: 'url_citation',
      title: 'Source A',
      url: 'https://sources.example/a',
      start_index: 0,
      end_index: 4,
    };
    const fabricated = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const fabricatedEvents = [
      ...fabricated.push(frame({ type: 'response.output_text.delta', delta: TEXT })),
      ...fabricated.push(
        frame({ type: 'response.output_text.annotation.added', annotation: citation }),
      ),
    ];
    expect(errorCode(fabricatedEvents)).toBe('MalformedStream');
    expect(annotations(fabricatedEvents)).toEqual([]);

    const malformedCases = [
      {
        type: 'url_citation',
        title: 'Unsafe',
        url: 'javascript:alert(1)',
        start_index: 0,
        end_index: 4,
      },
      {
        type: 'url_citation',
        title: 'Out of bounds',
        url: 'https://sources.example/a',
        start_index: 0,
        end_index: 99,
      },
      {
        type: 'file_citation',
        title: 'Unsupported',
        url: 'https://sources.example/a',
        start_index: 0,
        end_index: 4,
      },
    ];
    for (const annotation of malformedCases) {
      const decoder = new OpenAiResponsesStreamDecoder({ searchRequested: true });
      decoder.push(
        frame({
          type: 'response.web_search_call.in_progress',
          item_id: 'ws_1',
          output_index: 0,
        }),
      );
      decoder.push(frame({ type: 'response.output_text.delta', delta: TEXT }));
      const events = decoder.push(
        frame({ type: 'response.output_text.annotation.added', annotation }),
      );
      expect(errorCode(events)).toBe('MalformedStream');
      expect(annotations(events)).toEqual([]);
    }
  });

  it('rejects malformed tool events and stops after more than five tool calls', () => {
    const missingId = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const missingEvents = missingId.push(
      frame({ type: 'response.web_search_call.searching', output_index: 0 }),
    );
    expect(errorCode(missingEvents)).toBe('MalformedStream');

    const overLimit = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    let last: readonly StreamEvent[] = [];
    for (let index = 1; index <= 6; index += 1) {
      last = overLimit.push(
        frame({
          type: 'response.web_search_call.in_progress',
          item_id: `ws_${String(index)}`,
          output_index: index - 1,
        }),
      );
    }
    expect(errorCode(last)).toBe('MalformedStream');
    expect(overLimit.push(frame({ type: 'response.completed', response: {} }))).toEqual([]);
  });

  it('reports unavailable on provider/rate budget error and stopped on cancellation', () => {
    const budget = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    budget.push(
      frame({
        type: 'response.web_search_call.searching',
        item_id: 'ws_1',
        output_index: 0,
      }),
    );
    const budgetEvents = budget.push(
      frame({
        type: 'response.failed',
        response: {
          id: 'resp_budget',
          error: { code: 'insufficient_quota', status: 429, message: 'budget exhausted' },
        },
      }),
    );
    expect(statuses(budgetEvents)).toContain('unavailable');
    expect(errorCode(budgetEvents)).toBe('HttpStatus');
    const last = budgetEvents.at(-1);
    expect(last?.type === 'error' && last.error.code === 'HttpStatus' && last.error.status).toBe(
      429,
    );
    expect(JSON.stringify(budgetEvents)).not.toContain('budget exhausted');

    const aborting = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    aborting.push(
      frame({
        type: 'response.web_search_call.searching',
        item_id: 'ws_1',
        output_index: 0,
      }),
    );
    const aborted = aborting.abort();
    expect(statuses(aborted)).toEqual(['stopped']);
    expect(aborted.at(-1)).toEqual({ type: 'stop', reason: 'aborted' });

    const closed = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    closed.push(
      frame({
        type: 'response.web_search_call.searching',
        item_id: 'ws_1',
        output_index: 0,
      }),
    );
    const finished = closed.finish();
    expect(statuses(finished)).toEqual(['stopped']);
    expect(finished.at(-1)).toEqual({ type: 'stop', reason: 'unknown' });
    const terminal = finished.at(-1);
    expect(terminal?.type === 'stop' || terminal?.type === 'error').toBe(true);
  });

  it('keeps the error secret-free for every malformed frame path', () => {
    const decoder = new OpenAiResponsesStreamDecoder({ searchRequested: true });
    const events = decoder.push(
      frame({
        type: 'response.web_search_call.searching',
        item_id: `ws_${SECRET}`,
        output_index: 0,
        unknown_provider_field: SECRET,
      }),
    );
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(isTransportError(events.at(-1)?.type === 'error' ? events.at(-1)!.error : null)).toBe(
      false,
    );
  });
});
