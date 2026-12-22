import { describe, expect, it } from 'vitest';

import { MAX_PENDING_UTF8_BYTES, Utf8Decoder } from './utf8.js';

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

function decode(...chunks: readonly Uint8Array[]): string {
  const decoder = new Utf8Decoder();
  let text = '';
  for (const chunk of chunks) {
    const result = decoder.push(chunk);
    expect(result.ok).toBe(true);
    if (result.ok) {
      text += result.text;
    }
  }
  const end = decoder.finish();
  expect(end.ok).toBe(true);
  if (end.ok) {
    text += end.text;
  }
  return text;
}

/** Push raw bytes and require a MalformedStream failure at push or finish. */
function expectMalformed(bytes: readonly number[]): void {
  const decoder = new Utf8Decoder();
  const result = decoder.push(Uint8Array.from(bytes));
  if (!result.ok) {
    expect(result.error.code).toBe('MalformedStream');
    expect(result.text).not.toContain('\uFFFD');
    return;
  }
  const end = decoder.finish();
  expect(end.ok).toBe(false);
  if (!end.ok) {
    expect(end.error.code).toBe('MalformedStream');
  }
}

describe('Utf8Decoder', () => {
  it('decodes ASCII and multi-byte text in one chunk', () => {
    expect(decode(encode('hello'))).toBe('hello');
    expect(decode(encode('héllo wörld'))).toBe('héllo wörld');
    expect(decode(encode('日本語'))).toBe('日本語');
    expect(decode(encode('😀🚀'))).toBe('😀🚀');
  });

  it('decodes the same text when every code point is split across chunks', () => {
    const text = 'aé日本語😀z';
    const bytes = encode(text);
    const chunks = Array.from(bytes, (_, index) => bytes.subarray(index, index + 1));
    expect(decode(...chunks)).toBe(text);
  });

  it('splits a four-byte code point and never buffers more than three bytes', () => {
    const decoder = new Utf8Decoder();
    const bytes = encode('😀');
    expect([...bytes]).toEqual([0xf0, 0x9f, 0x98, 0x80]);

    let text = '';
    const pending: number[] = [];
    for (let index = 0; index < bytes.length; index += 1) {
      const result = decoder.push(bytes.subarray(index, index + 1));
      expect(result.ok).toBe(true);
      if (result.ok) {
        text += result.text;
      }
      pending.push(decoder.pendingBytes);
      expect(decoder.pendingBytes).toBeLessThanOrEqual(MAX_PENDING_UTF8_BYTES);
    }
    expect(pending).toEqual([3, 2, 1, 0]);
    expect(text).toBe('😀');
    expect(decoder.finish().ok).toBe(true);
  });

  it('rejects a truncated sequence at the end of the stream', () => {
    for (const bytes of [
      [0xe2],
      [0xe2, 0x82],
      [0xf0],
      [0xf0, 0x9f],
      [0xf0, 0x9f, 0x98],
    ]) {
      const decoder = new Utf8Decoder();
      const result = decoder.push(Uint8Array.from(bytes));
      expect(result.ok).toBe(true);
      const end = decoder.finish();
      expect(end.ok).toBe(false);
      if (!end.ok) {
        expect(end.error.code).toBe('MalformedStream');
      }
    }
  });

  it('rejects overlong encodings', () => {
    expectMalformed([0xc0, 0x80]);
    expectMalformed([0xc1, 0xbf]);
    expectMalformed([0xe0, 0x80, 0x80]);
    expectMalformed([0xe0, 0x9f, 0xbf]);
    expectMalformed([0xf0, 0x80, 0x80, 0x80]);
    expectMalformed([0xf0, 0x8f, 0xbf, 0xbf]);
  });

  it('rejects surrogate halves', () => {
    expectMalformed([0xed, 0xa0, 0x80]); // U+D800
    expectMalformed([0xed, 0xaf, 0xbf]); // U+DBFF
    expectMalformed([0xed, 0xb0, 0x80]); // U+DC00
    expectMalformed([0xed, 0xbf, 0xbf]); // U+DFFF
  });

  it('rejects code points beyond the Unicode range', () => {
    expectMalformed([0xf4, 0x90, 0x80, 0x80]); // U+110000
    expectMalformed([0xf5, 0x80, 0x80, 0x80]);
    expectMalformed([0xf7, 0xbf, 0xbf, 0xbf]);
  });

  it('rejects invalid lead bytes and stray continuation bytes', () => {
    expectMalformed([0x80]);
    expectMalformed([0xbf]);
    expectMalformed([0xf8, 0x80, 0x80, 0x80]);
    expectMalformed([0xff]);
  });

  it('rejects a bad continuation byte', () => {
    expectMalformed([0xe2, 0x28, 0xa1]);
    expectMalformed([0xf0, 0x9f, 0x41]);
  });

  it('never emits a replacement character for invalid input', () => {
    const decoder = new Utf8Decoder();
    const result = decoder.push(Uint8Array.from([0x61, 0xff, 0x62]));
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.text).toBe('a');
      expect(result.text).not.toContain('\uFFFD');
    }

    // A literal U+FFFD is a valid code point, not a replacement.
    expect(decode(encode('\uFFFD'))).toBe('\uFFFD');
  });

  it('keeps decoding after a clean chunk boundary but not after a failure', () => {
    const decoder = new Utf8Decoder();
    const first = decoder.push(encode('hé'));
    expect(first).toEqual({ ok: true, text: 'hé' });
    const failure = decoder.push(Uint8Array.from([0xff]));
    expect(failure.ok).toBe(false);

    const repeated = decoder.push(encode('x'));
    expect(repeated.ok).toBe(false);
    if (!repeated.ok) {
      expect(repeated.error.code).toBe('MalformedStream');
    }
    expect(decoder.finish().ok).toBe(false);
  });

  it('is finished once and refuses a later push', () => {
    const decoder = new Utf8Decoder();
    expect(decoder.finish().ok).toBe(true);
    expect(decoder.finish().ok).toBe(true);
    expect(() => decoder.push(encode('x'))).toThrow();
  });
});
