/**
 * The versioned vault envelope.
 *
 * The envelope is the only persisted vault metadata. It is a discriminated
 * union on `version` and `keySource`:
 *
 * - `passphrase`: a PBKDF2-HMAC-SHA-256 KEK (salt + iteration count recorded
 *   here) wraps a random 32-byte data key. The data key never leaves memory.
 * - `secure-store`: the data key lives in the platform secure key store under
 *   `keyHandle`; the envelope only records the handle.
 *
 * Both variants carry a verifier: a fixed check value encrypted under the data
 * key. A verifier that does not decrypt to that exact value means the envelope
 * is corrupted, not that the passphrase is wrong.
 *
 * Parsing is fail-closed: an unknown version, an unknown key source, an
 * unknown field, a malformed base64url field, a wrong field length or a KDF
 * iteration count outside the supported range is refused with
 * `VaultCorrupted`. Nothing is coerced or defaulted.
 */
import { VaultCorrupted } from '../errors.js';
import { decodeBase64Url, encodeBase64Url } from './base64url.js';

/** The only envelope version this build understands. */
export const VAULT_ENVELOPE_VERSION = 1 as const;

/** AAD binding the wrapped data key to this envelope purpose and version. */
export const VAULT_WRAP_AAD = 'pi-mobile:vault:v1:wrap' as const;

/** AAD binding the verifier to this envelope purpose and version. */
export const VAULT_VERIFIER_AAD = 'pi-mobile:vault:v1:verifier' as const;

/** The only KDF identifier a v1 passphrase envelope may declare. */
export const VAULT_KDF_ID = 'PBKDF2-HMAC-SHA-256' as const;

/** The iterations used for newly created passphrase envelopes. */
export const VAULT_KDF_ITERATIONS = 600_000 as const;

/** Refuse a stored KDF below this cost: it would be a silent downgrade. */
export const VAULT_KDF_MIN_ITERATIONS = 100_000 as const;

/** Refuse a stored KDF above this cost: it is not a value this build wrote. */
export const VAULT_KDF_MAX_ITERATIONS = 10_000_000 as const;

export const VAULT_SALT_BYTES = 16 as const;
export const VAULT_DATA_KEY_BYTES = 32 as const;
export const VAULT_NONCE_BYTES = 12 as const;
export const VAULT_TAG_BYTES = 16 as const;

/** The fixed value the verifier must decrypt to under the data key. */
export const VAULT_VERIFIER_CHECK_VALUE: Uint8Array = encodeUtf8(
  'pi-mobile:vault:v1:verifier-check',
);

/**
 * Encode text as UTF-8 without a host `TextEncoder`.
 *
 * Neutral modules run on Web, Node and Hermes with only the ES2022 library, so
 * the encoding is done here. Lone surrogates become U+FFFD exactly like
 * `TextEncoder`.
 */
export function encodeUtf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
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

/** An encrypted field as stored in the envelope: base64url strings. */
export interface EnvelopeCiphertext {
  readonly nonce: string;
  readonly ciphertext: string;
  readonly tag: string;
}

/** The wrapped data key, bound to `aad`. */
export interface EnvelopeWrap {
  readonly nonce: string;
  readonly wrappedDataKey: string;
  readonly tag: string;
  readonly aad: typeof VAULT_WRAP_AAD;
}

export interface PassphraseKdf {
  readonly id: typeof VAULT_KDF_ID;
  /** base64url of exactly {@link VAULT_SALT_BYTES} bytes. */
  readonly salt: string;
  readonly iterations: number;
}

export interface PassphraseVaultEnvelope {
  readonly version: typeof VAULT_ENVELOPE_VERSION;
  readonly keySource: 'passphrase';
  readonly kdf: PassphraseKdf;
  readonly wrap: EnvelopeWrap;
  readonly verifier: EnvelopeCiphertext;
}

export interface SecureStoreVaultEnvelope {
  readonly version: typeof VAULT_ENVELOPE_VERSION;
  readonly keySource: 'secure-store';
  readonly keyHandle: string;
  readonly verifier: EnvelopeCiphertext;
}

/**
 * Origin-scoped, non-extractable WebCrypto history key envelope (ADR 0006).
 *
 * The key handle names a non-extractable CryptoKey record in IndexedDB; the
 * envelope stores only the opaque handle and verifier. It is a distinct key
 * class from the passphrase credential vault and never opens a credential.
 */
export interface HistoryKeyVaultEnvelope {
  readonly version: typeof VAULT_ENVELOPE_VERSION;
  readonly keySource: 'history-key';
  readonly keyHandle: string;
  readonly verifier: EnvelopeCiphertext;
}

export type VaultEnvelope =
  PassphraseVaultEnvelope | SecureStoreVaultEnvelope | HistoryKeyVaultEnvelope;

/** Stable key-handle bounds; a handle is an opaque platform key id. */
export const VAULT_KEY_HANDLE_MIN_LENGTH = 1 as const;
export const VAULT_KEY_HANDLE_MAX_LENGTH = 128 as const;
const KEY_HANDLE_PATTERN = /^[A-Za-z0-9._:-]+$/;

function corrupt(): never {
  throw new VaultCorrupted();
}

function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    corrupt();
  }
  return value as Record<string, unknown>;
}

function exactKeys(record: Record<string, unknown>, expected: readonly string[]): void {
  const actual = Object.keys(record).sort();
  const wanted = [...expected].sort();
  if (actual.length !== wanted.length || actual.some((key, index) => key !== wanted[index])) {
    corrupt();
  }
}

function readString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== 'string') {
    corrupt();
  }
  return value;
}

function readNumber(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    corrupt();
  }
  return value;
}

/** Decode one base64url field and insist on its exact byte length. */
function readBytes(
  record: Record<string, unknown>,
  key: string,
  expectedLength?: number,
): Uint8Array {
  const text = readString(record, key);
  let bytes: Uint8Array;
  try {
    bytes = decodeBase64Url(text);
  } catch {
    corrupt();
  }
  if (expectedLength !== undefined && bytes.length !== expectedLength) {
    corrupt();
  }
  if (bytes.length === 0) {
    corrupt();
  }
  return bytes;
}

function parseCiphertext(
  value: unknown,
  ciphertextKey: string,
  expectedLength?: number,
  extraKeys: readonly string[] = [],
) {
  const record = asRecord(value);
  exactKeys(record, ['nonce', ciphertextKey, 'tag', ...extraKeys]);
  readBytes(record, 'nonce', VAULT_NONCE_BYTES);
  readBytes(record, ciphertextKey, expectedLength);
  readBytes(record, 'tag', VAULT_TAG_BYTES);
  return {
    nonce: readString(record, 'nonce'),
    ciphertext: readString(record, ciphertextKey),
    tag: readString(record, 'tag'),
  };
}

function parseVerifier(value: unknown): EnvelopeCiphertext {
  const parsed = parseCiphertext(value, 'ciphertext', VAULT_VERIFIER_CHECK_VALUE.length);
  return parsed;
}

function parseKeyHandle(value: unknown): string {
  if (typeof value !== 'string') {
    corrupt();
  }
  if (
    value.length < VAULT_KEY_HANDLE_MIN_LENGTH ||
    value.length > VAULT_KEY_HANDLE_MAX_LENGTH ||
    !KEY_HANDLE_PATTERN.test(value)
  ) {
    corrupt();
  }
  return value;
}

/**
 * Parse and validate a serialized envelope.
 *
 * Every failure is `VaultCorrupted`; the raw input is never echoed.
 */
export function parseVaultEnvelope(raw: string): VaultEnvelope {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    corrupt();
  }

  const record = asRecord(parsed);
  if (record['version'] !== VAULT_ENVELOPE_VERSION) {
    corrupt();
  }
  const keySource = record['keySource'];

  if (keySource === 'passphrase') {
    exactKeys(record, ['version', 'keySource', 'kdf', 'wrap', 'verifier']);

    const kdf = asRecord(record['kdf']);
    exactKeys(kdf, ['id', 'salt', 'iterations']);
    if (readString(kdf, 'id') !== VAULT_KDF_ID) {
      corrupt();
    }
    readBytes(kdf, 'salt', VAULT_SALT_BYTES);
    const iterations = readNumber(kdf, 'iterations');
    if (iterations < VAULT_KDF_MIN_ITERATIONS || iterations > VAULT_KDF_MAX_ITERATIONS) {
      corrupt();
    }

    const wrap = asRecord(record['wrap']);
    exactKeys(wrap, ['nonce', 'wrappedDataKey', 'tag', 'aad']);
    if (readString(wrap, 'aad') !== VAULT_WRAP_AAD) {
      corrupt();
    }
    parseCiphertext(wrap, 'wrappedDataKey', VAULT_DATA_KEY_BYTES, ['aad']);

    return {
      version: VAULT_ENVELOPE_VERSION,
      keySource: 'passphrase',
      kdf: {
        id: VAULT_KDF_ID,
        salt: readString(kdf, 'salt'),
        iterations,
      },
      wrap: {
        nonce: readString(wrap, 'nonce'),
        wrappedDataKey: readString(wrap, 'wrappedDataKey'),
        tag: readString(wrap, 'tag'),
        aad: VAULT_WRAP_AAD,
      },
      verifier: parseVerifier(record['verifier']),
    };
  }

  if (keySource === 'secure-store') {
    exactKeys(record, ['version', 'keySource', 'keyHandle', 'verifier']);
    return {
      version: VAULT_ENVELOPE_VERSION,
      keySource: 'secure-store',
      keyHandle: parseKeyHandle(record['keyHandle']),
      verifier: parseVerifier(record['verifier']),
    };
  }

  if (keySource === 'history-key') {
    exactKeys(record, ['version', 'keySource', 'keyHandle', 'verifier']);
    return {
      version: VAULT_ENVELOPE_VERSION,
      keySource: 'history-key',
      keyHandle: parseKeyHandle(record['keyHandle']),
      verifier: parseVerifier(record['verifier']),
    };
  }

  corrupt();
}

/** Serialize an envelope. Field order is fixed by construction. */
export function serializeVaultEnvelope(envelope: VaultEnvelope): string {
  if (envelope.keySource === 'passphrase') {
    return JSON.stringify({
      version: envelope.version,
      keySource: envelope.keySource,
      kdf: {
        id: envelope.kdf.id,
        salt: envelope.kdf.salt,
        iterations: envelope.kdf.iterations,
      },
      wrap: {
        nonce: envelope.wrap.nonce,
        wrappedDataKey: envelope.wrap.wrappedDataKey,
        tag: envelope.wrap.tag,
        aad: envelope.wrap.aad,
      },
      verifier: {
        nonce: envelope.verifier.nonce,
        ciphertext: envelope.verifier.ciphertext,
        tag: envelope.verifier.tag,
      },
    });
  }
  return JSON.stringify({
    version: envelope.version,
    keySource: envelope.keySource,
    keyHandle: envelope.keyHandle,
    verifier: {
      nonce: envelope.verifier.nonce,
      ciphertext: envelope.verifier.ciphertext,
      tag: envelope.verifier.tag,
    },
  });
}

/** Encode an encrypted port result into its stored envelope form. */
export function encodeEnvelopeCiphertext(record: {
  readonly nonce: Uint8Array;
  readonly ciphertext: Uint8Array;
  readonly tag: Uint8Array;
}): EnvelopeCiphertext {
  return {
    nonce: encodeBase64Url(record.nonce),
    ciphertext: encodeBase64Url(record.ciphertext),
    tag: encodeBase64Url(record.tag),
  };
}

/** Decode a validated envelope field back into port bytes. */
export function decodeEnvelopeCiphertext(field: EnvelopeCiphertext): {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
} {
  return {
    nonce: decodeBase64Url(field.nonce),
    ciphertext: decodeBase64Url(field.ciphertext),
    tag: decodeBase64Url(field.tag),
  };
}

/** Decode the wrapped data key field back into port bytes. */
export function decodeEnvelopeWrap(wrap: EnvelopeWrap): {
  nonce: Uint8Array;
  ciphertext: Uint8Array;
  tag: Uint8Array;
} {
  return {
    nonce: decodeBase64Url(wrap.nonce),
    ciphertext: decodeBase64Url(wrap.wrappedDataKey),
    tag: decodeBase64Url(wrap.tag),
  };
}
