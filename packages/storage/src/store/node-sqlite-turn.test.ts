/// <reference types="node" />
// Storage-level integration for the shared turn contract (family-chat task
// 1.3): the SAME `TurnRunner` the shells use, driven against the REAL
// `node:sqlite` store and a scripted transport — the durable native path is
// proven without a device and without any network.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  appendMessage,
  createSessionPayload,
  createTransportError,
  decodeSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  TurnRunner,
  type ChatTarget,
  type ModelDocument,
  type PiMessageEntry,
  type ProviderDocument,
  type SessionPayload,
  type StreamEvent,
  type TurnRunnerInput,
  type TurnSettlement,
} from '@pi-mobile/core';
import type { StoredSession } from '../ports.js';
import type { SessionRepository } from '../ports.js';

import { createNodeSqliteDriver } from '../node.js';
import { createStoreAdapter, type StoreAdapter } from '../test-support/store-conformance.js';

const directory = mkdtempSync(join(tmpdir(), 'pi-turn-sqlite-'));
let databaseCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function nextDatabasePath(): string {
  databaseCounter += 1;
  return join(directory, `turn-${String(databaseCounter)}.sqlite`);
}

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T0 = '2026-01-01T00:00:00.000Z';
const T1 = '2026-01-01T00:01:00.000Z';
const T2 = '2026-01-01T00:02:00.000Z';

const PROVIDER: ProviderDocument = {
  id: 'provider-a',
  name: 'Provider A',
  baseUrl: 'https://api.openai.com/v1',
  api: 'openai-completions',
  allowLanHttp: false,
};

const MODEL: ModelDocument = {
  id: 'model-a',
  provider: 'provider-a',
  name: 'Model A',
  input: ['text'],
  contextWindow: 8192,
  maxOutputTokens: 1024,
  source: 'user',
};

const TARGET = {
  provider: PROVIDER,
  model: MODEL,
  thinking: { mode: 'off' },
  origin: 'https://api.openai.com',
} as unknown as ChatTarget;

function workspaceDocument() {
  const result = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Turn workspace',
    instructions: { agentsMd: 'agents', notes: 'notes' },
    systemPrompt: 'system prompt',
  });
  if (!result.ok) {
    throw new Error('invalid workspace fixture');
  }
  return result.value;
}

function encodePayload(document: SessionPayload): string {
  const encoded = encodeSessionPayload(document);
  if (!encoded.ok) {
    throw new Error(`unexpected encode refusal ${encoded.error.code}`);
  }
  return encoded.value;
}

function decodeStored(stored: { payload: string }): SessionPayload {
  const decoded = decodeSessionPayload(stored.payload);
  if (!decoded.ok) {
    throw new Error('stored payload is not a valid Pi document');
  }
  return decoded.value;
}

function roleCounts(document: SessionPayload): { user: number; assistant: number } {
  let user = 0;
  let assistant = 0;
  for (const entry of document.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    // SAFETY: the codec guarantees a known entry's `value` matches its type.
    const value = entry.value as PiMessageEntry;
    if (value.message.role === 'user') {
      user += 1;
    } else if (value.message.role === 'assistant') {
      assistant += 1;
    }
  }
  return { user, assistant };
}

/** Manually-resolved gate: writes and streams release only when told. */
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

describe('turn finalization against the real node:sqlite store', () => {
  let adapter: StoreAdapter;
  let sessions: SessionRepository;

  beforeEach(async () => {
    adapter = createStoreAdapter('sqlite', {
      databasePath: nextDatabasePath(),
      createDriver: createNodeSqliteDriver,
    });
    await adapter.open();
    await adapter.workspaces.create(workspaceDocument());
    const empty = createSessionPayload({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      createdAt: T0,
    });
    await adapter.sessions.createSession({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      payload: encodePayload(empty),
      now: T0,
    });
    sessions = adapter.sessions;
  });

  afterEach(async () => {
    await adapter.close();
  });

  // Ports mirroring exactly what the shells do through `appendMessage`.
  function shellPorts(options: { failAppendWithWrongRevision?: boolean } = {}) {
    const runner = new TurnRunner();
    const streamGate = deferred<void>();
    const streamStarted = deferred<void>();
    let streamCalls = 0;
    let onEvent: ((event: StreamEvent) => boolean) | undefined;
    const signal = { aborted: false };

    const appendUser = async (draft: string): Promise<SessionPayload> => {
      const current = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
      const next = appendMessage(decodeStored(current), { role: 'user', text: draft, now: T1 });
      await sessions.appendMessage({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        // An intentionally wrong revision reproduces a real store refusal.
        expectedRevision: options.failAppendWithWrongRevision
          ? current.revision + 17
          : current.revision,
        now: T1,
        payload: encodePayload(next),
      });
      return next;
    };

    const persistFinal = async (resultDocument: SessionPayload): Promise<void> => {
      const current = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
      await sessions.appendMessage({
        workspaceId: WORKSPACE_ID,
        sessionId: SESSION_ID,
        expectedRevision: current.revision,
        now: T2,
        payload: encodePayload(resultDocument),
      });
    };

    const input = (overrides: Partial<TurnRunnerInput> = {}): TurnRunnerInput => ({
      identity: { sessionId: SESSION_ID, turnId: 'turn-1' },
      target: TARGET,
      draft: 'real durable question',
      now: T1,
      signal,
      appendUser: () => appendUser('real durable question'),
      stream: async (_frozen, _document, handler) => {
        streamCalls += 1;
        onEvent = handler;
        streamStarted.resolve();
        return streamGate.promise;
      },
      streamError: () => createTransportError('Network'),
      persistFinal: (_frozen, result) => persistFinal(result.document),
      ...overrides,
    });

    return {
      runner,
      input,
      signal,
      emit: (event: StreamEvent) => (onEvent === undefined ? false : onEvent(event)),
      resolveStream: () => streamGate.resolve(),
      /** Resolves once the durable user append is done and streaming began. */
      streamStarted: () => streamStarted.promise,
      streamCallCount: () => streamCalls,
      persistFinal,
    };
  }

  it('double Send yields one user entry and one request; one assistant entry lands', async () => {
    const h = shellPorts();
    const first = h.runner.begin(h.input());
    const second = await h.runner.begin(
      h.input({ identity: { sessionId: SESSION_ID, turnId: 'turn-2' } }),
    );
    expect(second.kind).toBe('already-active');

    await h.streamStarted();
    // The user message is already durable BEFORE the first streamed byte.
    const mid = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    expect(roleCounts(decodeStored(mid)).user).toBe(1);

    h.emit({ type: 'text-delta', text: 'durable answer' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');
    expect(h.streamCallCount()).toBe(1);

    const after = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    const counts = roleCounts(decodeStored(after));
    expect(counts).toEqual({ user: 1, assistant: 1 });
  });

  it('a Stop race persists exactly one partial assistant entry', async () => {
    const h = shellPorts();
    const first = h.runner.begin(h.input());
    await h.streamStarted();
    h.emit({ type: 'text-delta', text: 'partial bytes' });
    h.signal.aborted = true;
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    const settlement = await first;
    expect(settlement.kind).toBe('settled');

    const after = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    const counts = roleCounts(decodeStored(after));
    expect(counts).toEqual({ user: 1, assistant: 1 });
    // One entry, marked partial by its stop reason.
    const lastEntry = decodeStored(after).entries.at(-1);
    if (lastEntry === undefined || lastEntry.kind !== 'known' || lastEntry.type !== 'message') {
      throw new Error('expected a trailing message entry');
    }
    expect((lastEntry.value as PiMessageEntry).message['stopReason']).toBe('stop');
  });

  it('a failed user append writes nothing to the store and makes zero requests', async () => {
    const h = shellPorts({ failAppendWithWrongRevision: true });
    const before = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    const settlement: TurnSettlement = await h.runner.begin(h.input({ draft: 'kept draft' }));
    expect(settlement.kind).toBe('user-persist-failed');
    if (settlement.kind === 'user-persist-failed') {
      expect(settlement.draft).toBe('kept draft');
    }
    expect(h.streamCallCount()).toBe(0);
    const after = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    expect(after.payload).toBe(before.payload);
    expect(after.revision).toBe(before.revision);
  });

  it('a failed final save leaves only the user entry, then a local recovery save stores the reply with zero extra requests', async () => {
    const h = shellPorts();
    // Force the FIRST final save to conflict against the real store, exactly
    // like a lost revision race, without touching the recovery path.
    const original = h.input();
    let finalAttempt = 0;
    const first = h.runner.begin({
      ...original,
      persistFinal: async (_frozen, result) => {
        finalAttempt += 1;
        if (finalAttempt === 1) {
          const current = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
          await sessions.appendMessage({
            workspaceId: WORKSPACE_ID,
            sessionId: SESSION_ID,
            expectedRevision: current.revision + 17,
            now: T2,
            payload: encodePayload(result.document),
          });
          return;
        }
        await h.persistFinal(result.document);
      },
    });
    await h.streamStarted();
    h.emit({ type: 'text-delta', text: 'unsaved answer' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    const settlement = await first;
    expect(settlement.kind).toBe('final-save-failed');
    expect(h.streamCallCount()).toBe(1); // never re-requested to save

    const failed = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
    expect(roleCounts(decodeStored(failed))).toEqual({ user: 1, assistant: 0 });

    // Local recovery: the SAME finished document, no provider round-trip.
    if (settlement.kind === 'final-save-failed') {
      await h.persistFinal(settlement.result.document);
      const recovered = await sessions.getSession(WORKSPACE_ID, SESSION_ID);
      expect(roleCounts(decodeStored(recovered))).toEqual({ user: 1, assistant: 1 });
      expect(h.streamCallCount()).toBe(1);
    }
  });

  it('the workspace session index advances with each durable append', async () => {
    const h = shellPorts();
    const workspaceBefore = await adapter.workspaces.get(WORKSPACE_ID);
    const first = h.runner.begin(h.input());
    await h.streamStarted();
    h.emit({ type: 'text-delta', text: 'answer' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    expect((await first).kind).toBe('settled');
    const workspaceAfter = await adapter.workspaces.get(WORKSPACE_ID);
    expect(workspaceAfter.revision).toBe(workspaceBefore.revision + 2);
    const entry = workspaceAfter.document.sessionIndex.find((item) => item.id === SESSION_ID);
    expect(entry).toBeDefined();
  });

  it('restart proves the finalized turn is durable on disk', async () => {
    const h = shellPorts();
    const first = h.runner.begin(h.input());
    await h.streamStarted();
    h.emit({ type: 'text-delta', text: 'persisted before restart' });
    h.emit({ type: 'stop', reason: 'stop' });
    h.resolveStream();
    await first;
    await adapter.restart('warm');
    const reopened: StoredSession = await adapter.sessions.getSession(WORKSPACE_ID, SESSION_ID);
    expect(roleCounts(decodeStored(reopened))).toEqual({ user: 1, assistant: 1 });
  });
});
