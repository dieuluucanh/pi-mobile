import { describe, expect, it } from 'vitest';

import {
  formatContractError,
  resolveConfig,
  type ContractResult,
  type ResolveConfigInput,
  type ResolvedConfig,
} from '@pi-mobile/core';

import workspaceV0 from '../../../../fixtures/contracts/workspace/valid/workspace-v0.json';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

type JsonRecord = Record<string, unknown>;

function okValue(result: ContractResult<ResolvedConfig>): ResolvedConfig {
  if (!result.ok) {
    throw new Error(formatContractError(result.error));
  }
  return result.value;
}

function errorOf(result: ContractResult<ResolvedConfig>) {
  if (result.ok) {
    throw new Error('expected a contract refusal');
  }
  return result.error;
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function catalog(): JsonRecord {
  return {
    schemaVersion: 1,
    providers: [
      {
        id: 'local-openai',
        name: 'Local OpenAI',
        baseUrl: 'http://192.168.1.10:1234',
        api: 'openai-completions',
        allowLanHttp: true,
      },
      {
        id: 'backup-anthropic',
        name: 'Backup Anthropic',
        baseUrl: 'https://api.example.com',
        api: 'anthropic-messages',
        allowLanHttp: false,
      },
      {
        id: 'third-openai',
        name: 'Third OpenAI',
        baseUrl: 'https://third.example.com',
        api: 'openai-responses',
        allowLanHttp: false,
      },
    ],
    models: [
      {
        id: 'tiny-text',
        provider: 'local-openai',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 2048,
        source: 'declared',
      },
      {
        id: 'small-text',
        provider: 'backup-anthropic',
        input: ['text', 'image'],
        contextWindow: 100000,
        maxOutputTokens: 8192,
        source: 'declared',
      },
      {
        id: 'third-text',
        provider: 'third-openai',
        input: ['text'],
        contextWindow: 32000,
        maxOutputTokens: 4096,
        source: 'declared',
      },
    ],
  };
}

function workspace(overrides: JsonRecord = {}): JsonRecord {
  return {
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Workspace',
    provider: 'local-openai',
    model: { provider: 'local-openai', model: 'tiny-text' },
    memoryScope: 'workspace',
    ...overrides,
  };
}

function layer(overrides: JsonRecord = {}): JsonRecord {
  return { schemaVersion: 1, ...overrides };
}

function resolve(input: unknown): ContractResult<ResolvedConfig> {
  return resolveConfig(input);
}

describe('resolveConfig precedence', () => {
  it('merges built-in -> global -> workspace -> use case -> session per field', () => {
    const value = okValue(
      resolve({
        workspace: workspace({
          provider: 'local-openai',
          model: { provider: 'local-openai', model: 'tiny-text' },
          profile: 'base-profile',
          useCase: 'general',
          systemPrompt: 'Workspace prompt',
          thinking: { enabled: false, level: 'low' },
          fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
        }),
        catalog: catalog(),
        global: layer({ provider: 'local-openai', thinking: { level: 'minimal' } }),
        useCase: layer({ profile: 'use-case-profile', systemPrompt: 'Use-case prompt' }),
        session: layer({
          provider: 'third-openai',
          model: { provider: 'third-openai', model: 'third-text' },
          profile: null,
          systemPrompt: '',
          thinking: { enabled: true },
        }),
      }),
    );

    expect(value.provider?.id).toBe('third-openai');
    expect(value.model?.id).toBe('third-text');
    expect(value.profile).toBeNull();
    expect(value.useCase).toBe('general');
    expect(value.systemPrompt).toBe('');
    expect(value.thinking).toEqual({ enabled: true, level: 'low' });
    expect(value.fallbacks.map((entry) => entry.ref)).toEqual([
      { provider: 'backup-anthropic', model: 'small-text' },
    ]);
  });

  it('clears references with explicit null and replaces a model reference as a unit', () => {
    const cleared = okValue(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ provider: null, model: null }),
      }),
    );
    expect(cleared.provider).toBeNull();
    expect(cleared.model).toBeNull();

    const replaced = okValue(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({
          provider: 'backup-anthropic',
          model: { provider: 'backup-anthropic', model: 'small-text' },
        }),
      }),
    );
    expect(replaced.provider?.id).toBe('backup-anthropic');
    expect(replaced.model?.id).toBe('small-text');
  });

  it('inherits omitted fallbacks, replaces explicit arrays and clears with []', () => {
    const inherited = okValue(
      resolve({
        workspace: workspace({
          fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
        }),
        catalog: catalog(),
        useCase: layer({}),
      }),
    );
    expect(inherited.fallbacks).toHaveLength(1);

    const cleared = okValue(
      resolve({
        workspace: workspace({
          fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
        }),
        catalog: catalog(),
        session: layer({ fallbackModels: [] }),
      }),
    );
    expect(cleared.fallbacks).toEqual([]);

    const replaced = okValue(
      resolve({
        workspace: workspace({
          fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
        }),
        catalog: catalog(),
        session: layer({ fallbackModels: [{ provider: 'third-openai', model: 'third-text' }] }),
      }),
    );
    expect(replaced.fallbacks.map((entry) => entry.ref)).toEqual([
      { provider: 'third-openai', model: 'third-text' },
    ]);
  });

  it('merges thinking fields independently and treats explicit false as a value', () => {
    const inheritedLevel = okValue(
      resolve({
        workspace: workspace({ thinking: { enabled: true, level: 'medium' } }),
        catalog: catalog(),
        session: layer({ thinking: { enabled: false } }),
      }),
    );
    expect(inheritedLevel.thinking).toEqual({ enabled: false, level: 'medium' });

    const inheritedEnabled = okValue(
      resolve({
        workspace: workspace({ thinking: { enabled: true, level: 'medium' } }),
        catalog: catalog(),
        session: layer({ thinking: { level: 'high' } }),
      }),
    );
    expect(inheritedEnabled.thinking).toEqual({ enabled: true, level: 'high' });

    const defaults = okValue(resolve({ workspace: workspace(), catalog: catalog() }));
    expect(defaults.thinking).toEqual({ enabled: false, level: null });
    expect(
      errorOf(
        resolve({ workspace: workspace(), catalog: catalog(), session: layer({ thinking: null }) }),
      ).code,
    ).toBe('InvalidDocument');
  });

  it('treats the system prompt as an opaque leaf that "" clears', () => {
    const cleared = okValue(
      resolve({
        workspace: workspace({ systemPrompt: 'Keep this' }),
        catalog: catalog(),
        session: layer({ systemPrompt: '' }),
      }),
    );
    expect(cleared.systemPrompt).toBe('');
  });
});

describe('resolveConfig envelope boundary', () => {
  it('never invokes envelope accessors and rejects inherited envelopes', () => {
    let calls = 0;
    const hostile: Record<string, unknown> = { catalog: catalog() };
    Object.defineProperty(hostile, 'workspace', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter must not run');
      },
    });
    const accessorError = errorOf(resolve(hostile));
    expect(calls).toBe(0);
    expect(accessorError.cause?.ruleId).toBe('own-data.accessor');
    expect(accessorError.path).toEqual(['workspace']);

    const inherited = Object.create({ workspace: workspace(), catalog: catalog() }) as unknown;
    expect(errorOf(resolve(inherited)).cause?.ruleId).toBe('own-data.exotic');
  });

  it('refuses unknown envelope keys, arrays and missing required fields', () => {
    const unknown = { workspace: workspace(), catalog: catalog(), extra: 'ignored?' };
    const unknownError = errorOf(resolve(unknown));
    expect(unknownError.code).toBe('InvalidDocument');
    expect(unknownError.path).toEqual(['*']);
    expect(formatContractError(unknownError)).not.toContain('extra');

    expect(errorOf(resolve([])).code).toBe('InvalidDocument');
    expect(errorOf(resolve(null)).code).toBe('InvalidDocument');
    expect(errorOf(resolve({ workspace: workspace() })).path).toEqual(['catalog']);
    expect(errorOf(resolve({ catalog: catalog() })).path).toEqual(['workspace']);
  });
});

describe('resolveConfig memory, trust and permission policy', () => {
  it('defaults memory off and never grants capture or writes', () => {
    const value = okValue(
      resolve({ workspace: workspace({ memoryScope: 'off' }), catalog: catalog() }),
    );
    expect(value.memory).toEqual({ scope: 'off', capture: false, writes: false });
    expect(value.memoryScopeCeiling).toBe('off');
  });

  it('treats memoryScope as an upper bound, not an implicit request', () => {
    const ceilingOnly = okValue(
      resolve({ workspace: workspace({ memoryScope: 'workspace' }), catalog: catalog() }),
    );
    expect(ceilingOnly.memoryScopeCeiling).toBe('workspace');
    expect(ceilingOnly.memory.scope).toBe('off');
    expect(ceilingOnly.memory.capture).toBe(false);

    const requested = okValue(
      resolve({
        workspace: workspace({ memoryScope: 'workspace', memory: 'workspace' }),
        catalog: catalog(),
      }),
    );
    expect(requested.memory.scope).toBe('workspace');
  });

  it('inherits a global memory request and clears it explicitly', () => {
    const inherited = okValue(
      resolve({
        workspace: workspace({ memoryScope: 'workspace' }),
        catalog: catalog(),
        global: layer({ memory: 'workspace' }),
      }),
    );
    expect(inherited.memory.scope).toBe('workspace');

    const cleared = okValue(
      resolve({
        workspace: workspace({ memoryScope: 'workspace', memory: 'workspace' }),
        catalog: catalog(),
        session: layer({ memory: 'off' }),
      }),
    );
    expect(cleared.memory.scope).toBe('off');
  });

  it('never widens the ceiling through policy.allowGlobalMemory', () => {
    const error = errorOf(
      resolve({
        workspace: workspace({
          memoryScope: 'workspace',
          policy: { allowGlobalMemory: true, tools: null, preprocessing: null },
        }),
        catalog: catalog(),
        useCase: layer({ memory: 'global' }),
      }),
    );
    expect(error.code).toBe('ScopeCeilingExceeded');
    expect(error.path).toEqual(['useCase', 'memory']);
  });

  it('rejects a request beyond the workspace scope ceiling', () => {
    const useCaseError = errorOf(
      resolve({
        workspace: workspace({ memoryScope: 'workspace' }),
        catalog: catalog(),
        useCase: layer({ memory: 'global' }),
      }),
    );
    expect(useCaseError.code).toBe('ScopeCeilingExceeded');
    expect(useCaseError.path).toEqual(['useCase', 'memory']);

    const globalError = errorOf(
      resolve({
        workspace: workspace({ memoryScope: 'off' }),
        catalog: catalog(),
        global: layer({ memory: 'workspace' }),
      }),
    );
    expect(globalError.code).toBe('ScopeCeilingExceeded');
    expect(globalError.path).toEqual(['global', 'memory']);
  });

  it('rejects a workspace memory request beyond its own ceiling', () => {
    const error = errorOf(
      resolve({
        workspace: workspace({ memoryScope: 'workspace', memory: 'global' }),
        catalog: catalog(),
      }),
    );
    expect(error.code).toBe('ScopeCeilingExceeded');
    expect(error.path).toEqual(['workspace', 'memory']);
  });

  it('allows requests within the ceiling', () => {
    const value = okValue(
      resolve({
        workspace: workspace({ memoryScope: 'global' }),
        catalog: catalog(),
        session: layer({ memory: 'global' }),
      }),
    );
    expect(value.memory.scope).toBe('global');
    expect(value.memory.capture).toBe(false);
  });

  it('carries tool/preprocessing policy as data but never grants execution', () => {
    const value = okValue(
      resolve({
        workspace: workspace({
          policy: {
            allowGlobalMemory: false,
            tools: { enabled: true },
            preprocessing: { enabled: true, label: 'local-only' },
          },
        }),
        catalog: catalog(),
        session: layer({
          tools: { enabled: true },
          preprocessing: { enabled: true, label: 'session' },
        }),
      }),
    );
    expect(value.tools.execution).toBe(false);
    expect(value.tools.requested?.enabled).toBe(true);
    expect(value.preprocessing.execution).toBe(false);
    expect(value.preprocessing.requested?.enabled).toBe(true);

    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          session: layer({ tools: null }),
        }),
      ).code,
    ).toBe('InvalidDocument');
    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          session: layer({ preprocessing: null }),
        }),
      ).code,
    ).toBe('InvalidDocument');
  });

  it('keeps workspace trust metadata and refuses layer trust overrides', () => {
    const value = okValue(
      resolve({ workspace: workspace({ trust: 'trusted' }), catalog: catalog() }),
    );
    expect(value.trust).toBe('trusted');
    expect(value.tools.execution).toBe(false);
    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          session: layer({ trust: 'trusted' }),
        }),
      ).code,
    ).toBe('InvalidDocument');
  });

  it('refuses URL and consent injection through workspace and layers', () => {
    expect(
      errorOf(
        resolve({
          workspace: workspace({ allowLanHttp: true }),
          catalog: catalog(),
        }),
      ).code,
    ).toBe('InvalidDocument');

    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          useCase: layer({ baseUrl: 'https://attacker.example', allowLanHttp: true }),
        }),
      ).code,
    ).toBe('InvalidDocument');

    const value = okValue(resolve({ workspace: workspace(), catalog: catalog() }));
    expect(value.provider?.baseUrl).toBe('http://192.168.1.10:1234');
    expect(value.provider?.allowLanHttp).toBe(true);
  });
});

describe('resolveConfig references and fallbacks', () => {
  it('does not derive a provider from an inherited model after an explicit clear', () => {
    const switchedClear = errorOf(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ provider: null }),
      }),
    );
    expect(switchedClear.code).toBe('IncompatiblePrimaryModel');
    expect(switchedClear.path).toEqual(['model']);

    const neverSelected = errorOf(
      resolve({
        workspace: workspace({ provider: null }),
        catalog: catalog(),
      }),
    );
    expect(neverSelected.code).toBe('IncompatiblePrimaryModel');
    expect(neverSelected.path).toEqual(['model']);

    const clearedBoth = okValue(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ provider: null, model: null }),
      }),
    );
    expect(clearedBoth.provider).toBeNull();
    expect(clearedBoth.model).toBeNull();
  });

  it('fails an inherited incompatible primary after a provider switch', () => {
    const error = errorOf(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ provider: 'backup-anthropic' }),
      }),
    );
    expect(error.code).toBe('IncompatiblePrimaryModel');
    expect(error.path).toEqual(['model']);
  });

  it('fails an inherited incompatible primary after a model-only switch', () => {
    const error = errorOf(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ model: { provider: 'backup-anthropic', model: 'small-text' } }),
      }),
    );
    expect(error.code).toBe('IncompatiblePrimaryModel');
    expect(error.path).toEqual(['model']);
  });

  it('accepts an explicit compatible replacement and an explicit clear', () => {
    const replaced = okValue(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({
          provider: 'backup-anthropic',
          model: { provider: 'backup-anthropic', model: 'small-text' },
        }),
      }),
    );
    expect(replaced.provider?.id).toBe('backup-anthropic');
    expect(replaced.model?.id).toBe('small-text');

    const cleared = okValue(
      resolve({
        workspace: workspace(),
        catalog: catalog(),
        session: layer({ provider: 'backup-anthropic', model: null }),
      }),
    );
    expect(cleared.provider?.id).toBe('backup-anthropic');
    expect(cleared.model).toBeNull();
  });

  it('preserves provider-qualified fallbacks across a primary switch without consent transfer', () => {
    const value = okValue(
      resolve({
        workspace: workspace({
          fallbackModels: [
            { provider: 'local-openai', model: 'tiny-text' },
            { provider: 'backup-anthropic', model: 'small-text' },
          ],
        }),
        catalog: catalog(),
        session: layer({
          provider: 'third-openai',
          model: { provider: 'third-openai', model: 'third-text' },
        }),
      }),
    );

    expect(value.provider?.id).toBe('third-openai');
    expect(value.provider?.allowLanHttp).toBe(false);
    expect(value.model?.id).toBe('third-text');
    expect(value.fallbacks.map((entry) => entry.ref)).toEqual([
      { provider: 'local-openai', model: 'tiny-text' },
      { provider: 'backup-anthropic', model: 'small-text' },
    ]);
    expect(value.fallbacks.map((entry) => entry.model.provider)).toEqual([
      'local-openai',
      'backup-anthropic',
    ]);
    for (const entry of value.fallbacks) {
      // A fallback identity is only its reference plus its declared model:
      // no endpoint projection and no consent flag is selected or transferred.
      expect(Object.keys(entry).sort()).toEqual(['model', 'ref']);
      expect(entry.model).not.toHaveProperty('baseUrl');
      expect(entry.model).not.toHaveProperty('allowLanHttp');
    }
  });

  it('refuses an unknown fallback model at its own provider qualification', () => {
    const error = errorOf(
      resolve({
        workspace: workspace({
          fallbackModels: [
            { provider: 'backup-anthropic', model: 'small-text' },
            { provider: 'backup-anthropic', model: 'missing-model' },
          ],
        }),
        catalog: catalog(),
      }),
    );
    expect(error.code).toBe('UnknownModelId');
    expect(error.path).toEqual(['workspace', 'fallbackModels', 1, 'model']);
  });

  it('refuses unknown primary and fallback references independently', () => {
    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          session: layer({ provider: 'missing-provider' }),
        }),
      ),
    ).toMatchObject({
      code: 'UnknownProviderId',
      path: ['session', 'provider'],
    });

    expect(
      errorOf(
        resolve({
          workspace: workspace(),
          catalog: catalog(),
          session: layer({ model: { provider: 'local-openai', model: 'missing-model' } }),
        }),
      ),
    ).toMatchObject({
      code: 'UnknownModelId',
      path: ['session', 'model', 'model'],
    });

    expect(
      errorOf(
        resolve({
          workspace: workspace({
            fallbackModels: [{ provider: 'missing-provider', model: 'small-text' }],
          }),
          catalog: catalog(),
        }),
      ),
    ).toMatchObject({
      code: 'UnknownProviderId',
      path: ['workspace', 'fallbackModels', 0, 'provider'],
    });
  });

  it('never selects or authorizes a fallback when the primary is invalid', () => {
    const unknownPrimary = errorOf(
      resolve({
        workspace: workspace({
          model: { provider: 'local-openai', model: 'missing-model' },
          // The valid fallback has LAN consent but must never be selected.
          fallbackModels: [{ provider: 'local-openai', model: 'tiny-text' }],
        }),
        catalog: catalog(),
      }),
    );
    expect(unknownPrimary.code).toBe('UnknownModelId');
    expect(unknownPrimary.path).toEqual(['workspace', 'model', 'model']);

    const mismatched = errorOf(
      resolve({
        workspace: workspace({
          provider: 'backup-anthropic',
          fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
        }),
        catalog: catalog(),
      }),
    );
    expect(mismatched.code).toBe('IncompatiblePrimaryModel');
  });
});

describe('resolveConfig catalog validation and nonmutation', () => {
  it('validates an unselected provider before resolution', () => {
    const input = catalog() as JsonRecord & { providers: JsonRecord[] };
    const [first] = input.providers;
    if (first === undefined) {
      throw new Error('catalog fixture missing provider');
    }
    input.providers = [first, { ...first, id: 'bad', baseUrl: 'https://@example.com' }];
    const error = errorOf(resolve({ workspace: workspace(), catalog: input }));
    expect(error.code).toBe('ProviderUrlUserinfo');
    expect(error.path).toEqual(['providers', 1, 'baseUrl']);
  });

  it('refuses an unselected provider with a fake literal credential while the selected provider is valid', () => {
    const valid = catalog() as JsonRecord & { providers: JsonRecord[] };
    const [selected] = valid.providers;
    if (selected === undefined) {
      throw new Error('catalog fixture missing provider');
    }
    // The selected provider is valid on its own; the offending record is a
    // different provider and must still be refused before selection.
    expect(okValue(resolve({ workspace: workspace(), catalog: catalog() })).provider?.id).toBe(
      'local-openai',
    );
    const error = errorOf(
      resolve({
        workspace: workspace(),
        catalog: {
          ...valid,
          providers: [
            selected,
            {
              ...selected,
              id: 'other-openai',
              headers: { authorization: 'sk-fake-not-a-real-key' },
            },
          ],
        },
      }),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.path).toEqual(['providers', 1, 'headers', 'authorization']);
    expect(formatContractError(error)).not.toContain('sk-fake-not-a-real-key');
  });

  it('refuses duplicate provider IDs with opposite flags in both orders', () => {
    const catalogValue = catalog() as JsonRecord & { providers: JsonRecord[] };
    const [first] = catalogValue.providers;
    if (first === undefined) {
      throw new Error('catalog fixture missing provider');
    }
    const duplicateA = { ...first, baseUrl: 'http://192.168.1.10:1234', allowLanHttp: false };
    const duplicateB = { ...first, baseUrl: 'http://192.168.1.11:1234', allowLanHttp: true };

    for (const order of [
      [duplicateA, duplicateB],
      [duplicateB, duplicateA],
    ]) {
      const error = errorOf(
        resolve({
          workspace: workspace(),
          catalog: { ...catalogValue, providers: order, models: [] },
        }),
      );
      expect(error.code).toBe('DuplicateProviderId');
      expect(error.path).toEqual(['providers', 1, 'id']);
    }
  });

  it('does not mutate workspace, catalog or layers', () => {
    const input = jsonClone({
      workspace: workspace({
        fallbackModels: [{ provider: 'backup-anthropic', model: 'small-text' }],
      }),
      catalog: catalog(),
      global: layer({ thinking: { level: 'low' } }),
      useCase: layer({ systemPrompt: 'Use case' }),
      session: layer({ provider: null, model: null, fallbackModels: [] }),
    }) as ResolveConfigInput;
    const before = JSON.stringify(input);
    okValue(resolve(input));
    expect(JSON.stringify(input)).toBe(before);
  });

  it('accepts a v0 workspace through the explicit pure upgrade', () => {
    const value = okValue(resolve({ workspace: jsonClone(workspaceV0), catalog: catalog() }));
    expect(value.trust).toBe('untrusted');
    expect(value.memoryScopeCeiling).toBe('off');
    expect(value.provider).toBeNull();
    expect(value.model).toBeNull();
    expect(value.memory).toEqual({ scope: 'off', capture: false, writes: false });
  });

  it('carries no v0 memory or permission grant through the upgrade', () => {
    const legacy = {
      ...jsonClone(workspaceV0),
      memoryScope: 'global',
      memory: 'global',
      policy: {
        allowGlobalMemory: true,
        tools: { enabled: true },
        preprocessing: { enabled: true, label: 'legacy' },
      },
    };
    const value = okValue(resolve({ workspace: legacy, catalog: catalog() }));
    expect(value.memoryScopeCeiling).toBe('global');
    expect(value.memory.scope).toBe('off');
    expect(value.tools.execution).toBe(false);
    expect(value.tools.requested).toBeNull();
    expect(value.preprocessing.execution).toBe(false);
    expect(value.preprocessing.requested).toBeNull();
  });
});

describe('resolveConfig project defaults overlay', () => {
  const DEFAULT_PROJECT = '55555555-5555-4555-8555-555555555555';
  const SECOND_PROJECT = '66666666-6666-4666-8666-666666666666';

  function projectWorkspace(overrides: JsonRecord = {}): JsonRecord {
    return {
      schemaVersion: 2,
      workspace_id: WORKSPACE_ID,
      name: 'Workspace with projects',
      provider: 'local-openai',
      model: { provider: 'local-openai', model: 'tiny-text' },
      memoryScope: 'workspace',
      projects: [
        {
          id: DEFAULT_PROJECT,
          name: 'My chats',
          archived: false,
          instructions: { agentsMd: null, notes: null },
          defaults: {
            thinking: { enabled: true, level: 'low' },
            profile: 'project-profile',
            memory: 'workspace',
          },
        },
        {
          id: SECOND_PROJECT,
          name: 'School',
          archived: false,
          instructions: { agentsMd: null, notes: null },
          defaults: { systemPrompt: 'School prompt' },
        },
      ],
      defaultProjectId: DEFAULT_PROJECT,
      lastActiveProjectId: SECOND_PROJECT,
      ...overrides,
    };
  }

  it('applies the default project overlay inside the workspace layer and selects explicit projectId', () => {
    const defaults = okValue(
      resolve({
        workspace: projectWorkspace(),
        catalog: catalog(),
      }),
    );
    expect(defaults.projectId).toBe(DEFAULT_PROJECT);
    expect(defaults.thinking).toEqual({ enabled: true, level: 'low' });
    expect(defaults.profile).toBe('project-profile');
    expect(defaults.memory).toEqual({ scope: 'workspace', capture: false, writes: false });

    const school = okValue(
      resolve({
        workspace: projectWorkspace(),
        catalog: catalog(),
        projectId: SECOND_PROJECT,
      }),
    );
    expect(school.projectId).toBe(SECOND_PROJECT);
    expect(school.systemPrompt).toBe('School prompt');
    expect(school.profile).toBeNull();
  });

  it('refuses project defaults that would widen memory or provider reach', () => {
    const memory = errorOf(
      resolve({
        workspace: projectWorkspace({
          memoryScope: 'off',
          lastActiveProjectId: DEFAULT_PROJECT,
          projects: [
            {
              id: DEFAULT_PROJECT,
              name: 'My chats',
              archived: false,
              instructions: { agentsMd: null, notes: null },
              defaults: { memory: 'workspace' },
            },
          ],
        }),
        catalog: catalog(),
      }),
    );
    expect(memory).toMatchObject({
      code: 'ScopeCeilingExceeded',
      path: ['workspace', 'project', 'memory'],
      detail: 'ceiling',
    });

    const provider = errorOf(
      resolve({
        workspace: projectWorkspace({
          lastActiveProjectId: DEFAULT_PROJECT,
          projects: [
            {
              id: DEFAULT_PROJECT,
              name: 'My chats',
              archived: false,
              instructions: { agentsMd: null, notes: null },
              defaults: { provider: 'backup-anthropic' },
            },
          ],
        }),
        catalog: catalog(),
      }),
    );
    expect(provider).toMatchObject({
      code: 'ScopeCeilingExceeded',
      path: ['workspace', 'project', 'provider'],
      detail: 'ceiling',
    });
  });

  it('refuses unknown project ids and authority fields in project defaults', () => {
    expect(
      errorOf(
        resolve({
          workspace: projectWorkspace(),
          catalog: catalog(),
          projectId: '99999999-9999-4999-8999-999999999999',
        }),
      ),
    ).toMatchObject({
      code: 'UnknownProjectId',
      detail: 'missing-reference',
      path: ['projectId'],
    });

    for (const forbidden of [
      { allowLanHttp: true },
      { trust: 'trusted' },
      { baseUrl: 'https://example.com' },
      { credentials: { apiKey: 'sref_abcdefghijklmnop' } },
    ]) {
      expect(
        errorOf(
          resolve({
            workspace: projectWorkspace({
              lastActiveProjectId: DEFAULT_PROJECT,
              projects: [
                {
                  id: DEFAULT_PROJECT,
                  name: 'My chats',
                  archived: false,
                  instructions: { agentsMd: null, notes: null },
                  defaults: forbidden,
                },
              ],
            }),
            catalog: catalog(),
          }),
        ).code,
      ).toBe('InvalidDocument');
    }

    const tools = okValue(
      resolve({
        workspace: projectWorkspace({
          lastActiveProjectId: DEFAULT_PROJECT,
          projects: [
            {
              id: DEFAULT_PROJECT,
              name: 'My chats',
              archived: false,
              instructions: { agentsMd: null, notes: null },
              defaults: {
                tools: { enabled: true },
                preprocessing: { enabled: true, label: 'x' },
                provider: null,
                model: null,
              },
            },
          ],
        }),
        catalog: catalog(),
      }),
    );
    expect(tools.tools.execution).toBe(false);
    expect(tools.preprocessing.execution).toBe(false);
  });
});
