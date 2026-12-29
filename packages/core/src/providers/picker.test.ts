import { describe, expect, it } from 'vitest';

import {
  parseConfigLayerDocument,
  parseWorkspaceDocument,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type ModelDocument,
  type ProviderDocument,
  type WorkspaceDocument,
} from '../contracts/index.js';
import {
  capabilityDisplay,
  capabilitySourceKey,
  groupModelsByProvider,
  inputModeGate,
  layerModelChoice,
  layerWithModelChoice,
  pickerThinking,
  thinkingGating,
  withReportedCapabilities,
  workspaceModelChoice,
  workspaceWithModelChoice,
} from './picker.js';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.example.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    ...patch,
  };
}

function modelDocument(patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id: 'model-a',
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...patch,
  };
}

function catalogDocument(patch: Partial<ConfigCatalog> = {}): ConfigCatalog {
  return {
    schemaVersion: 1,
    providers: [providerDocument()],
    models: [modelDocument()],
    ...patch,
  };
}

function workspaceDocument(): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Workspace',
    sessionIndex: [{ id: 'session-1', title: 'One', updatedAt: '2026-12-14T00:00:00.000Z' }],
  });
  if (!parsed.ok) {
    throw new Error('test workspace must be valid');
  }
  return parsed.value;
}

function layerDocument(): ConfigLayerDocument {
  const parsed = parseConfigLayerDocument({ schemaVersion: 1, systemPrompt: 'Keep me' });
  if (!parsed.ok) {
    throw new Error('test layer must be valid');
  }
  return parsed.value;
}

describe('groupModelsByProvider', () => {
  it('groups in provider order and keeps model order', () => {
    const catalog = catalogDocument({
      providers: [
        providerDocument({ id: 'provider-a', name: 'Alpha' }),
        providerDocument({ id: 'provider-b', name: 'Beta' }),
      ],
      models: [
        modelDocument({ id: 'a-2', provider: 'provider-a' }),
        modelDocument({ id: 'b-1', provider: 'provider-b' }),
        modelDocument({ id: 'a-1', provider: 'provider-a' }),
      ],
    });
    const groups = groupModelsByProvider(catalog);
    expect(groups.map((group) => group.providerId)).toEqual(['provider-a', 'provider-b']);
    expect(groups.map((group) => group.providerName)).toEqual(['Alpha', 'Beta']);
    expect(groups[0]?.models.map((model) => model.id)).toEqual(['a-2', 'a-1']);
    expect(groups[1]?.models.map((model) => model.id)).toEqual(['b-1']);
  });

  it('keeps an orphan model in its own group instead of dropping it', () => {
    const catalog = catalogDocument({
      models: [modelDocument({ id: 'orphan', provider: 'missing-provider' })],
    });
    const groups = groupModelsByProvider(catalog);
    expect(groups.map((group) => group.providerId)).toEqual(['provider-a', 'missing-provider']);
    expect(groups[1]?.providerName).toBe('missing-provider');
    expect(groups[1]?.models.map((model) => model.id)).toEqual(['orphan']);
  });
});

describe('capabilityDisplay', () => {
  it('labels the honest source and keeps a declared hint', () => {
    expect(capabilitySourceKey('user')).toBe('providers.capabilityUser');
    expect(capabilitySourceKey('probed')).toBe('providers.capabilityProbed');
    expect(capabilitySourceKey('declared')).toBe('providers.capabilityDeclared');

    const declared = capabilityDisplay({
      source: 'declared',
      contextWindow: 8192,
      maxOutputTokens: 1024,
    });
    expect(declared.sourceKey).toBe('providers.capabilityDeclared');
    expect(declared.unknown).toEqual([]);
    expect(declared.hintKey).toBe('providers.capabilityHint');
  });

  it('shows the unknown hint instead of a default', () => {
    const unknown = capabilityDisplay({
      source: 'declared',
      contextWindow: null,
      maxOutputTokens: null,
    });
    expect(unknown.contextWindow).toBeNull();
    expect(unknown.maxOutputTokens).toBeNull();
    expect(unknown.unknown).toEqual(['contextWindow', 'maxOutputTokens']);
    expect(unknown.hintKey).toBe('providers.modelCapabilityUnknown');
  });

  it('does not hint for a complete user or probed record', () => {
    for (const source of ['user', 'probed'] as const) {
      const display = capabilityDisplay({ source, contextWindow: 4096, maxOutputTokens: 512 });
      expect(display.hintKey).toBeNull();
      expect(display.sourceKey).toBe(capabilitySourceKey(source));
    }
  });
});

describe('thinking gating', () => {
  it('offers nothing when the model declares no thinking map', () => {
    const gating = thinkingGating(modelDocument());
    expect(gating).toEqual({
      supported: false,
      levels: [],
      offAvailable: false,
      offLevel: null,
    });
    expect(pickerThinking(modelDocument(), { enabled: true, level: 'low' })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
  });

  it('offers declared canonical and provider-native levels in stable order', () => {
    const model = modelDocument({
      thinking: { xhigh: 'xhigh', high: '4096', low: '1024', 'bad key': 'x' },
    });
    const gating = thinkingGating(model);
    expect(gating.supported).toBe(true);
    expect(gating.levels).toEqual(['low', 'high', 'xhigh']);
  });

  it('offers Off only when the model declares a native Off choice', () => {
    expect(thinkingGating(modelDocument({ thinking: { high: '4096' } })).offAvailable).toBe(false);
    const off = thinkingGating(modelDocument({ thinking: { none: 'none', high: '4096' } }));
    expect(off.offAvailable).toBe(true);
    expect(off.offLevel).toBe('none');
  });

  it('resolves a declared level and refuses an undeclared one', () => {
    const model = modelDocument({ thinking: { low: '1024', high: '4096' } });
    expect(pickerThinking(model, { enabled: true, level: 'high' })).toEqual({
      enabled: true,
      mode: 'enabled',
      level: 'high',
      native: '4096',
    });
    expect(pickerThinking(model, { enabled: true, level: 'medium' })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
    expect(pickerThinking(model, { enabled: true })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
  });
});

describe('inputModeGate', () => {
  it('gates non-text modes when no attachment UI exists', () => {
    const gate = inputModeGate(modelDocument({ input: ['text', 'image', 'audio', 'image'] }));
    expect(gate.available).toEqual(['text']);
    expect(gate.gated).toEqual(['image', 'audio']);
  });

  it('offers every declared mode once attachments are available', () => {
    const gate = inputModeGate(modelDocument({ input: ['text', 'image'] }), true);
    expect(gate.available).toEqual(['text', 'image']);
    expect(gate.gated).toEqual([]);
  });
});

describe('withReportedCapabilities', () => {
  it('never rewrites a user-sourced model', () => {
    const userModel = modelDocument({
      source: 'user',
      contextWindow: 2048,
      maxOutputTokens: 256,
      thinking: { low: '512' },
      input: ['text', 'image'],
    });
    const result = withReportedCapabilities(userModel, {
      contextWindow: 128000,
      maxOutputTokens: 8192,
    });
    expect(result).toBe(userModel);
    expect(result.contextWindow).toBe(2048);
    expect(result.maxOutputTokens).toBe(256);
    expect(result.thinking).toEqual({ low: '512' });
  });

  it('refreshes only a probed model and preserves every other field', () => {
    const declared = modelDocument({ thinking: { low: '512' }, input: ['text', 'image'] });
    expect(
      withReportedCapabilities(declared, { contextWindow: 16384, maxOutputTokens: 2048 }),
    ).toBe(declared);

    const probed = modelDocument({
      source: 'probed',
      thinking: { low: '512' },
      input: ['text', 'image'],
    });
    const result = withReportedCapabilities(probed, {
      contextWindow: 16384,
      maxOutputTokens: 2048,
    });
    expect(result.source).toBe('probed');
    expect(result.contextWindow).toBe(16384);
    expect(result.maxOutputTokens).toBe(2048);
    expect(result.thinking).toEqual({ low: '512' });
    expect(result.input).toEqual(['text', 'image']);
  });
});

describe('persisting a model choice', () => {
  it('writes the workspace layer without touching other workspace data', () => {
    const workspace = workspaceDocument();
    const choice = {
      provider: 'provider-a',
      model: 'model-a',
      thinking: { enabled: true, level: 'low' as const },
    };
    const next = workspaceWithModelChoice(workspace, choice);
    expect(next.provider).toBe('provider-a');
    expect(next.model).toEqual({ provider: 'provider-a', model: 'model-a' });
    expect(next.thinking).toEqual({ enabled: true, level: 'low' });
    expect(next.name).toBe(workspace.name);
    expect(next.sessionIndex).toEqual(workspace.sessionIndex);
    expect(workspaceModelChoice(next)).toEqual(choice);
  });

  it('writes the session layer and keeps the rest of the layer', () => {
    const layer = layerDocument();
    const next = layerWithModelChoice(layer, { provider: 'provider-a', model: 'model-a' });
    expect(next.provider).toBe('provider-a');
    expect(next.model).toEqual({ provider: 'provider-a', model: 'model-a' });
    expect(next.systemPrompt).toBe('Keep me');
    expect(next.thinking).toBeUndefined();
    expect(layerModelChoice(next)).toEqual({ provider: 'provider-a', model: 'model-a' });
  });

  it('reports no choice for an incomplete layer', () => {
    expect(workspaceModelChoice({ provider: 'provider-a', model: null })).toBeNull();
    expect(layerModelChoice({ provider: null, model: null })).toBeNull();
  });
});
