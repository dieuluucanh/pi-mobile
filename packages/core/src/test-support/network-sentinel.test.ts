import { describe, expect, it } from 'vitest';

import {
  installNetworkSentinel,
  NETWORK_SENTINEL_MESSAGE,
  NetworkSentinelViolation,
  type SentinelRealm,
} from './network-sentinel.js';

function realmWith(apis: readonly string[]): SentinelRealm {
  const realm: SentinelRealm = {};
  for (const api of apis) {
    realm[api] = () => 'platform';
  }
  return realm;
}

function expectViolation(call: () => unknown, api: string): void {
  let thrown: unknown;
  try {
    call();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(NetworkSentinelViolation);
  const violation = thrown as NetworkSentinelViolation;
  expect(violation.api).toBe(api);
  expect(violation.message).toBe(`${NETWORK_SENTINEL_MESSAGE} (${api})`);
}

describe('network sentinel', () => {
  it('guards every present global entry point', () => {
    const realm = realmWith(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon']);
    const restore = installNetworkSentinel(realm);
    try {
      for (const api of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon']) {
        expectViolation(realm[api] as () => unknown, api);
      }
    } finally {
      restore();
    }
  });

  it('guards navigator.sendBeacon when the navigator exposes it', () => {
    const sendBeacon = () => 'platform';
    const realm: SentinelRealm = { navigator: { sendBeacon } };
    const restore = installNetworkSentinel(realm);
    try {
      const navigator = realm['navigator'] as { sendBeacon: () => unknown };
      expectViolation(() => navigator.sendBeacon(), 'navigator.sendBeacon');
      expect(sendBeacon()).toBe('platform');
    } finally {
      restore();
    }
  });

  it('leaves absent APIs absent instead of stubbing them', () => {
    const realm: SentinelRealm = { navigator: {} };
    const restore = installNetworkSentinel(realm);
    try {
      for (const api of ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon']) {
        expect(Object.hasOwn(realm, api)).toBe(false);
      }
      expect(Object.hasOwn(realm['navigator'] as object, 'sendBeacon')).toBe(false);
    } finally {
      restore();
    }
  });

  it('restores exact descriptors, including attributes and accessors', () => {
    const originalFetch = () => 'platform';
    const originalXhr = function OriginalXhr() {
      return 'platform';
    };
    const realm: SentinelRealm = {};
    Object.defineProperty(realm, 'fetch', {
      configurable: true,
      enumerable: false,
      writable: false,
      value: originalFetch,
    });
    let getterCalls = 0;
    Object.defineProperty(realm, 'WebSocket', {
      configurable: true,
      enumerable: true,
      get() {
        getterCalls += 1;
        return originalXhr;
      },
    });

    const restore = installNetworkSentinel(realm);
    expect(typeof realm['fetch']).toBe('function');
    expect(realm['fetch']).not.toBe(originalFetch);
    restore();

    const fetchDescriptor = Object.getOwnPropertyDescriptor(realm, 'fetch');
    expect(fetchDescriptor?.value).toBe(originalFetch);
    expect(fetchDescriptor?.writable).toBe(false);
    expect(fetchDescriptor?.enumerable).toBe(false);
    expect(fetchDescriptor?.configurable).toBe(true);

    const wsDescriptor = Object.getOwnPropertyDescriptor(realm, 'WebSocket');
    expect(typeof wsDescriptor?.get).toBe('function');
    expect(wsDescriptor?.enumerable).toBe(true);
    expect(wsDescriptor?.value).toBeUndefined();
    expect(getterCalls).toBe(0);
  });

  it('restores idempotently and leaves non-configurable APIs untouched', () => {
    const locked = () => 'platform';
    const realm: SentinelRealm = { fetch: () => 'platform' };
    Object.defineProperty(realm, 'EventSource', {
      configurable: false,
      enumerable: true,
      writable: true,
      value: locked,
    });
    const restore = installNetworkSentinel(realm);
    expect(realm['EventSource']).toBe(locked);
    restore();
    restore();
    expect((realm['fetch'] as () => string)()).toBe('platform');
  });
});
