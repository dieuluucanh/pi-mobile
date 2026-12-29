/// <reference types="node" />
// Provisioning interruption, race and quota-failure proofs on both stores.
import 'fake-indexeddb/auto';

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import {
  BOOTSTRAP_PROVISIONING_STEPS,
  parseWorkspaceDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import { IDBFactory } from 'fake-indexeddb';
import { afterAll, describe, expect, it } from 'vitest';

import type { RandomSource } from './adapters/crypto/shared.js';
import { createWebCryptoCryptoPort } from './adapters/crypto/webcrypto.js';
import { createWebHistoryKeyStore, WEB_HISTORY_KEY_HANDLE } from './adapters/web-history-key.js';
import { ensureDefaultWorkspace, provisionHistoryProfile } from './bootstrap.js';
import { createNodeSqliteDriver } from './node.js';
import type { WorkspaceRepository } from './ports.js';
import type { IdbFactoryLike } from './store/indexeddb-store.js';
import { createStoreAdapter, type StoreAdapter } from './test-support/store-conformance.js';
import { createVault, parseVaultEnvelope, type VaultPersistence } from './vault/index.js';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_WORKSPACE_ID = '99999999-9999-4999-8999-999999999999';
const PROJECT_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_PROJECT_ID = '88888888-8888-4888-8888-888888888888';

const directory = mkdtempSync(join(tmpdir(), 'pi-bootstrap-'));
let sqliteCounter = 0;
let idbCounter = 0;

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});

function sqliteAdapter(): StoreAdapter {
  sqliteCounter += 1;
  return createStoreAdapter('sqlite', {
    databasePath: join(directory, `bootstrap-${String(sqliteCounter)}.sqlite`),
    createDriver: createNodeSqliteDriver,
  });
}

function indexedDbAdapter(): StoreAdapter {
  idbCounter += 1;
  return createStoreAdapter('indexeddb', {
    idbFactory: indexedDB,
    createIdbFactory: () => new IDBFactory(),
    databaseName: `pi-bootstrap-${String(idbCounter)}`,
  });
}

function otherWorkspace(): WorkspaceDocument {
  const result = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: OTHER_WORKSPACE_ID,
    name: 'Existing workspace',
    projects: [
      {
        id: OTHER_PROJECT_ID,
        name: 'My chats',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ],
    defaultProjectId: OTHER_PROJECT_ID,
    lastActiveProjectId: OTHER_PROJECT_ID,
  });
  if (!result.ok) {
    throw new Error('invalid existing workspace');
  }
  return result.value;
}

function quotaError(): Error {
  const error = new Error('quota exceeded');
  error.name = 'QuotaExceededError';
  return error;
}

for (const [label, makeAdapter] of [
  ['sqlite', sqliteAdapter],
  ['indexeddb', indexedDbAdapter],
] as const) {
  describe(`bootstrap provisioning (${label})`, () => {
    it('two concurrent callers converge on ONE default pair with zero empty sessions', async () => {
      const adapter = makeAdapter();
      await adapter.open();
      try {
        const [first, second] = await Promise.all([
          ensureDefaultWorkspace({
            repository: adapter.workspaces,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
          }),
          ensureDefaultWorkspace({
            repository: adapter.workspaces,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
          }),
        ]);
        expect(first.document.workspace_id).toBe(WORKSPACE_ID);
        expect(second.document.workspace_id).toBe(WORKSPACE_ID);
        const workspaces = await adapter.workspaces.list();
        expect(workspaces).toHaveLength(1);
        expect(workspaces[0]?.document.projects).toHaveLength(1);
        expect(workspaces[0]?.document.projects[0]?.name).toBe('My chats');
        expect(workspaces[0]?.document.name).toBe('Personal');
        expect(workspaces[0]?.document.sessionIndex).toEqual([]);
        expect(await adapter.sessions.listSessions(WORKSPACE_ID)).toEqual([]);
      } finally {
        await adapter.close();
      }
    });

    it('interrupting before create, during create, or after create resumes once', async () => {
      const adapter = makeAdapter();
      await adapter.open();
      try {
        // Interrupt before create: nothing stored, retry creates the pair once.
        await expect(
          ensureDefaultWorkspace({
            repository: adapter.workspaces,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
            beforeCreate: () => {
              throw new Error('interrupted-before');
            },
          }),
        ).rejects.toThrow('interrupted-before');
        expect(await adapter.workspaces.list()).toEqual([]);

        // Interrupt during create (quota failure): still nothing stored.
        const quotaRepo: WorkspaceRepository = {
          create: async () => {
            throw quotaError();
          },
          get: (id) => adapter.workspaces.get(id),
          list: () => adapter.workspaces.list(),
          update: (doc, rev) => adapter.workspaces.update(doc, rev),
          updateWithSessionDeletions: (doc, rev, ids) =>
            adapter.workspaces.updateWithSessionDeletions(doc, rev, ids),
          delete: (id, rev) => adapter.workspaces.delete(id, rev),
        };
        await expect(
          ensureDefaultWorkspace({
            repository: quotaRepo,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
          }),
        ).rejects.toMatchObject({ name: 'QuotaExceededError' });
        expect(await adapter.workspaces.list()).toEqual([]);

        // Interrupt after create: the row exists and a retry returns it.
        await expect(
          ensureDefaultWorkspace({
            repository: adapter.workspaces,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
            afterCreate: () => {
              throw new Error('interrupted-after');
            },
          }),
        ).rejects.toThrow('interrupted-after');
        const stored = await ensureDefaultWorkspace({
          repository: adapter.workspaces,
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
        });
        expect(stored.document.workspace_id).toBe(WORKSPACE_ID);
        expect(await adapter.workspaces.list()).toHaveLength(1);
        expect(await adapter.sessions.listSessions(WORKSPACE_ID)).toEqual([]);
      } finally {
        await adapter.close();
      }
    });

    it('interrupting every history provisioning step resumes once with no empty chats', async () => {
      let counter = 0;
      class CounterRandom implements RandomSource {
        randomBytes(length: number): Uint8Array {
          counter += 1;
          const bytes = new Uint8Array(length);
          let value = counter;
          for (let index = length - 1; index >= 0; index -= 1) {
            bytes[index] = value & 0xff;
            value = Math.floor(value / 256);
          }
          return bytes;
        }
      }
      class MemoryPersistence implements VaultPersistence {
        envelope: string | undefined;
        async readEnvelope(): Promise<string | undefined> {
          return this.envelope;
        }
        async writeEnvelope(envelope: string): Promise<void> {
          this.envelope = envelope;
        }
        async clear(): Promise<void> {
          this.envelope = undefined;
        }
      }

      for (const failStep of BOOTSTRAP_PROVISIONING_STEPS) {
        for (const phase of ['before', 'after'] as const) {
          const run = ++idbCounter;
          const adapter = makeAdapter();
          await adapter.open();
          const factory = new IDBFactory() as unknown as IdbFactoryLike;
          const databaseName = `pi-provision-interrupt-${String(run)}`;
          const persistence = new MemoryPersistence();
          const random = new CounterRandom();
          let idCounter = 0;
          const makeKeys = () =>
            createWebHistoryKeyStore({
              factory,
              databaseName,
              random,
              newId: () => `00000000-0000-4000-8000-${String((idCounter += 1)).padStart(12, '0')}`,
            });
          const makeVault = (historyKeys: ReturnType<typeof makeKeys>) =>
            createVault({
              crypto: createWebCryptoCryptoPort(random),
              historyKeys,
              persistence,
            });
          const detectKeySource = (): 'history-key' | null => {
            if (persistence.envelope === undefined) {
              return null;
            }
            return parseVaultEnvelope(persistence.envelope).keySource === 'history-key'
              ? 'history-key'
              : null;
          };

          try {
            const firstKeys = makeKeys();
            const firstVault = makeVault(firstKeys);
            await expect(
              provisionHistoryProfile({
                vault: firstVault,
                historyKeys: firstKeys,
                repository: adapter.workspaces,
                handle: WEB_HISTORY_KEY_HANDLE,
                envelopePresent: false,
                keySource: null,
                hooks: {
                  ...(phase === 'before'
                    ? {
                        beforeStep: (step) => {
                          if (step === failStep) {
                            throw new Error(`interrupted-${phase}-${step}`);
                          }
                        },
                      }
                    : {
                        afterStep: (step) => {
                          if (step === failStep) {
                            throw new Error(`interrupted-${phase}-${step}`);
                          }
                        },
                      }),
                },
              }),
            ).rejects.toThrow(`interrupted-${phase}-${failStep}`);

            // Restart/resume with the same persisted origin backing.
            const resumedKeys = makeKeys();
            const resumedVault = makeVault(resumedKeys);
            const workspace = await provisionHistoryProfile({
              vault: resumedVault,
              historyKeys: resumedKeys,
              repository: adapter.workspaces,
              handle: WEB_HISTORY_KEY_HANDLE,
              envelopePresent: persistence.envelope !== undefined,
              keySource: detectKeySource(),
            });
            expect(workspace.document.name).toBe('Personal');
            expect(workspace.document.projects).toHaveLength(1);
            expect(workspace.document.projects[0]?.name).toBe('My chats');
            expect(workspace.document.sessionIndex).toEqual([]);
            expect(await adapter.workspaces.list()).toHaveLength(1);
            expect(await adapter.sessions.listSessions(workspace.document.workspace_id)).toEqual(
              [],
            );
          } finally {
            await adapter.close();
          }
        }
      }
    });

    it('quota failure never touches existing prior data', async () => {
      const adapter = makeAdapter();
      await adapter.open();
      try {
        const existing = otherWorkspace();
        await adapter.workspaces.create(existing);
        const before = await adapter.workspaces.get(OTHER_WORKSPACE_ID);

        const failingRepo: WorkspaceRepository = {
          create: async () => {
            throw quotaError();
          },
          get: (id) => adapter.workspaces.get(id),
          list: () => adapter.workspaces.list(),
          update: (doc, rev) => adapter.workspaces.update(doc, rev),
          updateWithSessionDeletions: (doc, rev, ids) =>
            adapter.workspaces.updateWithSessionDeletions(doc, rev, ids),
          delete: (id, rev) => adapter.workspaces.delete(id, rev),
        };
        await expect(
          ensureDefaultWorkspace({
            repository: failingRepo,
            workspaceId: WORKSPACE_ID,
            projectId: PROJECT_ID,
          }),
        ).rejects.toMatchObject({ name: 'QuotaExceededError' });

        const after = await adapter.workspaces.get(OTHER_WORKSPACE_ID);
        expect(after).toEqual(before);
        expect(await adapter.workspaces.list()).toHaveLength(1);

        // The fault clears: the default pair is created once; prior data stays.
        await ensureDefaultWorkspace({
          repository: adapter.workspaces,
          workspaceId: WORKSPACE_ID,
          projectId: PROJECT_ID,
        });
        expect(await adapter.workspaces.list()).toHaveLength(2);
        expect((await adapter.workspaces.get(OTHER_WORKSPACE_ID)).document).toEqual(
          before.document,
        );
      } finally {
        await adapter.close();
      }
    });
  });
}
