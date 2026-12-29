/**
 * Strict portable UTF-8 encode/decode for import/export text entries.
 *
 * No TextEncoder/TextDecoder or Buffer is assumed. Decoding is fatal: invalid
 * sequences, overlong encodings, surrogates and truncated code points are
 * refused instead of replaced, so damaged archives never import silently.
 */
export function encodeUtf8Strict(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (next - 0xdc00);
        index += 1;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd;
    }
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

export type StrictUtf8DecodeResult =
  | { readonly ok: true; readonly value: string }
  | { readonly ok: false; readonly code: 'invalid-utf8' };

export function decodeUtf8Strict(bytes: Uint8Array): StrictUtf8DecodeResult {
  let text = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index]!;
    index += 1;
    if (first < 0x80) {
      text += String.fromCharCode(first);
      continue;
    }
    let codePoint: number;
    let continuation: number;
    let min: number;
    if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      continuation = 1;
      min = 0x80;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      continuation = 2;
      min = 0x800;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      continuation = 3;
      min = 0x10000;
    } else {
      return { ok: false, code: 'invalid-utf8' };
    }
    if (index + continuation > bytes.length) {
      return { ok: false, code: 'invalid-utf8' };
    }
    for (let offset = 0; offset < continuation; offset += 1) {
      const next = bytes[index]!;
      index += 1;
      if ((next & 0xc0) !== 0x80) {
        return { ok: false, code: 'invalid-utf8' };
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (codePoint < min || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      return { ok: false, code: 'invalid-utf8' };
    }
    text += String.fromCodePoint(codePoint);
  }
  return { ok: true, value: text };
}
