/**
 * Web connection driver (F2 Step 21).
 *
 * Supplies the connection through the host's global `fetch`, adapted to the
 * neutral `ConnectionDriver` contract. It owns no policy, cap, SSE parsing or
 * protocol decoding; the shared pipeline decides everything above the socket.
 *
 * ## Mixed content
 *
 * When the page is a secure context (HTTPS) a plaintext HTTP request is
 * refused with the typed `MixedContent` failure **before** `fetch` is called,
 * because the browser would block it anyway and the refusal must be typed and
 * visible instead of a platform text leak.
 *
 * ## Redirects
 *
 * Every request is sent with `redirect: 'manual'`. A 3xx therefore reaches the
 * pipeline, which refuses it before reading the body; `fetch` never follows a
 * redirect to another origin.
 *
 * ## Peer evidence
 *
 * A browser exposes no peer address, so this driver can only report `tls` for
 * HTTPS or `url-literal` for an HTTP literal address. HTTP to a name is refused
 * with `PeerUnverifiable` (the peer check refuses it first).
 */

import { createTransportError } from '@pi-mobile/core';

import type { PeerEvidence, PeerVerifier } from './peer.js';
import type {
  ProviderCheckAbortController,
  ProviderCheckFetch,
  ProviderCheckRuntime,
  ProviderCheckTimer,
  ProviderCheckTimerHandle,
} from './provider-check.js';
import {
  DriverError,
  type AbortSignalLike,
  type ByteChunk,
  type ByteStream,
  type ByteStreamReader,
  type ConnectionDriver,
  type DriverRequest,
  type DriverResponse,
} from './types.js';

/** The response surface this driver reads from `fetch`. */
export interface WebFetchResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: WebBodyLike | null;
}

export interface WebBodyReaderLike {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

export interface WebBodyLike {
  getReader(): WebBodyReaderLike;
}

/** The `fetch` init this driver builds. `redirect` is always manual. */
export interface WebFetchInit<Signal = unknown> {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal?: Signal;
  readonly redirect: 'manual';
}

export interface WebFetchLike<Signal = unknown> {
  (url: string, init: WebFetchInit<Signal>): Promise<WebFetchResponseLike>;
}

export interface WebAbortControllerLike<Signal = unknown> {
  readonly signal: Signal;
  abort(): void;
}

/** Host pieces the driver needs; the app normally passes none of them. */
export interface WebDriverRuntime<Signal = unknown> {
  /** Defaults to the host global `fetch`. */
  fetch?: WebFetchLike<Signal>;
  /** Defaults to the host global `AbortController`. */
  createAbortController?: () => WebAbortControllerLike<Signal>;
  /** Defaults to `location.protocol === 'https:'` when a location exists. */
  secureContext?: boolean;
}

interface RequestTarget {
  readonly scheme: 'http' | 'https';
  readonly hostname: string;
  readonly literalAddress: string | null;
}

interface ParsedUrl {
  readonly protocol: string;
  readonly hostname: string;
  readonly port: string;
}

function networkError(): DriverError {
  return new DriverError(createTransportError('Network'));
}

function parseUrl(rawUrl: string): ParsedUrl {
  const ctor = (globalThis as { URL?: new (input: string) => ParsedUrl }).URL;
  if (ctor === undefined) {
    throw networkError();
  }
  try {
    return new ctor(rawUrl);
  } catch {
    throw networkError();
  }
}

function isLiteralAddress(hostname: string): boolean {
  if (hostname.includes(':')) {
    return true;
  }
  const parts = hostname.split('.');
  return (
    parts.length === 4 && parts.every((part) => /^[0-9]{1,3}$/.test(part) && Number(part) <= 255)
  );
}

function readTarget(rawUrl: string): RequestTarget {
  const url = parseUrl(rawUrl);
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw networkError();
  }
  const bracketed = url.hostname.startsWith('[') && url.hostname.endsWith(']');
  const hostname = bracketed ? url.hostname.slice(1, -1) : url.hostname;
  if (hostname.length === 0) {
    throw networkError();
  }
  return {
    scheme: url.protocol === 'https:' ? 'https' : 'http',
    hostname,
    literalAddress: isLiteralAddress(hostname) ? hostname : null,
  };
}

function evidenceFor(target: RequestTarget): PeerEvidence {
  if (target.scheme === 'https') {
    return { satisfiedBy: 'tls', hostname: target.hostname };
  }
  if (target.literalAddress !== null) {
    return { satisfiedBy: 'url-literal', address: target.literalAddress };
  }
  throw new DriverError(createTransportError('PeerUnverifiable'));
}

function globalFetch<Signal>(): WebFetchLike<Signal> | undefined {
  return (globalThis as { fetch?: WebFetchLike<Signal> }).fetch;
}

function defaultAbortController<Signal>(): WebAbortControllerLike<Signal> | null {
  // SAFETY: the host controller is a real AbortController; the double cast only
  // erases the DOM global types this module avoids and binds the caller's signal.
  const ctor = (
    globalThis as unknown as { AbortController?: new () => WebAbortControllerLike<Signal> }
  ).AbortController;
  return ctor === undefined ? null : new ctor();
}

function defaultSecureContext(): boolean {
  const location = (globalThis as { location?: { protocol?: string } }).location;
  return location?.protocol === 'https:';
}

function emptyBody(): ByteStream {
  const reader: ByteStreamReader = {
    async read(): Promise<ByteChunk> {
      return { done: true };
    },
    async cancel(): Promise<void> {
      // Nothing to release.
    },
  };
  return { getReader: () => reader };
}

function responseBody(body: WebBodyLike | null, cleanup: () => void): ByteStream {
  if (body === null) {
    cleanup();
    return emptyBody();
  }
  const source = body.getReader();
  let ended = false;

  const reader: ByteStreamReader = {
    async read(): Promise<ByteChunk> {
      if (ended) {
        return { done: true };
      }
      const next = await source.read();
      if (next.done) {
        ended = true;
        cleanup();
        return { done: true };
      }
      return { done: false, value: next.value ?? new Uint8Array(0) };
    },
    async cancel(reason?: unknown): Promise<void> {
      if (ended) {
        return;
      }
      ended = true;
      cleanup();
      try {
        await source.cancel(reason);
      } catch {
        // Releasing the body is best effort; the typed failure is already known.
      }
    },
  };

  return { getReader: () => reader };
}

/** The Web connection driver over the host's global `fetch`. */
export function createWebConnectionDriver<Signal = unknown>(
  runtime: WebDriverRuntime<Signal> = {},
): ConnectionDriver {
  return {
    async open(request: DriverRequest, signal: AbortSignalLike): Promise<DriverResponse> {
      const target = readTarget(request.url);
      const secureContext = runtime.secureContext ?? defaultSecureContext();

      // Refuse mixed content before anything is sent.
      if (secureContext && target.scheme === 'http') {
        throw new DriverError(createTransportError('MixedContent'));
      }
      if (signal.aborted) {
        throw new DriverError(createTransportError('Aborted'));
      }

      // A browser cannot observe a connected address, so it never claims one.
      const evidence = evidenceFor(target);

      const fetchImpl = runtime.fetch ?? globalFetch<Signal>();
      if (fetchImpl === undefined) {
        throw networkError();
      }
      const controller =
        runtime.createAbortController === undefined
          ? defaultAbortController<Signal>()
          : runtime.createAbortController();
      const onAbort = (): void => controller?.abort();
      if (controller !== null) {
        signal.addEventListener('abort', onAbort);
      }
      const cleanup = (): void => {
        if (controller !== null) {
          signal.removeEventListener('abort', onAbort);
        }
      };

      let response: WebFetchResponseLike;
      try {
        response = await fetchImpl(request.url, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(controller === null ? {} : { signal: controller.signal }),
          redirect: 'manual',
        });
      } catch {
        cleanup();
        throw new DriverError(createTransportError(signal.aborted ? 'Aborted' : 'Network'));
      }

      if (!Number.isInteger(response.status) || response.status < 100 || response.status > 599) {
        cleanup();
        throw networkError();
      }

      return {
        status: response.status,
        header: (name: string) => response.headers.get(name) ?? undefined,
        body: responseBody(response.body, cleanup),
        peerEvidence: evidence,
      };
    },
  };
}

/**
 * Host pieces for the bounded Test/Probe transports on Web.
 *
 * `fetch` stays inside this transport module: the app composes this runtime and
 * never reaches for a network global itself. Tests inject a scripted fetch and
 * timer instead of using the host ones.
 */
export interface WebProviderCheckRuntimeOptions {
  /** Platform peer verifier with explicit runtime flags. */
  readonly verifier: PeerVerifier;
  readonly fetch?: ProviderCheckFetch;
  readonly timer?: ProviderCheckTimer;
  readonly createAbortController?: () => ProviderCheckAbortController;
}

function hostFetch(): ProviderCheckFetch {
  // SAFETY: the host global is the real fetch; the structural type only reads
  // the members the neutral Test/Probe runtime declares.
  const fetchImpl = (globalThis as unknown as { fetch?: ProviderCheckFetch }).fetch;
  if (fetchImpl === undefined) {
    throw new Error('fetch is unavailable in this runtime.');
  }
  return fetchImpl;
}

function hostTimer(): ProviderCheckTimer {
  const host = globalThis as {
    setTimeout?: (handler: () => void, timeoutMs: number) => unknown;
    clearTimeout?: (handle: unknown) => void;
  };
  const set = host.setTimeout;
  const clear = host.clearTimeout;
  if (set === undefined || clear === undefined) {
    throw new Error('Timers are unavailable in this runtime.');
  }
  return {
    setTimeout: (handler, timeoutMs) =>
      set.call(globalThis, handler, timeoutMs) as ProviderCheckTimerHandle,
    clearTimeout: (handle) => clear.call(globalThis, handle),
  };
}

function hostAbortController(): () => ProviderCheckAbortController {
  // SAFETY: the host constructor is a real AbortController; the neutral
  // contract only reads the signal's aborted flag and abort listeners.
  const ctor = (
    globalThis as unknown as { AbortController?: new () => ProviderCheckAbortController }
  ).AbortController;
  if (ctor === undefined) {
    throw new Error('AbortController is unavailable in this runtime.');
  }
  return () => new ctor();
}

/** The Web Test/Probe runtime: host `fetch`, timers and `AbortController` by default. */
export function createWebProviderCheckRuntime(
  options: WebProviderCheckRuntimeOptions,
): ProviderCheckRuntime {
  return {
    fetch: options.fetch ?? hostFetch(),
    timer: options.timer ?? hostTimer(),
    createAbortController: options.createAbortController ?? hostAbortController(),
    verifier: options.verifier,
  };
}
