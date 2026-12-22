import { describe, expect, it } from 'vitest';

import {
  isCleanScanResult,
  scanExportText,
  type ScanCompleteness,
  type ScanResult,
  type ScanRuleId,
  type SecurityBudget,
} from '@pi-mobile/core';

function scan(text: string, budget?: Partial<SecurityBudget>): ScanResult {
  return scanExportText({ completeness: 'complete', text }, budget === undefined ? {} : { budget });
}

function expectFinding(result: ScanResult, ruleId: ScanRuleId): void {
  if (!result.ok) {
    throw new Error(`unexpected scan refusal ${result.refusal.code}`);
  }
  expect(result.findings.some((finding) => finding.ruleId === ruleId)).toBe(true);
}

function expectRefusal(result: ScanResult, code: string): void {
  expect(result.ok).toBe(false);
  if (result.ok) {
    return;
  }
  expect(result.refusal.code).toBe(code);
  expect(result.refusal.ruleId).toBe('scan.input');
  expect(isCleanScanResult(result)).toBe(false);
}

describe('scanExportText', () => {
  it('treats harmless counts, tool arguments and memory prose as clean', () => {
    const text =
      'Usage: 42 tokens. Tool argument token=42. Memory prose mentions bearer support and password policies. The model returned totalTokens: 1200.';
    const result = scan(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings).toEqual([]);
      expect(result.truncated).toBe(false);
    }
    expect(isCleanScanResult(result)).toBe(true);
  });

  it('finds credential headers and bearer tokens without echoing them', () => {
    const secret = 'abcdefghijklmnopqrstuvwxyz012345';
    const result = scan(`Authorization: Bearer ${secret}`);
    expectFinding(result, 'scan.credential-header');
    expectFinding(result, 'scan.bearer-token');
    if (result.ok) {
      expect(JSON.stringify(result.findings)).not.toContain(secret);
      for (const finding of result.findings) {
        expect(typeof finding.offset).toBe('number');
        expect(typeof finding.length).toBe('number');
      }
    }
    expect(isCleanScanResult(result)).toBe(false);
  });

  it('finds bearer tokens in prose', () => {
    const result = scan('The value Bearer abcdefghijklmnopqrstuvwxyz012345 was sent.');
    expectFinding(result, 'scan.bearer-token');
  });

  it('finds private-key PEM blocks', () => {
    const result = scan(
      '-----BEGIN RSA PRIVATE KEY-----\nMIIEowIBAAKCAQEA\n-----END RSA PRIVATE KEY-----',
    );
    expectFinding(result, 'scan.pem-private-key');
  });

  it('finds URL userinfo', () => {
    const result = scan('https://alice:correct-horse@example.com/v1');
    expectFinding(result, 'scan.url-userinfo');
  });

  it('covers multi-@ and long URL userinfo without echoing it', () => {
    const multi = scan('https://fake@fake-password@host.test');
    expectFinding(multi, 'scan.url-userinfo');
    if (multi.ok) {
      expect(JSON.stringify(multi.findings)).not.toContain('fake-password');
    }

    const longUserinfo = `${'a'.repeat(3000)}:${'b'.repeat(3000)}`;
    const long = scan(`https://${longUserinfo}@host.test/path`);
    expectFinding(long, 'scan.url-userinfo');
    if (long.ok) {
      expect(JSON.stringify(long.findings)).not.toContain('a'.repeat(3000));
      expect(JSON.stringify(long.findings)).not.toContain('b'.repeat(3000));
    }
  });

  it('finds JWTs and known token prefixes', () => {
    expectFinding(
      scan('token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.signature123'),
      'scan.jwt',
    );
    expectFinding(scan('sk-abcdefghijklmnop1234'), 'scan.known-token-prefix');
  });

  it('finds api_key-style assignments', () => {
    expectFinding(scan('api_key=abcdefghijklmnop'), 'scan.key-value-credential');
  });

  it('accepts a well-formed SecretRef value without exempting its surroundings', () => {
    const ref = 'sref_headerSecretRef0000001';
    expect(isCleanScanResult(scan(`{"authorization":"${ref}"}`))).toBe(true);

    const lookalike = scan('{"authorization":"sref_short"}');
    expectFinding(lookalike, 'scan.credential-json');

    const mixed = scan(`{"api_key":"${ref}","password":"sk-abcdefghijklmnop1234"}`);
    expectFinding(mixed, 'scan.credential-json');
  });

  it.each([
    ['incomplete', 'ScanInputIncomplete'],
    ['unsupported', 'ScanInputUnsupported'],
    ['unreadable', 'ScanInputUnreadable'],
  ] as const)('refuses %s input instead of reporting it clean', (completeness, code) => {
    expectRefusal(scanExportText({ completeness, text: 'nothing-secret-here' }), code);
  });

  it('refuses a complete input without text', () => {
    expectRefusal(scanExportText({ completeness: 'complete' }), 'ScanInputTypeInvalid');
  });

  it('fails closed for an unknown completeness value from a runtime caller', () => {
    const result = scanExportText({
      completeness: 'weird' as ScanCompleteness,
      text: 'nothing-secret-here',
    });
    expectRefusal(result, 'ScanInputUnsupported');
  });

  it('enforces the exact text budget', () => {
    expect(scan('abcdefg', { maxScanTextLength: 8 }).ok).toBe(true);
    const exact = scan('abcdefgh', { maxScanTextLength: 8 });
    expect(exact.ok).toBe(true);

    expectRefusal(scan('abcdefghi', { maxScanTextLength: 8 }), 'ScanInputBudgetExceeded');
  });

  it('refuses non-string envelope fields instead of coercing them', () => {
    expectRefusal(scanExportText({ completeness: 'complete', text: 42 }), 'ScanInputTypeInvalid');
    expectRefusal(
      scanExportText({ completeness: 42 as unknown as ScanCompleteness, text: 'clean' }),
      'ScanInputTypeInvalid',
    );
  });

  it('finds escaped-equivalent credential keys instead of trusting raw spelling', () => {
    const escapedHeader = '{"Authoriz\\u0061tion":"fake-escaped-header-value"}';
    expectFinding(scan(escapedHeader), 'scan.credential-json');

    const escapedOption = "{'api\\x4bey':'fake-escaped-option-value'}";
    expectFinding(scan(escapedOption), 'scan.credential-json');

    const escapedResult = scan(escapedHeader);
    if (escapedResult.ok) {
      expect(JSON.stringify(escapedResult.findings)).not.toContain('fake-escaped-header-value');
    }

    const escapedBenign = scan('{"total\\u0054okens":1200}');
    expect(escapedBenign.ok).toBe(true);
    if (escapedBenign.ok) {
      expect(escapedBenign.findings).toEqual([]);
    }
  });

  it('reports UTF-16 offsets into the complete text', () => {
    const prefix = '😀 ';
    const text = `${prefix}Authorization: fake-header-123456`;
    const result = scan(text);
    expect(result.ok).toBe(true);
    if (!result.ok) {
      return;
    }
    const finding = result.findings.find((item) => item.ruleId === 'scan.credential-header');
    expect(finding?.offset).toBe(text.indexOf('Authorization'));
    expect(finding?.length).toBeGreaterThan(0);
    expect(JSON.stringify(result.findings)).not.toContain('fake-header-123456');
  });

  it('bounds and flags a truncated finding set', () => {
    const text = Array.from(
      { length: 5 },
      (_value, index) => `Authorization: Bearer token${String(index).padStart(16, '0')}`,
    ).join('\n');
    const result = scan(text, { maxScanFindings: 2 });
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings.length).toBeLessThanOrEqual(2);
      expect(result.truncated).toBe(true);
    }
    expect(isCleanScanResult(result)).toBe(false);
  });

  it('is deterministic', () => {
    const text = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz';
    const first = scan(text);
    const second = scan(text);
    expect(first).toEqual(second);
  });

  it('finds JSON-quoted credential headers and options with short fake values', () => {
    const headerValue = 'fake-header-123';
    const optionValue = 'fake-option-456';
    const text = `{"Authorization":"${headerValue}","apiKey":"${optionValue}","totalTokens":1200}`;
    const result = scan(text);
    expectFinding(result, 'scan.credential-json');
    if (result.ok) {
      const jsonFindings = result.findings.filter(
        (finding) => finding.ruleId === 'scan.credential-json',
      );
      expect(jsonFindings).toHaveLength(2);
      expect(JSON.stringify(result.findings)).not.toContain(headerValue);
      expect(JSON.stringify(result.findings)).not.toContain(optionValue);
    }
    expect(isCleanScanResult(result)).toBe(false);
  });

  it('finds single-quoted credential options', () => {
    expectFinding(scan("{'apiKey':'fake-single'}"), 'scan.credential-json');
  });

  it('covers escaped quotes, backslashes and JSON whitespace in quoted values', () => {
    const secret = 'fake "quoted" \\ tail';
    const json = JSON.stringify({ Authorization: secret });
    const result = scan(json);
    expectFinding(result, 'scan.credential-json');
    if (result.ok) {
      expect(JSON.stringify(result.findings)).not.toContain('quoted');
      expect(JSON.stringify(result.findings)).not.toContain('tail');
      const finding = result.findings.find((item) => item.ruleId === 'scan.credential-json');
      expect(finding?.length).toBeGreaterThan(0);
    }

    const pretty = JSON.stringify({ apiKey: 'fake-pretty' }, null, 2);
    expectFinding(scan(pretty), 'scan.credential-json');
  });

  it('treats an unclosed quoted credential value as a finding to the end', () => {
    const text = '{"Authorization":"fake\\"still-open';
    const result = scan(text);
    expectFinding(result, 'scan.credential-json');
    if (result.ok) {
      const finding = result.findings.find((item) => item.ruleId === 'scan.credential-json');
      expect(finding?.offset).toBe(1);
      expect(finding?.length).toBe(text.length - 1);
    }
  });

  it('flags a composite credential value conservatively to the end', () => {
    const text = '{"apiKey":{"value":"fake"}}';
    const result = scan(text);
    expectFinding(result, 'scan.credential-json');
    if (result.ok) {
      const finding = result.findings.find((item) => item.ruleId === 'scan.credential-json');
      expect(finding?.length).toBe(text.length - 1);
    }
  });

  it('leaves a non-credential JSON count clean', () => {
    const result = scan('{"totalTokens":1200}');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings).toEqual([]);
    }
    expect(isCleanScanResult(result)).toBe(true);
  });

  it('handles zero and exact finding budgets', () => {
    const oneUrl = 'https://user:pass@example.com';

    const exact = scan(oneUrl, { maxScanFindings: 1 });
    expect(exact.ok).toBe(true);
    if (exact.ok) {
      expect(exact.findings).toHaveLength(1);
      expect(exact.truncated).toBe(false);
    }

    const zero = scan(oneUrl, { maxScanFindings: 0 });
    expect(zero.ok).toBe(true);
    if (zero.ok) {
      expect(zero.findings).toEqual([]);
      expect(zero.truncated).toBe(true);
    }
    expect(isCleanScanResult(zero)).toBe(false);

    const over = scan(`${oneUrl} ${oneUrl}`, { maxScanFindings: 1 });
    expect(over.ok).toBe(true);
    if (over.ok) {
      expect(over.findings).toHaveLength(1);
      expect(over.truncated).toBe(true);
    }
  });

  it('never treats a truncated result as clean', () => {
    expect(isCleanScanResult({ ok: true, findings: [], truncated: true })).toBe(false);
  });

  it('refuses null, primitive and non-envelope runtime inputs', () => {
    for (const value of [null, undefined, 42, 'complete', true, Symbol('x'), () => 1]) {
      expectRefusal(scanExportText(value), 'ScanInputTypeInvalid');
    }
  });

  it('refuses decorated arrays and exotic envelope objects', () => {
    const decorated = ['complete', 'clean'] as unknown as Record<string, unknown>;
    decorated['completeness'] = 'complete';
    decorated['text'] = 'clean';
    expectRefusal(scanExportText(decorated), 'ScanInputTypeInvalid');

    class Envelope {
      readonly completeness = 'complete';
      readonly text = 'clean';
    }
    expectRefusal(scanExportText(new Envelope()), 'ScanInputTypeInvalid');

    const date = new Date() as unknown as Record<string, unknown>;
    date['completeness'] = 'complete';
    date['text'] = 'clean';
    expectRefusal(scanExportText(date), 'ScanInputTypeInvalid');
  });

  it('does not invoke accessor envelope fields', () => {
    let calls = 0;

    const completenessEnvelope: Record<string, unknown> = {};
    Object.defineProperty(completenessEnvelope, 'completeness', {
      enumerable: true,
      get() {
        calls += 1;
        return 'complete';
      },
    });
    expectRefusal(scanExportText(completenessEnvelope), 'ScanInputTypeInvalid');
    expect(calls).toBe(0);

    const textEnvelope: Record<string, unknown> = { completeness: 'complete' };
    Object.defineProperty(textEnvelope, 'text', {
      enumerable: true,
      get() {
        calls += 1;
        return 'clean';
      },
    });
    expectRefusal(scanExportText(textEnvelope), 'ScanInputTypeInvalid');
    expect(calls).toBe(0);
  });

  it('accepts own data fields and refuses inherited-only fields', () => {
    const own = Object.create(null) as Record<string, unknown>;
    own['completeness'] = 'complete';
    own['text'] = 'clean text';
    expect(isCleanScanResult(scanExportText(own))).toBe(true);

    const inherited = Object.create({ completeness: 'complete', text: 'clean text' });
    expectRefusal(scanExportText(inherited), 'ScanInputTypeInvalid');
  });

  it('handles a 4 MiB unclosed PEM near miss linearly', () => {
    const text = '-----BEGIN PRIVATE KEY-----'.repeat(160_000);
    const result = scan(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(
        result.findings.filter((finding) => finding.ruleId === 'scan.pem-private-key'),
      ).toHaveLength(1);
      expect(result.truncated).toBe(false);
    }
    expect(isCleanScanResult(result)).toBe(false);
  }, 10_000);

  it('handles a 4 MiB URL near miss linearly', () => {
    const text = 'a.'.repeat(2_000_000);
    const result = scan(text);
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.findings).toEqual([]);
      expect(result.truncated).toBe(false);
    }
    expect(isCleanScanResult(result)).toBe(true);
  }, 10_000);
});
