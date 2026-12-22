import { describe, expect, it } from 'vitest';

import type {
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  ResolvedConfig,
} from '../contracts/index.js';
import { resolveConfig } from '../contracts/config.js';
import { parseSecretRef } from '../security/secret-ref.js';
import type { SecretRef } from '../security/secret-ref.js';
import type { SecretSource } from '../transport/credentials.js';
import { createTransportError } from '../transport/errors.js';
import type {
  ProviderCatalogPort,
  ProviderCatalogSnapshot,
  ProviderMetadataModel,
  ProviderMetadataOutcome,
  ProviderMetadataRequest,
} from './probe.js';
import { PROVIDER_PROBE_MAX_MODELS, probeProvider } from './probe.js';

const WORKSPACE_ID = '00000000-0000-4000-8000-000000000000';

function secretRef(body = 'a'.repeat(16)): SecretRef {
  const parsed = parseSecretRef(`sref_${body}`);
  if (!parsed.ok) {
    throw new Error('invalid test secret reference');
  }
  return parsed.value;
}

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    headers: { authorization: secretRef() },
    ...patch,
  };
}

function modelDocument(id: string, patch: Partial<ModelDocument> = {}): ModelDocument {
  return {
    id,
    provider: 'provider-a',
    input: ['text'],
    contextWindow: 1000,
    maxOutputTokens: 100,
    source: 'declared',
    ...patch,
  };
}

function resolvedConfig(
  provider: ProviderDocument = providerDocument(),
  model: ModelDocument = modelDocument('model-a'),
): ResolvedConfig {
  const result = resolveConfig({
    workspace: {
      schemaVersion: 1,
      workspace_id: WORKSPACE_ID,
      name: 'Workspace',
      provider: provider.id,
      model: { provider: provider.id, model: model.id },
    },
    catalog: { schemaVersion: 1, providers: [provider], models: [model] },
  });
  if (!result.ok) {
    throw new Error('invalid test configuration fixture');
  }
  return result.value;
}

const secretSource: SecretSource = {
  read: async () => Uint8Array.from([102, 97, 107, 101]),
};

interface RecordedMetadata {
  readonly requests: ProviderMetadataRequest[];
  readonly transport: {
    fetchModels(request: ProviderMetadataRequest): Promise<ProviderMetadataOutcome>;
  };
}

function recordedMetadata(outcome: ProviderMetadataOutcome): RecordedMetadata {
  const requests: ProviderMetadataRequest[] = [];
  return {
    requests,
    transport: {
      fetchModels: async (request) => {
        requests.push(request);
        return outcome;
      },
    },
  };
}

interface RecordedCatalog {
  readonly puts: Array<{ catalog: ConfigCatalog; expectedRevision: number | null }>;
  readonly port: ProviderCatalogPort;
}

function recordedCatalog(
  snapshot: ProviderCatalogSnapshot | null,
  nextRevision = 8,
): RecordedCatalog {
  const puts: Array<{ catalog: ConfigCatalog; expectedRevision: number | null }> = [];
  return {
    puts,
    port: {
      get: async () => snapshot,
      put: async (catalog, expectedRevision) => {
        puts.push({ catalog, expectedRevision });
        return { catalog, revision: nextRevision };
      },
    },
  };
}

function catalogWith(models: readonly ModelDocument[]): ProviderCatalogSnapshot {
  return {
    catalog: { schemaVersion: 1, providers: [providerDocument()], models: [...models] },
    revision: 7,
  };
}

const metadataModels: readonly ProviderMetadataModel[] = [
  { id: 'user-model', contextWindow: 9000, maxOutputTokens: 900 },
  { id: 'probed-model', contextWindow: 5000, maxOutputTokens: 500 },
  { id: 'declared-model', contextWindow: 7000, maxOutputTokens: 700 },
  { id: 'unmatched-model', contextWindow: 1, maxOutputTokens: 1 },
];

const metadataSuccess: ProviderMetadataOutcome = {
  ok: true,
  status: 200,
  origin: 'https://api.openai.com',
  models: metadataModels,
};

function clock(values: readonly number[]): () => number {
  let index = 0;
  return () => {
    const value = values[index] ?? values[values.length - 1] ?? 0;
    index += 1;
    return value;
  };
}

async function runProbe(
  options: {
    readonly config?: ResolvedConfig;
    readonly metadata?: ProviderMetadataOutcome;
    readonly catalog?: ProviderCatalogSnapshot | null;
    readonly testPassed?: boolean;
  } = {},
): Promise<{
  result: Awaited<ReturnType<typeof probeProvider>>;
  metadata: RecordedMetadata;
  catalog: RecordedCatalog;
}> {
  const metadata = recordedMetadata(options.metadata ?? metadataSuccess);
  const catalog = recordedCatalog(
    options.catalog === undefined ? catalogWith([]) : options.catalog,
  );
  const result = await probeProvider({
    config: options.config ?? resolvedConfig(),
    secretSource,
    metadata: metadata.transport,
    catalog: catalog.port,
    signal: {
      aborted: false,
      reason: undefined,
      addEventListener() {},
      removeEventListener() {},
    },
    now: clock([10, 20]),
    testPassed: options.testPassed ?? true,
  });
  return { result, metadata, catalog };
}

describe('probeProvider', () => {
  it('refuses to probe before a successful Test and sends nothing', async () => {
    const { result, metadata, catalog } = await runProbe({ testPassed: false });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ProbeRequiresTest');
    }
    expect(metadata.requests).toHaveLength(0);
    expect(catalog.puts).toHaveLength(0);
  });

  it('sends nothing for a denied endpoint', async () => {
    const { result, metadata } = await runProbe({
      config: resolvedConfig(providerDocument({ baseUrl: 'http://192.168.1.10:1234' })),
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('EndpointDenied');
    }
    expect(metadata.requests).toHaveLength(0);
  });

  it('maps a non-200 metadata status to HttpStatus', async () => {
    const { result, catalog } = await runProbe({
      metadata: { ...metadataSuccess, status: 404 },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toMatchObject({ code: 'HttpStatus', status: 404 });
    }
    expect(catalog.puts).toHaveLength(0);
  });

  it('forwards a metadata transport failure', async () => {
    const { result } = await runProbe({
      metadata: { ok: false, error: createTransportError('Timeout') },
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('Timeout');
    }
  });

  it('merges reported capabilities with user > probed > declared precedence', async () => {
    const models = [
      modelDocument('user-model', { source: 'user', contextWindow: 1111, maxOutputTokens: 222 }),
      modelDocument('probed-model', {
        source: 'probed',
        contextWindow: 2000,
        maxOutputTokens: 200,
      }),
      modelDocument('declared-model', {
        source: 'declared',
        contextWindow: 3000,
        maxOutputTokens: 300,
      }),
      modelDocument('declared-untouched'),
      modelDocument('declared-untouched', { id: 'other-provider', provider: 'provider-b' }),
    ];
    const { result, catalog } = await runProbe({ catalog: catalogWith(models) });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.revision).toBe(8);
      expect(result.written).toBe(true);
      expect(result.reportedModels).toBe(metadataModels.length);
      expect(result.updatedModels).toEqual(['probed-model', 'declared-model']);
    }
    expect(catalog.puts).toHaveLength(1);
    expect(catalog.puts[0]?.expectedRevision).toBe(7);

    const written = catalog.puts[0]?.catalog;
    const byId = new Map(written?.models.map((model) => [model.id, model]));
    expect(byId.get('user-model')).toMatchObject({
      source: 'user',
      contextWindow: 1111,
      maxOutputTokens: 222,
    });
    expect(byId.get('probed-model')).toMatchObject({
      source: 'probed',
      contextWindow: 5000,
      maxOutputTokens: 500,
    });
    expect(byId.get('declared-model')).toMatchObject({
      source: 'probed',
      contextWindow: 7000,
      maxOutputTokens: 700,
    });
    expect(byId.get('declared-untouched')).toMatchObject({
      source: 'declared',
      contextWindow: 1000,
      maxOutputTokens: 100,
    });
    expect(byId.get('other-provider')).toMatchObject({ provider: 'provider-b' });
  });

  it('does not write when nothing changed', async () => {
    const models = [modelDocument('user-model', { source: 'user' })];
    const { result, catalog } = await runProbe({
      catalog: catalogWith(models),
      metadata: { ...metadataSuccess, models: [{ id: 'user-model', contextWindow: 9 }] },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.written).toBe(false);
      expect(result.revision).toBe(7);
    }
    expect(catalog.puts).toHaveLength(0);
  });

  it('caps reported models at 200', async () => {
    const many: ProviderMetadataModel[] = Array.from(
      { length: PROVIDER_PROBE_MAX_MODELS + 50 },
      (_value, index) => ({ id: `model-${index}`, contextWindow: 1000 + index }),
    );
    const { result } = await runProbe({
      metadata: { ...metadataSuccess, models: many },
    });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.reportedModels).toBe(PROVIDER_PROBE_MAX_MODELS);
    }
  });

  it('creates a catalog row with a null expected revision when none exists', async () => {
    const { result, catalog } = await runProbe({
      catalog: null,
      metadata: { ...metadataSuccess, models: [{ id: 'model-a', contextWindow: 2048 }] },
    });
    expect(result.ok).toBe(true);
    expect(catalog.puts).toHaveLength(1);
    expect(catalog.puts[0]?.expectedRevision).toBeNull();
  });
});
