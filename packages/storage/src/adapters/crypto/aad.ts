/**
 * Canonical additional-authenticated-data encoding shared by every crypto
 * adapter.
 *
 * The encoding is one fixed domain tag followed by length-prefixed fields, so
 * two different field tuples can never collide:
 *
 * `uint32be(len(field)) || utf8(field)` for
 * `[domain, kind, id, decimal(revision)]`, in that order.
 *
 * Lengths are 4-byte big-endian counts of UTF-8 bytes. `revision` is a
 * non-negative safe integer written as its canonical decimal string, which
 * keeps the encoding stable across platforms and independent of number width.
 */
import { encodeUtf8 } from '../../vault/envelope.js';

/** The only domain tag this build writes. */
export const AAD_DOMAIN = 'pi-mobile' as const;

export interface AadInput {
  readonly domain: typeof AAD_DOMAIN;
  readonly kind: string;
  readonly id: string;
  readonly revision: number;
}

function writeLength(target: number[], length: number): void {
  if (!Number.isSafeInteger(length) || length < 0 || length > 0xffffffff) {
    throw new RangeError('The AAD field is too long.');
  }
  target.push((length >>> 24) & 0xff, (length >>> 16) & 0xff, (length >>> 8) & 0xff, length & 0xff);
}

function writeField(target: number[], value: string): void {
  const bytes = encodeUtf8(value);
  writeLength(target, bytes.length);
  for (const byte of bytes) {
    target.push(byte);
  }
}

/**
 * Encode the canonical AAD bytes for one versioned record.
 *
 * The domain is fixed: any other value is refused instead of being folded into
 * a different tag. The revision must be a non-negative safe integer.
 */
export function encodeAad(input: AadInput): Uint8Array {
  if (input.domain !== AAD_DOMAIN) {
    throw new RangeError('The AAD domain is not supported.');
  }
  if (!Number.isSafeInteger(input.revision) || input.revision < 0) {
    throw new RangeError('The AAD revision is not a non-negative safe integer.');
  }

  const bytes: number[] = [];
  writeField(bytes, input.domain);
  writeField(bytes, input.kind);
  writeField(bytes, input.id);
  writeField(bytes, String(input.revision));
  return Uint8Array.from(bytes);
}
