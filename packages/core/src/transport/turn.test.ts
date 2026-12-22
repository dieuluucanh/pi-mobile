import { describe, expect, it, vi } from 'vitest';

import { decodePiSession, encodePiSession, type PiMessageEntry } from '../pi/index.js';
import {
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  type SessionPayload,
} from '../session/payload.js';
import { createTransportError } from './errors.js';
import type { StreamEvent } from './events.js';
import { TurnAccumulator, type TurnAccumulatorInput, type TurnResult } from './turn.js';

const SESSION_ID = 'turn-session';
const WORKSPACE_ID = 'workspace-1';
const T0 = '2026-12-13T10:00:00.000Z';
const T1 = '2026-12-13T10:05:00.000Z';
const T2 = '2026-12-13T10:10:00.000Z';
const MODEL = {
  provider: 'sample-provider',
  model: 'sample-text',
  api: 'anthropic-messages',
} as const;

function baseDocument(): SessionPayload {
  return appendMessage(
    createSessionPayload({ sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, createdAt: T0 }),
    { role: 'user', text: 'summarize the sample files', now: T0 },
  );
}

function accumulator(overrides: Partial<TurnAccumulatorInput> = {}): TurnAccumulator {
  return new TurnAccumulator({ document: baseDocument(), now: T1, model: MODEL, ...overrides });
}

function trailingMessage(document: SessionPayload): PiMessageEntry {
  const entry = document.entries.at(-1);
  if (entry === undefined || entry.kind !== 'known' || entry.type !== 'message') {
    throw new Error('expected a trailing known message entry');
  }
  return entry.value as PiMessageEntry;
}

function entriesWithRole(document: SessionPayload, role: string): PiMessageEntry[] {
  const messages: PiMessageEntry[] = [];
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    const message = entry.value as PiMessageEntry;
    if (message.message.role === role) {
      messages.push(message);
    }
  }
  return messages;
}

function encodeOk(document: SessionPayload): string {
  const result = encodeSessionPayload(document);
  if (!result.ok) {
    throw new Error(`unexpected encode refusal ${result.error.code}`);
  }
  return result.value;
}

function feed(turn: TurnAccumulator, events: readonly StreamEvent[]): TurnResult | null {
  let result: TurnResult | null = null;
  for (const event of events) {
    result = turn.push(event).result ?? result;
  }
  return result;
}

describe('turn accumulation', () => {
  it('accumulates ordered thinking and text deltas and persists one completed entry', () => {
    const turn = accumulator();
    const result = feed(turn, [
      { type: 'start' },
      { type: 'thinking-delta', thinking: 'plan ' },
      { type: 'thinking-delta', thinking: 'the answer' },
      { type: 'text-delta', text: 'Hello ' },
      { type: 'text-delta', text: 'world' },
      { type: 'usage', usage: { input: 10, output: 4 } },
      { type: 'stop', reason: 'stop' },
    ]);

    expect(result).not.toBeNull();
    if (result === null) {
      return;
    }
    expect(result.persistence).toBe('completed');
    expect(result.stopReason).toBe('stop');
    expect(result.error).toBeNull();
    expect(turn.text).toBe('Hello world');
    expect(turn.thinking).toBe('plan the answer');

    expect(result.document.entries).toHaveLength(2);
    expect(entriesWithRole(result.document, 'user')).toHaveLength(1);
    expect(entriesWithRole(result.document, 'assistant')).toHaveLength(1);
    expect(trailingMessage(result.document)).toMatchObject({
      id: `${SESSION_ID}#2`,
      parentId: `${SESSION_ID}#1`,
      timestamp: T1,
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'plan the answer' },
          { type: 'text', text: 'Hello world' },
        ],
        api: 'anthropic-messages',
        provider: 'sample-provider',
        model: 'sample-text',
        usage: { input: 10, output: 4 },
        stopReason: 'stop',
      },
    });
  });

  it('round-trips a partial aborted turn with thinking and usage through the Pi codec', () => {
    const turn = accumulator();
    turn.push({ type: 'start' });
    turn.push({ type: 'thinking-delta', thinking: 'partial thought' });
    turn.push({ type: 'text-delta', text: 'partial answer' });
    turn.push({ type: 'usage', usage: { input: 7, output: 2, totalTokens: 9 } });
    const result = turn.abort();

    expect(result.persistence).toBe('partial');
    expect(result.stopReason).toBe('aborted');
    expect(entriesWithRole(result.document, 'assistant')).toHaveLength(1);
    expect(trailingMessage(result.document).message).toMatchObject({
      content: [
        { type: 'thinking', thinking: 'partial thought' },
        { type: 'text', text: 'partial answer' },
      ],
      usage: { input: 7, output: 2, totalTokens: 9 },
      stopReason: 'aborted',
    });

    const encoded = encodePiSession(result.document);
    expect(encoded.ok).toBe(true);
    if (!encoded.ok) {
      return;
    }
    const decoded = decodePiSession(encoded.value);
    expect(decoded.ok).toBe(true);
    if (!decoded.ok) {
      return;
    }
    expect(decoded.value.header).toEqual(result.document.header);
    expect(decoded.value.entries).toEqual(result.document.entries);
    expect(encodeOk(decoded.value)).toBe(encodeOk(result.document));
  });

  it('persists the partial entry once on an error event after deltas', () => {
    const error = createTransportError('Network');
    const turn = accumulator();
    turn.push({ type: 'text-delta', text: 'half' });
    const result = turn.push({ type: 'error', error }).result;

    expect(result).not.toBeNull();
    if (result === null) {
      return;
    }
    expect(result.persistence).toBe('partial');
    expect(result.stopReason).toBe('error');
    expect(result.error).toEqual(error);

    const after = turn.push({ type: 'text-delta', text: ' more' });
    expect(after.accepted).toBe(false);
    expect(after.result).toBe(result);
    expect(turn.complete()).toBe(result);
    expect(turn.fail()).toBe(result);
    expect(entriesWithRole(result.document, 'assistant')).toHaveLength(1);
    expect(trailingMessage(result.document).message['stopReason']).toBe('error');
  });

  it('persists nothing on an error before any delta and offers a new turn as retry', () => {
    const turn = accumulator();
    const failed = turn.push({ type: 'error', error: createTransportError('Timeout') }).result;

    expect(failed).not.toBeNull();
    if (failed === null) {
      return;
    }
    expect(failed.persistence).toBe('none');
    expect(failed.retryEligible).toBe(true);
    expect(failed.retryRefusal).toBeNull();
    expect(failed.document.entries).toHaveLength(1);

    const retry = turn.retry({ now: T2 });
    expect(retry.ok).toBe(true);
    if (!retry.ok) {
      return;
    }
    retry.turn.push({ type: 'text-delta', text: 'retried' });
    const result = retry.turn.complete();
    expect(trailingMessage(result.document)).toMatchObject({
      id: `${SESSION_ID}#2`,
      timestamp: T2,
      message: { content: [{ type: 'text', text: 'retried' }] },
    });
    expect(entriesWithRole(result.document, 'assistant')).toHaveLength(1);
  });

  it('refuses a retry after a persisted partial and after a completed turn', () => {
    const partial = accumulator();
    partial.push({ type: 'thinking-delta', thinking: 'kept' });
    const partialResult = partial.abort();
    expect(partialResult.retryEligible).toBe(false);
    expect(partialResult.retryRefusal).toBe('assistant-bytes-persisted');
    expect(partial.retry()).toEqual({ ok: false, reason: 'assistant-bytes-persisted' });

    const completed = accumulator();
    completed.push({ type: 'text-delta', text: 'done' });
    completed.complete();
    expect(completed.retry()).toEqual({ ok: false, reason: 'assistant-bytes-persisted' });
  });

  it('refuses a retry before the turn has finished', () => {
    const turn = accumulator();
    expect(turn.retryEligible).toBe(false);
    expect(turn.retryRefusal).toBe('turn-not-finished');
    expect(turn.retry()).toEqual({ ok: false, reason: 'turn-not-finished' });
  });

  it('enforces separate text and thinking byte caps and keeps the accepted prefix', () => {
    const textTurn = accumulator({ budget: { maxTextBytes: 5, maxThinkingBytes: 8 } });
    expect(textTurn.push({ type: 'text-delta', text: 'abc' }).accepted).toBe(true);
    expect(textTurn.push({ type: 'text-delta', text: 'de' }).accepted).toBe(true);
    const refused = textTurn.push({ type: 'text-delta', text: 'f' });

    expect(refused.accepted).toBe(false);
    expect(refused.error?.code).toBe('ResponseTooLarge');
    expect(refused.result?.persistence).toBe('partial');
    expect(refused.result?.stopReason).toBe('error');
    expect(textTurn.text).toBe('abcde');
    expect(trailingMessage(refused.result?.document ?? baseDocument()).message).toMatchObject({
      content: [{ type: 'text', text: 'abcde' }],
      stopReason: 'error',
    });

    const thinkingTurn = accumulator({ budget: { maxTextBytes: 8, maxThinkingBytes: 2 } });
    expect(thinkingTurn.push({ type: 'thinking-delta', thinking: 'é' }).accepted).toBe(true);
    expect(thinkingTurn.push({ type: 'thinking-delta', thinking: 'x' }).accepted).toBe(false);
    expect(thinkingTurn.thinking).toBe('é');
  });

  it('counts a surrogate pair exactly when it is split across deltas', () => {
    const turn = accumulator({ budget: { maxTextBytes: 4, maxThinkingBytes: 4 } });
    expect(turn.push({ type: 'text-delta', text: '\uD83D' }).accepted).toBe(true);
    expect(turn.push({ type: 'text-delta', text: '\uDE00' }).accepted).toBe(true);
    expect(turn.text).toBe('😀');
    expect(turn.push({ type: 'text-delta', text: 'x' }).accepted).toBe(false);
  });

  it('preserves a protocol stop reason on completion', () => {
    const turn = accumulator();
    turn.push({ type: 'text-delta', text: 'cut off' });
    const result = turn.push({ type: 'stop', reason: 'length' }).result;

    expect(result?.persistence).toBe('completed');
    expect(result?.stopReason).toBe('length');
    expect(trailingMessage(result?.document ?? baseDocument()).message['stopReason']).toBe(
      'length',
    );
  });

  it('appends exactly one assistant entry for an empty completed reply', () => {
    const result = accumulator().complete();
    expect(result.persistence).toBe('completed');
    expect(entriesWithRole(result.document, 'assistant')).toHaveLength(1);
    expect(trailingMessage(result.document).message.content).toEqual([{ type: 'text', text: '' }]);
  });

  it('merges usage events without inventing fields', () => {
    const turn = accumulator();
    turn.push({ type: 'usage', usage: { input: 3 } });
    turn.push({ type: 'usage', usage: { output: 4, totalTokens: 7 } });
    expect(turn.usage).toEqual({ input: 3, output: 4, totalTokens: 7 });
  });

  it('produces identical bytes for identical inputs regardless of system time', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const first = accumulator();
      first.push({ type: 'text-delta', text: 'same' });
      const firstBytes = encodeOk(first.complete().document);

      vi.setSystemTime(new Date('2031-06-06T06:06:06.000Z'));
      const second = accumulator();
      second.push({ type: 'text-delta', text: 'same' });
      const secondBytes = encodeOk(second.complete().document);

      expect(secondBytes).toBe(firstBytes);
    } finally {
      vi.useRealTimers();
    }
  });
});
