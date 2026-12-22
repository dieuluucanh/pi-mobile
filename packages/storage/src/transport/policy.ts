/**
 * Transport policy gate (F2 Step 18).
 *
 * This module is the single place a transport decision is made before a
 * connection is opened and after a response status arrives. It is deliberately
 * neutral: no `fetch`, no sockets, no timers, no filesystem, no environment and
 * no host global. It consumes F0's offline endpoint classification, so the
 * structural authority/userinfo refusal happens once in core and is never
 * re-implemented here.
 *
 * ## Request rule
 *
 * A request is authorized only when all of the following hold:
 *
 * 1. F0 classified the effective provider endpoint `allow` with a canonical
 *    origin.
 * 2. The classification pairs with the **same effective provider record**:
 *    re-classifying that record's own `baseUrl` with that record's own
 *    `allowLanHttp` value reproduces the caller's origin, and a `granted` LAN
 *    consent is never trusted from a record that does not grant it.
 * 3. The exact request URL classifies `allow` under the same record's consent.
 * 4. The request does not downgrade an HTTPS endpoint to HTTP.
 * 5. The request origin is byte-identical to the classified canonical origin:
 *    scheme, normalized host and explicit non-default port. The path, query and
 *    fragment are free, so a path can never escape the origin.
 *
 * The returned `origin` is the only displayable form: it never contains
 * userinfo, path, query, fragment or any part of the raw input. A refusal
 * carries a fixed, secret-free `TransportError` and no origin.
 *
 * ## Redirect rule
 *
 * A 3xx status is always refused. `Location` is not an input to this API and is
 * never returned, so neither a same-origin nor a cross-origin redirect can be
 * followed by a caller that honors this gate.
 */

import {
  classifyEndpoint,
  createTransportError,
  type EndpointClassification,
  type ProviderDocument,
  type TransportError,
} from '@pi-mobile/core';

/** An authorized request and the canonical origin the UI may display. */
export interface TransportPolicyAllowance {
  readonly ok: true;
  /**
   * Canonical origin: scheme, normalized host and explicit non-default port.
   * Never userinfo, path, query or fragment.
   */
  readonly origin: string;
}

/** A refused request: a fixed transport failure and no origin. */
export interface TransportPolicyRefusal {
  readonly ok: false;
  readonly error: TransportError;
}

export type TransportPolicyResult = TransportPolicyAllowance | TransportPolicyRefusal;

/** Everything the request gate reads; all of it is caller-supplied and offline. */
export interface TransportPolicyRequest {
  /** F0 classification of the effective provider endpoint. */
  readonly classification: EndpointClassification;
  /** Exact absolute request URL the transport is about to open. */
  readonly requestUrl: string;
  /**
   * The effective provider record. Its `allowLanHttp` is the only LAN consent
   * this gate reads, and its `baseUrl` is what the classification must pair
   * with.
   */
  readonly provider: ProviderDocument;
}

function refusal(
  code: 'EndpointDenied' | 'MixedContent' | 'RedirectRefused',
): TransportPolicyRefusal {
  return { ok: false, error: createTransportError(code) };
}

function isHttpsOrigin(origin: string): boolean {
  return origin.startsWith('https://');
}

/**
 * Decide whether one request may be opened.
 *
 * Pure and total: no I/O, no clock, no environment. The caller must pass the
 * effective provider record together with the classification it derived from
 * that record; combining one record's URL or consent with another's
 * classification is refused.
 */
export function authorizeTransportRequest(input: TransportPolicyRequest): TransportPolicyResult {
  const { classification, requestUrl, provider } = input;

  // 1. F0 must have allowed the endpoint, with a canonical origin.
  if (classification.decision !== 'allow' || classification.origin === null) {
    return refusal('EndpointDenied');
  }

  // 2. Consent comes from this effective provider record only. Re-classifying
  //    its own endpoint with its own consent must reproduce the classification.
  const consentGranted = provider.allowLanHttp === true;
  const paired = classifyEndpoint(provider.baseUrl, { allowLanHttp: consentGranted });
  if (paired.decision !== 'allow' || paired.origin !== classification.origin) {
    return refusal('EndpointDenied');
  }
  if (classification.lanConsent === 'granted' && !consentGranted) {
    return refusal('EndpointDenied');
  }

  // 3. The exact request URL is classified under the same record's consent.
  //    This also refuses userinfo, ambiguous authorities and denied hosts.
  const request = classifyEndpoint(requestUrl, { allowLanHttp: consentGranted });
  if (request.decision !== 'allow' || request.origin === null) {
    return refusal('EndpointDenied');
  }

  // 4. Never downgrade a secure endpoint to plaintext.
  if (isHttpsOrigin(classification.origin) && !isHttpsOrigin(request.origin)) {
    return refusal('MixedContent');
  }

  // 5. Pin scheme, host and port. The path is intentionally unconstrained.
  if (request.origin !== classification.origin) {
    return refusal('EndpointDenied');
  }

  return { ok: true, origin: request.origin };
}

/**
 * Decide whether a response status may be processed.
 *
 * Returns `RedirectRefused` for every 3xx (including 304 and a same-origin
 * redirect) and `null` otherwise. `Location` is never read: there is no
 * parameter for it and no return value that could carry it.
 */
export function authorizeTransportResponse(status: number): TransportError | null {
  if (Number.isInteger(status) && status >= 300 && status <= 399) {
    return createTransportError('RedirectRefused');
  }
  return null;
}
