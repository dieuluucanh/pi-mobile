/**
 * Offline specs for the shared transport pipeline (F2 Step 20).
 *
 * The only connection is a fake driver; the only clock is a fake `TimerPort`.
 * Core's real SSE parser and `openai-completions` decoder are used, so the
 * tests cover the actual integration rather than a second implementation.
 */

import { describe, expect, it } from 'vitest';

import {
  OpenAiCompletionsStreamDecoder,
  classifyEndpoint,
  createTransportError,
  decodeOpenAiCompletionsHttpStatus,
  type ProviderDocument,
  type StreamEvent,
} from '@pi-mobile/core';

import { runTransportPipeline } from './pipeline.js';
import type { PeerEvidence, PeerVerifier } from './peer.js';
import {
  DriverError,
  type AbortSignalLike,
  type ByteChunk,
  type ByteStream,
  type ByteStreamReader,
  type ConnectionDriver,
  type DriverRequest,
  type DriverResponse,
  type ProtocolBinding,
  type TimerPort,
  type TransportLimits,
  type TransportTimeouts,
} from './types.js';

const PROVIDER: ProviderDocument = {
  id: 'provider-a',
  name: 'Provider A',
  baseUrl: 'https://api.openai.com/v1',
  api: 'openai-completions',
  allowLanHttp: false,
};

const CLASSIFICATION = classifyEndpoint(PROVIDER.baseUrl, { allowLanHttp: false });

const REQUEST: DriverRequest = {
  url: 'https://api.openai.com/v1/chat/completions',
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: '{}',
};

const TIMEOUTS: TransportTimeouts = { connectMs: 1000, idleMs: 500, totalMs: 5000 };
const LIMITS: TransportLimits = {
  maxResponseBytes: 1024,
  sse: { maxEventBytes: 512, maxBufferedBytes: 1024, maxEvents: 10 },
};

const encoder = new TextEncoder();

function sse(...frames: string[]): Uint8Array[] {
  return frames.map((frame) => encoder.encode(frame));
}

function dataFrame(payload: string): string {
  return `data: ${payload}\n\n`;
}

/** Flush the promise chains the pipeline awaits. */
async function settle(): Promise<void> {
  for (let index = 0; index < 20; index += 1) {
    await Promise.resolve();
  }
}

interface ScheduledTimer {
  readonly id: number;
  readonly at: number;
  readonly callback: () => void;
}

/** A deterministic timer port: nothing runs until `advance`. */
class FakeTimers implements TimerPort<number> {
  now = 0;
  private nextId = 1;
  private readonly tasks = new Map<number, ScheduledTimer>();

  setTimeout(callback: () => void, delayMs: number): number {
    const id = this.nextId;
    this.nextId += 1;
    this.tasks.set(id, { id, at: this.now + delayMs, callback });
    return id;
  }

  clearTimeout(handle: number): void {
    this.tasks.delete(handle);
  }

  get pending(): number {
    return this.tasks.size;
  }

  advance(ms: number): void {
    const target = this.now + ms;
    for (;;) {
      const due = [...this.tasks.values()]
        .filter((task) => task.at <= target)
        .sort((left, right) => left.at - right.at || left.id - right.id)[0];
      if (due === undefined) {
        break;
      }
      this.tasks.delete(due.id);
      this.now = due.at;
      due.callback();
    }
    this.now = target;
  }
}

class TestSignal implements AbortSignalLike {
  aborted = false;
  private readonly listeners = new Set<() => void>();

  addEventListener(type: 'abort', listener: () => void): void {
    if (type === 'abort' && !this.aborted) {
      this.listeners.add(listener);
    }
  }

  removeEventListener(type: 'abort', listener: () => void): void {
    if (type === 'abort') {
      this.listeners.delete(listener);
    }
  }

  abort(): void {
    if (this.aborted) {
      return;
    }
    this.aborted = true;
    const listeners = [...this.listeners];
    this.listeners.clear();
    for (const listener of listeners) {
      listener();
    }
  }
}

interface ScriptedBody {
  readonly body: ByteStream;
  readonly reads: number;
  readonly cancels: string[];
}

function scriptedBody(
  chunks: readonly Uint8Array[],
  options: { readonly hangAfterChunks?: boolean; readonly failAfterChunks?: boolean } = {},
): ScriptedBody {
  const cancels: string[] = [];
  let index = 0;
  let reads = 0;
  const reader: ByteStreamReader = {
    async read(): Promise<ByteChunk> {
      reads += 1;
      if (index < chunks.length) {
        const value = chunks[index];
        index += 1;
        if (value === undefined) {
          return { done: true };
        }
        return { done: false, value };
      }
      if (options.hangAfterChunks === true) {
        return new Promise<ByteChunk>(() => {
          // Never settles: the pipeline's deadline must win the race.
        });
      }
      if (options.failAfterChunks === true) {
        throw new Error('platform body failure at 10.0.0.1');
      }
      return { done: true };
    },
    async cancel(reason?: unknown): Promise<void> {
      cancels.push(String(reason));
    },
  };
  return {
    body: { getReader: () => reader },
    get reads() {
      return reads;
    },
    cancels,
  };
}

interface DriverScript {
  readonly status?: number;
  readonly body?: ByteStream;
  readonly evidence?: PeerEvidence;
  readonly open?: (signal: AbortSignalLike) => Promise<DriverResponse>;
}

interface FakeDriver {
  readonly driver: ConnectionDriver;
  readonly requests: DriverRequest[];
  readonly signals: AbortSignalLike[];
}

function fakeDriver(script: DriverScript = {}): FakeDriver {
  const requests: DriverRequest[] = [];
  const signals: AbortSignalLike[] = [];
  const driver: ConnectionDriver = {
    async open(request, signal): Promise<DriverResponse> {
      requests.push(request);
      signals.push(signal);
      if (script.open !== undefined) {
        return script.open(signal);
      }
      return {
        status: script.status ?? 200,
        header: () => undefined,
        body: script.body ?? scriptedBody([]).body,
        peerEvidence: script.evidence ?? { satisfiedBy: 'tls', hostname: 'api.openai.com' },
      };
    },
  };
  return { driver, requests, signals };
}

interface FakeVerifier {
  readonly verifier: PeerVerifier;
  readonly calls: number;
}

function tlsVerifier(capabilities: readonly ('tls' | 'connected-address')[] = ['tls']): FakeVerifier {
  let calls = 0;
  return {
    get calls() {
      return calls;
    },
    verifier: {
      capabilities: () => [...capabilities],
      async verify(request) {
        calls += 1;
        return request.kind === 'tls'
          ? { satisfiedBy: 'tls', hostname: request.hostname }
          : { satisfiedBy: 'connected-address', hostname: request.hostname, address: '127.0.0.1' };
      },
    },
  };
}

const BINDING: ProtocolBinding = {
  decodeHttpStatus: decodeOpenAiCompletionsHttpStatus,
  createStreamDecoder: () => new OpenAiCompletionsStreamDecoder(),
};

interface RunOptions {
  readonly driver?: ConnectionDriver;
  readonly verifier?: PeerVerifier;
  readonly timers?: FakeTimers;
  readonly signal?: TestSignal;
  readonly timeouts?: TransportTimeouts;
  readonly limits?: TransportLimits;
}

interface RunResult {
  readonly events: StreamEvent[];
  readonly timers: FakeTimers;
}

async function run(options: RunOptions = {}): Promise<RunResult> {
  const events: StreamEvent[] = [];
  const timers = options.timers ?? new FakeTimers();
  await runTransportPipeline(
    {
      provider: PROVIDER,
      classification: CLASSIFICATION,
      request: REQUEST,
      protocol: BINDING,
      signal: options.signal ?? new TestSignal(),
      onEvent: (event) => events.push(event),
    },
    {
      driver: options.driver ?? fakeDriver().driver,
      verifier: options.verifier ?? tlsVerifier().verifier,
      timers,
      timeouts: options.timeouts ?? TIMEOUTS,
      limits: options.limits ?? LIMITS,
    },
  );
  return { events, timers };
}

function terminalCode(events: readonly StreamEvent[]): string {
  const terminal = events.at(-1);
  if (terminal?.type === 'error') {
    return terminal.error.code;
  }
  if (terminal?.type === 'stop') {
    return `stop:${terminal.reason}`;
  }
  return 'none';
}

describe('runTransportPipeline success path', () => {
  it('parses SSE, decodes the protocol and emits exactly one terminal event', async () => {
    const body = scriptedBody(
      sse(
        dataFrame('{"choices":[{"delta":{"content":"Hel"}}]}'),
        dataFrame('{"choices":[{"delta":{"content":"lo"},"finish_reason":"stop"}]}'),
        dataFrame('[DONE]'),
      ),
    );
    const driver = fakeDriver({ body: body.body });
    const verifier = tlsVerifier();
    const { events, timers } = await run({ driver: driver.driver, verifier: verifier.verifier });

    expect(events).toEqual([
      { type: 'start' },
      { type: 'text-delta', text: 'Hel' },
      { type: 'text-delta', text: 'lo' },
      { type: 'stop', reason: 'stop' },
    ]);
    expect(events.filter((event) => event.type === 'stop' || event.type === 'error')).toHaveLength(1);
    expect(driver.requests).toHaveLength(1);
    expect(verifier.calls).toBe(1);
    expect(body.cancels).toEqual(['terminal']);
    expect(timers.pending).toBe(0);
  });

  it('finishes the decoder when the body ends without a protocol terminal', async () => {
    const body = scriptedBody(sse(dataFrame('{"choices":[{"delta":{"content":"Hi"}}]}')));
    const { events, timers } = await run({ driver: fakeDriver({ body: body.body }).driver });

    expect(events).toEqual([
      { type: 'start' },
      { type: 'text-delta', text: 'Hi' },
      { type: 'stop', reason: 'unknown' },
    ]);
    expect(timers.pending).toBe(0);
  });
});

describe('runTransportPipeline status and redirect handling', () => {
  it('refuses a redirect without reading the body or Location', async () => {
    const body = scriptedBody(sse(dataFrame('should-not-be-read')));
    const driver = fakeDriver({ status: 302, body: body.body });
    const { events, timers } = await run({ driver: driver.driver });

    expect(events).toEqual([
      { type: 'error', error: createTransportError('RedirectRefused') },
    ]);
    expect(body.reads).toBe(0);
    expect(body.cancels).toEqual(['redirect']);
    expect(driver.requests).toHaveLength(1);
    expect(timers.pending).toBe(0);
  });

  it('maps a non-2xx status to the protocol error without echoing body text', async () => {
    const body = scriptedBody(sse(dataFrame('Unauthorized sk-live-NOT-A-REAL-KEY')));
    const { events, timers } = await run({
      driver: fakeDriver({ status: 401, body: body.body }).driver,
    });

    expect(terminalCode(events)).toBe('HttpStatus');
    expect(events).toEqual([
      { type: 'error', error: createTransportError('HttpStatus', 401) },
    ]);
    expect(JSON.stringify(events)).not.toContain('Unauthorized');
    expect(JSON.stringify(events)).not.toContain('sk-live');
    expect(body.reads).toBe(0);
    expect(timers.pending).toBe(0);
  });
});

describe('runTransportPipeline caps', () => {
  it('enforces the cumulative byte cap and cancels the reader', async () => {
    const body = scriptedBody(sse(dataFrame('{"choices":[]}'), dataFrame('{"choices":[]}')));
    const { events, timers } = await run({
      driver: fakeDriver({ body: body.body }).driver,
      limits: { ...LIMITS, maxResponseBytes: 10 },
    });

    expect(terminalCode(events)).toBe('ResponseTooLarge');
    expect(body.cancels).toEqual(['byte-cap']);
    expect(timers.pending).toBe(0);
  });

  it('enforces the SSE event cap and keeps events completed before the failure', async () => {
    const body = scriptedBody(
      sse(
        dataFrame('{"choices":[{"delta":{"content":"first"}}]}'),
        dataFrame('{"choices":[{"delta":{"content":"second"}}]}'),
      ),
    );
    const { events, timers } = await run({
      driver: fakeDriver({ body: body.body }).driver,
      limits: { ...LIMITS, sse: { ...LIMITS.sse, maxEvents: 1 } },
    });

    expect(events).toEqual([
      { type: 'start' },
      { type: 'text-delta', text: 'first' },
      { type: 'error', error: createTransportError('ResponseTooLarge') },
    ]);
    expect(body.cancels).toEqual(['parse-error']);
    expect(timers.pending).toBe(0);
  });
});

describe('runTransportPipeline timeouts', () => {
  it('enforces the connect deadline and leaves no timer pending', async () => {
    const driver = fakeDriver({
      open: () =>
        new Promise<DriverResponse>(() => {
          // Never settles: the connect deadline must win.
        }),
    });
    const timers = new FakeTimers();
    const runPromise = run({ driver: driver.driver, timers });

    await settle();
    timers.advance(TIMEOUTS.connectMs);
    const { events } = await runPromise;

    expect(events).toEqual([{ type: 'error', error: createTransportError('Timeout') }]);
    expect(driver.requests).toHaveLength(1);
    expect(driver.signals[0]?.aborted).toBe(true);
    expect(timers.pending).toBe(0);
  });

  it('enforces the total deadline even when the connect deadline is longer', async () => {
    const driver = fakeDriver({
      open: () => new Promise<DriverResponse>(() => undefined),
    });
    const timers = new FakeTimers();
    const runPromise = run({
      driver: driver.driver,
      timers,
      timeouts: { connectMs: 5000, idleMs: 500, totalMs: 1000 },
    });

    timers.advance(1000);
    const { events } = await runPromise;

    expect(terminalCode(events)).toBe('Timeout');
    expect(timers.pending).toBe(0);
  });

  it('enforces the idle deadline while waiting for body bytes and cancels the reader', async () => {
    const body = scriptedBody([], { hangAfterChunks: true });
    const driver = fakeDriver({ body: body.body });
    const timers = new FakeTimers();
    const runPromise = run({ driver: driver.driver, timers });

    await settle();
    timers.advance(TIMEOUTS.idleMs);
    const { events } = await runPromise;

    expect(events).toEqual([{ type: 'error', error: createTransportError('Timeout') }]);
    expect(body.cancels).toEqual(['interrupted']);
    expect(timers.pending).toBe(0);
  });
});

describe('runTransportPipeline abort', () => {
  it('aborts the driver signal when the caller aborts before the response', async () => {
    const driver = fakeDriver({
      open: () => new Promise<DriverResponse>(() => undefined),
    });
    const signal = new TestSignal();
    const timers = new FakeTimers();
    const runPromise = run({ driver: driver.driver, signal, timers });

    await settle();
    signal.abort();
    const { events } = await runPromise;

    expect(events).toEqual([{ type: 'error', error: createTransportError('Aborted') }]);
    expect(driver.signals[0]?.aborted).toBe(true);
    expect(timers.pending).toBe(0);
  });

  it('maps a caller abort during the body to the protocol aborted stop and cancels the reader', async () => {
    const body = scriptedBody([], { hangAfterChunks: true });
    const driver = fakeDriver({ body: body.body });
    const signal = new TestSignal();
    const timers = new FakeTimers();
    const runPromise = run({ driver: driver.driver, signal, timers });

    await settle();
    signal.abort();
    const { events } = await runPromise;

    expect(events).toEqual([
      { type: 'start' },
      { type: 'stop', reason: 'aborted' },
    ]);
    expect(body.cancels).toEqual(['interrupted']);
    expect(timers.pending).toBe(0);
  });
});

describe('runTransportPipeline refusals and driver failures', () => {
  it('refuses a denied endpoint before opening the driver', async () => {
    const deniedProvider: ProviderDocument = {
      ...PROVIDER,
      baseUrl: 'http://169.254.169.254/latest',
    };
    const driver = fakeDriver();
    const events: StreamEvent[] = [];
    const timers = new FakeTimers();
    await runTransportPipeline(
      {
        provider: deniedProvider,
        classification: classifyEndpoint(deniedProvider.baseUrl, { allowLanHttp: false }),
        request: { ...REQUEST, url: 'http://169.254.169.254/latest/meta-data' },
        protocol: BINDING,
        signal: new TestSignal(),
        onEvent: (event) => events.push(event),
      },
      {
        driver: driver.driver,
        verifier: tlsVerifier().verifier,
        timers,
        timeouts: TIMEOUTS,
        limits: LIMITS,
      },
    );

    expect(terminalCode(events)).toBe('EndpointDenied');
    expect(driver.requests).toHaveLength(0);
    expect(timers.pending).toBe(0);
  });

  it('refuses a request whose origin escapes the classified endpoint', async () => {
    const driver = fakeDriver();
    const events: StreamEvent[] = [];
    const timers = new FakeTimers();
    await runTransportPipeline(
      {
        provider: PROVIDER,
        classification: CLASSIFICATION,
        request: { ...REQUEST, url: 'https://api.openai.com.evil.test/v1/chat/completions' },
        protocol: BINDING,
        signal: new TestSignal(),
        onEvent: (event) => events.push(event),
      },
      {
        driver: driver.driver,
        verifier: tlsVerifier().verifier,
        timers,
        timeouts: TIMEOUTS,
        limits: LIMITS,
      },
    );

    expect(terminalCode(events)).toBe('EndpointDenied');
    expect(driver.requests).toHaveLength(0);
    expect(timers.pending).toBe(0);
  });

  it('refuses when the runtime cannot verify the peer, without opening the driver', async () => {
    const driver = fakeDriver();
    const { events, timers } = await run({
      driver: driver.driver,
      verifier: tlsVerifier([]).verifier,
    });

    expect(terminalCode(events)).toBe('PeerUnverifiable');
    expect(driver.requests).toHaveLength(0);
    expect(timers.pending).toBe(0);
  });

  it('refuses driver peer evidence that does not match the authorized check', async () => {
    const body = scriptedBody(sse(dataFrame('[DONE]')));
    const { events, timers } = await run({
      driver: fakeDriver({
        body: body.body,
        evidence: { satisfiedBy: 'url-literal', address: '127.0.0.1' },
      }).driver,
    });

    expect(terminalCode(events)).toBe('PeerUnverifiable');
    expect(body.reads).toBe(0);
    expect(timers.pending).toBe(0);
  });

  it('maps an unknown driver error to Network and never forwards its text', async () => {
    const driver = fakeDriver({
      open: async () => {
        throw new Error('connect ECONNREFUSED 10.0.0.1:443');
      },
    });
    const { events, timers } = await run({ driver: driver.driver });

    expect(events).toEqual([{ type: 'error', error: createTransportError('Network') }]);
    expect(JSON.stringify(events)).not.toContain('10.0.0.1');
    expect(timers.pending).toBe(0);
  });

  it('keeps a typed DriverError', async () => {
    const driver = fakeDriver({
      open: async () => {
        throw new DriverError(createTransportError('PlatformBlocked'));
      },
    });
    const { events } = await run({ driver: driver.driver });

    expect(terminalCode(events)).toBe('PlatformBlocked');
  });

  it('maps a body read failure to one Network error and never retries', async () => {
    const body = scriptedBody([], { failAfterChunks: true });
    const driver = fakeDriver({ body: body.body });
    const { events, timers } = await run({ driver: driver.driver });

    expect(events).toEqual([{ type: 'error', error: createTransportError('Network') }]);
    expect(driver.requests).toHaveLength(1);
    expect(body.cancels).toEqual(['network-error']);
    expect(timers.pending).toBe(0);
  });

  it('rethrows a caller onEvent failure instead of turning it into a transport error', async () => {
    const timers = new FakeTimers();
    await expect(
      runTransportPipeline(
        {
          provider: PROVIDER,
          classification: CLASSIFICATION,
          request: REQUEST,
          protocol: BINDING,
          signal: new TestSignal(),
          onEvent: () => {
            throw new Error('handler boom');
          },
        },
        {
          driver: fakeDriver().driver,
          verifier: tlsVerifier().verifier,
          timers,
          timeouts: TIMEOUTS,
          limits: LIMITS,
        },
      ),
    ).rejects.toThrow('handler boom');
    expect(timers.pending).toBe(0);
  });
});
