/// <reference types="node" />
/**
 * Loopback fake-provider proof for the approved OpenAI Responses web-search
 * path (ADR 0010, plan step 23).
 *
 * The real core request preparation, policy resolver, protocol encoder and
 * stream decoder run through the shared transport pipeline against the
 * deterministic fake provider. No external network is contacted.
 */
import { describe, expect, it } from 'vitest';

import {
  classifyEndpoint,
  grantWebSearchTurnPermission,
  prepareChatStream,
  type ModelDocument,
  type ProviderDocument,
  type SecretRef,
  type SecretSource,
  type StreamEvent,
  type TransportThinking,
} from '@pi-mobile/core';

// @ts-expect-error - the fake provider is plain tooling JavaScript with no type declarations.
import { createFakeProvider } from '../../../../tooling/fake-provider/server.mjs';

import { createNodeConnectionDriver } from './node-driver.js';
import { createNodePeerVerifier } from './node-peer.js';
import { createProtocolBinding, runTransportPipeline } from './pipeline.js';
import type { TimerPort } from './types.js';

interface FakeProvider {
  readonly requests: readonly {
    readonly method: string;
    readonly path: string;
    readonly origin: string | null;
    readonly headerNames: readonly string[];
  }[];
  readonly searchChecks: readonly {
    readonly protocol: string;
    readonly ok: boolean;
    readonly error: string | null;
  }[];
  listen(port?: number): Promise<string>;
  close(): Promise<void>;
}

const startFakeProvider = createFakeProvider as (options?: {
  defaultScenario?: string;
  slowDelayMs?: number;
}) => FakeProvider;

const SECRET_REF = 'sref_aaaaaaaaaaaaaaaa' as SecretRef;
const SECRET_SOURCE: SecretSource = {
  async read() {
    return new Uint8Array([102, 97, 107, 101]);
  },
};

const MODEL: ModelDocument = {
  id: 'model-search',
  provider: 'provider-search',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
  wireId: 'vendor/search-model',
};

function provider(baseUrl: string, scenario: string): ProviderDocument {
  return {
    id: 'provider-search',
    name: 'Provider Search',
    baseUrl: `${baseUrl}/scenario-${scenario}/v1`,
    api: 'openai-responses',
    allowLanHttp: false,
    headers: { authorization: SECRET_REF },
  };
}

function timerPort(): TimerPort {
  return {
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as number),
  };
}

function verifier() {
  return createNodePeerVerifier({
    resolve: async () => {
      throw new Error('a loopback literal must not resolve');
    },
    connect: async () => {
      throw new Error('a loopback literal must not open a second socket');
    },
  });
}

function searchPermission(providerDoc: ProviderDocument, turnRef: string) {
  return grantWebSearchTurnPermission({
    turnRef,
    provider: providerDoc,
    model: MODEL,
  });
}

async function runSearch(options: {
  readonly baseUrl: string;
  readonly scenario: string;
  readonly turnRef: string;
  readonly permission?: unknown;
  readonly onEvent?: (event: StreamEvent) => void;
  readonly signal?: AbortSignal;
}): Promise<{ readonly events: StreamEvent[]; readonly fake: FakeProvider }> {
  const fake = startFakeProvider();
  const baseUrl = options.baseUrl === '' ? await fake.listen(0) : options.baseUrl;
  try {
    const providerDoc = provider(baseUrl, options.scenario);
    const prepared = await prepareChatStream({
      provider: providerDoc,
      model: MODEL,
      messages: [{ role: 'user', content: 'unique-query-marker-should-not-leak' }],
      thinking: { enabled: false } satisfies TransportThinking,
      maxOutputTokens: 128,
      signal: options.signal ?? new AbortController().signal,
      correlationId: options.turnRef,
      secretSource: SECRET_SOURCE,
      webSearch: {
        permission: options.permission ?? searchPermission(providerDoc, options.turnRef),
      },
    });
    expect(prepared.ok).toBe(true);
    if (!prepared.ok) {
      throw new Error(`prepare failed: ${prepared.error.code}`);
    }
    const events: StreamEvent[] = [];
    const classification = classifyEndpoint(providerDoc.baseUrl, {
      allowLanHttp: false,
    });
    expect(classification.decision).toBe('allow');
    await runTransportPipeline(
      {
        provider: providerDoc,
        classification,
        request: {
          url: prepared.plan.url,
          method: prepared.plan.method,
          headers: prepared.plan.headers,
          body: prepared.plan.body,
        },
        protocol: createProtocolBinding(prepared.plan),
        signal: options.signal ?? new AbortController().signal,
        onEvent: (event) => {
          events.push(event);
          options.onEvent?.(event);
        },
      },
      {
        driver: createNodeConnectionDriver({
          resolve: async () => ['127.0.0.1'],
        }),
        verifier: verifier(),
        timers: timerPort(),
        timeouts: prepared.plan.timeouts ?? {
          connectMs: 2000,
          idleMs: 2000,
          totalMs: 10_000,
        },
        limits: prepared.plan.limits ?? {
          maxResponseBytes: 1024 * 1024,
          sse: { maxEventBytes: 64 * 1024, maxBufferedBytes: 128 * 1024, maxEvents: 64 },
        },
      },
    );
    return { events, fake };
  } finally {
    await fake.close();
  }
}

function statuses(events: readonly StreamEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'search-status' ? [event.status] : []));
}

function annotations(events: readonly StreamEvent[]) {
  return events.flatMap((event) => (event.type === 'source-annotation' ? [event.annotation] : []));
}

function errorCode(events: readonly StreamEvent[]): string | undefined {
  const last = events[events.length - 1];
  return last?.type === 'error' ? last.error.code : undefined;
}

describe('OpenAI Responses web-search through the loopback fake provider', () => {
  it('validates the exact request shape and decodes searching, citations and completion', async () => {
    const { events, fake } = await runSearch({
      baseUrl: '',
      scenario: 'web-search',
      turnRef: 'turn-web',
    });
    expect(
      events.some((event) => event.type === 'search-status' && event.status === 'searching'),
    ).toBe(true);
    expect(annotations(events)).toEqual([
      {
        version: 1,
        title: 'Fake source A',
        url: 'https://sources.example/a',
        startIndex: 0,
        endIndex: 4,
      },
      {
        version: 1,
        title: 'Fake source B',
        url: 'https://sources.example/b',
        startIndex: 5,
        endIndex: 10,
      },
    ]);
    expect(
      events
        .filter((event) => event.type === 'text-delta')
        .map((event) => (event.type === 'text-delta' ? event.text : ''))
        .join(''),
    ).toBe('Fake cited answer.');
    expect(events.at(-1)).toEqual({ type: 'stop', reason: 'stop' });
    expect(events.every((event) => event.type !== 'error')).toBe(true);
    expect(fake.searchChecks.at(-1)).toEqual({
      protocol: 'openai-responses',
      ok: true,
      error: null,
    });
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain('unique-query-marker-should-not-leak');
    expect(serialized).not.toContain('sref_');
    expect(JSON.stringify(fake.requests)).not.toContain('unique-query-marker-should-not-leak');
    expect(JSON.stringify(fake.requests)).not.toContain('sref_');
    expect(fake.requests.every((entry) => Object.keys(entry).length === 4)).toBe(true);
  });

  it('reports no-sources for a completed search without citations', async () => {
    const { events } = await runSearch({
      baseUrl: '',
      scenario: 'web-search-no-sources',
      turnRef: 'turn-no-sources',
    });
    expect(statuses(events)).toEqual(['searching', 'no-sources']);
    expect(annotations(events)).toEqual([]);
    expect(events.at(-1)).toEqual({ type: 'stop', reason: 'stop' });
  });

  it('fails closed for fabricated, malformed and over-limit search streams', async () => {
    for (const scenario of [
      'web-search-fabricated-citation',
      'web-search-malformed-citation',
      'web-search-over-limit',
    ]) {
      const { events } = await runSearch({
        baseUrl: '',
        scenario,
        turnRef: `turn-${scenario}`,
      });
      expect(errorCode(events)).toBe('MalformedStream');
      expect(annotations(events)).toEqual([]);
    }
  });

  it('stops hard on provider-reported rate/budget exhaustion', async () => {
    const { events } = await runSearch({
      baseUrl: '',
      scenario: 'web-search-budget',
      turnRef: 'turn-budget',
    });
    expect(statuses(events)).toContain('unavailable');
    const last = events.at(-1);
    expect(last?.type).toBe('error');
    if (last?.type === 'error' && last.error.code === 'HttpStatus') {
      expect(last.error.status).toBe(429);
    } else {
      throw new Error('expected HttpStatus 429');
    }
    expect(JSON.stringify(events)).not.toContain('exhausted');
  });

  it('cancels an in-flight search and reports stopped with zero retry', async () => {
    const controller = new AbortController();
    let aborted = false;
    const { events, fake } = await runSearch({
      baseUrl: '',
      scenario: 'web-search-slow',
      turnRef: 'turn-cancel',
      signal: controller.signal,
      onEvent: (event) => {
        if (!aborted && event.type === 'search-status' && event.status === 'searching') {
          aborted = true;
          controller.abort();
        }
      },
    });
    expect(statuses(events)).toContain('stopped');
    expect(events.at(-1)).toEqual({ type: 'stop', reason: 'aborted' });
    expect(fake.requests).toHaveLength(1);
  });
});
