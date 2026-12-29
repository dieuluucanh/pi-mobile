import { describe, expect, it } from 'vitest';

import {
  appendAssistantMessage,
  appendMessage,
  createSessionPayload,
  type SessionPayload,
} from '../session/payload.js';
import type { TransportError } from '../transport/errors.js';
import type { TurnPersistence, TurnResult } from '../transport/turn.js';
import type {
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  WorkspaceDocument,
} from '../contracts/index.js';
import {
  canSend,
  canStop,
  createTranscriptState,
  payloadSystemPrompt,
  resolveChatTarget,
  transcriptMessages,
  transcriptReducer,
  transportErrorKey,
  transportMessages,
} from './transcript.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';
const SESSION_ID = '00000000-0000-4000-8000-000000000002';
const NOW = '2026-12-14T10:00:00.000Z';

function basePayload(): SessionPayload {
  return createSessionPayload({ sessionId: SESSION_ID, workspaceId: WORKSPACE_ID, createdAt: NOW });
}

function payloadWithConversation(): SessionPayload {
  let payload = basePayload();
  payload = appendMessage(payload, { role: 'system', text: 'You are helpful.', now: NOW });
  payload = appendMessage(payload, { role: 'user', text: 'Hello', now: NOW });
  payload = appendMessage(payload, { role: 'assistant', text: 'Hi there', now: NOW });
  payload = appendMessage(payload, { role: 'toolResult', text: 'tool output', now: NOW });
  return payload;
}

function provider(overrides: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    ...overrides,
  };
}

function model(overrides: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    name: 'Model A',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'user',
    ...overrides,
  };
}

function catalog(providers: ProviderDocument[], models: ModelDocument[]): ConfigCatalog {
  return { schemaVersion: 1, providers, models };
}

function workspace(overrides: Partial<WorkspaceDocument> = {}): WorkspaceDocument {
  return {
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Workspace',
    icon: null,
    source: null,
    instructions: { agentsMd: null, notes: null },
    memoryScope: 'off',
    sessionIndex: [],
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
    ...overrides,
  };
}

function turnResult(
  persistence: TurnPersistence,
  stopReason: TurnResult['stopReason'],
  error: TransportError | null = null,
): TurnResult {
  const retryEligible = persistence === 'none';
  return {
    document: basePayload(),
    persistence,
    stopReason,
    error,
    textBytes: persistence === 'none' ? 0 : 4,
    thinkingBytes: 0,
    retryEligible,
    retryRefusal: retryEligible ? null : 'assistant-bytes-persisted',
  };
}

describe('transcript reducer', () => {
  it('enables Send only for a non-blank draft with a resolved target', () => {
    let state = createTranscriptState({ targetReady: false });
    state = transcriptReducer(state, { type: 'draft', text: 'Hello' });
    expect(canSend(state)).toBe(false);
    state = transcriptReducer(state, { type: 'target', ready: true });
    expect(canSend(state)).toBe(true);
    state = transcriptReducer(state, { type: 'draft', text: '   ' });
    expect(canSend(state)).toBe(false);
  });

  it('streams text deltas and disables a second send until the turn finishes', () => {
    let state = createTranscriptState({ targetReady: true, draft: 'Hello' });
    state = transcriptReducer(state, { type: 'begin' });
    expect(state.phase).toBe('streaming');
    expect(canSend(state)).toBe(false);
    expect(canStop(state)).toBe(true);

    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'text-delta', text: 'Hel' },
    });
    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'text-delta', text: 'lo' },
    });
    expect(state.streamingText).toBe('Hello');

    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'stop', reason: 'stop' },
    });
    expect(state.phase).toBe('streaming');
    expect(state.stopReason).toBe('stop');

    state = transcriptReducer(state, { type: 'finish', result: turnResult('completed', 'stop') });
    expect(state.phase).toBe('completed');
    expect(canStop(state)).toBe(false);
    expect(state.retryAvailable).toBe(false);
    expect(state.partial).toBe(false);
  });

  it('marks a stopped turn partial and never offers retry after assistant bytes persisted', () => {
    let state = createTranscriptState({ targetReady: true });
    state = transcriptReducer(state, { type: 'begin' });
    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'text-delta', text: 'half' },
    });
    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'stop', reason: 'aborted' },
    });
    state = transcriptReducer(state, { type: 'finish', result: turnResult('partial', 'aborted') });
    expect(state.phase).toBe('stopped');
    expect(state.partial).toBe(true);
    expect(state.retryAvailable).toBe(false);
  });

  it('offers retry only when a failed turn persisted nothing', () => {
    let state = createTranscriptState({ targetReady: true });
    state = transcriptReducer(state, { type: 'begin' });
    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'error', error: { code: 'Network', message: 'The network request failed.' } },
    });
    expect(state.streamingText).toBe('');
    state = transcriptReducer(state, {
      type: 'finish',
      result: turnResult('none', 'error', {
        code: 'Network',
        message: 'The network request failed.',
      }),
    });
    expect(state.phase).toBe('error');
    expect(state.retryAvailable).toBe(true);
    expect(state.streamingText).toBe('');
  });

  it('records a pre-turn failure without inventing a reply', () => {
    let state = createTranscriptState({ targetReady: true });
    state = transcriptReducer(state, {
      type: 'fail',
      error: { code: 'MissingSecret', message: 'The provider secret is missing.' },
    });
    expect(state.phase).toBe('error');
    expect(state.streamingText).toBe('');
    expect(state.retryAvailable).toBe(true);
  });

  it('resets streaming state but keeps the resolved target', () => {
    let state = createTranscriptState({ targetReady: true });
    state = transcriptReducer(state, { type: 'begin' });
    state = transcriptReducer(state, {
      type: 'event',
      event: { type: 'text-delta', text: 'x' },
    });
    state = transcriptReducer(state, { type: 'reset' });
    expect(state.phase).toBe('idle');
    expect(state.streamingText).toBe('');
    expect(state.targetReady).toBe(true);
  });
});

describe('payload message helpers', () => {
  it('exposes the non-system transcript entries and marks a partial assistant entry', () => {
    let payload = payloadWithConversation();
    payload = appendAssistantMessage(payload, {
      text: 'interrupted',
      stopReason: 'aborted',
      now: NOW,
    });
    const messages = transcriptMessages(payload);
    expect(messages.map((message) => message.role)).toEqual([
      'user',
      'assistant',
      'tool',
      'assistant',
    ]);
    expect(messages[3]?.partial).toBe(true);
    expect(messages[1]?.partial).toBe(false);
  });

  it('keeps the system prompt out of transport messages', () => {
    const payload = payloadWithConversation();
    expect(payloadSystemPrompt(payload)).toBe('You are helpful.');
    expect(transportMessages(payload)).toEqual([
      { role: 'user', content: 'Hello' },
      { role: 'assistant', content: 'Hi there' },
      { role: 'tool', content: 'tool output' },
    ]);
  });
});

describe('resolveChatTarget', () => {
  it('uses the first catalog pair when the workspace selects nothing', () => {
    const result = resolveChatTarget({
      workspace: workspace(),
      catalog: catalog([provider()], [model()]),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.provider.id).toBe('provider-a');
      expect(result.target.model.id).toBe('model-a');
      expect(result.target.origin).toBe('https://api.openai.com');
      expect(result.target.thinking).toEqual({ enabled: false });
    }
  });

  it('honours the workspace provider/model/thinking selection', () => {
    const second = provider({ id: 'provider-b', baseUrl: 'https://api.anthropic.com' });
    const secondModel = model({
      id: 'model-b',
      provider: 'provider-b',
      thinking: { high: '4096' },
    });
    const result = resolveChatTarget({
      workspace: workspace({
        provider: 'provider-b',
        model: { provider: 'provider-b', model: 'model-b' },
        thinking: { enabled: true, level: 'high' },
      }),
      catalog: catalog([provider(), second], [model(), secondModel]),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.provider.id).toBe('provider-b');
      expect(result.target.model.id).toBe('model-b');
      expect(result.target.thinking).toEqual({ enabled: true, level: 'high' });
    }
  });

  it('refuses an endpoint the classifier denies', () => {
    const result = resolveChatTarget({
      workspace: workspace(),
      catalog: catalog([provider({ baseUrl: 'http://192.168.1.10:1234' })], [model()]),
    });
    expect(result).toEqual({ ok: false, reason: 'endpoint-denied' });
  });

  it('allows a private HTTP endpoint only with its own LAN consent', () => {
    const result = resolveChatTarget({
      workspace: workspace(),
      catalog: catalog(
        [provider({ baseUrl: 'http://192.168.1.10:1234', allowLanHttp: true })],
        [model()],
      ),
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.origin).toBe('http://192.168.1.10:1234');
    }
  });

  it('reports missing providers and missing models', () => {
    expect(resolveChatTarget({ workspace: workspace(), catalog: catalog([], []) })).toEqual({
      ok: false,
      reason: 'no-provider',
    });
    expect(
      resolveChatTarget({ workspace: workspace(), catalog: catalog([provider()], []) }),
    ).toEqual({ ok: false, reason: 'no-model' });
  });
});

describe('transport error mapping', () => {
  it('maps every typed code to a catalog key and never to provider text', () => {
    const errors: TransportError[] = [
      { code: 'EndpointDenied', message: 'The endpoint is not allowed.' },
      { code: 'PeerUnverifiable', message: 'The peer could not be verified on this platform.' },
      {
        code: 'RedirectRefused',
        message: 'The provider redirected the request; redirects are refused.',
      },
      {
        code: 'MixedContent',
        message: 'A secure page cannot send a request to a plaintext endpoint.',
      },
      { code: 'PlatformBlocked', message: 'The platform blocked the connection.' },
      { code: 'Timeout', message: 'The request timed out.' },
      { code: 'Aborted', message: 'The request was aborted.' },
      { code: 'HttpStatus', message: 'The provider returned an HTTP error status.', status: 401 },
      { code: 'MalformedStream', message: 'The response stream was malformed.' },
      { code: 'ResponseTooLarge', message: 'The response exceeded the allowed size.' },
      { code: 'Network', message: 'The network request failed.' },
      { code: 'MissingSecret', message: 'The provider secret is missing.' },
      { code: 'UnsupportedProtocol', message: 'The provider protocol is not supported.' },
      { code: 'StreamingUnsupported', message: 'Streaming is not supported on this platform.' },
    ];
    for (const error of errors) {
      const key = transportErrorKey(error);
      expect(key).toMatch(/^chat\./);
      expect(key).not.toContain('Bearer');
      expect(key).not.toContain(error.message);
    }
    expect(transportErrorKey(errors[7] as TransportError)).toBe('chat.errorHttpStatus');
    expect(transportErrorKey(errors[6] as TransportError)).toBe('chat.stopped');
  });
});
