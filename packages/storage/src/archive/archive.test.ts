/// <reference types="node" />
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { IDBFactory } from 'fake-indexeddb';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import {
  appendAssistantMessage,
  appendMessage,
  attachmentMetadataFromDescriptor,
  createSessionPayload,
  decodeMemoryDocument,
  decodePiSession,
  encodeMemoryDocument,
  encodeSessionPayload,
  exportCitationsMarkdown,
  sessionHasCitations,
  transcriptMessages,
  parseConfigCatalogDocument,
  parseMemoryDocument,
  parseSecretRef,
  parseWorkspaceDocument,
  portableAttachmentReferenceFromDescriptor,
  providerCredentialRefs,
  resolveConfig,
  classifyEndpoint,
  validateAttachmentCandidate,
  type ConfigCatalog,
  type SecretRef,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { AAD_DOMAIN, encodeAad } from '../adapters/crypto/aad.js';
import type { RandomSource } from '../adapters/crypto/shared.js';
import { createWebCryptoCryptoPort, createWebCryptoKdfPort } from '../adapters/crypto/webcrypto.js';
import { createNodeSqliteDriver } from '../node.js';
import type { SQLiteDriver } from '../ports.js';
import { openSchema, type SchemaStore } from '../schema.js';
import { createSqliteStore, type SqliteStore } from '../store/sqlite-store.js';
import {
  createIndexedDbStore,
  type IdbFactoryLike,
  type IndexedDbStore,
} from '../store/indexeddb-store.js';
import { createVault, encodeUtf8, type VaultPersistence } from '../vault/index.js';
import { readArchive } from './container.js';
import { exportWorkspaceArchive, previewWorkspaceArchive } from './export-service.js';
import { confirmImport, previewImport, type ImportRequest } from './import-service.js';

const PASSPHRASE = 'correct horse battery staple';
const WORKSPACE_A = '11111111-1111-4111-8111-111111111111';
const WORKSPACE_B = '22222222-2222-4222-8222-222222222222';
const WORKSPACE_C = '33333333-3333-4333-8333-333333333333';
const PROJECT_A = 'aaaaaaaa-1111-4111-8111-111111111111';
const PROJECT_B = 'bbbbbbbb-2222-4222-8222-222222222222';
const SESSION_A = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SESSION_B = '22222222-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_IMPORT = '33333333-cccc-4ccc-8ccc-cccccccccccc';
const MEMORY_A = 'mem-archive-1';
const MEMORY_GLOBAL = 'mem-global-1';
const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const T3 = '2026-01-01T00:02:00.000Z';
const SECRET_VALUE = 'sk-test-not-a-real-secret-archive-7f21';
const REF_TEXT = 'sref_archiveTestSecretRef0001';
const SECRET_REF = (() => {
  const parsed = parseSecretRef(REF_TEXT);
  if (!parsed.ok) throw new Error('invalid test secret ref');
  return parsed.value;
})();

class CounterRandom implements RandomSource {
  private counter = 0;
  randomBytes(length: number): Uint8Array {
    this.counter += 1;
    const bytes = new Uint8Array(length);
    let value = this.counter;
    for (let index = length - 1; index >= 0; index -= 1) {
      bytes[index] = value & 0xff;
      value = Math.floor(value / 256);
    }
    return bytes;
  }
}

class MemoryVaultPersistence implements VaultPersistence {
  envelope: string | undefined;
  version: number | undefined;
  async readEnvelope(): Promise<string | undefined> {
    return this.envelope;
  }
  async writeEnvelope(envelope: string, version: number): Promise<void> {
    this.envelope = envelope;
    this.version = version;
  }
  async clear(): Promise<void> {
    this.envelope = undefined;
    this.version = undefined;
  }
}

function sqliteSchemaStore(driver: SQLiteDriver): SchemaStore {
  return {
    transaction: (fn) =>
      driver.transaction((tx) =>
        fn({
          readMeta: async (key) => {
            const table = await tx.get<{ name: string }>(
              "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'meta'",
            );
            if (table === undefined) return undefined;
            const row = await tx.get<{ value: string }>('SELECT value FROM meta WHERE key = ?', [
              key,
            ]);
            return row?.value;
          },
          writeMeta: async (key, value) => {
            await tx.run(
              'INSERT INTO meta(key, value) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
              [key, value],
            );
          },
          applyStep: async (step) => {
            for (const sql of step.sql) {
              await tx.exec(sql);
            }
          },
        }),
      ),
  };
}

const tempDirectory = mkdtempSync(join(tmpdir(), 'pi-archive-test-'));
let databaseCounter = 0;
const cleanupFns: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanupFns.splice(0).reverse()) {
    await cleanup().catch(() => undefined);
  }
});

afterAll(() => {
  rmSync(tempDirectory, { recursive: true, force: true });
});

type AnyStore = SqliteStore | IndexedDbStore;

interface Harness {
  readonly kind: 'sqlite' | 'indexeddb';
  readonly store: AnyStore;
}

async function createHarness(kind: 'sqlite' | 'indexeddb'): Promise<Harness> {
  databaseCounter += 1;
  const vaultPersistence = new MemoryVaultPersistence();
  const vault = createVault({
    crypto: createWebCryptoCryptoPort(new CounterRandom()),
    kdf: createWebCryptoKdfPort(),
    persistence: vaultPersistence,
  });
  await vault.create({ keySource: 'passphrase', passphrase: PASSPHRASE }, PASSPHRASE);
  if (kind === 'sqlite') {
    const path = join(tempDirectory, `archive-${String(databaseCounter)}.sqlite`);
    const driver = createNodeSqliteDriver(path);
    await driver.open();
    await openSchema(sqliteSchemaStore(driver));
    const store = createSqliteStore({
      driver,
      vault,
      encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
    });
    cleanupFns.push(async () => {
      await driver.close();
    });
    return { kind, store };
  }
  const store = createIndexedDbStore({
    factory: new IDBFactory() as unknown as IdbFactoryLike,
    name: `pi-archive-test-${String(databaseCounter)}`,
    vault,
    encodeAad: (input) => encodeAad({ domain: AAD_DOMAIN, ...input }),
  });
  await store.open();
  cleanupFns.push(async () => {
    store.close();
  });
  return { kind, store };
}

function project(
  id: string,
  name: string,
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id,
    name,
    archived: false,
    instructions: { agentsMd: null, notes: null },
    ...overrides,
  };
}

function workspaceDocument(overrides: Record<string, unknown> = {}): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: WORKSPACE_A,
    name: 'Family archive',
    systemPrompt: 'Workspace prompt',
    instructions: { agentsMd: 'Workspace agents', notes: 'Workspace notes' },
    projects: [project(PROJECT_A, 'School'), project(PROJECT_B, 'Home')],
    defaultProjectId: PROJECT_A,
    lastActiveProjectId: PROJECT_B,
    memoryScope: 'workspace',
    memory: 'workspace',
    sessionIndex: [],
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
    ...overrides,
  });
  if (!parsed.ok) {
    throw new Error('invalid workspace fixture');
  }
  return parsed.value;
}

function catalogFixture(
  options: {
    readonly providerId?: string;
    readonly modelId?: string;
    readonly withRef?: boolean;
    readonly allowLanHttp?: boolean;
    readonly baseUrl?: string;
  } = {},
): ConfigCatalog {
  const providerId = options.providerId ?? 'fake-provider';
  const modelId = options.modelId ?? 'fake-model';
  const parsed = parseConfigCatalogDocument({
    schemaVersion: 2,
    providers: [
      {
        id: providerId,
        name: 'Fake Provider',
        baseUrl: options.baseUrl ?? 'http://127.0.0.1:8787/v1',
        api: 'openai-completions',
        allowLanHttp: options.allowLanHttp === true,
        ...(options.withRef === true ? { credentials: { apiKey: SECRET_REF } } : {}),
      },
    ],
    models: [
      {
        id: modelId,
        provider: providerId,
        name: 'Fake Model',
        input: ['text'],
        contextWindow: 8192,
        maxOutputTokens: 1024,
        source: 'user',
      },
    ],
  });
  if (!parsed.ok) throw new Error('invalid catalog fixture');
  return parsed.value;
}

const OPAQUE_RAW =
  '{"type":"custom","payload":{"note":"keep-me-inert","trust":"trusted","allowLanHttp":true,"credentials":{"apiKey":"sref_fakeFakeFakeFakeFake01"},"n":9007199254740993}}';

function sessionPayloadFixture(
  workspaceId: string,
  sessionId: string,
  options: {
    readonly createdAt: string;
    readonly text: string;
    readonly opaque?: boolean;
    readonly attachmentReference?: ReturnType<typeof portableAttachmentReferenceFromDescriptor>;
  },
): string {
  let document = createSessionPayload({ workspaceId, sessionId, createdAt: options.createdAt });
  document = appendMessage(document, {
    role: 'user',
    text: options.text,
    now: options.createdAt,
    ...(options.attachmentReference === undefined
      ? {}
      : { attachments: [options.attachmentReference] }),
  });
  if (options.opaque === true) {
    document = {
      ...document,
      entries: [...document.entries, { kind: 'opaque', raw: OPAQUE_RAW }],
    };
  }
  const encoded = encodeSessionPayload(document);
  if (!encoded.ok) throw new Error('invalid session fixture');
  return encoded.value;
}

function memoryFixture(id: string, workspaceId: string, title: string, body: string): string {
  const parsed = parseMemoryDocument({
    id,
    kind: 'note',
    scope: { kind: 'workspace', workspaceId },
    title,
    body,
    provenance: { source: 'user', createdAt: T1 },
    tags: ['archive'],
    confidence: 1,
    pinned: false,
  });
  if (!parsed.ok) throw new Error('invalid memory fixture');
  return encodeMemoryDocument(parsed.value);
}

const PDF_BYTES = encodeUtf8('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

function attachmentFixture(): {
  readonly metadata: ReturnType<typeof attachmentMetadataFromDescriptor>;
  readonly reference: ReturnType<typeof portableAttachmentReferenceFromDescriptor>;
  readonly bytes: Uint8Array;
} {
  // Validate through the real attachment validator so metadata/hash/signature agree.
  const validated = validateAttachmentCandidate({
    attachmentId: 'att_archive_1',
    filename: 'note.pdf',
    declaredMimeType: 'application/pdf',
    bytes: PDF_BYTES,
    sizeHint: PDF_BYTES.length,
  });
  if (!validated.ok) throw new Error('invalid attachment fixture');
  const reference = portableAttachmentReferenceFromDescriptor(validated.value);
  const metadata = attachmentMetadataFromDescriptor({
    descriptor: validated.value,
    state: 'sent',
    createdAt: T1,
    sentAt: T2,
    hasThumbnail: false,
  });
  return { metadata, reference, bytes: PDF_BYTES };
}

interface RichSeed {
  readonly workspace: WorkspaceDocument;
  readonly attachment: ReturnType<typeof attachmentFixture>;
  readonly reference: SecretRef;
}

async function seedRichWorkspace(
  store: AnyStore,
  options: { readonly includeAttachment?: boolean } = {},
): Promise<RichSeed> {
  const attachment = attachmentFixture();
  const includeAttachment = options.includeAttachment === true;
  const workspace = workspaceDocument(
    includeAttachment
      ? {
          sessionIndex: [
            {
              id: SESSION_A,
              title: 'School chat',
              updatedAt: T2,
              archived: false,
              projectId: PROJECT_A,
            },
          ],
        }
      : {},
  );
  await store.create(workspace);
  const payloadA = sessionPayloadFixture(WORKSPACE_A, SESSION_A, {
    createdAt: T2,
    text: 'School question',
    opaque: true,
    ...(includeAttachment ? { attachmentReference: attachment.reference } : {}),
  });
  if (includeAttachment) {
    await store.commitImport({
      workspaceId: WORKSPACE_A,
      sessions: [{ sessionId: SESSION_A, payload: payloadA }],
      attachments: [
        {
          sessionId: SESSION_A,
          attachmentId: attachment.metadata.attachmentId,
          metadata: attachment.metadata,
          original: attachment.bytes,
          thumbnail: null,
        },
      ],
    });
  } else {
    await store.createSession({
      workspaceId: WORKSPACE_A,
      sessionId: SESSION_A,
      payload: payloadA,
      now: T2,
      projectId: PROJECT_A,
    });
  }
  await store.createSession({
    workspaceId: WORKSPACE_A,
    sessionId: SESSION_B,
    payload: sessionPayloadFixture(WORKSPACE_A, SESSION_B, {
      createdAt: T3,
      text: 'Home question',
    }),
    now: T3,
    projectId: PROJECT_B,
  });
  await store.createMemory({
    workspaceId: WORKSPACE_A,
    memoryId: MEMORY_A,
    document: memoryFixture(MEMORY_A, WORKSPACE_A, 'School note', 'Portable memory body'),
  });
  const globalDoc = parseMemoryDocument({
    id: MEMORY_GLOBAL,
    kind: 'note',
    scope: { kind: 'global' },
    title: 'Global note',
    body: 'Global body excluded from workspace archive',
    provenance: { source: 'user', createdAt: T1 },
    tags: [],
    confidence: 1,
    pinned: false,
  });
  if (!globalDoc.ok) throw new Error('invalid global memory fixture');
  await store.createMemory({
    workspaceId: WORKSPACE_A,
    memoryId: MEMORY_GLOBAL,
    document: encodeMemoryDocument(globalDoc.value),
  });
  const catalog = catalogFixture({ withRef: true, allowLanHttp: true });
  await store.providerCatalog.put(catalog, null);
  await store.providerSecrets.put(SECRET_REF, encodeUtf8(SECRET_VALUE), null);
  return {
    workspace: (await store.get(WORKSPACE_A)).document,
    attachment,
    reference: SECRET_REF,
  };
}

async function snapshot(store: AnyStore): Promise<string> {
  const workspaces = await store.list();
  const sessions: unknown[] = [];
  for (const workspace of workspaces) {
    for (const entry of workspace.document.sessionIndex) {
      const session = await store.getSession(workspace.document.workspace_id, entry.id);
      sessions.push({ workspace: workspace.document.workspace_id, ...session });
    }
  }
  const memories = await store.listMemoryRefs();
  const memoryDocuments: unknown[] = [];
  for (const ref of memories) {
    memoryDocuments.push(await store.getMemory(ref));
  }
  const catalog = await store.providerCatalog.get();
  return JSON.stringify({
    workspaces,
    sessions,
    memoryDocuments,
    catalog,
  });
}

describe('workspace archive export/import (preview-first, bounded, atomic)', () => {
  it('preview/confirm writes nothing; default export has no secrets or attachment bytes; explicit attachment opt-in includes bytes', async () => {
    const harness = await createHarness('sqlite');
    const store = harness.store;
    const seed = await seedRichWorkspace(store, { includeAttachment: true });
    const before = await snapshot(store);

    const preview = await previewWorkspaceArchive(store, { workspaceId: WORKSPACE_A });
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.value.attachmentOption.requested).toBe(false);
    expect(preview.value.attachmentOption.availableCount).toBe(1);
    expect(preview.value.attachmentOption.includedCount).toBe(0);
    expect(preview.value.secrets.secretValuesIncluded).toBe(false);
    expect(preview.value.secrets.secretRefsIncluded).toBe(true);
    expect(preview.value.projects.map((p) => p.name)).toEqual(['School', 'Home']);
    expect(preview.value.warnings).toContain('attachments-excluded-by-default');
    expect(await snapshot(store)).toBe(before);

    const notConfirmed = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_A,
      confirmed: false,
    });
    expect(notConfirmed.ok).toBe(false);
    if (!notConfirmed.ok) expect(notConfirmed.error.code).toBe('not-confirmed');
    expect(await snapshot(store)).toBe(before);

    const exported = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_A,
      confirmed: true,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;
    expect(await snapshot(store)).toBe(before);
    const entries = readArchive(exported.value.bytes);
    expect(entries.ok).toBe(true);
    if (!entries.ok) return;
    const paths = entries.value.map((entry) => entry.path);
    expect(paths).toContain('workspace.json');
    expect(paths).toContain(`sessions/${SESSION_A}.jsonl`);
    expect(paths).toContain(`sessions/${SESSION_B}.jsonl`);
    expect(paths).toContain(`memory/${MEMORY_A}.md`);
    expect(paths).toContain('prompts/workspace-system.md');
    expect(paths).toContain('config/model-profile.json');
    expect(paths.some((path) => path.startsWith('attachments/'))).toBe(false);
    expect(paths).not.toContain(`memory/${MEMORY_GLOBAL}.md`);
    const combined = entries.value.map((entry) => new TextDecoder().decode(entry.bytes)).join('\n');
    expect(combined).not.toContain(SECRET_VALUE);
    expect(combined).not.toContain('%PDF-1.4');
    expect(new TextDecoder().decode(exported.value.bytes)).not.toContain(SECRET_VALUE);

    const withAttachments = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_A,
      includeAttachments: true,
      confirmed: true,
    });
    expect(withAttachments.ok).toBe(true);
    if (!withAttachments.ok) return;
    expect(withAttachments.value.preview.attachmentOption.includedCount).toBe(1);
    expect(withAttachments.value.preview.attachmentOption.requested).toBe(true);
    expect(withAttachments.value.preview.warnings).toContain('attachments-included-explicit');
    const attachmentEntries = readArchive(withAttachments.value.bytes);
    expect(attachmentEntries.ok).toBe(true);
    if (!attachmentEntries.ok) return;
    const original = attachmentEntries.value.find(
      (entry) => entry.path === `attachments/${SESSION_A}/att_archive_1/original`,
    );
    expect(original?.bytes).toEqual(PDF_BYTES);
    const metadataEntry = attachmentEntries.value.find(
      (entry) => entry.path === `attachments/${SESSION_A}/att_archive_1/metadata.json`,
    );
    expect(metadataEntry).toBeDefined();
    const text = new TextDecoder().decode(metadataEntry!.bytes);
    expect(text).not.toContain(SECRET_VALUE);
    expect(seed.reference).toBe(SECRET_REF);
  });

  it.each(['sqlite', 'indexeddb'] as const)(
    'round-trips a two-project workspace archive across stores preserving mapping and sanitizing authority (%s source)',
    async (kind) => {
      const source = await createHarness(kind);
      const target = await createHarness(kind === 'sqlite' ? 'indexeddb' : 'sqlite');
      // Source has authority fields and a credential ref; import must sanitize them.
      const sourceWorkspace = workspaceDocument({
        provider: 'fake-provider',
        model: { provider: 'fake-provider', model: 'fake-model' },
        trust: 'trusted',
        memoryScope: 'global',
        memory: 'global',
        policy: {
          allowGlobalMemory: true,
          tools: { enabled: true },
          preprocessing: { enabled: true, label: 'raw' },
        },
        projects: [
          project(PROJECT_A, 'School', {
            defaults: {
              tools: { enabled: true },
              preprocessing: { enabled: true, label: 'raw' },
              memory: 'global',
            },
          }),
          project(PROJECT_B, 'Home'),
        ],
        defaultProjectId: PROJECT_A,
        lastActiveProjectId: PROJECT_B,
      });
      await source.store.create(sourceWorkspace);
      await source.store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: sessionPayloadFixture(WORKSPACE_A, SESSION_A, {
          createdAt: T2,
          text: 'School question',
          opaque: true,
        }),
        now: T2,
        projectId: PROJECT_A,
      });
      await source.store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_B,
        payload: sessionPayloadFixture(WORKSPACE_A, SESSION_B, {
          createdAt: T3,
          text: 'Home question',
        }),
        now: T3,
        projectId: PROJECT_B,
      });
      const beforeArchive = await source.store.get(WORKSPACE_A);
      await source.store.update(
        {
          ...beforeArchive.document,
          projects: beforeArchive.document.projects.map((entry) =>
            entry.id === PROJECT_B ? { ...entry, archived: true } : entry,
          ),
        },
        beforeArchive.revision,
      );
      await source.store.createMemory({
        workspaceId: WORKSPACE_A,
        memoryId: MEMORY_A,
        document: memoryFixture(MEMORY_A, WORKSPACE_A, 'School note', 'Portable memory body'),
      });
      await source.store.providerCatalog.put(
        catalogFixture({ withRef: true, allowLanHttp: true }),
        null,
      );
      await source.store.providerSecrets.put(SECRET_REF, encodeUtf8(SECRET_VALUE), null);

      const exported = await exportWorkspaceArchive(source.store, {
        workspaceId: WORKSPACE_A,
        confirmed: true,
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;

      const beforeTarget = await snapshot(target.store);
      const preview = await previewImport(target.store, {
        kind: 'workspace-archive',
        archive: exported.value.bytes,
      });
      expect(preview.ok).toBe(true);
      if (!preview.ok) return;
      expect(preview.value.canCommit).toBe(true);
      expect(preview.value.summary.projects?.map((p) => p.id)).toEqual([PROJECT_A, PROJECT_B]);
      expect(preview.value.summary.workspace?.opaqueLineCount).toBe(1);
      expect(preview.value.warnings).toContain('known-pi-opaque-lines-retained');
      expect(preview.value.warnings).toContain('credentials-stripped');
      expect(await snapshot(target.store)).toBe(beforeTarget);

      const notConfirmed = await confirmImport(target.store, {
        kind: 'workspace-archive',
        archive: exported.value.bytes,
        confirmed: false,
      });
      expect(notConfirmed.ok).toBe(false);
      if (!notConfirmed.ok) expect(notConfirmed.error.code).toBe('not-confirmed');
      expect(await snapshot(target.store)).toBe(beforeTarget);

      const committed = await confirmImport(target.store, {
        kind: 'workspace-archive',
        archive: exported.value.bytes,
        confirmed: true,
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;

      const restored = await target.store.get(WORKSPACE_A);
      expect(
        restored.document.projects.map((p) => ({ id: p.id, name: p.name, archived: p.archived })),
      ).toEqual([
        { id: PROJECT_A, name: 'School', archived: false },
        { id: PROJECT_B, name: 'Home', archived: true },
      ]);
      expect(restored.document.defaultProjectId).toBe(PROJECT_A);
      expect(restored.document.lastActiveProjectId).toBe(PROJECT_B);
      expect(
        restored.document.sessionIndex.map((entry) => ({
          id: entry.id,
          projectId: entry.projectId,
          archived: entry.archived,
        })),
      ).toEqual([
        { id: SESSION_A, projectId: PROJECT_A, archived: false },
        { id: SESSION_B, projectId: PROJECT_B, archived: false },
      ]);
      // Authority is always sanitized on import.
      expect(restored.document.trust).toBe('untrusted');
      expect(restored.document.policy).toEqual({
        allowGlobalMemory: false,
        tools: null,
        preprocessing: null,
      });
      expect(restored.document.projects[0]?.defaults?.tools).toEqual({ enabled: false });
      expect(restored.document.projects[0]?.defaults?.preprocessing).toEqual({
        enabled: false,
        label: null,
      });
      expect(restored.document.memoryScope).toBe('global');
      expect(restored.document.memory).toBe('global');

      const restoredSession = await target.store.getSession(WORKSPACE_A, SESSION_A);
      const decoded = decodePiSession(restoredSession.payload);
      expect(decoded.ok).toBe(true);
      if (decoded.ok) {
        expect(
          decoded.value.entries.some(
            (entry) => entry.kind === 'opaque' && entry.raw === OPAQUE_RAW,
          ),
        ).toBe(true);
      }
      const restoredMemory = await target.store.getMemory({
        workspaceId: WORKSPACE_A,
        memoryId: MEMORY_A,
        revision: 1,
      });
      const decodedMemory = decodeMemoryDocument(restoredMemory.document);
      expect(decodedMemory.ok).toBe(true);
      if (decodedMemory.ok) {
        expect(decodedMemory.value.title).toBe('School note');
        expect(decodedMemory.value.body).toBe('Portable memory body');
      }
      expect(restored.document.systemPrompt).toBe('Workspace prompt');
      expect(restored.document.instructions).toEqual({
        agentsMd: 'Workspace agents',
        notes: 'Workspace notes',
      });
      const restoredCatalog = await target.store.providerCatalog.get();
      expect(restoredCatalog?.catalog.providers[0]?.id).toBe('fake-provider');
      expect(restoredCatalog?.catalog.providers[0]?.allowLanHttp).toBe(false);
      expect(restoredCatalog?.catalog.providers[0]?.credentials).toBeUndefined();
      expect(restoredCatalog?.catalog.providers[0]?.headers).toBeUndefined();
      expect(restoredCatalog?.catalog.models[0]?.id).toBe('fake-model');
      // Import never copied or resolved the source secret.
      expect(await target.store.providerSecrets.listRefs()).toEqual([]);

      // Imported authority cannot be granted: resolveConfig stays safe and the
      // private HTTP endpoint has no LAN consent.
      const resolved = resolveConfig({
        workspace: restored.document,
        catalog: restoredCatalog!.catalog,
      });
      expect(resolved.ok).toBe(true);
      if (resolved.ok) {
        expect(resolved.value.tools.execution).toBe(false);
        expect(resolved.value.preprocessing.execution).toBe(false);
        expect(resolved.value.trust).toBe('untrusted');
        expect(resolved.value.provider?.allowLanHttp).toBe(false);
        expect(providerCredentialRefs(resolved.value.provider!)).toEqual([]);
        expect(resolved.value.provider?.credentials).toBeUndefined();
        const classified = classifyEndpoint(resolved.value.provider?.baseUrl, {
          allowLanHttp: resolved.value.provider?.allowLanHttp === true,
        });
        expect(classified.decision).toBe('allow'); // loopback is allowed without LAN consent
        const lan = classifyEndpoint('http://192.168.1.10:1234/v1', {
          allowLanHttp: resolved.value.provider?.allowLanHttp === true,
        });
        expect(lan.decision).toBe('deny');
        expect(lan.lanConsent).toBe('required');
      }

      // Cross-store export from the restored target works and keeps membership.
      const reexport = await exportWorkspaceArchive(target.store, {
        workspaceId: WORKSPACE_A,
        confirmed: true,
      });
      expect(reexport.ok).toBe(true);
      if (reexport.ok) {
        const second = await createHarness(kind);
        const third = await confirmImport(second.store, {
          kind: 'workspace-archive',
          archive: reexport.value.bytes,
          confirmed: true,
        });
        expect(third.ok).toBe(true);
        const thirdWorkspace = await second.store.get(WORKSPACE_A);
        expect(thirdWorkspace.document.projects.map((p) => p.name)).toEqual(['School', 'Home']);
        expect(thirdWorkspace.document.defaultProjectId).toBe(PROJECT_A);
        expect(thirdWorkspace.document.lastActiveProjectId).toBe(PROJECT_B);
      }
    },
  );

  it('standalone Pi session import preserves opaque lines inert and handles duplicate session IDs', async () => {
    const harness = await createHarness('indexeddb');
    const store = harness.store;
    await store.create(workspaceDocument());
    const fixture = readFileSync(
      new URL('../../../../fixtures/pi/session.jsonl', import.meta.url),
      'utf8',
    );
    const decodedFixture = decodePiSession(fixture);
    expect(decodedFixture.ok).toBe(true);
    if (!decodedFixture.ok) return;
    const expectedOpaque = decodedFixture.value.entries
      .filter((entry) => entry.kind === 'opaque')
      .map((entry) => (entry.kind === 'opaque' ? entry.raw : ''));
    const before = await snapshot(store);
    const request: ImportRequest = {
      kind: 'pi-session',
      filename: 'session.jsonl',
      bytes: encodeUtf8(fixture),
      targetWorkspaceId: WORKSPACE_A,
      targetProjectId: PROJECT_B,
    };
    const preview = await previewImport(store, request);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.value.canCommit).toBe(true);
    expect(preview.value.summary.sessions?.[0]?.projectId).toBe(PROJECT_B);
    expect(preview.value.summary.sessions?.[0]?.opaqueLineCount).toBe(expectedOpaque.length);
    expect(preview.value.warnings).toContain('known-pi-opaque-lines-retained');
    expect(await snapshot(store)).toBe(before);

    const committed = await confirmImport(store, { ...request, confirmed: true });
    expect(committed.ok).toBe(true);
    if (!committed.ok) return;
    const sessionId = committed.value.sessionIds![0]!;
    const restored = await store.getSession(WORKSPACE_A, sessionId);
    const decodedRestored = decodePiSession(restored.payload);
    expect(decodedRestored.ok).toBe(true);
    if (decodedRestored.ok) {
      const rawLines = decodedRestored.value.entries
        .filter((entry) => entry.kind === 'opaque')
        .map((entry) => (entry.kind === 'opaque' ? entry.raw : ''));
      expect(rawLines).toEqual(expectedOpaque);
      // The opaque lines are retained byte-identically as inert data.
      expect(expectedOpaque.length).toBeGreaterThan(0);
      expect(restored.payload).toContain(expectedOpaque[0]!);
    }
    const workspaceAfter = await store.get(WORKSPACE_A);
    expect(workspaceAfter.document.trust).toBe('untrusted');
    expect(workspaceAfter.document.policy).toEqual({
      allowGlobalMemory: false,
      tools: null,
      preprocessing: null,
    });
    expect(
      workspaceAfter.document.sessionIndex.find((entry) => entry.id === sessionId)?.projectId,
    ).toBe(PROJECT_B);

    const duplicatePreview = await previewImport(store, request);
    expect(duplicatePreview.ok).toBe(true);
    if (duplicatePreview.ok) {
      expect(duplicatePreview.value.canCommit).toBe(false);
      expect(duplicatePreview.value.conflicts[0]).toMatchObject({
        kind: 'session',
        id: sessionId,
        reason: 'exists',
      });
    }
    const refused = await confirmImport(store, { ...request, confirmed: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('conflict');

    const withNewIds = await confirmImport(store, {
      ...request,
      conflictPolicy: 'new-ids',
      generateId: () => `99999999-9999-4999-8999-999999999999`,
      confirmed: true,
    });
    expect(withNewIds.ok).toBe(true);
    if (withNewIds.ok) {
      expect(withNewIds.value.sessionIds?.[0]).toBe('99999999-9999-4999-8999-999999999999');
    }
  });

  it('standalone models.json drops credential values count-only, forces LAN off, maps wire ids, and handles conflicts', async () => {
    const harness = await createHarness('sqlite');
    const store = harness.store;
    const modelsJson = JSON.stringify({
      $schema: 'https://pi.dev/schemas/models.schema.json',
      providers: {
        ollama: {
          baseUrl: 'http://192.168.1.10:1234/v1',
          api: 'openai-completions',
          apiKey: SECRET_VALUE,
          models: [{ id: 'qwen2.5-coder:7b', name: 'Qwen' }],
        },
      },
    });
    const request: ImportRequest = {
      kind: 'pi-models',
      filename: 'models.json',
      bytes: encodeUtf8(modelsJson),
    };
    const before = await snapshot(store);
    const preview = await previewImport(store, request);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.value.canCommit).toBe(true);
    expect(preview.value.summary.catalog?.droppedCredentialCount).toBe(1);
    expect(JSON.stringify(preview.value)).not.toContain(SECRET_VALUE);
    expect(preview.value.warnings).toContain('credentials-dropped-count-only');
    expect(preview.value.warnings).toContain('explicit-reconnect-required');
    expect(await snapshot(store)).toBe(before);

    const committed = await confirmImport(store, { ...request, confirmed: true });
    expect(committed.ok).toBe(true);
    const catalog = await store.providerCatalog.get();
    expect(catalog).not.toBeNull();
    expect(catalog!.catalog.providers[0]).toMatchObject({
      id: 'ollama',
      baseUrl: 'http://192.168.1.10:1234/v1',
      api: 'openai-completions',
      allowLanHttp: false,
    });
    expect(catalog!.catalog.providers[0]?.credentials).toBeUndefined();
    expect(catalog!.catalog.providers[0]?.headers).toBeUndefined();
    expect(catalog!.catalog.models[0]?.provider).toBe('ollama');
    expect(catalog!.catalog.models[0]?.wireId).toBe('qwen2.5-coder:7b');
    expect(catalog!.catalog.models[0]?.id).not.toBe('qwen2.5-coder:7b');
    expect(catalog!.catalog.models[0]?.contextWindow).toBe(8192);
    expect(catalog!.catalog.models[0]?.maxOutputTokens).toBe(1024);
    expect(await store.providerSecrets.listRefs()).toEqual([]);

    const duplicate = await previewImport(store, request);
    expect(duplicate.ok).toBe(true);
    if (duplicate.ok) {
      expect(duplicate.value.canCommit).toBe(false);
      expect(duplicate.value.conflicts.some((conflict) => conflict.kind === 'provider')).toBe(true);
    }
    const refused = await confirmImport(store, { ...request, confirmed: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('conflict');

    const newIds = await confirmImport(store, {
      ...request,
      conflictPolicy: 'new-ids',
      generateId: () => '99999999-9999-4999-8999-999999999999',
      confirmed: true,
    });
    expect(newIds.ok).toBe(true);
    const after = await store.providerCatalog.get();
    expect(after!.catalog.providers).toHaveLength(2);
    expect(after!.catalog.providers[1]?.id).toBe('99999999-9999-4999-8999-999999999999');
    expect(after!.catalog.models).toHaveLength(2);
    expect(after!.catalog.models[1]?.provider).toBe('99999999-9999-4999-8999-999999999999');
  });

  it('imports standalone prompts and profiles safely with visible conflicts and sanitized policies', async () => {
    const harness = await createHarness('indexeddb');
    const store = harness.store;
    const withoutPrompt = workspaceDocument();
    delete (withoutPrompt as { systemPrompt?: unknown }).systemPrompt;
    await store.create(withoutPrompt);
    const promptText = 'You are a helpful local prompt fixture.';
    const promptRequest: ImportRequest = {
      kind: 'prompt',
      filename: 'prompt-system.md',
      bytes: encodeUtf8(promptText),
      targetWorkspaceId: WORKSPACE_A,
    };
    const preview = await previewImport(store, promptRequest);
    expect(preview.ok).toBe(true);
    if (!preview.ok) return;
    expect(preview.value.summary.prompts?.[0]).toMatchObject({
      path: 'prompt-system.md',
      targetField: 'systemPrompt',
    });
    const committed = await confirmImport(store, { ...promptRequest, confirmed: true });
    expect(committed.ok).toBe(true);
    const afterPrompt = await store.get(WORKSPACE_A);
    expect(afterPrompt.document.systemPrompt).toBe(promptText);

    const conflictPreview = await previewImport(store, promptRequest);
    expect(conflictPreview.ok).toBe(true);
    if (conflictPreview.ok) expect(conflictPreview.value.canCommit).toBe(false);
    const refused = await confirmImport(store, { ...promptRequest, confirmed: true });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('conflict');
    const replaced = await confirmImport(store, {
      ...promptRequest,
      conflictPolicy: 'replace',
      confirmed: true,
    });
    expect(replaced.ok).toBe(true);

    const profile = {
      profile_id: 'custom-archive-profile',
      name: 'Custom profile',
      systemPrompt: 'Profile prompt fixture',
      memory: 'global',
      tools: { enabled: true },
      preprocessing: { enabled: true, label: 'raw' },
    };
    const profileRequest: ImportRequest = {
      kind: 'profile',
      filename: 'profile.json',
      bytes: encodeUtf8(JSON.stringify(profile)),
      targetWorkspaceId: WORKSPACE_A,
      conflictPolicy: 'replace',
    };
    const profilePreview = await previewImport(store, profileRequest);
    expect(profilePreview.ok).toBe(true);
    if (profilePreview.ok) {
      expect(profilePreview.value.warnings).toContain('authority-sanitized');
    }
    const profileCommitted = await confirmImport(store, { ...profileRequest, confirmed: true });
    expect(profileCommitted.ok).toBe(true);
    const afterProfile = await store.get(WORKSPACE_A);
    expect(afterProfile.document.systemPrompt).toBe('Profile prompt fixture');
    expect(afterProfile.document.trust).toBe('untrusted');
    expect(afterProfile.document.policy).toEqual({
      allowGlobalMemory: false,
      tools: null,
      preprocessing: null,
    });
    expect(afterProfile.document.memoryScope).toBe('workspace');

    const builtinProfile: ImportRequest = {
      kind: 'profile',
      filename: 'profile.json',
      bytes: encodeUtf8(JSON.stringify({ ...profile, profile_id: 'researcher' })),
      targetWorkspaceId: WORKSPACE_A,
      conflictPolicy: 'replace',
    };
    const builtinPreview = await previewImport(store, builtinProfile);
    expect(builtinPreview.ok).toBe(true);
    if (builtinPreview.ok) {
      expect(builtinPreview.value.canCommit).toBe(false);
      expect(builtinPreview.value.conflicts[0]).toMatchObject({
        kind: 'profile',
        id: 'researcher',
        reason: 'built-in',
      });
    }

    // A portable model-profile projection applies the profile prompt and sanitized catalog.
    const projection = {
      schemaVersion: 1,
      catalog: catalogFixture({ withRef: true, allowLanHttp: true }),
      profiles: [profile],
    };
    const projectionRequest: ImportRequest = {
      kind: 'model-profile',
      filename: 'model-profile.json',
      bytes: encodeUtf8(JSON.stringify(projection)),
      targetWorkspaceId: WORKSPACE_A,
      conflictPolicy: 'replace',
    };
    const projectionCommitted = await confirmImport(store, {
      ...projectionRequest,
      confirmed: true,
    });
    expect(projectionCommitted.ok).toBe(true);
    const projectionWorkspace = await store.get(WORKSPACE_A);
    expect(projectionWorkspace.document.systemPrompt).toBe('Profile prompt fixture');
    const projectionCatalog = await store.providerCatalog.get();
    expect(projectionCatalog?.catalog.providers[0]?.allowLanHttp).toBe(false);
    expect(projectionCatalog?.catalog.providers[0]?.credentials).toBeUndefined();
  });

  it('refuses unsupported versions, traversal/duplicate archives, damaged archives, excessive limits and secret findings', async () => {
    const harness = await createHarness('sqlite');
    const store = harness.store;
    await store.create(workspaceDocument());
    const before = await snapshot(store);

    // Build a valid baseline archive from a workspace with a clean prompt.
    const exported = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_A,
      confirmed: true,
    });
    expect(exported.ok).toBe(true);
    if (!exported.ok) return;

    // Newer workspace schema version inside workspace.json.
    const entries = readArchive(exported.value.bytes);
    expect(entries.ok).toBe(true);
    if (!entries.ok) return;
    const workspaceEntry = entries.value.find((entry) => entry.path === 'workspace.json')!;
    const workspaceJson = JSON.parse(new TextDecoder().decode(workspaceEntry.bytes)) as Record<
      string,
      unknown
    >;
    const futureEntries = entries.value.map((entry) =>
      entry.path === 'workspace.json'
        ? {
            path: entry.path,
            bytes: encodeUtf8(JSON.stringify({ ...workspaceJson, schemaVersion: 3 })),
          }
        : entry,
    );
    const futureZip = await import('./container.js').then((module) =>
      module.writeArchive(futureEntries),
    );
    expect(futureZip.ok).toBe(true);
    if (futureZip.ok) {
      const futurePreview = await previewImport(store, {
        kind: 'workspace-archive',
        archive: futureZip.value,
      });
      expect(futurePreview.ok).toBe(false);
      if (!futurePreview.ok) expect(futurePreview.error.code).toBe('unsupported-version');
    }

    // Newer Pi session header version.
    const sessionHeader = `{"type":"session","version":4,"id":"${SESSION_IMPORT}","timestamp":"${T1}","cwd":"/tmp"}\n`;
    const futureSession: ImportRequest = {
      kind: 'pi-session',
      filename: 'session.jsonl',
      bytes: encodeUtf8(sessionHeader),
      targetWorkspaceId: WORKSPACE_A,
    };
    const futureSessionResult = await previewImport(store, futureSession);
    expect(futureSessionResult.ok).toBe(false);
    if (!futureSessionResult.ok) expect(futureSessionResult.error.code).toBe('unsupported-version');

    // Traversal path and duplicate paths cannot even be written/read.
    const badPath = await import('./container.js').then((module) =>
      module.writeArchive([{ path: '../evil', bytes: encodeUtf8('x') }]),
    );
    expect(badPath.ok).toBe(false);
    if (!badPath.ok) expect(badPath.error.code).toBe('unsafe-path');

    const duplicatePaths = await import('./container.js').then((module) =>
      module.writeArchive([
        { path: 'workspace.json', bytes: encodeUtf8('{}') },
        { path: 'workspace.json', bytes: encodeUtf8('{}') },
      ]),
    );
    expect(duplicatePaths.ok).toBe(false);
    if (!duplicatePaths.ok) expect(duplicatePaths.error.code).toBe('duplicate-path');

    // Damaged/truncated archive bytes.
    const damaged = exported.value.bytes.slice(0, exported.value.bytes.length - 8);
    const damagedPreview = await previewImport(store, {
      kind: 'workspace-archive',
      archive: damaged,
    });
    expect(damagedPreview.ok).toBe(false);
    if (!damagedPreview.ok) expect(damagedPreview.error.code).toBe('damaged-archive');

    // Excessive entry limit via request limits.
    const excessive = await previewImport(store, {
      kind: 'workspace-archive',
      archive: exported.value.bytes,
      limits: { maxEntries: 1 },
    });
    expect(excessive.ok).toBe(false);
    if (!excessive.ok) expect(excessive.error.code).toBe('entry-count-exceeded');

    // Secret-scan finding blocks export and import.
    const secretWorkspace = workspaceDocument({
      workspace_id: WORKSPACE_B,
      name: 'Secret workspace',
      systemPrompt: `Do not export ${SECRET_VALUE}`,
    });
    await store.create(secretWorkspace);
    const secretExport = await previewWorkspaceArchive(store, { workspaceId: WORKSPACE_B });
    expect(secretExport.ok).toBe(false);
    if (!secretExport.ok) expect(secretExport.error.code).toBe('scan-finding');

    const secretArchiveEntry = entries.value.map((entry) =>
      entry.path === 'workspace.json'
        ? {
            path: entry.path,
            bytes: encodeUtf8(
              JSON.stringify({ ...workspaceJson, systemPrompt: `Injected ${SECRET_VALUE}` }),
            ),
          }
        : entry,
    );
    // The prompt projection no longer matches workspace.json, and the scanner runs first.
    const secretZip = await import('./container.js').then((module) =>
      module.writeArchive(secretArchiveEntry),
    );
    expect(secretZip.ok).toBe(true);
    if (secretZip.ok) {
      const secretImport = await previewImport(store, {
        kind: 'workspace-archive',
        archive: secretZip.value,
      });
      expect(secretImport.ok).toBe(false);
      if (!secretImport.ok) {
        expect(['scan-finding', 'scan-refused']).toContain(secretImport.error.code);
      }
    }

    // A conflicting workspace ID is visible and refused; new-ids resolves it.
    const duplicatePreview = await previewImport(store, {
      kind: 'workspace-archive',
      archive: exported.value.bytes,
    });
    expect(duplicatePreview.ok).toBe(true);
    if (duplicatePreview.ok) {
      expect(duplicatePreview.value.canCommit).toBe(false);
      expect(duplicatePreview.value.conflicts[0]).toMatchObject({
        kind: 'workspace',
        id: WORKSPACE_A,
      });
    }
    const beforeDuplicateCommit = await snapshot(store);
    const duplicateCommit = await confirmImport(store, {
      kind: 'workspace-archive',
      archive: exported.value.bytes,
      confirmed: true,
    });
    expect(duplicateCommit.ok).toBe(false);
    if (!duplicateCommit.ok) expect(duplicateCommit.error.code).toBe('conflict');
    expect(await snapshot(store)).toBe(beforeDuplicateCommit);
    // Original workspace untouched after every refusal.
    expect((await store.get(WORKSPACE_A)).revision).toBe(beforeRevision(before, WORKSPACE_A));
  });

  it('rolls back the whole atomic import on a late failure and leaves originals unchanged', async () => {
    for (const kind of ['sqlite', 'indexeddb'] as const) {
      const harness = await createHarness(kind);
      const store = harness.store;
      await store.create(workspaceDocument({ workspace_id: WORKSPACE_A }));
      await storeProviderCatalog(store);
      const before = await snapshot(store);
      const newWorkspace = workspaceDocument({
        workspace_id: WORKSPACE_B,
        name: 'New rollback workspace',
        sessionIndex: [
          {
            id: SESSION_IMPORT,
            title: 'Imported session',
            updatedAt: T2,
            archived: false,
            projectId: PROJECT_A,
          },
        ],
      });
      const payload = sessionPayloadFixture(WORKSPACE_B, SESSION_IMPORT, {
        createdAt: T2,
        text: 'Rollback question',
      });
      // Catalog expected revision is stale: the transaction writes the workspace
      // and session first, then fails the catalog check and must roll all back.
      await expect(
        store.commitImport({
          workspaceId: WORKSPACE_B,
          workspace: { mode: 'create', document: newWorkspace },
          sessions: [{ sessionId: SESSION_IMPORT, payload }],
          catalog: { catalog: catalogFixture(), expectedRevision: 99 },
        }),
      ).rejects.toThrow();
      expect(await snapshot(store)).toBe(before);
      await expect(store.get(WORKSPACE_B)).rejects.toThrow();
      await expect(store.getSession(WORKSPACE_B, SESSION_IMPORT)).rejects.toThrow();

      // A late invalid session payload in a batch also rolls back atomically.
      const twoSessions = [
        { sessionId: SESSION_A, payload },
        {
          sessionId: SESSION_B,
          payload: '{"type":"session","version":3,"id":"bad"}',
        },
      ];
      const brokenWorkspace = workspaceDocument({
        workspace_id: WORKSPACE_C,
        name: 'Broken batch',
        sessionIndex: [
          {
            id: SESSION_A,
            title: 'First',
            updatedAt: T2,
            archived: false,
            projectId: PROJECT_A,
          },
          {
            id: SESSION_B,
            title: 'Second',
            updatedAt: T2,
            archived: false,
            projectId: PROJECT_A,
          },
        ],
      });
      await expect(
        store.commitImport({
          workspaceId: WORKSPACE_C,
          workspace: { mode: 'create', document: brokenWorkspace },
          sessions: twoSessions,
        }),
      ).rejects.toThrow();
      expect(await snapshot(store)).toBe(before);
    }
  });
  it.each(['sqlite', 'indexeddb'] as const)(
    'preserves persisted typed citations across workspace archive export/import and regenerates matching citations.md (%s target)',
    async (kind) => {
      const source = await createHarness('sqlite');
      const workspace = workspaceDocument();
      await source.store.create(workspace);
      let payloadDocument = createSessionPayload({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        createdAt: T1,
      });
      payloadDocument = appendMessage(payloadDocument, {
        role: 'user',
        text: 'current question unique query marker',
        now: T1,
      });
      payloadDocument = appendAssistantMessage(payloadDocument, {
        text: 'Fake cited answer.',
        citations: [
          {
            version: 1,
            title: 'Fake source A',
            url: 'https://sources.example/a',
            startIndex: 0,
            endIndex: 4,
            attribution: 'Fake OpenAI',
            retrievedAt: T2,
          },
        ],
        now: T2,
      });
      const encoded = encodeSessionPayload(payloadDocument);
      if (!encoded.ok) throw new Error('citation session fixture');
      await source.store.createSession({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        payload: encoded.value,
        now: T2,
        projectId: PROJECT_A,
      });
      await source.store.providerCatalog.put(catalogFixture(), null);

      const exported = await exportWorkspaceArchive(source.store, {
        workspaceId: WORKSPACE_A,
        confirmed: true,
      });
      expect(exported.ok).toBe(true);
      if (!exported.ok) return;
      const target = await createHarness(kind);
      const committed = await confirmImport(target.store, {
        kind: 'workspace-archive',
        archive: exported.value.bytes,
        confirmed: true,
      });
      expect(committed.ok).toBe(true);
      if (!committed.ok) return;

      const restored = await target.store.getSession(WORKSPACE_A, SESSION_A);
      const decoded = decodePiSession(restored.payload);
      expect(decoded.ok).toBe(true);
      if (!decoded.ok) return;
      const restoredDocument = createSessionPayload({
        workspaceId: WORKSPACE_A,
        sessionId: SESSION_A,
        createdAt: T1,
      });
      const restoredPayload = {
        ...restoredDocument,
        header: decoded.value.header,
        entries: decoded.value.entries,
      };
      expect(sessionHasCitations(restoredPayload)).toBe(true);
      const assistant = transcriptMessages(restoredPayload).at(-1);
      expect(assistant?.citations).toEqual([
        {
          version: 1,
          title: 'Fake source A',
          url: 'https://sources.example/a',
          startIndex: 0,
          endIndex: 4,
          attribution: 'Fake OpenAI',
          retrievedAt: T2,
        },
      ]);
      expect(exportCitationsMarkdown(restoredPayload)).toEqual(
        exportCitationsMarkdown(payloadDocument),
      );
    },
  );
});

async function storeProviderCatalog(store: AnyStore): Promise<void> {
  await store.providerCatalog.put(catalogFixture(), null);
}

function beforeRevision(snapshotJson: string, workspaceId: string): number {
  const parsed = JSON.parse(snapshotJson) as {
    workspaces: { revision: number; document: { workspace_id: string } }[];
  };
  return (
    parsed.workspaces.find((workspace) => workspace.document.workspace_id === workspaceId)
      ?.revision ?? -1
  );
}
