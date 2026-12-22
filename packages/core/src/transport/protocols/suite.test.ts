import { describe, expect, it } from 'vitest';

import type { StreamErrorEvent, StreamEvent } from '../events.js';
import { isTransportError } from '../errors.js';
import { SseParser, type SseEvent } from '../sse.js';
import {
  AnthropicMessagesStreamDecoder,
  decodeAnthropicMessagesHttpStatus,
} from './anthropic-messages.js';
import {
  OpenAiCompletionsStreamDecoder,
  decodeOpenAiCompletionsHttpStatus,
} from './openai-completions.js';
import {
  OpenAiResponsesStreamDecoder,
  decodeOpenAiResponsesHttpStatus,
} from './openai-responses.js';

// @ts-expect-error - one test-only Node builtin; the adapters themselves are I/O-free.
const { readFileSync } = await import('node:fs');

const FIXTURE_ROOT = new URL('../../../../../fixtures/transport/', import.meta.url);

/** Generous bounds: these fixtures are small and well formed at the SSE level. */
const BUDGET = Object.freeze({
  maxEventBytes: 64 * 1024,
  maxBufferedBytes: 64 * 1024,
  maxEvents: 64,
});

/** The in-stream error message that must never reach a normalized event. */
const PROVIDER_ERROR_MARKER = 'fixture-provider-error-marker';

/** The decoder surface every adapter exposes (all three map an external abort). */
interface StreamDecoder {
  push(event: SseEvent): readonly StreamEvent[];
  finish(): readonly StreamEvent[];
  abort(): readonly StreamEvent[];
}

type ProtocolName = 'openai-completions' | 'anthropic-messages' | 'openai-responses';

interface ProtocolFixture {
  readonly name: ProtocolName;
  createDecoder(): StreamDecoder;
  decodeHttpStatus(status: number): StreamErrorEvent | null;
}

const PROTOCOLS: readonly ProtocolFixture[] = [
  {
    name: 'openai-completions',
    createDecoder: () => new OpenAiCompletionsStreamDecoder(),
    decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
  },
  {
    name: 'anthropic-messages',
    createDecoder: () => new AnthropicMessagesStreamDecoder(),
    decodeHttpStatus: decodeAnthropicMessagesHttpStatus,
  },
  {
    name: 'openai-responses',
    createDecoder: () => new OpenAiResponsesStreamDecoder(),
    decodeHttpStatus: decodeOpenAiResponsesHttpStatus,
  },
];

const OK_TEXT = 'Héllo 😀 → done';

function fixtureBytes(name: ProtocolName, scenario: string): Uint8Array {
  const bytes: unknown = readFileSync(
    new URL(`${name}-${scenario}.sse`, FIXTURE_ROOT),
  );
  if (!(bytes instanceof Uint8Array)) {
    throw new Error('expected fixture bytes');
  }
  return bytes;
}

/** Parse raw bytes through the shared SSE parser, one or more chunks at a time. */
function parseEvents(chunks: readonly Uint8Array[]): SseEvent[] {
  const parser = new SseParser(BUDGET);
  const events: SseEvent[] = [];
  for (const chunk of chunks) {
    const result = parser.push(chunk);
    expect(result.error).toBeNull();
    events.push(...result.events);
  }
  expect(parser.finish().error).toBeNull();
  return events;
}

function parseFixture(name: ProtocolName, scenario: string): SseEvent[] {
  return parseEvents([fixtureBytes(name, scenario)]);
}

function decodeAll(protocol: ProtocolFixture, events: readonly SseEvent[]): StreamEvent[] {
  const decoder = protocol.createDecoder();
  const normalized: StreamEvent[] = [];
  for (const event of events) {
    normalized.push(...decoder.push(event));
  }
  return normalized;
}

/** The part of the normalized stream all three protocols agree on. */
function agreement(events: readonly StreamEvent[]): string[] {
  const projection: string[] = [];
  for (const event of events) {
    switch (event.type) {
      case 'start':
        projection.push('start');
        break;
      case 'text-delta':
        projection.push(`text:${event.text}`);
        break;
      case 'thinking-delta':
        projection.push(`thinking:${event.thinking}`);
        break;
      case 'stop':
        projection.push(`stop:${event.reason}`);
        break;
      case 'error':
        projection.push(`error:${event.error.code}`);
        break;
      case 'usage':
        // Usage mapping is protocol-specific and asserted separately.
        break;
    }
  }
  return projection;
}

function expectAgreement(scenario: string, expected: readonly string[]): void {
  const projections = PROTOCOLS.map((protocol) =>
    agreement(decodeAll(protocol, parseFixture(protocol.name, scenario))),
  );
  for (const projection of projections) {
    expect(projection).toEqual(expected);
  }
  expect(new Set(projections.map((projection) => projection.join('\u0000'))).size).toBe(1);
}

function usageOf(events: readonly StreamEvent[]): readonly unknown[] {
  return events
    .filter((event) => event.type === 'usage')
    .map((event) => (event.type === 'usage' ? event.usage : undefined));
}

function terminalStopReason(events: readonly StreamEvent[]): string | undefined {
  const last = events[events.length - 1];
  return last?.type === 'stop' ? last.reason : undefined;
}

function errorCode(events: readonly StreamEvent[]): string | undefined {
  const last = events[events.length - 1];
  return last?.type === 'error' ? last.error.code : undefined;
}

/** Indexes of UTF-8 continuation bytes: each one splits a code point. */
function continuationBoundaries(bytes: Uint8Array): number[] {
  const boundaries: number[] = [];
  for (let index = 1; index < bytes.length; index += 1) {
    const byte = bytes[index];
    if (byte !== undefined && (byte & 0xc0) === 0x80) {
      boundaries.push(index);
    }
  }
  return boundaries;
}

/** Length of the UTF-8 sequence whose continuation byte is at `index`. */
function sequenceLengthAt(bytes: Uint8Array, index: number): number {
  let start = index;
  while (start > 0) {
    const byte = bytes[start];
    if (byte === undefined || (byte & 0xc0) !== 0x80) {
      break;
    }
    start -= 1;
  }
  const lead = bytes[start] ?? 0;
  if ((lead & 0xf8) === 0xf0) return 4;
  if ((lead & 0xf0) === 0xe0) return 3;
  if ((lead & 0xe0) === 0xc0) return 2;
  return 1;
}

describe('scripted SSE fixtures across the three protocol adapters', () => {
  it('decodes the normal stream to the same normalized sequence where the protocols agree', () => {
    expectAgreement('ok', [
      'start',
      'thinking:pondering',
      `text:Héllo `,
      `text:😀 → done`,
      'stop:stop',
    ]);

    const [openai, anthropic, responses] = PROTOCOLS.map((protocol) =>
      decodeAll(protocol, parseFixture(protocol.name, 'ok')),
    );
    const text = (events: readonly StreamEvent[]): string =>
      events.map((event) => (event.type === 'text-delta' ? event.text : '')).join('');
    expect(text(openai ?? [])).toBe(OK_TEXT);
    expect(text(anthropic ?? [])).toBe(OK_TEXT);
    expect(text(responses ?? [])).toBe(OK_TEXT);
  });

  it('maps usage and stop per protocol without inventing fields', () => {
    const [openai, anthropic, responses] = PROTOCOLS.map((protocol) =>
      decodeAll(protocol, parseFixture(protocol.name, 'ok')),
    );

    expect(usageOf(openai ?? [])).toEqual([
      { input: 11, output: 5, cacheRead: 2, totalTokens: 16 },
    ]);
    expect(usageOf(anthropic ?? [])).toEqual([{ input: 11, cacheRead: 2 }, { output: 5 }]);
    expect(usageOf(responses ?? [])).toEqual([
      { input: 11, output: 5, cacheRead: 2, totalTokens: 16 },
    ]);

    for (const events of [openai, anthropic, responses]) {
      expect(terminalStopReason(events ?? [])).toBe('stop');
      expect((events ?? []).filter((event) => event.type === 'stop')).toHaveLength(1);
    }
  });

  it('terminates a malformed frame as MalformedStream and keeps the deltas before it', () => {
    expectAgreement('malformed', ['start', 'text:partial', 'error:MalformedStream']);

    for (const protocol of PROTOCOLS) {
      const events = decodeAll(protocol, parseFixture(protocol.name, 'malformed'));
      expect(errorCode(events)).toBe('MalformedStream');
      // The trailing valid frame after the failure is ignored.
      expect(events.filter((event) => event.type === 'text-delta')).toHaveLength(1);
      const last = events[events.length - 1];
      expect(last?.type === 'error' && isTransportError(last.error)).toBe(true);
    }
  });

  it('maps an in-stream provider error without carrying its message', () => {
    expectAgreement('error', ['start', 'text:before error', 'error:Network']);

    for (const protocol of PROTOCOLS) {
      const events = decodeAll(protocol, parseFixture(protocol.name, 'error'));
      expect(errorCode(events)).toBe('Network');
      expect(JSON.stringify(events)).not.toContain(PROVIDER_ERROR_MARKER);
      expect(events.filter((event) => event.type === 'error')).toHaveLength(1);
    }
  });

  it.each([401, 404])('maps HTTP %i to HttpStatus carrying only the numeric status', (status) => {
    for (const protocol of PROTOCOLS) {
      const event = protocol.decodeHttpStatus(status);
      expect(event?.type).toBe('error');
      if (event?.type !== 'error') {
        throw new Error('expected an error event');
      }
      expect(event.error.code).toBe('HttpStatus');
      expect(event.error).toMatchObject({ status });
      expect(Object.keys(event.error).sort()).toEqual(['code', 'message', 'status']);
      expect(isTransportError(event.error)).toBe(true);
      expect(JSON.stringify(event)).not.toContain('Unauthorized');
      expect(JSON.stringify(event)).not.toContain('Not Found');
    }
  });

  it('passes 2xx HTTP statuses through to the stream decoder', () => {
    for (const protocol of PROTOCOLS) {
      expect(protocol.decodeHttpStatus(200)).toBeNull();
      expect(protocol.decodeHttpStatus(204)).toBeNull();
    }
  });

  it('aborts mid-stream and ignores the remaining scripted frames', () => {
    for (const protocol of PROTOCOLS) {
      const decoder = protocol.createDecoder();
      const events: StreamEvent[] = [];
      let aborted = false;

      for (const frame of parseFixture(protocol.name, 'cancel')) {
        const produced = decoder.push(frame);
        events.push(...produced);
        if (!aborted && produced.some((event) => event.type === 'text-delta')) {
          events.push(...decoder.abort());
          aborted = true;
        }
      }

      expect(aborted).toBe(true);
      expect(agreement(events)).toEqual(['start', 'text:partial', 'stop:aborted']);
      expect(
        events.some((event) => event.type === 'text-delta' && event.text === 'must not appear'),
      ).toBe(false);
      expect(decoder.finish()).toEqual([]);
    }
  });

  it('splits every multi-byte UTF-8 code point across chunks without changing the stream', () => {
    for (const protocol of PROTOCOLS) {
      const bytes = fixtureBytes(protocol.name, 'ok');
      const whole = decodeAll(protocol, parseEvents([bytes]));
      const boundaries = continuationBoundaries(bytes);

      // The normal stream contains a 2-, a 3- and a 4-byte code point.
      const lengths = new Set(boundaries.map((index) => sequenceLengthAt(bytes, index)));
      expect([...lengths].sort()).toEqual([2, 3, 4]);

      for (const boundary of boundaries) {
        const chunks = [bytes.subarray(0, boundary), bytes.subarray(boundary)];
        expect(decodeAll(protocol, parseEvents(chunks))).toEqual(whole);
      }
    }
  });
});
