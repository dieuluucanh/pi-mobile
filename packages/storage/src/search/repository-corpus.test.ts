/// <reference types="node" />
/**
 * Storage-backed local search proofs — the SAME suite runs against BOTH
 * stores (real `node:sqlite` and IndexedDB via the fake-indexeddb conformance
 * harness), built through the shared conformance adapter so the vault, AAD
 * and store wiring are identical to the shipped stores.
 *
 * Proven here (offline, disposable databases only):
 *
 * - match kinds against REAL stored data: title, body, archive-state;
 * - archived inclusion/exclusion;
 * - post-deletion behavior: a deleted session matches in NEITHER tier;
 * - the result limit and truncation over the real corpus;
 * - scope: only the authorized workspace ids are ever read, and the store's
 *   paged order is preserved;
 * - ZERO WRITES: every stored revision and row is identical after a full
 *   metadata-plus-body search (nothing decrypted is persisted; the only
 *   decrypted bytes are the in-memory scan input); and
 * - structural incognito exclusion: a payload that was never stored is
 *   unreachable through the repository-only corpus.
 */
import 'fake-indexeddb/auto';

import { IDBFactory } from 'fake-indexeddb';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  appendMessage,
  createSessionPayload,
  encodeSessionPayload,
  parseWorkspaceDocument,
  runLocalSearch,
  SearchRunToken,
  type SessionPayload,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { createNodeSqliteDriver } from '../node.js';
import type { StoredSession } from '../ports.js';
import { createStoreAdapter, type StoreAdapter } from '../test-support/store-conformance.js';
import { createRepositorySearchCorpus } from './repository-corpus.js';

// ---------------------------------------------------------------------------
// Fixtures (synthetic only; fixed ids keep the suite deterministic)
// ---------------------------------------------------------------------------

const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';

const SESSION_TITLE_HIT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_BODY_HIT = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const SESSION_SECOND_WS = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const SESSION_EXTRA = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SESSION_ORDER_OLDER = 'ffffffff-ffff-4fff-8fff-fffffffffff1';
const SESSION_ORDER_NEWER = 'ffffffff-ffff-4fff-8fff-fffffffffff2';

const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const T3 = '2026-01-01T00:02:00.000Z';

const NO_CANCEL = { cancelled: false } as const;

function workspaceDocument(workspaceId: string, name: string): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 1,
    workspace_id: workspaceId,
    name,
  });
  if (!result.ok) {
    throw new Error('invalid workspace fixture');
  }
  return result.value;
}

function encodePayload(payload: SessionPayload): string {
  const encoded = encodeSessionPayload(payload);
  if (!encoded.ok) {
    throw new Error('invalid session fixture');
  }
  return encoded.value;
}

async function createWorkspace(
  adapter: StoreAdapter,
  workspaceId: string,
  name: string,
): Promise<void> {
  const created = await adapter.workspaces.create(workspaceDocument(workspaceId, name));
  expect(created.revision).toBe(1);
}

/**
 * Create a stored chat: the first authored turn also supplies the derived
 * title through the store's index (this is how real titles land), later
 * turns are appended as ordinary body text.
 */
async function createChat(
  adapter: StoreAdapter,
  workspaceId: string,
  sessionId: string,
  texts: readonly string[],
  createdAt: string,
  appendNow = T2,
): Promise<StoredSession> {
  let payload = createSessionPayload({ workspaceId, sessionId, createdAt });
  const created = await adapter.sessions.createSession({
    workspaceId,
    sessionId,
    payload: encodePayload(payload),
    now: createdAt,
  });
  let revision = created.revision;
  for (const text of texts) {
    payload = appendMessage(payload, { role: 'user', text, now: appendNow });
    const appended = await adapter.sessions.appendMessage({
      workspaceId,
      sessionId,
      expectedRevision: revision,
      now: appendNow,
      payload: encodePayload(payload),
    });
    revision = appended.revision;
  }
  return adapter.sessions.getSession(workspaceId, sessionId);
}

interface Snapshot {
  readonly workspaces: readonly { id: string; revision: number; index: string }[];
  readonly sessions: readonly { id: string; revision: number }[];
}

async function snapshot(adapter: StoreAdapter): Promise<Snapshot> {
  const workspaces: { id: string; revision: number; index: string }[] = [];
  const sessions: { id: string; revision: number }[] = [];
  for (const stored of await adapter.workspaces.list()) {
    workspaces.push({
      id: stored.document.workspace_id,
      revision: stored.revision,
      index: JSON.stringify(stored.document.sessionIndex),
    });
    for (const entry of stored.document.sessionIndex) {
      const session = await adapter.sessions.getSession(stored.document.workspace_id, entry.id);
      sessions.push({
        id: `${stored.document.workspace_id}/${entry.id}`,
        revision: session.revision,
      });
    }
  }
  return { workspaces, sessions };
}

// ---------------------------------------------------------------------------
// The suite (run once per store)
// ---------------------------------------------------------------------------

function runSearchConformance(label: string, createAdapter: () => StoreAdapter): void {
  describe(`local search over stored data (${label})`, () => {
    let adapter: StoreAdapter;

    beforeEach(async () => {
      adapter = createAdapter();
      await adapter.open();
      await createWorkspace(adapter, WORKSPACE_A, 'Search workspace');
      await createWorkspace(adapter, WORKSPACE_B, 'Other workspace');
      // Title match: the first authored turn supplies the derived title.
      await createChat(adapter, WORKSPACE_A, SESSION_TITLE_HIT, ['Zebra facts'], T1);
      // Body-only match: a term that is NOT in any title.
      await createChat(
        adapter,
        WORKSPACE_A,
        SESSION_BODY_HIT,
        ['Trip planning', 'bring the quokka-striped notebook'],
        T2,
      );
      await createChat(adapter, WORKSPACE_A, SESSION_OTHER, ['Groceries', 'milk'], T3);
      await createChat(adapter, WORKSPACE_B, SESSION_SECOND_WS, ['Zebra across workspaces'], T1);
    });

    afterEach(async () => {
      await adapter.close();
    });

    function corpusFor(workspaceIds: readonly string[]) {
      return createRepositorySearchCorpus({
        workspaces: adapter.workspaces,
        sessions: adapter.sessions,
        workspaceIds,
      });
    }

    it('matches a stored TITLE with kind "title"', async () => {
      const outcome = await runLocalSearch({
        query: 'zebra facts',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.results.map((result) => result.sessionId)).toEqual([SESSION_TITLE_HIT]);
      expect(outcome.results[0]?.kind).toBe('title');
      expect(outcome.results[0]?.archived).toBe(false);
    });

    it('matches a stored BODY LINE with kind "body" and an original-text snippet', async () => {
      const outcome = await runLocalSearch({
        query: 'quokka-striped',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(outcome.results).toHaveLength(1);
      expect(outcome.results[0]?.sessionId).toBe(SESSION_BODY_HIT);
      expect(outcome.results[0]?.kind).toBe('body');
      const snippet = outcome.results[0]?.snippet;
      expect(snippet?.text.slice(snippet.matchStart, snippet.matchEnd)).toBe('quokka-striped');
    });

    it('matches the ARCHIVE STATE with kind "archive-state" and honours inclusion', async () => {
      const stored = await adapter.sessions.getSession(WORKSPACE_A, SESSION_BODY_HIT);
      await adapter.sessions.setSessionArchived({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_BODY_HIT,
        expectedRevision: stored.revision,
        now: T3,
        archived: true,
      });

      // Excluded by default: neither tier may surface it.
      const excluded = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(excluded.results.map((result) => result.sessionId)).toEqual([SESSION_TITLE_HIT]);
      expect(excluded.skippedArchived).toBe(1);

      // Included: labelled archived, and the state itself is matchable.
      const included = await runLocalSearch({
        query: 'archived',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(included.results.map((result) => result.sessionId)).toEqual([SESSION_BODY_HIT]);
      expect(included.results[0]?.kind).toBe('archive-state');
      expect(included.results[0]?.archived).toBe(true);
    });

    it('a DELETED session matches in neither tier (no tombstone to leak)', async () => {
      const stored = await adapter.sessions.getSession(WORKSPACE_A, SESSION_BODY_HIT);
      await adapter.sessions.deleteSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_BODY_HIT,
        expectedRevision: stored.revision,
      });

      const titleProbe = await runLocalSearch({
        query: 'trip planning',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(titleProbe.results).toHaveLength(0);

      const bodyProbe = await runLocalSearch({
        query: 'quokka-striped',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(bodyProbe.results).toHaveLength(0);
      // A deleted row cannot be "recovered" by search: it is not in the
      // corpus at all (the recoverableDeleted seam stays unset).
      expect(bodyProbe.scopeSessions).toBe(2);
    });

    it('applies the result limit and reports truncation over real stored data', async () => {
      await createChat(adapter, WORKSPACE_A, SESSION_EXTRA, ['Zebra third'], T3);
      const capped = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
        limits: { resultLimit: 1 },
      });
      expect(capped.results).toHaveLength(1);
      expect(capped.matchedTotal).toBe(2);
      expect(capped.truncated).toBe(true);

      const uncapped = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
        limits: { resultLimit: 10 },
      });
      expect(uncapped.truncated).toBe(false);
      expect(uncapped.matchedTotal).toBe(2);
    });

    it('reads ONLY the authorized scope and preserves the store paged order', async () => {
      // Scope A only: entries keep EXACTLY the store's session-index order
      // (updatedAt DESC, id ASC). Every fixture shares one append timestamp,
      // so the order is id-ascending and the title hit 'Zebra facts' (id
      // aaaa…) is the FIRST index row.
      const scoped = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(scoped.results.map((result) => result.sessionId)).toEqual([SESSION_TITLE_HIT]);
      expect(scoped.results[0]?.sequence).toBe(0);

      // Scope A+B: A's entries come first in scope order, then B's.
      const wide = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_A, WORKSPACE_B]),
        signal: NO_CANCEL,
      });
      expect(wide.results.map((result) => result.sessionId)).toEqual([
        SESSION_TITLE_HIT,
        SESSION_SECOND_WS,
      ]);
      expect(wide.results.map((result) => result.workspaceId)).toEqual([WORKSPACE_A, WORKSPACE_B]);
      expect(wide.results.map((result) => result.sequence)).toEqual([0, 3]);
    });

    it('uses updatedAt DESC, id ASC rather than session-index insertion order', async () => {
      await createChat(adapter, WORKSPACE_B, SESSION_ORDER_OLDER, ['Ordering zebra older'], T1, T1);
      await createChat(adapter, WORKSPACE_B, SESSION_ORDER_NEWER, ['Ordering zebra newer'], T3, T3);

      const outcome = await runLocalSearch({
        query: 'ordering',
        includeArchived: false,
        corpus: corpusFor([WORKSPACE_B]),
        signal: NO_CANCEL,
      });
      expect(outcome.results.map((result) => result.sessionId)).toEqual([
        SESSION_ORDER_NEWER,
        SESSION_ORDER_OLDER,
      ]);
    });

    it('writes NOTHING: every stored revision is identical after a full scan', async () => {
      const before = await snapshot(adapter);
      const outcome = await runLocalSearch({
        // 'milk' matches no title: the body tier must really decrypt-scan.
        query: 'milk',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A, WORKSPACE_B]),
        signal: NO_CANCEL,
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.results.map((result) => result.sessionId)).toEqual([SESSION_OTHER]);
      // The scan actually decrypted bodies in memory (the body tier ran).
      expect(outcome.scannedBodies).toBe(4);
      const after = await snapshot(adapter);
      expect(after).toEqual(before);
    });

    it('never sees an unstored (incognito-shaped) payload: structural exclusion', async () => {
      // An "incognito" chat exists ONLY as an in-memory payload — it was
      // never written through any repository. The corpus is built from the
      // repository ports alone, so there is no path by which it could match.
      const ephemeral = encodeSessionPayload(
        appendMessage(
          createSessionPayload({
            workspaceId: WORKSPACE_A,
            sessionId: SESSION_OTHER,
            createdAt: T3,
          }),
          { role: 'user', text: 'zebra ephemeral never stored', now: T3 },
        ),
      );
      expect(ephemeral.ok).toBe(true);

      const outcome = await runLocalSearch({
        query: 'ephemeral never stored',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(outcome.results).toHaveLength(0);
      // The DURABLE body of the same session id was searched instead.
      const real = await runLocalSearch({
        query: 'milk',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A]),
        signal: NO_CANCEL,
      });
      expect(real.results.map((result) => result.sessionId)).toEqual([SESSION_OTHER]);
    });

    it('reports a failed workspace listing as a partial scan', async () => {
      const corpus = createRepositorySearchCorpus({
        workspaces: {
          ...adapter.workspaces,
          async get(workspaceId) {
            if (workspaceId === WORKSPACE_B) {
              throw new Error('synthetic workspace read failure');
            }
            return adapter.workspaces.get(workspaceId);
          },
        },
        sessions: adapter.sessions,
        workspaceIds: [WORKSPACE_A, WORKSPACE_B],
      });
      const outcome = await runLocalSearch({
        query: 'zebra',
        includeArchived: false,
        corpus,
        signal: NO_CANCEL,
      });
      expect(outcome.status).toBe('completed');
      expect(outcome.partial).toBe(true);
      expect(corpus.listingIncomplete()).toBe(true);
      expect(outcome.results.map((result) => result.sessionId)).toEqual([SESSION_TITLE_HIT]);
    });

    it('a cancelled (lock-invalidated) run returns nothing and changes nothing', async () => {
      const before = await snapshot(adapter);
      const token = new SearchRunToken();
      token.cancel();
      const outcome = await runLocalSearch({
        query: 'zebra',
        includeArchived: true,
        corpus: corpusFor([WORKSPACE_A, WORKSPACE_B]),
        signal: token,
      });
      expect(outcome.status).toBe('cancelled');
      expect(outcome.results).toHaveLength(0);
      expect(await snapshot(adapter)).toEqual(before);
    });
  });
}

// ---------------------------------------------------------------------------
// Both stores, one suite
// ---------------------------------------------------------------------------

const directory = mkdtempSync(join(tmpdir(), 'pi-search-conformance-'));
let fileCounter = 0;
let databaseCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

runSearchConformance('node:sqlite', () => {
  fileCounter += 1;
  return createStoreAdapter('sqlite', {
    databasePath: join(directory, `search-${String(fileCounter)}.sqlite`),
    createDriver: createNodeSqliteDriver,
  });
});

runSearchConformance('IndexedDB', () => {
  databaseCounter += 1;
  return createStoreAdapter('indexeddb', {
    idbFactory: indexedDB,
    createIdbFactory: () => new IDBFactory(),
    databaseName: `pi-search-conformance-${String(databaseCounter)}`,
  });
});
