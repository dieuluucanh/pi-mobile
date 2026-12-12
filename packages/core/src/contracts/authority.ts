import { resolveSecurityBudget, type SecurityBudget } from '../security/budget.js';
import type { SafePath } from '../security/paths.js';
import { contractError, type ContractResult } from './errors.js';

/**
 * Structural authority reader shared by provider/catalog validation (Step 4)
 * and the offline endpoint classifier (Step 6).
 *
 * It is deliberately not an endpoint policy: it does not classify public,
 * loopback or LAN ranges, decide HTTP/HTTPS consent, probe DNS or open sockets.
 * Step 6 owns those decisions and must reuse this reader so the userinfo and
 * ambiguous-authority refusal happens once, before WHATWG normalization can
 * erase `@` or repair backslashes.
 */

export type ProviderScheme = 'http' | 'https';
export type ProviderHostKind = 'name' | 'ipv4' | 'ipv6';

/**
 * Parsed, credential-free authority facts.
 *
 * `origin` is the only displayable form: it contains the scheme, normalized
 * host and an explicit non-default port. It never includes userinfo, path,
 * query, fragment or the raw input string.
 */
export interface ProviderAuthority {
  readonly scheme: ProviderScheme;
  readonly hostname: string;
  readonly hostKind: ProviderHostKind;
  readonly port: number | null;
  readonly origin: string;
}

export interface ReadProviderAuthorityOptions {
  /** Safe caller path, for example `['baseUrl']` or `['providers', 1, 'baseUrl']`. */
  readonly path?: SafePath;
  readonly budget?: Partial<SecurityBudget>;
}

const SCHEME_PATTERN = /^([A-Za-z][A-Za-z0-9+.-]*):/;

const IPV4_PATTERN = /^(?:0|[1-9][0-9]{0,2})(?:\.(?:0|[1-9][0-9]{0,2})){3}$/;

function hasAmbiguousSyntax(rawUrl: string): boolean {
  for (let index = 0; index < rawUrl.length; index += 1) {
    const code = rawUrl.charCodeAt(index);
    // Control characters, all ASCII whitespace and DEL are rejected before
    // WHATWG can strip or reinterpret them.
    if (code <= 0x20 || code === 0x7f) {
      return true;
    }
    // WHATWG treats `\` as `/`. A backslash can therefore turn a path into an
    // authority (or hide userinfo from a human reader), so refuse it.
    if (code === 0x5c) {
      return true;
    }
  }
  return false;
}

/**
 * Read the bounded structural authority of one provider base URL.
 *
 * Refusals, in order:
 * - non-string and over-budget input;
 * - any control/whitespace character or backslash (`ProviderUrlAmbiguous`);
 * - a missing/unsupported scheme or missing `//` (`ProviderUrlInvalid`);
 * - literal userinfo in the authority, including an empty `@`
 *   (`ProviderUrlUserinfo`, matched before `new URL`);
 * - anything WHATWG cannot parse (`ProviderUrlInvalid`).
 *
 * `new URL` errors are never reflected; neither is any part of the input.
 */
export function readProviderAuthority(
  rawUrl: unknown,
  options: ReadProviderAuthorityOptions = {},
): ContractResult<ProviderAuthority> {
  const budget = resolveSecurityBudget(options.budget);
  const path = options.path ?? [];

  if (typeof rawUrl !== 'string') {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'not-a-string') };
  }
  if (rawUrl.length > budget.maxStringLength) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'length') };
  }
  if (rawUrl.length === 0) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }

  if (hasAmbiguousSyntax(rawUrl)) {
    return { ok: false, error: contractError('ProviderUrlAmbiguous', path, 'ambiguous') };
  }

  const schemeMatch = SCHEME_PATTERN.exec(rawUrl);
  if (schemeMatch === null) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'scheme') };
  }
  const scheme = schemeMatch[1]?.toLowerCase();
  if (scheme !== 'http' && scheme !== 'https') {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'scheme') };
  }

  const schemeEnd = schemeMatch[0].length;
  if (rawUrl.slice(schemeEnd, schemeEnd + 2) !== '//') {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }

  const authorityStart = schemeEnd + 2;
  let authorityEnd = rawUrl.length;
  for (let index = authorityStart; index < rawUrl.length; index += 1) {
    const code = rawUrl.charCodeAt(index);
    if (code === 0x2f /* / */ || code === 0x3f /* ? */ || code === 0x23 /* # */) {
      authorityEnd = index;
      break;
    }
  }
  const authority = rawUrl.slice(authorityStart, authorityEnd);
  // Userinfo is identified on the raw authority first, before any other
  // malformed-authority refusal and before WHATWG can delete an empty or
  // percent-encoded userinfo component. `https://user:pass@host:` is still a
  // userinfo refusal, not a generic invalid-URL refusal.
  if (authority.includes('@')) {
    return { ok: false, error: contractError('ProviderUrlUserinfo', path, 'userinfo') };
  }
  if (authority.length === 0 || authority.endsWith(':')) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }

  const protocol = parsed.protocol.toLowerCase();
  if (protocol !== 'http:' && protocol !== 'https:') {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'scheme') };
  }
  // Belt and braces: the raw-authority check above already refused `@`, so a
  // non-empty userinfo here can only mean WHATWG parsed something unexpected.
  if (parsed.username !== '' || parsed.password !== '') {
    return { ok: false, error: contractError('ProviderUrlUserinfo', path, 'userinfo') };
  }

  const rawHost = parsed.hostname;
  if (rawHost.length === 0) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }

  const ipv6 = rawHost.startsWith('[') && rawHost.endsWith(']');
  const hostname = ipv6 ? rawHost.slice(1, -1) : stripTrailingDots(rawHost);
  if (hostname.length === 0) {
    return { ok: false, error: contractError('ProviderUrlInvalid', path, 'authority') };
  }
  const hostKind: ProviderHostKind = ipv6 ? 'ipv6' : IPV4_PATTERN.test(hostname) ? 'ipv4' : 'name';
  const port = parsed.port === '' ? null : Number(parsed.port);
  const origin = `${scheme}://${ipv6 ? `[${hostname}]` : hostname}${port === null ? '' : `:${port}`}`;

  return {
    ok: true,
    value: { scheme, hostname, hostKind, port, origin },
  };
}

function stripTrailingDots(hostname: string): string {
  let end = hostname.length;
  while (end > 0 && hostname.charCodeAt(end - 1) === 0x2e /* . */) {
    end -= 1;
  }
  return hostname.slice(0, end);
}
