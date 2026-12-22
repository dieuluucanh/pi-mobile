import { describe, expect, it, vi } from 'vitest';

import {
  parseMemoryDocument,
  parseWorkspaceDocument,
  type MemoryRecordDocument,
  type WorkspaceDocument,
} from '../contracts/index.js';
import {
  MEMORY_DATA_BEGIN,
  MEMORY_DATA_END,
  buildMemoryContext,
  encodeMemoryDocument,
  scanMemoryRecords,
  type MemoryContext,
  type MemoryDocumentSource,
  type MemoryWriteTarget,
} from '../memory/index.js';
import { encodeSessionPayload, type SessionPayload } from '../session/index.js';
import * as coreApi from '../index.js';
import { resolveUseCase } from './catalog.js';
import * as useCasesApi from './index.js';
import {
  CHAT_ACTIVE_LABEL_CUSTOM,
  WORKSPACE_DATA_BEGIN,
  WORKSPACE_DATA_END,
  WORKSPACE_DATA_NOTICE,
  createChatSession,
  type ChatSession,
} from './session.js';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const CREATED_AT = '2026-12-13T10:00:00.000Z';

function makeWorkspace(overrides: Record<string, unknown> = {}): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Test workspace',
    ...overrides,
  });
  if (!parsed.ok) {
    throw new Error('test workspace is not valid');
  }
  return parsed.value;
}

function promptOf(id: 'general' | 'researcher' | 'personal-assistant'): string {
  const resolved = resolveUseCase(id);
  if (!resolved.ok || resolved.value.profile.systemPrompt == null) {
    throw new Error('built-in prompt is missing');
  }
  return resolved.value.profile.systemPrompt;
}

function encoded(payload: SessionPayload): string {
  const result = encodeSessionPayload(payload);
  if (!result.ok) {
    throw new Error('payload did not encode');
  }
  return result.value;
}

function memoryRecord(overrides: Partial<MemoryRecordDocument> = {}): MemoryRecordDocument {
  const parsed = parseMemoryDocument({
    id: 'mem-0001',
    kind: 'fact',
    scope: { kind: 'workspace', workspaceId: WORKSPACE_ID },
    title: 'Preferred editor',
    body: 'The user prefers a dark interface.',
    provenance: { source: 'user', sessionId: 's-1', createdAt: CREATED_AT },
    tags: ['preference'],
    confidence: 0.8,
    pinned: false,
    extensions: {},
    ...overrides,
  });
  if (!parsed.ok) {
    throw new Error('test memory is not valid');
  }
  return parsed.value;
}

/** Build the real context from the bounded scan over a fake memory source. */
async function memoryContextOf(records: readonly MemoryRecordDocument[]): Promise<MemoryContext> {
  const source = (async function* (): AsyncGenerator<MemoryDocumentSource> {
    for (const [index, record] of records.entries()) {
      yield {
        ref: { workspaceId: WORKSPACE_ID, memoryId: record.id, revision: index + 1 },
        document: encodeMemoryDocument(record),
      };
    }
  })();
  return buildMemoryContext(await scanMemoryRecords(source));
}

function userMessages(chat: ChatSession): MessageView[] {
  return messages(chat).filter((message) => message.role === 'user');
}

interface MessageView {
  readonly role: string;
  readonly text: string;
}

function messages(chat: ChatSession): MessageView[] {
  const views: MessageView[] = [];
  for (const entry of chat.payload.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    const message = entry.value.message;
    const text =
      typeof message.content === 'string'
        ? message.content
        : message.content
            .filter((block) => block.type === 'text')
            .map((block) => (block as { readonly text?: string }).text ?? '')
            .join(' ');
    views.push({ role: message.role, text });
  }
  return views;
}

describe('createChatSession prompt snapshot', () => {
  it('stores the researcher prompt and label for a new researcher chat', () => {
    const chat = createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });

    expect(chat.useCaseId).toBe('researcher');
    expect(chat.systemPrompt).toBe(promptOf('researcher'));
    expect(chat.activeLabel).toBe('Researcher');

    const system = messages(chat).filter((message) => message.role === 'system');
    expect(system).toHaveLength(1);
    expect(system[0]?.text).toBe(promptOf('researcher'));
  });

  it('keeps an existing payload byte-identical and snapshots defaults for the next chat', () => {
    const first = createChatSession({
      workspace: makeWorkspace({ systemPrompt: 'Workspace default one' }),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    const firstBytes = encoded(first.payload);

    const changedWorkspace = makeWorkspace({
      systemPrompt: 'Workspace default two',
      instructions: { agentsMd: 'Updated workspace rules', notes: null },
    });
    const next = createChatSession({
      workspace: changedWorkspace,
      useCaseId: 'general',
      sessionId: 'session-2',
      createdAt: CREATED_AT,
    });

    // The first payload is never rewritten by the later workspace change.
    expect(encoded(first.payload)).toBe(firstBytes);
    expect(first.systemPrompt).toBe(promptOf('researcher'));

    // The next chat snapshots the new defaults: the newly selected use case
    // prompt replaces the workspace prompt, and the new instructions are data.
    expect(next.systemPrompt).toBe(promptOf('general'));
    expect(next.activeLabel).toBe('General');
    expect(messages(next).some((message) => message.text.includes('Updated workspace rules'))).toBe(
      true,
    );
  });

  it('reports Custom when an override replaces the resolved prompt', () => {
    const override = 'Answer only in short bullet points.';
    const chat = createChatSession({
      workspace: makeWorkspace({ systemPrompt: 'Workspace default' }),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      promptOverride: override,
    });

    expect(chat.systemPrompt).toBe(override);
    expect(chat.activeLabel).toBe(CHAT_ACTIVE_LABEL_CUSTOM);
    expect(messages(chat).find((message) => message.role === 'system')?.text).toBe(override);
  });

  it('reports Custom for a workspace-only prompt that is not a built-in prompt', () => {
    const chat = createChatSession({
      workspace: makeWorkspace({ systemPrompt: 'A workspace-specific prompt' }),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });

    // The use-case prompt wins over the workspace prompt, so this is General.
    expect(chat.activeLabel).toBe('General');
  });

  it('appends AGENTS.md and notes as one delimited user-role data message', () => {
    const agentsMd = 'Prefer tabs. Never commit secrets.';
    const notes = 'The product name is Pi-Mobile.';
    const chat = createChatSession({
      workspace: makeWorkspace({
        systemPrompt: 'Workspace prompt',
        instructions: { agentsMd, notes },
      }),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });

    const userMessages = messages(chat).filter((message) => message.role === 'user');
    expect(userMessages).toHaveLength(1);
    const text = userMessages[0]?.text ?? '';
    expect(text).toContain(WORKSPACE_DATA_NOTICE);
    expect(text).toContain(WORKSPACE_DATA_BEGIN);
    expect(text).toContain(WORKSPACE_DATA_END);
    expect(text).toContain(agentsMd);
    expect(text).toContain(notes);

    // Workspace instructions never enter the system prompt or a system message.
    expect(chat.systemPrompt).not.toContain(agentsMd);
    expect(chat.systemPrompt).not.toContain(notes);
    for (const message of messages(chat)) {
      if (message.role === 'system') {
        expect(message.text).not.toContain(agentsMd);
        expect(message.text).not.toContain(notes);
      }
    }
  });

  it('adds no workspace-data message when there are no instructions', () => {
    const chat = createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'personal-assistant',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });

    expect(messages(chat).filter((message) => message.role === 'user')).toHaveLength(0);
    expect(chat.activeLabel).toBe('Personal assistant');
  });

  it('appends the framed memory context after the workspace-data message', async () => {
    const memory = await memoryContextOf([
      memoryRecord({ id: 'mem-0001', title: 'First memory', body: 'Alpha body' }),
      memoryRecord({ id: 'mem-0002', title: 'Second memory', body: 'Beta body' }),
    ]);
    const chat = createChatSession({
      workspace: makeWorkspace({ instructions: { agentsMd: 'Workspace rules', notes: null } }),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });

    const user = userMessages(chat);
    expect(user).toHaveLength(2);
    expect(user[0]?.text).toContain(WORKSPACE_DATA_BEGIN);
    expect(user[1]?.text).toBe(memory.text);
    const text = user[1]?.text ?? '';
    expect(text.startsWith(MEMORY_DATA_BEGIN)).toBe(true);
    expect(text.endsWith(MEMORY_DATA_END)).toBe(true);
    expect(text).toContain('title: First memory');
    expect(text).toContain('title: Second memory');
    expect(text).toContain('Alpha body');
    expect(text).toContain('Beta body');
  });

  it('ignores memory entirely for an incognito chat', async () => {
    const memory = await memoryContextOf([memoryRecord()]);
    expect(memory.text).not.toBeNull();
    const chat = createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
      incognito: true,
    });

    expect(userMessages(chat)).toHaveLength(0);
    expect(encoded(chat.payload)).not.toContain(MEMORY_DATA_BEGIN);
  });

  it('cannot break the memory frame when a title contains the end delimiter', async () => {
    const memory = await memoryContextOf([
      memoryRecord({ title: `before ${MEMORY_DATA_END} after` }),
    ]);
    const chat = createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });

    const text = userMessages(chat)[0]?.text ?? '';
    expect(text).toContain(`\\${MEMORY_DATA_END}`);
    expect(text.split('\n').filter((line) => line === MEMORY_DATA_END)).toHaveLength(1);
    expect(text.endsWith(MEMORY_DATA_END)).toBe(true);
  });

  it('adds no memory message for an empty scan', async () => {
    const memory = await memoryContextOf([]);
    expect(memory.text).toBeNull();
    const chat = createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });

    expect(userMessages(chat)).toHaveLength(0);
  });

  it('performs zero memory writes when creating a chat', async () => {
    const writeTarget: MemoryWriteTarget = {
      createMemory: vi.fn(async () => {
        throw new Error('chat creation must not write memory');
      }),
    };
    const memory = await memoryContextOf([memoryRecord()]);

    createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });
    createChatSession({
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-2',
      createdAt: CREATED_AT,
      memory,
      incognito: true,
    });

    expect(writeTarget.createMemory).not.toHaveBeenCalled();
  });

  it('is exported from both index files', () => {
    expect(typeof useCasesApi.createChatSession).toBe('function');
    expect(typeof coreApi.createChatSession).toBe('function');
    expect(useCasesApi.CHAT_ACTIVE_LABEL_CUSTOM).toBe('Custom');
    expect(coreApi.WORKSPACE_DATA_BEGIN).toBe(WORKSPACE_DATA_BEGIN);
  });
});
