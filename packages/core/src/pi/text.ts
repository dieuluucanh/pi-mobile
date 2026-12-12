/**
 * Portable UTF-8 byte accounting.
 *
 * No `TextEncoder` or Buffer is assumed: the core build has no Node or DOM
 * ambient types. A lone surrogate (possible only through a `\uD800`-style JSON
 * escape) is counted as the three-byte replacement form that strict UTF-8
 * encoders emit, so a decoded string and its source escape cannot disagree
 * about size by accident.
 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      // Includes lone low surrogates and every other BMP code point.
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * True as soon as the UTF-8 length would exceed `limit`.
 *
 * Stops counting at the first excess byte, so a caller can reject an oversized
 * payload without measuring or retaining the rest of it.
 */
export function utf8ByteLengthExceeds(text: string, limit: number): boolean {
  if (limit < 0) {
    return true;
  }
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
    if (bytes > limit) {
      return true;
    }
  }
  return false;
}
