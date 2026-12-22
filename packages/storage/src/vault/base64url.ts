/**
 * Neutral, unpadded base64url (RFC 4648 §5).
 *
 * This helper is deliberately dependency-free and platform-free: it does not
 * touch `Buffer`, `btoa`/`atob`, `TextEncoder` or any other host API, so the
 * same bytes encode identically on Web, Node and Hermes. It is used for the
 * envelope salt and every encoded envelope field.
 */

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

/** Reverse lookup; `-1` marks a character outside the base64url alphabet. */
const LOOKUP: readonly number[] = (() => {
  const table = new Array<number>(128).fill(-1);
  for (let index = 0; index < ALPHABET.length; index += 1) {
    table[ALPHABET.charCodeAt(index)] = index;
  }
  return table;
})();

/** Encode bytes as unpadded base64url. */
export function encodeBase64Url(bytes: Uint8Array): string {
  let output = '';
  let index = 0;

  for (; index + 2 < bytes.length; index += 3) {
    const value = (bytes[index]! << 16) | (bytes[index + 1]! << 8) | bytes[index + 2]!;
    output +=
      ALPHABET[(value >> 18) & 63]! +
      ALPHABET[(value >> 12) & 63]! +
      ALPHABET[(value >> 6) & 63]! +
      ALPHABET[value & 63]!;
  }

  const remaining = bytes.length - index;
  if (remaining === 1) {
    const value = bytes[index]! << 16;
    output += ALPHABET[(value >> 18) & 63]! + ALPHABET[(value >> 12) & 63]!;
  } else if (remaining === 2) {
    const value = (bytes[index]! << 16) | (bytes[index + 1]! << 8);
    output +=
      ALPHABET[(value >> 18) & 63]! + ALPHABET[(value >> 12) & 63]! + ALPHABET[(value >> 6) & 63]!;
  }

  return output;
}

/**
 * Decode unpadded base64url.
 *
 * Refuses padding, any character outside the alphabet and non-canonical
 * trailing bits, so a malformed field is never silently coerced into bytes.
 * An empty string decodes to empty bytes.
 */
export function decodeBase64Url(text: string): Uint8Array {
  if (text.length % 4 === 1) {
    throw new TypeError('Invalid base64url length.');
  }

  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code >= LOOKUP.length || LOOKUP[code] === -1) {
      throw new TypeError('Invalid base64url character.');
    }
  }

  const output = new Uint8Array(Math.floor((text.length * 6) / 8));
  let buffer = 0;
  let bits = 0;
  let offset = 0;

  for (let index = 0; index < text.length; index += 1) {
    buffer = (buffer << 6) | LOOKUP[text.charCodeAt(index)]!;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      output[offset] = (buffer >> bits) & 0xff;
      offset += 1;
    }
  }

  // Any leftover bits must be zero: `Zh` decodes to the same byte as `Zg` but
  // is not the canonical encoding and is refused.
  if (bits > 0 && (buffer & ((1 << bits) - 1)) !== 0) {
    throw new TypeError('Non-canonical base64url trailing bits.');
  }

  return output;
}
