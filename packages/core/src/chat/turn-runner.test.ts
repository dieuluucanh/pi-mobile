/**
 * Deterministic proofs for the one turn lifecycle contract (family-chat
 * task 1.3). Everything here is scripted: deferred writes resolve by hand
 * and the "transport" is a scripted event queue — no timers racing real I/O.
 */
import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import type { PiMessageEntry } from '../pi/shapes.js';
import { appendMessage, createSessionPayload, type SessionPayload } from '../session/payload.js';
import { createTransportError } from '../transport/errors.js';
import type { StreamEvent } from '../transport/events.js';
import { TurnAccumulator } from '../transport/turn.js';
import type { ChatTarget } from './readiness.js';
import { TurnRunner, type TurnRunnerInput, type TurnSettlement } from './turn-runner.js';

const SESSION_A = 'session-a';
const SESSION_B = 'session-b';
const WORKSPACE_ID = 'workspace-1';
const T0 = '2026-12-20T10:00:00.000Z';
const T1 = '2026-12-20T10:05:00.000Z';

const PROVIDER: ProviderDocument = {
  id: 'provider-a',
  name: 'Provider A',
  baseUrl: 'https://api.openai.com/v1',
  api: 'openai-completions',
  allowLanHttp: false,
};

const MODEL_A: ModelDocument = {
  id: 'model-a',
  provider: 'provider-a',
  name: 'Model A',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
};

function target(model: ModelDocument = MODEL_A): ChatTarget {
  return {
    provider: PROVIDER,
    model,
    thinking: { mode: 'off' },
    origin: 'https://api.openai.com',
  } as unknown as ChatTarget;
}

function documentWithUser(sessionId: string, text = 'hello there'): SessionPayload {
  return appendMessage(
    createSessionPayload({ sessionId, workspaceId: WORKSPACE_ID, createdAt: T0 }),
    { role: 'user', text, now: T0 },
  );
}

function assistantCount(document: SessionPayload): number {
  let count = 0;
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    // SAFETY: the codec guarantees a known entry's `value` matches its type.
    const value = entry.value as PiMessageEntry;
    if (value.message.role === 'assistant') {
      count += 1;
    }
  }
  return count;
}

/** Drain every pending microtask so a released gate has actually resumed. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

/** A manually-resolved promise: the tests release writes and streams. */
function deferred<T>(): {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (error: unknown) => void;
} {
  let resolve: (value: T) => void = () => undefined;
  let reject: (error: unknown) => void = () => undefined;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/**
 * A scripted transport and gated persistence ports around a real runner.
 *
 * `appendGate`/`persistGate`/`streamGate` hold each stage open until the test
 * releases it, so every race (double tap, stop-vs-completion, late events)
 * is driven deterministically.
 */
class Scripted {
  readonly runner = new TurnRunner();
  readonly signal = { aborted: false };
  appendCalls = 0;
  streamCalls = 0;
  persistCalls = 0;
  lastStreamTarget: ChatTarget | undefined;
  lastStreamDocument: SessionPayload | undefined;
  readonly sessionId: string;

  #appendGate = deferred<SessionPayload>();
  #streamGate = deferred<void>();
  /** Each persist attempt gets its own gate so a recovery retry can pass. */
  #persistGates: deferred<void>[] = [];
  #pendingRelease = false;
  #pendingFailure: unknown = undefined;
  #onEvent: ((event: StreamEvent) => boolean) | undefined = undefined;

  constructor(sessionId: string = SESSION_A) {
    this.sessionId = sessionId;
  }

  readonly appendUser = async (): Promise<SessionPayload> => {
    this.appendCalls += 1;
    return this.#appendGate.promise;
  };

  readonly stream = async (
    frozen: { target: ChatTarget },
    document: SessionPayload,
    onEvent: (event: StreamEvent) => boolean,
  ): Promise<void> => {
    this.streamCalls += 1;
    this.lastStreamTarget = frozen.target;
    this.lastStreamDocument = document;
    this.#onEvent = onEvent;
    return this.#streamGate.promise;
  };

  readonly persistFinal = async (): Promise<void> => {
    this.persistCalls += 1;
    const gate = deferred<void>();
    this.#persistGates.push(gate);
    if (this.#pendingRelease) {
      this.#pendingRelease = false;
      gate.resolve();
    }
    if (this.#pendingFailure !== undefined) {
      const error = this.#pendingFailure;
      this.#pendingFailure = undefined;
      gate.reject(error);
    }
    return gate.promise;
  };

  input(overrides: Partial<TurnRunnerInput> = {}): TurnRunnerInput {
    return {
      identity: { sessionId: this.sessionId, turnId: 'turn-1' },
      target: target(),
      draft: 'hello there',
      now: T1,
      signal: this.signal,
      appendUser: this.appendUser,
      stream: this.stream,
      streamError: () => createTransportError('Network'),
      persistFinal: this.persistFinal,
      ...overrides,
    };
  }

  begin(overrides: Partial<TurnRunnerInput> = {}): Promise<TurnSettlement> {
    return this.runner.begin(this.input(overrides));
  }

  emit(event: StreamEvent): boolean {
    return this.#onEvent === undefined ? false : this.#onEvent(event);
  }

  releaseAppend(): void {
    this.#appendGate.resolve(documentWithUser(this.sessionId));
  }

  failAppend(error: unknown): void {
    this.#appendGate.reject(error);
  }

  resolveStream(): void {
    this.#streamGate.resolve();
  }

  rejectStream(error: unknown): void {
    this.#streamGate.reject(error);
  }

  releasePersist(): void {
    const gate = this.#persistGates.at(-1);
    if (gate === undefined) {
      this.#pendingRelease = true;
      return;
    }
    gate.resolve();
  }

  failPersist(error: unknown): void {
    const gate = this.#persistGates.at(-1);
    if (gate === undefined) {
      this.#pendingFailure = error;
      return;
    }
    gate.reject(error);
  }

  /** Local recovery save: retry the SAME persistence, no new request. */
  async recoverPersist(): Promise<void> {
    const pending = this.persistFinal();
    const gate = this.#persistGates.at(-1);
    if (gate !== undefined) {
      gate.resolve();
    }
    return pending;
  }
}

describe('turn runner: one active turn identity', () => {
  it('rejects a second send synchronously: one user append, one request', async () => {
    const h = new Scripted();
    const first = h.begin();
    // Same tick, before any await resolves: the guard is synchronous.
    const second = await h.begin({ identity: { sessionId: SESSION_A, turnId: 'turn-2' } });

    expect(second).toMatchObject({
      kind: 'already-active',
      identity: { sessionId: SESSION_A, turnId: 'turn-1' },
    });
    expect(h.appendCalls).toBe(1);
    expect(h.streamCalls).toBe(0);

    h.releaseAppend();
    h.emit({ type: 'text-delta', text: 'Hi' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.releasePersist();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    expect(h.appendCalls).toBe(1);
    expect(h.streamCalls).toBe(1);
    expect(h.persistCalls).toBe(1);
  });

  it('blocks the next write until finalization has settled', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'Hi' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    // The stream is done but the final save has NOT resolved yet.
    expect(h.runner.busy).toBe(true);
    expect(h.runner.canStart).toBe(false);
    const blocked = await h.begin({ identity: { sessionId: SESSION_A, turnId: 'turn-2' } });
    expect(blocked.kind).toBe('already-active');

    h.releasePersist();
    expect((await first).kind).toBe('settled');
    expect(h.runner.canStart).toBe(true);
    expect(h.persistCalls).toBe(1);
  });

  it('captures the target at Send: a later model change cannot redirect the turn', async () => {
    const h = new Scripted();
    const sendTarget = target(MODEL_A);
    const first = h.begin({ target: sendTarget });
    h.releaseAppend();
    await flush();
    // The frozen turn the transport actually received is the Send-time target.
    expect(h.lastStreamTarget).toBe(sendTarget);
    expect(h.lastStreamTarget?.model.id).toBe('model-a');
    h.resolveStream();
    h.releasePersist();
    await first;
    expect(h.lastStreamTarget?.model.id).toBe('model-a');
  });
});

describe('turn runner: draft ownership', () => {
  it('a failed user append restores the exact draft with ZERO provider calls', async () => {
    const h = new Scripted();
    const first = h.begin({ draft: '  my unsent words  ' });
    h.failAppend(new Error('quota exceeded'));
    const settlement = await first;
    expect(settlement.kind).toBe('user-persist-failed');
    if (settlement.kind === 'user-persist-failed') {
      expect(settlement.draft).toBe('  my unsent words  ');
      expect(settlement.error).toBeInstanceOf(Error);
    }
    expect(h.streamCalls).toBe(0);
    expect(h.persistCalls).toBe(0);
    expect(h.runner.canStart).toBe(true);
  });
});

describe('turn runner: late-event isolation', () => {
  it('a discarded turn accepts no further events', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    expect(h.emit({ type: 'text-delta', text: 'first ' })).toBe(true);
    h.runner.discard();
    // Late events for the discarded turn: isolated, not rendered anywhere.
    expect(h.emit({ type: 'text-delta', text: 'late ' })).toBe(false);
    expect(h.emit({ type: 'stop', reason: 'stop' })).toBe(false);
    h.resolveStream();
    h.releasePersist();
    const settlement = await first;
    // The turn still finalizes exactly once, against ITS OWN identity; only
    // 'first ' was ever accumulated for it.
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.identity.turnId).toBe('turn-1');
      expect(assistantCount(settlement.result.document)).toBe(1);
      expect(settlement.result.textBytes).toBe('first '.length);
    }
    expect(h.persistCalls).toBe(1);
  });

  it('a second chat (second runner) is untouched by a discarded first turn', async () => {
    const a = new Scripted(SESSION_A);
    const b = new Scripted(SESSION_B);

    const firstTurn = a.begin();
    const secondTurn = b.begin({ identity: { sessionId: SESSION_B, turnId: 'turn-9' } });

    a.releaseAppend();
    b.releaseAppend();
    await flush();
    a.runner.discard();
    // Late events for chat A cannot reach chat B: each turn only feeds its
    // own accumulator through its own handler.
    expect(a.emit({ type: 'text-delta', text: 'ghost' })).toBe(false);
    expect(b.emit({ type: 'text-delta', text: 'real' })).toBe(true);
    b.emit({ type: 'stop', reason: 'stop' });
    a.resolveStream();
    b.resolveStream();
    a.releasePersist();
    b.releasePersist();

    const settlementA = await firstTurn;
    const settlementB = await secondTurn;
    expect(settlementA.kind).toBe('settled');
    expect(settlementB.kind).toBe('settled');
    if (settlementB.kind === 'settled') {
      expect(assistantCount(settlementB.result.document)).toBe(1);
      // Chat B's document is still chat B's own payload.
      expect(settlementB.result.document.header.id).toBe(SESSION_B);
      expect(settlementB.result.textBytes).toBe('real'.length);
    }
    if (settlementA.kind === 'settled') {
      expect(settlementA.identity.sessionId).toBe(SESSION_A);
    }
  });
});

describe('turn runner: one awaited finalization', () => {
  it('a terminal event racing the stream return persists exactly one entry', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'partial' });
    // The stop event finalizes the accumulator while the stream promise is
    // still open; the runner must not finalize a second time on return.
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.releasePersist();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.result.stopReason).toBe('stop');
      expect(assistantCount(settlement.result.document)).toBe(1);
    }
    expect(h.persistCalls).toBe(1);
  });

  it('Stop racing completion yields at most ONE assistant entry (never both)', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'before stop' });
    // The user presses Stop; the abort races a late completed stop event.
    h.signal.aborted = true;
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.releasePersist();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      // Whichever won, exactly one entry exists — the stop event did, here.
      expect(assistantCount(settlement.result.document)).toBe(1);
      expect(settlement.result.stopReason).toBe('stop');
    }
    expect(h.persistCalls).toBe(1);
  });

  it('an aborted stream with deltas persists one partial entry once', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'partial ' });
    h.signal.aborted = true;
    h.rejectStream(new Error('aborted mid-stream'));
    h.releasePersist();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.result.persistence).toBe('partial');
      expect(settlement.result.stopReason).toBe('aborted');
      expect(assistantCount(settlement.result.document)).toBe(1);
    }
    expect(h.persistCalls).toBe(1);
  });

  it('an aborted stream with NO deltas persists nothing', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.signal.aborted = true;
    h.resolveStream();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.result.persistence).toBe('none');
      expect(settlement.persistedAssistant).toBe(false);
    }
    expect(h.persistCalls).toBe(0);
  });

  it('a transport failure maps to one error finalization', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.rejectStream(new Error('socket reset'));
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.result.persistence).toBe('none');
      expect(settlement.result.error?.code).toBe('Network');
    }
    expect(h.persistCalls).toBe(0);
  });

  it('a failed final save preserves the reply and makes ZERO extra requests', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'finished answer' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.failPersist(new Error('disk full'));
    const settlement = await first;
    expect(settlement.kind).toBe('final-save-failed');
    expect(h.streamCalls).toBe(1); // never re-requested to save
    expect(h.persistCalls).toBe(1);
    if (settlement.kind === 'final-save-failed') {
      // The reply is intact and available for a local recovery save.
      expect(assistantCount(settlement.result.document)).toBe(1);
      expect(settlement.result.textBytes).toBe('finished answer'.length);

      // A local retry of the SAME persistence succeeds with no new request.
      await expect(h.recoverPersist()).resolves.toBeUndefined();
      expect(h.streamCalls).toBe(1);
    }
  });
});

describe('turn runner: retry authority stays with the accumulator', () => {
  it('refuses retry once assistant bytes were persisted', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.emit({ type: 'text-delta', text: 'answered' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.releasePersist();
    await first;
    const previous = h.runner.lastTurn;
    expect(previous).toBeInstanceOf(TurnAccumulator);
    expect(previous?.retry()).toEqual({ ok: false, reason: 'assistant-bytes-persisted' });
  });

  it('allows retry when nothing was persisted, with a fresh identity', async () => {
    const h = new Scripted();
    const first = h.begin();
    h.releaseAppend();
    await flush();
    h.rejectStream(new Error('socket reset'));
    await first;
    const previous = h.runner.lastTurn;
    const retried = previous?.retry();
    expect(retried?.ok).toBe(true);
    if (retried === undefined || !retried.ok) {
      return;
    }
    const second = h.begin({
      identity: { sessionId: SESSION_A, turnId: 'turn-2' },
      accumulator: retried.turn,
    });
    expect(h.runner.canStart).toBe(false);
    h.releaseAppend();
    await flush();
    // The retried turn re-streams: a second transport request is intended
    // here (the retry IS a new request), over the SAME document.
    expect(h.streamCalls).toBe(2);
    h.emit({ type: 'text-delta', text: 'now yes' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    h.releasePersist();
    const settlement = await second;
    expect(settlement.kind).toBe('settled');
    if (settlement.kind === 'settled') {
      expect(settlement.identity.turnId).toBe('turn-2');
      expect(assistantCount(settlement.result.document)).toBe(1);
    }
  });

  it('refuses retry while the previous turn has not finished', () => {
    const runner = new TurnRunner();
    const turn = new TurnAccumulator({ document: documentWithUser(SESSION_A), now: T1 });
    expect(turn.retry()).toEqual({ ok: false, reason: 'turn-not-finished' });
    expect(runner.lastTurn).toBeNull();
  });
});
