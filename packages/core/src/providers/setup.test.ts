import { describe, expect, it, vi } from 'vitest';

import type {
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  WorkspaceDocument,
} from '../contracts/index.js';
import { resolveChatReadiness } from '../chat/readiness.js';
import { joinAnthropicMessagesUrl } from '../transport/protocols/anthropic-messages.js';
import { joinOpenAiCompletionsUrl } from '../transport/protocols/openai-completions.js';
import { joinOpenAiResponsesUrl } from '../transport/protocols/openai-responses.js';
import {
  PROVIDER_SETUP_OPTIONS,
  PROVIDER_SETUP_STEPS,
  buildProviderSetup,
  buildProviderSetupDisclosure,
  buildSetupModel,
  createProviderCredentialStatusStore,
  credentialStateForStatus,
  destinationKeyLabel,
  generateProviderId,
  isCredentialFailureError,
  matchedSetupOption,
  providerOptionKindKey,
  providerRouteMessageKey,
  providerRouteStatusLabelKey,
  providerSetupOption,
  resolveDestinationChange,
  validateProviderSetupEndpoint,
} from './setup.js';
import { providerLocationKey } from './rules.js';
import type { ChatCredentialState } from '../chat/readiness.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000000';
const PROJECT_ID = '00000000-0000-4000-8000-000000000001';

function workspace(overrides: Partial<WorkspaceDocument> = {}): WorkspaceDocument {
  return {
    schemaVersion: 2,
    workspace_id: WORKSPACE_ID,
    name: 'Workspace',
    icon: null,
    source: null,
    instructions: { agentsMd: null, notes: null },
    memoryScope: 'off',
    projects: [
      {
        id: PROJECT_ID,
        name: 'My chats',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ],
    defaultProjectId: PROJECT_ID,
    lastActiveProjectId: PROJECT_ID,
    sessionIndex: [],
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
    ...overrides,
  };
}

describe('reviewed provider setup options', () => {
  it('lists paid presets, Custom OpenAI-compatible and the advanced option at the same level with nothing preselected', () => {
    expect(PROVIDER_SETUP_OPTIONS.map((option) => option.kind)).toEqual([
      'paid',
      'paid',
      'custom',
      'advanced',
    ]);
    expect(PROVIDER_SETUP_OPTIONS.every((option) => option.version === 1)).toBe(true);
    expect(providerSetupOption(null)).toBeNull();
    expect(validateProviderSetupEndpoint({ optionId: null, baseUrl: '' })).toEqual({
      ok: false,
      errorKey: 'providers.chooseRequired',
    });
    expect(PROVIDER_SETUP_STEPS.map((step) => step.id)).toEqual([
      'choose',
      'endpoint',
      'key',
      'model',
      'connect',
    ]);
  });

  it('marks paid routes owner-approved but live-unverified while custom routes keep their own conditions', () => {
    const openai = providerSetupOption('openai');
    const anthropic = providerSetupOption('anthropic');
    const custom = providerSetupOption('custom-openai-compatible');
    const advanced = providerSetupOption('advanced-anthropic-compatible');
    expect(openai).not.toBeNull();
    expect(anthropic).not.toBeNull();
    expect(custom).not.toBeNull();
    expect(advanced).not.toBeNull();
    if (openai === null || anthropic === null || custom === null || advanced === null) {
      return;
    }
    expect(openai.supportedClients).toEqual({
      web: 'approved-unverified',
      native: 'approved-unverified',
    });
    expect(anthropic.supportedClients).toEqual({
      web: 'approved-unverified',
      native: 'approved-unverified',
    });
    expect(providerRouteMessageKey(openai, 'web')).toBe('providers.routeApprovedWeb');
    expect(providerRouteMessageKey(openai, 'native')).toBe('providers.routeApprovedNative');
    expect(providerRouteMessageKey(anthropic, 'web')).toBe('providers.routeApprovedWeb');
    expect(providerRouteMessageKey(anthropic, 'native')).toBe('providers.routeApprovedNative');
    expect(providerRouteMessageKey(custom, 'web')).toBe('providers.routeCustomWeb');
    expect(providerRouteMessageKey(advanced, 'native')).toBe('providers.routeCustomNative');
    expect(providerRouteStatusLabelKey(openai)).toBe('providers.clientsOwnerApprovedUnverified');
    expect(providerRouteStatusLabelKey(custom)).toBe('providers.presetSupportedClients');
    expect(custom.documentedLimits).toEqual({ contextWindow: null, maxOutputTokens: null });
    expect(providerOptionKindKey(custom)).toBe('providers.presetKindCustom');
    expect(providerOptionKindKey(advanced)).toBe('providers.presetKindAdvanced');
  });

  it('matches a stored provider only when its canonical endpoint and protocol match a paid preset', () => {
    expect(
      matchedSetupOption({
        baseUrl: 'HTTPS://API.OPENAI.COM:443/v1/',
        api: 'openai-responses',
      })?.optionId,
    ).toBe('openai');
    expect(
      matchedSetupOption({
        baseUrl: 'https://api.openai.com/v2',
        api: 'openai-responses',
      }),
    ).toBeNull();
  });
});

describe('shared provider setup validation', () => {
  it('preserves a custom base-path prefix and generates a local provider id', () => {
    const endpoint = validateProviderSetupEndpoint({
      optionId: 'custom-openai-compatible',
      baseUrl: 'HTTPS://HOME.FAMILY.DEV:443/team/v1/',
    });
    expect(endpoint.ok).toBe(true);
    if (!endpoint.ok) {
      return;
    }
    expect(endpoint.endpoint).toBe('https://home.family.dev/team/v1');
    expect(endpoint.origin).toBe('https://home.family.dev');
    expect(endpoint.endpointChangedFromPreset).toBe(false);

    const built = buildProviderSetup({
      optionId: 'custom-openai-compatible',
      baseUrl: 'https://home.family.dev/team/v1/',
      existingProviderIds: ['custom-openai'],
    });
    expect(built.ok).toBe(true);
    if (!built.ok) {
      return;
    }
    expect(built.provider.id).toBe('custom-openai-2');
    expect(built.provider.baseUrl).toBe('https://home.family.dev/team/v1');
    expect(built.provider.api).toBe('openai-completions');
  });

  it('never duplicates protocol path segments for custom prefixes', () => {
    expect(joinOpenAiCompletionsUrl('https://home.family.dev/team/v1')).toBe(
      'https://home.family.dev/team/v1/chat/completions',
    );
    expect(joinOpenAiCompletionsUrl('https://home.family.dev/team/v1/chat/completions')).toBe(
      'https://home.family.dev/team/v1/chat/completions',
    );
    expect(joinOpenAiResponsesUrl('https://home.family.dev/team/v1')).toBe(
      'https://home.family.dev/team/v1/responses',
    );
    expect(joinAnthropicMessagesUrl('https://home.family.dev/team/v1')).toBe(
      'https://home.family.dev/team/v1/messages',
    );
  });

  it('validates reviewed presets, protocol overrides, LAN refusal and userinfo refusal', () => {
    const openai = buildProviderSetup({
      optionId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      existingProviderIds: [],
    });
    expect(openai.ok).toBe(true);
    if (openai.ok) {
      expect(openai.provider.id).toBe('openai');
      expect(openai.provider.api).toBe('openai-responses');
    }

    const anthropic = buildProviderSetup({
      optionId: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
    });
    expect(anthropic.ok).toBe(true);
    if (anthropic.ok) {
      expect(anthropic.provider.headers?.['anthropic-version']).toBe('2023-06-01');
      expect(anthropic.provider.headers?.['anthropic-dangerous-direct-browser-access']).toBe(
        'true',
      );
    }

    const advanced = buildProviderSetup({
      optionId: 'advanced-anthropic-compatible',
      baseUrl: 'https://anthropic.home.family.dev/v1',
    });
    expect(advanced.ok).toBe(true);
    if (advanced.ok) {
      expect(advanced.provider.api).toBe('anthropic-messages');
      expect(
        advanced.provider.headers?.['anthropic-dangerous-direct-browser-access'],
      ).toBeUndefined();
    }

    expect(
      validateProviderSetupEndpoint({
        optionId: 'custom-openai-compatible',
        baseUrl: 'http://192.168.1.10:1234/v1',
      }),
    ).toEqual({ ok: false, errorKey: 'providers.endpointDenied' });
    expect(
      validateProviderSetupEndpoint({
        optionId: 'custom-openai-compatible',
        baseUrl: 'http://192.168.1.10:1234/v1',
        allowLanHttp: true,
      }),
    ).toMatchObject({ ok: true, endpoint: 'http://192.168.1.10:1234/v1' });

    expect(
      validateProviderSetupEndpoint({
        optionId: 'custom-openai-compatible',
        baseUrl: 'https://user:secret@home.family.dev/v1',
      }),
    ).toEqual({ ok: false, errorKey: 'providers.endpointInvalid' });

    expect(generateProviderId(providerSetupOption('openai')!, ['openai', 'openai-2'])).toBe(
      'openai-3',
    );
  });

  it('builds setup models without requiring token budgets or an internal id', () => {
    const model = buildSetupModel('custom-openai', {
      modelId: 'family-model',
      name: 'Family',
      protocol: 'openai-completions',
      endpoint: 'https://home.family.dev/v1',
    });
    expect(model.ok).toBe(true);
    if (!model.ok) {
      return;
    }
    expect(model.model.id).toBe('family-model');
    expect(model.model.wireId).toBe('family-model');
    expect(model.model.name).toBe('Family');
    expect(model.model.contextWindow).toBe(8192);
    expect(model.model.maxOutputTokens).toBe(1024);
    expect(model.model.source).toBe('declared');
    expect(
      model.model.capabilityEvidence?.find((e) => e.capability === 'contextWindow'),
    ).toMatchObject({
      source: 'unknown',
      protocol: 'openai-completions',
      endpoint: 'https://home.family.dev/v1',
      model: 'family-model',
      version: 1,
    });

    // A vendor/model wire id maps to a safe internal id while preserving the exact wire id.
    const slashed = buildSetupModel('custom-openai', { modelId: 'vendor/model' });
    expect(slashed.ok).toBe(true);
    if (slashed.ok) {
      expect(slashed.model.id).not.toContain('/');
      expect(slashed.model.id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
      expect(slashed.model.wireId).toBe('vendor/model');
    }
    const collision = buildSetupModel('custom-openai', {
      modelId: 'vendor-model',
      existingIds: slashed.ok ? [slashed.model.id] : [],
    });
    expect(collision.ok).toBe(true);
    if (collision.ok) {
      expect(collision.model.id).not.toBe(slashed.ok ? slashed.model.id : '');
      expect(collision.model.wireId).toBe('vendor-model');
    }
    expect(buildSetupModel('custom-openai', { modelId: 'bad id' })).toEqual({
      ok: false,
      errorKey: 'providers.idInvalid',
    });
    expect(buildSetupModel('custom-openai', { modelId: 'm', contextWindow: 0 })).toEqual({
      ok: false,
      errorKey: 'providers.numberInvalid',
    });
  });

  it('shows base URL, canonical destination, masked key, lifetime, test cost and next action before key entry', () => {
    const initial = buildProviderSetupDisclosure({
      optionId: null,
      baseUrl: '',
      secretMode: 'session',
      hasEndpoint: false,
      hasKey: false,
      hasModel: false,
    });
    expect(initial.nextActionKey).toBe('providers.nextActionChoose');
    expect(initial.destination).toBeNull();
    expect(initial.maskedKeyKey).toBe('providers.secretPlaceholder');

    const endpoint = buildProviderSetupDisclosure({
      optionId: 'custom-openai-compatible',
      baseUrl: 'https://home.family.dev/team/v1/',
      secretMode: 'session',
      hasEndpoint: true,
      hasKey: false,
      hasModel: false,
    });
    expect(endpoint.baseUrl).toBe('https://home.family.dev/team/v1/');
    expect(endpoint.destination).toBe('https://home.family.dev/team/v1');
    expect(endpoint.destinationKey).not.toBeNull();
    expect(endpoint.keyLifetimeKey).toBe('providers.secretSessionOnly');
    expect(endpoint.testCostKey).toBe('providers.disclosureTestCostValue');
    expect(endpoint.nextActionKey).toBe('providers.nextActionEnterKey');
    expect(endpoint.routeKey).toBe('providers.routeCustomWeb');

    const modelStep = buildProviderSetupDisclosure({
      optionId: 'custom-openai-compatible',
      baseUrl: 'https://home.family.dev/team/v1',
      secretMode: 'encrypted',
      hasEndpoint: true,
      hasKey: true,
      hasModel: false,
    });
    expect(modelStep.nextActionKey).toBe('providers.nextActionSelectModel');
    expect(modelStep.keyLifetimeKey).toBe('providers.secretSaveEncrypted');
    const ready = buildProviderSetupDisclosure({
      optionId: 'custom-openai-compatible',
      baseUrl: 'https://home.family.dev/team/v1',
      secretMode: 'encrypted',
      hasEndpoint: true,
      hasKey: true,
      hasModel: true,
    });
    expect(ready.nextActionKey).toBe('providers.nextActionConnect');

    const paid = buildProviderSetupDisclosure({
      optionId: 'openai',
      baseUrl: 'https://api.openai.com/v1',
      secretMode: 'session',
      hasEndpoint: true,
      hasKey: false,
      hasModel: false,
    });
    expect(paid.routeKey).toBe('providers.routeApprovedWeb');
    expect(paid.endpointChangedFromPreset).toBe(false);
    const paidNative = buildProviderSetupDisclosure({
      optionId: 'anthropic',
      baseUrl: 'https://api.anthropic.com/v1',
      secretMode: 'session',
      hasEndpoint: true,
      hasKey: false,
      hasModel: false,
      platform: 'native',
    });
    expect(paidNative.routeKey).toBe('providers.routeApprovedNative');

    const editedPaid = buildProviderSetupDisclosure({
      optionId: 'openai',
      baseUrl: 'https://api.openai.com/v2',
      secretMode: 'session',
      hasEndpoint: true,
      hasKey: false,
      hasModel: false,
    });
    expect(editedPaid.endpointChangedFromPreset).toBe(true);
  });
});

describe('destination-change confirmation', () => {
  function provider(overrides: Partial<ProviderDocument> = {}): ProviderDocument {
    return {
      id: 'provider-a',
      name: 'Provider A',
      baseUrl: 'https://home.family.dev/v1',
      api: 'openai-completions',
      allowLanHttp: false,
      ...overrides,
    };
  }

  it('requires confirmation only when the canonical destination changes with transferable context', () => {
    const first = provider();
    const sameSpelling = provider({ baseUrl: 'HTTPS://HOME.FAMILY.DEV:443/v1/' });
    const changedPath = provider({ baseUrl: 'https://home.family.dev/v2' });
    const changedHost = provider({ baseUrl: 'https://paid.family.dev/v1' });
    const firstKey = providerLocationKey(first);
    expect(firstKey.ok).toBe(true);
    if (!firstKey.ok) {
      return;
    }

    const same = resolveDestinationChange({
      previousLocationKey: firstKey.value,
      nextProvider: sameSpelling,
      context: { history: true, files: false, memory: false },
    });
    expect(same.required).toBe(false);

    for (const changed of [changedPath, changedHost]) {
      const decision = resolveDestinationChange({
        previousLocationKey: firstKey.value,
        nextProvider: changed,
        context: { history: true, files: false, memory: true },
      });
      expect(decision.required).toBe(true);
      expect(decision.history).toBe(true);
      expect(decision.memory).toBe(true);
      expect(decision.previousLabel).toContain('https://home.family.dev/v1');
      expect(decision.nextLabel).toContain(changed.baseUrl);
      expect(destinationKeyLabel(decision.next)).toBe(decision.nextLabel);
    }

    const noHistory = resolveDestinationChange({
      previousLocationKey: firstKey.value,
      nextProvider: changedHost,
      context: { history: false, files: false, memory: false },
    });
    expect(noHistory.required).toBe(false);
    expect(
      resolveDestinationChange({
        previousLocationKey: null,
        nextProvider: changedHost,
        context: { history: true, files: false, memory: false },
      }).required,
    ).toBe(false);
  });

  it('keeps equal model names and credential failure status isolated per destination', () => {
    const home = provider();
    const paid = provider({
      id: 'paid',
      baseUrl: 'https://paid.family.dev/v1',
    });
    const model = (providerId: string): ModelDocument => ({
      id: 'family-model',
      provider: providerId,
      name: 'Family model',
      input: ['text'],
      contextWindow: 8192,
      maxOutputTokens: 1024,
      source: 'declared',
    });
    const catalog: ConfigCatalog = {
      schemaVersion: 2,
      providers: [home, paid],
      models: [model(home.id), model(paid.id)],
    };
    const homeStatusKey = providerLocationKey(home);
    const paidStatusKey = providerLocationKey(paid);
    expect(homeStatusKey.ok && paidStatusKey.ok).toBe(true);
    if (!homeStatusKey.ok || !paidStatusKey.ok) {
      return;
    }
    const statuses = createProviderCredentialStatusStore();
    statuses.set(homeStatusKey.value, 'failed');
    statuses.set(paidStatusKey.value, 'verified');
    const probe = (entry: ProviderDocument): ChatCredentialState => {
      const key = providerLocationKey(entry);
      return credentialStateForStatus(true, key.ok ? statuses.get(key.value) : 'unverified');
    };
    const decision = resolveChatReadiness({
      workspace: workspace({
        provider: home.id,
        model: { provider: home.id, model: 'family-model' },
      }),
      catalog,
      secrets: probe,
    });
    expect(decision).toMatchObject({
      state: 'reconnect',
      reason: 'credential-failed',
      providerId: home.id,
    });
    expect(probe(paid)).toEqual({ available: true });
    // A failed home server never resolves to the paid provider.
    expect(JSON.stringify(decision)).not.toContain(paid.id);
  });

  it('maps pending/failed/missing credential states and auth failures honestly', () => {
    expect(credentialStateForStatus(false, 'verified')).toEqual({
      available: false,
      reason: 'credential-unavailable',
    });
    expect(credentialStateForStatus(true, 'pending')).toEqual({
      available: false,
      reason: 'credential-pending',
    });
    expect(credentialStateForStatus(true, 'failed')).toEqual({
      available: false,
      reason: 'credential-failed',
    });
    expect(credentialStateForStatus(true, 'unverified')).toEqual({ available: true });
    expect(isCredentialFailureError({ code: 'MissingSecret' })).toBe(true);
    expect(isCredentialFailureError({ code: 'HttpStatus', status: 401 })).toBe(true);
    expect(isCredentialFailureError({ code: 'HttpStatus', status: 403 })).toBe(true);
    expect(isCredentialFailureError({ code: 'HttpStatus', status: 429 })).toBe(false);
    expect(isCredentialFailureError({ code: 'Network' })).toBe(false);

    const statuses = createProviderCredentialStatusStore();
    const listener = vi.fn();
    const unsubscribe = statuses.subscribe(listener);
    statuses.set('a', 'pending');
    statuses.set('a', 'pending');
    statuses.set('a', 'verified');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(statuses.get('missing')).toBe('unverified');
    unsubscribe();
    statuses.clear();
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
