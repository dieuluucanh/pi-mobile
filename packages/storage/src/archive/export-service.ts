/**
 * Preview-first `workspace.zip` export service (plan step 21).
 *
 * Reads only the encrypted stores for one workspace, composes the existing Pi
 * codec, memory Markdown codec, config projection, attachment store and export
 * scanner, then builds deterministic bounded ZIP bytes in memory. Default
 * export includes no secrets and no attachment bytes; attachments require the
 * explicit `includeAttachments` option and are disclosed in the preview. Every
 * text entry and the final archive bytes are scanned before any bytes return.
 * No store write and no network call happens here.
 */
import {
  buildWorkspaceArchive,
  decodeMemoryDocument,
  encodeUtf8Strict,
  isCleanScanResult,
  portabilityFailure,
  resolveArchiveLimits,
  resolveUseCase,
  scanExportText,
  type ArchiveEntry,
  type ArchiveLimits,
  type ConfigCatalog,
  type MemoryRecordDocument,
  type PortabilityResult,
  type WorkspaceArchiveAttachmentInput,
  type WorkspaceArchiveAvailableAttachment,
  type WorkspaceArchivePreviewData,
  type WorkspaceArchiveSessionInput,
} from '@pi-mobile/core';
import type { AttachmentMetadata, ProfileDocument } from '@pi-mobile/core';

import { EMPTY_CONFIG_CATALOG } from '../config/export-service.js';
import { readArchive, writeArchive } from './container.js';
import type { ArchiveStore } from './store.js';

export interface WorkspaceExportPreview extends WorkspaceArchivePreviewData {
  readonly compressedBytes: number;
}

export interface WorkspaceArchiveExport {
  readonly filename: 'workspace.zip';
  readonly bytes: Uint8Array;
  readonly preview: WorkspaceExportPreview;
}

export interface WorkspaceExportInput {
  readonly workspaceId: string;
  readonly includeAttachments?: boolean;
  readonly limits?: Partial<ArchiveLimits>;
}

export interface WorkspaceExportConfirmInput extends WorkspaceExportInput {
  readonly confirmed: boolean;
}

function latin1(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return text;
}

function scanFinalArchive(bytes: Uint8Array): PortabilityResult<undefined> {
  const scan = scanExportText(
    { completeness: 'complete', text: latin1(bytes) },
    { budget: { maxScanTextLength: Math.max(8_388_608, bytes.length) } },
  );
  if (!isCleanScanResult(scan)) {
    if (scan.ok) {
      return portabilityFailure('scan-finding', {
        path: 'workspace.zip',
        ...(scan.findings[0] === undefined ? {} : { ruleId: scan.findings[0].ruleId }),
      });
    }
    return portabilityFailure('scan-refused', {
      path: 'workspace.zip',
      scanCode: scan.refusal.code,
    });
  }
  return { ok: true, value: undefined };
}

interface BuiltExport {
  readonly entries: readonly ArchiveEntry[];
  readonly bytes: Uint8Array;
  readonly preview: WorkspaceExportPreview;
}

async function buildExport(
  store: ArchiveStore,
  input: WorkspaceExportInput,
): Promise<PortabilityResult<BuiltExport>> {
  const limits = resolveArchiveLimits(input.limits);
  let storedWorkspace;
  try {
    storedWorkspace = await store.get(input.workspaceId);
  } catch {
    return portabilityFailure('invalid-document', { detail: 'workspace-not-found' });
  }
  const workspace = storedWorkspace.document;

  const sessions: WorkspaceArchiveSessionInput[] = [];
  for (const indexEntry of workspace.sessionIndex) {
    let stored;
    try {
      stored = await store.getSession(workspace.workspace_id, indexEntry.id);
    } catch {
      return portabilityFailure('invalid-document', {
        path: `sessions/${indexEntry.id}.jsonl`,
        detail: 'session-row-missing',
      });
    }
    sessions.push({ sessionId: indexEntry.id, payload: stored.payload });
  }

  const memoryRecords: MemoryRecordDocument[] = [];
  const memoryRefs = await store.listMemoryRefs(workspace.workspace_id);
  for (const ref of memoryRefs) {
    let stored;
    try {
      stored = await store.getMemory(ref);
    } catch {
      return portabilityFailure('invalid-document', { detail: 'memory-row-missing' });
    }
    const decoded = decodeMemoryDocument(stored.document);
    if (!decoded.ok) {
      return portabilityFailure('invalid-document', { detail: 'memory-decode' });
    }
    memoryRecords.push(decoded.value);
  }

  const storedCatalog = await store.providerCatalog.get();
  const catalog: ConfigCatalog = storedCatalog?.catalog ?? EMPTY_CONFIG_CATALOG;
  const profiles: ProfileDocument[] = [];
  if (workspace.useCase !== undefined && workspace.useCase !== null) {
    const resolved = resolveUseCase(workspace.useCase);
    if (resolved.ok) {
      profiles.push(resolved.value.profile);
    }
  }

  const availableAttachments: WorkspaceArchiveAvailableAttachment[] = [];
  const includedAttachments: WorkspaceArchiveAttachmentInput[] = [];
  for (const indexEntry of workspace.sessionIndex) {
    let list;
    try {
      list = await store.attachments.listAttachments(workspace.workspace_id, indexEntry.id);
    } catch {
      return portabilityFailure('invalid-document', { detail: 'attachment-list' });
    }
    for (const attachment of list) {
      const metadata: AttachmentMetadata = attachment.metadata;
      if (metadata.state !== 'sent' && metadata.state !== 'retained') {
        continue;
      }
      availableAttachments.push({
        sessionId: indexEntry.id,
        attachmentId: metadata.attachmentId,
        filename: metadata.filename,
        byteLength: metadata.byteLength,
        sha256: metadata.sha256,
      });
      if (input.includeAttachments === true) {
        let original: Uint8Array;
        try {
          original = await store.attachments.readBlob(
            workspace.workspace_id,
            indexEntry.id,
            metadata.attachmentId,
            'original',
          );
        } catch {
          return portabilityFailure('attachment-invalid', {
            detail: 'attachment-blob-missing',
          });
        }
        let thumbnail: Uint8Array | null = null;
        if (metadata.hasThumbnail) {
          try {
            thumbnail = await store.attachments.readBlob(
              workspace.workspace_id,
              indexEntry.id,
              metadata.attachmentId,
              'thumbnail',
            );
          } catch {
            return portabilityFailure('attachment-invalid', {
              detail: 'attachment-thumbnail-missing',
            });
          }
        }
        includedAttachments.push({
          sessionId: indexEntry.id,
          attachmentId: metadata.attachmentId,
          metadata,
          original,
          thumbnail,
        });
      }
    }
  }

  const built = buildWorkspaceArchive({
    workspace,
    sessions,
    memories: memoryRecords,
    catalog,
    profiles,
    includeAttachments: input.includeAttachments === true,
    attachments: includedAttachments,
    availableAttachments,
    limits,
  });
  if (!built.ok) {
    return built;
  }
  const written = writeArchive(built.value.entries, limits);
  if (!written.ok) {
    return written;
  }
  const finalScan = scanFinalArchive(written.value);
  if (!finalScan.ok) {
    return finalScan;
  }
  // The final archive bytes must round-trip through the strict reader too.
  const verification = readArchive(written.value, limits);
  if (!verification.ok) {
    return verification;
  }
  return {
    ok: true,
    value: {
      entries: built.value.entries,
      bytes: written.value,
      preview: {
        ...built.value.preview,
        compressedBytes: written.value.length,
      },
    },
  };
}

/** Build and scan the export preview without returning archive bytes. */
export async function previewWorkspaceArchive(
  store: ArchiveStore,
  input: WorkspaceExportInput,
): Promise<PortabilityResult<WorkspaceExportPreview>> {
  const built = await buildExport(store, input);
  if (!built.ok) {
    return built;
  }
  return { ok: true, value: built.value.preview };
}

/** Explicitly confirmed export; returns the scanned archive bytes. */
export async function exportWorkspaceArchive(
  store: ArchiveStore,
  input: WorkspaceExportConfirmInput,
): Promise<PortabilityResult<WorkspaceArchiveExport>> {
  if (input.confirmed !== true) {
    return portabilityFailure('not-confirmed');
  }
  const built = await buildExport(store, input);
  if (!built.ok) {
    return built;
  }
  return {
    ok: true,
    value: {
      filename: 'workspace.zip',
      bytes: built.value.bytes,
      preview: built.value.preview,
    },
  };
}

/** Truthful portability helper used by tests/shells to upload local bytes later. */
export function encodeImportText(text: string): Uint8Array {
  return encodeUtf8Strict(text);
}
