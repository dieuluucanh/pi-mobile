import { describe, expect, it } from 'vitest';

import {
  formatContractError,
  preflightProviderEndpoint,
  resolveConfig,
  type ContractResult,
  type ResolveConfigInput,
  type ResolvedConfig,
} from '@pi-mobile/core';

import layerConsentInjection from '../../../../fixtures/contracts/config/invalid/consent-injection.json';
import layerUrlInjection from '../../../../fixtures/contracts/config/invalid/url-injection.json';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

interface ProviderInput {
  readonly id: string;
  readonly baseUrl: string;
  readonly allowLanHttp?: boolean;
}

function provider(id: string, baseUrl: string, allowLanHttp?: boolean): ProviderInput {
  return {
    id,
    baseUrl,
    ...(allowLanHttp === undefined ? {} : { allowLanHttp }),
  };
}

function makeCatalog() {
  return {
    schemaVersion: 1,
    providers: [
      // Same URL on purpose: consent belongs to the record, not the URL.
      provider('lan-omitted', 'http://192.168.1.10:1234'),
      provider('lan-false', 'http://192.168.1.10:1234', false),
      provider('lan-consented', 'http://192.168.1.10:1234', true),
      provider('lan-other-omitted', 'http://192.168.1.10:1234'),
      provider('lan-other-consented', 'http://192.168.1.10:1234', true),
      provider('lan-secure', 'https://10.0.0.5', false),
      provider('public-secure', 'https://api.openai.com'),
      provider('public-http-consented', 'http://api.openai.com', true),
      provider('ambiguous-consented', 'http://intranet', true),
      provider('metadata-consented', 'https://169.254.169.254', true),
    ].map((record) => ({ name: record.id, api: 'openai-completions', ...record })),
    models: [
      {
        id: 'm-lan',
        provider: 'lan-omitted',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'declared',
      },
      {
        id: 'm-public',
        provider: 'public-secure',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'declared',
      },
    ],
  };
}

function makeWorkspace(providerId?: string | null) {
  return {
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Endpoint preflight',
    ...(providerId === undefined ? {} : { provider: providerId }),
  };
}

function okValue(result: ContractResult<ResolvedConfig>): ResolvedConfig {
  if (!result.ok) {
    throw new Error(formatContractError(result.error));
  }
  return result.value;
}

function errorOf(result: ContractResult<unknown>) {
  if (result.ok) {
    throw new Error('expected a contract refusal');
  }
  return result.error;
}

function resolved(
  providerId?: string | null,
  extra: Partial<ResolveConfigInput> = {},
): ResolvedConfig {
  return okValue(
    resolveConfig({
      workspace: makeWorkspace(providerId),
      catalog: makeCatalog(),
      ...extra,
    }),
  );
}

function runPreflight(config: ResolvedConfig) {
  const result = preflightProviderEndpoint(config);
  if (!result.ok) {
    throw new Error(formatContractError(result.error));
  }
  return result.value;
}

describe('preflightProviderEndpoint', () => {
  it('treats omitted consent as false and explicit false the same way', () => {
    for (const providerId of ['lan-omitted', 'lan-false']) {
      const { providerId: selected, endpoint } = runPreflight(resolved(providerId));
      expect(selected).toBe(providerId);
      expect(endpoint).toMatchObject({
        kind: 'privateLiteral',
        reason: 'private-address',
        decision: 'deny',
        origin: null,
        lanConsent: 'required',
        warning: 'lan-http',
        requiresPeerVerification: false,
      });
    }
  });

  it('allows LAN HTTP only with the effective record’s own explicit true consent', () => {
    expect(runPreflight(resolved('lan-consented')).endpoint).toEqual({
      kind: 'privateLiteral',
      reason: 'private-address',
      decision: 'allow',
      origin: 'http://192.168.1.10:1234',
      lanConsent: 'granted',
      warning: 'lan-http',
      requiresPeerVerification: false,
    });
  });

  it('never transfers consent between provider records', () => {
    // Both records share the same URL; only the selected record's flag counts.
    expect(runPreflight(resolved('lan-other-omitted')).endpoint.decision).toBe('deny');
    expect(runPreflight(resolved('lan-other-omitted')).endpoint.lanConsent).toBe('required');
    expect(runPreflight(resolved('lan-other-consented')).endpoint.decision).toBe('allow');
    expect(runPreflight(resolved('lan-consented')).endpoint.decision).toBe('allow');
    expect(runPreflight(resolved('lan-omitted')).endpoint.decision).toBe('deny');
  });

  it('switches provider classification with the selected record', () => {
    expect(runPreflight(resolved('lan-omitted')).endpoint.decision).toBe('deny');
    expect(runPreflight(resolved('lan-consented')).endpoint.decision).toBe('allow');
    // HTTPS private is allowed without consent.
    expect(runPreflight(resolved('lan-secure')).endpoint).toMatchObject({
      kind: 'privateLiteral',
      decision: 'allow',
      lanConsent: 'not-applicable',
      warning: null,
    });
    expect(runPreflight(resolved('public-secure')).endpoint).toMatchObject({
      kind: 'public',
      decision: 'allow',
      origin: 'https://api.openai.com',
      requiresPeerVerification: true,
    });
  });

  it('never upgrades a denied kind or applies consent to public/ambiguous HTTP', () => {
    expect(runPreflight(resolved('metadata-consented')).endpoint).toMatchObject({
      kind: 'metadata',
      decision: 'deny',
      origin: null,
    });
    expect(runPreflight(resolved('ambiguous-consented')).endpoint).toMatchObject({
      kind: 'ambiguousName',
      decision: 'deny',
      lanConsent: 'not-applicable',
    });
    expect(runPreflight(resolved('public-http-consented')).endpoint).toMatchObject({
      kind: 'public',
      decision: 'deny',
      lanConsent: 'not-applicable',
      origin: null,
    });
  });

  it('classifies only the effective provider, never a fallback', () => {
    const config = resolved('lan-omitted', {
      workspace: {
        ...makeWorkspace('lan-omitted'),
        model: { provider: 'lan-omitted', model: 'm-lan' },
        fallbackModels: [{ provider: 'public-secure', model: 'm-public' }],
      },
    });
    expect(config.fallbacks).toHaveLength(1);
    const { providerId, endpoint } = runPreflight(config);
    expect(providerId).toBe('lan-omitted');
    expect(endpoint.kind).toBe('privateLiteral');
    expect(endpoint.decision).toBe('deny');
  });

  it('refuses to preflight when no effective provider is selected', () => {
    const config = resolved();
    expect(config.provider).toBeNull();
    const error = errorOf(preflightProviderEndpoint(config));
    expect(error.code).toBe('UnknownProviderId');
    expect(error.path).toEqual(['provider']);
    expect(error.detail).toBe('missing-reference');
  });

  it('refuses every raw layer injection of a URL or LAN consent', () => {
    for (const layer of [layerUrlInjection, layerConsentInjection]) {
      for (const key of ['global', 'useCase', 'session'] as const) {
        const result = resolveConfig({
          workspace: makeWorkspace('lan-omitted'),
          catalog: makeCatalog(),
          [key]: layer,
        });
        expect(errorOf(result).code).toBe('InvalidDocument');
      }
    }

    // Workspace-level injection is refused by the strict v1 workspace schema.
    for (const injected of [
      { ...makeWorkspace('lan-omitted'), baseUrl: 'https://attacker.example' },
      { ...makeWorkspace('lan-omitted'), allowLanHttp: true },
      { ...makeWorkspace('lan-omitted'), defaults: { baseUrl: 'https://attacker.example' } },
    ]) {
      const error = errorOf(resolveConfig({ workspace: injected, catalog: makeCatalog() }));
      expect(error.code).toBe('InvalidDocument');
      const formatted = formatContractError(error);
      expect(formatted).not.toContain('attacker.example');
      expect(formatted).not.toContain('192.168.1.10');
    }
  });

  it('a refused injection cannot change the preflight of the catalog record', () => {
    const result = resolveConfig({
      workspace: makeWorkspace('lan-omitted'),
      catalog: makeCatalog(),
      session: layerConsentInjection,
    });
    expect(result.ok).toBe(false);
    // The underlying catalog record still classifies with omitted consent.
    const baseline = runPreflight(resolved('lan-omitted'));
    expect(baseline.endpoint.lanConsent).toBe('required');
    expect(baseline.endpoint.decision).toBe('deny');
  });
});
