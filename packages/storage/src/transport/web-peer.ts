/**
 * Web peer verifier (F2 Step 19).
 *
 * A browser exposes no peer address, so Web reports `tls` only. TLS evidence
 * means the browser validated the certificate and hostname; this verifier never
 * disables that check and never pretends to observe a socket.
 *
 * Mixed content is a platform refusal, not a policy change: an HTTPS page may
 * not send a plaintext request. When the runtime knows the page is a secure
 * context, an HTTP request is refused with the typed `MixedContent` failure.
 */

import { createTransportError } from '@pi-mobile/core';

import {
  PeerVerificationError,
  type PeerCapability,
  type PeerEvidence,
  type PeerVerificationRequest,
  type PeerVerifier,
} from './peer.js';

export interface WebPeerRuntime {
  /** Whether the page itself is a secure context (HTTPS). */
  readonly secureContext?: boolean;
}

/** The Web verifier; it can only satisfy `tls`. */
export function createWebPeerVerifier(runtime: WebPeerRuntime = {}): PeerVerifier {
  const capabilities: PeerCapability[] = ['tls'];

  return {
    capabilities(): PeerCapability[] {
      return [...capabilities];
    },

    async verify(request: PeerVerificationRequest): Promise<PeerEvidence> {
      if (request.kind === 'connected-address') {
        throw new PeerVerificationError(createTransportError('PeerUnverifiable'));
      }
      if (request.scheme === 'http' && runtime.secureContext === true) {
        throw new PeerVerificationError(createTransportError('MixedContent'));
      }
      if (request.kind === 'url-literal') {
        return { satisfiedBy: 'url-literal', address: request.hostname };
      }
      return { satisfiedBy: 'tls', hostname: request.hostname };
    },
  };
}
