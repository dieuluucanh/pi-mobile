/**
 * Incremental, fatal UTF-8 decoding without a host `TextDecoder`.
 *
 * Portable modules run with only the ES2022 library on Web, Node and Hermes,
 * and the repository deliberately avoids host text decoders. This decoder is
 * modeled on the existing byte-decoding pattern (storage's `decodeUtf8` and
 * `pi/text.ts`) but is *fatal* rather than fail-safe: an invalid sequence is a
 * typed `MalformedStream` failure, never U+FFFD. A replacement character is
 * only ever produced by decoding the valid bytes `EF BF BD`.
 *
 * State between chunks is one code point plus at most three expected
 * continuation bytes, so a chunk can split a sequence anywhere, including
 * inside a four-byte code point.
 */

import { createTransportError, type TransportFailure } from './errors.js';

/** Largest number of bytes the decoder may hold between chunks. */
export const MAX_PENDING_UTF8_BYTES = 3;

/**
 * A decode result. A failure still carries the text decoded before the
 * invalid byte so a caller can process complete lines and then stop.
 */
export type Utf8DecodeResult =
  | { readonly ok: true; readonly text: string }
  | { readonly ok: false; readonly error: TransportFailure; readonly text: string };

const MALFORMED_STREAM: TransportFailure = createTransportError('MalformedStream');

/** True for a UTF-8 continuation byte (`10xxxxxx`). */
function isContinuation(byte: number): boolean {
  return (byte & 0xc0) === 0x80;
}

function isSurrogate(codePoint: number): boolean {
  return codePoint >= 0xd800 && codePoint <= 0xdfff;
}

export class Utf8Decoder {
  private codePoint = 0;
  private continuationBytes = 0;
  private minimumCodePoint = 0;
  private failure: TransportFailure | null = null;
  private finished = false;

  /**
   * Expected continuation bytes held for the next chunk (always 0..3).
   * A truncated sequence at `finish()` is a failure, not a replacement.
   */
  get pendingBytes(): number {
    return this.continuationBytes;
  }

  push(chunk: Uint8Array): Utf8DecodeResult {
    if (this.failure !== null) {
      return { ok: false, error: this.failure, text: '' };
    }
    if (this.finished) {
      throw new Error('The UTF-8 decoder is already finished.');
    }

    let text = '';
    for (const byte of chunk) {
      if (this.continuationBytes === 0) {
        if (byte < 0x80) {
          text += String.fromCharCode(byte);
          continue;
        }
        if ((byte & 0xe0) === 0xc0) {
          this.beginCodePoint(byte & 0x1f, 1, 0x80);
          continue;
        }
        if ((byte & 0xf0) === 0xe0) {
          this.beginCodePoint(byte & 0x0f, 2, 0x800);
          continue;
        }
        if ((byte & 0xf8) === 0xf0) {
          this.beginCodePoint(byte & 0x07, 3, 0x10000);
          continue;
        }
        // A stray continuation byte or an invalid lead (0xF8..0xFF).
        return this.fail(text);
      }

      if (!isContinuation(byte)) {
        return this.fail(text);
      }
      this.codePoint = (this.codePoint << 6) | (byte & 0x3f);
      this.continuationBytes -= 1;
      if (this.continuationBytes !== 0) {
        continue;
      }

      const codePoint = this.codePoint;
      if (
        codePoint < this.minimumCodePoint || // overlong encoding
        codePoint > 0x10ffff || // beyond the Unicode range
        isSurrogate(codePoint) // UTF-16 surrogate half
      ) {
        return this.fail(text);
      }
      text += String.fromCodePoint(codePoint);
    }

    return { ok: true, text };
  }

  /**
   * End the stream. A sequence still waiting for continuation bytes is
   * `MalformedStream`; otherwise nothing is left to emit.
   */
  finish(): Utf8DecodeResult {
    if (this.failure !== null) {
      return { ok: false, error: this.failure, text: '' };
    }
    this.finished = true;
    if (this.continuationBytes !== 0) {
      return this.fail('');
    }
    return { ok: true, text: '' };
  }

  private beginCodePoint(codePoint: number, continuationBytes: number, minimum: number): void {
    this.codePoint = codePoint;
    this.continuationBytes = continuationBytes;
    this.minimumCodePoint = minimum;
  }

  private fail(text: string): Utf8DecodeResult {
    this.failure = MALFORMED_STREAM;
    this.codePoint = 0;
    this.continuationBytes = 0;
    return { ok: false, error: MALFORMED_STREAM, text };
  }
}
