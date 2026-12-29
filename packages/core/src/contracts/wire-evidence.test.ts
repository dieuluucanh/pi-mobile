import { describe, expect, it } from 'vitest';

import { formatContractError, parseConfigCatalogDocument, parseModelDocument } from './index.js';

function baseModel(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'vendor-model-abc12345',
    provider: 'local-openai',
    input: ['text'],
    contextWindow: 8192,
    maxOutputTokens: 1024,
    source: 'declared',
    ...overrides,
  };
}

function evidence(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    capability: 'contextWindow',
    source: 'declared',
    protocol: 'openai-completions',
    endpoint: 'https://api.openai.com/v1',
    model: 'vendor/model',
    version: 1,
    value: 128000,
    ...overrides,
  };
}

describe('model wire id and capability evidence contracts', () => {
  it('accepts a separate exact wire id and per-capability evidence records', () => {
    const result = parseModelDocument(
      baseModel({
        wireId: 'vendor/model',
        capabilityEvidence: [
          evidence(),
          evidence({ capability: 'maxOutputTokens', source: 'probed', value: 8192 }),
          evidence({ capability: 'input', source: 'user', value: ['text', 'image'] }),
          {
            capability: 'contextWindow',
            source: 'unknown',
            protocol: 'openai-responses',
            endpoint: 'https://backup.example/v1',
            model: 'vendor/model',
            version: 1,
          },
        ],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.wireId).toBe('vendor/model');
      expect(result.value.capabilityEvidence).toHaveLength(4);
    }
  });

  it('keeps legacy model documents readable without the new optional fields', () => {
    const legacy = parseModelDocument(baseModel({ id: 'legacy-model' }));
    expect(legacy.ok).toBe(true);
    if (legacy.ok) {
      expect(legacy.value.wireId).toBeUndefined();
      expect(legacy.value.capabilityEvidence).toBeUndefined();
    }
  });

  it('refuses control characters, whitespace and overlong wire ids', () => {
    for (const wireId of ['bad\nid', 'bad id', 'x'.repeat(201)]) {
      const result = parseModelDocument(baseModel({ wireId }));
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('InvalidDocument');
        expect(result.error.path).toEqual(['wireId']);
      }
    }
  });

  it('refuses newer evidence versions, mismatched models, duplicates and malformed values', () => {
    const cases: Array<{ doc: Record<string, unknown>; path: Array<string | number> }> = [
      {
        doc: baseModel({ wireId: 'vendor/model', capabilityEvidence: [evidence({ version: 2 })] }),
        path: ['capabilityEvidence', 0, 'version'],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence({ model: 'other' })],
        }),
        path: ['capabilityEvidence', 0, 'model'],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence(), evidence()],
        }),
        path: ['capabilityEvidence', 1],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence({ source: 'unknown' })],
        }),
        path: ['capabilityEvidence', 0],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence({ capability: 'maxOutputTokens', value: ['text'] })],
        }),
        path: ['capabilityEvidence', 0],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence({ endpoint: 'https://api.openai.com/v1?key=x' })],
        }),
        path: ['capabilityEvidence', 0, 'endpoint'],
      },
      {
        doc: baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence({ endpoint: 'https://user:pass@api.openai.com/v1' })],
        }),
        path: ['capabilityEvidence', 0, 'endpoint'],
      },
    ];
    for (const entry of cases) {
      const result = parseModelDocument(entry.doc);
      expect(result.ok, JSON.stringify(entry.doc)).toBe(false);
      if (!result.ok) {
        expect(['InvalidDocument', 'ProviderUrlUserinfo']).toContain(result.error.code);
        expect(formatContractError(result.error).length).toBeGreaterThan(0);
        expect(result.error.path).toEqual(entry.path);
      }
    }
  });

  it('parses a catalog with wire ids and evidence and still refuses newer catalog versions', () => {
    const catalog = {
      schemaVersion: 2,
      providers: [
        {
          id: 'local-openai',
          name: 'Local',
          baseUrl: 'https://api.openai.com/v1',
          api: 'openai-completions',
          allowLanHttp: false,
        },
      ],
      models: [
        baseModel({
          wireId: 'vendor/model',
          capabilityEvidence: [evidence()],
        }),
      ],
    };
    const parsed = parseConfigCatalogDocument(catalog);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      const model = parsed.value.models[0];
      expect(model?.wireId).toBe('vendor/model');
      expect(model?.capabilityEvidence?.[0]?.version).toBe(1);
    }
    const newer = parseConfigCatalogDocument({ ...catalog, schemaVersion: 3 });
    expect(newer.ok).toBe(false);
    if (!newer.ok) {
      expect(newer.error).toMatchObject({
        code: 'UnsupportedSchemaVersion',
        detail: 'newer-version',
      });
    }
  });
});
