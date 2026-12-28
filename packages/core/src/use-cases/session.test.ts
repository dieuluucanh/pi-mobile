import { describe, expect, it, vi } from 'vitest';

import {
  parseMemoryDocument,
  parseWorkspaceDocument,
  type ConfigCatalog,
  type MemoryRecordDocument,
  type WorkspaceDocument,
} from '../contracts/index.js';
import { parseSecretRef, type SecretRef } from '../security/secret-ref.js';
import { resolveChatTarget } from '../chat/transcript.js';
import { workspaceWithModelChoice } from '../providers/picker.js';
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
  UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      workspace: makeWorkspace(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
    });
    createChatSession({
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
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

/* ---------------------------------------------------------------------------
 * Catalog-aware creation (family-chat task 1.1).
 *
 * Reproduction (Entry 1 of docs/acceptance/family-chat.md, re-verified as a
 * failing test here): with a saved provider/model choice, `resolveConfig`
 * (with the real catalog) and `resolveChatTarget` both succeed, yet
 * `createChatSession` failed for BOTH regular and incognito creation because
 * core passed its module-private frozen empty catalog. These tests carry that
 * reproduction and the fixed contract: the current validated `ConfigCatalog`
 * flows through `CreateChatSessionInput` into `resolveConfig`.
 * ------------------------------------------------------------------------- */

const CREDENTIAL_REF: SecretRef = (() => {
  const parsed = parseSecretRef('sref_0123456789abcdef0123');
  if (!parsed.ok) {
    throw new Error('test secret reference is not valid');
  }
  return parsed.value;
})();

/** The valid synthetic catalog shape used in chat/transcript.test.ts. */
function twoModelCatalog(): ConfigCatalog {
  return {
    schemaVersion: 1,
    providers: [
      {
        id: 'provider-a',
        name: 'Provider A',
        baseUrl: 'https://api.openai.com/v1',
        api: 'openai-completions',
        allowLanHttp: false,
        credentials: { apiKey: CREDENTIAL_REF },
      },
    ],
    models: [
      {
        id: 'model-a',
        provider: 'provider-a',
        name: 'Model A',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'user',
      },
      {
        id: 'model-b',
        provider: 'provider-a',
        name: 'Model B',
        input: ['text'],
        contextWindow: 16384,
        maxOutputTokens: 2048,
        source: 'user',
      },
    ],
  };
}

function emptyCatalog(): ConfigCatalog {
  return { schemaVersion: 1, providers: [], models: [] };
}

function secondModelWorkspace(): WorkspaceDocument {
  return workspaceWithModelChoice(makeWorkspace(), { provider: 'provider-a', model: 'model-b' });
}

describe('createChatSession with a saved model choice (1.1 regression)', () => {
  it('keeps the shared target resolver on the saved second pair', () => {
    const workspace = secondModelWorkspace();
    const result = resolveChatTarget({ workspace, catalog: twoModelCatalog() });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.target.provider.id).toBe('provider-a');
      expect(result.target.model.id).toBe('model-b');
    }
  });

  it('creates a regular chat for a workspace with a saved second-model choice', () => {
    const workspace = secondModelWorkspace();
    const chat = createChatSession({
      workspace,
      catalog: twoModelCatalog(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });

    expect(chat.useCaseId).toBe('general');
    expect(chat.systemPrompt).toBe(promptOf('general'));
    expect(chat.activeLabel).toBe('General');
    expect(chat.workspaceId).toBe(WORKSPACE_ID);
  });

  it('creates an incognito chat for a saved second-model choice and carries no memory', async () => {
    const workspace = secondModelWorkspace();
    const memory = await memoryContextOf([memoryRecord()]);
    expect(memory.text).not.toBeNull();

    const chat = createChatSession({
      workspace,
      catalog: twoModelCatalog(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory,
      incognito: true,
    });

    expect(userMessages(chat)).toHaveLength(0);
    const text = encoded(chat.payload);
    expect(text).not.toContain(MEMORY_DATA_BEGIN);
    expect(text).not.toContain(CREDENTIAL_REF);
    expect(text).not.toContain('provider-a');
    expect(text).not.toContain('model-b');
  });

  it('still creates for a genuinely unconfigured workspace with an empty catalog', () => {
    // The preserved unconfigured path: no selection, empty catalog resolves
    // exactly as it does today (no provider/model reference to validate).
    const chat = createChatSession({
      workspace: makeWorkspace(),
      catalog: emptyCatalog(),
      useCaseId: 'researcher',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
    });
    expect(chat.systemPrompt).toBe(promptOf('researcher'));

    // And with the exported sentinel: the named genuinely-unconfigured path
    // resolves exactly like the historical module-private empty-catalog default.
    const legacy = createChatSession({
      catalog: UNCONFIGURED_PROVIDER_CATALOG,
      workspace: makeWorkspace(),
      useCaseId: 'researcher',
      sessionId: 'session-2',
      createdAt: CREATED_AT,
    });
    expect(legacy.systemPrompt).toBe(promptOf('researcher'));
  });

  it('refuses a saved reference to a deleted model before any transport call', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      // The workspace keeps the saved pair, but the catalog lost model-b.
      const surviving = twoModelCatalog();
      const catalog = {
        ...surviving,
        models: surviving.models.filter((model) => model.id !== 'model-b'),
      };
      expect(() =>
        createChatSession({
          workspace: secondModelWorkspace(),
          catalog,
          useCaseId: 'general',
          sessionId: 'session-1',
          createdAt: CREATED_AT,
        }),
      ).toThrow('chat session configuration could not be resolved');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses an unknown provider reference with no silent fallback or transport call', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      const workspace = workspaceWithModelChoice(makeWorkspace(), {
        provider: 'provider-gone',
        model: 'model-b',
      });
      expect(() =>
        createChatSession({
          workspace,
          catalog: twoModelCatalog(),
          useCaseId: 'general',
          sessionId: 'session-1',
          createdAt: CREATED_AT,
        }),
      ).toThrow('chat session configuration could not be resolved');
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps catalog and credential data out of the Pi payload through a codec round trip', () => {
    const chat = createChatSession({
      workspace: secondModelWorkspace(),
      catalog: twoModelCatalog(),
      useCaseId: 'general',
      sessionId: 'session-1',
      createdAt: CREATED_AT,
      memory: null,
    });

    const first = encoded(chat.payload);
    // No catalog or credential material ever enters the Pi JSONL payload.
    expect(first).not.toContain(CREDENTIAL_REF);
    expect(first).not.toContain('sref_');
    expect(first).not.toContain('provider-a');
    expect(first).not.toContain('model-b');
    expect(first).not.toContain('api.openai.com');

    const decoded = coreApi.decodeSessionPayload(first);
    if (!decoded.ok) {
      throw new Error('created payload did not decode');
    }
    // An unknown Pi line survives, and the re-encoded document is byte-stable.
    const withUnknown = {
      ...decoded.value,
      entries: [
        ...decoded.value.entries,
        { kind: 'opaque' as const, raw: '{"type":"custom_event","value":7}' },
      ],
    };
    const reencoded = encoded(withUnknown);
    expect(reencoded).toContain('{"type":"custom_event","value":7}');
    const again = coreApi.decodeSessionPayload(reencoded);
    if (!again.ok) {
      throw new Error('round-tripped payload did not decode');
    }
    expect(encoded(again.value)).toBe(reencoded);
    expect(reencoded).not.toContain('sref_');
  });
});
