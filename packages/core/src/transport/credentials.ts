/**
 * Secret source port and provider credential resolution (F2 Step 5).
 *
 * A provider document never carries a credential value: its credential slots
 * hold an opaque `SecretRef`. Resolution reads the referenced bytes from an
 * injected `SecretSource` (the vault adapter lives outside core), turns them
 * into request headers, and zero-fills the byte buffer it was given.
 *
 * Honest guarantee: the credential bytes stay in a `Uint8Array` until the
 * header string is constructed, then that buffer is zero-filled. The header
 * string itself is immutable and cannot be zeroized; this module does not
 * claim otherwise. No secret or ref is ever returned in a record, error,
 * log or diagnostic: the only enumerable field of a resolved record is the
 * list of header names, and header values are non-enumerable so serializing
 * the record cannot leak them. The transport reaches them explicitly.
 */

import type { ProviderDocument, ProviderProtocol } from '../contracts/index.js';
import { isSecretRef, type SecretRef } from '../security/secret-ref.js';
import { createTransportError, type TransportFailure } from './errors.js';
import { Utf8Decoder } from './utf8.js';

/**
 * The narrow port through which resolved credential bytes are read.
 *
 * `read` receives an app-issued opaque reference and returns the credential
 * bytes. It may reject for an unknown or unreadable reference; the resolver
 * maps every failure to the same typed `MissingSecret` failure and never
 * forwards the source's message.
 */
export interface SecretSource {
  read(ref: SecretRef): Promise<Uint8Array>;
}

/**
 * Resolved request credentials.
 *
 * `headerNames` is the only enumerable field and contains no secret. `headers`
 * holds the header values for the transport only; it is defined as a
 * non-enumerable own property so `JSON.stringify` and record spreads never
 * carry a credential.
 */
export interface ProviderCredentials {
  /** Lowercase header names that will be sent. Safe to log. */
  readonly headerNames: readonly string[];
  /** Header values. Transport-only; deliberately non-enumerable. */
  readonly headers: Readonly<Record<string, string>>;
}

/** A resolution either yields transport-only credentials or one typed failure. */
export type ResolveProviderCredentialsResult =
  | { readonly ok: true; readonly credentials: ProviderCredentials }
  | { readonly ok: false; readonly error: TransportFailure };

/**
 * Declared credential slots, in documented precedence order.
 *
 * The first *present* slot wins. A present slot that is not a valid
 * `SecretRef` is refused rather than skipped: a malformed credential surface
 * must never fall through to a different secret.
 */
type SlotName =
  | 'headers.authorization'
  | "headers['x-api-key']"
  | 'options.apikey'
  | 'options.api_key'
  | 'credentials.apiKey'
  | 'credentials.api_key';

type ExplicitHeader = 'authorization' | 'x-api-key';

interface CredentialSlot {
  readonly name: SlotName;
  readonly value: unknown;
  readonly explicitHeader?: ExplicitHeader;
}

/**
 * Marker for an own accessor-backed declared slot: the property is present but
 * its getter is never invoked. It is deliberately not `undefined`, so the
 * resolver refuses the slot instead of treating it as absent and falling
 * through to a lower-precedence secret.
 */
const ACCESSOR_BACKED = Symbol('accessor-backed');

/**
 * Read an own data property by case-insensitive name without invoking an
 * accessor. Parsed provider documents are plain data, but the resolver is a
 * security boundary and a hand-built record must not be able to run code.
 */
function ownValue(record: object | undefined, name: string): unknown {
  if (record === undefined) {
    return undefined;
  }
  const key = Object.getOwnPropertyNames(record).find(
    (candidate) => candidate.toLowerCase() === name,
  );
  if (key === undefined) {
    return undefined;
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) {
    return undefined;
  }
  return 'value' in descriptor ? descriptor.value : ACCESSOR_BACKED;
}

function declaredSlots(provider: ProviderDocument): readonly CredentialSlot[] {
  return [
    {
      name: 'headers.authorization',
      value: ownValue(provider.headers, 'authorization'),
      explicitHeader: 'authorization',
    },
    {
      name: "headers['x-api-key']",
      value: ownValue(provider.headers, 'x-api-key'),
      explicitHeader: 'x-api-key',
    },
    { name: 'options.apikey', value: ownValue(provider.options, 'apikey') },
    { name: 'options.api_key', value: ownValue(provider.options, 'api_key') },
    { name: 'credentials.apiKey', value: ownValue(provider.credentials, 'apikey') },
    { name: 'credentials.api_key', value: ownValue(provider.credentials, 'api_key') },
  ];
}

/** The header a protocol uses when the slot does not name one itself. */
function defaultHeaderName(protocol: ProviderProtocol): ExplicitHeader {
  return protocol === 'anthropic-messages' ? 'x-api-key' : 'authorization';
}

function headerValue(header: ExplicitHeader, secret: string): string {
  return header === 'authorization' ? `Bearer ${secret}` : secret;
}

function missingSecret(): ResolveProviderCredentialsResult {
  return { ok: false, error: createTransportError('MissingSecret') };
}

/**
 * Decode the credential bytes as strict UTF-8. Returns `undefined` for an
 * invalid sequence; the caller maps that to `MissingSecret` without carrying
 * any decoder detail.
 */
function decodeSecret(bytes: Uint8Array): string | undefined {
  const decoder = new Utf8Decoder();
  const first = decoder.push(bytes);
  if (!first.ok) {
    return undefined;
  }
  const last = decoder.finish();
  if (!last.ok) {
    return undefined;
  }
  return first.text + last.text;
}

function createCredentials(headers: Record<string, string>): ProviderCredentials {
  const frozen = Object.freeze({ ...headers });
  const credentials = {
    headerNames: Object.freeze(Object.keys(frozen).sort()),
  } as ProviderCredentials;
  Object.defineProperty(credentials, 'headers', {
    value: frozen,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return Object.freeze(credentials);
}

/**
 * Resolve the provider's declared credential slot into request headers.
 *
 * Slots are considered in the declared precedence order documented on
 * `declaredSlots`. An explicit
 * `headers.authorization` / `headers['x-api-key']` slot names its own header;
 * the option and credential slots use the protocol default (`authorization`
 * with a `Bearer` value for the OpenAI protocols, `x-api-key` for Anthropic).
 *
 * The buffer returned by `SecretSource.read` is zero-filled before this
 * function returns, on every path including a decode failure. The immutable
 * header string it produced is not zeroizable and is not claimed to be.
 */
export async function resolveProviderCredentials(
  provider: ProviderDocument,
  source: SecretSource,
): Promise<ResolveProviderCredentialsResult> {
  for (const slot of declaredSlots(provider)) {
    if (slot.value === undefined) {
      continue;
    }
    if (!isSecretRef(slot.value)) {
      // A literal, malformed ref or accessor-backed value is refused without
      // being read, echoed or passed to the secret source.
      return missingSecret();
    }
    const ref = slot.value;

    let bytes: Uint8Array;
    try {
      bytes = await source.read(ref);
    } catch {
      // The source's error may name the ref or the secret; it is never
      // forwarded.
      return missingSecret();
    }
    if (!(bytes instanceof Uint8Array)) {
      return missingSecret();
    }

    try {
      if (bytes.length === 0) {
        return missingSecret();
      }
      const secret = decodeSecret(bytes);
      if (secret === undefined || secret.length === 0) {
        return missingSecret();
      }
      const header = slot.explicitHeader ?? defaultHeaderName(provider.api);
      return {
        ok: true,
        credentials: createCredentials({ [header]: headerValue(header, secret) }),
      };
    } finally {
      // Zero the caller-provided buffer on success and on every failure path.
      bytes.fill(0);
    }
  }

  return missingSecret();
}

/**
 * Build transport credentials from an ephemeral caller-supplied secret held
 * only for one explicit operation (for example List models before Connect).
 *
 * The buffer is zero-filled on every path, like a value read from a
 * `SecretSource`; the caller must copy bytes it still needs afterwards. No
 * secret or reference is returned or stored.
 */
export function createEphemeralCredentials(
  protocol: ProviderProtocol,
  bytes: Uint8Array,
): ResolveProviderCredentialsResult {
  if (!(bytes instanceof Uint8Array)) {
    return missingSecret();
  }
  try {
    if (bytes.length === 0) {
      return missingSecret();
    }
    const secret = decodeSecret(bytes);
    if (secret === undefined || secret.length === 0) {
      return missingSecret();
    }
    const header = defaultHeaderName(protocol);
    return {
      ok: true,
      credentials: createCredentials({ [header]: headerValue(header, secret) }),
    };
  } finally {
    bytes.fill(0);
  }
}
