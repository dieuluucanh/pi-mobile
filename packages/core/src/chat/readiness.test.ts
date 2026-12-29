import { describe, expect, it, vi } from 'vitest';

import type {
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  WorkspaceDocument,
} from '../contracts/index.js';
import * as coreApi from '../index.js';
import {
  chatReadinessNoticeKey,
  resolveChatReadiness,
  resolveChatTarget,
  type ChatSecretProbe,
} from './readiness.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000001';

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

function catalog(
  providers: ProviderDocument[],
  modelIds: [string, ...string[]] = ['model-a'],
): ConfigCatalog {
  return {
    schemaVersion: 1,
    providers,
    models: modelIds.map((id): ModelDocument => ({
      id,
      provider: providers[0]?.id ?? 'provider-a',
      name: id,
      input: ['text'],
      contextWindow: 8192,
      maxOutputTokens: 1024,
      source: 'user',
    })),
  };
}

function catalogWithModel(
  providerList: ProviderDocument[],
  entries: readonly { provider: string; id: string }[],
): ConfigCatalog {
  return {
    schemaVersion: 1,
    providers: providerList,
    models: entries.map((entry): ModelDocument => ({
      id: entry.id,
      provider: entry.provider,
      name: entry.id,
      input: ['text'],
      contextWindow: 8192,
      maxOutputTokens: 1024,
      source: 'user',
    })),
  };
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

const available: ChatSecretProbe = () => ({ available: true });

describe('resolveChatReadiness', () => {
  it('is exported from the core entry point', () => {
    expect(typeof coreApi.resolveChatReadiness).toBe('function');
    expect(typeof coreApi.chatReadinessNoticeKey).toBe('function');
  });

  it('reports ready with the workspace pair and workspace provenance', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-b' },
      }),
      catalog: catalog([provider()], ['model-a', 'model-b']),
      secrets: available,
    });
    expect(readiness.state).toBe('ready');
    if (readiness.state === 'ready') {
      expect(readiness.target.provider.id).toBe('provider-a');
      expect(readiness.target.model.id).toBe('model-b');
      expect(readiness.target.origin).toBe('https://api.openai.com');
      expect(readiness.selection).toBe('workspace');
    }
  });

  it('labels the first-pair default as a PROPOSAL, never a selection', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace(),
      catalog: catalog([provider()], ['model-a']),
      secrets: available,
    });
    expect(readiness.state).toBe('ready');
    if (readiness.state === 'ready') {
      expect(readiness.selection).toBe('proposed-default');
      expect(readiness.target.model.id).toBe('model-a');
    }
  });

  it('honours a session-level choice as its own provenance', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-a' },
      }),
      catalog: catalogWithModel(
        [provider()],
        [
          { provider: 'provider-a', id: 'model-a' },
          { provider: 'provider-a', id: 'model-b' },
        ],
      ),
      sessionChoice: { provider: 'provider-a', model: 'model-b' },
      secrets: available,
    });
    expect(readiness.state).toBe('ready');
    if (readiness.state === 'ready') {
      expect(readiness.target.model.id).toBe('model-b');
      expect(readiness.selection).toBe('session');
    }
  });

  it('reports needs-provider for an empty catalog and for providers without models', () => {
    const none = resolveChatReadiness({ workspace: workspace(), catalog: catalog([]) });
    expect(none).toEqual({
      state: 'needs-provider',
      reason: 'no-provider',
      action: 'choose-provider',
      target: null,
    });

    const noModels = resolveChatReadiness({
      workspace: workspace(),
      catalog: { schemaVersion: 1, providers: [provider()], models: [] },
    });
    expect(noModels).toEqual({
      state: 'needs-provider',
      reason: 'no-model',
      action: 'choose-provider',
      target: null,
    });
  });

  it('reconnects on a deleted model and never falls back to another pair', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-gone' },
      }),
      catalog: catalog([provider()], ['model-a']),
      secrets: available,
    });
    expect(readiness).toEqual({
      state: 'reconnect',
      reason: 'model-deleted',
      action: 'reconnect',
      providerId: 'provider-a',
      target: null,
    });
  });

  it('reconnects on a deleted provider instead of choosing another one', () => {
    const other = provider({ id: 'provider-b', baseUrl: 'https://other.example.org/v1' });
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-a' },
      }),
      catalog: catalogWithModel([other], [{ provider: 'provider-b', id: 'model-b' }]),
      secrets: available,
    });
    // The valid provider-b pair exists but must NEVER be substituted here.
    expect(readiness).toEqual({
      state: 'reconnect',
      reason: 'provider-deleted',
      action: 'reconnect',
      providerId: 'provider-a',
      target: null,
    });
  });

  it('reconnects when the credential slot is gone, echoing no secret material', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-a' },
      }),
      catalog: catalog([provider()], ['model-a']),
      secrets: () => ({ available: false, reason: 'credential-unavailable' }),
    });
    expect(readiness).toEqual({
      state: 'reconnect',
      reason: 'credential-unavailable',
      action: 'reconnect',
      providerId: 'provider-a',
      target: null,
    });
    expect(JSON.stringify(readiness)).not.toContain('sref_');
  });

  it('reconnects on an expired vault session ref', () => {
    const readiness = resolveChatReadiness({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-a' },
      }),
      catalog: catalog([provider()], ['model-a']),
      secrets: () => ({ available: false, reason: 'session-ref-expired' }),
    });
    expect(readiness).toEqual({
      state: 'reconnect',
      reason: 'session-ref-expired',
      action: 'reconnect',
      providerId: 'provider-a',
      target: null,
    });
  });

  it('blocks a policy-denied endpoint and keeps LAN consent distinct', () => {
    // Public HTTPS-style host with plaintext HTTP: denied even with
    // consent -> endpoint-denied, and consent cannot flip it.
    const denied = resolveChatReadiness({
      workspace: workspace(),
      catalog: catalog([provider({ baseUrl: 'http://public.example.org/v1' })]),
      secrets: available,
    });
    expect(denied).toEqual({
      state: 'blocked',
      reason: 'endpoint-denied',
      action: 'review-destination',
      target: null,
    });

    // Private HTTP without this record's own consent -> lan-consent-required.
    const consent = resolveChatReadiness({
      workspace: workspace(),
      catalog: catalog([provider({ baseUrl: 'http://192.168.1.10:1234/v1' })]),
      secrets: available,
    });
    expect(consent).toEqual({
      state: 'blocked',
      reason: 'lan-consent-required',
      action: 'grant-lan-consent',
      target: null,
    });

    // With consent the same endpoint is ready.
    const ready = resolveChatReadiness({
      workspace: workspace(),
      catalog: catalog([provider({ baseUrl: 'http://192.168.1.10:1234/v1', allowLanHttp: true })]),
      secrets: available,
    });
    expect(ready.state).toBe('ready');
  });

  it('performs zero network I/O: no fetch, no clock', () => {
    const fetchSpy = vi.fn(() => Promise.reject(new Error('no network in tests')));
    vi.stubGlobal('fetch', fetchSpy);
    try {
      resolveChatReadiness({
        workspace: workspace({
          provider: 'provider-a',
          model: { provider: 'provider-a', model: 'model-a' },
        }),
        catalog: catalog([provider()], ['model-a']),
        secrets: () => ({ available: false, reason: 'credential-unavailable' }),
      });
      resolveChatReadiness({ workspace: workspace(), catalog: catalog([]) });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('resolveChatTarget compatibility mapping', () => {
  it('maps reconnect to config-invalid and blocked to endpoint-denied', () => {
    const reconnect = resolveChatTarget({
      workspace: workspace({
        provider: 'provider-a',
        model: { provider: 'provider-a', model: 'model-gone' },
      }),
      catalog: catalog([provider()], ['model-a']),
    });
    expect(reconnect).toEqual({ ok: false, reason: 'config-invalid' });

    const blocked = resolveChatTarget({
      workspace: workspace(),
      catalog: catalog([provider({ baseUrl: 'http://192.168.1.10:1234/v1' })]),
    });
    expect(blocked).toEqual({ ok: false, reason: 'endpoint-denied' });

    const needs = resolveChatTarget({ workspace: workspace(), catalog: catalog([]) });
    expect(needs).toEqual({ ok: false, reason: 'no-provider' });
  });
});

describe('chatReadinessNoticeKey', () => {
  it('names the specific user action per state', () => {
    expect(
      chatReadinessNoticeKey({
        state: 'needs-provider',
        reason: 'no-provider',
        action: 'choose-provider',
        target: null,
      }),
    ).toBe('chat.noProviderNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'needs-provider',
        reason: 'no-model',
        action: 'choose-provider',
        target: null,
      }),
    ).toBe('chat.noModelNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'reconnect',
        reason: 'model-deleted',
        action: 'reconnect',
        providerId: 'provider-a',
        target: null,
      }),
    ).toBe('chat.reconnectNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'reconnect',
        reason: 'credential-unavailable',
        action: 'reconnect',
        providerId: 'provider-a',
        target: null,
      }),
    ).toBe('chat.disconnectedNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'reconnect',
        reason: 'credential-pending',
        action: 'reconnect',
        providerId: 'provider-a',
        target: null,
      }),
    ).toBe('chat.credentialPendingNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'reconnect',
        reason: 'credential-failed',
        action: 'reconnect',
        providerId: 'provider-a',
        target: null,
      }),
    ).toBe('chat.credentialFailedNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'blocked',
        reason: 'lan-consent-required',
        action: 'grant-lan-consent',
        target: null,
      }),
    ).toBe('chat.lanConsentNotice');
    expect(
      chatReadinessNoticeKey({
        state: 'blocked',
        reason: 'endpoint-denied',
        action: 'review-destination',
        target: null,
      }),
    ).toBe('chat.destinationBlockedNotice');
  });
});
