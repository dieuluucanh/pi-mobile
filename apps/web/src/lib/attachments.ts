/**
 * Web attachment helpers (plan step 19).
 *
 * Local-only: reads selected File objects, queries browser free space when
 * available, creates passive object URLs for validated JPEGs, and maps fixed
 * rejection codes to catalog keys. Nothing here uploads or contacts a provider.
 */
import type {
  AttachmentPickerPort,
  AttachmentRejectionCode,
  MessageKey,
  ValidatedAttachmentDescriptor,
} from '@pi-mobile/core';

/** Map one fixed validation rejection code to a user-visible catalog key. */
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

/** Read browser-reported free space for the encrypted copy, or null when unknown. */
export async function readBrowserFreeBytes(): Promise<number | null> {
  try {
    const storage = globalThis.navigator?.storage;
    if (storage?.estimate === undefined) {
      return null;
    }
    const estimate = await storage.estimate();
    if (typeof estimate.quota !== 'number' || typeof estimate.usage !== 'number') {
      return null;
    }
    return Math.max(0, estimate.quota - estimate.usage);
  } catch {
    return null;
  }
}

/** Passive preview URL: only validated JPEG bytes become an <img> blob URL. */
export function createPassivePreviewUrl(
  descriptor: ValidatedAttachmentDescriptor,
  bytes: Uint8Array,
): string | null {
  if (descriptor.format !== 'jpeg') {
    return null;
  }
  if (typeof URL.createObjectURL !== 'function') {
    return null;
  }
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const blob = new Blob([copy.buffer], { type: descriptor.mimeType });
  return URL.createObjectURL(blob);
}

export function revokePreviewUrl(url: string | null): void {
  if (url !== null && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url);
  }
}

/** Build a picker port over browser File objects, retaining read bytes by id. */
export function createWebFilePickerPort(
  files: readonly File[],
  attachmentIds: readonly string[],
  readBytes: Map<string, Uint8Array>,
): AttachmentPickerPort {
  return {
    async pick() {
      return {
        canceled: false,
        aborted: false,
        sources: files.map((file, index) => ({
          filename: file.name,
          declaredMimeType: file.type,
          sizeHint: file.size,
          readBytes: async () => {
            const bytes = new Uint8Array(await file.arrayBuffer());
            const id = attachmentIds[index];
            if (id !== undefined) {
              readBytes.set(id, bytes);
            }
            return bytes;
          },
        })),
      };
    },
  };
}
