/**
 * Node peer verifier (F2 Step 19).
 *
 * Node is the only runtime that exposes the connected socket address, so it
 * reports both capabilities. TLS evidence means the HTTPS driver validated the
 * certificate and hostname; this verifier never disables that check.
 *
 * Connected-address verification resolves the name through the injected
 * resolver and connects to each resolved address through the injected
 * connector. It succeeds only when the socket's `remoteAddress` equals the
 * address that was dialed. All host work is injected, so specs run offline and
 * no real DNS or socket is opened here.
 */

import { createTransportError } from '@pi-mobile/core';

import {
  PeerVerificationError,
  type PeerCapability,
  type PeerEvidence,
  type PeerVerificationRequest,
  type PeerVerifier,
} from './peer.js';

export interface NodePeerSocket {
  readonly remoteAddress: string;
}

/** Host pieces the Node verifier needs; the app passes real implementations. */
export interface NodePeerRuntime {
  /** Resolve a hostname to candidate addresses. */
  resolve(hostname: string): Promise<readonly string[]>;
  /** Connect to one address and expose the connected socket. */
  connect(address: string, port: number): Promise<NodePeerSocket>;
}

function unverifiable(): PeerVerificationError {
  return new PeerVerificationError(createTransportError('PeerUnverifiable'));
}

/** Lower-case and unwrap an IPv4-mapped IPv6 address for comparison. */
function normalizeAddress(address: string): string {
  const lower = address.toLowerCase();
  return lower.startsWith('::ffff:') && lower.includes('.') ? lower.slice('::ffff:'.length) : lower;
}

function defaultPort(request: PeerVerificationRequest): number {
  if (request.port !== null) {
    return request.port;
  }
  return request.scheme === 'https' ? 443 : 80;
}

/** The Node verifier over injected resolver/connector functions. */
export function createNodePeerVerifier(runtime: NodePeerRuntime): PeerVerifier {
  const capabilities: PeerCapability[] = ['tls', 'connected-address'];

  return {
    capabilities(): PeerCapability[] {
      return [...capabilities];
    },

    async verify(request: PeerVerificationRequest): Promise<PeerEvidence> {
      if (request.kind === 'tls') {
        return { satisfiedBy: 'tls', hostname: request.hostname };
      }
      if (request.kind === 'url-literal') {
        return { satisfiedBy: 'url-literal', address: request.hostname };
      }

      let addresses: readonly string[];
      try {
        addresses = await runtime.resolve(request.hostname);
      } catch {
        throw unverifiable();
      }
      if (addresses.length === 0) {
        throw unverifiable();
      }

      const port = defaultPort(request);
      for (const address of addresses) {
        let socket: NodePeerSocket;
        try {
          socket = await runtime.connect(address, port);
        } catch {
          continue;
        }
        if (normalizeAddress(socket.remoteAddress) === normalizeAddress(address)) {
          return {
            satisfiedBy: 'connected-address',
            hostname: request.hostname,
            address: socket.remoteAddress,
          };
        }
      }
      throw unverifiable();
    },
  };
}
