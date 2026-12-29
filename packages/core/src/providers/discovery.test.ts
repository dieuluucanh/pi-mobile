import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import { createTransportError } from '../transport/errors.js';
import {
  capabilityEvidenceSourceFor,
  mapWireIdToInternalId,
  modelWireId,
} from './model-identity.js';
import {
  PROVIDER_LIST_MAX_MODELS,
  listProviderModels,
  mergeModelListCandidates,
  providerListErrorKey,
  providerListErrorKind,
  type ProviderModelListRequest,
  type ProviderModelListResult,
  type ProviderModelListTransportOutcome,
} from './discovery.js';
import { providerCheckKey } from './rules.js';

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

function model(id: string, overrides: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id,
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...overrides,
  };
}

function signal(aborted = false): AbortSignal {
  return {
    aborted,
    reason: undefined,
    addEventListener() {},
    removeEventListener() {},
  };
}

function transportReturning(outcome: ProviderModelListTransportOutcome): {
  readonly requests: ProviderModelListRequest[];
  readonly transport: {
    listModels(request: ProviderModelListRequest): Promise<ProviderModelListTransportOutcome>;
  };
} {
  const requests: ProviderModelListRequest[] = [];
  return {
    requests,
    transport: {
      listModels: async (request) => {
        requests.push(request);
        return outcome;
      },
    },
  };
}

async function list(
  outcome: ProviderModelListTransportOutcome,
  overrides: Partial<Parameters<typeof listProviderModels>[0]> = {},
): Promise<{
  result: ProviderModelListResult;
  requests: ProviderModelListRequest[];
}> {
  const recorded = transportReturning(outcome);
  const result = await listProviderModels({
    provider: provider(),
    ephemeralSecret: Uint8Array.from([102, 97, 107, 101]),
    listing: recorded.transport,
    signal: signal(),
    now: () => 10,
    ...overrides,
  });
  return { result, requests: recorded.requests };
}

const success: ProviderModelListTransportOutcome = {
  ok: true,
  status: 200,
  origin: 'https://api.openai.com',
  models: [
    {
      id: 'family-model',
      displayName: 'Family model',
      contextWindow: 8192,
      maxOutputTokens: 1024,
      input: ['text'],
    },
    {
      id: 'vendor/model',
      displayName: 'Vendor model',
      contextWindow: 16384,
    },
    { id: 'vendor/incomplete' },
  ],
  truncated: false,
  pages: 1,
  bytes: 200,
  invalidEntries: 0,
};

describe('wire model id mapping', () => {
  it('maps unsafe wire ids to bounded safe internal ids while preserving exact wire ids', () => {
    const slashed = mapWireIdToInternalId('vendor/model');
    expect(slashed).not.toBeNull();
    expect(slashed).not.toContain('/');
    expect(slashed).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    expect(mapWireIdToInternalId('family-model')).toBe('family-model');

    const dashed = mapWireIdToInternalId('vendor-model');
    expect(dashed).not.toBe(slashed);
    expect(mapWireIdToInternalId('vendor/model', [slashed as string])).not.toBe(slashed);
    expect(mapWireIdToInternalId('bad id')).toBeNull();
    expect(mapWireIdToInternalId('bad\nid')).toBeNull();
    expect(mapWireIdToInternalId('x'.repeat(201))).toBeNull();
    expect(modelWireId({ id: 'internal', wireId: 'vendor/model' })).toBe('vendor/model');
    expect(modelWireId({ id: 'internal' })).toBe('internal');
  });
});

describe('listProviderModels', () => {
  it('sends one metadata request per explicit action and validates/deduplicates the result', async () => {
    const outcome: ProviderModelListTransportOutcome = {
      ...success,
      models: [
        ...success.models,
        { id: 'vendor/model', displayName: 'Duplicate' },
        { id: 'bad\nid' },
        { id: 'x'.repeat(201) },
      ],
    };
    const { result, requests } = await list(outcome);
    expect(requests).toHaveLength(1);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    expect(result.wireIds).toEqual(['family-model', 'vendor/model', 'vendor/incomplete']);
    expect(result.duplicatesRemoved).toBe(1);
    expect(result.invalidEntries).toBe(2);
    expect(result.models).toHaveLength(3);
    expect(result.truncated).toBe(false);
    expect(result.pages).toBe(1);

    const slashed = result.models[1];
    expect(slashed?.internalId).not.toContain('/');
    expect(slashed?.wireId).toBe('vendor/model');
    expect(slashed?.model.wireId).toBe('vendor/model');
    expect(slashed?.model.id).toBe(slashed?.internalId);

    const complete = result.models[0];
    expect(complete?.reported).toEqual({
      contextWindow: 8192,
      maxOutputTokens: 1024,
      input: ['text'],
    });
    expect(complete?.model.capabilityEvidence).toHaveLength(3);
    expect(
      capabilityEvidenceSourceFor(
        complete!.model,
        {
          protocol: 'openai-completions',
          endpoint: 'https://api.openai.com/v1',
          model: 'family-model',
        },
        'contextWindow',
      ),
    ).toBe('declared');

    // Incomplete metadata stays unknown while the document uses a conservative app budget.
    const incomplete = result.models[2];
    expect(incomplete?.reported).toEqual({
      contextWindow: null,
      maxOutputTokens: null,
      input: null,
    });
    expect(incomplete?.model.contextWindow).toBe(8192);
    expect(incomplete?.model.maxOutputTokens).toBe(1024);
    expect(incomplete?.model.input).toEqual(['text']);
    expect(
      incomplete?.model.capabilityEvidence?.find((e) => e.capability === 'contextWindow'),
    ).toMatchObject({
      source: 'unknown',
      protocol: 'openai-completions',
      endpoint: 'https://api.openai.com/v1',
      model: 'vendor/incomplete',
      version: 1,
    });
    expect(
      capabilityEvidenceSourceFor(
        incomplete!.model,
        {
          protocol: 'openai-completions',
          endpoint: 'https://api.openai.com/v1',
          model: 'vendor/incomplete',
        },
        'maxOutputTokens',
      ),
    ).toBe('unknown');
    expect(JSON.stringify(result)).not.toContain('fake');
  });

  it('never infers capabilities from a name', async () => {
    const { result } = await list({
      ...success,
      models: [{ id: 'gpt-4-128k-vision-pro-max' }],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.models[0]?.reported).toEqual({
        contextWindow: null,
        maxOutputTokens: null,
        input: null,
      });
      expect(result.models[0]?.model.input).toEqual(['text']);
    }
  });

  it('caps at the 200-model limit and reports truncation explicitly', async () => {
    const many = Array.from({ length: PROVIDER_LIST_MAX_MODELS + 5 }, (_value, index) => ({
      id: `model-${index}`,
    }));
    const { result } = await list({ ...success, models: many });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.models).toHaveLength(PROVIDER_LIST_MAX_MODELS);
      expect(result.truncated).toBe(true);
    }
  });

  it('reuses stable internal ids from existing catalog models', async () => {
    const { result } = await list(success, {
      existingModels: [{ id: 'stable-vendor-id', wireId: 'vendor/model' }],
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        result.models.find((candidate) => candidate.wireId === 'vendor/model')?.internalId,
      ).toBe('stable-vendor-id');
    }
  });

  it('discards stale responses after endpoint edits before dispatch and after await', async () => {
    const currentKey = providerCheckKey(provider(), null);
    expect(currentKey.ok).toBe(true);
    if (!currentKey.ok) {
      return;
    }
    const before = await list(success, { expectedCheckKey: 'other-key' });
    expect(before.result.ok).toBe(false);
    if (!before.result.ok) {
      expect(before.result.error.code).toBe('StaleResult');
      expect(providerListErrorKind(before.result.error)).toBe('stale');
      expect(providerListErrorKey(before.result.error)).toBe('providers.listCancelled');
    }
    expect(before.requests).toHaveLength(0);

    let checks = 0;
    const after = await list(success, {
      expectedCheckKey: currentKey.value,
      isCurrent: () => {
        checks += 1;
        return checks <= 2;
      },
    });
    expect(after.requests).toHaveLength(1);
    expect(after.result.ok).toBe(false);
    if (!after.result.ok) {
      expect(after.result.error.code).toBe('StaleResult');
    }

    const changed = provider({ baseUrl: 'https://api.openai.com/v2' });
    const changedKey = providerCheckKey(changed, null);
    expect(changedKey.ok).toBe(true);
    if (changedKey.ok) {
      const stale = await list(success, {
        provider: changed,
        expectedCheckKey: currentKey.value,
      });
      expect(stale.requests).toHaveLength(0);
      expect(stale.result.ok).toBe(false);
    }
  });

  it('refuses missing credentials, denied endpoints and aborted signals with zero requests', async () => {
    const noSecret = transportReturning(success);
    const missing = await listProviderModels({
      provider: provider(),
      listing: noSecret.transport,
      signal: signal(),
      now: () => 1,
    });
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.error.code).toBe('MissingSecret');
    }
    expect(noSecret.requests).toHaveLength(0);

    const denied = await list(success, {
      provider: provider({ baseUrl: 'http://169.254.169.254/latest' }),
    });
    expect(denied.requests).toHaveLength(0);
    expect(denied.result.ok).toBe(false);
    if (!denied.result.ok) {
      expect(denied.result.error.code).toBe('EndpointDenied');
      expect(providerListErrorKind(denied.result.error)).toBe('denied');
    }

    const aborted = await list(success, { signal: signal(true) });
    expect(aborted.requests).toHaveLength(0);
    expect(aborted.result.ok).toBe(false);
    if (!aborted.result.ok) {
      expect(aborted.result.error.code).toBe('Aborted');
      expect(providerListErrorKey(aborted.result.error)).toBe('providers.listCancelled');
    }
  });

  it('classifies authorization, rate-limit and unavailable listing failures', async () => {
    for (const [status, kind, key] of [
      [401, 'auth', 'providers.listAuthFailed'],
      [403, 'auth', 'providers.listAuthFailed'],
      [429, 'rate-limit', 'providers.listRateLimited'],
      [404, 'unavailable', 'providers.listUnavailable'],
      [405, 'unavailable', 'providers.listUnavailable'],
      [501, 'unavailable', 'providers.listUnavailable'],
      [500, 'failed', 'providers.listFailed'],
    ] as const) {
      const { result } = await list({
        ok: true,
        status,
        origin: 'https://api.openai.com',
        models: [],
        truncated: false,
        pages: 0,
        bytes: 0,
        invalidEntries: 0,
      });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toMatchObject({ code: 'HttpStatus', status });
        expect(providerListErrorKind(result.error)).toBe(kind);
        expect(providerListErrorKey(result.error)).toBe(key);
      }
    }
  });

  it('uses transport failures such as timeout, oversize and malformed responses', async () => {
    for (const [code, kind] of [
      ['Timeout', 'timeout'],
      ['ResponseTooLarge', 'too-large'],
      ['MalformedStream', 'failed'],
      ['Network', 'failed'],
    ] as const) {
      const { result } = await list({ ok: false, error: createTransportError(code) });
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(providerListErrorKind(result.error)).toBe(kind);
      }
    }
  });

  it('consumes and zero-fills an ephemeral secret buffer and never returns it', async () => {
    const bytes = Uint8Array.from([102, 97, 107, 101, 45, 107, 101, 121]);
    const { result, requests } = await list(success, { ephemeralSecret: bytes });
    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(result.ok).toBe(true);
    expect(requests[0]?.credentials.headerNames).toEqual(['authorization']);
    expect(JSON.stringify(result)).not.toContain('fake-key');
  });

  it('preserves the last-known-good list when merging partial results', () => {
    const a = {
      internalId: 'a',
      wireId: 'a',
      displayName: null,
      reported: { contextWindow: null, maxOutputTokens: null, input: null },
      evidence: [],
      model: model('a', { wireId: 'a' }),
    };
    const b = {
      internalId: 'b',
      wireId: 'b',
      displayName: null,
      reported: { contextWindow: null, maxOutputTokens: null, input: null },
      evidence: [],
      model: model('b', { wireId: 'b' }),
    };
    const bUpdated = {
      ...b,
      displayName: 'B refreshed',
      model: model('b', { wireId: 'b', name: 'B refreshed' }),
    };
    const c = {
      internalId: 'c',
      wireId: 'c',
      displayName: null,
      reported: { contextWindow: null, maxOutputTokens: null, input: null },
      evidence: [],
      model: model('c', { wireId: 'c' }),
    };
    const merged = mergeModelListCandidates([a, b], [bUpdated, c]);
    expect(merged.map((entry) => entry.wireId)).toEqual(['a', 'b', 'c']);
    expect(merged[1]).toBe(bUpdated);
  });
});
