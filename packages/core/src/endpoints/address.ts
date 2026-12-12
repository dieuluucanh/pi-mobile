/**
 * Literal-address range policy for the offline endpoint classifier (Step 6).
 *
 * This module is deliberately pure: it parses strings that Step 4's shared
 * authority reader has already canonicalized with the portable WHATWG `URL`
 * global. It performs no DNS, socket, fetch or filesystem work and never
 * throws for arbitrary strings.
 *
 * Range policy (documented here because it is the source of the classifier's
 * ordered kind table; see `classify.ts` for the ordering):
 *
 * IPv4 (after WHATWG canonicalization, which also normalizes decimal, hex and
 * octal spellings such as `0x7f.1`, `0177.0.0.1` and `2130706433`):
 * - `169.254.169.254`, `100.100.100.200` -> metadata (checked before ranges
 *   that contain them, i.e. link-local and CGNAT).
 * - `169.254.0.0/16` -> link-local.
 * - `127.0.0.0/8` -> loopback.
 * - `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16` -> private.
 * - special use: `0.0.0.0/8` (unspecified / "this network"), `100.64.0.0/10`
 *   (CGNAT), `192.0.0.0/24` (IETF protocol assignments), `192.0.2.0/24`
 *   (TEST-NET-1), `192.88.99.0/24` (6to4 relay anycast), `198.18.0.0/15`
 *   (benchmarking), `198.51.100.0/24` (TEST-NET-2), `203.0.113.0/24`
 *   (TEST-NET-3) and everything at or above `224.0.0.0` (multicast
 *   `224/4`, reserved `240/4` including limited broadcast
 *   `255.255.255.255`).
 * - anything else -> public.
 *
 * IPv6:
 * - IPv4-mapped `::ffff:0:0/96` and the NAT64 well-known prefix
 *   `64:ff9b::/96` are unwrapped and classified with the IPv4 rules above.
 *   `::ffff:169.254.169.254` and `64:ff9b::a9fe:a9fe` are therefore metadata
 *   addresses, not public literals.
 * - `fd00:ec2::254` -> metadata (before the ULA check below).
 * - `fe80::/10` -> link-local.
 * - `fec0::/10` (deprecated site-local) -> special use.
 * - `::1` -> loopback.
 * - `fc00::/7` -> private (unique local addresses).
 * - special use: unspecified `::`, IPv4-compatible `::/96` (deprecated,
 *   excluding `::` and `::1`), Teredo `2001::/32`, 6to4 `2002::/16`,
 *   ORCHID `2001:10::/28` / `2001:20::/28`, documentation
 *   `2001:db8::/32`, and multicast `ff00::/8`.
 * - anything else -> public.
 *
 * 6to4 and Teredo literals are denied as special use rather than unwrapped:
 * the plan requires IPv4 rules for mapped IPv6 only, and denying a transition
 * form we do not interpret fails closed instead of granting a route.
 */

export type LiteralAddressKind =
  'metadata' | 'link-local' | 'loopback' | 'private' | 'special-use' | 'public';

export type Ipv4Octets = readonly [number, number, number, number];

const METADATA_IPV4: readonly Ipv4Octets[] = Object.freeze([
  [169, 254, 169, 254] as const,
  [100, 100, 100, 200] as const,
]);

/** Parse WHATWG's canonical dotted-quad hostname into four octets. */
export function parseIpv4Octets(hostname: string): Ipv4Octets | null {
  const parts = hostname.split('.');
  if (parts.length !== 4) {
    return null;
  }
  const octets: number[] = [];
  for (const part of parts) {
    if (part.length === 0 || part.length > 3) {
      return null;
    }
    for (let index = 0; index < part.length; index += 1) {
      const code = part.charCodeAt(index);
      if (code < 0x30 || code > 0x39) {
        return null;
      }
    }
    const value = Number(part);
    if (!Number.isInteger(value) || value > 255) {
      return null;
    }
    octets.push(value);
  }
  return [octets[0] as number, octets[1] as number, octets[2] as number, octets[3] as number];
}

export function classifyIpv4(octets: Ipv4Octets): LiteralAddressKind {
  const a = octets[0];
  const b = octets[1];
  const c = octets[2];

  for (const metadata of METADATA_IPV4) {
    if (a === metadata[0] && b === metadata[1] && c === metadata[2] && octets[3] === metadata[3]) {
      return 'metadata';
    }
  }
  if (a === 169 && b === 254) {
    return 'link-local';
  }
  if (a === 127) {
    return 'loopback';
  }
  if (a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168)) {
    return 'private';
  }
  if (
    a === 0 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 192 && b === 0 && c === 0) ||
    (a === 192 && b === 0 && c === 2) ||
    (a === 192 && b === 88 && c === 99) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113) ||
    a >= 224
  ) {
    return 'special-use';
  }
  return 'public';
}

/**
 * Expand an IPv6 hostname (as WHATWG serializes it, without brackets) into
 * eight 16-bit groups. Returns `null` for anything malformed; never throws.
 */
export function parseIpv6Groups(hostname: string): number[] | null {
  if (hostname.length === 0 || hostname.includes('%')) {
    return null;
  }
  const compression = hostname.indexOf('::');
  if (compression !== -1 && hostname.indexOf('::', compression + 1) !== -1) {
    return null;
  }

  const toGroups = (part: string): number[] | null => {
    if (part.length === 0) {
      return [];
    }
    const tokens = part.split(':');
    const groups: number[] = [];
    for (const token of tokens) {
      if (token.length === 0 || token.length > 4) {
        return null;
      }
      let value = 0;
      for (let index = 0; index < token.length; index += 1) {
        const code = token.charCodeAt(index);
        let digit: number;
        if (code >= 0x30 && code <= 0x39) {
          digit = code - 0x30;
        } else if (code >= 0x61 && code <= 0x66) {
          digit = code - 0x61 + 10;
        } else if (code >= 0x41 && code <= 0x46) {
          digit = code - 0x41 + 10;
        } else {
          return null;
        }
        value = value * 16 + digit;
      }
      groups.push(value);
    }
    return groups;
  };

  if (compression === -1) {
    const groups = toGroups(hostname);
    return groups !== null && groups.length === 8 ? groups : null;
  }

  const left = toGroups(hostname.slice(0, compression));
  const right = toGroups(hostname.slice(compression + 2));
  if (left === null || right === null) {
    return null;
  }
  const missing = 8 - left.length - right.length;
  if (missing < 1) {
    return null;
  }
  return [...left, ...new Array<number>(missing).fill(0), ...right];
}

/**
 * Unwrap IPv4-mapped (`::ffff:0:0/96`) and NAT64 well-known
 * (`64:ff9b::/96`) IPv6 values into their IPv4 octets.
 */
export function unwrapIpv4MappedIpv6(groups: readonly number[]): Ipv4Octets | null {
  const empty = (from: number, to: number): boolean => {
    for (let index = from; index < to; index += 1) {
      if (groups[index] !== 0) {
        return false;
      }
    }
    return true;
  };
  const lastTwo = (): Ipv4Octets => {
    const high = groups[6] ?? 0;
    const low = groups[7] ?? 0;
    return [high >> 8, high & 0xff, low >> 8, low & 0xff];
  };

  // ::ffff:0:0/96
  if (groups[5] === 0xffff && empty(0, 5)) {
    return lastTwo();
  }
  // 64:ff9b::/96 (NAT64 well-known prefix)
  if (groups[0] === 0x0064 && groups[1] === 0xff9b && empty(2, 6)) {
    return lastTwo();
  }
  return null;
}

function isAllZero(groups: readonly number[], from: number, to: number): boolean {
  for (let index = from; index < to; index += 1) {
    if (groups[index] !== 0) {
      return false;
    }
  }
  return true;
}

export function classifyIpv6(groups: readonly number[]): LiteralAddressKind {
  const mapped = unwrapIpv4MappedIpv6(groups);
  if (mapped !== null) {
    return classifyIpv4(mapped);
  }

  const first = groups[0] ?? 0;
  const second = groups[1] ?? 0;

  if (first === 0xfd00 && second === 0x0ec2 && isAllZero(groups, 2, 7) && groups[7] === 0x254) {
    return 'metadata';
  }
  if ((first & 0xffc0) === 0xfe80) {
    return 'link-local';
  }
  // Deprecated site-local fec0::/10 is not link-local but must not be public.
  if ((first & 0xffc0) === 0xfec0) {
    return 'special-use';
  }
  if (isAllZero(groups, 0, 7) && groups[7] === 1) {
    return 'loopback';
  }
  if ((first & 0xfe00) === 0xfc00) {
    return 'private';
  }
  if (isAllZero(groups, 0, 8)) {
    return 'special-use';
  }
  if ((first & 0xff00) === 0xff00) {
    return 'special-use';
  }
  if (first === 0x2001 && second === 0x0db8) {
    return 'special-use';
  }
  // Deprecated IPv4-compatible ::/96, excluding :: and ::1 handled above.
  if (isAllZero(groups, 0, 6)) {
    return 'special-use';
  }
  // Teredo 2001::/32.
  if (first === 0x2001 && second === 0) {
    return 'special-use';
  }
  // ORCHID 2001:10::/28 and ORCHIDv2 2001:20::/28.
  if (first === 0x2001 && ((second & 0xfff0) === 0x0010 || (second & 0xfff0) === 0x0020)) {
    return 'special-use';
  }
  // 6to4 2002::/16.
  if (first === 0x2002) {
    return 'special-use';
  }
  return 'public';
}
