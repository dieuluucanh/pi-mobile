import { describe, expect, it } from 'vitest';

import { parseConfigCatalogDocument } from '../contracts/parse.js';
import type { ConfigCatalog } from '../contracts/schema.js';
import { utf8ByteLength } from '../pi/text.js';
import {
  buildConfigExportDocument,
  exportConfigCatalog,
  type ConfigExportResult,
} from './export.js';

const HEADER_REF = 'sref_headerSecretRef0000001';
const OPTION_REF = 'sref_optionSecretRef0000001';

/** Fake values only: never a real credential. */
const PERSISTED_SECRET = 'sk-test-not-a-real-secret-4f21';

function catalogFixture(overrides: { readonly name?: string } = {}): ConfigCatalog {
  const result = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers: [
      {
        id: 'provider-a',
        name: overrides.name ?? 'Provider A',
        baseUrl: 'https://api.example.com',
        api: 'openai-completions',
        headers: { authorization: HEADER_REF },
        options: { apikey: OPTION_REF },
        allowLanHttp: true,
      },
    ],
    models: [
      {
        id: 'model-a',
        provider: 'provider-a',
        name: 'Model A',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'user',
      },
    ],
  });
  if (!result.ok) {
    throw new Error('invalid catalog fixture');
  }
  return result.value;
}

function exported(result: ConfigExportResult) {
  if (!result.ok) {
    throw new Error(`expected a clean export, got ${result.error.code}`);
  }
  return result.value;
}

describe('exportConfigCatalog', () => {
  it('exports exactly the catalog shape, keeps refs and consent, and never a secret value', () => {
    const catalog = catalogFixture();
    // The secret value is persisted elsewhere (the vault) under the ref; the
    // export can only ever see the opaque reference.
    const persistedSecrets = new Map([[HEADER_REF, PERSISTED_SECRET]]);
    const value = exported(exportConfigCatalog(catalog));

    expect(value.filename).toBe('config.json');
    expect(Object.keys(value.document).sort()).toEqual(['models', 'providers', 'schemaVersion']);
    expect(value.document.schemaVersion).toBe(2);
    expect(value.document.providers).toEqual(catalog.providers);
    expect(value.document.models).toEqual(catalog.models);
    expect(value.document.providers[0]?.headers?.['authorization']).toBe(HEADER_REF);
    expect(value.document.providers[0]?.options?.['apikey']).toBe(OPTION_REF);
    expect(value.document.providers[0]?.allowLanHttp).toBe(true);

    for (const secret of persistedSecrets.values()) {
      expect(value.text).not.toContain(secret);
      expect(value.text).not.toContain('vault');
      expect(value.text).not.toContain('envelope');
    }
    expect(value.text).toContain(HEADER_REF);
    expect(value.text).toContain(OPTION_REF);

    // The emitted bytes are exactly the serialized text (ASCII fixture).
    expect(value.bytes.length).toBe(utf8ByteLength(value.text));
    expect(String.fromCharCode(...value.bytes)).toBe(value.text);

    // Round trip through the same contract parser.
    const roundTrip = parseConfigCatalogDocument(JSON.parse(value.text));
    expect(roundTrip.ok).toBe(true);
    if (roundTrip.ok) {
      expect(roundTrip.value).toEqual(catalog);
    }
  });

  it('does not add profiles even when the caller object carries them', () => {
    const catalog = catalogFixture();
    const withProfiles = {
      ...catalog,
      profiles: [{ profile_id: 'profile-a', name: 'Profile A' }],
    } as unknown as ConfigCatalog;

    const document = buildConfigExportDocument(withProfiles);
    expect(Object.keys(document).sort()).toEqual(['models', 'providers', 'schemaVersion']);
    expect('profiles' in document).toBe(false);

    const value = exported(exportConfigCatalog(withProfiles));
    expect(value.text).not.toContain('profile_id');
    expect(value.text).not.toContain('profiles');
  });

  it('refuses injected fake-secret text with a typed error that does not echo it', () => {
    const fakeSecret = 'sk-test-not-a-real-secret-0123456789';
    const catalog = catalogFixture({ name: `Provider ${fakeSecret}` });
    const result = exportConfigCatalog(catalog);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ConfigExportSecretDetected');
      expect(result.error.ruleId).toBe('scan.known-token-prefix');
      expect(JSON.stringify(result.error)).not.toContain(fakeSecret);
    }
  });

  it('refuses a catalog that no longer parses after round trip', () => {
    const catalog = catalogFixture();
    const broken = {
      ...catalog,
      models: [{ ...catalog.models[0], provider: 'missing-provider' }],
    } as ConfigCatalog;

    const result = exportConfigCatalog(broken);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('ConfigExportInvalidCatalog');
      expect(result.error.contractCode).toBe('UnknownProviderId');
    }
  });

  it('exports an empty catalog cleanly', () => {
    const empty: ConfigCatalog = { schemaVersion: 2, providers: [], models: [] };
    const value = exported(exportConfigCatalog(empty));
    expect(value.document).toEqual(empty);
  });
});
