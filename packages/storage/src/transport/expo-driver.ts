/**
 * Expo connection driver (F2 Step 21).
 *
 * Supplies the connection through `expo/fetch` (SDK 54 streams response
 * bodies), adapted to the neutral `ConnectionDriver` contract. The fetch
 * implementation is injected: this package must not import `expo` itself, so
 * the mobile shell passes `expo/fetch` (and its `AbortController`) here. There
 * is deliberately no fallback to a non-streaming global fetch.
 *
 * ## Streaming
 *
 * A response whose body cannot be read incrementally fails with the typed
 * `StreamingUnsupported` failure instead of being consumed as one silent
 * non-streaming blob.
 *
 * ## Platform posture
 *
 * The OS transport policy may refuse plaintext HTTP (Android release blocks
 * cleartext by default; iOS ATS blocks it except for the scoped local
 * networking exception). When `cleartextPermitted` is `false` an HTTP request
 * is refused before send, and an HTTP fetch rejection under an unpermitted
 * posture maps to the typed `PlatformBlocked` failure. The visible consent
 * warning belongs to the app shell; this driver never forwards platform text.
 *
 * ## Redirects and peer evidence
 *
 * Requests use `redirect: 'manual'` so a 3xx reaches the pipeline, which
 * refuses it. React Native exposes no peer address, so this driver reports
 * `tls` for HTTPS or `url-literal` for an HTTP literal; HTTP to a name is
 * refused with `PeerUnverifiable`.
 */

import { createTransportError } from '@pi-mobile/core';

import type { PeerEvidence, PeerVerifier } from './peer.js';
import type {
  ProviderCheckAbortController,
  ProviderCheckBody,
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

export interface ExpoBodyReaderLike {
  read(): Promise<{ readonly done: boolean; readonly value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

/** A response body that can stream either as a reader or an async iterable. */
export interface ExpoBodyLike {
  getReader?(): ExpoBodyReaderLike;
  readonly [Symbol.asyncIterator]?: () => AsyncIterator<Uint8Array>;
}

/** The response surface this driver reads from `expo/fetch`. */
export interface ExpoFetchResponseLike {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ExpoBodyLike | null;
}

/** The `expo/fetch` init this driver builds. `redirect` is always manual. */
export interface ExpoFetchInit<Signal = unknown> {
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
  readonly signal?: Signal;
  readonly redirect: 'manual';
}

export interface ExpoFetchLike<Signal = unknown> {
  (url: string, init: ExpoFetchInit<Signal>): Promise<ExpoFetchResponseLike>;
}

export interface ExpoAbortControllerLike<Signal = unknown> {
  readonly signal: Signal;
  abort(): void;
}

/** Host pieces the mobile shell passes in. */
export interface ExpoDriverRuntime<Signal = unknown> {
  /** `expo/fetch` from the shell; never a silent global-fetch fallback. */
  fetch: ExpoFetchLike<Signal>;
  /** Defaults to the host global `AbortController`. */
  createAbortController?: () => ExpoAbortControllerLike<Signal>;
  /** Whether the native transport policy permits cleartext HTTP. */
  cleartextPermitted?: boolean;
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

function defaultAbortController<Signal>(): ExpoAbortControllerLike<Signal> | null {
  // SAFETY: the host controller is a real AbortController; the double cast only
  // erases the DOM global types this module avoids and binds the caller's signal.
  const ctor = (
    globalThis as unknown as { AbortController?: new () => ExpoAbortControllerLike<Signal> }
  ).AbortController;
  return ctor === undefined ? null : new ctor();
}

function unsupportedStream(): DriverError {
  return new DriverError(createTransportError('StreamingUnsupported'));
}

function responseBody(body: ExpoBodyLike | null, cleanup: () => void): ByteStream {
  if (body === null) {
    cleanup();
    throw unsupportedStream();
  }

  const getReader = body.getReader;
  if (getReader !== undefined) {
    const source = getReader.call(body);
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
          // Releasing the body is best effort; the typed failure is known.
        }
      },
    };
    return { getReader: () => reader };
  }

  const iterate = body[Symbol.asyncIterator];
  if (iterate !== undefined) {
    const iterator = iterate.call(body);
    let ended = false;
    const reader: ByteStreamReader = {
      async read(): Promise<ByteChunk> {
        if (ended) {
          return { done: true };
        }
        const next = await iterator.next();
        if (next.done === true) {
          ended = true;
          cleanup();
          return { done: true };
        }
        return { done: false, value: next.value };
      },
      async cancel(): Promise<void> {
        if (ended) {
          return;
        }
        ended = true;
        cleanup();
        try {
          await iterator.return?.();
        } catch {
          // Releasing the body is best effort; the typed failure is known.
        }
      },
    };
    return { getReader: () => reader };
  }

  cleanup();
  throw unsupportedStream();
}

/**
 * The Expo connection driver over an injected `expo/fetch`.
 *
 * `runtime.fetch` is required: the shell must pass the streaming fetch
 * explicitly, so a runtime without streaming fails visibly instead of quietly
 * degrading.
 */
export function createExpoConnectionDriver<Signal = unknown>(
  runtime: ExpoDriverRuntime<Signal>,
): ConnectionDriver {
  return {
    async open(request: DriverRequest, signal: AbortSignalLike): Promise<DriverResponse> {
      const target = readTarget(request.url);
      const cleartextPermitted = runtime.cleartextPermitted === true;

      if (signal.aborted) {
        throw new DriverError(createTransportError('Aborted'));
      }
      if (target.scheme === 'http' && runtime.cleartextPermitted === false) {
        throw new DriverError(createTransportError('PlatformBlocked'));
      }

      const evidence = evidenceFor(target);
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

      let response: ExpoFetchResponseLike;
      try {
        response = await runtime.fetch(request.url, {
          method: request.method,
          headers: request.headers,
          ...(request.body === undefined ? {} : { body: request.body }),
          ...(controller === null ? {} : { signal: controller.signal }),
          redirect: 'manual',
        });
      } catch {
        cleanup();
        if (signal.aborted) {
          throw new DriverError(createTransportError('Aborted'));
        }
        if (target.scheme === 'http' && !cleartextPermitted) {
          // The OS transport policy refused the plaintext connection.
          throw new DriverError(createTransportError('PlatformBlocked'));
        }
        throw networkError();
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
 * Host pieces for the bounded Test/Probe transports on Expo.
 *
 * `fetch` is the shell's `expo/fetch` (this package must not import `expo`
 * itself); the app composes this runtime and never reaches for a network
 * global itself. Tests inject a scripted fetch and timer instead of using the
 * host ones.
 */
export interface ExpoProviderCheckRuntimeOptions<Signal = unknown> {
  readonly fetch: ExpoFetchLike<Signal>;
  /** Platform peer verifier with explicit runtime flags. */
  readonly verifier: PeerVerifier;
  readonly createAbortController?: () => ExpoAbortControllerLike<Signal>;
  readonly timer?: ProviderCheckTimer;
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

function providerCheckBody(body: ExpoBodyLike | null): ProviderCheckBody | null {
  if (body === null) {
    return null;
  }
  const stream = responseBody(body, () => {});
  return { getReader: () => stream.getReader() };
}

/**
 * The Expo Test/Probe runtime over an injected `expo/fetch`.
 *
 * The fetch adapter keeps the driver's `redirect: 'manual'` posture and only
 * exposes the status and a streaming body; platform text is never forwarded.
 */
export function createExpoProviderCheckRuntime<Signal = unknown>(
  options: ExpoProviderCheckRuntimeOptions<Signal>,
): ProviderCheckRuntime {
  const createController = options.createAbortController ?? defaultAbortController<Signal>;
  return {
    fetch: async (url, init) => {
      const response = await options.fetch(url, {
        method: init.method,
        headers: init.headers,
        ...(init.body === undefined ? {} : { body: init.body }),
        signal: init.signal as Signal,
        redirect: 'manual',
      });
      return { status: response.status, body: providerCheckBody(response.body) };
    },
    timer: options.timer ?? hostTimer(),
    createAbortController: () => {
      const created = createController();
      if (created === null) {
        throw new Error('AbortController is unavailable in this runtime.');
      }
      // SAFETY: `expo/fetch` consumes this runtime's own signal type; the
      // neutral check contract only reads aborted/addEventListener/remove.
      return created as unknown as ProviderCheckAbortController;
    },
    verifier: options.verifier,
  };
}
