import { describe, expect, it } from 'vitest';

import { classifyEndpoint, type EndpointClassification } from '@pi-mobile/core';

function classify(url: unknown, allowLanHttp?: unknown): EndpointClassification {
  return allowLanHttp === undefined
    ? classifyEndpoint(url)
    : classifyEndpoint(url, { allowLanHttp: allowLanHttp as boolean });
}

function allows(url: unknown, allowLanHttp?: unknown): EndpointClassification {
  const endpoint = classify(url, allowLanHttp);
  expect(endpoint.decision).toBe('allow');
  return endpoint;
}

function denies(url: unknown, allowLanHttp?: unknown): EndpointClassification {
  const endpoint = classify(url, allowLanHttp);
  expect(endpoint.decision).toBe('deny');
  expect(endpoint.origin).toBeNull();
  return endpoint;
}

describe('classifyEndpoint ordered kinds', () => {
  it('invalid: malformed input is denied with no origin and never throws', () => {
    const inputs: unknown[] = [
      '',
      'not-a-url',
      'https://',
      'https:///path',
      'https:/example.com',
      'ftp://example.com',
      'http://%',
      'http://example.com:',
      'http://.',
      'http://..',
      'http://exa%00mple.com',
      42,
      null,
      undefined,
      {},
      ['https://example.com'],
    ];
    for (const input of inputs) {
      expect(() => classifyEndpoint(input)).not.toThrow();
      const endpoint = denies(input);
      expect(endpoint.kind).toBe('invalid');
      expect(endpoint.reason).toBe('malformed');
      expect(endpoint.lanConsent).toBe('not-applicable');
      expect(endpoint.warning).toBeNull();
      expect(endpoint.requiresPeerVerification).toBe(false);
    }
  });

  it('invalid: parser-repaired ambiguous syntax is denied before WHATWG repairs it', () => {
    for (const input of [
      'https://example.com\\@evil.example',
      'https://exa mple.com',
      'not a url',
      'https://example.com\n/v1',
      'https://example.com\t/v1',
      'https://example.com\u0000/v1',
      'https://example.com\u007f/v1',
    ]) {
      const endpoint = denies(input);
      expect(endpoint.kind).toBe('invalid');
      expect(endpoint.reason).toBe('ambiguous-syntax');
    }
  });

  it('credentials: any userinfo, including an empty @, is denied with no origin', () => {
    for (const input of [
      'https://@example.com',
      'https://@api.openai.com',
      'https://user@example.com',
      'https://user:pass@example.com',
      'https://:@example.com',
      'https://a@b@example.com',
      'https://user:pass@example.com:',
      'http://user:pass@192.168.1.10',
    ]) {
      const endpoint = denies(input);
      expect(endpoint.kind).toBe('credentials');
      expect(endpoint.reason).toBe('userinfo');
      expect(endpoint.requiresPeerVerification).toBe(false);
    }
    // No result field reflects the credential or the raw input.
    const text = JSON.stringify(denies('https://user:pass@api.openai.com'));
    expect(text).not.toContain('user:');
    expect(text).not.toContain('user@');
    expect(text).not.toContain('pass');
    expect(text).not.toContain('api.openai.com');
    expect(text).not.toContain('@');
  });

  it('metadata: instance-metadata literals and mapped equivalents are denied even with consent', () => {
    const inputs = [
      'http://169.254.169.254/latest/meta-data',
      'https://169.254.169.254',
      'https://100.100.100.200',
      'https://[fd00:ec2::254]',
      'http://[::ffff:169.254.169.254]',
      'http://[::ffff:a9fe:a9fe]',
      'http://[::ffff:100.100.100.200]',
      'http://[64:ff9b::a9fe:a9fe]',
      'http://[64:ff9b::6464:64c8]',
    ];
    for (const input of inputs) {
      const endpoint = denies(input, true);
      expect(endpoint.kind).toBe('metadata');
      expect(endpoint.reason).toBe('metadata-address');
    }
  });

  it('linkLocal: 169.254/16 and fe80::/10 are denied', () => {
    for (const input of ['http://169.254.1.1', 'https://[fe80::1]', 'https://[febf::1]']) {
      const endpoint = denies(input, true);
      expect(endpoint.kind).toBe('linkLocal');
      expect(endpoint.reason).toBe('link-local-address');
    }
  });

  it('loopback: allows HTTP(S) and requires peer verification', () => {
    const inputs: Array<[string, string]> = [
      ['http://127.0.0.1:1234', 'http://127.0.0.1:1234'],
      ['https://127.255.255.255', 'https://127.255.255.255'],
      ['https://[::1]:8443', 'https://[::1]:8443'],
      ['http://localhost', 'http://localhost'],
      ['https://LOCALHOST.', 'https://localhost'],
      ['http://api.localhost', 'http://api.localhost'],
      ['http://[::ffff:127.0.0.1]', 'http://[::ffff:7f00:1]'],
    ];
    for (const [input, origin] of inputs) {
      const endpoint = allows(input);
      expect(endpoint.kind).toBe('loopback');
      expect(endpoint.reason).toBe('loopback');
      expect(endpoint.origin).toBe(origin);
      expect(endpoint.lanConsent).toBe('not-applicable');
      expect(endpoint.warning).toBeNull();
      expect(endpoint.requiresPeerVerification).toBe(true);
    }
  });

  it('privateLiteral: allows HTTPS, requires explicit consent for HTTP with a warning', () => {
    const https = allows('https://192.168.1.10:1234/v1');
    expect(https).toMatchObject({
      kind: 'privateLiteral',
      reason: 'private-address',
      origin: 'https://192.168.1.10:1234',
      lanConsent: 'not-applicable',
      warning: null,
      requiresPeerVerification: false,
    });

    const denied = denies('http://192.168.1.10');
    expect(denied).toMatchObject({
      kind: 'privateLiteral',
      lanConsent: 'required',
      warning: 'lan-http',
    });

    const granted = allows('http://192.168.1.10:1234', true);
    expect(granted).toMatchObject({
      kind: 'privateLiteral',
      origin: 'http://192.168.1.10:1234',
      lanConsent: 'granted',
      warning: 'lan-http',
      requiresPeerVerification: false,
    });

    // Explicit false and a non-boolean do not grant consent.
    expect(denies('http://10.0.0.1', false).lanConsent).toBe('required');
    expect(denies('http://10.0.0.1', 'true').lanConsent).toBe('required');
    expect(denies('http://10.0.0.1', 1).lanConsent).toBe('required');

    // RFC 1918 boundaries and IPv6 ULA.
    expect(allows('https://172.16.0.1').kind).toBe('privateLiteral');
    expect(allows('https://172.31.255.254').kind).toBe('privateLiteral');
    expect(allows('https://[fc00::1]').kind).toBe('privateLiteral');
    expect(allows('https://[fd12:3456::1]').kind).toBe('privateLiteral');
    expect(allows('https://[::ffff:192.168.0.1]').kind).toBe('privateLiteral');
    expect(allows('http://[fd12:3456::1]', true).lanConsent).toBe('granted');
  });

  it('lanName: .local names use the LAN consent rule plus peer verification', () => {
    const https = allows('https://printer.local');
    expect(https).toMatchObject({
      kind: 'lanName',
      reason: 'lan-name',
      origin: 'https://printer.local',
      lanConsent: 'not-applicable',
      warning: null,
      requiresPeerVerification: true,
    });

    const denied = denies('http://printer.local');
    expect(denied).toMatchObject({ kind: 'lanName', lanConsent: 'required', warning: 'lan-http' });

    const granted = allows('http://printer.local:8080', true);
    expect(granted).toMatchObject({
      kind: 'lanName',
      origin: 'http://printer.local:8080',
      lanConsent: 'granted',
      warning: 'lan-http',
      requiresPeerVerification: true,
    });
  });

  it('ambiguousName: unqualified and LAN-like names are denied even with consent', () => {
    for (const input of [
      'http://intranet',
      'https://router',
      'https://nas.internal',
      'https://nas.lan',
      'https://nas.home',
      'https://nas.corp',
      'https://nas.home.arpa',
    ]) {
      const endpoint = denies(input, true);
      expect(endpoint.kind).toBe('ambiguousName');
      expect(endpoint.reason).toBe('ambiguous-name');
      expect(endpoint.lanConsent).toBe('not-applicable');
      expect(endpoint.warning).toBeNull();
    }
  });

  it('specialUse: literals and reserved host forms are denied even with consent', () => {
    const literalInputs = [
      'http://0.0.0.0',
      'https://100.64.0.1',
      'https://192.0.0.1',
      'https://192.0.2.1',
      'https://192.88.99.1',
      'https://198.18.0.1',
      'https://198.19.255.255',
      'https://198.51.100.5',
      'https://203.0.113.9',
      'https://224.0.0.1',
      'https://239.255.255.250',
      'https://240.0.0.1',
      'https://255.255.255.255',
      'https://[::]',
      'https://[ff02::1]',
      'https://[fec0::1]',
      'https://[2001:db8::1]',
      'https://[::7f00:1]',
      'https://[2001::1]',
      'https://[2002:c0a8:101::]',
      'https://[2001:10::1]',
    ];
    for (const input of literalInputs) {
      const endpoint = denies(input, true);
      expect(endpoint.kind).toBe('specialUse');
      expect(endpoint.reason).toBe('special-use-address');
    }

    for (const input of [
      'https://example.com',
      'https://api.example.com',
      'https://example.net',
      'https://example.org',
      'https://printer.invalid',
      'https://foo.test',
      'https://foo.onion',
      'https://site.alt',
      'https://1.0.0.127.in-addr.arpa',
      'https://home.arpa',
    ]) {
      const endpoint = denies(input, true);
      expect(endpoint.kind).toBe('specialUse');
      expect(endpoint.reason).toBe('special-use-name');
    }
  });

  it('public: HTTPS is allowed, HTTP is denied even with consent', () => {
    const name = allows('https://API.OpenAI.COM.:443/v1/chat?q=1#fragment');
    expect(name).toMatchObject({
      kind: 'public',
      reason: 'public-name',
      origin: 'https://api.openai.com',
      lanConsent: 'not-applicable',
      warning: null,
      requiresPeerVerification: true,
    });

    const literal = allows('https://8.8.8.8');
    expect(literal).toMatchObject({
      kind: 'public',
      reason: 'public-address',
      origin: 'https://8.8.8.8',
      requiresPeerVerification: false,
    });

    expect(allows('https://[2606:4700:4700::1111]')).toMatchObject({
      kind: 'public',
      reason: 'public-address',
      requiresPeerVerification: false,
    });

    const denied = denies('http://api.openai.com', true);
    expect(denied).toMatchObject({
      kind: 'public',
      reason: 'public-name',
      lanConsent: 'not-applicable',
      warning: null,
    });
    expect(denies('http://8.8.8.8', true).kind).toBe('public');
    // 172.32/12 is outside RFC 1918, so it is public (and HTTPS-only).
    expect(allows('https://172.32.0.1').kind).toBe('public');
    expect(denies('http://172.32.0.1', true).kind).toBe('public');
  });

  it('normalizes case, trailing dots, IDNs and non-default ports', () => {
    expect(allows('https://API.OpenAI.COM.:443/v1').origin).toBe('https://api.openai.com');
    expect(allows('https://api.openai.com:8443/v1').origin).toBe('https://api.openai.com:8443');
    expect(allows('HTTPS://BÜCHER.cloud/v1')).toMatchObject({
      kind: 'public',
      origin: 'https://xn--bcher-kva.cloud',
      requiresPeerVerification: true,
    });
    expect(allows('http://LOCALHOST.:8080').origin).toBe('http://localhost:8080');
  });

  it('applies IPv4 range rules to canonicalized decimal, hex and octal spellings', () => {
    expect(allows('http://0x7f.1').kind).toBe('loopback');
    expect(allows('http://0177.0.0.1').kind).toBe('loopback');
    expect(allows('http://2130706433').kind).toBe('loopback');
    expect(allows('http://127.1').origin).toBe('http://127.0.0.1');
    expect(denies('http://0xa9fea9fe', true).kind).toBe('metadata');
    expect(denies('http://0xc0a80101', false).kind).toBe('privateLiteral');
    expect(allows('http://0xc0a80101', true)).toMatchObject({
      kind: 'privateLiteral',
      lanConsent: 'granted',
      origin: 'http://192.168.1.1',
    });
  });

  it('C8 literal display-only case: https://api.example.com stays denied as a connection target', () => {
    // Offline display-only case for owner disposition: the literal C8 display
    // example is plain accessible text a UI could show, never an authorization
    // or a classified origin. The classifier negative test stays intact.
    const c8LiteralDisplayExample = 'https://api.example.com';
    expect(c8LiteralDisplayExample).toBe('https://api.example.com');
    const endpoint = denies(c8LiteralDisplayExample, true);
    expect(endpoint).toMatchObject({
      kind: 'specialUse',
      reason: 'special-use-name',
      decision: 'deny',
      origin: null,
    });
  });

  it('the only displayable URL is the canonical origin', () => {
    const allowed = allows('https://api.openai.com:8443/v1?x=1#fragment');
    expect(allowed.origin).toBe('https://api.openai.com:8443');
    const parsed = new URL(allowed.origin as string);
    expect(parsed.pathname).toBe('/');
    expect(parsed.search).toBe('');
    expect(parsed.hash).toBe('');
    expect(allowed.origin).not.toContain('@');
    expect(allowed.origin).not.toContain('?');
    expect(allowed.origin).not.toContain('#');
  });
});
