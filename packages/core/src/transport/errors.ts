/**
 * Secret-free, machine-stable transport failures.
 *
 * A failure is one of a closed set of codes with a fixed message. The factory
 * accepts a code (plus an HTTP status for `HttpStatus`) and nothing else, and
 * the guard refuses an object whose message is not the fixed one or that
 * carries any key beyond the declared fields. A provider-supplied message,
 * URL, header, body or secret therefore cannot enter a `TransportError`.
 */

/** Stable transport failure codes. Additions are deliberate API changes. */
export const TRANSPORT_ERROR_CODES = [
  'EndpointDenied',
  'PeerUnverifiable',
  'RedirectRefused',
  'MixedContent',
  'PlatformBlocked',
  'Timeout',
  'Aborted',
  'HttpStatus',
  'MalformedStream',
  'ResponseTooLarge',
  'RequestTooLarge',
  'InvalidRequest',
  'Network',
  'MissingSecret',
  'UnsupportedProtocol',
  'StreamingUnsupported',
] as const;

export type TransportErrorCode = (typeof TRANSPORT_ERROR_CODES)[number];

/**
 * Fixed messages. They name a category only: no URL, host, path, header,
 * status text, body, provider message or credential is ever interpolated.
 */
export const TRANSPORT_ERROR_MESSAGES: Readonly<Record<TransportErrorCode, string>> = Object.freeze(
  {
    EndpointDenied: 'The endpoint is not allowed.',
    PeerUnverifiable: 'The peer could not be verified on this platform.',
    RedirectRefused: 'The provider redirected the request; redirects are refused.',
    MixedContent: 'A secure page cannot send a request to a plaintext endpoint.',
    PlatformBlocked: 'The platform blocked the connection.',
    Timeout: 'The request timed out.',
    Aborted: 'The request was aborted.',
    HttpStatus: 'The provider returned an HTTP error status.',
    MalformedStream: 'The response stream was malformed.',
    ResponseTooLarge: 'The response exceeded the allowed size.',
    RequestTooLarge: 'The request exceeds the model budget. Reduce context or start a new chat.',
    InvalidRequest: 'The request contains invalid content.',
    Network: 'The network request failed.',
    MissingSecret: 'The provider secret is missing.',
    UnsupportedProtocol: 'The provider protocol is not supported.',
    StreamingUnsupported: 'Streaming is not supported on this platform.',
  },
);

/** A failure other than an HTTP status. */
export interface TransportFailure {
  readonly code: Exclude<TransportErrorCode, 'HttpStatus'>;
  readonly message: string;
}

/** An HTTP status failure: the numeric status is the only carried detail. */
export interface TransportHttpStatusError {
  readonly code: 'HttpStatus';
  readonly message: string;
  readonly status: number;
}

export type TransportError = TransportFailure | TransportHttpStatusError;

const CODES: ReadonlySet<string> = new Set(TRANSPORT_ERROR_CODES);

export function isTransportErrorCode(value: unknown): value is TransportErrorCode {
  return typeof value === 'string' && CODES.has(value);
}

function isHttpStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

export function createTransportError(
  code: Exclude<TransportErrorCode, 'HttpStatus'>,
): TransportFailure;
export function createTransportError(code: 'HttpStatus', status: number): TransportHttpStatusError;
export function createTransportError(code: TransportErrorCode, status?: number): TransportError {
  if (code === 'HttpStatus') {
    if (!isHttpStatus(status)) {
      throw new RangeError('HttpStatus requires an integer status between 100 and 599.');
    }
    return Object.freeze({
      code: 'HttpStatus',
      message: TRANSPORT_ERROR_MESSAGES.HttpStatus,
      status,
    });
  }
  return Object.freeze({ code, message: TRANSPORT_ERROR_MESSAGES[code] });
}

/**
 * Strict shape guard for values crossing a boundary.
 *
 * It accepts exactly the fields the factory produces: a known code, the fixed
 * message for that code, and (only) a valid numeric status for `HttpStatus`.
 * Anything else, including an extra field, is refused.
 */
export function isTransportError(value: unknown): value is TransportError {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  const code = record['code'];
  if (!isTransportErrorCode(code)) {
    return false;
  }
  if (record['message'] !== TRANSPORT_ERROR_MESSAGES[code]) {
    return false;
  }
  const keys = Object.keys(record);
  if (code === 'HttpStatus') {
    return keys.length === 3 && keys.includes('status') && isHttpStatus(record['status']);
  }
  return keys.length === 2 && !('status' in record);
}
