import { describe, expect, it } from 'vitest';

import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import {
  createProvider,
  mergeModelCapabilities,
  normalizeProviderEndpoint,
  resolveThinking,
  updateProvider,
} from './rules.js';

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

describe('normalizeProviderEndpoint', () => {
  it('canonicalizes scheme, host, default port and path', () => {
    const result = normalizeProviderEndpoint('HTTPS://API.Example.COM:443/v1/../v1/chat?x=1#frag');
    expect(result).toEqual({ ok: true, value: 'https://api.example.com/v1/chat' });
  });

  it('keeps a non-default port and an explicit path', () => {
    const result = normalizeProviderEndpoint('http://127.0.0.1:1234/v1/');
    expect(result).toEqual({ ok: true, value: 'http://127.0.0.1:1234/v1' });
  });

  it('never resolves .. above the authority', () => {
    const result = normalizeProviderEndpoint('https://api.example.com/../../etc');
    expect(result).toEqual({ ok: true, value: 'https://api.example.com/etc' });
  });

  it('refuses userinfo without echoing the input', () => {
    const result = normalizeProviderEndpoint('https://user:pass@api.example.com/v1');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ProviderUrlUserinfo');
      expect(JSON.stringify(result.error)).not.toContain('pass');
    }
  });

  it('refuses ambiguous syntax such as a backslash', () => {
    const result = normalizeProviderEndpoint('https://api.example.com\\v1');
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ProviderUrlAmbiguous');
    }
  });
});

describe('createProvider', () => {
  it('stores the canonical endpoint and only literal true consent', () => {
    const created = createProvider(
      providerDocument({ baseUrl: 'HTTPS://API.EXAMPLE.COM:443/v1/', allowLanHttp: true }),
    );
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.value.baseUrl).toBe('https://api.example.com/v1');
      expect(created.value.allowLanHttp).toBe(true);
    }
  });

  it('returns the typed endpoint refusal', () => {
    const created = createProvider(providerDocument({ baseUrl: 'ftp://api.example.com' }));
    expect(created.ok).toBe(false);
    if (!created.ok) {
      expect(created.error.code).toBe('ProviderUrlInvalid');
    }
  });
});

describe('updateProvider', () => {
  it('clears LAN consent when the endpoint changes, even if the patch grants it', () => {
    const current = providerDocument({ baseUrl: 'http://192.168.1.10:1234', allowLanHttp: true });
    const updated = updateProvider(current, {
      baseUrl: 'http://192.168.1.11:1234',
      allowLanHttp: true,
    });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.baseUrl).toBe('http://192.168.1.11:1234');
      expect(updated.value.allowLanHttp).toBe(false);
    }
  });

  it('keeps consent when the endpoint is unchanged and the patch does not touch it', () => {
    const current = providerDocument({ baseUrl: 'http://192.168.1.10:1234', allowLanHttp: true });
    const updated = updateProvider(current, { name: 'Renamed' });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.allowLanHttp).toBe(true);
      expect(updated.value.name).toBe('Renamed');
    }
  });

  it('does not clear consent for an equivalent endpoint spelling', () => {
    const current = providerDocument({ baseUrl: 'https://api.example.com/v1', allowLanHttp: true });
    const updated = updateProvider(current, { baseUrl: 'HTTPS://API.EXAMPLE.COM:443/v1/' });
    expect(updated.ok).toBe(true);
    if (updated.ok) {
      expect(updated.value.baseUrl).toBe('https://api.example.com/v1');
      expect(updated.value.allowLanHttp).toBe(true);
    }
  });

  it('refuses an invalid new endpoint and returns no record', () => {
    const current = providerDocument();
    const updated = updateProvider(current, { baseUrl: 'https://user@api.example.com' });
    expect(updated.ok).toBe(false);
    if (!updated.ok) {
      expect(updated.error.code).toBe('ProviderUrlUserinfo');
    }
  });
});

describe('mergeModelCapabilities', () => {
  it('never modifies a user-sourced model', () => {
    const merged = mergeModelCapabilities(
      { source: 'user', contextWindow: 4096, maxOutputTokens: 512 },
      { contextWindow: 128000, maxOutputTokens: 8192 },
    );
    expect(merged).toMatchObject({
      source: 'user',
      contextWindow: 4096,
      maxOutputTokens: 512,
      filled: [],
      unknown: [],
      pickerHint: null,
    });
  });

  it('refreshes a probed model with reported values', () => {
    const merged = mergeModelCapabilities(
      { source: 'probed', contextWindow: 4096, maxOutputTokens: 512 },
      { contextWindow: 128000, maxOutputTokens: 8192 },
    );
    expect(merged).toMatchObject({
      source: 'probed',
      contextWindow: 128000,
      maxOutputTokens: 8192,
      filled: ['contextWindow', 'maxOutputTokens'],
    });
  });

  it('fills only unknown fields on a declared model and promotes it', () => {
    const merged = mergeModelCapabilities(
      { source: 'declared', contextWindow: 4096, maxOutputTokens: null },
      { contextWindow: 128000, maxOutputTokens: 8192 },
    );
    expect(merged).toMatchObject({
      source: 'probed',
      contextWindow: 4096,
      maxOutputTokens: 8192,
      filled: ['maxOutputTokens'],
    });
  });

  it('leaves a fully declared model declared when nothing was filled', () => {
    const merged = mergeModelCapabilities(
      { source: 'declared', contextWindow: 4096, maxOutputTokens: 512 },
      { contextWindow: 128000 },
    );
    expect(merged).toMatchObject({
      source: 'declared',
      contextWindow: 4096,
      maxOutputTokens: 512,
      filled: [],
    });
  });

  it('keeps unknown values unknown and hints at a probe', () => {
    const merged = mergeModelCapabilities(
      { source: 'declared', contextWindow: null, maxOutputTokens: null },
      {},
    );
    expect(merged).toMatchObject({
      source: 'declared',
      contextWindow: null,
      maxOutputTokens: null,
      unknown: ['contextWindow', 'maxOutputTokens'],
      pickerHint: 'probe',
    });
  });

  it('ignores invalid reported values', () => {
    const merged = mergeModelCapabilities(
      { source: 'declared', contextWindow: null, maxOutputTokens: null },
      { contextWindow: 0, maxOutputTokens: -1 },
    );
    expect(merged.filled).toEqual([]);
    expect(merged.unknown).toEqual(['contextWindow', 'maxOutputTokens']);
  });
});

describe('resolveThinking', () => {
  const model = modelDocument({ thinking: { low: '1024', high: '4096' } });

  it('defaults to Provider default without a request', () => {
    expect(resolveThinking(model)).toEqual({ enabled: false, mode: 'provider-default' });
  });

  it('defaults to Provider default for an explicit disabled request', () => {
    expect(resolveThinking(model, { enabled: false, level: 'low' })).toEqual({
      enabled: false,
      mode: 'provider-default',
    });
  });

  it('enables a declared level with its native encoding', () => {
    expect(resolveThinking(model, { enabled: true, level: 'high' })).toEqual({
      enabled: true,
      mode: 'enabled',
      level: 'high',
      native: '4096',
    });
  });

  it('accepts provider-native choices beyond the four canonical levels', () => {
    const native = modelDocument({ thinking: { xhigh: 'xhigh' } });
    expect(resolveThinking(native, { enabled: true, level: 'xhigh' })).toEqual({
      enabled: true,
      mode: 'enabled',
      level: 'xhigh',
      native: 'xhigh',
    });
  });

  it('refuses an undeclared level rather than guessing', () => {
    expect(resolveThinking(model, { enabled: true, level: 'minimal' })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
  });

  it('refuses an enabled request without a level', () => {
    expect(resolveThinking(model, { enabled: true })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
  });

  it('refuses thinking when the model declares no map', () => {
    expect(resolveThinking(modelDocument(), { enabled: true, level: 'low' })).toEqual({
      enabled: false,
      mode: 'provider-default',
      invalid: true,
    });
  });
});
