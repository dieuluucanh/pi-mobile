/**
 * Preview-first native archive save orchestration (plan step 21 / Entry 35).
 *
 * Pure and platform-free: the shell injects a `NativeArchiveSavePort` backed
 * by the already-approved `expo-file-system` APIs. The picker is called only
 * when the user explicitly confirms a clean preview; cancellation is silent
 * (no write and no error); an existing archive in the chosen folder is never
 * overwritten; and a failed write deletes only the newly created partial file
 * (best effort) before returning a filename-only failure status. Raw paths,
 * URIs and platform error text never leave this module.
 */
import { exportSupportBundle, SUPPORT_BUNDLE_FILENAME } from '@pi-mobile/core';

import { exportWorkspaceArchive, type WorkspaceExportConfirmInput } from './export-service.js';
import type { ArchiveStore } from './store.js';

export const NATIVE_ARCHIVE_MIME_TYPE = 'application/zip' as const;

/** A file created inside the user-chosen folder. */
export interface NativeSavedFilePort {
  /** Whether the created file exists; `null` when the platform cannot say. */
  exists(): boolean | null;
  /** Size in bytes; `null` when the platform cannot report a size. */
  size(): number | null;
  /** Write the exact archive bytes. Throws on failure. */
  write(bytes: Uint8Array): void;
  /** Delete this newly created file. Throws on failure. */
  delete(): void;
}

/** A user-chosen destination folder. */
export interface NativeSaveDirectoryPort {
  /** Names of entries currently in the folder. Throws when unreadable. */
  listNames(): readonly string[];
  /** Create a new file in the folder; never used for an existing name. */
  createFile(name: string, mimeType: string): NativeSavedFilePort;
}

/** Injectable platform port used by the orchestration and its unit tests. */
export interface NativeArchiveSavePort {
  /** Open the platform folder picker. Rejects when cancelled or unavailable. */
  pickDirectory(): Promise<NativeSaveDirectoryPort>;
  /** Optional platform-specific cancellation classifier. */
  isCancellationError?(error: unknown): boolean;
}

export interface NativeArchiveSaveRequest {
  readonly filename: string;
  readonly bytes: Uint8Array;
}

export type NativeArchiveSaveStatus =
  | 'saved'
  | 'cancelled'
  | 'conflict'
  | 'picker-unavailable'
  | 'folder-unavailable'
  | 'write-failed'
  | 'verification-failed'
  | 'invalid-request'
  | 'export-failed';

export interface NativeArchiveSaveResult {
  readonly status: NativeArchiveSaveStatus;
  readonly filename: string;
  readonly byteLength: number;
}

const SAFE_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function isSafeFilename(filename: string): boolean {
  return (
    SAFE_FILENAME.test(filename) &&
    filename !== '.' &&
    filename !== '..' &&
    !filename.includes('..') &&
    filename.length <= 255
  );
}

/**
 * Classify the picker cancellation rejections emitted by the pinned
 * `expo-file-system` 19.0.24 iOS and Android implementations without reading
 * any path or URI from them.
 */
export function isNativePickerCancellation(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const parts: string[] = [];
  try {
    const record = error as Record<string, unknown>;
    for (const key of ['name', 'code', 'message', 'reason']) {
      const value = record[key];
      if (typeof value === 'string') {
        parts.push(value.toLowerCase());
      }
    }
  } catch {
    return false;
  }
  const text = parts.join(' ');
  return (
    text.includes('cancel') &&
    (text.includes('pick') || text.includes('file') || text.includes('document'))
  );
}

function cleanupCreatedFile(file: NativeSavedFilePort): void {
  try {
    file.delete();
  } catch {
    // Best-effort cleanup of our newly created partial file only.
  }
}

function readExists(file: NativeSavedFilePort): boolean | null {
  try {
    const value = file.exists();
    return typeof value === 'boolean' ? value : null;
  } catch {
    return null;
  }
}

function readSize(file: NativeSavedFilePort): number | null {
  try {
    const value = file.size();
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
  } catch {
    return null;
  }
}

/** Save already-built archive bytes into a folder chosen by the user. */
export async function saveArchiveToChosenDirectory(
  port: NativeArchiveSavePort,
  request: NativeArchiveSaveRequest,
): Promise<NativeArchiveSaveResult> {
  const filename = request.filename;
  const result = (status: NativeArchiveSaveStatus, byteLength = request.bytes.length) => ({
    status,
    filename,
    byteLength,
  });

  if (!isSafeFilename(filename)) {
    return result('invalid-request', 0);
  }

  let directory: NativeSaveDirectoryPort;
  try {
    directory = await port.pickDirectory();
  } catch (error) {
    const cancelled =
      port.isCancellationError?.(error) === true || isNativePickerCancellation(error);
    return result(cancelled ? 'cancelled' : 'picker-unavailable', 0);
  }

  let existingNames: readonly string[];
  try {
    existingNames = directory.listNames();
  } catch {
    return result('folder-unavailable', 0);
  }
  const target = filename.toLowerCase();
  if (existingNames.some((name) => name.toLowerCase() === target)) {
    return result('conflict', 0);
  }

  let file: NativeSavedFilePort;
  try {
    file = directory.createFile(filename, NATIVE_ARCHIVE_MIME_TYPE);
  } catch {
    return result('write-failed', 0);
  }

  try {
    file.write(request.bytes);
  } catch {
    cleanupCreatedFile(file);
    return result('write-failed', 0);
  }

  const exists = readExists(file);
  if (exists === false) {
    cleanupCreatedFile(file);
    return result('verification-failed', 0);
  }
  const size = readSize(file);
  if (size !== null && size !== request.bytes.length) {
    cleanupCreatedFile(file);
    return result('verification-failed', 0);
  }
  return result('saved');
}

/**
 * Confirmed `workspace.zip` export followed by the user-chosen-folder save.
 * A refused/unconfirmed/oversized/scan-failing export returns `export-failed`
 * before the picker is opened or any file is created.
 */
export async function saveWorkspaceArchiveToChosenDirectory(
  store: ArchiveStore,
  port: NativeArchiveSavePort,
  input: WorkspaceExportConfirmInput,
): Promise<NativeArchiveSaveResult> {
  const exported = await exportWorkspaceArchive(store, input);
  if (!exported.ok) {
    return { status: 'export-failed', filename: 'workspace.zip', byteLength: 0 };
  }
  return saveArchiveToChosenDirectory(port, {
    filename: exported.value.filename,
    bytes: exported.value.bytes,
  });
}

/**
 * Redacted `support-bundle.zip` export followed by the user-chosen-folder save.
 * Every preview/file/final-archive scan runs before the picker is opened, so an
 * invalid, refused or oversized input returns `export-failed` with zero writes.
 */
export async function saveSupportBundleToChosenDirectory(
  port: NativeArchiveSavePort,
  input: unknown,
): Promise<NativeArchiveSaveResult> {
  const exported = exportSupportBundle(input);
  if (!exported.ok) {
    return { status: 'export-failed', filename: SUPPORT_BUNDLE_FILENAME, byteLength: 0 };
  }
  return saveArchiveToChosenDirectory(port, {
    filename: exported.value.filename,
    bytes: exported.value.bytes,
  });
}
