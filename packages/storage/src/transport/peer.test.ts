import { describe, expect, it } from 'vitest';

import { classifyEndpoint, createTransportError, type TransportError } from '@pi-mobile/core';

import {
  PeerVerificationError,
  authorizePeerConnection,
  type PeerCapability,
  type PeerEvidence,
  type PeerPolicyResult,
  type PeerVerificationRequest,
  type PeerVerifier,
} from './peer.js';
import { createNodePeerVerifier } from './node-peer.js';
import { createWebPeerVerifier } from './web-peer.js';
import { createExpoPeerVerifier } from './expo-peer.js';

type RuntimeName = 'node' | 'web' | 'expo';

interface FakeVerifier {
  readonly verifier: PeerVerifier;
  readonly calls: PeerVerificationRequest[];
}

function fakeVerifier(
  capabilities: PeerCapability[],
  evidence?: (request: PeerVerificationRequest) => PeerEvidence,
): FakeVerifier {
  const calls: PeerVerificationRequest[] = [];
  return {
    calls,
    verifier: {
      capabilities: () => [...capabilities],
      async verify(request: PeerVerificationRequest): Promise<PeerEvidence> {
        calls.push(request);
        if (evidence !== undefined) {
          return evidence(request);
        }
        return request.kind === 'tls'
          ? { satisfiedBy: 'tls', hostname: request.hostname }
          : { satisfiedBy: 'connected-address', hostname: request.hostname, address: '127.0.0.1' };
      },
    },
  };
}

interface NodeRuntimeLog {
  readonly resolves: string[];
  readonly connects: string[];
}

function nodeVerifier(log?: NodeRuntimeLog): PeerVerifier {
  return createNodePeerVerifier({
    async resolve(hostname: string): Promise<readonly string[]> {
      log?.resolves.push(hostname);
      if (hostname === 'localhost') {
        return ['127.0.0.1', '::1'];
      }
      if (hostname.endsWith('.local')) {
        return ['192.168.1.50'];
      }
      return ['93.184.216.34'];
    },
    async connect(address: string): Promise<{ remoteAddress: string }> {
      log?.connects.push(address);
      return { remoteAddress: address };
    },
  });
}

function runtimeVerifier(name: RuntimeName): PeerVerifier {
  if (name === 'node') {
    return nodeVerifier();
  }
  if (name === 'web') {
    return createWebPeerVerifier();
  }
  return createExpoPeerVerifier();
}

function decide(
  baseUrl: string,
  consent: boolean,
  verifier: PeerVerifier,
  path = '/v1/models',
): Promise<PeerPolicyResult> {
  return authorizePeerConnection({
    classification: classifyEndpoint(baseUrl, { allowLanHttp: consent }),
    requestUrl: `${baseUrl}${path}`,
    verifier,
  });
}

function outcome(result: PeerPolicyResult): string {
  return result.ok ? result.evidence.satisfiedBy : result.error.code;
}

function evidence(result: PeerPolicyResult): PeerEvidence {
  if (!result.ok) {
    throw new Error(`expected an allowance, got ${result.error.code}`);
  }
  return result.evidence;
}

interface MatrixRow {
  readonly cell: string;
  readonly baseUrl: string;
  readonly consent?: boolean;
  readonly expected: Readonly<Record<RuntimeName, string>>;
}

/**
 * Every row of the plan's classification × runtime table. `tls` means TLS
 * certificate + hostname validation, `url-literal` the parsed URL address,
 * `connected-address` an observed socket, and `PeerUnverifiable` /
 * `EndpointDenied` the two refusals.
 */
const MATRIX: readonly MatrixRow[] = [
  {
    cell: 'loopback HTTPS',
    baseUrl: 'https://127.0.0.1:8443',
    expected: { node: 'tls', web: 'tls', expo: 'tls' },
  },
  {
    cell: 'loopback HTTP, literal 127.0.0.1',
    baseUrl: 'http://127.0.0.1:1234',
    expected: { node: 'url-literal', web: 'url-literal', expo: 'url-literal' },
  },
  {
    cell: 'loopback HTTP, literal [::1]',
    baseUrl: 'http://[::1]:1234',
    expected: { node: 'url-literal', web: 'url-literal', expo: 'url-literal' },
  },
  {
    cell: 'loopback HTTP, localhost name',
    baseUrl: 'http://localhost:1234',
    expected: {
      node: 'connected-address',
      web: 'PeerUnverifiable',
      expo: 'PeerUnverifiable',
    },
  },
  {
    cell: 'privateLiteral HTTPS',
    baseUrl: 'https://192.168.1.10:1234',
    expected: { node: 'tls', web: 'tls', expo: 'tls' },
  },
  {
    cell: 'privateLiteral HTTP + consent',
    baseUrl: 'http://192.168.1.10:1234',
    consent: true,
    expected: { node: 'url-literal', web: 'url-literal', expo: 'url-literal' },
  },
  {
    cell: 'lanName HTTPS',
    baseUrl: 'https://printer.local:8443',
    expected: { node: 'tls', web: 'tls', expo: 'tls' },
  },
  {
    cell: 'lanName HTTP + consent',
    baseUrl: 'http://printer.local:1234',
    consent: true,
    expected: {
      node: 'connected-address',
      web: 'PeerUnverifiable',
      expo: 'PeerUnverifiable',
    },
  },
  {
    cell: 'public name HTTPS',
    baseUrl: 'https://api.openai.com/v1',
    expected: { node: 'tls', web: 'tls', expo: 'tls' },
  },
  {
    cell: 'public literal HTTPS',
    baseUrl: 'https://8.8.8.8',
    expected: { node: 'tls', web: 'tls', expo: 'tls' },
  },
  {
    cell: 'public HTTP',
    baseUrl: 'http://api.openai.com',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'ambiguousName',
    baseUrl: 'http://foo.internal',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'specialUse',
    baseUrl: 'http://example.com',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'metadata',
    baseUrl: 'http://169.254.169.254/latest',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'linkLocal',
    baseUrl: 'http://169.254.1.1',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'invalid',
    baseUrl: 'http://',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
  {
    cell: 'credentials',
    baseUrl: 'http://user:pass@example.com',
    expected: { node: 'EndpointDenied', web: 'EndpointDenied', expo: 'EndpointDenied' },
  },
];

describe('classification x runtime matrix', () => {
  it.each(MATRIX)('$cell', async (row) => {
    for (const name of ['node', 'web', 'expo'] as const) {
      const result = await decide(row.baseUrl, row.consent ?? false, runtimeVerifier(name));
      expect(outcome(result), `${row.cell} on ${name}`).toBe(row.expected[name]);
    }
  });

  it('reports exactly the documented capability sets', () => {
    expect(nodeVerifier().capabilities()).toEqual(['tls', 'connected-address']);
    expect(createWebPeerVerifier().capabilities()).toEqual(['tls']);
    expect(createExpoPeerVerifier().capabilities()).toEqual(['tls']);
  });

  it('returns the parsed literal as evidence for loopback and private literals', async () => {
    for (const [url, address] of [
      ['http://127.0.0.1:1234', '127.0.0.1'],
      ['http://[::1]:1234', '::1'],
      ['http://192.168.1.10:1234', '192.168.1.10'],
    ] as const) {
      const result = await decide(url, url.includes('192.168'), runtimeVerifier('web'));
      expect(evidence(result)).toEqual({ satisfiedBy: 'url-literal', address });
    }
  });

  it('reports TLS evidence with the canonical hostname', async () => {
    const result = await decide('https://printer.local:8443', false, runtimeVerifier('web'));
    expect(evidence(result)).toEqual({ satisfiedBy: 'tls', hostname: 'printer.local' });
  });

  it('reports the address the Node socket actually observed', async () => {
    const log: NodeRuntimeLog = { resolves: [], connects: [] };
    const result = await decide('http://localhost:1234', false, nodeVerifier(log));

    expect(evidence(result)).toEqual({
      satisfiedBy: 'connected-address',
      hostname: 'localhost',
      address: '127.0.0.1',
    });
    expect(log.resolves).toEqual(['localhost']);
    expect(log.connects).toEqual(['127.0.0.1']);
  });
});

describe('literal-IP URLs consult the verifier before dispatch', () => {
  it('asks the verifier for url-literal evidence on loopback HTTP', async () => {
    const fake = fakeVerifier(['tls', 'connected-address'], (request) => ({
      satisfiedBy: 'url-literal',
      address: request.hostname,
    }));
    const result = await decide('http://127.0.0.1:1234', false, fake.verifier);

    expect(evidence(result)).toEqual({ satisfiedBy: 'url-literal', address: '127.0.0.1' });
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0]).toMatchObject({
      url: 'http://127.0.0.1:1234/v1/models',
      scheme: 'http',
      hostname: '127.0.0.1',
      port: 1234,
      kind: 'url-literal',
    });
  });

  it('pins a consented private literal without resolving a name', async () => {
    const log: NodeRuntimeLog = { resolves: [], connects: [] };
    const result = await decide('http://192.168.1.10:1234', true, nodeVerifier(log));

    expect(evidence(result)).toEqual({ satisfiedBy: 'url-literal', address: '192.168.1.10' });
    expect(log.resolves).toEqual([]);
    expect(log.connects).toEqual([]);
  });

  it('refuses Web mixed content for a literal HTTP peer before dispatch', async () => {
    const result = await decide(
      'http://127.0.0.1:1234',
      false,
      createWebPeerVerifier({ secureContext: true }),
    );
    expect(outcome(result)).toBe('MixedContent');
  });

  it('refuses Expo cleartext-blocked literal HTTP before dispatch', async () => {
    const result = await decide(
      'http://127.0.0.1:1234',
      false,
      createExpoPeerVerifier({ cleartextPermitted: false }),
    );
    expect(outcome(result)).toBe('PlatformBlocked');
  });

  it('refuses url-literal evidence for a different address', async () => {
    const fake = fakeVerifier(['tls'], () => ({
      satisfiedBy: 'url-literal',
      address: '10.0.0.1',
    }));
    const result = await decide('http://127.0.0.1:1234', false, fake.verifier);
    expect(outcome(result)).toBe('PeerUnverifiable');
  });
});

describe('refusals decide before send and claim nothing', () => {
  it('refuses a named HTTP peer without connected-address before calling verify', async () => {
    const fake = fakeVerifier(['tls']);
    const result = await decide('http://localhost:1234', false, fake.verifier);

    expect(result).toEqual({
      ok: false,
      error: createTransportError('PeerUnverifiable'),
    });
    expect(fake.calls).toEqual([]);
  });

  it('refuses HTTPS when the runtime cannot verify TLS', async () => {
    const fake = fakeVerifier([]);
    const result = await decide('https://api.openai.com/v1', false, fake.verifier);

    expect(outcome(result)).toBe('PeerUnverifiable');
    expect(fake.calls).toEqual([]);
  });

  it('does not accept TLS evidence for a connected-address request', async () => {
    const fake = fakeVerifier(['connected-address'], (request) => ({
      satisfiedBy: 'tls',
      hostname: request.hostname,
    }));
    const result = await decide('http://localhost:1234', false, fake.verifier);

    expect(outcome(result)).toBe('PeerUnverifiable');
    expect(JSON.stringify(result)).not.toContain('"satisfiedBy":"tls"');
  });

  it('does not accept connected-address evidence for another hostname', async () => {
    const fake = fakeVerifier(['connected-address'], (request) => ({
      satisfiedBy: 'connected-address',
      hostname: `${request.hostname}.evil.test`,
      address: '127.0.0.1',
    }));
    const result = await decide('http://localhost:1234', false, fake.verifier);

    expect(outcome(result)).toBe('PeerUnverifiable');
  });

  it('does not forward a verifier raw error message', async () => {
    const verifier: PeerVerifier = {
      capabilities: () => ['tls'],
      async verify(): Promise<PeerEvidence> {
        throw new Error('socket to secret-host.example failed');
      },
    };
    const result = await decide('https://api.openai.com/v1', false, verifier);

    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toEqual(createTransportError('PeerUnverifiable'));
      expect(result.error.message).not.toContain('secret-host');
    }
  });

  it('keeps a typed platform refusal instead of flattening it', async () => {
    const verifier: PeerVerifier = {
      capabilities: () => ['tls'],
      async verify(): Promise<PeerEvidence> {
        throw new PeerVerificationError(createTransportError('MixedContent'));
      },
    };
    const result = await decide('https://api.openai.com/v1', false, verifier);

    expect(outcome(result)).toBe('MixedContent');
  });

  it('refuses a request URL outside the classified origin', async () => {
    const result = await authorizePeerConnection({
      classification: classifyEndpoint('https://api.openai.com/v1'),
      requestUrl: 'https://api.openai.com.evil.test/v1/models',
      verifier: runtimeVerifier('web'),
    });

    expect(outcome(result)).toBe('EndpointDenied');
  });

  it('refuses a denied classification before reading capabilities', async () => {
    const fake = fakeVerifier(['tls', 'connected-address']);
    const result = await decide('http://169.254.169.254/latest', false, fake.verifier);

    expect(outcome(result)).toBe('EndpointDenied');
    expect(fake.calls).toEqual([]);
  });
});

describe('Node connected-address verifier', () => {
  it('refuses when resolution is empty', async () => {
    const verifier = createNodePeerVerifier({
      async resolve(): Promise<readonly string[]> {
        return [];
      },
      async connect(): Promise<{ remoteAddress: string }> {
        throw new Error('must not connect');
      },
    });
    const result = await decide('http://localhost:1234', false, verifier);

    expect(outcome(result)).toBe('PeerUnverifiable');
  });

  it('refuses when the socket address does not match the dialed address', async () => {
    const verifier = createNodePeerVerifier({
      async resolve(): Promise<readonly string[]> {
        return ['127.0.0.1'];
      },
      async connect(): Promise<{ remoteAddress: string }> {
        return { remoteAddress: '10.0.0.1' };
      },
    });
    const result = await decide('http://localhost:1234', false, verifier);

    expect(outcome(result)).toBe('PeerUnverifiable');
  });

  it('tries the next resolved address after a failed connection', async () => {
    const verifier = createNodePeerVerifier({
      async resolve(): Promise<readonly string[]> {
        return ['::1', '127.0.0.1'];
      },
      async connect(address: string): Promise<{ remoteAddress: string }> {
        if (address === '::1') {
          throw new Error('unreachable');
        }
        return { remoteAddress: address };
      },
    });
    const result = await decide('http://localhost:1234', false, verifier);

    expect(evidence(result)).toEqual({
      satisfiedBy: 'connected-address',
      hostname: 'localhost',
      address: '127.0.0.1',
    });
  });

  it('refuses a resolver failure without forwarding its message', async () => {
    const verifier = createNodePeerVerifier({
      async resolve(): Promise<readonly string[]> {
        throw new Error('dns secret-host failed');
      },
      async connect(): Promise<{ remoteAddress: string }> {
        throw new Error('must not connect');
      },
    });
    const result = await decide('http://localhost:1234', false, verifier);

    expect(result).toEqual({
      ok: false,
      error: createTransportError('PeerUnverifiable'),
    });
    expect(JSON.stringify(result)).not.toContain('secret-host');
  });
});

describe('Web and Expo platform verifiers', () => {
  it('Web refuses a connected-address request it cannot observe', async () => {
    const verifier = createWebPeerVerifier();
    await expect(
      verifier.verify({
        url: 'http://localhost:1234/v1/models',
        scheme: 'http',
        hostname: 'localhost',
        port: 1234,
        kind: 'connected-address',
      }),
    ).rejects.toMatchObject({ error: { code: 'PeerUnverifiable' } });
  });

  it('Web refuses mixed content on a secure page', async () => {
    const verifier = createWebPeerVerifier({ secureContext: true });
    await expect(
      verifier.verify({
        url: 'http://127.0.0.1:1234/v1/models',
        scheme: 'http',
        hostname: '127.0.0.1',
        port: 1234,
        kind: 'tls',
      }),
    ).rejects.toMatchObject({ error: { code: 'MixedContent' } });
  });

  it('Expo refuses a connected-address request it cannot observe', async () => {
    const verifier = createExpoPeerVerifier();
    await expect(
      verifier.verify({
        url: 'http://printer.local:1234/v1/models',
        scheme: 'http',
        hostname: 'printer.local',
        port: 1234,
        kind: 'connected-address',
      }),
    ).rejects.toMatchObject({ error: { code: 'PeerUnverifiable' } });
  });

  it('Expo refuses cleartext when the platform does not permit it', async () => {
    const verifier = createExpoPeerVerifier({ cleartextPermitted: false });
    await expect(
      verifier.verify({
        url: 'http://printer.local:1234/v1/models',
        scheme: 'http',
        hostname: 'printer.local',
        port: 1234,
        kind: 'tls',
      }),
    ).rejects.toMatchObject({ error: { code: 'PlatformBlocked' } });
  });

  it('Web and Expo return TLS evidence when the platform allows it', async () => {
    for (const verifier of [
      createWebPeerVerifier({ secureContext: true }),
      createExpoPeerVerifier({ cleartextPermitted: true }),
    ]) {
      await expect(
        verifier.verify({
          url: 'https://api.openai.com/v1/models',
          scheme: 'https',
          hostname: 'api.openai.com',
          port: null,
          kind: 'tls',
        }),
      ).resolves.toEqual({ satisfiedBy: 'tls', hostname: 'api.openai.com' });
    }
  });
});

describe('typed refusal shape', () => {
  it('carries only the fixed code and message, never a host or secret', async () => {
    const result = await decide('http://localhost:1234', false, createWebPeerVerifier());
    expect(result.ok).toBe(false);
    if (!result.ok) {
      const error: TransportError = result.error;
      expect(error).toEqual(createTransportError('PeerUnverifiable'));
      expect(JSON.stringify(result)).not.toContain('localhost');
    }
  });
});
