/**
 * Native attachment picker adapter (plan step 19 / ADR 0009).
 *
 * Uses the approved SDK 54 `expo-document-picker` and `expo-file-system`
 * modules: one-shot system document selection (no standing permission), cache
 * copy for immediate bounded read, and `Paths.availableDiskSpace` for the free
 * space check when the platform reports it. The copied cache URI returned by
 * the picker (never the original user file) is deleted through the core
 * picker `cleanup` hook on every outcome: success, rejection, read failure,
 * cancel, abort or throw. Only PDF/JPEG are requested and every read
 * failure/stale permission becomes a `read-failed` rejection in the shared
 * core picker orchestration. No upload or provider call happens here.
 */
import type { AttachmentPickerPort, AttachmentRejectionCode, MessageKey } from '@pi-mobile/core';
import { getDocumentAsync } from 'expo-document-picker';
import { File as ExpoFile, Paths } from 'expo-file-system';

export function createExpoDocumentPickerPort(
  onBytes?: (index: number, bytes: Uint8Array) => void,
): AttachmentPickerPort {
  let activeCleanup: (() => void) | null = null;
  return {
    cleanup: () => {
      activeCleanup?.();
    },
    async pick() {
      activeCleanup = null;
      const result = await getDocumentAsync({
        type: ['application/pdf', 'image/jpeg'],
        multiple: true,
        copyToCacheDirectory: true,
      });
      if (result.canceled) {
        return { canceled: true, aborted: false, sources: [] };
      }
      // With copyToCacheDirectory: true each asset.uri is the app-cache copy
      // created for this selection; the original user file is never touched.
      const copiedUris = [...new Set(result.assets.map((asset) => asset.uri))];
      let cleaned = false;
      const cleanup = (): void => {
        if (cleaned) {
          return;
        }
        cleaned = true;
        for (const uri of copiedUris) {
          try {
            const file = new ExpoFile(uri);
            if (file.exists) {
              file.delete();
            }
          } catch {
            // Best-effort cache cleanup; never mask the validation outcome.
          }
        }
      };
      activeCleanup = cleanup;
      return {
        canceled: false,
        aborted: false,
        cleanup,
        sources: result.assets.map((asset, index) => ({
          filename: asset.name,
          declaredMimeType: asset.mimeType ?? '',
          ...(asset.size === undefined ? {} : { sizeHint: asset.size }),
          readBytes: async () => {
            const file = new ExpoFile(asset.uri);
            const bytes = new Uint8Array(await file.bytes());
            onBytes?.(index, bytes);
            return bytes;
          },
        })),
      };
    },
  };
}

/** Native free disk space, or null when the platform cannot report it. */
export function readNativeFreeBytes(): number | null {
  try {
    const value = Paths.availableDiskSpace;
    return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, value) : null;
  } catch {
    return null;
  }
}

export function attachmentRejectionKey(code: AttachmentRejectionCode): MessageKey {
  switch (code) {
    case 'empty-file':
      return 'attachments.empty';
    case 'file-too-large':
      return 'attachments.tooLarge';
    case 'total-too-large':
      return 'attachments.totalTooLarge';
    case 'too-many-files':
      return 'attachments.tooMany';
    case 'unsupported-format':
      return 'attachments.unsupported';
    case 'signature-mismatch':
      return 'attachments.badSignature';
    case 'mime-mismatch':
      return 'attachments.mimeMismatch';
    case 'extension-mismatch':
      return 'attachments.extensionMismatch';
    case 'dimensions-too-large':
    case 'dimensions-invalid':
      return 'attachments.badDimensions';
    case 'encoded-request-too-large':
      return 'attachments.encodedTooLarge';
    case 'context-budget-exceeded':
      return 'attachments.contextTooLarge';
    case 'insufficient-space':
      return 'attachments.noSpace';
    case 'model-unsupported':
      return 'attachments.modelUnsupported';
    case 'read-failed':
    case 'missing-file':
      return 'attachments.readFailed';
    case 'protocol-unsupported':
      return 'attachments.protocolUnsupported';
    case 'content-mismatch':
      return 'attachments.contentMismatch';
    case 'invalid-reference':
      return 'attachments.invalidReference';
    case 'invalid-id':
    case 'invalid-name':
      return 'attachments.unsupported';
  }
}

export function formatAttachmentSize(bytes: number): string {
  if (bytes < 1024) {
    return `${String(bytes)} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KiB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
}
