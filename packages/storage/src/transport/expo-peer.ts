/**
 * Expo peer verifier (F2 Step 19).
 *
 * React Native's fetch exposes no peer address, so Expo reports `tls` only.
 * TLS evidence means the native stack validated the certificate and hostname;
 * this verifier never disables that check.
 *
 * Cleartext HTTP may be refused by the OS/app transport policy. That is a
 * platform refusal, not a policy change: when the runtime says cleartext is not
 * permitted, an HTTP request is refused with the typed `PlatformBlocked`
 * failure (the visible consent warning belongs to the app shell).
 */

import { createTransportError } from '@pi-mobile/core';

import {
  PeerVerificationError,
  type PeerCapability,
  type PeerEvidence,
  type PeerVerificationRequest,
  type PeerVerifier,
} from './peer.js';

export interface ExpoPeerRuntime {
  /** Whether the native transport policy allows cleartext HTTP. */
  readonly cleartextPermitted?: boolean;
}

/** The Expo verifier; it can only satisfy `tls`. */
export function createExpoPeerVerifier(runtime: ExpoPeerRuntime = {}): PeerVerifier {
  const capabilities: PeerCapability[] = ['tls'];

  return {
    capabilities(): PeerCapability[] {
      return [...capabilities];
    },

    async verify(request: PeerVerificationRequest): Promise<PeerEvidence> {
      if (request.kind === 'connected-address') {
        throw new PeerVerificationError(createTransportError('PeerUnverifiable'));
      }
      if (request.scheme === 'http' && runtime.cleartextPermitted === false) {
        throw new PeerVerificationError(createTransportError('PlatformBlocked'));
      }
      if (request.kind === 'url-literal') {
        return { satisfiedBy: 'url-literal', address: request.hostname };
      }
      return { satisfiedBy: 'tls', hostname: request.hostname };
    },
  };
}
