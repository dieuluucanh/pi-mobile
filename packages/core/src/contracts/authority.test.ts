import { describe, expect, it } from 'vitest';

import { formatContractError, type ContractResult } from '@pi-mobile/core';

import { readProviderAuthority, type ProviderAuthority } from './authority.js';

function valueOf(result: ContractResult<ProviderAuthority>): ProviderAuthority {
  if (!result.ok) {
    throw new Error(formatContractError(result.error));
  }
  return result.value;
}

function errorOf(result: ContractResult<ProviderAuthority>) {
  if (result.ok) {
    throw new Error('expected a refusal');
  }
  return result.error;
}

describe('readProviderAuthority', () => {
  it('returns a canonical credential-free origin', () => {
    const authority = valueOf(
      readProviderAuthority('HTTPS://Example.COM:8443/v1/chat?x=1#fragment'),
    );
    expect(authority).toEqual({
      scheme: 'https',
      hostname: 'example.com',
      hostKind: 'name',
      port: 8443,
      origin: 'https://example.com:8443',
    });
  });

  it('drops default ports and trailing host dots without leaking path/query', () => {
    expect(valueOf(readProviderAuthority('https://example.com.:443/v1?q=1'))).toEqual({
      scheme: 'https',
      hostname: 'example.com',
      hostKind: 'name',
      port: null,
      origin: 'https://example.com',
    });
    expect(valueOf(readProviderAuthority('http://example.com:80')).origin).toBe(
      'http://example.com',
    );
  });

  it('recognizes IPv4, mapped numeric forms and IPv6 literals', () => {
    expect(valueOf(readProviderAuthority('http://127.0.0.1:1234'))).toMatchObject({
      hostname: '127.0.0.1',
      hostKind: 'ipv4',
      origin: 'http://127.0.0.1:1234',
    });
    // WHATWG normalizes the legacy numeric spelling before classification.
    expect(valueOf(readProviderAuthority('http://0x7f.1/'))).toMatchObject({
      hostname: '127.0.0.1',
      hostKind: 'ipv4',
    });
    expect(valueOf(readProviderAuthority('http://[::1]:8080/v1'))).toEqual({
      scheme: 'http',
      hostname: '::1',
      hostKind: 'ipv6',
      port: 8080,
      origin: 'http://[::1]:8080',
    });
  });

  it('normalizes IDNs to their ASCII form', () => {
    const authority = valueOf(readProviderAuthority('https://bücher.example/v1'));
    expect(authority.hostKind).toBe('name');
    expect(authority.hostname).toMatch(/^xn--/);
    expect(authority.origin).toBe(`https://${authority.hostname}`);
  });

  it('refuses empty and non-empty userinfo before WHATWG can erase it', () => {
    for (const url of [
      'https://@example.com',
      'https://user@example.com',
      'https://user:pass@example.com',
      'https://:@example.com',
      'https://a@b@example.com',
      'https://user:pass@example.com:',
      'https://@example.com:',
    ]) {
      const error = errorOf(readProviderAuthority(url));
      expect(error.code).toBe('ProviderUrlUserinfo');
      expect(error.detail).toBe('userinfo');
      expect(error.path).toEqual([]);
      const formatted = formatContractError(error);
      expect(formatted.toLowerCase()).not.toContain('user:');
      expect(formatted.toLowerCase()).not.toContain('user@');
      expect(formatted).not.toContain('pass');
      expect(formatted).not.toContain('example.com');
      expect(formatted).not.toContain('@');
      expect(formatted).not.toContain(url);
    }
  });

  it('places the userinfo refusal at the caller path', () => {
    const error = errorOf(
      readProviderAuthority('https://user:pass@example.com', {
        path: ['providers', 1, 'baseUrl'],
      }),
    );
    expect(error.code).toBe('ProviderUrlUserinfo');
    expect(error.path).toEqual(['providers', 1, 'baseUrl']);
  });

  it('refuses parser-repaired ambiguous syntax', () => {
    for (const url of [
      'https://example.com\\@evil.example',
      'https://exa mple.com',
      'https://example.com\n/v1',
      'https://example.com\t/v1',
      'https://example.com\u0000/v1',
    ]) {
      expect(errorOf(readProviderAuthority(url)).code).toBe('ProviderUrlAmbiguous');
    }
  });

  it('refuses unsupported schemes, missing authority, unparseable ports and non-strings', () => {
    expect(errorOf(readProviderAuthority('ftp://example.com')).detail).toBe('scheme');
    expect(errorOf(readProviderAuthority('https:/example.com')).detail).toBe('authority');
    expect(errorOf(readProviderAuthority('https:///path')).detail).toBe('authority');
    expect(errorOf(readProviderAuthority('https://example.com:99999')).detail).toBe('authority');
    expect(errorOf(readProviderAuthority(42)).detail).toBe('not-a-string');
    expect(errorOf(readProviderAuthority(undefined)).detail).toBe('not-a-string');
  });

  it('applies the shared string budget before parsing', () => {
    const error = errorOf(
      readProviderAuthority('https://example.com', { budget: { maxStringLength: 5 } }),
    );
    expect(error.code).toBe('ProviderUrlInvalid');
    expect(error.detail).toBe('length');
  });

  it('never throws for arbitrary strings', () => {
    const inputs = [
      '',
      ':',
      '://',
      'https://',
      'https://[::1',
      'http://%',
      'http://example.com:',
      'http://.',
      'http://..',
      'http://exa%00mple.com',
      'not a url',
    ];
    for (const input of inputs) {
      expect(() => readProviderAuthority(input)).not.toThrow();
      expect(readProviderAuthority(input).ok).toBe(false);
    }
  });
});
