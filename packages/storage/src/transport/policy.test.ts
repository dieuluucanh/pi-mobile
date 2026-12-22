import { describe, expect, it } from 'vitest';

import {
  classifyEndpoint,
  type EndpointClassification,
  type ProviderDocument,
} from '@pi-mobile/core';

import {
  authorizeTransportRequest,
  authorizeTransportResponse,
  type TransportPolicyResult,
} from './policy.js';

function providerDocument(patch: Partial<ProviderDocument> = {}): ProviderDocument {
  return {
    id: 'provider-a',
    name: 'Provider A',
    baseUrl: 'https://api.openai.com/v1',
    api: 'openai-completions',
    allowLanHttp: false,
    ...patch,
  };
}

function classificationOf(baseUrl: string, allowLanHttp = false): EndpointClassification {
  return classifyEndpoint(baseUrl, { allowLanHttp });
}

/** The refusal code, or `allowed` for a successful gate result. */
function outcome(result: TransportPolicyResult): string {
  return result.ok ? 'allowed' : result.error.code;
}

describe('authorizeTransportRequest', () => {
  it('allows a same-origin request and returns the displayable origin', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com/v1/chat/completions?stream=true',
      provider: providerDocument(),
    });

    expect(result).toEqual({ ok: true, origin: 'https://api.openai.com' });
  });

  it('keeps an explicit non-default port in the displayed origin', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://127.0.0.1:8443/v1'),
      requestUrl: 'https://127.0.0.1:8443/v1/messages',
      provider: providerDocument({ baseUrl: 'https://127.0.0.1:8443/v1' }),
    });

    expect(result).toEqual({ ok: true, origin: 'https://127.0.0.1:8443' });
  });

  it('allows consented LAN HTTP only when the same record grants it', () => {
    const provider = providerDocument({
      baseUrl: 'http://192.168.1.10:1234',
      allowLanHttp: true,
    });
    const result = authorizeTransportRequest({
      classification: classificationOf(provider.baseUrl, true),
      requestUrl: 'http://192.168.1.10:1234/v1/models',
      provider,
    });

    expect(result).toEqual({ ok: true, origin: 'http://192.168.1.10:1234' });
  });

  it('refuses a denied F0 classification', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('http://169.254.169.254/latest/meta-data'),
      requestUrl: 'http://169.254.169.254/latest/meta-data',
      provider: providerDocument({ baseUrl: 'http://169.254.169.254/latest/meta-data' }),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a classification that does not pair with the provider record', () => {
    const provider = providerDocument({ baseUrl: 'https://api.openai.com/v1' });
    const result = authorizeTransportRequest({
      classification: classificationOf('https://127.0.0.1:8443/v1'),
      requestUrl: 'https://127.0.0.1:8443/v1/models',
      provider,
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a different host', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com.evil.test/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a different port', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com:8443/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a different scheme', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'http://api.openai.com/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('keeps a traversal-shaped path on the classified origin', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com/..//evil.test/v1/models',
      provider: providerDocument(),
    });

    expect(result).toEqual({ ok: true, origin: 'https://api.openai.com' });
  });

  it('does not let a query string change the origin', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com/v1?next=https://evil.test',
      provider: providerDocument(),
    });

    expect(result).toEqual({ ok: true, origin: 'https://api.openai.com' });
  });

  it('refuses literal userinfo', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://user:pass@api.openai.com/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses empty userinfo', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://@api.openai.com/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses an ambiguous backslash authority', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com\\@evil.test/v1/models',
      provider: providerDocument(),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses an HTTPS to HTTP downgrade', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('https://127.0.0.1:8443/v1'),
      requestUrl: 'http://127.0.0.1:8443/v1/models',
      provider: providerDocument({ baseUrl: 'https://127.0.0.1:8443/v1' }),
    });

    expect(outcome(result)).toBe('MixedContent');
  });

  it('refuses a consented LAN HTTP downgrade', () => {
    const provider = providerDocument({ baseUrl: 'https://192.168.1.10', allowLanHttp: true });
    const result = authorizeTransportRequest({
      classification: classificationOf(provider.baseUrl, true),
      requestUrl: 'http://192.168.1.10/v1/models',
      provider,
    });

    expect(outcome(result)).toBe('MixedContent');
  });

  it('refuses an HTTP to HTTPS origin change even though it upgrades', () => {
    const provider = providerDocument({ baseUrl: 'http://192.168.1.10', allowLanHttp: true });
    const result = authorizeTransportRequest({
      classification: classificationOf(provider.baseUrl, true),
      requestUrl: 'https://192.168.1.10/v1/models',
      provider,
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a granted classification reused with a record that grants nothing', () => {
    const result = authorizeTransportRequest({
      classification: classificationOf('http://192.168.1.10', true),
      requestUrl: 'http://192.168.1.10/v1/models',
      provider: providerDocument({ baseUrl: 'http://192.168.1.10', allowLanHttp: false }),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses request-URL consent that the record does not grant', () => {
    const provider = providerDocument({ baseUrl: 'http://192.168.1.10', allowLanHttp: true });
    const result = authorizeTransportRequest({
      classification: classificationOf(provider.baseUrl, true),
      requestUrl: 'http://192.168.1.10/v1/models',
      provider: { ...provider, allowLanHttp: false },
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('does not echo the URL or a credential in a refusal', () => {
    const secret = 'sk-fake-policy-secret';
    const result = authorizeTransportRequest({
      classification: classificationOf('https://api.openai.com/v1'),
      requestUrl: `https://user:${secret}@api.openai.com/v1/models`,
      provider: providerDocument(),
    });

    expect(result.ok).toBe(false);
    const serialized = JSON.stringify(result);
    expect(serialized).not.toContain(secret);
    expect(serialized).not.toContain('api.openai.com');
    expect(serialized).toEqual(
      JSON.stringify({
        ok: false,
        error: { code: 'EndpointDenied', message: 'The endpoint is not allowed.' },
      }),
    );
  });
});

describe('authorizeTransportResponse', () => {
  it.each([300, 301, 302, 303, 304, 307, 308])('refuses the 3xx status %i', (status) => {
    const error = authorizeTransportResponse(status);

    expect(error).toEqual({
      code: 'RedirectRefused',
      message: 'The provider redirected the request; redirects are refused.',
    });
  });

  it('refuses a same-origin redirect because Location is never an input', () => {
    // The API has no Location parameter and no return value that could carry
    // one; a 302 to the same origin is refused exactly like a cross-origin one.
    expect(authorizeTransportResponse(302)?.code).toBe('RedirectRefused');
  });

  it.each([200, 201, 204, 400, 401, 404, 500])('accepts the non-3xx status %i', (status) => {
    expect(authorizeTransportResponse(status)).toBeNull();
  });

  it('does not treat a non-integer 3xx-shaped value as a redirect', () => {
    expect(authorizeTransportResponse(302.5)).toBeNull();
  });
});
