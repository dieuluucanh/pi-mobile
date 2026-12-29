import { describe, expect, it, vi } from 'vitest';

import {
  piMessageEntrySchema,
  type PiKnownEntry,
  type PiMessageEntry,
  type PiSessionDocument,
  type PiSessionHeader,
} from '../pi/index.js';
import {
  SESSION_TITLE_FALLBACK,
  SESSION_TITLE_MAX_LENGTH,
  SESSION_WORKSPACE_CWD_PREFIX,
  appendAssistantMessage,
  appendMessage,
  appendModelChoiceChanges,
  createSessionPayload,
  decodeSessionPayload,
  encodeSessionPayload,
  readSessionMetadata,
  sessionAssistantIdentity,
  sessionAssistantLabel,
  sessionContextEntryIds,
  sessionTitle,
  type SessionPayload,
  appendModelChange,
  appendThinkingLevelChange,
  sessionModelSelection,
  sessionChoiceFromPayload,
  piThinkingLevelFor,
} from './payload.js';
import {
  SESSION_METADATA_VERSION,
  parseMemoryDocument,
  parseSessionMetadataDocument,
  parseWorkspaceDocument,
} from '../contracts/index.js';
import {
  buildMemoryContext,
  encodeMemoryDocument,
  scanMemoryRecords,
  type MemoryDocumentSource,
} from '../memory/index.js';
import {
  UNCONFIGURED_PROVIDER_CATALOG,
  WORKSPACE_DATA_BEGIN,
  WORKSPACE_DATA_END,
  createChatSession,
  resolveUseCase,
} from '../use-cases/index.js';
import * as sessionApi from './index.js';
import * as coreApi from '../index.js';

// Core tests have no Node ambient types. This test-only import reads the
// payload source to prove the Pi codec is its only codec dependency.
// @ts-expect-error - one test-only Node builtin, never imported by product code.
const { readFileSync } = await import('node:fs');

const SESSION_ID = 'session-1';
const WORKSPACE_ID = 'workspace-1';
const CREATED_AT = '2026-12-13T10:00:00.000Z';
const LATER = '2026-12-13T10:05:00.000Z';

function newPayload(): SessionPayload {
  return createSessionPayload({
    sessionId: SESSION_ID,
    workspaceId: WORKSPACE_ID,
    createdAt: CREATED_AT,
  });
}

function trailingMessage(document: SessionPayload): PiMessageEntry {
  const entry = document.entries.at(-1);
  if (entry === undefined || entry.kind !== 'known' || entry.type !== 'message') {
    throw new Error('expected a trailing known message entry');
  }
  return entry.value as PiMessageEntry;
}

function encodeOk(document: SessionPayload): string {
  const result = encodeSessionPayload(document);
  if (!result.ok) {
    throw new Error(`unexpected encode refusal ${result.error.code}`);
  }
  return result.value;
}

function decodeOk(text: string): SessionPayload {
  const result = decodeSessionPayload(text);
  if (!result.ok) {
    throw new Error(`unexpected decode refusal ${result.error.code}`);
  }
  return result.value;
}

function samplePayload(): SessionPayload {
  const first = appendMessage(newPayload(), {
    role: 'user',
    text: 'first question',
    now: CREATED_AT,
  });
  return appendMessage(first, { role: 'assistant', text: 'first answer', now: LATER });
}

describe('session payload header', () => {
  it('emits a Pi v3 header from the session, workspace and caller timestamp', () => {
    const document = newPayload();
    expect(document.header).toEqual({
      type: 'session',
      version: 3,
      id: SESSION_ID,
      timestamp: CREATED_AT,
      cwd: `${SESSION_WORKSPACE_CWD_PREFIX}${WORKSPACE_ID}`,
    });
    expect(document.entries).toEqual([]);
  });

  it('normalizes a Date createdAt to the same ISO timestamp', () => {
    const document = createSessionPayload({
      sessionId: SESSION_ID,
      workspaceId: WORKSPACE_ID,
      createdAt: new Date(CREATED_AT),
    });
    expect(document.header.timestamp).toBe(CREATED_AT);
  });

  it('refuses an invalid createdAt instead of reading the wall clock', () => {
    expect(() =>
      createSessionPayload({
        sessionId: SESSION_ID,
        workspaceId: WORKSPACE_ID,
        createdAt: 'not-a-timestamp',
      }),
    ).toThrow(RangeError);
  });
});

describe('appendMessage identity', () => {
  it('derives the first id, null parent and both timestamps from the caller input', () => {
    const document = appendMessage(newPayload(), {
      role: 'user',
      text: 'hello',
      now: LATER,
    });
    const entry = trailingMessage(document);
    expect(entry.id).toBe(`${SESSION_ID}#1`);
    expect(entry.parentId).toBeNull();
    expect(entry.timestamp).toBe(LATER);
    expect(entry.message.timestamp).toBe(Date.parse(LATER));
    expect(piMessageEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('chains each message to the previous known message and never mutates the input', () => {
    const first = appendMessage(newPayload(), { role: 'user', text: 'one', now: CREATED_AT });
    const snapshot = first.entries;
    const second = appendMessage(first, { role: 'assistant', text: 'two', now: LATER });

    expect(first.entries).toBe(snapshot);
    expect(first.entries).toHaveLength(1);
    expect(second.entries).toHaveLength(2);
    expect(trailingMessage(first)).toMatchObject({ id: `${SESSION_ID}#1`, parentId: null });
    expect(trailingMessage(second)).toMatchObject({
      id: `${SESSION_ID}#2`,
      parentId: `${SESSION_ID}#1`,
    });
  });

  it('counts only known message entries for the ordinal and parent', () => {
    const base = newPayload();
    const modelChange: PiKnownEntry = {
      kind: 'known',
      type: 'model_change',
      value: {
        type: 'model_change',
        id: 'model-1',
        parentId: null,
        timestamp: CREATED_AT,
        provider: 'example',
        modelId: 'model',
      },
    };
    const opaque = { kind: 'opaque', raw: '{"type":"custom_event","value":1}' } as const;
    const withNoise: SessionPayload = {
      header: base.header,
      entries: [modelChange, opaque, ...samplePayload().entries],
    };

    const appended = appendMessage(withNoise, {
      role: 'user',
      text: 'third',
      now: LATER,
    });
    expect(trailingMessage(appended)).toMatchObject({
      id: `${SESSION_ID}#3`,
      parentId: `${SESSION_ID}#2`,
    });
  });

  it('keeps ids and parents bounded over 500 appends and walks the whole parent chain', () => {
    const sessionId = 's'.repeat(64);
    let document = createSessionPayload({
      sessionId,
      workspaceId: WORKSPACE_ID,
      createdAt: CREATED_AT,
    });
    const ids: string[] = [];
    const parents: Array<string | null> = [];

    for (let ordinal = 1; ordinal <= 500; ordinal += 1) {
      const now = new Date(Date.UTC(2026, 0, 1, 0, 0, 0, ordinal)).toISOString();
      document = appendMessage(document, {
        role: ordinal % 2 === 1 ? 'user' : 'assistant',
        text: `message ${ordinal}`,
        now,
      });
      const entry = trailingMessage(document);
      expect(piMessageEntrySchema.safeParse(entry).success).toBe(true);
      expect(entry.id).toBe(`${sessionId}#${ordinal}`);
      expect(entry.id.length).toBeLessThanOrEqual(68);
      expect(entry.parentId).toBe(ids.at(-1) ?? null);
      expect(entry.timestamp).toBe(now);
      expect(entry.message.timestamp).toBe(Date.parse(now));
      ids.push(entry.id);
      parents.push(entry.parentId);
    }

    expect(document.entries).toHaveLength(500);
    expect(ids.at(-1)).toBe(`${sessionId}#500`);

    const byId = new Map(ids.map((id, index) => [id, parents[index] ?? null]));
    let current: string | null = ids.at(-1) ?? null;
    let hops = 0;
    while (current !== null) {
      expect(byId.has(current)).toBe(true);
      current = byId.get(current) ?? null;
      hops += 1;
    }
    expect(hops).toBe(500);
  });
});

describe('appendAssistantMessage', () => {
  const MODEL = {
    provider: 'sample-provider',
    model: 'sample-text',
    api: 'anthropic-messages',
  } as const;
  const USAGE = {
    input: 1200,
    output: 240,
    cacheRead: 0,
    cacheWrite: 0,
    totalTokens: 1440,
    cost: { input: 0.0012, output: 0.00048, total: 0.00168 },
  } as const;

  function userThenAssistant(): SessionPayload {
    const withUser = appendMessage(newPayload(), {
      role: 'user',
      text: 'summarize the sample files',
      now: CREATED_AT,
    });
    return appendAssistantMessage(withUser, {
      text: 'I will read the sample files.',
      thinking: 'Three small text files; summarize each briefly.',
      usage: USAGE,
      stopReason: 'toolUse',
      model: MODEL,
      responseModel: 'sample-text-2026',
      now: LATER,
    });
  }

  it('writes exactly one assistant entry with thinking before text and the supplied fields', () => {
    const document = userThenAssistant();
    expect(document.entries).toHaveLength(2);
    const entry = trailingMessage(document);

    expect(entry).toMatchObject({
      id: `${SESSION_ID}#2`,
      parentId: `${SESSION_ID}#1`,
      timestamp: LATER,
      message: {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'Three small text files; summarize each briefly.' },
          { type: 'text', text: 'I will read the sample files.' },
        ],
        api: 'anthropic-messages',
        provider: 'sample-provider',
        model: 'sample-text',
        responseModel: 'sample-text-2026',
        usage: USAGE,
        stopReason: 'toolUse',
        timestamp: Date.parse(LATER),
      },
    });
    expect(piMessageEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('omits an empty thinking block but keeps the text block', () => {
    const document = appendAssistantMessage(newPayload(), {
      text: 'plain answer',
      thinking: '',
      now: CREATED_AT,
    });
    const entry = trailingMessage(document);
    expect(entry.message.content).toEqual([{ type: 'text', text: 'plain answer' }]);
  });

  it('writes optional fields only when supplied and never invents a model, usage or stop reason', () => {
    const document = appendAssistantMessage(newPayload(), {
      text: '',
      now: CREATED_AT,
    });
    const entry = trailingMessage(document);
    expect(entry.message).toEqual({
      role: 'assistant',
      content: [{ type: 'text', text: '' }],
      timestamp: Date.parse(CREATED_AT),
    });
    expect(entry).toMatchObject({ id: `${SESSION_ID}#1`, parentId: null });
  });

  it('keeps every supplied usage field, including cost, and no others', () => {
    const document = appendAssistantMessage(newPayload(), {
      text: 'answer',
      usage: { input: 3, totalTokens: 7 },
      now: CREATED_AT,
    });
    const usage = trailingMessage(document).message['usage'];
    expect(usage).toEqual({ input: 3, totalTokens: 7 });
  });

  it('chains to the previous known message and never mutates the input', () => {
    const base = appendMessage(newPayload(), { role: 'user', text: 'one', now: CREATED_AT });
    const snapshot = base.entries;
    const second = appendAssistantMessage(base, { text: 'two', now: LATER });
    const third = appendAssistantMessage(second, { text: 'three', now: LATER });

    expect(base.entries).toBe(snapshot);
    expect(base.entries).toHaveLength(1);
    expect(trailingMessage(second)).toMatchObject({
      id: `${SESSION_ID}#2`,
      parentId: `${SESSION_ID}#1`,
    });
    expect(trailingMessage(third)).toMatchObject({
      id: `${SESSION_ID}#3`,
      parentId: `${SESSION_ID}#2`,
    });
  });

  it('round-trips through the Pi codec with thinking, usage and stop reason intact', () => {
    const document = userThenAssistant();
    const decoded = decodeOk(encodeOk(document));
    expect(decoded.entries).toEqual(document.entries);
    expect(encodeOk(decoded)).toBe(encodeOk(document));
  });

  it('matches the assistant content-block shape in fixtures/pi/session.jsonl', () => {
    const fixtureText: string = readFileSync(
      new URL('../../../../fixtures/pi/session.jsonl', import.meta.url),
      'utf8',
    );
    const fixtureDocument = decodeOk(fixtureText);
    let fixtureBlocks: readonly PiMessageEntry['message']['content'] | undefined;
    for (const entry of fixtureDocument.entries) {
      if (entry.kind !== 'known' || entry.type !== 'message') {
        continue;
      }
      const message = (entry.value as PiMessageEntry).message;
      if (message.role === 'assistant' && Array.isArray(message.content)) {
        fixtureBlocks = message.content;
        break;
      }
    }
    expect(fixtureBlocks).toBeDefined();
    if (fixtureBlocks === undefined) {
      return;
    }
    expect(fixtureBlocks.slice(0, 2).map((block) => block.type)).toEqual(['thinking', 'text']);
    expect(Object.keys(fixtureBlocks[0] ?? {})).toEqual(
      expect.arrayContaining(['type', 'thinking']),
    );
    expect(Object.keys(fixtureBlocks[1] ?? {})).toEqual(expect.arrayContaining(['type', 'text']));

    const ours = trailingMessage(userThenAssistant()).message.content;
    expect(Array.isArray(ours)).toBe(true);
    if (Array.isArray(ours)) {
      expect(ours.map((block) => block.type)).toEqual(['thinking', 'text']);
      expect(Object.keys(ours[0] ?? {})).toEqual(['type', 'thinking']);
      expect(Object.keys(ours[1] ?? {})).toEqual(['type', 'text']);
    }
  });
});

describe('encode and decode delegation', () => {
  it('round-trips through the Pi codec and reproduces identical canonical bytes', () => {
    const document = samplePayload();
    const first = encodeOk(document);
    const second = encodeOk(samplePayload());
    expect(second).toBe(first);

    const decoded = decodeOk(first);
    expect(decoded.header).toEqual(document.header);
    expect(decoded.entries).toEqual(document.entries);
    expect(encodeOk(decoded)).toBe(first);
  });

  it('produces byte-identical output for identical inputs regardless of system time', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2030-01-01T00:00:00.000Z'));
      const earlier = encodeOk(samplePayload());
      vi.setSystemTime(new Date('2031-06-06T06:06:06.000Z'));
      const later = encodeOk(samplePayload());
      expect(later).toBe(earlier);
    } finally {
      vi.useRealTimers();
    }
  });

  it('refuses malformed JSONL, a missing header and an unsupported version', () => {
    const malformed = decodeSessionPayload('not json');
    expect(malformed.ok).toBe(false);
    if (!malformed.ok) {
      expect(malformed.error.code).toBe('MalformedJson');
    }

    const brokenEntry = decodeSessionPayload(
      `${JSON.stringify(newPayload().header)}\n{"type":"message",`,
    );
    expect(brokenEntry.ok).toBe(false);

    const missingHeader = decodeSessionPayload('{"type":"message"}\n');
    expect(missingHeader.ok).toBe(false);
    if (!missingHeader.ok) {
      expect(missingHeader.error.code).toBe('MissingHeader');
    }

    const newer = decodeSessionPayload(
      `${JSON.stringify({ ...newPayload().header, version: 4 })}\n`,
    );
    expect(newer.ok).toBe(false);
    if (!newer.ok) {
      expect(newer.error.code).toBe('UnsupportedSessionVersion');
    }
  });

  it('forwards codec options instead of reimplementing bounds', () => {
    const document = samplePayload();
    const refused = encodeSessionPayload(document, { budget: { maxEntries: 2 } });
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('EntryLimitExceeded');
    }
  });
});

describe('unknown Pi fields and opaque lines', () => {
  it('preserves unknown fields on the header, known entries and opaque lines', () => {
    const header = {
      ...newPayload().header,
      headerExtension: 'kept',
    } as PiSessionHeader;
    const known: PiKnownEntry = {
      kind: 'known',
      type: 'message',
      value: {
        type: 'message',
        id: 'external-1',
        parentId: null,
        timestamp: CREATED_AT,
        entryExtension: { nested: true },
        message: {
          role: 'user',
          content: 'external message',
          provider: 'example',
          usage: { input: 3, output: 5 },
          messageExtension: [1, 2],
        },
      },
    };
    const opaque = {
      kind: 'opaque',
      raw: '{"type":"custom_event","value":7,"nested":{"flag":true}}',
    } as const;
    const external: PiSessionDocument = { header, entries: [known, opaque] };

    const appended = appendMessage(external, {
      role: 'assistant',
      text: 'portable reply',
      now: LATER,
    });
    const decoded = decodeOk(encodeOk(appended));

    expect(decoded.header['headerExtension']).toBe('kept');
    const decodedKnown = decoded.entries[0];
    expect(decodedKnown?.kind).toBe('known');
    if (decodedKnown?.kind === 'known') {
      expect(decodedKnown.value['entryExtension']).toEqual({ nested: true });
      const message = (decodedKnown.value as PiMessageEntry).message;
      expect(message['provider']).toBe('example');
      expect(message['usage']).toEqual({ input: 3, output: 5 });
      expect(message['messageExtension']).toEqual([1, 2]);
    }
    expect(decoded.entries[1]).toEqual(opaque);
    expect(trailingMessage(decoded)).toMatchObject({
      id: `${SESSION_ID}#2`,
      parentId: 'external-1',
    });
  });
});

describe('sessionTitle', () => {
  it('falls back when there is no user message', () => {
    expect(sessionTitle(newPayload())).toBe(SESSION_TITLE_FALLBACK);
    const assistantOnly = appendMessage(newPayload(), {
      role: 'assistant',
      text: 'only an answer',
      now: CREATED_AT,
    });
    expect(sessionTitle(assistantOnly)).toBe(SESSION_TITLE_FALLBACK);
  });

  it('uses the first user message, skipping earlier non-user entries', () => {
    const document = appendMessage(
      appendMessage(newPayload(), { role: 'assistant', text: 'answer first', now: CREATED_AT }),
      { role: 'user', text: '  the   first\n question  ', now: LATER },
    );
    expect(sessionTitle(document)).toBe('the first question');
  });

  it('joins text content blocks and bounds a long title', () => {
    const blockMessage: PiKnownEntry = {
      kind: 'known',
      type: 'message',
      value: {
        type: 'message',
        id: `${SESSION_ID}#1`,
        parentId: null,
        timestamp: LATER,
        message: {
          role: 'user',
          content: [
            { type: 'text', text: 'block one' },
            { type: 'image', data: 'ignored' },
            { type: 'text', text: 'block two' },
          ],
        },
      },
    };
    const withBlocks: SessionPayload = { header: newPayload().header, entries: [blockMessage] };
    expect(sessionTitle(withBlocks)).toBe('block one block two');

    const emptyFirst = appendMessage(newPayload(), {
      role: 'user',
      text: '   ',
      now: CREATED_AT,
    });
    expect(sessionTitle(emptyFirst)).toBe(SESSION_TITLE_FALLBACK);

    const long = appendMessage(newPayload(), {
      role: 'user',
      text: 'x'.repeat(SESSION_TITLE_MAX_LENGTH * 2),
      now: CREATED_AT,
    });
    const title = sessionTitle(long);
    expect(title.length).toBeLessThanOrEqual(SESSION_TITLE_MAX_LENGTH);
    expect(title.endsWith('…')).toBe(true);
  });
});

describe('context provenance reproduction (1.4)', () => {
  it('does not derive the title from context-only notes and memory before the first typed turn', async () => {
    const workspaceId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const workspace = parseWorkspaceDocument({
      schemaVersion: 1,
      workspace_id: workspaceId,
      name: 'Context workspace',
      instructions: {
        agentsMd: 'Prefer short answers.',
        notes: 'Workspace-only internal note.',
      },
    });
    if (!workspace.ok) {
      throw new Error('test workspace is invalid');
    }
    const memoryRecord = parseMemoryDocument({
      id: 'mem-0001',
      kind: 'fact',
      scope: { kind: 'workspace', workspaceId },
      title: 'Remembered preference',
      body: 'The user likes quiet mornings.',
      provenance: { source: 'user', sessionId: 'session-1', createdAt: CREATED_AT },
      tags: ['preference'],
      confidence: 0.8,
      pinned: false,
      extensions: {},
    });
    if (!memoryRecord.ok) {
      throw new Error('test memory is invalid');
    }
    const source = (async function* (): AsyncGenerator<MemoryDocumentSource> {
      yield {
        ref: { workspaceId, memoryId: 'mem-0001', revision: 1 },
        document: encodeMemoryDocument(memoryRecord.value),
      };
    })();
    const memory = await buildMemoryContext(await scanMemoryRecords(source));

    const chat = createChatSession({
      workspace: workspace.value,
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });

    // Both supplied context entries are user-role, but neither is authored by
    // the person. Before the fix the workspace framing notice became the title.
    expect(sessionTitle(chat.payload)).toBe(SESSION_TITLE_FALLBACK);
    const metadata = readSessionMetadata(chat.payload);
    expect(metadata.ok).toBe(true);
    if (metadata.ok && metadata.value !== null) {
      expect(metadata.value.schemaVersion).toBe(SESSION_METADATA_VERSION);
      expect(metadata.value.contextEntryIds).toHaveLength(2);
      expect(metadata.value.assistant).toEqual({ id: 'general', version: 1 });
    }
    expect(sessionContextEntryIds(chat.payload)).toHaveLength(2);
    expect(sessionAssistantIdentity(chat.payload)).toEqual({ id: 'general', version: 1 });
    expect(sessionAssistantLabel(chat.payload)).toBe('General');
  });

  it('derives a bounded title from the first authored turn and keeps delimiters ordinary', async () => {
    const workspaceId = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
    const workspace = parseWorkspaceDocument({
      schemaVersion: 1,
      workspace_id: workspaceId,
      name: 'Context workspace',
      instructions: { agentsMd: null, notes: 'Workspace-only note.' },
    });
    if (!workspace.ok) {
      throw new Error('test workspace is invalid');
    }
    const chat = createChatSession({
      workspace: workspace.value,
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    const contextIds = sessionContextEntryIds(chat.payload);
    expect(contextIds).toHaveLength(1);

    const delimiterTurn = `${WORKSPACE_DATA_BEGIN} typed by the person ${WORKSPACE_DATA_END}`;
    const typed = appendMessage(chat.payload, {
      role: 'user',
      text: delimiterTurn,
      now: LATER,
    });
    expect(sessionContextEntryIds(typed)).toEqual(contextIds);
    expect(sessionTitle(typed)).toBe(delimiterTurn);

    const longTurn = 'word '.repeat(SESSION_TITLE_MAX_LENGTH);
    const bounded = appendMessage(typed, { role: 'user', text: longTurn, now: LATER });
    expect(sessionTitle(bounded)).toBe(delimiterTurn);

    const boundedContextOnly = appendMessage(chat.payload, {
      role: 'user',
      text: longTurn,
      now: LATER,
    });
    const title = sessionTitle(boundedContextOnly);
    expect(title.length).toBeLessThanOrEqual(SESSION_TITLE_MAX_LENGTH);
    expect(title.endsWith('…')).toBe(true);
  });

  it('pins assistant identity/version and keeps labels stable across prompt edits', () => {
    const workspace = parseWorkspaceDocument({
      schemaVersion: 1,
      workspace_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      name: 'Assistant workspace',
    });
    if (!workspace.ok) {
      throw new Error('test workspace is invalid');
    }
    const researcher = createChatSession({
      workspace: workspace.value,
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    expect(researcher.assistant).toEqual({ id: 'researcher', version: 1 });
    expect(sessionAssistantLabel(researcher.payload)).toBe('Researcher');

    // Simulate a translated/edited prompt snapshot: stored identity wins.
    const translatedEntries = researcher.payload.entries.map((entry) => {
      if (entry.kind !== 'known' || entry.type !== 'message') {
        return entry;
      }
      const message = (entry.value as PiMessageEntry).message;
      if (message.role !== 'system') {
        return entry;
      }
      return {
        ...entry,
        value: {
          ...(entry.value as PiMessageEntry),
          message: { ...message, content: 'Prompt traduit / edited prompt' },
        },
      } as PiKnownEntry;
    });
    const translated: SessionPayload = {
      header: researcher.payload.header,
      entries: translatedEntries,
    };
    expect(sessionAssistantIdentity(translated)).toEqual({ id: 'researcher', version: 1 });
    expect(sessionAssistantLabel(translated)).toBe('Researcher');

    const custom = createChatSession({
      workspace: workspace.value,
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      useCaseId: 'researcher',
      sessionId: 'session-2',
      createdAt: CREATED_AT,
      promptOverride: 'Answer only in bullet points.',
    });
    expect(custom.assistant).toEqual({ id: 'custom', version: 1 });
    expect(custom.activeLabel).toBe('Custom');
    expect(sessionAssistantLabel(custom.payload)).toBe('Custom');
  });

  it('resolves legacy payloads deterministically through exact frozen prompts only', () => {
    for (const id of ['general', 'researcher', 'personal-assistant'] as const) {
      const resolved = resolveUseCase(id);
      if (!resolved.ok || resolved.value.profile.systemPrompt === null) {
        throw new Error('built-in prompt is missing');
      }
      let legacy = createSessionPayload({
        sessionId: `legacy-${id}`,
        workspaceId: WORKSPACE_ID,
        createdAt: CREATED_AT,
      });
      legacy = appendMessage(legacy, {
        role: 'system',
        text: resolved.value.profile.systemPrompt,
        now: CREATED_AT,
      });
      legacy = appendMessage(legacy, { role: 'user', text: 'Hello', now: LATER });
      expect(sessionAssistantIdentity(legacy)).toEqual({ id, version: 1 });
      expect(sessionAssistantLabel(legacy)).toBe(sessionAssistantLabel(legacy));
      expect(sessionAssistantLabel(legacy)).toBe(resolved.value.label);
    }

    const editedLegacy = appendMessage(
      createSessionPayload({
        sessionId: 'legacy-edited',
        workspaceId: WORKSPACE_ID,
        createdAt: CREATED_AT,
      }),
      { role: 'system', text: 'Translated custom prompt', now: CREATED_AT },
    );
    expect(sessionAssistantIdentity(editedLegacy)).toEqual({ id: 'custom', version: 1 });
    expect(sessionAssistantLabel(editedLegacy)).toBe('Custom');
  });

  it('round-trips created metadata through the Pi codec byte-identically', () => {
    const chat = createChatSession({
      workspace: {
        schemaVersion: 1,
        workspace_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
        name: 'Roundtrip workspace',
        icon: null,
        source: null,
        instructions: { agentsMd: null, notes: 'Roundtrip note' },
        memoryScope: 'off',
        sessionIndex: [],
        trust: 'untrusted',
        policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
      },
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    const first = encodeOk(chat.payload);
    expect(first).toContain('"piMobile"');
    const decoded = decodeOk(first);
    expect(decoded.header).toEqual(chat.payload.header);
    expect(decoded.entries).toEqual(chat.payload.entries);
    expect(encodeOk(decoded)).toBe(first);
    expect(sessionTitle(decoded)).toBe(SESSION_TITLE_FALLBACK);
    expect(sessionAssistantLabel(decoded)).toBe('Researcher');
  });

  it('closes session metadata schema parsing against newer versions and unknown fields', () => {
    const valid = parseSessionMetadataDocument({
      schemaVersion: SESSION_METADATA_VERSION,
      contextEntryIds: ['session-1#2'],
      assistant: { id: 'researcher', version: 1 },
    });
    expect(valid.ok).toBe(true);

    const newer = parseSessionMetadataDocument({
      schemaVersion: SESSION_METADATA_VERSION + 1,
      contextEntryIds: [],
      assistant: { id: 'general', version: 1 },
    });
    expect(newer.ok).toBe(false);
    if (!newer.ok) {
      expect(newer.error).toMatchObject({
        code: 'UnsupportedSchemaVersion',
        detail: 'newer-version',
        path: ['schemaVersion'],
      });
    }

    const missing = parseSessionMetadataDocument({
      contextEntryIds: [],
      assistant: { id: 'general', version: 1 },
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error).toMatchObject({
        code: 'UnsupportedSchemaVersion',
        detail: 'missing-version',
      });
    }

    const unknown = parseSessionMetadataDocument({
      schemaVersion: 1,
      contextEntryIds: [],
      assistant: { id: 'general', version: 1 },
      extra: true,
    });
    expect(unknown.ok).toBe(false);
    if (!unknown.ok) {
      expect(unknown.error.code).toBe('InvalidDocument');
    }

    const duplicate = parseSessionMetadataDocument({
      schemaVersion: 1,
      contextEntryIds: ['session-1#2', 'session-1#2'],
      assistant: { id: 'general', version: 1 },
    });
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) {
      expect(duplicate.error).toMatchObject({
        code: 'InvalidDocument',
        detail: 'duplicate',
        path: ['contextEntryIds', 1],
      });
    }
  });
});

describe('module boundary', () => {
  it('imports the Pi codec and contracts as its only dependencies', () => {
    const source: string = readFileSync(new URL('./payload.ts', import.meta.url), 'utf8');
    const specifiers = [...source.matchAll(/from\s+'([^']+)'/gu)].map((match) => match[1]);
    expect(specifiers).toEqual(['../contracts/index.js', '../pi/index.js']);
    expect(source).not.toMatch(/JSON\.(?:parse|stringify)/u);
    expect(source).not.toMatch(/node:/u);
  });

  it('is exported from the session entry and the package root', () => {
    expect(sessionApi.createSessionPayload).toBeTypeOf('function');
    expect(sessionApi.appendMessage).toBeTypeOf('function');
    expect(sessionApi.encodeSessionPayload).toBeTypeOf('function');
    expect(sessionApi.decodeSessionPayload).toBeTypeOf('function');
    expect(sessionApi.sessionTitle).toBeTypeOf('function');
    expect(coreApi.createSessionPayload).toBe(sessionApi.createSessionPayload);
    expect(coreApi.sessionTitle).toBe(sessionApi.sessionTitle);
  });
});

describe('model_change and thinking_level_change persistence', () => {
  it('appends deterministic change entries, keeps native choices and restores them', () => {
    const base = newPayload();
    const withUser = appendMessage(base, { role: 'user', text: 'hello', now: LATER });
    const withModel = appendModelChange(withUser, {
      provider: 'provider-a',
      modelId: 'vendor/model',
      now: LATER,
    });
    const withThinking = appendThinkingLevelChange(withModel, {
      thinkingLevel: 'xhigh',
      now: LATER,
    });
    const changes = withThinking.entries.filter((entry) => entry.kind === 'known');
    expect(changes.map((entry) => entry.type)).toEqual([
      'message',
      'model_change',
      'thinking_level_change',
    ]);
    expect(changes[1]?.value).toMatchObject({
      type: 'model_change',
      provider: 'provider-a',
      modelId: 'vendor/model',
    });
    expect(changes[2]?.value).toMatchObject({
      type: 'thinking_level_change',
      thinkingLevel: 'xhigh',
    });
    expect(sessionModelSelection(withThinking)).toEqual({
      model: { provider: 'provider-a', model: 'vendor/model' },
      thinking: { enabled: true, level: 'xhigh' },
      modelChanged: true,
      thinkingChanged: true,
    });
    expect(sessionChoiceFromPayload(withThinking)).toEqual({
      provider: 'provider-a',
      model: 'vendor/model',
      thinking: { enabled: true, level: 'xhigh' },
    });

    // Pi round trip preserves the bytes/entries and title derivation.
    const encoded = encodeSessionPayload(withThinking);
    expect(encoded.ok).toBe(true);
    if (encoded.ok) {
      const decoded = decodeSessionPayload(encoded.value);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(sessionChoiceFromPayload(decoded.value)).toEqual({
          provider: 'provider-a',
          model: 'vendor/model',
          thinking: { enabled: true, level: 'xhigh' },
        });
        expect(sessionTitle(decoded.value)).toBe('hello');
      }
    }
  });

  it('maps Provider default and Off through the Pi thinking token', () => {
    const base = newPayload();
    const defaults = appendThinkingLevelChange(base, {
      thinkingLevel: piThinkingLevelFor({ enabled: false }),
      now: LATER,
    });
    expect(sessionModelSelection(defaults).thinking).toEqual({ enabled: false });
    const off = appendModelChoiceChanges(base, {
      provider: 'provider-a',
      model: 'model-a',
      thinking: { enabled: true, level: 'none' },
      now: LATER,
    });
    expect(sessionModelSelection(off).thinking).toEqual({ enabled: true, level: 'none' });
  });
});
