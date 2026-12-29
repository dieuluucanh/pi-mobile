/// <reference types="node" />
import { describe, expect, it } from 'vitest';
import {
  appendMessage,
  attachmentMetadataFromDescriptor,
  createSessionPayload,
  encodeSessionPayload,
  exportSupportBundle,
  parseWorkspaceDocument,
  previewSupportBundle,
  validateAttachmentCandidate,
  type SupportBundleInput,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { readArchive } from './container.js';
import { exportWorkspaceArchive, previewWorkspaceArchive } from './export-service.js';
import {
  isNativePickerCancellation,
  NATIVE_ARCHIVE_MIME_TYPE,
  saveArchiveToChosenDirectory,
  saveSupportBundleToChosenDirectory,
  saveWorkspaceArchiveToChosenDirectory,
  type NativeArchiveSavePort,
  type NativeSaveDirectoryPort,
  type NativeSavedFilePort,
} from './native-save.js';
import type { ArchiveStore } from './store.js';

const WORKSPACE_ID = '11111111-1111-4111-8111-111111111111';
const PROJECT_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const SESSION_ID = '11111111-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const T1 = '2026-01-01T00:00:00.000Z';
const T2 = '2026-01-01T00:01:00.000Z';
const SYNTHETIC_SCAN_TOKEN = 'sk-test-not-a-real-secret-native-save-7f21';
const PDF_BYTES = new TextEncoder().encode('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n');

const SUPPORT_INPUT: SupportBundleInput = {
  platform: 'android',
  appVersion: '1.2.3',
  locale: 'en',
  storage: 'available',
  vault: 'unlocked',
  counts: { workspaces: 1, sessions: 1, memories: 0, providers: 0, models: 0 },
};

interface FakeEntry {
  bytes: Uint8Array;
  readonly preexisting: boolean;
  readonly mimeType: string | null;
}

interface FakeWrite {
  readonly name: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
}

interface FakePortConfig {
  readonly existing?: Readonly<Record<string, Uint8Array | string>>;
  readonly pickError?: unknown;
  readonly listError?: unknown;
  readonly createError?: unknown;
  readonly writeError?: unknown;
  readonly partialBytes?: number;
  readonly existsResult?: boolean | null;
  readonly sizeResult?: number | null;
  readonly deleteError?: unknown;
  readonly isCancellationError?: (error: unknown) => boolean;
}

interface FakePort {
  readonly port: NativeArchiveSavePort;
  readonly entries: Map<string, FakeEntry>;
  readonly created: string[];
  readonly writes: FakeWrite[];
  readonly deleted: string[];
  readonly reads: {
    pick: number;
    list: number;
    create: number;
    write: number;
    delete: number;
    exists: number;
    size: number;
  };
}

function createFakePort(config: FakePortConfig = {}): FakePort {
  const entries = new Map<string, FakeEntry>();
  for (const [name, value] of Object.entries(config.existing ?? {})) {
    entries.set(name, {
      bytes: typeof value === 'string' ? new TextEncoder().encode(value) : value.slice(),
      preexisting: true,
      mimeType: null,
    });
  }
  const created: string[] = [];
  const writes: FakeWrite[] = [];
  const deleted: string[] = [];
  const reads = { pick: 0, list: 0, create: 0, write: 0, delete: 0, exists: 0, size: 0 };
  const port: NativeArchiveSavePort = {
    ...(config.isCancellationError === undefined
      ? {}
      : { isCancellationError: config.isCancellationError }),
    async pickDirectory(): Promise<NativeSaveDirectoryPort> {
      reads.pick += 1;
      if (config.pickError !== undefined) {
        throw config.pickError;
      }
      return {
        listNames(): readonly string[] {
          reads.list += 1;
          if (config.listError !== undefined) {
            throw config.listError;
          }
          return [...entries.keys()];
        },
        createFile(name: string, mimeType: string): NativeSavedFilePort {
          reads.create += 1;
          if (config.createError !== undefined) {
            throw config.createError;
          }
          created.push(name);
          const entry: FakeEntry = { bytes: new Uint8Array(0), preexisting: false, mimeType };
          entries.set(name, entry);
          return {
            exists(): boolean | null {
              reads.exists += 1;
              if (config.existsResult !== undefined) {
                return config.existsResult;
              }
              return entries.has(name);
            },
            size(): number | null {
              reads.size += 1;
              if (config.sizeResult !== undefined) {
                return config.sizeResult;
              }
              return entry.bytes.length;
            },
            write(bytes: Uint8Array): void {
              reads.write += 1;
              writes.push({ name, mimeType, bytes: bytes.slice() });
              if (config.writeError !== undefined) {
                const partial = config.partialBytes ?? 0;
                entry.bytes = bytes.slice(0, Math.min(partial, bytes.length));
                throw config.writeError;
              }
              entry.bytes = bytes.slice();
            },
            delete(): void {
              reads.delete += 1;
              deleted.push(name);
              if (config.deleteError !== undefined) {
                throw config.deleteError;
              }
              entries.delete(name);
            },
          };
        },
      };
    },
  };
  return { port, entries, created, writes, deleted, reads };
}

function workspaceDocument(
  includeSession: boolean,
  systemPrompt = 'Workspace prompt',
): WorkspaceDocument {
  const parsed = parseWorkspaceDocument({
    schemaVersion: 2,
    workspace_id: WORKSPACE_ID,
    name: 'Native save workspace',
    systemPrompt,
    instructions: { agentsMd: 'Workspace agents', notes: 'Workspace notes' },
    projects: [
      {
        id: PROJECT_ID,
        name: 'Chats',
        archived: false,
        instructions: { agentsMd: null, notes: null },
      },
    ],
    defaultProjectId: PROJECT_ID,
    lastActiveProjectId: PROJECT_ID,
    memoryScope: 'workspace',
    memory: 'workspace',
    sessionIndex: includeSession
      ? [{ id: SESSION_ID, title: 'Chat', updatedAt: T2, archived: false, projectId: PROJECT_ID }]
      : [],
    trust: 'untrusted',
    policy: { allowGlobalMemory: false, tools: null, preprocessing: null },
  });
  if (!parsed.ok) {
    throw new Error('invalid native-save workspace fixture');
  }
  return parsed.value;
}

function attachmentFixture() {
  const validated = validateAttachmentCandidate({
    attachmentId: 'att_native_1',
    filename: 'note.pdf',
    declaredMimeType: 'application/pdf',
    bytes: PDF_BYTES,
    sizeHint: PDF_BYTES.length,
  });
  if (!validated.ok) {
    throw new Error('invalid native-save attachment fixture');
  }
  const metadata = attachmentMetadataFromDescriptor({
    descriptor: validated.value,
    state: 'sent',
    createdAt: T1,
    sentAt: T2,
    hasThumbnail: false,
  });
  return { metadata, bytes: PDF_BYTES };
}

function createFakeStore(
  options: {
    readonly includeSession?: boolean;
    readonly includeAttachment?: boolean;
    readonly systemPrompt?: string;
  } = {},
): ArchiveStore {
  const includeSession = options.includeSession === true || options.includeAttachment === true;
  const document = workspaceDocument(includeSession, options.systemPrompt);
  const attachment = attachmentFixture();
  let payload = '';
  if (includeSession) {
    const session = appendMessage(
      createSessionPayload({ workspaceId: WORKSPACE_ID, sessionId: SESSION_ID, createdAt: T1 }),
      { role: 'user', text: 'Hello archive', now: T1 },
    );
    const encoded = encodeSessionPayload(session);
    if (!encoded.ok) {
      throw new Error('invalid native-save session fixture');
    }
    payload = encoded.value;
  }
  const store = {
    async get(workspaceId: string) {
      if (workspaceId !== WORKSPACE_ID) {
        throw new Error('not found');
      }
      return { document, revision: 1 };
    },
    async getSession(workspaceId: string, sessionId: string) {
      if (workspaceId !== WORKSPACE_ID || sessionId !== SESSION_ID || payload === '') {
        throw new Error('not found');
      }
      return { workspaceId, sessionId, payload, revision: 1 };
    },
    async listMemoryRefs() {
      return [];
    },
    async getMemory() {
      throw new Error('not found');
    },
    providerCatalog: {
      async get() {
        return null;
      },
    },
    attachments: {
      async listAttachments(workspaceId: string, sessionId: string) {
        if (
          options.includeAttachment !== true ||
          workspaceId !== WORKSPACE_ID ||
          sessionId !== SESSION_ID
        ) {
          return [];
        }
        return [{ metadata: attachment.metadata }];
      },
      async readBlob(
        workspaceId: string,
        sessionId: string,
        attachmentId: string,
        variant: string,
      ) {
        if (
          workspaceId !== WORKSPACE_ID ||
          sessionId !== SESSION_ID ||
          attachmentId !== attachment.metadata.attachmentId ||
          variant !== 'original'
        ) {
          throw new Error('not found');
        }
        return attachment.bytes;
      },
    },
  };
  return store as unknown as ArchiveStore;
}

describe('native archive save orchestration', () => {
  it('saves exact workspace.zip bytes after a clean preview and honors includeAttachments', async () => {
    const store = createFakeStore({ includeAttachment: true });
    const preview = await previewWorkspaceArchive(store, { workspaceId: WORKSPACE_ID });
    expect(preview.ok).toBe(true);

    const defaultExpected = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_ID,
      includeAttachments: false,
      confirmed: true,
    });
    expect(defaultExpected.ok).toBe(true);
    if (!defaultExpected.ok) return;
    const defaultPort = createFakePort({ existing: { 'notes.txt': 'keep me' } });
    const defaultResult = await saveWorkspaceArchiveToChosenDirectory(store, defaultPort.port, {
      workspaceId: WORKSPACE_ID,
      includeAttachments: false,
      confirmed: true,
    });
    expect(defaultResult).toEqual({
      status: 'saved',
      filename: 'workspace.zip',
      byteLength: defaultExpected.value.bytes.length,
    });
    expect(defaultPort.reads.pick).toBe(1);
    expect(defaultPort.writes).toHaveLength(1);
    expect(defaultPort.writes[0]).toMatchObject({
      name: 'workspace.zip',
      mimeType: NATIVE_ARCHIVE_MIME_TYPE,
    });
    expect(defaultPort.writes[0]?.bytes).toEqual(defaultExpected.value.bytes);
    expect(defaultPort.entries.get('workspace.zip')?.bytes).toEqual(defaultExpected.value.bytes);
    expect(new TextDecoder().decode(defaultPort.entries.get('notes.txt')?.bytes)).toBe('keep me');
    const defaultEntries = readArchive(defaultExpected.value.bytes);
    expect(defaultEntries.ok).toBe(true);
    if (defaultEntries.ok) {
      expect(defaultEntries.value.some((entry) => entry.path.startsWith('attachments/'))).toBe(
        false,
      );
    }

    const includedExpected = await exportWorkspaceArchive(store, {
      workspaceId: WORKSPACE_ID,
      includeAttachments: true,
      confirmed: true,
    });
    expect(includedExpected.ok).toBe(true);
    if (!includedExpected.ok) return;
    const includedPort = createFakePort();
    const includedResult = await saveWorkspaceArchiveToChosenDirectory(store, includedPort.port, {
      workspaceId: WORKSPACE_ID,
      includeAttachments: true,
      confirmed: true,
    });
    expect(includedResult.status).toBe('saved');
    expect(includedPort.writes[0]?.bytes).toEqual(includedExpected.value.bytes);
    const includedEntries = readArchive(includedExpected.value.bytes);
    expect(includedEntries.ok).toBe(true);
    if (includedEntries.ok) {
      expect(
        includedEntries.value.some(
          (entry) => entry.path === `attachments/${SESSION_ID}/att_native_1/original`,
        ),
      ).toBe(true);
    }
  });

  it('blocks unconfirmed, oversized and secret-scan-refused workspace exports before the picker', async () => {
    const store = createFakeStore({ includeSession: true });
    const secretStore = createFakeStore({ systemPrompt: `Do not export ${SYNTHETIC_SCAN_TOKEN}` });

    const unconfirmedPort = createFakePort();
    const unconfirmed = await saveWorkspaceArchiveToChosenDirectory(store, unconfirmedPort.port, {
      workspaceId: WORKSPACE_ID,
      confirmed: false,
    });
    expect(unconfirmed.status).toBe('export-failed');
    expect(unconfirmedPort.reads.pick).toBe(0);
    expect(unconfirmedPort.reads.create).toBe(0);
    expect(unconfirmedPort.writes).toEqual([]);

    const oversizedPort = createFakePort();
    const oversized = await saveWorkspaceArchiveToChosenDirectory(store, oversizedPort.port, {
      workspaceId: WORKSPACE_ID,
      confirmed: true,
      limits: { maxEntries: 1 },
    });
    expect(oversized.status).toBe('export-failed');
    expect(oversizedPort.reads.pick).toBe(0);
    expect(oversizedPort.reads.create).toBe(0);
    expect(oversizedPort.writes).toEqual([]);

    const secretPort = createFakePort();
    const secret = await saveWorkspaceArchiveToChosenDirectory(secretStore, secretPort.port, {
      workspaceId: WORKSPACE_ID,
      confirmed: true,
    });
    expect(secret.status).toBe('export-failed');
    expect(secretPort.reads.pick).toBe(0);
    expect(secretPort.reads.create).toBe(0);
    expect(secretPort.writes).toEqual([]);
  });

  it('saves exact redacted support-bundle.zip bytes after a clean preview and blocks refused input', async () => {
    const preview = previewSupportBundle(SUPPORT_INPUT);
    expect(preview.ok).toBe(true);
    const expected = exportSupportBundle(SUPPORT_INPUT);
    expect(expected.ok).toBe(true);
    if (!expected.ok) return;

    const port = createFakePort({ existing: { 'keep.txt': 'untouched' } });
    const result = await saveSupportBundleToChosenDirectory(port.port, SUPPORT_INPUT);
    expect(result).toEqual({
      status: 'saved',
      filename: 'support-bundle.zip',
      byteLength: expected.value.bytes.length,
    });
    expect(port.reads.pick).toBe(1);
    expect(port.writes).toHaveLength(1);
    expect(port.writes[0]).toMatchObject({
      name: 'support-bundle.zip',
      mimeType: NATIVE_ARCHIVE_MIME_TYPE,
    });
    expect(port.writes[0]?.bytes).toEqual(expected.value.bytes);
    expect(port.entries.get('support-bundle.zip')?.bytes).toEqual(expected.value.bytes);
    expect(new TextDecoder().decode(port.entries.get('keep.txt')?.bytes)).toBe('untouched');
    const decoded = new TextDecoder().decode(expected.value.bytes);
    expect(decoded).toContain('diagnostics.json');
    expect(decoded).toContain('README.md');
    expect(decoded).not.toContain(SYNTHETIC_SCAN_TOKEN);

    const refusedPort = createFakePort();
    const refused = await saveSupportBundleToChosenDirectory(refusedPort.port, {
      ...SUPPORT_INPUT,
      appVersion: SYNTHETIC_SCAN_TOKEN,
    });
    expect(refused.status).toBe('export-failed');
    expect(refusedPort.reads.pick).toBe(0);
    expect(refusedPort.reads.create).toBe(0);
    expect(refusedPort.writes).toEqual([]);
  });

  it.each(['workspace.zip', 'support-bundle.zip'] as const)(
    'handles cancellation, conflicts, permission errors and write cleanup for %s',
    async (filename) => {
      const bytes = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3, 4]);

      const cancelPort = createFakePort({
        pickError: new Error('The file picker was cancelled by the user'),
      });
      const cancelled = await saveArchiveToChosenDirectory(cancelPort.port, { filename, bytes });
      expect(cancelled).toEqual({ status: 'cancelled', filename, byteLength: 0 });
      expect(cancelPort.reads.pick).toBe(1);
      expect(cancelPort.reads.create).toBe(0);
      expect(cancelPort.writes).toEqual([]);
      expect(cancelPort.entries.size).toBe(0);

      const customCancelPort = createFakePort({
        pickError: new Error('E_CANCELLED'),
        isCancellationError: (error) => error instanceof Error && error.message === 'E_CANCELLED',
      });
      const customCancelled = await saveArchiveToChosenDirectory(customCancelPort.port, {
        filename,
        bytes,
      });
      expect(customCancelled.status).toBe('cancelled');
      expect(customCancelPort.reads.create).toBe(0);

      const pickerPort = createFakePort({
        pickError: new Error('Missing permission for uri: file:///private/user/secret-folder'),
      });
      const pickerFailed = await saveArchiveToChosenDirectory(pickerPort.port, { filename, bytes });
      expect(pickerFailed).toEqual({
        status: 'picker-unavailable',
        filename,
        byteLength: 0,
      });
      expect(pickerPort.reads.create).toBe(0);
      expect(pickerPort.writes).toEqual([]);
      expect(JSON.stringify(pickerFailed)).not.toContain('file:///');
      expect(JSON.stringify(pickerFailed)).not.toContain('secret-folder');

      const folderPort = createFakePort({
        listError: new Error('Missing permission for uri: content://private/folder'),
      });
      const folderFailed = await saveArchiveToChosenDirectory(folderPort.port, { filename, bytes });
      expect(folderFailed.status).toBe('folder-unavailable');
      expect(folderPort.reads.create).toBe(0);
      expect(folderPort.writes).toEqual([]);
      expect(JSON.stringify(folderFailed)).not.toContain('content://');

      const existing = new TextEncoder().encode('existing archive bytes');
      const conflictPort = createFakePort({
        existing: { [filename]: existing, 'other.txt': 'keep me' },
      });
      const conflict = await saveArchiveToChosenDirectory(conflictPort.port, { filename, bytes });
      expect(conflict).toEqual({ status: 'conflict', filename, byteLength: 0 });
      expect(conflictPort.reads.create).toBe(0);
      expect(conflictPort.writes).toEqual([]);
      expect(conflictPort.deleted).toEqual([]);
      expect(conflictPort.entries.get(filename)?.bytes).toEqual(existing);
      expect(new TextDecoder().decode(conflictPort.entries.get('other.txt')?.bytes)).toBe(
        'keep me',
      );

      const writePort = createFakePort({
        existing: { 'other.txt': 'keep me' },
        writeError: new Error('EROFS /private/user/secret-folder'),
        partialBytes: 2,
      });
      const writeFailed = await saveArchiveToChosenDirectory(writePort.port, { filename, bytes });
      expect(writeFailed).toEqual({ status: 'write-failed', filename, byteLength: 0 });
      expect(writePort.created).toEqual([filename]);
      expect(writePort.deleted).toEqual([filename]);
      expect(writePort.entries.has(filename)).toBe(false);
      expect(new TextDecoder().decode(writePort.entries.get('other.txt')?.bytes)).toBe('keep me');
      expect(JSON.stringify(writeFailed)).not.toContain('/private/');

      const deleteErrorPort = createFakePort({
        writeError: new Error('write failed'),
        deleteError: new Error('delete failed'),
      });
      const deleteErrorResult = await saveArchiveToChosenDirectory(deleteErrorPort.port, {
        filename,
        bytes,
      });
      expect(deleteErrorResult.status).toBe('write-failed');
      expect(deleteErrorPort.deleted).toEqual([filename]);

      const existsPort = createFakePort({ existsResult: false });
      const existsFailed = await saveArchiveToChosenDirectory(existsPort.port, { filename, bytes });
      expect(existsFailed.status).toBe('verification-failed');
      expect(existsPort.deleted).toEqual([filename]);
      expect(existsPort.entries.has(filename)).toBe(false);

      const sizePort = createFakePort({ sizeResult: bytes.length + 1 });
      const sizeFailed = await saveArchiveToChosenDirectory(sizePort.port, { filename, bytes });
      expect(sizeFailed.status).toBe('verification-failed');
      expect(sizePort.deleted).toEqual([filename]);
      expect(sizePort.entries.has(filename)).toBe(false);

      const createPort = createFakePort({ createError: new Error('cannot create') });
      const createFailed = await saveArchiveToChosenDirectory(createPort.port, {
        filename,
        bytes,
      });
      expect(createFailed.status).toBe('write-failed');
      expect(createPort.writes).toEqual([]);
      expect(createPort.deleted).toEqual([]);
    },
  );

  it('classifies native picker cancellation messages and rejects unsafe filenames', async () => {
    expect(isNativePickerCancellation(new Error('The file picker was cancelled by the user'))).toBe(
      true,
    );
    expect(
      isNativePickerCancellation(
        Object.assign(new Error('File picking was cancelled by the user'), {
          name: 'FilePickingCancelledException',
        }),
      ),
    ).toBe(true);
    expect(isNativePickerCancellation(new Error('Missing permission for file'))).toBe(false);

    const port = createFakePort();
    const unsafe = await saveArchiveToChosenDirectory(port.port, {
      filename: '../workspace.zip',
      bytes: new Uint8Array([1]),
    });
    expect(unsafe.status).toBe('invalid-request');
    expect(port.reads.pick).toBe(0);
  });
});
