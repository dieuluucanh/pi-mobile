/**
 * Shared attachment record helpers for both store adapters.
 *
 * The AAD kinds and IDs live here once so SQLite and IndexedDB bind exactly
 * the same `(workspace, session, attachment)` identity and revision. IDs are
 * opaque app-issued tokens; filenames, MIME types, dimensions, lifecycle state
 * and bytes are only ever inside authenticated ciphertext.
 */
import {
  attachmentReferenceFromMetadata,
  attachmentMetadataFromDescriptor,
  emptyAttachmentManifest,
  parseAttachmentManifest,
  parseAttachmentMetadata,
  removeManifestReference,
  sha256Hex,
  upsertManifestReference,
  type AttachmentBlobVariant,
  type AttachmentManifest,
  type AttachmentMetadata,
  type AttachmentState,
} from '@pi-mobile/core';

export const ATTACHMENT_MANIFEST_RECORD_KIND = 'attachment-manifest' as const;
export const ATTACHMENT_RECORD_KIND = 'attachment-record' as const;
export const ATTACHMENT_BLOB_RECORD_KIND = 'attachment-blob' as const;

export function attachmentManifestRecordId(workspaceId: string, sessionId: string): string {
  return `${workspaceId}/${sessionId}`;
}

export function attachmentRecordId(
  workspaceId: string,
  sessionId: string,
  attachmentId: string,
): string {
  return `${workspaceId}/${sessionId}/${attachmentId}`;
}

export function attachmentBlobRecordId(
  workspaceId: string,
  sessionId: string,
  attachmentId: string,
  variant: AttachmentBlobVariant,
): string {
  return `${workspaceId}/${sessionId}/${attachmentId}/${variant}`;
}

export function decodeUtf8Attachment(bytes: Uint8Array): string {
  // Neutral modules run with only the ES2022 library: decode UTF-8 locally.
  let text = '';
  let index = 0;
  while (index < bytes.length) {
    const first = bytes[index]!;
    index += 1;
    if (first < 0x80) {
      text += String.fromCharCode(first);
      continue;
    }
    let codePoint: number;
    let continuation: number;
    if ((first & 0xe0) === 0xc0) {
      codePoint = first & 0x1f;
      continuation = 1;
    } else if ((first & 0xf0) === 0xe0) {
      codePoint = first & 0x0f;
      continuation = 2;
    } else if ((first & 0xf8) === 0xf0) {
      codePoint = first & 0x07;
      continuation = 3;
    } else {
      throw new Error('The attachment record is not valid UTF-8.');
    }
    if (index + continuation > bytes.length) {
      throw new Error('The attachment record is not valid UTF-8.');
    }
    for (let offset = 0; offset < continuation; offset += 1) {
      const next = bytes[index]!;
      index += 1;
      if ((next & 0xc0) !== 0x80) {
        throw new Error('The attachment record is not valid UTF-8.');
      }
      codePoint = (codePoint << 6) | (next & 0x3f);
    }
    if (codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
      throw new Error('The attachment record is not valid UTF-8.');
    }
    text += String.fromCodePoint(codePoint);
  }
  return text;
}

export function parseStoredAttachmentMetadata(text: string): AttachmentMetadata {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    throw new Error('The attachment metadata is invalid.');
  }
  const parsed = parseAttachmentMetadata(json);
  if (!parsed.ok) {
    throw new Error('The attachment metadata is invalid or unsupported.');
  }
  return parsed.value;
}

export function parseStoredAttachmentManifest(text: string): AttachmentManifest {
  let json: unknown;
  try {
    json = JSON.parse(text) as unknown;
  } catch {
    throw new Error('The attachment manifest is invalid.');
  }
  const parsed = parseAttachmentManifest(json);
  if (!parsed.ok) {
    throw new Error('The attachment manifest is invalid or unsupported.');
  }
  return parsed.value;
}

export function serializeAttachmentMetadata(metadata: AttachmentMetadata): string {
  return JSON.stringify(metadata);
}

export function serializeAttachmentManifest(manifest: AttachmentManifest): string {
  return JSON.stringify(manifest);
}

/** Validate metadata, byte length/hash and thumbnail consistency on write. */
export function validateAttachmentWrite(
  metadata: AttachmentMetadata,
  original: Uint8Array,
  thumbnail: Uint8Array | null,
): void {
  const parsed = parseAttachmentMetadata(metadata);
  if (!parsed.ok) {
    throw new Error('The attachment metadata is invalid or unsupported.');
  }
  if (original.length !== metadata.byteLength) {
    throw new Error('The attachment byte length does not match its metadata.');
  }
  if (sha256Hex(original) !== metadata.sha256.toLowerCase()) {
    throw new Error('The attachment content hash does not match its metadata.');
  }
  if (metadata.hasThumbnail && thumbnail === null) {
    throw new Error('The attachment metadata claims a thumbnail that was not supplied.');
  }
  if (!metadata.hasThumbnail && thumbnail !== null) {
    throw new Error('A thumbnail was supplied while metadata says none exists.');
  }
}

export function updatedMetadataForState(
  metadata: AttachmentMetadata,
  nextState: AttachmentState,
  now: string | undefined,
  hasThumbnail: boolean,
): AttachmentMetadata {
  return attachmentMetadataFromDescriptor({
    descriptor: {
      attachmentId: metadata.attachmentId,
      filename: metadata.filename,
      format: metadata.format,
      mimeType: metadata.mimeType,
      extension: metadata.extension,
      byteLength: metadata.byteLength,
      sha256: metadata.sha256,
      ...(metadata.dimensions === undefined ? {} : { dimensions: metadata.dimensions }),
      metadataRemoval: metadata.metadataRemoval,
    },
    state: nextState,
    createdAt: metadata.createdAt,
    ...(now !== undefined && (nextState === 'sent' || nextState === 'retained')
      ? { sentAt: now }
      : metadata.sentAt === undefined
        ? {}
        : { sentAt: metadata.sentAt }),
    hasThumbnail,
  });
}

export function manifestWithReference(
  manifest: AttachmentManifest,
  workspaceId: string,
  sessionId: string,
  metadata: AttachmentMetadata,
): AttachmentManifest {
  const reference = attachmentReferenceFromMetadata(workspaceId, sessionId, metadata);
  return upsertManifestReference(manifest, reference);
}

export function manifestAfterRemoval(
  manifest: AttachmentManifest,
  attachmentId: string,
): AttachmentManifest {
  return removeManifestReference(manifest, attachmentId);
}

export function emptyManifestFor(workspaceId: string, sessionId: string): AttachmentManifest {
  return emptyAttachmentManifest(workspaceId, sessionId);
}
