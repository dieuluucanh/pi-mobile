import { describe, expect, it } from 'vitest';

import { redactText, type RedactResult, type SecurityBudget } from '@pi-mobile/core';

function redacted(input: unknown, budget?: Partial<SecurityBudget>): RedactResult {
  const result = redactText(input, budget === undefined ? {} : { budget });
  if (!result.ok) {
    throw new Error(`unexpected redaction refusal ${result.error.code}`);
  }
  return result;
}

describe('redactText', () => {
  it('redacts credential header values', () => {
    const secret = 'abcdefghijklmnopqrstuvwxyz';
    const result = redacted(`Authorization: Bearer ${secret}`);
    expect(result.text).toBe('Authorization: [REDACTED]');
    expect(result.text).not.toContain(secret);
    expect(result.redactions).toBeGreaterThan(0);
  });

  it('redacts bearer tokens in prose', () => {
    const secret = 'abcdefghijklmnopqrstuvwxyz012345';
    const result = redacted(`send Bearer ${secret} now`);
    expect(result.text).toBe('send Bearer [REDACTED_BEARER] now');
    expect(result.text).not.toContain(secret);
  });

  it('redacts private-key PEM blocks, including unclosed blocks', () => {
    const closed = redacted(
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    );
    expect(closed.text).toBe('[REDACTED_PEM]');

    const open = redacted('-----BEGIN PRIVATE KEY-----\nMIIEowIBAAKCAQEA');
    expect(open.text).toBe('[REDACTED_PEM]');
  });

  it('redacts URL userinfo but keeps the host and path', () => {
    const result = redacted('https://alice:correct-horse@example.com/v1');
    expect(result.text).toBe('https://[REDACTED_USERINFO]@example.com/v1');
    expect(result.text).not.toContain('correct-horse');
  });

  it('redacts all of a multi-@ or long URL userinfo and keeps the host once', () => {
    const multi = redacted('https://fake@fake-password@host.test');
    expect(multi.text).toBe('https://[REDACTED_USERINFO]@host.test');
    expect(multi.text).not.toContain('fake-password');

    const longUserinfo = `${'a'.repeat(3000)}:${'b'.repeat(3000)}`;
    const long = redacted(`https://${longUserinfo}@host.test/path`);
    expect(long.text).toBe('https://[REDACTED_USERINFO]@host.test/path');
    expect(long.text).not.toContain('a'.repeat(3000));
    expect(long.text).not.toContain('b'.repeat(3000));
  });

  it('redacts JWTs and known token prefixes', () => {
    const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123';
    expect(redacted(`token ${jwt}`).text).toBe('token [REDACTED_JWT]');

    const prefixed = redacted('sk-abcdefghijklmnop1234');
    expect(prefixed.text).toBe('[REDACTED_TOKEN]');
  });

  it('redacts api_key-style assignments', () => {
    const secret = 'abcdefghijklmnop';
    const result = redacted(`api_key=${secret}`);
    expect(result.text).toBe('api_key=[REDACTED]');
    expect(result.text).not.toContain(secret);
  });

  it('leaves harmless counts, arguments and prose unchanged', () => {
    const text =
      'Usage: 42 tokens. Tool argument token=42. Memory prose mentions bearer usage. totalTokens: 1200.';
    const result = redacted(text);
    expect(result.text).toBe(text);
    expect(result.redactions).toBe(0);
    expect(result.truncated).toBe(false);
  });

  it('refuses non-string input with a safe diagnostic', () => {
    const result = redactText({ secret: 'value' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error.code).toBe('UnsupportedValue');
      expect(result.error.ruleId).toBe('own-data.unsupported-value');
      expect(result.error.detail).toBe('not-a-string');
    }
  });

  it('drops over-budget input and returns only a fixed marker', () => {
    const result = redacted('x'.repeat(100), {
      maxRedactionInputLength: 10,
      maxRedactionOutputLength: 64,
    });
    expect(result.text).toBe('[TRUNCATED_INPUT]');
    expect(result.text).not.toContain('x');
    expect(result.truncated).toBe(true);
    expect(result.redactions).toBe(0);
  });

  it('processes input exactly at the input budget and drops only content above it', () => {
    const exact = redacted('Authorization: fake-value-1234', {
      maxRedactionInputLength: 30,
      maxRedactionOutputLength: 64,
    });
    expect('Authorization: fake-value-1234').toHaveLength(30);
    expect(exact.text).toBe('Authorization: [REDACTED]');
    expect(exact.truncated).toBe(false);
    expect(exact.redactions).toBeGreaterThan(0);

    const oneOver = redacted('Authorization: fake-value-12345', {
      maxRedactionInputLength: 30,
      maxRedactionOutputLength: 64,
    });
    expect(oneOver.text).toBe('[TRUNCATED_INPUT]');
    expect(oneOver.text).not.toContain('fake-value-12345');
  });

  it('keeps output at the exact output budget without a truncation marker', () => {
    const result = redacted('a'.repeat(20), {
      maxRedactionInputLength: 20,
      maxRedactionOutputLength: 20,
    });
    expect(result.text).toHaveLength(20);
    expect(result.truncated).toBe(false);
  });

  it('redacts escaped-equivalent credential keys and keeps benign escaped keys', () => {
    const escaped = redacted('{"Authoriz\\u0061tion":"fake-escaped-value"}');
    expect(escaped.text).not.toContain('fake-escaped-value');
    expect(escaped.text).toContain('[REDACTED]');
    expect(escaped.redactions).toBeGreaterThan(0);

    const benign = '{"total\\u0054okens":1200}';
    expect(redacted(benign).text).toBe(benign);
    expect(redacted(benign).redactions).toBe(0);
  });

  it('redacts every documented credential header name', () => {
    for (const header of ['Authorization', 'Proxy-Authorization', 'X-Api-Key', 'Cookie']) {
      const fake = `fake-${header.toLowerCase()}-value`;
      const result = redacted(`${header}: ${fake}`);
      expect(result.text).toBe(`${header}: [REDACTED]`);
      expect(result.text).not.toContain(fake);
    }
  });

  it('never places input content in a refusal diagnostic', () => {
    const result = redactText({ secret: 'fake-object-value' });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(JSON.stringify(result.error)).not.toContain('fake-object-value');
      expect(result.error.code).toBe('UnsupportedValue');
      expect(result.error.ruleId).toBe('own-data.unsupported-value');
    }
  });

  it('bounds and marks truncated output', () => {
    const result = redacted('a'.repeat(100), {
      maxRedactionInputLength: 100,
      maxRedactionOutputLength: 20,
    });
    expect(result.text).toHaveLength(20);
    expect(result.text.endsWith('[TRUNCATED]')).toBe(true);
    expect(result.truncated).toBe(true);
  });

  it('is deterministic', () => {
    const input = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz https://u:p@example.com';
    expect(redacted(input).text).toBe(redacted(input).text);
  });

  it('redacts JSON-quoted credential headers and options with short values', () => {
    const headerValue = 'fake-header-123';
    const optionValue = 'fake-option-456';
    const result = redacted(
      `{"Authorization":"${headerValue}","apiKey":"${optionValue}","totalTokens":1200}`,
    );
    expect(result.text).not.toContain(headerValue);
    expect(result.text).not.toContain(optionValue);
    expect(result.text).toContain('Authorization');
    expect(result.text).toContain('apiKey');
    expect(result.text).toContain('totalTokens');
    expect(result.text).toContain('[REDACTED]');
  });

  it('redacts single-quoted credential options with short values', () => {
    const value = 'fake-single';
    const result = redacted(`{'apiKey':'${value}'}`);
    expect(result.text).not.toContain(value);
    expect(result.text).toContain('apiKey');
    expect(result.text).toContain('[REDACTED]');
  });

  it('redacts escaped quotes and backslashes without leaking the tail', () => {
    const secret = 'fake "quoted" \\ tail';
    const json = JSON.stringify({ Authorization: secret });
    const result = redacted(json);
    expect(result.text).not.toContain('quoted');
    expect(result.text).not.toContain('tail');
    expect(result.text).toContain('Authorization');
    expect(result.text).toContain('[REDACTED]');
  });

  it('redacts pretty JSON credential values across JSON whitespace', () => {
    const result = redacted(JSON.stringify({ apiKey: 'fake-pretty' }, null, 2));
    expect(result.text).not.toContain('fake-pretty');
    expect(result.text).toContain('apiKey');
    expect(result.text).toContain('[REDACTED]');
  });

  it('suppresses an unclosed or composite credential value instead of echoing it', () => {
    const unclosed = '{"Authorization":"fake\\"still-open';
    const unclosedResult = redacted(unclosed);
    expect(unclosedResult.text).not.toContain('still-open');
    expect(unclosedResult.text).toContain('[REDACTED]');

    const nested = '{"apiKey":{"value":"fake-nested"}}';
    const nestedResult = redacted(nested);
    expect(nestedResult.text).not.toContain('fake-nested');
    expect(nestedResult.text).toContain('[REDACTED]');
  });

  it('handles adversarial PEM near misses linearly', () => {
    const text = '-----BEGIN PRIVATE KEY-----'.repeat(2_300);
    const result = redacted(text);
    expect(result.text).toBe('[REDACTED_PEM]');
  }, 10_000);

  it('handles adversarial URL near misses linearly', () => {
    const text = 'a.'.repeat(32_000);
    const result = redacted(text, { maxRedactionOutputLength: 70_000 });
    expect(result.text).toBe(text);
    expect(result.redactions).toBe(0);
  }, 10_000);
});
