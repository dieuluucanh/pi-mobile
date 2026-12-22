/**
 * Shared transport pipeline (F2 Step 20).
 *
 * One implementation, used by every runtime:
 *
 * 1. policy gate (`authorizeTransportRequest`, step 18);
 * 2. peer check (`authorizePeerConnection`, step 19);
 * 3. driver open (`ConnectionDriver.open`);
 * 4. status/origin/redirect check (`authorizeTransportResponse` plus the
 *    protocol's HTTP-status mapping);
 * 5. byte cap and SSE event/buffer/count caps;
 * 6. bounded SSE parsing (core `SseParser`);
 * 7. protocol decoding (core adapter decoder);
 * 8. normalized events delivered to the caller.
 *
 * ## Origin and redirects
 *
 * The request URL's origin is pinned by the policy gate and the peer check.
 * A redirect is never followed: every 3xx is refused before the body is read,
 * and `Location` is never read, so there is no response origin that could
 * differ from the request origin. A driver therefore only supplies the status,
 * headers, body and peer evidence it actually obtained.
 *
 * ## Timeouts
 *
 * Three injected-timer deadlines are enforced here:
 *
 * - `connectMs` covers the peer check and driver open;
 * - `idleMs` is re-armed before every body read;
 * - `totalMs` covers the whole pipeline.
 *
 * A deadline or the caller's abort cancels the body reader and aborts the
 * signal handed to the driver. Nothing is retried: `open` is called at most
 * once, and after the request is written the pipeline only reads or cancels.
 *
 * ## Failures
 *
 * A refusal or a transport failure is delivered as a terminal `error` event
 * (or the protocol's `aborted` stop when the caller aborted an open stream).
 * Platform, driver and provider text never enters an event: only the fixed,
 * secret-free `TransportError` set does.
 */

import {
  SseParser,
  createTransportError,
  isTerminalStreamEvent,
  type StreamEvent,
  type TransportError,
} from '@pi-mobile/core';

import { authorizePeerConnection, type PeerEvidence } from './peer.js';
import { authorizeTransportRequest, authorizeTransportResponse } from './policy.js';
import { OneShotTimer } from './timer.js';
import {
  DriverError,
  type AbortSignalLike,
  type ByteStreamReader,
  type ProtocolBinding,
  type StreamDecoder,
  type TransportLimits,
  type TransportPipelineOptions,
  type TransportPipelineRequest,
  type TransportTimeouts,
} from './types.js';

/** A promise outcome that can settle with a value or a pipeline deadline. */
interface Deferred<T> {
  readonly promise: Promise<T>;
  resolve(value: T): void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

/** Internal signal composed from the caller's signal and the deadlines. */
class PipelineSignal implements AbortSignalLike {
  private abortedFlag = false;
  private readonly listeners = new Set<() => void>();

  get aborted(): boolean {
    return this.abortedFlag;
  }

  addEventListener(type: 'abort', listener: () => void): void {
    if (type !== 'abort' || this.abortedFlag) {
      return;
    }
    this.listeners.add(listener);
  }

  removeEventListener(type: 'abort', listener: () => void): void {
    if (type === 'abort') {
      this.listeners.delete(listener);
    }
  }

  abort(): void {
    if (this.abortedFlag) {
      return;
    }
    this.abortedFlag = true;
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const listener of listeners) {
      listener();
    }
  }
}

/** A deadline or abort won a race. */
class InterruptionError extends Error {
  readonly transportError: TransportError;

  constructor(transportError: TransportError) {
    super(transportError.message);
    this.name = 'InterruptionError';
    this.transportError = transportError;
  }
}

/** A caller's `onEvent` threw: that is a caller bug, not a transport failure. */
class HandlerError extends Error {
  override readonly cause: unknown;

  constructor(cause: unknown) {
    super('The stream handler threw.');
    this.name = 'HandlerError';
    this.cause = cause;
  }
}

function requirePositive(value: number, name: keyof TransportTimeouts): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new RangeError(`Transport timeout ${name} must be a positive safe integer.`);
  }
}

function validateTimeouts(timeouts: TransportTimeouts): void {
  requirePositive(timeouts.connectMs, 'connectMs');
  requirePositive(timeouts.idleMs, 'idleMs');
  requirePositive(timeouts.totalMs, 'totalMs');
}

function validateLimits(limits: TransportLimits): void {
  if (!Number.isSafeInteger(limits.maxResponseBytes) || limits.maxResponseBytes < 0) {
    throw new RangeError('maxResponseBytes must be a non-negative safe integer.');
  }
  const budget = limits.sse;
  for (const key of ['maxEventBytes', 'maxBufferedBytes', 'maxEvents'] as const) {
    const value = budget[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`SSE budget ${key} must be a non-negative safe integer.`);
    }
  }
}

/**
 * The driver's evidence must not claim less (or another host) than the peer
 * check established. Address equality for `connected-address` stays the
 * driver's own proof (the Node driver pins its lookup), so only presence is
 * required here.
 */
function peerEvidenceMatches(expected: PeerEvidence, actual: PeerEvidence): boolean {
  if (expected.satisfiedBy !== actual.satisfiedBy) {
    return false;
  }
  if (expected.satisfiedBy === 'tls') {
    return actual.satisfiedBy === 'tls' && actual.hostname === expected.hostname;
  }
  if (expected.satisfiedBy === 'url-literal') {
    return actual.satisfiedBy === 'url-literal' && actual.address === expected.address;
  }
  return (
    actual.satisfiedBy === 'connected-address' &&
    actual.hostname === expected.hostname &&
    actual.address.length > 0
  );
}

/**
 * Run one transport request to a terminal event.
 *
 * Resolves after the terminal event was delivered. Rejects only when the
 * caller's `onEvent` throws (a caller bug), never for a transport failure.
 */
export async function runTransportPipeline<Handle = unknown>(
  request: TransportPipelineRequest,
  options: TransportPipelineOptions<Handle>,
): Promise<void> {
  validateTimeouts(options.timeouts);
  validateLimits(options.limits);

  const { signal } = request;
  const internalSignal = new PipelineSignal();
  const interruption = deferred<TransportError>();
  let interrupted: TransportError | null = null;

  const interrupt = (error: TransportError): void => {
    if (interrupted !== null) {
      return;
    }
    interrupted = error;
    internalSignal.abort();
    interruption.resolve(error);
  };

  const connectTimer = new OneShotTimer(options.timers, () =>
    interrupt(createTransportError('Timeout')),
  );
  const idleTimer = new OneShotTimer(options.timers, () =>
    interrupt(createTransportError('Timeout')),
  );
  const totalTimer = new OneShotTimer(options.timers, () =>
    interrupt(createTransportError('Timeout')),
  );

  const onCallerAbort = (): void => interrupt(createTransportError('Aborted'));
  signal.addEventListener('abort', onCallerAbort);

  /** Race a promise against the terminal interruption. */
  const race = async <T>(work: Promise<T>): Promise<T> => {
    const outcome = await Promise.race([
      work.then((value) => ({ kind: 'value' as const, value })),
      interruption.promise.then((error) => ({ kind: 'error' as const, error })),
    ]);
    if (outcome.kind === 'error') {
      throw new InterruptionError(outcome.error);
    }
    return outcome.value;
  };

  let deliveredTerminal = false;
  const emit = (event: StreamEvent): void => {
    if (deliveredTerminal) {
      return;
    }
    try {
      request.onEvent(event);
    } catch (error) {
      throw new HandlerError(error);
    }
    if (isTerminalStreamEvent(event)) {
      deliveredTerminal = true;
    }
  };
  const emitAll = (events: readonly StreamEvent[]): void => {
    for (const event of events) {
      emit(event);
      if (deliveredTerminal) {
        return;
      }
    }
  };
  const emitError = (error: TransportError): void => emit({ type: 'error', error });

  let reader: ByteStreamReader | null = null;
  let decoder: StreamDecoder | null = null;
  let readerCancelled = false;
  const cancelReader = async (reason: string): Promise<void> => {
    if (reader === null || readerCancelled) {
      return;
    }
    readerCancelled = true;
    try {
      await reader.cancel(reason);
    } catch {
      // Releasing the body is best effort; the typed failure is already known.
    }
  };

  totalTimer.arm(options.timeouts.totalMs);

  try {
    if (signal.aborted) {
      emitError(createTransportError('Aborted'));
      return;
    }

    // 1. Policy gate: origin, consent, pairing and downgrade, all offline.
    const policy = authorizeTransportRequest({
      classification: request.classification,
      requestUrl: request.request.url,
      provider: request.provider,
    });
    if (!policy.ok) {
      emitError(policy.error);
      return;
    }

    // 2. Peer check, under the connect deadline.
    connectTimer.arm(options.timeouts.connectMs);
    const peer = await race(
      authorizePeerConnection({
        classification: request.classification,
        requestUrl: request.request.url,
        verifier: options.verifier,
      }),
    );
    if (!peer.ok) {
      emitError(peer.error);
      return;
    }

    // 3. Driver open, still under the connect deadline. The request is
    //    written at most once; there is no retry path anywhere below.
    const response = await race(options.driver.open(request.request, internalSignal));
    connectTimer.cancel();

    if (!peerEvidenceMatches(peer.evidence, response.peerEvidence)) {
      emitError(createTransportError('PeerUnverifiable'));
      return;
    }

    // 4. Status and redirect check, before any body byte is read.
    if (
      !Number.isInteger(response.status) ||
      response.status < 100 ||
      response.status > 599
    ) {
      emitError(createTransportError('Network'));
      return;
    }
    reader = response.body.getReader();
    const redirect = authorizeTransportResponse(response.status);
    if (redirect !== null) {
      emitError(redirect);
      await cancelReader('redirect');
      return;
    }
    const statusError = request.protocol.decodeHttpStatus(response.status);
    if (statusError !== null) {
      emit(statusError);
      await cancelReader('http-status');
      return;
    }

    // 5-7. Caps, SSE parse and protocol decode.
    decoder = request.protocol.createStreamDecoder();
    const activeDecoder = decoder;
    const parser = new SseParser(options.limits.sse);
    let totalBytes = 0;
    let streamEnded = false;

    while (!deliveredTerminal && !streamEnded) {
      idleTimer.arm(options.timeouts.idleMs);
      let chunk;
      try {
        chunk = await race(reader.read());
      } finally {
        idleTimer.cancel();
      }

      if (chunk.done) {
        streamEnded = true;
        break;
      }

      totalBytes += chunk.value.byteLength;
      if (totalBytes > options.limits.maxResponseBytes) {
        emitError(createTransportError('ResponseTooLarge'));
        await cancelReader('byte-cap');
        return;
      }

      const parsed = parser.push(chunk.value);
      for (const sseEvent of parsed.events) {
        emitAll(activeDecoder.push(sseEvent));
        if (deliveredTerminal) {
          break;
        }
      }
      if (parsed.error !== null) {
        emitError(parsed.error);
        await cancelReader('parse-error');
        return;
      }
    }

    if (deliveredTerminal) {
      // A protocol terminal (e.g. `[DONE]`) arrived before the body ended.
      await cancelReader('terminal');
      return;
    }

    const finished = parser.finish();
    if (finished.error !== null) {
      emitError(finished.error);
      return;
    }
    // 8. The decoder always ends with exactly one terminal event.
    emitAll(activeDecoder.finish());
  } catch (error) {
    if (error instanceof HandlerError) {
      await cancelReader('handler-error');
      throw error.cause;
    }
    if (error instanceof InterruptionError) {
      const transportError = error.transportError;
      if (transportError.code === 'Aborted' && decoder !== null) {
        // The caller aborted an open stream: the protocol maps it to a
        // terminal `aborted` stop. Before the body opened there is no stream
        // to abort, so the typed error is the terminal event.
        emitAll(decoder.abort());
      } else {
        emitError(transportError);
      }
      await cancelReader('interrupted');
      return;
    }
    if (error instanceof DriverError) {
      emitError(error.error);
      await cancelReader('driver-error');
      return;
    }
    // Any other platform/driver text is never forwarded.
    emitError(createTransportError('Network'));
    await cancelReader('network-error');
    return;
  } finally {
    connectTimer.cancel();
    idleTimer.cancel();
    totalTimer.cancel();
    signal.removeEventListener('abort', onCallerAbort);
  }
}

/** Bind a protocol adapter's functions into a pipeline `ProtocolBinding`. */
export function createProtocolBinding(adapter: {
  decodeHttpStatus(status: number): ReturnType<ProtocolBinding['decodeHttpStatus']>;
  createStreamDecoder(): StreamDecoder;
}): ProtocolBinding {
  return {
    decodeHttpStatus: (status) => adapter.decodeHttpStatus(status),
    createStreamDecoder: () => adapter.createStreamDecoder(),
  };
}
