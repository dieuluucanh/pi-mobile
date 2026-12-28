/**
 * Peer verifier port and the classification × runtime policy matrix (F2 Step 19).
 *
 * A connection can only claim the peer evidence it actually obtained:
 *
 * - `tls` means the platform transport validated the TLS certificate and the
 *   hostname of an HTTPS endpoint. TLS is never disabled; a runtime that cannot
 *   provide this capability refuses the connection instead.
 * - `connected-address` means the runtime resolved the name and observed the
 *   address of the socket it connected to. Browsers and React Native expose no
 *   peer address, so only the Node verifier reports this capability.
 *
 * A literal-IP HTTP URL still consults the platform verifier before dispatch:
 * the verifier checks the runtime's platform flags (Web mixed content, Expo
 * cleartext policy) and returns `url-literal` evidence carrying the address
 * that is the request target. A runtime verifier that refuses refuses the
 * connection; a mismatched address is `PeerUnverifiable`. A named HTTP endpoint
 * that F0 marks `requiresPeerVerification` needs `connected-address`; a runtime
 * without it refuses with `PeerUnverifiable` before anything is sent.
 *
 * The policy is pure and offline apart from the injected verifier: it never
 * opens a connection, reads a clock or touches a host global. It decides before
 * send, so a policy refusal calls neither the verifier nor any server.
 */

import {
  classifyEndpoint,
  createTransportError,
  type EndpointClassification,
  type TransportError,
} from '@pi-mobile/core';

/** The only peer capabilities a verifier may report. */
export type PeerCapability = 'tls' | 'connected-address';

/** What a successful peer check actually established. */
export type PeerEvidence =
  | { readonly satisfiedBy: 'tls'; readonly hostname: string }
  | {
      readonly satisfiedBy: 'connected-address';
      readonly hostname: string;
      readonly address: string;
    }
  | { readonly satisfiedBy: 'url-literal'; readonly address: string };

/** One peer check request; it carries no secret and no header. */
export interface PeerVerificationRequest {
  /** Exact absolute request URL the transport is about to open. */
  readonly url: string;
  readonly scheme: 'http' | 'https';
  /** Canonical hostname without IPv6 brackets. */
  readonly hostname: string;
  readonly port: number | null;
  /** Evidence the policy needs from this verifier. */
  readonly kind: 'tls' | 'connected-address' | 'url-literal';
}

/** The platform peer verifier. It performs only the check it was asked for. */
export interface PeerVerifier {
  capabilities(): PeerCapability[];
  verify(request: PeerVerificationRequest): Promise<PeerEvidence>;
}

/**
 * A typed verification refusal.
 *
 * The wrapped `TransportError` is one of the fixed, secret-free transport
 * codes (`PeerUnverifiable`, `MixedContent`, `PlatformBlocked`); a verifier
 * never forwards platform text.
 */
export class PeerVerificationError extends Error {
  readonly error: TransportError;

  constructor(error: TransportError) {
    super(error.message);
    this.name = 'PeerVerificationError';
    this.error = error;
  }
}

/** An allowed peer check, with the evidence that satisfied it. */
export interface PeerPolicyAllowance {
  readonly ok: true;
  /** Canonical origin; never userinfo, path, query or fragment. */
  readonly origin: string;
  readonly evidence: PeerEvidence;
}

/** A refused peer check: a fixed transport failure and no evidence. */
export interface PeerPolicyRefusal {
  readonly ok: false;
  readonly error: TransportError;
}

export type PeerPolicyResult = PeerPolicyAllowance | PeerPolicyRefusal;

export interface PeerPolicyRequest {
  /** F0 classification of the effective provider endpoint. */
  readonly classification: EndpointClassification;
  /** Exact absolute request URL the transport is about to open. */
  readonly requestUrl: string;
  readonly verifier: PeerVerifier;
}

interface OriginFacts {
  readonly origin: string;
  readonly scheme: 'http' | 'https';
  readonly hostname: string;
  readonly port: number | null;
  readonly literalAddress: string | null;
}

const ORIGIN_PATTERN = /^(https?):\/\/(\[[0-9A-Fa-f:.]+\]|[^:/]+)(?::([0-9]{1,5}))?$/;

function isIpv4Literal(hostname: string): boolean {
  const parts = hostname.split('.');
  if (parts.length !== 4) {
    return false;
  }
  return parts.every((part) => {
    if (part.length === 0 || part.length > 3) {
      return false;
    }
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code < 0x30 || code > 0x39) {
        return false;
      }
    }
    return Number(part) <= 255;
  });
}

/**
 * Read the canonical origin F0 produced.
 *
 * F0's origin is already credential-free, lower-cased and canonical, so this
 * only splits scheme, host and explicit port. A bracketed host is an IPv6
 * literal; a dotted-quad host is an IPv4 literal. Anything else is a name.
 */
function readOriginFacts(origin: string): OriginFacts | null {
  const match = ORIGIN_PATTERN.exec(origin);
  if (match === null) {
    return null;
  }
  const scheme = match[1];
  const rawHost = match[2];
  const rawPort = match[3];
  if ((scheme !== 'http' && scheme !== 'https') || rawHost === undefined) {
    return null;
  }
  const bracketed = rawHost.startsWith('[') && rawHost.endsWith(']');
  const hostname = bracketed ? rawHost.slice(1, -1) : rawHost;
  if (hostname.length === 0) {
    return null;
  }
  const port = rawPort === undefined ? null : Number(rawPort);
  if (port !== null && (!Number.isInteger(port) || port < 1 || port > 65535)) {
    return null;
  }
  const literalAddress = bracketed ? hostname : isIpv4Literal(hostname) ? hostname : null;
  return { origin, scheme, hostname, port, literalAddress };
}

function refusal(code: 'EndpointDenied' | 'PeerUnverifiable'): PeerPolicyRefusal {
  return { ok: false, error: createTransportError(code) };
}

function evidenceMatches(evidence: PeerEvidence, request: PeerVerificationRequest): boolean {
  if (request.kind === 'tls') {
    return evidence.satisfiedBy === 'tls' && evidence.hostname === request.hostname;
  }
  if (request.kind === 'url-literal') {
    return evidence.satisfiedBy === 'url-literal' && evidence.address === request.hostname;
  }
  return (
    evidence.satisfiedBy === 'connected-address' &&
    evidence.hostname === request.hostname &&
    typeof evidence.address === 'string' &&
    evidence.address.length > 0
  );
}

async function verify(
  verifier: PeerVerifier,
  request: PeerVerificationRequest,
  origin: string,
): Promise<PeerPolicyResult> {
  let evidence: PeerEvidence;
  try {
    evidence = await verifier.verify(request);
  } catch (error) {
    if (error instanceof PeerVerificationError) {
      return { ok: false, error: error.error };
    }
    // A verifier's raw error is never forwarded: its message may contain host
    // or platform text.
    return refusal('PeerUnverifiable');
  }
  if (!evidenceMatches(evidence, request)) {
    // A verifier may not claim a check it did not perform, or a different host.
    return refusal('PeerUnverifiable');
  }
  return { ok: true, origin, evidence };
}

/**
 * Decide whether one request's peer can be verified, before it is sent.
 *
 * The F0 classification must be an allow with a canonical origin, and the exact
 * request URL must classify to that same origin under the same LAN consent.
 * HTTPS is satisfied by `tls`; HTTP to a literal IP is checked by the platform
 * verifier and satisfied by `url-literal`; HTTP to a name needs
 * `connected-address`. A missing capability, platform refusal or unproven
 * claim is refused before dispatch.
 */
export async function authorizePeerConnection(input: PeerPolicyRequest): Promise<PeerPolicyResult> {
  const { classification, requestUrl, verifier } = input;

  if (classification.decision !== 'allow' || classification.origin === null) {
    return refusal('EndpointDenied');
  }

  const consent = classification.lanConsent === 'granted';
  const requestClassification = classifyEndpoint(requestUrl, { allowLanHttp: consent });
  if (
    requestClassification.decision !== 'allow' ||
    requestClassification.origin === null ||
    requestClassification.origin !== classification.origin
  ) {
    return refusal('EndpointDenied');
  }

  const facts = readOriginFacts(requestClassification.origin);
  if (facts === null) {
    return refusal('EndpointDenied');
  }

  const capabilities = verifier.capabilities();

  if (facts.scheme === 'https') {
    // Certificate + hostname validation satisfies every HTTPS row. It is never
    // disabled, and a runtime without the capability refuses.
    if (!capabilities.includes('tls')) {
      return refusal('PeerUnverifiable');
    }
    return verify(
      verifier,
      {
        url: requestUrl,
        scheme: facts.scheme,
        hostname: facts.hostname,
        port: facts.port,
        kind: 'tls',
      },
      facts.origin,
    );
  }

  // HTTP: a literal address is its own evidence, but the platform verifier is
  // still consulted first so its runtime flags can refuse before dispatch
  // (Web mixed content, Expo cleartext policy).
  if (facts.literalAddress !== null) {
    return verify(
      verifier,
      {
        url: requestUrl,
        scheme: facts.scheme,
        hostname: facts.hostname,
        port: facts.port,
        kind: 'url-literal',
      },
      facts.origin,
    );
  }

  // HTTP to a name. Only `requiresPeerVerification` endpoints may connect, and
  // only a runtime that can observe the connected address may satisfy them.
  if (!classification.requiresPeerVerification) {
    return refusal('PeerUnverifiable');
  }
  if (!capabilities.includes('connected-address')) {
    return refusal('PeerUnverifiable');
  }
  return verify(
    verifier,
    {
      url: requestUrl,
      scheme: facts.scheme,
      hostname: facts.hostname,
      port: facts.port,
      kind: 'connected-address',
    },
    facts.origin,
  );
}
