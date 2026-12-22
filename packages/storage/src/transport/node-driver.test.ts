/**
 * Offline specs for the Node connection driver (F2 Step 21).
 *
 * The happy path is a real loopback `node:http` server; the address-mismatch
 * refusal injects a scripted request so no second socket is needed. No
 * external network, TLS certificate trick or disabled certificate check is
 * involved anywhere.
 */

import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { describe, expect, it } from 'vitest';

import {
  createNodeConnectionDriver,
  type NodeDriverIncomingMessage,
  type NodeDriverRequest,
  type NodeDriverRequestOptions,
  type NodeRequestFactory,
} from './node-driver.js';
import type { AbortSignalLike, DriverResponse } from './types.js';

function idleSignal(): AbortSignalLike {
  return {
    aborted: false,
    addEventListener(): void {
      // Nothing aborts in these specs.
    },
    removeEventListener(): void {
      // Nothing aborts in these specs.
    },
  };
}

function normalizeAddress(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith('::ffff:') ? lower.slice('::ffff:'.length) : lower;
}

async function readAll(response: DriverResponse): Promise<string> {
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  for (;;) {
    const chunk = await reader.read();
    if (chunk.done) {
      break;
    }
    chunks.push(chunk.value);
  }
  const total = chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0);
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

async function listen(): Promise<{ close(): Promise<void>; port: number }> {
  const server = createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/plain' });
    response.end('ok');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  return {
    port: address.port,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** A request whose response carries a scripted socket address. */
class ScriptedRequest implements NodeDriverRequest {
  readonly #message: NodeDriverIncomingMessage;
  #respond: ((message: NodeDriverIncomingMessage) => void) | null = null;

  constructor(message: NodeDriverIncomingMessage) {
    this.#message = message;
  }

  onResponse(listener: (message: NodeDriverIncomingMessage) => void): void {
    this.#respond = listener;
  }

  onError(): void {
    // The scripted request never errors.
  }

  end(): void {
    queueMicrotask(() => this.#respond?.(this.#message));
  }

  destroy(): void {
    // Nothing to release.
  }
}

function scriptedMessage(remoteAddress: string): NodeDriverIncomingMessage {
  return {
    statusCode: 200,
    headers: {},
    socket: { remoteAddress },
    [Symbol.asyncIterator]() {
      return {
        async next() {
          return { done: true, value: undefined };
        },
      };
    },
    destroy() {
      // Nothing to release.
    },
  };
}

describe('createNodeConnectionDriver', () => {
  it('pins the lookup to the resolved address and reports the connected socket', async () => {
    const server = await listen();
    const resolved: string[] = [];
    const driver = createNodeConnectionDriver({
      async resolve(hostname: string): Promise<readonly string[]> {
        resolved.push(hostname);
        // `pinned.test` does not exist: only the pinned lookup can connect.
        return ['127.0.0.1'];
      },
    });

    try {
      const response = await driver.open(
        { url: `http://pinned.test:${server.port}/v1/models`, method: 'GET', headers: {} },
        idleSignal(),
      );

      expect(resolved).toEqual(['pinned.test']);
      expect(response.status).toBe(200);
      expect(response.peerEvidence.satisfiedBy).toBe('connected-address');
      if (response.peerEvidence.satisfiedBy === 'connected-address') {
        expect(response.peerEvidence.hostname).toBe('pinned.test');
        expect(normalizeAddress(response.peerEvidence.address)).toBe('127.0.0.1');
      }
      await expect(readAll(response)).resolves.toBe('ok');
    } finally {
      await server.close();
    }
  });

  it('refuses when the connected socket address differs from the pinned address', async () => {
    let requested: NodeDriverRequestOptions | undefined;
    const request: NodeRequestFactory = (options) => {
      requested = options;
      return new ScriptedRequest(scriptedMessage('10.0.0.9'));
    };
    const driver = createNodeConnectionDriver({
      resolve: async () => ['127.0.0.1'],
      request,
    });

    await expect(
      driver.open(
        { url: 'http://pinned.test:8080/v1/models', method: 'GET', headers: {} },
        idleSignal(),
      ),
    ).rejects.toMatchObject({ error: { code: 'PeerUnverifiable' } });

    expect(requested?.lookup).toBeDefined();
  });

  it('reports TLS evidence for HTTPS without claiming a socket address', async () => {
    const driver = createNodeConnectionDriver({
      resolve: async () => ['127.0.0.1'],
      request: () => new ScriptedRequest(scriptedMessage('127.0.0.1')),
    });

    const response = await driver.open(
      { url: 'https://secure.test/v1/models', method: 'GET', headers: {} },
      idleSignal(),
    );

    expect(response.peerEvidence).toEqual({ satisfiedBy: 'tls', hostname: 'secure.test' });
  });
});
