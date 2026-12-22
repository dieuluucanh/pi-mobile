/// <reference types="node" />
// The storage test config is platform-neutral by default. This harness drives
// node:sqlite directly (like the other store tests), so it opts into Node types.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  createSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createNodeSqliteDriver } from '../node.js';
import { createStoreAdapter, type StoreAdapter } from '../test-support/store-conformance.js';

/**
 * Idle proof.
 *
 * The product is network-free and timer-free: no store or UI code schedules
 * work in the background. This test advances five minutes of idle time with a
 * real store open, then proves that (a) no timer is left pending, (b) the
 * global network sentinel is still installed and never fired and (c) closing
 * the store leaves nothing behind.
 *
 * The sentinel is installed for every test file by the shared Vitest setup
 * (`packages/core/src/test-support/vitest-setup.ts`), so a network call from
 * any storage test would throw a `NetworkSentinelViolation`.
 */

const FIVE_MINUTES_MS = 5 * 60 * 1000;
const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const SESSION_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const NOW = '2026-03-01T00:00:00.000Z';
const TIMER_APIS = [
  'setTimeout',
  'clearTimeout',
  'setInterval',
  'clearInterval',
  'setImmediate',
  'clearImmediate',
] as const;

const cleanups: Array<() => void | Promise<void>> = [];
let adapter: StoreAdapter | undefined;

afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  adapter = undefined;
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

function workspaceDocument(): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: WORKSPACE_ID,
    name: 'Idle workspace',
  });
  if (!parsed.ok) {
    throw new Error('invalid workspace fixture');
  }
  return parsed.value;
}

function sessionPayload(): string {
  const encoded = encodeSessionPayload(
    createSessionPayload({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      createdAt: NOW,
    }),
  );
  if (!encoded.ok) {
    throw new Error('invalid session payload fixture');
  }
  return encoded.value;
}

/**
 * Every guarded entry point present in this realm must still be the throwing
 * sentinel. A sentinel call always throws, so a caught violation proves the
 * guard is installed rather than merely unobserved.
 */
function expectNetworkSentinelInstalled(): void {
  const guarded = ['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'sendBeacon'];
  let present = 0;
  for (const api of guarded) {
    const candidate = (globalThis as Record<string, unknown>)[api];
    if (typeof candidate !== 'function') continue;
    present += 1;
    expect(() => (candidate as () => unknown)()).toThrow(/network-free/);
  }
  const navigatorValue = (globalThis as Record<string, unknown>)['navigator'];
  if (
    typeof navigatorValue === 'object' &&
    navigatorValue !== null &&
    typeof (navigatorValue as Record<string, unknown>)['sendBeacon'] === 'function'
  ) {
    present += 1;
    expect(() => (navigatorValue as { sendBeacon: () => unknown }).sendBeacon()).toThrow(
      /network-free/,
    );
  }
  // Node always exposes fetch; an environment without any guarded API would
  // make this test vacuous.
  expect(present).toBeGreaterThan(0);
}

async function openStore(): Promise<StoreAdapter> {
  const directory = mkdtempSync(join(tmpdir(), 'pi-idle-'));
  const databasePath = join(directory, 'idle.sqlite');
  cleanups.push(() => {
    rmSync(directory, { recursive: true, force: true });
  });
  const store = createStoreAdapter('sqlite', {
    databasePath,
    createDriver: createNodeSqliteDriver,
  });
  cleanups.push(async () => {
    if (adapter !== undefined) {
      await adapter.close();
    }
  });
  await store.open();
  adapter = store;
  return store;
}

describe('idle store time', () => {
  it('keeps the global network sentinel installed for this storage test', () => {
    expectNetworkSentinelInstalled();
  });

  it('advances five idle minutes with no timer, no background task and no network call', async () => {
    vi.useFakeTimers({ toFake: [...TIMER_APIS] });
    const guardedFetch = globalThis.fetch;

    const store = await openStore();
    await store.workspaces.create(workspaceDocument());
    await store.sessions.createSession({
      workspaceId: WORKSPACE_ID,
      sessionId: SESSION_ID,
      payload: sessionPayload(),
      now: NOW,
    });

    // A store operation that leaves a timer behind would already show here.
    expect(vi.getTimerCount()).toBe(0);

    // Five minutes of idle time: any scheduled callback would run now and any
    // network call inside it would throw through the sentinel.
    await vi.advanceTimersByTimeAsync(FIVE_MINUTES_MS);
    expect(vi.getTimerCount()).toBe(0);

    // The sentinel is untouched (never restored or replaced) and still armed.
    expect(globalThis.fetch).toBe(guardedFetch);
    expectNetworkSentinelInstalled();

    await store.close();
    adapter = undefined;

    // Closing releases everything: no pending timer or immediate remains.
    expect(vi.getTimerCount()).toBe(0);
  });
});
