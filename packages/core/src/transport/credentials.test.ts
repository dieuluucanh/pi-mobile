import { describe, expect, it } from 'vitest';

import {
  isTransportError,
  resolveProviderCredentials,
  type ProviderDocument,
  type SecretSource,
} from '@pi-mobile/core';

/** Opaque, obviously fake refs. Shape-valid so the resolver accepts them. */
const REF_A = `sref_${'a'.repeat(16)}`;
const REF_B = `sref_${'b'.repeat(16)}`;

/** An obviously fake secret used only to prove it never leaks. */
const FAKE_SECRET = 'sk-test-not-a-real-secret';

function provider(overrides: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'fake-provider',
    name: 'Fake Provider',
    baseUrl: 'https://provider.example',
    api: 'openai-completions',
    allowLanHttp: false,
    ...overrides,
  };
}

/** ASCII UTF-8 bytes without a host `TextEncoder` (core tests have no DOM types). */
function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let index = 0; index < text.length; index += 1) {
    bytes[index] = text.charCodeAt(index) & 0xff;
  }
  return bytes;
}

function sourceOf(bytes: Uint8Array): SecretSource {
  return { read: async () => bytes };
}

function headerOf(
  result: Awaited<ReturnType<typeof resolveProviderCredentials>>,
): Record<string, string> {
  if (!result.ok) {
    throw new Error(`expected credentials, got ${result.error.code}`);
  }
  return result.credentials.headers as Record<string, string>;
}

describe('resolveProviderCredentials', () => {
  it('returns a typed MissingSecret when the secret source cannot read the ref', async () => {
    const source: SecretSource = {
      read: async () => {
        // A hostile source echoes both the ref and the secret in its message.
        throw new Error(`unknown ${REF_A} value ${FAKE_SECRET}`);
      },
    };
    const result = await resolveProviderCredentials(
      provider({ headers: { authorization: REF_A } }),
      source,
    );

    expect(result.ok).toBe(false);
    if (result.ok) {
      throw new Error('expected a failure');
    }
    expect(result.error.code).toBe('MissingSecret');
    expect(isTransportError(result.error)).toBe(true);
    const serialized = JSON.stringify(result.error);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain(REF_A);
  });

  it('zero-fills the byte buffer after constructing the header', async () => {
    const bytes = asciiBytes(FAKE_SECRET);
    const result = await resolveProviderCredentials(
      provider({ headers: { authorization: REF_A } }),
      sourceOf(bytes),
    );

    expect(bytes.every((byte) => byte === 0)).toBe(true);
    expect(headerOf(result)['authorization']).toBe(`Bearer ${FAKE_SECRET}`);
  });

  it('keeps the serialized record free of the secret and the ref', async () => {
    const result = await resolveProviderCredentials(
      provider({ headers: { authorization: REF_A } }),
      sourceOf(asciiBytes(FAKE_SECRET)),
    );
    if (!result.ok) {
      throw new Error('expected credentials');
    }

    const serialized = JSON.stringify(result.credentials);
    expect(serialized).not.toContain(FAKE_SECRET);
    expect(serialized).not.toContain(REF_A);
    expect(serialized).toContain('authorization');
    // Header values are non-enumerable: a spread cannot copy them either.
    expect(Object.keys({ ...result.credentials })).toEqual(['headerNames']);
    expect(JSON.stringify({ ...result.credentials })).not.toContain(FAKE_SECRET);
    // The transport can still read the value explicitly.
    expect(result.credentials.headers['authorization']).toBe(`Bearer ${FAKE_SECRET}`);
  });

  it('resolves every declared slot with the protocol default header', async () => {
    const cases: readonly {
      readonly slot: string;
      readonly provider: ProviderDocument;
      readonly anthropicHeader: string;
      readonly openaiHeader: string;
    }[] = [
      {
        slot: 'headers.authorization',
        provider: provider({ headers: { authorization: REF_A } }),
        anthropicHeader: 'authorization',
        openaiHeader: 'authorization',
      },
      {
        slot: "headers['x-api-key']",
        provider: provider({ headers: { 'x-api-key': REF_A } }),
        anthropicHeader: 'x-api-key',
        openaiHeader: 'x-api-key',
      },
      {
        slot: 'options.apikey',
        provider: provider({ options: { apikey: REF_A } }),
        anthropicHeader: 'x-api-key',
        openaiHeader: 'authorization',
      },
      {
        slot: 'options.api_key',
        provider: provider({ options: { api_key: REF_A } }),
        anthropicHeader: 'x-api-key',
        openaiHeader: 'authorization',
      },
      {
        slot: 'credentials.apiKey',
        provider: provider({ credentials: { apiKey: REF_A } }),
        anthropicHeader: 'x-api-key',
        openaiHeader: 'authorization',
      },
      {
        slot: 'credentials.api_key',
        provider: provider({ credentials: { api_key: REF_A } }),
        anthropicHeader: 'x-api-key',
        openaiHeader: 'authorization',
      },
    ];

    for (const entry of cases) {
      const anthropic = headerOf(
        await resolveProviderCredentials(
          { ...entry.provider, api: 'anthropic-messages' },
          sourceOf(asciiBytes(FAKE_SECRET)),
        ),
      );
      expect(Object.keys(anthropic), entry.slot).toEqual([entry.anthropicHeader]);
      expect(anthropic[entry.anthropicHeader], entry.slot).toBe(
        entry.anthropicHeader === 'authorization' ? `Bearer ${FAKE_SECRET}` : FAKE_SECRET,
      );

      const openai = headerOf(
        await resolveProviderCredentials(
          { ...entry.provider, api: 'openai-completions' },
          sourceOf(asciiBytes(FAKE_SECRET)),
        ),
      );
      expect(Object.keys(openai), entry.slot).toEqual([entry.openaiHeader]);
      expect(openai[entry.openaiHeader], entry.slot).toBe(
        entry.openaiHeader === 'authorization' ? `Bearer ${FAKE_SECRET}` : FAKE_SECRET,
      );
    }
  });

  it('matches slots case-insensitively', async () => {
    const cases: readonly ProviderDocument[] = [
      provider({ headers: { Authorization: REF_A } }),
      provider({ headers: { 'X-Api-Key': REF_A } }),
      provider({ options: { apiKey: REF_A } }),
      provider({ credentials: { api_key: REF_A } }),
    ];
    for (const document of cases) {
      const result = await resolveProviderCredentials(
        document,
        sourceOf(asciiBytes(FAKE_SECRET)),
      );
      expect(result.ok).toBe(true);
    }
  });

  it('uses the first declared slot when several are present', async () => {
    const reads: string[] = [];
    const source: SecretSource = {
      read: async (ref) => {
        reads.push(ref);
        return asciiBytes(FAKE_SECRET);
      },
    };
    const result = await resolveProviderCredentials(
      provider({
        headers: { authorization: REF_A },
        options: { apikey: REF_B },
        credentials: { apiKey: REF_B },
      }),
      source,
    );

    expect(reads).toEqual([REF_A]);
    expect(Object.keys(headerOf(result))).toEqual(['authorization']);
  });

  it('refuses a literal or malformed slot without reading or echoing it', async () => {
    let reads = 0;
    const source: SecretSource = {
      read: async () => {
        reads += 1;
        return asciiBytes(FAKE_SECRET);
      },
    };
    for (const value of ['literal-secret', 'sref_too-short', 42]) {
      const result = await resolveProviderCredentials(
        provider({ headers: { authorization: value as unknown as never } }),
        source,
      );
      expect(result.ok).toBe(false);
      if (result.ok) {
        throw new Error('expected a failure');
      }
      expect(result.error.code).toBe('MissingSecret');
      expect(JSON.stringify(result.error)).not.toContain(String(value));
    }
    expect(reads).toBe(0);
  });

  it('refuses an accessor-backed slot without invoking it or falling through', async () => {
    let calls = 0;
    let reads = 0;
    const headers: Record<string, string> = {};
    Object.defineProperty(headers, 'Authorization', {
      enumerable: true,
      get() {
        calls += 1;
        return REF_A;
      },
    });
    const result = await resolveProviderCredentials(
      // A lower-precedence valid ref must not be used instead.
      provider({ headers, options: { apikey: REF_B } }),
      {
        read: async () => {
          reads += 1;
          return asciiBytes(FAKE_SECRET);
        },
      },
    );

    expect(calls).toBe(0);
    expect(reads).toBe(0);
    expect(result.ok).toBe(false);
  });

  it('returns MissingSecret and zero-fills when the ref yields no usable bytes', async () => {
    const empty = new Uint8Array(0);
    const emptyResult = await resolveProviderCredentials(
      provider({ headers: { authorization: REF_A } }),
      sourceOf(empty),
    );
    expect(emptyResult.ok).toBe(false);
    expect(empty.every((byte) => byte === 0)).toBe(true);

    const malformed = Uint8Array.from([0xff, 0xfe]);
    const malformedResult = await resolveProviderCredentials(
      provider({ headers: { authorization: REF_A } }),
      sourceOf(malformed),
    );
    expect(malformedResult.ok).toBe(false);
    if (malformedResult.ok) {
      throw new Error('expected a failure');
    }
    expect(malformedResult.error.code).toBe('MissingSecret');
    expect(malformed.every((byte) => byte === 0)).toBe(true);
  });

  it('returns MissingSecret when no declared slot is present', async () => {
    let reads = 0;
    const source: SecretSource = {
      read: async () => {
        reads += 1;
        return asciiBytes(FAKE_SECRET);
      },
    };
    const result = await resolveProviderCredentials(provider(), source);

    expect(result.ok).toBe(false);
    expect(reads).toBe(0);
  });
});
