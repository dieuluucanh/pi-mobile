/// <reference types="node" />
/**
 * Node connection driver (F2 Step 21).
 *
 * This module supplies the connection only: `node:http`/`node:https` request
 * and response objects, adapted to the neutral `ConnectionDriver` contract. It
 * owns no policy, no cap, no SSE parsing and no protocol decoding; the shared
 * pipeline decides everything above the socket.
 *
 * ## Pinned lookup
 *
 * A named host is resolved once, before the request is created, and the chosen
 * address is handed to the request as its `lookup`. The request can therefore
 * never re-resolve the name to a different address between the check and the
 * connect (DNS rebinding). The connected socket's `remoteAddress` is compared
 * with the pinned address; a mismatch destroys the response and refuses with
 * `PeerUnverifiable` instead of returning evidence for a peer that was not
 * dialed.
 *
 * ## Peer evidence
 *
 * The driver reports only what it observed:
 *
 * - HTTPS: `tls` (the Node TLS stack validated the certificate and hostname;
 *   this module never disables that check);
 * - HTTP to a literal address: `url-literal`;
 * - HTTP to a name: `connected-address` with the socket's `remoteAddress`.
 *
 * Redirects are never followed: `http.request` does not follow them, and the
 * pipeline refuses every 3xx before reading the body.
 */

import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import type { LookupFunction } from 'node:net';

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

/** The response surface this driver reads from `node:http`. */
export interface NodeDriverIncomingMessage {
  readonly statusCode?: number;
  readonly headers: Readonly<Record<string, string | readonly string[] | undefined>>;
  readonly socket?: { readonly remoteAddress?: string | null };
  [Symbol.asyncIterator](): AsyncIterator<Uint8Array>;
  destroy(error?: Error): void;
}

/** The request surface this driver uses from `node:http`. */
export interface NodeDriverRequest {
  onResponse(listener: (message: NodeDriverIncomingMessage) => void): void;
  onError(listener: (error: unknown) => void): void;
  end(body?: string | Uint8Array): void;
  destroy(error?: Error): void;
}

/** Everything the request factory receives. `lookup` is absent for literals. */
export interface NodeDriverRequestOptions {
  readonly url: URL;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly lookup?: LookupFunction;
}

/**
 * Creates the underlying request. The default uses `node:http`/`node:https`;
 * specs inject a fake to prove address-mismatch refusal without a socket.
 */
export type NodeRequestFactory = (options: NodeDriverRequestOptions) => NodeDriverRequest;

/** Host pieces the driver needs; the app passes the real resolver. */
export interface NodeDriverRuntime {
  /** Resolve a hostname to candidate addresses (IPv4/IPv6 literals). */
  resolve(hostname: string): Promise<readonly string[]>;
  /** Test seam; defaults to `node:http`/`node:https`. */
  request?: NodeRequestFactory;
}

interface RequestTarget {
  readonly scheme: 'http' | 'https';
  readonly hostname: string;
  readonly port: number | null;
  readonly literalAddress: string | null;
}

function networkError(): DriverError {
  return new DriverError(createTransportError('Network'));
}

function parseTarget(rawUrl: string): RequestTarget {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw networkError();
  }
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
    port: url.port === '' ? null : Number(url.port),
    literalAddress: isIP(hostname) === 0 ? null : hostname,
  };
}

/** Lower-case and unwrap an IPv4-mapped IPv6 address for comparison. */
function normalizeAddress(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith('::ffff:') && lower.includes('.') ? lower.slice('::ffff:'.length) : lower;
}

/**
 * A `lookup` that always answers the pinned address.
 *
 * Node may call it with `{ all: true }` (family autoselection) or with the
 * classic `(err, address, family)` callback, so both shapes are supported.
 */
function pinnedLookup(address: string): LookupFunction {
  const family = isIP(address);
  return ((_hostname: string, options: unknown, callback: (...args: unknown[]) => void) => {
    const settle = typeof options === 'function' ? (options as typeof callback) : callback;
    const wantsAll =
      typeof options === 'object' &&
      options !== null &&
      (options as { all?: boolean }).all === true;
    if (wantsAll) {
      settle(null, [{ address, family }]);
    } else {
      settle(null, address, family);
    }
    // SAFETY: this function implements both callback shapes Node's resolver
    // accepts (`all: true` and the classic address/family form).
  }) as LookupFunction;
}

function defaultRequest(options: NodeDriverRequestOptions): NodeDriverRequest {
  const requestOptions = {
    method: options.method,
    headers: { ...options.headers },
    ...(options.lookup === undefined ? {} : { lookup: options.lookup }),
  };
  const handle =
    options.url.protocol === 'https:'
      ? httpsRequest(options.url.toString(), requestOptions)
      : httpRequest(options.url.toString(), requestOptions);
  return {
    onResponse: (listener) => handle.on('response', listener),
    onError: (listener) => handle.on('error', listener),
    end: (body) => handle.end(body),
    destroy: (error) => handle.destroy(error),
  };
}

function evidenceFor(target: RequestTarget, connectedAddress: string | null): PeerEvidence {
  if (target.scheme === 'https') {
    return { satisfiedBy: 'tls', hostname: target.hostname };
  }
  if (target.literalAddress !== null) {
    return { satisfiedBy: 'url-literal', address: target.literalAddress };
  }
  if (connectedAddress === null || connectedAddress.length === 0) {
    throw new DriverError(createTransportError('PeerUnverifiable'));
  }
  return {
    satisfiedBy: 'connected-address',
    hostname: target.hostname,
    address: connectedAddress,
  };
}

function headerReader(
  headers: Readonly<Record<string, string | readonly string[] | undefined>>,
): (name: string) => string | undefined {
  return (name: string): string | undefined => {
    const value = headers[name.toLowerCase()];
    if (value === undefined) {
      return undefined;
    }
    return typeof value === 'string' ? value : value.join(', ');
  };
}

function bodyStream(message: NodeDriverIncomingMessage, cleanup: () => void): ByteStream {
  const iterator = message[Symbol.asyncIterator]();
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
      message.destroy();
    },
  };

  return { getReader: () => reader };
}

/**
 * The Node connection driver over `node:http`/`node:https`.
 *
 * `runtime.resolve` is the only injected host piece: it is called once per
 * named host and its chosen address is pinned for the request.
 */
export function createNodeConnectionDriver(runtime: NodeDriverRuntime): ConnectionDriver {
  const createRequest = runtime.request ?? defaultRequest;

  return {
    async open(request: DriverRequest, signal: AbortSignalLike): Promise<DriverResponse> {
      const target = parseTarget(request.url);
      if (signal.aborted) {
        throw new DriverError(createTransportError('Aborted'));
      }

      let pinnedAddress: string | null = null;
      if (target.literalAddress === null) {
        let addresses: readonly string[];
        try {
          addresses = await runtime.resolve(target.hostname);
        } catch {
          throw networkError();
        }
        const chosen = addresses.find((address) => isIP(address) !== 0);
        if (chosen === undefined) {
          throw new DriverError(createTransportError('PeerUnverifiable'));
        }
        pinnedAddress = chosen;
      }

      const lookup = pinnedAddress === null ? undefined : pinnedLookup(pinnedAddress);
      let handle: NodeDriverRequest | null = null;
      let response: NodeDriverIncomingMessage | null = null;
      const onAbort = (): void => {
        handle?.destroy();
        response?.destroy();
      };
      signal.addEventListener('abort', onAbort);

      try {
        response = await new Promise<NodeDriverIncomingMessage>((resolve, reject) => {
          let settled = false;
          const fail = (error: DriverError): void => {
            if (settled) {
              return;
            }
            settled = true;
            reject(error);
          };
          const created = createRequest({
            url: new URL(request.url),
            method: request.method,
            headers: request.headers,
            ...(lookup === undefined ? {} : { lookup }),
          });
          handle = created;
          created.onError(() => {
            fail(new DriverError(createTransportError(signal.aborted ? 'Aborted' : 'Network')));
          });
          created.onResponse((message) => {
            if (settled) {
              message.destroy();
              return;
            }
            settled = true;
            resolve(message);
          });
          try {
            created.end(request.body);
          } catch {
            fail(networkError());
          }
        });

        if (signal.aborted) {
          response.destroy();
          throw new DriverError(createTransportError('Aborted'));
        }

        const status = response.statusCode;
        if (status === undefined) {
          response.destroy();
          throw networkError();
        }

        const connectedAddress = response.socket?.remoteAddress ?? null;
        if (
          target.scheme === 'http' &&
          target.literalAddress === null &&
          (connectedAddress === null ||
            pinnedAddress === null ||
            normalizeAddress(connectedAddress) !== normalizeAddress(pinnedAddress))
        ) {
          response.destroy();
          throw new DriverError(createTransportError('PeerUnverifiable'));
        }

        const evidence = evidenceFor(target, connectedAddress);
        const cleanup = (): void => signal.removeEventListener('abort', onAbort);

        return {
          status,
          header: headerReader(response.headers),
          body: bodyStream(response, cleanup),
          peerEvidence: evidence,
        };
      } catch (error) {
        signal.removeEventListener('abort', onAbort);
        onAbort();
        if (error instanceof DriverError) {
          throw error;
        }
        throw new DriverError(createTransportError(signal.aborted ? 'Aborted' : 'Network'));
      }
    },
  };
}

/**
 * Host pieces for the bounded Test/Probe transports on Node.
 *
 * `fetch` stays inside this transport module: the entry composes this runtime
 * and callers never reach for a network global themselves. Tests inject a
 * scripted fetch and timer instead of using the host ones.
 */
export interface NodeProviderCheckRuntimeOptions {
  /** Platform peer verifier carrying explicit runtime flags. */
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

/** The Node Test/Probe runtime: host `fetch`, timers and `AbortController` by default. */
export function createNodeProviderCheckRuntime(
  options: NodeProviderCheckRuntimeOptions,
): ProviderCheckRuntime {
  return {
    fetch: options.fetch ?? hostFetch(),
    timer: options.timer ?? hostTimer(),
    createAbortController: options.createAbortController ?? hostAbortController(),
    verifier: options.verifier,
  };
}
