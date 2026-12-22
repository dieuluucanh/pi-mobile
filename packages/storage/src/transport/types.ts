/**
 * Neutral contracts for the shared transport pipeline (F2 Step 20).
 *
 * Nothing here reaches a host global: this module declares the minimal shapes
 * the pipeline needs so it can run unchanged on Node, Web and Expo. In
 * particular:
 *
 * - `AbortSignalLike` is a local, minimal structural signal instead of the
 *   DOM `AbortSignal`. The pipeline never constructs a controller; it observes
 *   the caller's signal and may pass a derived signal to a driver.
 * - `TimerPort` is injected instead of using the host `setTimeout`/
 *   `clearTimeout`. Apps pass the platform timer; tests pass a fake one.
 * - `ByteStream` is the smallest readable-body shape; a driver adapts the
 *   platform stream to it.
 */

import type {
  EndpointClassification,
  ProviderDocument,
  SseBudget,
  SseEvent,
  StreamErrorEvent,
  StreamEvent,
  TransportError,
} from '@pi-mobile/core';

import type { PeerEvidence, PeerVerifier } from './peer.js';

/** The subset of an abort signal the pipeline reads or forwards. */
export interface AbortSignalLike {
  readonly aborted: boolean;
  addEventListener(type: 'abort', listener: () => void): void;
  removeEventListener(type: 'abort', listener: () => void): void;
}

/**
 * One scheduled timer. The handle is opaque to the pipeline: only the port
 * that produced it may clear it, so a platform timer can return a number, an
 * object or anything else.
 */
export interface TimerPort<Handle = unknown> {
  setTimeout(callback: () => void, delayMs: number): Handle;
  clearTimeout(handle: Handle): void;
}

/** One body read: either bytes, or the end of the stream. */
export type ByteChunk =
  | { readonly done: false; readonly value: Uint8Array }
  | { readonly done: true };

/** A readable response body. */
export interface ByteStreamReader {
  read(): Promise<ByteChunk>;
  /** Releases the underlying resource; safe to call after the stream ended. */
  cancel(reason?: unknown): Promise<void>;
}

export interface ByteStream {
  getReader(): ByteStreamReader;
}

/**
 * One HTTP request after the core protocol adapter mapped it.
 *
 * The pipeline forwards it unchanged: it adds no header, rewrites no URL and
 * never retries it. `body` stays the adapter's bytes/string.
 */
export interface DriverRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string | Uint8Array;
}

/** What a driver actually connected to. */
export interface DriverResponse {
  readonly status: number;
  /** Case-insensitive header lookup; returns `undefined` when absent. */
  header(name: string): string | undefined;
  readonly body: ByteStream;
  readonly peerEvidence: PeerEvidence;
}

/**
 * The only place a connection is opened.
 *
 * A driver supplies the connection and nothing else: no policy, no caps, no
 * SSE parsing, no protocol decoding. `signal` is aborted when the caller
 * aborts or when the pipeline's connect/total deadline expires, so a driver
 * should stop its connection on it.
 */
export interface ConnectionDriver {
  open(request: DriverRequest, signal: AbortSignalLike): Promise<DriverResponse>;
}

/**
 * A typed driver failure.
 *
 * A driver throws this to report a fixed, secret-free `TransportError`. Any
 * other thrown value is mapped to `Network` by the pipeline and its message is
 * never forwarded.
 */
export class DriverError extends Error {
  readonly error: TransportError;

  constructor(error: TransportError) {
    super(error.message);
    this.name = 'DriverError';
    this.error = error;
  }
}

/** One protocol stream decoder, as the core adapters expose it. */
export interface StreamDecoder {
  push(event: SseEvent): readonly StreamEvent[];
  finish(): readonly StreamEvent[];
  /** Map an externally decided cancellation to a terminal `aborted` stop. */
  abort(): readonly StreamEvent[];
}

/**
 * The protocol-specific half of the pipeline: status mapping and a fresh
 * decoder. A caller binds the effective provider's `api` to its core adapter.
 */
export interface ProtocolBinding {
  /** `null` for a 2xx status, otherwise the terminal error event. */
  decodeHttpStatus(status: number): StreamErrorEvent | null;
  createStreamDecoder(): StreamDecoder;
}

/** The three enforced timeouts, in milliseconds. All are positive integers. */
export interface TransportTimeouts {
  /** Policy + peer check + driver open. */
  readonly connectMs: number;
  /** Between two body reads once the response is open. */
  readonly idleMs: number;
  /** The whole pipeline, from the first check to the last event. */
  readonly totalMs: number;
}

/** Explicit bounds for one response. */
export interface TransportLimits {
  /** Cumulative raw body bytes. */
  readonly maxResponseBytes: number;
  /** SSE event/buffer/event-count budgets, enforced by the core parser. */
  readonly sse: SseBudget;
}

/** One pipeline invocation. */
export interface TransportPipelineRequest {
  /** Effective provider record; the policy gate pairs it with the classification. */
  readonly provider: ProviderDocument;
  /** F0 classification of that provider's endpoint. */
  readonly classification: EndpointClassification;
  /** Exact request the driver will open. */
  readonly request: DriverRequest;
  readonly protocol: ProtocolBinding;
  /** Caller-owned signal; the pipeline never creates it. */
  readonly signal: AbortSignalLike;
  /** Receives every normalized event in order, including the terminal one. */
  readonly onEvent: (event: StreamEvent) => void;
}

/** Injected platform pieces and bounds. */
export interface TransportPipelineOptions<Handle = unknown> {
  readonly driver: ConnectionDriver;
  readonly verifier: PeerVerifier;
  readonly timers: TimerPort<Handle>;
  readonly timeouts: TransportTimeouts;
  readonly limits: TransportLimits;
}
