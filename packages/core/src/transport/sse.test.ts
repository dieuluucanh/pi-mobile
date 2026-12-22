import { describe, expect, it } from 'vitest';

import type { TransportError } from './errors.js';
import { SseParser, type SseBudget, type SseEvent } from './sse.js';

/** Minimal test-local UTF-8 encoder: the product code never uses a host codec. */
function encode(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of text) {
    const codePoint = character.codePointAt(0);
    if (codePoint === undefined) {
      throw new Error('empty character');
    }
    if (codePoint < 0x80) {
      bytes.push(codePoint);
    } else if (codePoint < 0x800) {
      bytes.push(0xc0 | (codePoint >> 6), 0x80 | (codePoint & 0x3f));
    } else if (codePoint < 0x10000) {
      bytes.push(
        0xe0 | (codePoint >> 12),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    } else {
      bytes.push(
        0xf0 | (codePoint >> 18),
        0x80 | ((codePoint >> 12) & 0x3f),
        0x80 | ((codePoint >> 6) & 0x3f),
        0x80 | (codePoint & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

function concat(...parts: readonly Uint8Array[]): Uint8Array {
  const length = parts.reduce((total, part) => total + part.length, 0);
  const result = new Uint8Array(length);
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function createParser(overrides: Partial<SseBudget> = {}): SseParser {
  return new SseParser({
    maxEventBytes: 1024,
    maxBufferedBytes: 4096,
    maxEvents: 100,
    ...overrides,
  });
}

interface FeedResult {
  readonly events: SseEvent[];
  readonly error: TransportError | null;
}

function feed(parser: SseParser, chunks: readonly Uint8Array[]): FeedResult {
  const events: SseEvent[] = [];
  for (const chunk of chunks) {
    const result = parser.push(chunk);
    events.push(...result.events);
    if (result.error !== null) {
      return { events, error: result.error };
    }
  }
  return { events, error: parser.finish().error };
}

function feedText(text: string, overrides: Partial<SseBudget> = {}): FeedResult {
  return feed(createParser(overrides), [encode(text)]);
}

describe('SseParser framing', () => {
  it('dispatches only on a blank line', () => {
    const parser = createParser();
    const first = parser.push(encode('data: hello\n'));
    expect(first.events).toEqual([]);
    expect(first.error).toBeNull();

    const second = parser.push(encode('\n'));
    expect(second.events).toEqual([{ data: 'hello' }]);
    expect(second.error).toBeNull();
  });

  it('accepts CRLF, LF and lone CR line endings', () => {
    expect(feedText('data: a\r\n\r\n').events).toEqual([{ data: 'a' }]);
    expect(feedText('data: b\n\n').events).toEqual([{ data: 'b' }]);
    expect(feedText('data: c\r\r').events).toEqual([{ data: 'c' }]);
    expect(feedText('data: d\r\ndata: e\r\n\r\n').events).toEqual([{ data: 'd\ne' }]);
  });

  it('treats a CRLF split across chunks as one terminator', () => {
    const parser = createParser();
    const result = feed(parser, [encode('data: a\r'), encode('\r\ndata: b\r\n\r\n')]);
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'a' }, { data: 'b' }]);
  });

  it('joins multi-line data with LF', () => {
    expect(feedText('data: line one\ndata: line two\ndata: line three\n\n').events).toEqual([
      { data: 'line one\nline two\nline three' },
    ]);
  });

  it('ignores comments, keep-alives, retry and unknown fields', () => {
    const result = feedText(': keep-alive\nretry: 1000\nunknown: value\ndata: x\n\n');
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'x' }]);
  });

  it('carries event and id, resets the event name and keeps the last id', () => {
    const result = feedText('event: delta\nid: 7\ndata: a\n\ndata: b\n\n');
    expect(result.events).toEqual([
      { event: 'delta', id: '7', data: 'a' },
      { id: '7', data: 'b' },
    ]);
  });

  it('ignores an id containing NUL', () => {
    expect(feedText('id: 1\0x\ndata: a\n\n').events).toEqual([{ data: 'a' }]);
  });

  it('does not dispatch an event without a data line', () => {
    expect(feedText('event: ping\n\n').events).toEqual([]);
    expect(feedText('id: 3\n\n').events).toEqual([]);
  });

  it('removes exactly one leading space from a value', () => {
    expect(feedText('data:  two\n\n').events).toEqual([{ data: ' two' }]);
    expect(feedText('data:no-space\n\n').events).toEqual([{ data: 'no-space' }]);
    expect(feedText('data\n\n').events).toEqual([{ data: '' }]);
  });

  it('decodes a code point split across chunks', () => {
    const parser = createParser();
    const result = feed(parser, [
      concat(encode('data: '), Uint8Array.from([0xf0, 0x9f])),
      concat(Uint8Array.from([0x98, 0x80]), encode('\n\n')),
    ]);
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: '😀' }]);
  });

  it('decodes byte-by-byte input', () => {
    const bytes = encode('data: é😀\n\n');
    const chunks = Array.from(bytes, (_, index) => bytes.subarray(index, index + 1));
    const result = feed(createParser(), chunks);
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'é😀' }]);
  });

  it('returns several events from one chunk in order', () => {
    expect(feedText('data: 1\n\ndata: 2\n\ndata: 3\n\n').events).toEqual([
      { data: '1' },
      { data: '2' },
      { data: '3' },
    ]);
  });
});

describe('SseParser incomplete tail', () => {
  it('never dispatches a partial line or an undispatched event', () => {
    expect(feed(createParser(), [encode('data: tail')])).toEqual({ events: [], error: null });
    expect(feed(createParser(), [encode('data: tail\n')])).toEqual({ events: [], error: null });

    const result = feed(createParser(), [encode('data: done\n\ndata: tail\n')]);
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'done' }]);
  });

  it('rejects a truncated UTF-8 tail at finish', () => {
    const parser = createParser();
    const pushed = parser.push(concat(encode('data: '), Uint8Array.from([0xe2, 0x82])));
    expect(pushed.events).toEqual([]);
    expect(pushed.error).toBeNull();

    const end = parser.finish();
    expect(end.error?.code).toBe('MalformedStream');
  });

  it('rejects invalid UTF-8 as MalformedStream, keeping the valid prefix', () => {
    const parser = createParser();
    const result = parser.push(concat(encode('data: a\n\n'), Uint8Array.from([0xff])));
    expect(result.events).toEqual([{ data: 'a' }]);
    expect(result.error?.code).toBe('MalformedStream');
  });

  it('refuses further chunks after a failure', () => {
    const failing = createParser({ maxEvents: 0 });
    const failure = failing.push(encode('data: a\n\n'));
    expect(failure.error?.code).toBe('ResponseTooLarge');

    const repeated = failing.push(encode('data: b\n\n'));
    expect(repeated.events).toEqual([]);
    expect(repeated.error?.code).toBe('ResponseTooLarge');
    expect(failing.finish().error?.code).toBe('ResponseTooLarge');
  });

  it('refuses a push after finish', () => {
    const parser = createParser();
    parser.finish();
    expect(() => parser.push(encode('data: a\n\n'))).toThrow();
  });
});

describe('SseParser budgets', () => {
  it('allows exactly maxEventBytes and refuses one more', () => {
    const exact = feedText('data: abcd\n\n', { maxEventBytes: 4 });
    expect(exact.error).toBeNull();
    expect(exact.events).toEqual([{ data: 'abcd' }]);

    const over = feedText('data: abcde\n\n', { maxEventBytes: 4 });
    expect(over.events).toEqual([]);
    expect(over.error?.code).toBe('ResponseTooLarge');
  });

  it('counts the LF separators between data lines', () => {
    // 'ab\ncd' is 5 UTF-8 bytes.
    expect(feedText('data: ab\ndata: cd\n\n', { maxEventBytes: 5 }).error).toBeNull();
    expect(feedText('data: ab\ndata: cd\n\n', { maxEventBytes: 4 }).error?.code).toBe(
      'ResponseTooLarge',
    );
  });

  it('counts multi-byte data in UTF-8 bytes', () => {
    // '😀' is 4 UTF-8 bytes.
    expect(feedText('data: 😀\n\n', { maxEventBytes: 4 }).error).toBeNull();
    expect(feedText('data: 😀\n\n', { maxEventBytes: 3 }).error?.code).toBe('ResponseTooLarge');
  });

  it('refuses a stream that buffers more than maxBufferedBytes', () => {
    const result = feedText('data: abcdefghij', { maxBufferedBytes: 8 });
    expect(result.events).toEqual([]);
    expect(result.error?.code).toBe('ResponseTooLarge');
  });

  it('resets the buffered-byte count at every dispatch', () => {
    const result = feedText('data: a\n\ndata: b\n\n', { maxBufferedBytes: 20 });
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'a' }, { data: 'b' }]);
  });

  it('allows exactly maxBufferedBytes for one event', () => {
    // 'data: a\n\n' is 9 bytes; the blank-line newline triggers the dispatch.
    expect(feedText('data: a\n\n', { maxBufferedBytes: 9 }).error).toBeNull();
    expect(feedText('data: a\n\n', { maxBufferedBytes: 8 }).error?.code).toBe('ResponseTooLarge');
  });

  it('refuses more than maxEvents, returning the events before it', () => {
    const result = feedText('data: a\n\ndata: b\n\n', { maxEvents: 1 });
    expect(result.events).toEqual([{ data: 'a' }]);
    expect(result.error?.code).toBe('ResponseTooLarge');
  });

  it('allows exactly maxEvents', () => {
    const result = feedText('data: a\n\ndata: b\n\n', { maxEvents: 2 });
    expect(result.error).toBeNull();
    expect(result.events).toHaveLength(2);
  });

  it('refuses the first event when maxEvents is zero', () => {
    expect(feedText('data: a\n\n', { maxEvents: 0 }).error?.code).toBe('ResponseTooLarge');
  });

  it('does not count events without data against maxEvents', () => {
    const result = feedText('event: ping\n\ndata: a\n\n', { maxEvents: 1 });
    expect(result.error).toBeNull();
    expect(result.events).toEqual([{ data: 'a' }]);
  });

  it('refuses an invalid budget as a caller bug', () => {
    for (const budget of [
      { maxEventBytes: -1, maxBufferedBytes: 1, maxEvents: 1 },
      { maxEventBytes: 1, maxBufferedBytes: 1.5, maxEvents: 1 },
      { maxEventBytes: 1, maxBufferedBytes: 1, maxEvents: Number.NaN },
    ]) {
      expect(() => new SseParser(budget)).toThrow(RangeError);
    }
  });
});
