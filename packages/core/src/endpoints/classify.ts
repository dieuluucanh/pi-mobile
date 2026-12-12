import type { ProviderAuthority, ProviderHostKind } from '../contracts/authority.js';
import { readProviderAuthority } from '../contracts/authority.js';
import type { SecurityBudget } from '../security/budget.js';
import type { SafePath } from '../security/paths.js';
import {
  classifyIpv4,
  classifyIpv6,
  parseIpv4Octets,
  parseIpv6Groups,
  type LiteralAddressKind,
} from './address.js';

/**
 * Total, offline endpoint classification (F0 Step 6).
 *
 * This module replaces the former public `canonicalOrigin` helper. It reuses
 * Step 4's shared `readProviderAuthority` for scheme, authority and userinfo
 * refusal, so the structural rule is enforced once, before WHATWG URL parsing
 * can delete an empty `@` or repair a backslash.
 *
 * The classifier is synchronous and side-effect free: no DNS resolution, no
 * `fetch`, no sockets, no filesystem access and no environment reads. It never
 * throws for arbitrary URL input; every input maps to one classification.
 *
 * ## Ordered kind table
 *
 * Evaluated in this order; the first match wins:
 *
 * 1. `invalid` - malformed/ambiguous authority or unsupported scheme -> deny,
 *    no origin.
 * 2. `credentials` - literal userinfo in the authority, including an empty
 *    `@` -> deny, no origin.
 * 3. `metadata` - cloud instance-metadata addresses (`169.254.169.254`,
 *    `100.100.100.200`, `fd00:ec2::254`, IPv4-mapped/NAT64 equivalents).
 * 4. `linkLocal` - `169.254/16`, `fe80::/10` -> deny.
 * 5. `loopback` - `127/8`, `::1`, `localhost` and `*.localhost` -> allow HTTP
 *    or HTTPS and require peer verification.
 * 6. `privateLiteral` - RFC 1918 or IPv6 ULA -> allow HTTPS; HTTP only with
 *    explicit `allowLanHttp` consent on the same effective provider record,
 *    plus a warning.
 * 7. `lanName` - named `.local` host -> the LAN rule above plus peer
 *    verification.
 * 8. `ambiguousName` - unqualified non-loopback hosts and LAN-like private
 *    suffixes (`.internal`, `.lan`, `.home`, `.corp`, `.home.arpa`) -> deny
 *    even with consent, because a parser reparses such names depending on the
 *    resolver search domain.
 * 9. `specialUse` - other non-global/special-use literals (unspecified,
 *    CGNAT, TEST-NET, multicast, broadcast, documentation, transition forms)
 *    and denied special-use host forms (`.invalid`, `.test`, `.example`,
 *    `.onion`, `.alt`, `.arpa`, `example.com/.net/.org`) -> deny.
 * 10. `public` - syntactically public literal or globally qualified name ->
 *     deny HTTP even with consent; allow HTTPS preflight, with peer
 *     verification for names.
 *
 * The literal range policy (including which IPv6 forms are unwrapped) lives in
 * `address.ts` and is documented there.
 *
 * ## Consent and display rules
 *
 * - Consent is per effective provider record: the classifier only sees the
 *   `allowLanHttp` value the caller passes alongside one URL. Omission is
 *   `false`; only a literal `true` grants it. Consent never upgrades a denied
 *   kind and never applies to an HTTP `public` or `ambiguousName` endpoint.
 * - An **allow is not authorization to connect.** Transport enforcement,
 *   redirect checks, connected-peer verification, fresh consent on endpoint
 *   edits and fail-closed behavior belong to F2.
 * - The only displayable URL is `origin`: the canonical scheme, normalized
 *   host and explicit non-default port. It never contains userinfo, path,
 *   query, fragment or a raw parser error. Denied endpoints report no origin.
 */

export type EndpointKind =
  | 'invalid'
  | 'credentials'
  | 'metadata'
  | 'linkLocal'
  | 'loopback'
  | 'privateLiteral'
  | 'lanName'
  | 'ambiguousName'
  | 'specialUse'
  | 'public';

/** Stable, machine-readable reason tokens. Additions are deliberate API changes. */
export type EndpointReason =
  | 'malformed'
  | 'ambiguous-syntax'
  | 'userinfo'
  | 'metadata-address'
  | 'link-local-address'
  | 'loopback'
  | 'private-address'
  | 'lan-name'
  | 'ambiguous-name'
  | 'special-use-address'
  | 'special-use-name'
  | 'public-address'
  | 'public-name';

export type EndpointDecision = 'allow' | 'deny';

/**
 * LAN HTTP opt-in state for this endpoint.
 *
 * - `not-applicable`: consent cannot change the decision (loopback, HTTPS,
 *   or a kind that is denied regardless).
 * - `required`: HTTP to a private literal/LAN name was denied because the
 *   record did not grant consent.
 * - `granted`: HTTP to a private literal/LAN name was allowed by explicit
 *   consent on the same record.
 */
export type EndpointLanConsent = 'not-applicable' | 'required' | 'granted';

/** Fixed warning token; never derived from user input. */
export type EndpointWarning = 'lan-http';

export interface EndpointClassification {
  readonly kind: EndpointKind;
  readonly reason: EndpointReason;
  readonly decision: EndpointDecision;
  /** Canonical origin for an allowed endpoint, otherwise `null`. */
  readonly origin: string | null;
  readonly lanConsent: EndpointLanConsent;
  readonly warning: EndpointWarning | null;
  /**
   * Whether an allowed connection must verify the connected peer identity.
   * Denied endpoints never connect, so they report `false`.
   */
  readonly requiresPeerVerification: boolean;
}

export interface ClassifyEndpointOptions {
  /**
   * The effective provider record's own LAN consent. Anything other than the
   * literal `true` is treated as omitted/`false`; the classifier does not
   * coerce strings, numbers or objects into consent.
   */
  readonly allowLanHttp?: boolean;
  /** Safe caller path forwarded to the shared authority reader. */
  readonly path?: SafePath;
  readonly budget?: Partial<SecurityBudget>;
}

interface HostVerdict {
  readonly kind: EndpointKind;
  readonly reason: EndpointReason;
}

function denyVerdict(kind: EndpointKind, reason: EndpointReason): EndpointClassification {
  return {
    kind,
    reason,
    decision: 'deny',
    origin: null,
    lanConsent: 'not-applicable',
    warning: null,
    requiresPeerVerification: false,
  };
}

/**
 * LAN-like names that are ambiguous without an explicit resolver search
 * domain. `.home.arpa` is the RFC 8375 residential name; the rest are de
 * facto private suffixes. `.local` is separate (`lanName`) because the plan
 * names it explicitly.
 */
const AMBIGUOUS_NAME_SUFFIXES: readonly string[] = Object.freeze([
  '.internal',
  '.lan',
  '.home',
  '.corp',
  '.home.arpa',
]);

/**
 * Reserved/special-use host forms that must never be treated as a public
 * provider. RFC 2606/6761 (`.invalid`, `.test`, `.example`, `example.com`,
 * `example.net`, `example.org`), RFC 7686 (`.onion`), RFC 9476 (`.alt`) and
 * the infrastructure `.arpa` tree.
 */
const SPECIAL_USE_NAME_SUFFIXES: readonly string[] = Object.freeze([
  '.invalid',
  '.test',
  '.example',
  '.onion',
  '.alt',
  '.arpa',
]);

const SPECIAL_USE_EXACT_NAMES: readonly string[] = Object.freeze([
  'example.com',
  'example.net',
  'example.org',
]);

function isLoopbackName(hostname: string): boolean {
  return hostname === 'localhost' || hostname.endsWith('.localhost');
}

function isLanName(hostname: string): boolean {
  return hostname.endsWith('.local');
}

function isAmbiguousName(hostname: string): boolean {
  if (!hostname.includes('.')) {
    return true;
  }
  return AMBIGUOUS_NAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

function isSpecialUseName(hostname: string): boolean {
  for (const exact of SPECIAL_USE_EXACT_NAMES) {
    if (hostname === exact || hostname.endsWith(`.${exact}`)) {
      return true;
    }
  }
  return SPECIAL_USE_NAME_SUFFIXES.some((suffix) => hostname.endsWith(suffix));
}

function classifyHostname(hostname: string, hostKind: ProviderHostKind): HostVerdict {
  if (isLoopbackName(hostname)) {
    return { kind: 'loopback', reason: 'loopback' };
  }
  if (isLanName(hostname)) {
    return { kind: 'lanName', reason: 'lan-name' };
  }
  if (isAmbiguousName(hostname)) {
    return { kind: 'ambiguousName', reason: 'ambiguous-name' };
  }
  if (isSpecialUseName(hostname)) {
    return { kind: 'specialUse', reason: 'special-use-name' };
  }
  return {
    kind: 'public',
    reason: hostKind === 'name' ? 'public-name' : 'public-address',
  };
}

function verdictForLiteral(literal: LiteralAddressKind): HostVerdict {
  switch (literal) {
    case 'metadata':
      return { kind: 'metadata', reason: 'metadata-address' };
    case 'link-local':
      return { kind: 'linkLocal', reason: 'link-local-address' };
    case 'loopback':
      return { kind: 'loopback', reason: 'loopback' };
    case 'private':
      return { kind: 'privateLiteral', reason: 'private-address' };
    case 'special-use':
      return { kind: 'specialUse', reason: 'special-use-address' };
    case 'public':
      return { kind: 'public', reason: 'public-address' };
  }
}

function classifyAuthority(authority: ProviderAuthority): HostVerdict {
  if (authority.hostKind === 'ipv4') {
    const octets = parseIpv4Octets(authority.hostname);
    if (octets === null) {
      return { kind: 'invalid', reason: 'malformed' };
    }
    return verdictForLiteral(classifyIpv4(octets));
  }
  if (authority.hostKind === 'ipv6') {
    const groups = parseIpv6Groups(authority.hostname);
    if (groups === null) {
      return { kind: 'invalid', reason: 'malformed' };
    }
    return verdictForLiteral(classifyIpv6(groups));
  }
  return classifyHostname(authority.hostname, authority.hostKind);
}

function requiresPeerVerification(kind: EndpointKind, hostKind: ProviderHostKind): boolean {
  if (kind === 'loopback' || kind === 'lanName') {
    return true;
  }
  return kind === 'public' && hostKind === 'name';
}

/**
 * Classify one provider endpoint URL offline.
 *
 * The caller must pass the effective provider record's own `allowLanHttp`
 * value; do not combine one record's URL with another record's consent. The
 * result is descriptive policy only and never authorizes a connection.
 */
export function classifyEndpoint(
  rawUrl: unknown,
  options: ClassifyEndpointOptions = {},
): EndpointClassification {
  const authority = readProviderAuthority(rawUrl, {
    path: options.path ?? [],
    ...(options.budget === undefined ? {} : { budget: options.budget }),
  });

  if (!authority.ok) {
    if (authority.error.code === 'ProviderUrlUserinfo') {
      return denyVerdict('credentials', 'userinfo');
    }
    if (authority.error.code === 'ProviderUrlAmbiguous') {
      return denyVerdict('invalid', 'ambiguous-syntax');
    }
    return denyVerdict('invalid', 'malformed');
  }

  const endpoint = authority.value;
  const verdict = classifyAuthority(endpoint);

  if (
    verdict.kind === 'invalid' ||
    verdict.kind === 'credentials' ||
    verdict.kind === 'metadata' ||
    verdict.kind === 'linkLocal' ||
    verdict.kind === 'ambiguousName' ||
    verdict.kind === 'specialUse'
  ) {
    return denyVerdict(verdict.kind, verdict.reason);
  }

  const peerRequired = requiresPeerVerification(verdict.kind, endpoint.hostKind);

  if (verdict.kind === 'loopback') {
    return {
      kind: verdict.kind,
      reason: verdict.reason,
      decision: 'allow',
      origin: endpoint.origin,
      lanConsent: 'not-applicable',
      warning: null,
      requiresPeerVerification: peerRequired,
    };
  }

  if (verdict.kind === 'privateLiteral' || verdict.kind === 'lanName') {
    const insecureHttp = endpoint.scheme === 'http';
    if (!insecureHttp) {
      return {
        kind: verdict.kind,
        reason: verdict.reason,
        decision: 'allow',
        origin: endpoint.origin,
        lanConsent: 'not-applicable',
        warning: null,
        requiresPeerVerification: peerRequired,
      };
    }
    const consented = options.allowLanHttp === true;
    return {
      kind: verdict.kind,
      reason: verdict.reason,
      decision: consented ? 'allow' : 'deny',
      origin: consented ? endpoint.origin : null,
      lanConsent: consented ? 'granted' : 'required',
      warning: 'lan-http',
      requiresPeerVerification: consented ? peerRequired : false,
    };
  }

  // `public`: HTTPS is allowed; plain HTTP is denied even with consent.
  if (endpoint.scheme === 'https') {
    return {
      kind: verdict.kind,
      reason: verdict.reason,
      decision: 'allow',
      origin: endpoint.origin,
      lanConsent: 'not-applicable',
      warning: null,
      requiresPeerVerification: peerRequired,
    };
  }

  return denyVerdict(verdict.kind, verdict.reason);
}
