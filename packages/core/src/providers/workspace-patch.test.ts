/**
 * Workspace builder and narrow patch tests (1.2).
 *
 * The defect these tests pin: the shells used to REBUILD the whole document
 * from the form on every update, silently dropping the provider, model,
 * profile, fallback list, trust, source link, policy and session-index
 * entries the form never edits. The shared builder starts from the current
 * parsed document and the narrow patch changes only the named fields, so a
 * rename-only or model-choice-only edit preserves every other field — and the
 * COMPLETE session index — byte-for-byte on the untouched parts.
 */
import { describe, expect, it } from 'vitest';

import { parseWorkspaceDocument, type WorkspaceDocument } from '../contracts/index.js';
import { workspaceWithModelChoice } from './picker.js';
import {
  DEFAULT_WORKSPACE_FORM,
  isUseCaseId,
  patchWorkspaceDocument,
  workspaceDocumentFromForm,
  workspaceFormValues,
} from './workspace-patch.js';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';
const SESSION_1 = '11111111-1111-4111-8111-111111111111';
const SESSION_2 = '22222222-2222-4222-8222-222222222222';
const SESSION_3 = '33333333-3333-4333-8333-333333333333';

/** Every optional surface filled: a dropped field cannot hide behind a default. */
function richWorkspace(): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Rich workspace',
    icon: 'star',
    source: { kind: 'pi-folder', location: '/srv/pi/family' },
    provider: 'provider-a',
    model: { provider: 'provider-a', model: 'model-b' },
    profile: 'researcher',
    thinking: { enabled: true, level: 'high' },
    useCase: 'researcher',
    fallbackModels: [
      { provider: 'provider-a', model: 'model-a' },
      { provider: 'provider-b', model: 'model-z' },
    ],
    systemPrompt: 'Custom base prompt',
    instructions: { agentsMd: 'AGENTS body', notes: 'Notes body' },
    memoryScope: 'workspace',
    memory: 'workspace',
    sessionIndex: [
      {
        id: SESSION_1,
        title: 'First chat',
        updatedAt: '2026-01-01T00:00:00.000Z',
        archived: false,
      },
      {
        id: SESSION_2,
        title: 'Second chat',
        updatedAt: '2026-01-02T00:00:00.000Z',
        archived: true,
      },
      {
        id: SESSION_3,
        title: 'Third chat',
        updatedAt: '2026-01-03T00:00:00.000Z',
        archived: false,
      },
    ],
    trust: 'trusted',
    policy: {
      allowGlobalMemory: true,
      tools: { enabled: true },
      preprocessing: { enabled: true, label: 'approved-pre' },
    },
  });
  if (!parsed.ok) {
    throw new Error('rich workspace fixture is not valid');
  }
  return parsed.value;
}

/** Every key outside `changed` must be byte-identical to the base document. */
function expectOnlyChanged(
  result: WorkspaceDocument,
  base: WorkspaceDocument,
  changed: readonly string[],
): void {
  for (const key of Object.keys(base)) {
    const before = JSON.stringify((base as Record<string, unknown>)[key]);
    const after = JSON.stringify((result as Record<string, unknown>)[key]);
    if (changed.includes(key)) {
      continue;
    }
    expect(after, `field ${key} must be preserved byte-for-byte`).toBe(before);
  }
}

describe('workspaceDocumentFromForm', () => {
  it('populates the form from a stored document and back through isUseCaseId', () => {
    const base = richWorkspace();
    const values = workspaceFormValues(base);
    expect(values).toEqual({
      name: 'Rich workspace',
      useCaseId: 'researcher',
      thinkingEnabled: true,
      thinkingLevel: 'high',
      memoryScope: 'workspace',
      allowGlobalMemory: true,
      systemPrompt: 'Custom base prompt',
      agentsMd: 'AGENTS body',
      notes: 'Notes body',
    });
    expect(isUseCaseId('researcher')).toBe(true);
    expect(isUseCaseId('no-such-use-case')).toBe(false);
    expect(isUseCaseId(null)).toBe(false);
  });

  it('a name-only form update preserves every unedited field and the full index', () => {
    const base = richWorkspace();
    const values: ReturnType<typeof workspaceFormValues> = {
      ...workspaceFormValues(base),
      name: '  Renamed by the family  ',
    };

    const result = workspaceDocumentFromForm({ workspaceId: WORKSPACE_ID, values, base });

    expect(result.name).toBe('Renamed by the family');
    // The fields the old per-shell rebuilders dropped:
    expect(result.provider).toBe('provider-a');
    expect(result.model).toEqual({ provider: 'provider-a', model: 'model-b' });
    expect(result.profile).toBe('researcher');
    expect(result.fallbackModels).toEqual([
      { provider: 'provider-a', model: 'model-a' },
      { provider: 'provider-b', model: 'model-z' },
    ]);
    expect(result.trust).toBe('trusted');
    expect(result.source).toEqual({ kind: 'pi-folder', location: '/srv/pi/family' });
    expect(result.policy).toEqual({
      allowGlobalMemory: true,
      tools: { enabled: true },
      preprocessing: { enabled: true, label: 'approved-pre' },
    });
    // The COMPLETE session index, byte-for-byte, in order.
    expect(JSON.stringify(result.sessionIndex)).toBe(JSON.stringify(base.sessionIndex));
    expect(result.sessionIndex).toHaveLength(3);
    expectOnlyChanged(result, base, ['name']);
  });

  it('a memory-scope form edit still preserves the selection, trust, policy and index', () => {
    const base = richWorkspace();
    const values = { ...workspaceFormValues(base), memoryScope: 'off' as const };

    const result = workspaceDocumentFromForm({ workspaceId: WORKSPACE_ID, values, base });

    expect(result.memoryScope).toBe('off');
    // Documented behavior: the selector writes ceiling and request together.
    expect(result.memory).toBe('off');
    expect(result.provider).toBe('provider-a');
    expect(result.model).toEqual(base.model);
    expect(result.profile).toBe('researcher');
    expect(result.fallbackModels).toEqual(base.fallbackModels);
    expect(result.trust).toBe('trusted');
    expect(result.instructions).toEqual(base.instructions);
    expect(result.useCase).toBe('researcher');
    expect(result.systemPrompt).toBe('Custom base prompt');
    expect(result.thinking).toEqual({ enabled: true, level: 'high' });
    expect(JSON.stringify(result.sessionIndex)).toBe(JSON.stringify(base.sessionIndex));
  });

  it('without a base it builds a fresh default document', () => {
    const result = workspaceDocumentFromForm({
      workspaceId: WORKSPACE_ID,
      values: { ...DEFAULT_WORKSPACE_FORM, name: 'First workspace' },
    });
    expect(result.workspace_id).toBe(WORKSPACE_ID);
    expect(result.name).toBe('First workspace');
    expect(result.sessionIndex).toEqual([]);
    expect(result.icon).toBeNull();
    expect(result.source).toBeNull();
    expect(result.trust).toBe('untrusted');
    expect(result.memoryScope).toBe('off');
    expect(result.instructions).toEqual({ agentsMd: null, notes: null });
  });

  it('refuses a form result that is not a valid document', () => {
    expect(() =>
      workspaceDocumentFromForm({
        workspaceId: WORKSPACE_ID,
        values: { ...DEFAULT_WORKSPACE_FORM, name: '   ' },
      }),
    ).toThrow('workspace form produced an invalid workspace document');
  });
});

describe('patchWorkspaceDocument (narrow shell patch)', () => {
  it('a rename-only patch changes exactly the name', () => {
    const base = richWorkspace();
    const result = patchWorkspaceDocument(base, { name: '  Quiet corner  ' });

    expect(result.name).toBe('Quiet corner');
    expectOnlyChanged(result, base, ['name']);
    expect(JSON.stringify(result.sessionIndex)).toBe(JSON.stringify(base.sessionIndex));
  });

  it('a model-choice-only patch changes exactly provider and model', () => {
    const base = richWorkspace();
    const result = workspaceWithModelChoice(base, { provider: 'provider-b', model: 'model-y' });

    expect(result.provider).toBe('provider-b');
    expect(result.model).toEqual({ provider: 'provider-b', model: 'model-y' });
    expectOnlyChanged(result, base, ['provider', 'model']);
    // Thinking, profile, fallbacks and the whole index survive the choice.
    expect(result.thinking).toEqual({ enabled: true, level: 'high' });
    expect(result.profile).toBe('researcher');
    expect(result.fallbackModels).toEqual(base.fallbackModels);
    expect(JSON.stringify(result.sessionIndex)).toBe(JSON.stringify(base.sessionIndex));
  });

  it('a model choice with thinking changes exactly provider, model and thinking', () => {
    const base = richWorkspace();
    const result = workspaceWithModelChoice(base, {
      provider: 'provider-b',
      model: 'model-y',
      thinking: { enabled: false },
    });

    expect(result.thinking).toEqual({ enabled: false });
    expectOnlyChanged(result, base, ['provider', 'model', 'thinking']);
  });

  it('clears a saved selection only through an explicit null patch', () => {
    const base = richWorkspace();
    const result = patchWorkspaceDocument(base, { provider: null, model: null });

    expect(result.provider).toBeNull();
    expect(result.model).toBeNull();
    expectOnlyChanged(result, base, ['provider', 'model']);
  });

  it('refuses a patch that would produce an invalid document', () => {
    const base = richWorkspace();
    expect(() => patchWorkspaceDocument(base, { name: '   ' })).toThrow(
      'workspace patch produced an invalid workspace document',
    );
    expect(() =>
      patchWorkspaceDocument(base, { model: { provider: 'provider-a', model: 'not an id!' } }),
    ).toThrow('workspace patch produced an invalid workspace document');
  });
});
