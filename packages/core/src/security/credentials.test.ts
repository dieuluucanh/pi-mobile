import { describe, expect, it } from 'vitest';

import {
  checkProviderCredentials,
  formatDiagnostic,
  normalizeOwnData,
  type NormalizedRecord,
  type NormalizedValue,
  type ProviderCredentialPolicy,
  type SecurityDiagnostic,
} from '@pi-mobile/core';

const REF_A = `sref_${'a'.repeat(16)}`;
const REF_B = `sref_${'b'.repeat(16)}`;

function provider(input: Record<string, unknown>): NormalizedRecord {
  const result = normalizeOwnData(input);
  if (!result.ok) {
    throw new Error(`unexpected normalization refusal ${result.error.code}`);
  }
  const value: NormalizedValue = result.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a normalized record');
  }
  return value as NormalizedRecord;
}

function issuesOf(
  input: Record<string, unknown>,
  policy: ProviderCredentialPolicy,
): readonly SecurityDiagnostic[] {
  return checkProviderCredentials(provider(input), policy).issues;
}

describe('checkProviderCredentials', () => {
  it('accepts declared reference slots and benign headers/options', () => {
    const result = checkProviderCredentials(
      provider({
        headers: { Authorization: REF_A, Accept: 'application/json' },
        options: { maxTokens: 4096, apiKey: REF_B },
        credentials: { apiKey: REF_A },
      }),
      {
        referenceSlots: ['headers.authorization', 'options.apikey', 'credentials.apikey'],
      },
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it('flags a literal credential in a declared header slot', () => {
    const issues = issuesOf(
      { headers: { Authorization: 'Bearer abcdefghijklmnopqrstuvwxyz' } },
      { referenceSlots: ['headers.authorization'] },
    );
    expect(issues).toHaveLength(1);
    const issue = issues[0];
    if (issue === undefined) {
      throw new Error('expected an issue');
    }
    expect(issue.code).toBe('LiteralCredential');
    expect(issue.ruleId).toBe('credential.literal');
    expect(issue.path).toEqual(['headers', 'authorization']);
    expect(issue.detail).toBe('credential-header');
    expect(formatDiagnostic(issue)).not.toContain('abcdefghijklmnopqrstuvwxyz');
  });

  it('refuses an undeclared slot even when the value looks like a valid SecretRef', () => {
    const issues = issuesOf({ headers: { 'X-Api-Key': REF_A } }, { referenceSlots: [] });
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('UndeclaredReferenceSlot');
    expect(issues[0]?.path).toEqual(['headers', 'x-api-key']);
    expect(issues[0]?.detail).toBe('credential-header');
  });

  it('does not treat a lookalike record as a SecretRef', () => {
    const issues = issuesOf(
      { headers: { Authorization: { ref: REF_A } } },
      { referenceSlots: ['headers.authorization'] },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('LiteralCredential');
    expect(issues[0]?.path).toEqual(['headers', 'authorization']);
  });

  it('does not let a valid sibling reference exempt another literal', () => {
    const issues = issuesOf(
      { headers: { Authorization: REF_A, 'X-Api-Key': 'literal-credential' } },
      { referenceSlots: ['headers.authorization', 'headers.x-api-key'] },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]?.code).toBe('LiteralCredential');
    expect(issues[0]?.path).toEqual(['headers', 'x-api-key']);
  });

  it('applies the same policy to options, root fields and nested credential records', () => {
    const issues = issuesOf(
      {
        options: { apiKey: 'literal-option' },
        apiKey: 'literal-root',
        credentials: { password: 'literal-nested' },
      },
      {
        referenceSlots: ['options.apikey', 'apikey', 'credentials.password'],
      },
    );
    expect(issues.map((issue) => [issue.code, issue.path])).toEqual([
      ['LiteralCredential', ['options', 'apikey']],
      ['LiteralCredential', ['apikey']],
      ['LiteralCredential', ['credentials', 'password']],
    ]);
    expect(issues.map((issue) => issue.detail)).toEqual([
      'credential-option',
      'credential-field',
      'credential-field',
    ]);
  });

  it('does not interpret tool arguments, memory prose or opaque extensions as credentials', () => {
    const result = checkProviderCredentials(
      provider({
        headers: { Accept: 'Bearer this-is-not-a-credential-header' },
        options: { maxTokens: 1200, tokenCount: 42 },
        extensions: { authorization: 'Bearer opaque-extension-value' },
        toolArgs: { token: 'not-a-credential-structure' },
        memoryProse: 'we discussed token counts and bearer support',
      }),
      { referenceSlots: [] },
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('matches credential names exactly, not by substring', () => {
    const result = checkProviderCredentials(
      provider({
        headers: { 'X-Api-Key-Hint': 'harmless' },
        options: { apiKeyValue: 'harmless', maxTokens: 10 },
      }),
      { referenceSlots: [] },
    );
    expect(result.ok).toBe(true);
  });

  it('leaves provider baseUrl userinfo to the Step 4/Step 6 authority boundary', () => {
    const result = checkProviderCredentials(
      provider({ baseUrl: 'https://user:password@example.com/v1' }),
      { referenceSlots: [] },
    );
    expect(result.ok).toBe(true);
  });

  it('refuses malformed credential surfaces with a safe path', () => {
    const headers = issuesOf({ headers: 'not-a-map' }, { referenceSlots: [] });
    expect(headers[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(headers[0]?.path).toEqual(['headers']);
    expect(headers[0]?.detail).toBe('surface-invalid');

    const options = issuesOf({ options: [1] }, { referenceSlots: [] });
    expect(options[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(options[0]?.path).toEqual(['options']);

    const credentials = issuesOf({ credentials: 'nope' }, { referenceSlots: [] });
    expect(credentials[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(credentials[0]?.path).toEqual(['credentials']);
    expect(credentials[0]?.detail).toBe('credential-record');
  });

  it('uses the caller provider path as a safe prefix', () => {
    const result = checkProviderCredentials(
      provider({ headers: { Authorization: 'literal' } }),
      { referenceSlots: ['headers.authorization'] },
      { path: ['providers', 0] },
    );
    expect(result.issues[0]?.path).toEqual(['providers', 0, 'headers', 'authorization']);
  });

  it('bounds the number of reported issues', () => {
    const result = checkProviderCredentials(
      provider({
        headers: {
          Authorization: 'literal-a',
          'X-Api-Key': 'literal-b',
          Cookie: 'literal-c',
        },
      }),
      {
        referenceSlots: ['headers.authorization', 'headers.x-api-key', 'headers.cookie'],
      },
      { budget: { maxIssues: 1 } },
    );
    expect(result.ok).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.truncated).toBe(true);
  });

  it('does not mark truncation when the issue count equals the budget', () => {
    const result = checkProviderCredentials(
      provider({ headers: { Authorization: 'literal' } }),
      { referenceSlots: ['headers.authorization'] },
      { budget: { maxIssues: 1 } },
    );
    expect(result.ok).toBe(false);
    expect(result.issues).toHaveLength(1);
    expect(result.truncated).toBe(false);
  });

  it('fails closed at a zero issue budget', () => {
    const result = checkProviderCredentials(
      provider({ headers: { Authorization: 'literal' } }),
      { referenceSlots: ['headers.authorization'] },
      { budget: { maxIssues: 0 } },
    );
    expect(result.ok).toBe(false);
    expect(result.issues).toEqual([]);
    expect(result.truncated).toBe(true);
  });

  it('stays ok at a zero issue budget when nothing needs reporting', () => {
    const result = checkProviderCredentials(
      provider({ headers: { Accept: 'application/json' } }),
      { referenceSlots: [] },
      { budget: { maxIssues: 0 } },
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
    expect(result.truncated).toBe(false);
  });

  it('reads surfaces through own data descriptors without invoking accessors', () => {
    let calls = 0;
    const providerObject: Record<string, unknown> = {};
    Object.defineProperty(providerObject, 'headers', {
      enumerable: true,
      get() {
        calls += 1;
        return { Authorization: 'literal' };
      },
    });

    const result = checkProviderCredentials(providerObject as unknown as NormalizedRecord, {
      referenceSlots: ['headers.authorization'],
    });
    expect(calls).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(result.issues[0]?.path).toEqual(['headers']);
  });

  it('refuses an accessor header value without invoking it', () => {
    let calls = 0;
    const headers: Record<string, unknown> = {};
    Object.defineProperty(headers, 'Authorization', {
      enumerable: true,
      get() {
        calls += 1;
        return 'literal';
      },
    });

    const handProvider = { headers } as unknown as NormalizedRecord;
    const result = checkProviderCredentials(handProvider, {
      referenceSlots: ['headers.authorization'],
    });
    expect(calls).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(result.issues[0]?.path).toEqual(['headers', 'authorization']);
  });

  it('returns a typed issue for a non-record provider', () => {
    for (const value of [null, 42, 'provider', [1]]) {
      const result = checkProviderCredentials(value as unknown as NormalizedRecord, {
        referenceSlots: [],
      });
      expect(result.ok).toBe(false);
      expect(result.issues[0]?.code).toBe('CredentialSurfaceInvalid');
      expect(result.truncated).toBe(false);
    }
  });

  it('refuses a provider that inherits its surfaces without invoking the prototype', () => {
    let calls = 0;
    const prototype = {};
    Object.defineProperty(prototype, 'headers', {
      enumerable: true,
      get() {
        calls += 1;
        return { Authorization: 'literal-credential' };
      },
    });
    const handProvider = Object.create(prototype) as NormalizedRecord;

    const result = checkProviderCredentials(handProvider, {
      referenceSlots: ['headers.authorization'],
    });
    expect(calls).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(result.issues[0]?.path).toEqual([]);
    const issue = result.issues[0];
    if (issue === undefined) {
      throw new Error('expected an issue');
    }
    expect(formatDiagnostic(issue)).not.toContain('literal-credential');
  });

  it('never follows an own __proto__ record as a credential surface', () => {
    const handProvider: Record<string, unknown> = {};
    Object.defineProperty(handProvider, '__proto__', {
      value: { headers: { Authorization: 'literal-credential' } },
      enumerable: true,
      configurable: true,
    });
    const result = checkProviderCredentials(handProvider as unknown as NormalizedRecord, {
      referenceSlots: [],
    });
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('reads a nested credential record through own descriptors without invoking accessors', () => {
    let calls = 0;
    const credentials: Record<string, unknown> = {};
    Object.defineProperty(credentials, 'token', {
      enumerable: true,
      get() {
        calls += 1;
        return 'literal-credential';
      },
    });
    const result = checkProviderCredentials({ credentials } as unknown as NormalizedRecord, {
      referenceSlots: ['credentials.token'],
    });
    expect(calls).toBe(0);
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('CredentialSurfaceInvalid');
    expect(result.issues[0]?.path).toEqual(['credentials', 'token']);
  });

  it('refuses an oversized credential surface instead of scanning it unbounded', () => {
    const boundedHeaders = checkProviderCredentials(
      provider({ headers: { Accept: 'a', 'X-Trace': 'b', Authorization: 'literal' } }),
      { referenceSlots: ['headers.authorization'] },
      { budget: { maxObjectEntries: 2 } },
    );
    expect(boundedHeaders.ok).toBe(false);
    expect(boundedHeaders.issues).toHaveLength(1);
    expect(boundedHeaders.issues[0]?.path).toEqual(['headers']);
    expect(boundedHeaders.issues[0]?.detail).toBe('object-entries');

    const boundedProvider = checkProviderCredentials(
      provider({ headers: { Accept: 'a' }, options: { maxTokens: 1 } }),
      { referenceSlots: [] },
      { budget: { maxObjectEntries: 1 } },
    );
    expect(boundedProvider.ok).toBe(false);
    expect(boundedProvider.issues).toHaveLength(1);
    expect(boundedProvider.issues[0]?.path).toEqual([]);
    expect(boundedProvider.issues[0]?.detail).toBe('object-entries');
  });

  it('treats a malformed ref-like string in a declared slot as a literal credential', () => {
    const issues = issuesOf(
      {
        headers: { Authorization: 'sref_too-short' },
        options: { apiKey: 42 },
      },
      { referenceSlots: ['headers.authorization', 'options.apikey'] },
    );
    expect(issues.map((issue) => [issue.code, issue.path])).toEqual([
      ['LiteralCredential', ['headers', 'authorization']],
      ['LiteralCredential', ['options', 'apikey']],
    ]);
  });

  it('honours configured credential record keys', () => {
    const result = checkProviderCredentials(
      provider({ secrets: { clientSecret: 'literal-credential' } }),
      {
        referenceSlots: ['secrets.clientsecret'],
        credentialRecordKeys: ['secrets'],
      },
    );
    expect(result.ok).toBe(false);
    expect(result.issues[0]?.code).toBe('LiteralCredential');
    expect(result.issues[0]?.path).toEqual(['secrets', 'clientsecret']);
  });

  it('keeps harmless token counts and prose structurally clean', () => {
    const result = checkProviderCredentials(
      provider({
        options: { maxTokens: 4096, tokenCount: 12, totalTokens: 1200, apiKeyHint: 'x' },
        memoryProse: 'Token usage was 1200 tokens; bearer headers are supported.',
        toolArgs: { token: 42, authorization: 'discussed in prose' },
        extensions: { apiKey: 'opaque extension data' },
      }),
      { referenceSlots: [] },
    );
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([]);
  });

  it('never echoes credential values or keys that are not documented names', () => {
    const fakeValue = 'fake-credential-value-123456';
    const result = checkProviderCredentials(provider({ headers: { Authorization: fakeValue } }), {
      referenceSlots: [],
    });
    expect(result.ok).toBe(false);
    const issue = result.issues[0];
    if (issue === undefined) {
      throw new Error('expected an issue');
    }
    const rendered = formatDiagnostic(issue);
    expect(rendered).not.toContain(fakeValue);
    expect(JSON.stringify(issue)).not.toContain(fakeValue);
  });
});
