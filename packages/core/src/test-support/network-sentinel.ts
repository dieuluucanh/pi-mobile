/**
 * Test-only network sentinel.
 *
 * Product code is network-free: no transport, no ambient fetch. For a test run
 * every guarded API is replaced by a function that throws a typed violation
 * instead of reaching the platform, so an accidental network use fails loudly
 * and cannot silently pass.
 *
 * This module is test support, never product code: it is excluded from the
 * production build and must stay out of `dist`.
 */

/** The guarded entry points, as reported by a violation. */
export type NetworkSentinelApi =
  'fetch' | 'XMLHttpRequest' | 'WebSocket' | 'EventSource' | 'sendBeacon' | 'navigator.sendBeacon';

/** Fixed message: a violation never embeds caller data. */
export const NETWORK_SENTINEL_MESSAGE =
  'pi-mobile core is network-free: a guarded network API was called during a test run';

/** A guarded API was reached. Carries only the fixed API name. */
export class NetworkSentinelViolation extends Error {
  readonly api: NetworkSentinelApi;

  constructor(api: NetworkSentinelApi) {
    super(`${NETWORK_SENTINEL_MESSAGE} (${api})`);
    this.name = 'NetworkSentinelViolation';
    this.api = api;
  }
}

/** The realm being guarded: the real global object or a disposable fake. */
export type SentinelRealm = Record<string, unknown>;

/** Every guard installed on the realm itself. */
const GLOBAL_APIS: readonly NetworkSentinelApi[] = [
  'fetch',
  'XMLHttpRequest',
  'WebSocket',
  'EventSource',
  'sendBeacon',
];

interface Patch {
  restore(): void;
}

function sentinelFor(api: NetworkSentinelApi): () => never {
  return function networkSentinel(): never {
    throw new NetworkSentinelViolation(api);
  };
}

/**
 * Replace one present, configurable property with a throwing value.
 *
 * An absent property stays absent: a test can then prove absence instead of
 * observing a stub. A non-configurable property is left untouched rather than
 * corrupted, and is never reported as guarded.
 */
/**
 * Narrow an unknown value to a property bag. `typeof x === 'object'` alone
 * cannot help a caller read a key without an assertion.
 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function patchPresent(
  target: Record<string, unknown>,
  key: string,
  api: NetworkSentinelApi,
): Patch | undefined {
  const original = Object.getOwnPropertyDescriptor(target, key);
  if (original === undefined || original.configurable === false) {
    return undefined;
  }
  Object.defineProperty(target, key, {
    configurable: true,
    enumerable: original.enumerable === true,
    writable: true,
    value: sentinelFor(api),
  });
  return {
    restore(): void {
      Object.defineProperty(target, key, original);
    },
  };
}

/**
 * Install the sentinel on `realm` (the global object by default) and return an
 * idempotent restore that puts every touched descriptor back exactly as it was,
 * including accessors and attribute flags.
 */
export function installNetworkSentinel(realm?: SentinelRealm): () => void {
  // SAFETY: the global object is a property bag. Every access below uses a
  // fixed string key, and the sentinel only touches own configurable
  // descriptors, so the structural cast cannot widen what is reachable.
  const target: SentinelRealm = realm ?? (globalThis as unknown as SentinelRealm);
  const patches: Patch[] = [];
  for (const api of GLOBAL_APIS) {
    const patch = patchPresent(target, api, api);
    if (patch !== undefined) patches.push(patch);
  }
  const navigatorValue = target['navigator'];
  if (isRecord(navigatorValue)) {
    const patch = patchPresent(navigatorValue, 'sendBeacon', 'navigator.sendBeacon');
    if (patch !== undefined) patches.push(patch);
  }
  let restored = false;
  return function restoreNetworkSentinel(): void {
    if (restored) return;
    restored = true;
    for (const patch of patches.reverse()) patch.restore();
  };
}
