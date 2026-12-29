import { describe, expect, it } from 'vitest';

import {
  formatContractError,
  parseConfigCatalogDocument,
  parseConfigLayerDocument,
  parseMemoryDocument,
  parseModelDocument,
  parseProfileDocument,
  parseProviderDocument,
  parseSessionMetadataDocument,
  parseWorkspaceDocument,
  type ContractResult,
} from '@pi-mobile/core';
import * as coreSurface from '@pi-mobile/core';

import catalogValid from '../../../../fixtures/contracts/catalog/valid/catalog.json';
import catalogDuplicateModel from '../../../../fixtures/contracts/catalog/invalid/duplicate-model-id.json';
import catalogDuplicateProvider from '../../../../fixtures/contracts/catalog/invalid/duplicate-provider-id.json';
import catalogUnknownProvider from '../../../../fixtures/contracts/catalog/invalid/unknown-model-provider.json';
import layerConsentInjection from '../../../../fixtures/contracts/config/invalid/consent-injection.json';
import layerCredentialInjection from '../../../../fixtures/contracts/config/invalid/credential-injection.json';
import layerFallbackNull from '../../../../fixtures/contracts/config/invalid/fallback-null.json';
import layerNullPrompt from '../../../../fixtures/contracts/config/invalid/null-prompt.json';
import layerProviderRecord from '../../../../fixtures/contracts/config/invalid/provider-record.json';
import layerTrustInjection from '../../../../fixtures/contracts/config/invalid/trust-injection.json';
import layerUnknownField from '../../../../fixtures/contracts/config/invalid/unknown-field.json';
import layerUrlInjection from '../../../../fixtures/contracts/config/invalid/url-injection.json';
import layerGlobal from '../../../../fixtures/contracts/config/valid/global.json';
import layerSession from '../../../../fixtures/contracts/config/valid/session.json';
import layerUseCase from '../../../../fixtures/contracts/config/valid/use-case.json';
import layerWorkspace from '../../../../fixtures/contracts/config/valid/workspace.json';
import memoryValid from '../../../../fixtures/contracts/memory/valid/memory.json';
import memoryBadConfidence from '../../../../fixtures/contracts/memory/invalid/bad-confidence.json';
import memoryBadScope from '../../../../fixtures/contracts/memory/invalid/bad-scope.json';
import memoryPathTraversal from '../../../../fixtures/contracts/memory/invalid/path-traversal-id.json';
import memoryUnsafeRecordId from '../../../../fixtures/contracts/memory/invalid/unsafe-record-id.json';
import memoryUnknownProvenance from '../../../../fixtures/contracts/memory/invalid/unknown-provenance.json';
import modelValid from '../../../../fixtures/contracts/model/valid/model.json';
import modelEmptyInput from '../../../../fixtures/contracts/model/invalid/empty-input.json';
import modelOutputOverContext from '../../../../fixtures/contracts/model/invalid/output-over-context.json';
import modelUnknownModality from '../../../../fixtures/contracts/model/invalid/unknown-modality.json';
import modelUnknownSource from '../../../../fixtures/contracts/model/invalid/unknown-source.json';
import profileValid from '../../../../fixtures/contracts/profile/valid/profile.json';
import profileBadMemory from '../../../../fixtures/contracts/profile/invalid/bad-memory.json';
import profileNullFallback from '../../../../fixtures/contracts/profile/invalid/null-fallback.json';
import profileUnknownField from '../../../../fixtures/contracts/profile/invalid/unknown-field.json';
import providerValid from '../../../../fixtures/contracts/provider/valid/provider.json';
import providerBadScheme from '../../../../fixtures/contracts/provider/invalid/bad-url-scheme.json';
import providerEmptyUrl from '../../../../fixtures/contracts/provider/invalid/empty-base-url.json';
import providerMissingId from '../../../../fixtures/contracts/provider/invalid/missing-id.json';
import providerUnknownField from '../../../../fixtures/contracts/provider/invalid/unknown-field.json';
import providerUnknownProtocol from '../../../../fixtures/contracts/provider/invalid/unknown-protocol.json';
import sessionMetadataValid from '../../../../fixtures/contracts/session/valid/session-metadata.json';
import sessionMetadataNewer from '../../../../fixtures/contracts/session/invalid/session-metadata-newer.json';
import workspaceValid from '../../../../fixtures/contracts/workspace/valid/workspace.json';
import workspaceV1 from '../../../../fixtures/contracts/workspace/valid/workspace-v1.json';
import workspaceV0 from '../../../../fixtures/contracts/workspace/valid/workspace-v0.json';
import workspaceBadUuid from '../../../../fixtures/contracts/workspace/invalid/bad-uuid.json';
import workspaceForbiddenKey from '../../../../fixtures/contracts/workspace/invalid/forbidden-key.json';
import workspaceMissingVersion from '../../../../fixtures/contracts/workspace/invalid/missing-version.json';
import workspaceUnknownField from '../../../../fixtures/contracts/workspace/invalid/unknown-field.json';
import workspaceUnsupportedVersion from '../../../../fixtures/contracts/workspace/invalid/unsupported-version.json';
import workspaceDuplicateProject from '../../../../fixtures/contracts/workspace/invalid/duplicate-project-id.json';
import workspaceUnknownDefault from '../../../../fixtures/contracts/workspace/invalid/unknown-default-project.json';
import workspaceUnknownSessionProject from '../../../../fixtures/contracts/workspace/invalid/unknown-session-project.json';

function okValue<T>(result: ContractResult<T>): T {
  if (!result.ok) {
    throw new Error(formatContractError(result.error));
  }
  return result.value;
}

function errorOf<T>(result: ContractResult<T>) {
  if (result.ok) {
    throw new Error('expected a contract refusal');
  }
  return result.error;
}

function jsonClone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const SECRET = 'sref_abcdefghijklmnop';

function providerWith(overrides: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 'local-openai',
    name: 'Local',
    baseUrl: 'https://example.com',
    api: 'openai-completions',
    ...overrides,
  };
}

describe('contract fixtures', () => {
  it('parses every valid contract fixture', () => {
    const workspace = okValue(parseWorkspaceDocument(workspaceValid));
    expect(workspace.workspace_id).toBe('3f2504e0-4f89-41d3-9a0c-0305e82c3301');
    expect(workspace.trust).toBe('untrusted');
    expect(workspace.memoryScope).toBe('workspace');
    expect(workspace.memory).toBe('workspace');
    expect(workspace.projects.map((entry) => entry.name)).toEqual(['My chats', 'School']);
    expect(workspace.defaultProjectId).toBe('55555555-5555-4555-8555-555555555555');
    expect(workspace.lastActiveProjectId).toBe('66666666-6666-4666-8666-666666666666');
    expect(workspace.sessionIndex[0]?.projectId).toBe('55555555-5555-4555-8555-555555555555');

    const provider = okValue(parseProviderDocument(providerValid));
    expect(provider.allowLanHttp).toBe(false);
    expect(provider.headers?.['x-client']).toBe('pi-mobile');

    const model = okValue(parseModelDocument(modelValid));
    expect(model.input).toEqual(['text']);
    expect(model.maxOutputTokens).toBeLessThanOrEqual(model.contextWindow);

    const profile = okValue(parseProfileDocument(profileValid));
    expect(profile.fallbackModels).toEqual([{ provider: 'backup-anthropic', model: 'small-text' }]);

    const memory = okValue(parseMemoryDocument(memoryValid));
    expect(memory.scope).toEqual({
      kind: 'workspace',
      workspaceId: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
    });

    const catalog = okValue(parseConfigCatalogDocument(catalogValid));
    expect(catalog.providers.map((entry) => entry.id)).toEqual([
      'local-openai',
      'backup-anthropic',
    ]);
    expect(catalog.models).toHaveLength(2);

    const layer = okValue(parseConfigLayerDocument(layerSession));
    expect(layer.thinking).toEqual({ enabled: true, level: 'high' });

    const metadata = okValue(parseSessionMetadataDocument(sessionMetadataValid));
    expect(metadata.contextEntryIds).toEqual(['session-fixture#2']);
    expect(metadata.assistant).toEqual({ id: 'researcher', version: 1 });
  });

  it('refuses invalid fixtures with typed, value-free diagnostics', () => {
    expect(errorOf(parseWorkspaceDocument(workspaceUnsupportedVersion))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'newer-version',
      path: ['schemaVersion'],
    });
    expect(errorOf(parseWorkspaceDocument(workspaceMissingVersion))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'missing-version',
    });
    expect(errorOf(parseWorkspaceDocument(workspaceBadUuid))).toMatchObject({
      code: 'InvalidDocument',
      path: ['workspace_id'],
    });
    expect(errorOf(parseWorkspaceDocument(workspaceUnknownField)).code).toBe('InvalidDocument');
    expect(errorOf(parseWorkspaceDocument(workspaceDuplicateProject))).toMatchObject({
      code: 'DuplicateProjectId',
      detail: 'duplicate',
      path: ['projects', 1, 'id'],
    });
    expect(errorOf(parseWorkspaceDocument(workspaceUnknownDefault))).toMatchObject({
      code: 'UnknownProjectId',
      detail: 'missing-reference',
      path: ['defaultProjectId'],
    });
    expect(errorOf(parseWorkspaceDocument(workspaceUnknownSessionProject))).toMatchObject({
      code: 'UnknownProjectId',
      detail: 'missing-reference',
      path: ['sessionIndex', 0, 'projectId'],
    });

    const forbidden = errorOf(parseWorkspaceDocument(workspaceForbiddenKey));
    expect(forbidden).toMatchObject({ code: 'InvalidDocument', detail: 'normalization' });
    expect(forbidden.cause?.ruleId).toBe('own-data.unsafe-key');
    expect(forbidden.path).toEqual(['constructor']);

    expect(errorOf(parseProviderDocument(providerMissingId)).code).toBe('InvalidDocument');
    expect(errorOf(parseProviderDocument(providerUnknownProtocol)).path).toEqual(['api']);
    expect(errorOf(parseProviderDocument(providerBadScheme))).toMatchObject({
      code: 'ProviderUrlInvalid',
      detail: 'scheme',
      path: ['baseUrl'],
    });
    expect(errorOf(parseProviderDocument(providerEmptyUrl))).toMatchObject({
      code: 'InvalidDocument',
      path: ['baseUrl'],
    });
    expect(errorOf(parseProviderDocument(providerUnknownField)).code).toBe('InvalidDocument');

    expect(errorOf(parseModelDocument(modelEmptyInput)).path).toEqual(['input']);
    expect(errorOf(parseModelDocument(modelUnknownModality)).path).toEqual(['input', 1]);
    expect(errorOf(parseModelDocument(modelOutputOverContext))).toMatchObject({
      code: 'InvalidDocument',
      detail: 'range',
      path: ['maxOutputTokens'],
    });
    expect(errorOf(parseModelDocument(modelUnknownSource)).path).toEqual(['source']);

    expect(errorOf(parseProfileDocument(profileNullFallback)).code).toBe('InvalidDocument');
    expect(errorOf(parseProfileDocument(profileBadMemory)).path).toEqual(['memory']);
    expect(errorOf(parseProfileDocument(profileUnknownField)).code).toBe('InvalidDocument');

    expect(errorOf(parseMemoryDocument(memoryPathTraversal)).path).toEqual(['id']);
    expect(errorOf(parseMemoryDocument(memoryUnsafeRecordId)).path).toEqual(['id']);
    expect(errorOf(parseMemoryDocument(memoryBadConfidence)).path).toEqual(['confidence']);
    expect(errorOf(parseMemoryDocument(memoryBadScope)).path).toEqual(['scope']);
    expect(errorOf(parseMemoryDocument(memoryUnknownProvenance)).path).toEqual([
      'provenance',
      'source',
    ]);

    expect(errorOf(parseSessionMetadataDocument(sessionMetadataNewer))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'newer-version',
      path: ['schemaVersion'],
    });

    expect(errorOf(parseConfigCatalogDocument(catalogDuplicateModel))).toMatchObject({
      code: 'DuplicateModelId',
      path: ['models', 1, 'id'],
    });
    expect(errorOf(parseConfigCatalogDocument(catalogUnknownProvider))).toMatchObject({
      code: 'UnknownProviderId',
      path: ['models', 0, 'provider'],
    });
  });

  it('parses every valid config layer fixture', () => {
    for (const fixture of [layerGlobal, layerSession, layerUseCase, layerWorkspace]) {
      expect(okValue(parseConfigLayerDocument(fixture)).schemaVersion).toBe(2);
    }
  });

  it('dispatches config layer versions before shape validation', () => {
    expect(errorOf(parseConfigLayerDocument({ schemaVersion: 3 }))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'newer-version',
      path: ['schemaVersion'],
    });
    expect(errorOf(parseConfigLayerDocument({ schemaVersion: 1.5 }))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'invalid-version',
    });
    expect(errorOf(parseConfigLayerDocument({ schemaVersion: -1 }))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'invalid-version',
    });
  });

  it('allows the same model id under different providers', () => {
    const [first, second] = catalogValid.providers;
    if (first === undefined || second === undefined) {
      throw new Error('fixture missing providers');
    }
    const shared = {
      id: 'shared-text',
      input: ['text'],
      contextWindow: 4096,
      maxOutputTokens: 1024,
      source: 'declared',
    };
    const catalog = okValue(
      parseConfigCatalogDocument({
        schemaVersion: 1,
        providers: [first, second],
        models: [
          { ...shared, provider: first.id },
          { ...shared, provider: second.id },
        ],
      }),
    );
    expect(catalog.models.map((model) => model.provider)).toEqual([first.id, second.id]);
  });

  it('parses every v1 protocol and all five input modalities', () => {
    for (const api of ['openai-completions', 'openai-responses', 'anthropic-messages']) {
      expect(okValue(parseProviderDocument(providerWith({ api }))).api).toBe(api);
    }
    const model = okValue(
      parseModelDocument({
        ...modelValid,
        input: ['text', 'image', 'audio', 'video', 'file'],
      }),
    );
    expect(model.input).toEqual(['text', 'image', 'audio', 'video', 'file']);
    expect(okValue(parseProviderDocument(providerWith({}))).allowLanHttp).toBe(false);
  });

  it('publishes parse entry points but not the raw Zod schemas or internal authority reader', () => {
    expect(typeof coreSurface.parseProviderDocument).toBe('function');
    expect(typeof coreSurface.resolveConfig).toBe('function');
    expect('providerSchema' in coreSurface).toBe(false);
    expect('workspaceSchema' in coreSurface).toBe(false);
    expect('catalogSchema' in coreSurface).toBe(false);
    expect('readProviderAuthority' in coreSurface).toBe(false);
  });

  it('keeps version placement on documents, not entity records', () => {
    expect(
      errorOf(parseConfigCatalogDocument({ schemaVersion: 3, providers: [], models: [] })).code,
    ).toBe('UnsupportedSchemaVersion');
    expect(errorOf(parseProviderDocument({ ...providerValid, schemaVersion: 1 })).code).toBe(
      'InvalidDocument',
    );
    expect(errorOf(parseMemoryDocument({ ...memoryValid, schemaVersion: 1 })).code).toBe(
      'InvalidDocument',
    );
  });

  it('refuses unknown override groups in a closed config layer', () => {
    for (const fixture of [
      layerUrlInjection,
      layerConsentInjection,
      layerTrustInjection,
      layerProviderRecord,
      layerCredentialInjection,
      layerNullPrompt,
      layerFallbackNull,
      layerUnknownField,
    ]) {
      const error = errorOf(parseConfigLayerDocument(fixture));
      expect(error.code).toBe('InvalidDocument');
      const formatted = formatContractError(error);
      expect(formatted).not.toContain('attacker.example');
      expect(formatted).not.toContain('192.168.1.10');
    }
  });
});

describe('own-data boundary and diagnostics', () => {
  it('never invokes getters and masks an unknown accessor key', () => {
    let calls = 0;
    const hostile: Record<string, unknown> = providerWith({});
    Object.defineProperty(hostile, 'options', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter must not run');
      },
    });
    const error = errorOf(parseProviderDocument(hostile));
    expect(calls).toBe(0);
    expect(error.cause?.ruleId).toBe('own-data.accessor');
    expect(error.path).toEqual(['options']);

    calls = 0;
    const masked: Record<string, unknown> = providerWith({});
    Object.defineProperty(masked, 'totallyUnknownKeyName', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter must not run');
      },
    });
    const maskedError = errorOf(parseProviderDocument(masked));
    expect(calls).toBe(0);
    expect(maskedError.path).toEqual(['*']);
    expect(formatContractError(maskedError)).not.toContain('totallyUnknownKeyName');
  });

  it('refuses prohibited keys at any depth, including fields an upgrade would drop', () => {
    const headerProto = JSON.parse('{"__proto__": {"polluted": true}}') as Record<string, unknown>;
    const providerError = errorOf(parseProviderDocument(providerWith({ headers: headerProto })));
    expect(providerError.cause?.ruleId).toBe('own-data.unsafe-key');
    expect(providerError.path).toEqual(['headers', '__proto__']);

    const legacy = jsonClone(workspaceV0) as Record<string, unknown>;
    legacy['defaults'] = JSON.parse('{"constructor": {"polluted": true}}') as Record<
      string,
      unknown
    >;
    const legacyError = errorOf(parseWorkspaceDocument(legacy));
    expect(legacyError.cause?.ruleId).toBe('own-data.unsafe-key');
    expect(legacyError.path).toEqual(['defaults', 'constructor']);

    const layer = JSON.parse('{"schemaVersion": 1, "model": {"prototype": {}}}') as Record<
      string,
      unknown
    >;
    const layerError = errorOf(parseConfigLayerDocument(layer));
    expect(layerError.cause?.ruleId).toBe('own-data.unsafe-key');
    expect(layerError.path).toEqual(['model', 'prototype']);
  });

  it('applies exact string budgets after normalization', () => {
    const base = {
      schemaVersion: 1,
      workspace_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      name: 'a',
    };
    expect(parseWorkspaceDocument(base, { budget: { maxStringLength: 36 } }).ok).toBe(true);
    const exactName = { ...base, name: 'b'.repeat(36) };
    expect(parseWorkspaceDocument(exactName, { budget: { maxStringLength: 36 } }).ok).toBe(true);
    const overName = { ...base, name: 'b'.repeat(37) };
    const error = errorOf(parseWorkspaceDocument(overName, { budget: { maxStringLength: 36 } }));
    expect(error.code).toBe('InvalidDocument');
    expect(error.cause?.ruleId).toBe('own-data.budget.string');
    expect(error.path).toEqual(['name']);
  });

  it('applies an exact collection budget after normalization', () => {
    const reference = { provider: 'local-openai', model: 'tiny-text' };
    expect(
      parseConfigLayerDocument(
        { schemaVersion: 1, fallbackModels: [reference] },
        { budget: { maxArrayLength: 1 } },
      ).ok,
    ).toBe(true);
    const error = errorOf(
      parseConfigLayerDocument(
        { schemaVersion: 1, fallbackModels: [reference, reference] },
        { budget: { maxArrayLength: 1 } },
      ),
    );
    expect(error.code).toBe('InvalidDocument');
    expect(error.cause?.ruleId).toBe('own-data.budget.collection');
    expect(error.path).toEqual(['fallbackModels']);
  });

  it('never echoes raw Zod values or unknown keys', () => {
    const error = errorOf(parseWorkspaceDocument({ ...workspaceValid, name: 42 }));
    const formatted = formatContractError(error);
    expect(error.path).toEqual(['name']);
    expect(formatted).not.toContain('42');
    expect(formatted).not.toContain('Expected string');
  });
});

describe('workspace v0 upgrade and version dispatch', () => {
  it('normalizes the whole document before version dispatch or upgrade', () => {
    let calls = 0;
    const newer = {
      schemaVersion: 3,
      workspace_id: '3f2504e0-4f89-41d3-9a0c-0305e82c3301',
      name: 'Future',
    } as Record<string, unknown>;
    Object.defineProperty(newer, 'trust', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter must not run');
      },
    });
    const error = errorOf(parseWorkspaceDocument(newer));
    expect(calls).toBe(0);
    expect(error.cause?.ruleId).toBe('own-data.accessor');

    const legacy = jsonClone(workspaceV0) as unknown as Record<string, unknown>;
    Object.defineProperty(legacy, 'sessionIndex', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter must not run');
      },
    });
    expect(errorOf(parseWorkspaceDocument(legacy)).cause?.ruleId).toBe('own-data.accessor');
    expect(calls).toBe(0);
  });

  it('upgrades v0 purely, defaults trust to untrusted and carries no LAN consent', () => {
    const input = jsonClone(workspaceV0) as unknown as Record<string, unknown>;
    const snapshot = JSON.stringify(input);

    const upgraded = okValue(parseWorkspaceDocument(input));
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(upgraded.schemaVersion).toBe(2);
    expect(upgraded.projects).toHaveLength(1);
    expect(upgraded.projects[0]?.name).toBe('My chats');
    expect(upgraded.defaultProjectId).toBe(upgraded.projects[0]?.id);
    expect(upgraded.lastActiveProjectId).toBe(upgraded.projects[0]?.id);
    expect(upgraded.trust).toBe('untrusted');
    expect(upgraded.memoryScope).toBe('off');
    expect(upgraded.sessionIndex).toEqual([]);
    expect(upgraded.policy).toEqual({
      allowGlobalMemory: false,
      tools: null,
      preprocessing: null,
    });
    expect('allowLanHttp' in upgraded).toBe(false);
    expect('defaults' in upgraded).toBe(false);
  });

  it('upgrades shipped v1 workspace documents once with My chats membership', () => {
    const input = jsonClone(workspaceV1) as unknown as Record<string, unknown>;
    const snapshot = JSON.stringify(input);
    const generated = '77777777-7777-4777-8777-777777777777';
    const upgraded = okValue(parseWorkspaceDocument(input, { generateProjectId: () => generated }));
    expect(JSON.stringify(input)).toBe(snapshot);
    expect(upgraded.schemaVersion).toBe(2);
    expect(upgraded.projects).toEqual([
      {
        id: generated,
        name: 'My chats',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ]);
    expect(upgraded.defaultProjectId).toBe(generated);
    expect(upgraded.lastActiveProjectId).toBe(generated);
    expect(upgraded.sessionIndex).toEqual([
      {
        id: 's-1',
        title: 'Hello',
        updatedAt: '2026-12-10T00:00:00.000Z',
        archived: false,
        projectId: generated,
      },
    ]);
    expect(upgraded.name).toBe('Portable Workspace');
    expect(upgraded.source).toEqual({ kind: 'manual', location: 'notes' });
    expect(upgraded.instructions).toEqual({ agentsMd: null, notes: 'fixture' });
    expect(upgraded.trust).toBe('untrusted');
    // Default (no injected generator) migration is deterministic and idempotent.
    const first = okValue(parseWorkspaceDocument(jsonClone(workspaceV1)));
    const second = okValue(parseWorkspaceDocument(jsonClone(workspaceV1)));
    expect(second.defaultProjectId).toBe(first.defaultProjectId);
    expect(second.projects).toHaveLength(1);
  });

  it('preserves an explicit v0 trust value but still grants nothing', () => {
    const legacy = { ...jsonClone(workspaceV0), trust: 'trusted' };
    const upgraded = okValue(parseWorkspaceDocument(legacy));
    expect(upgraded.trust).toBe('trusted');
    expect(upgraded.policy.allowGlobalMemory).toBe(false);
    expect(upgraded.policy.tools).toBeNull();
  });

  it('refuses v0 on documents without a v0 upgrade contract', () => {
    expect(
      errorOf(parseConfigCatalogDocument({ schemaVersion: 0, providers: [], models: [] })),
    ).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'older-version',
    });
    expect(errorOf(parseConfigLayerDocument({ schemaVersion: 0 }))).toMatchObject({
      code: 'UnsupportedSchemaVersion',
      detail: 'older-version',
    });
  });
});

describe('provider credential and authority policy', () => {
  it('accepts schema-declared branded SecretRef slots', () => {
    const provider = okValue(
      parseProviderDocument(
        providerWith({
          headers: { authorization: SECRET, 'x-api-key': SECRET },
          options: { apikey: SECRET, api_key: SECRET, apiKey: SECRET },
          credentials: { apiKey: SECRET, api_key: SECRET },
        }),
      ),
    );
    expect(provider.headers?.['authorization']).toBe(SECRET);
    expect(provider.headers?.['x-api-key']).toBe(SECRET);
    expect(provider.options?.['apikey']).toBe(SECRET);
    expect(provider.options?.['api_key']).toBe(SECRET);
    expect(provider.credentials?.apiKey).toBe(SECRET);
    expect(provider.credentials?.api_key).toBe(SECRET);
  });

  it('refuses an ordinary string in a branded credential slot', () => {
    const error = errorOf(
      parseProviderDocument(providerWith({ credentials: { apiKey: 'literal-not-a-ref' } })),
    );
    expect(error.code).toBe('InvalidDocument');
    expect(error.path).toEqual(['credentials', 'apiKey']);
  });

  it('refuses ref smuggling at undeclared non-credential header/option keys', () => {
    for (const overrides of [{ headers: { 'x-custom': SECRET } }, { options: { note: SECRET } }]) {
      const error = errorOf(parseProviderDocument(providerWith(overrides)));
      expect(error.code).toBe('ProviderCredentialInvalid');
      expect(error.cause?.code).toBe('UndeclaredReferenceSlot');
      expect(error.path).toEqual([Object.keys(overrides)[0] ?? '', '*']);
      expect(formatContractError(error)).not.toContain(SECRET);
    }
    expect(
      okValue(parseProviderDocument(providerWith({ headers: { 'x-custom': 'plain' } }))).headers?.[
        'x-custom'
      ],
    ).toBe('plain');
  });

  it('refuses a literal declared option even with a valid header sibling', () => {
    const error = errorOf(
      parseProviderDocument(
        providerWith({
          headers: { authorization: SECRET },
          options: { apiKey: 'literal-not-a-ref' },
        }),
      ),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.cause?.code).toBe('LiteralCredential');
    expect(error.path).toEqual(['options', 'apikey']);
  });

  it('refuses a literal credential in a declared slot', () => {
    const error = errorOf(
      parseProviderDocument(providerWith({ headers: { authorization: 'sk-fake-not-a-real-key' } })),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.path).toEqual(['headers', 'authorization']);
    expect(error.cause?.code).toBe('LiteralCredential');
    expect(formatContractError(error)).not.toContain('sk-fake-not-a-real-key');
  });

  it('refuses a literal in the declared options.api_key slot', () => {
    const error = errorOf(
      parseProviderDocument(providerWith({ options: { api_key: 'literal-not-a-ref' } })),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.cause?.code).toBe('LiteralCredential');
    expect(error.path).toEqual(['options', 'api_key']);
    expect(formatContractError(error)).not.toContain('literal-not-a-ref');
  });

  it('refuses a SecretRef lookalike in an undeclared slot and never lets a sibling exempt it', () => {
    const undeclared = errorOf(parseProviderDocument(providerWith({ options: { token: SECRET } })));
    expect(undeclared.cause?.code).toBe('UndeclaredReferenceSlot');
    expect(undeclared.path).toEqual(['options', 'token']);

    const sibling = errorOf(
      parseProviderDocument(
        providerWith({
          headers: { authorization: SECRET, 'x-api-key': 'literal-not-a-ref' },
        }),
      ),
    );
    expect(sibling.cause?.code).toBe('LiteralCredential');
    expect(sibling.path).toEqual(['headers', 'x-api-key']);
  });

  it('does not treat token counts or memory prose as credential structures', () => {
    const provider = okValue(
      parseProviderDocument(
        providerWith({ options: { maxTokens: 4096, totalTokens: 10, inputTokens: 8 } }),
      ),
    );
    expect(provider.options).toEqual({ maxTokens: 4096, totalTokens: 10, inputTokens: 8 });

    const memory = okValue(
      parseMemoryDocument({
        ...memoryValid,
        title: 'Token budget',
        body: 'usage.totalTokens: 1200. The word token appears only as prose.',
      }),
    );
    expect(memory.body).toContain('totalTokens: 1200');
  });

  it('refuses userinfo in a bare provider at /baseUrl', () => {
    expect(
      errorOf(parseProviderDocument(providerWith({ baseUrl: 'https://@example.com' }))),
    ).toMatchObject({
      code: 'ProviderUrlUserinfo',
      path: ['baseUrl'],
    });
  });
});

describe('catalog selection and consent rules', () => {
  it('validates every provider, selected or not, in both orders', () => {
    const [good] = catalogValid.providers;
    if (good === undefined) {
      throw new Error('fixture missing provider');
    }
    const bad = { ...good, id: 'bad', baseUrl: 'https://@example.com' };
    const models: readonly unknown[] = [];

    const first = errorOf(
      parseConfigCatalogDocument({ schemaVersion: 1, providers: [good, bad], models }),
    );
    expect(first.code).toBe('ProviderUrlUserinfo');
    expect(first.path).toEqual(['providers', 1, 'baseUrl']);

    const second = errorOf(
      parseConfigCatalogDocument({ schemaVersion: 1, providers: [bad, good], models }),
    );
    expect(second.code).toBe('ProviderUrlUserinfo');
    expect(second.path).toEqual(['providers', 0, 'baseUrl']);
    expect(formatContractError(second)).not.toContain('example.com');
  });

  it('refuses a literal credential in an unselected provider', () => {
    const [good] = catalogValid.providers;
    if (good === undefined) {
      throw new Error('fixture missing provider');
    }
    const bad = {
      ...good,
      id: 'bad',
      headers: { authorization: 'sk-fake-not-a-real-key' },
    };
    const error = errorOf(
      parseConfigCatalogDocument({
        schemaVersion: 1,
        providers: [good, bad],
        models: [],
      }),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.path).toEqual(['providers', 1, 'headers', 'authorization']);
  });

  it('refuses a literal declared option in a catalog provider before selection', () => {
    const [good] = catalogValid.providers;
    if (good === undefined) {
      throw new Error('fixture missing provider');
    }
    const bad = { ...good, id: 'bad', options: { api_key: 'literal-not-a-ref' } };
    const error = errorOf(
      parseConfigCatalogDocument({
        schemaVersion: 1,
        providers: [good, bad],
        models: [],
      }),
    );
    expect(error.code).toBe('ProviderCredentialInvalid');
    expect(error.cause?.code).toBe('LiteralCredential');
    expect(error.path).toEqual(['providers', 1, 'options', 'api_key']);
  });

  it('keeps opposite LAN flags on distinct providers', () => {
    const [first, second] = catalogValid.providers;
    if (first === undefined || second === undefined) {
      throw new Error('fixture missing providers');
    }
    const catalog = okValue(
      parseConfigCatalogDocument({
        schemaVersion: 1,
        providers: [
          { ...first, allowLanHttp: true },
          { ...second, allowLanHttp: false },
        ],
        models: [],
      }),
    );
    expect(catalog.providers[0]?.allowLanHttp).toBe(true);
    expect(catalog.providers[1]?.allowLanHttp).toBe(false);
  });

  it('reports duplicate provider IDs in both orders without a URL or winner', () => {
    const providers = catalogDuplicateProvider.providers;
    const [first, second] = providers;
    if (first === undefined || second === undefined) {
      throw new Error('fixture missing providers');
    }
    for (const order of [
      [first, second],
      [second, first],
    ]) {
      const error = errorOf(
        parseConfigCatalogDocument({ schemaVersion: 1, providers: order, models: [] }),
      );
      expect(error.code).toBe('DuplicateProviderId');
      expect(error.path).toEqual(['providers', 1, 'id']);
      const formatted = formatContractError(error);
      expect(formatted).not.toContain('192.168');
      expect(formatted).not.toContain('local-openai');
      expect(formatted).not.toContain('allowLanHttp');
    }
  });
});
