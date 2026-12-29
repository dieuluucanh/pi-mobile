/**
 * Send-time encrypted attachment resolution (plan step 20).
 *
 * Shells load allowed bytes from the encrypted attachment repository by a
 * validated portable reference and verify metadata, lifecycle state, length
 * and content hash before any request is prepared. A missing blob, removed
 * reference or tampered metadata fails closed with a fixed rejection code.
 */
import {
  parsePortableAttachmentReference,
  payloadAttachmentReferences,
  portableAttachmentReferenceFromDescriptor,
  resendDisclosureFor,
  validateSendAttachmentSet,
  verifyAttachmentBytes,
  type AttachmentMetadata,
  type AttachmentRejectionCode,
  type AttachmentResendDisclosure,
  type AttachmentSendTotals,
  type ModelDocument,
  type PortableAttachmentReference,
  type ProviderDocument,
  type SessionPayload,
  type TransportAttachmentResolution,
  type ValidatedAttachmentDescriptor,
} from '@pi-mobile/core';

import type { AttachmentRepository } from './ports.js';

export interface ReadVerifiedAttachmentInput {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly reference: PortableAttachmentReference;
  /** Allow a persisted draft in the `ready` state (composer Send). */
  readonly allowReadyDraft?: boolean;
}

export type ReadVerifiedAttachmentResult =
  | {
      readonly kind: 'loaded';
      readonly metadata: AttachmentMetadata;
      readonly bytes: Uint8Array;
    }
  | { readonly kind: 'removed'; readonly metadata: AttachmentMetadata }
  | { readonly kind: 'blocked'; readonly code: AttachmentRejectionCode };

function metadataMatchesReference(
  metadata: AttachmentMetadata,
  reference: PortableAttachmentReference,
): boolean {
  return (
    metadata.attachmentId === reference.attachmentId &&
    metadata.filename === reference.filename &&
    metadata.format === reference.format &&
    metadata.mimeType === reference.mimeType &&
    metadata.extension === reference.extension &&
    metadata.byteLength === reference.byteLength &&
    metadata.sha256.toLowerCase() === reference.sha256.toLowerCase() &&
    metadata.metadataRemoval === reference.metadataRemoval &&
    sameDimensions(metadata.dimensions, reference.dimensions)
  );
}

function sameDimensions(
  left: AttachmentMetadata['dimensions'],
  right: PortableAttachmentReference['dimensions'],
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.width === right.width && left.height === right.height;
}

/** Load and verify one attachment from the encrypted store, failing closed. */
export async function readVerifiedAttachment(
  repository: AttachmentRepository,
  input: ReadVerifiedAttachmentInput,
): Promise<ReadVerifiedAttachmentResult> {
  const parsed = parsePortableAttachmentReference(input.reference);
  if (!parsed.ok) {
    return { kind: 'blocked', code: 'invalid-reference' };
  }
  const reference = parsed.value;
  let metadata: AttachmentMetadata;
  try {
    const stored = await repository.getAttachment(
      input.workspaceId,
      input.sessionId,
      reference.attachmentId,
    );
    metadata = stored.metadata;
  } catch {
    return { kind: 'blocked', code: 'missing-file' };
  }
  if (!metadataMatchesReference(metadata, reference)) {
    return { kind: 'blocked', code: 'content-mismatch' };
  }
  if (metadata.state === 'removed') {
    return { kind: 'removed', metadata };
  }
  const allowed =
    metadata.state === 'sent' ||
    metadata.state === 'retained' ||
    (input.allowReadyDraft === true && metadata.state === 'ready');
  if (!allowed) {
    return { kind: 'blocked', code: 'missing-file' };
  }
  let bytes: Uint8Array;
  try {
    bytes = await repository.readBlob(
      input.workspaceId,
      input.sessionId,
      reference.attachmentId,
      'original',
    );
  } catch {
    return { kind: 'blocked', code: 'missing-file' };
  }
  const failure = verifyAttachmentBytes(reference, bytes);
  if (failure !== null) {
    return { kind: 'blocked', code: failure };
  }
  return { kind: 'loaded', metadata, bytes };
}

export interface DraftSendAttachment {
  readonly descriptor: ValidatedAttachmentDescriptor;
  readonly bytes: Uint8Array;
  readonly persistedRevision: number | null;
}

export interface PrepareAttachmentSendInput {
  readonly workspaceId: string;
  readonly sessionId: string | null;
  readonly payload: SessionPayload | null;
  readonly draft: readonly DraftSendAttachment[];
  readonly incognito: boolean;
  readonly ephemeralBytesById?: ReadonlyMap<string, Uint8Array>;
  readonly skippedHistoricalIds?: ReadonlySet<string>;
  readonly repository: AttachmentRepository | null;
  readonly provider: ProviderDocument;
  readonly model: ModelDocument;
  readonly textBytes: number;
  readonly freeBytes?: number | null;
}

export type PrepareAttachmentSendResult =
  | {
      readonly ok: true;
      readonly resolutions: ReadonlyMap<string, TransportAttachmentResolution>;
      readonly draftReferences: readonly PortableAttachmentReference[];
      readonly historicalFiles: readonly PortableAttachmentReference[];
      readonly resend: AttachmentResendDisclosure;
      readonly totals: AttachmentSendTotals;
      readonly draftBytes: ReadonlyMap<string, Uint8Array>;
    }
  | {
      readonly ok: false;
      readonly code: AttachmentRejectionCode;
      readonly attachmentId?: string;
      readonly filename?: string;
    };

/**
 * Resolve every attachment for one Send/Retry: fresh/memory drafts, persisted
 * drafts loaded from the encrypted store, and historical payload references
 * loaded and verified by identity/state/hash before any request is built.
 * Explicitly removed historical attachments are skipped and reported; missing,
 * corrupt, removed-from-manifest or blocked references fail closed.
 */
export async function prepareAttachmentSend(
  input: PrepareAttachmentSendInput,
): Promise<PrepareAttachmentSendResult> {
  const resolutions = new Map<string, TransportAttachmentResolution>();
  const bytesById = new Map<string, Uint8Array>();
  const draftReferences: PortableAttachmentReference[] = [];
  const draftBytes = new Map<string, Uint8Array>();
  const historicalFiles: PortableAttachmentReference[] = [];

  for (const entry of input.draft) {
    const reference = portableAttachmentReferenceFromDescriptor(entry.descriptor);
    draftReferences.push(reference);
    let bytes: Uint8Array = entry.bytes;
    if (
      !input.incognito &&
      input.repository !== null &&
      input.sessionId !== null &&
      entry.persistedRevision !== null
    ) {
      const loaded = await readVerifiedAttachment(input.repository, {
        workspaceId: input.workspaceId,
        sessionId: input.sessionId,
        reference,
        allowReadyDraft: true,
      });
      if (loaded.kind === 'blocked') {
        return {
          ok: false,
          code: loaded.code,
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      if (loaded.kind === 'removed') {
        return {
          ok: false,
          code: 'missing-file',
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      bytes = loaded.bytes;
    }
    const failure = verifyAttachmentBytes(reference, bytes);
    if (failure !== null) {
      return {
        ok: false,
        code: failure,
        attachmentId: reference.attachmentId,
        filename: reference.filename,
      };
    }
    resolutions.set(reference.attachmentId, { kind: 'resolved', bytes });
    bytesById.set(reference.attachmentId, bytes);
    draftBytes.set(reference.attachmentId, bytes);
  }

  const historical = input.payload === null ? [] : payloadAttachmentReferences(input.payload);
  let manifest: Awaited<ReturnType<AttachmentRepository['getManifest']>> | undefined;
  for (const entry of historical) {
    const reference = entry.reference;
    if (resolutions.has(reference.attachmentId)) {
      continue;
    }
    if (input.incognito) {
      if (input.skippedHistoricalIds?.has(reference.attachmentId) === true) {
        resolutions.set(reference.attachmentId, { kind: 'skip' });
        continue;
      }
      const bytes = input.ephemeralBytesById?.get(reference.attachmentId);
      if (bytes === undefined) {
        return {
          ok: false,
          code: 'missing-file',
          attachmentId: reference.attachmentId,
          filename: reference.filename,
        };
      }
      resolutions.set(reference.attachmentId, { kind: 'resolved', bytes });
      bytesById.set(reference.attachmentId, bytes);
      historicalFiles.push(reference);
      continue;
    }
    if (input.repository === null || input.sessionId === null) {
      return {
        ok: false,
        code: 'missing-file',
        attachmentId: reference.attachmentId,
        filename: reference.filename,
      };
    }
    if (manifest === undefined) {
      try {
        manifest = await input.repository.getManifest(input.workspaceId, input.sessionId);
      } catch {
        manifest = null;
      }
    }
    const manifestEntry = manifest?.manifest.entries.find(
      (candidate) => candidate.attachmentId === reference.attachmentId,
    );
    if (manifestEntry === undefined) {
      return {
        ok: false,
        code: 'missing-file',
        attachmentId: reference.attachmentId,
        filename: reference.filename,
      };
    }
    if (!manifestEntryMatchesReference(manifestEntry, reference)) {
      return {
        ok: false,
        code: 'content-mismatch',
        attachmentId: reference.attachmentId,
        filename: reference.filename,
      };
    }
    if (manifestEntry.state === 'removed') {
      resolutions.set(reference.attachmentId, { kind: 'skip' });
      continue;
    }
    const loaded = await readVerifiedAttachment(input.repository, {
      workspaceId: input.workspaceId,
      sessionId: input.sessionId,
      reference,
    });
    if (loaded.kind === 'blocked') {
      return {
        ok: false,
        code: loaded.code,
        attachmentId: reference.attachmentId,
        filename: reference.filename,
      };
    }
    if (loaded.kind === 'removed') {
      resolutions.set(reference.attachmentId, { kind: 'skip' });
      continue;
    }
    resolutions.set(reference.attachmentId, { kind: 'resolved', bytes: loaded.bytes });
    bytesById.set(reference.attachmentId, loaded.bytes);
    historicalFiles.push(reference);
  }

  const references = [...draftReferences, ...historicalFiles];
  const validated = validateSendAttachmentSet({
    references,
    bytesById,
    provider: input.provider,
    model: input.model,
    textBytes: input.textBytes,
    ...(input.freeBytes === undefined ? {} : { freeBytes: input.freeBytes }),
  });
  if (!validated.ok) {
    return {
      ok: false,
      code: validated.rejection.code,
      attachmentId: validated.rejection.attachmentId,
      filename: validated.rejection.filename,
    };
  }
  return {
    ok: true,
    resolutions,
    draftReferences,
    historicalFiles,
    resend: resendDisclosureFor(historicalFiles),
    totals: validated.totals,
    draftBytes,
  };
}

/** Identity comparison for a stored manifest entry against a payload reference. */
export function manifestEntryMatchesReference(
  entry: {
    readonly attachmentId: string;
    readonly filename: string;
    readonly format: PortableAttachmentReference['format'];
    readonly mimeType: PortableAttachmentReference['mimeType'];
    readonly extension: PortableAttachmentReference['extension'];
    readonly byteLength: number;
    readonly sha256: string;
    readonly metadataRemoval: PortableAttachmentReference['metadataRemoval'];
    readonly dimensions?: PortableAttachmentReference['dimensions'];
  },
  reference: PortableAttachmentReference,
): boolean {
  return metadataMatchesReference(entry as unknown as AttachmentMetadata, reference);
}
