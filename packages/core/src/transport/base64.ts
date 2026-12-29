/**
 * Pure RFC 4648 base64 encoder for inline attachment data.
 *
 * No host `btoa`/`Buffer` dependency: the same bytes encode identically on
 * Web, Node and Hermes. Decoding is intentionally not provided in product
 * code; the loopback fake provider decodes only its own test payloads.
 */
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

export function encodeBase64(bytes: Uint8Array): string {
  if (bytes.length === 0) {
    return '';
  }
  let output = '';
  for (let index = 0; index < bytes.length; index += 3) {
    const byte0 = bytes[index]!;
    const byte1 = index + 1 < bytes.length ? bytes[index + 1] : undefined;
    const byte2 = index + 2 < bytes.length ? bytes[index + 2] : undefined;
    const triplet = (byte0 << 16) | ((byte1 ?? 0) << 8) | (byte2 ?? 0);
    output += ALPHABET[(triplet >>> 18) & 0x3f]!;
    output += ALPHABET[(triplet >>> 12) & 0x3f]!;
    output += byte1 === undefined ? '=' : ALPHABET[(triplet >>> 6) & 0x3f]!;
    output += byte2 === undefined ? '=' : ALPHABET[triplet & 0x3f]!;
  }
  return output;
}
