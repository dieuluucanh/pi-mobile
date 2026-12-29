/**
 * Validated typed message parts for attachments (ADR 0009 Decision 6,
 * family-chat plan step 20).
 *
 * Portable Pi JSONL content carries only versioned metadata references; blob
 * bytes are resolved at Send from the encrypted attachment store (or an
 * in-memory incognito draft) and verified against the reference before a
 * protocol encoder sees them. No raw path, data URL, blob byte or secret is
 * ever part of a portable reference.
 */
export {
  PI_ATTACHMENT_BLOCK_TYPE,
  attachmentKindForFormat,
  encodePiMessageContent,
  parsePiMessageContent,
  portableAttachmentReferenceFromDescriptor,
  validatedPortableReference,
  type ParsedAttachmentIssue,
  type ParsedMessageContent,
  type PiAttachmentContentBlock,
  type PiEncodedContentBlock,
  type PiTextContentBlock,
  type TypedAttachmentKind,
  type TypedMessagePart,
} from '../pi/attachment-content.js';

import { parsePortableAttachmentReference } from './manifest.js';
import type {
  AttachmentDimensions,
  AttachmentRejectionCode,
  PortableAttachmentReference,
} from './types.js';
import { validateAttachmentCandidate } from './validate.js';

/**
 * Verify resolved bytes against a validated reference.
 *
 * The bytes must be a `Uint8Array` of the recorded length whose actual
 * signature/format/MIME/extension/dimensions and SHA-256 all match the
 * reference. Returns the fixed rejection code on any mismatch, or `null` when
 * the attachment is safe to encode.
 */
export function verifyAttachmentBytes(
  reference: PortableAttachmentReference,
  bytes: Uint8Array | null | undefined,
): AttachmentRejectionCode | null {
  const parsed = parsePortableAttachmentReference(reference);
  if (!parsed.ok) {
    return 'invalid-reference';
  }
  const expected = parsed.value;
  if (!(bytes instanceof Uint8Array)) {
    return 'missing-file';
  }
  if (bytes.byteLength !== expected.byteLength) {
    return 'content-mismatch';
  }
  const validation = validateAttachmentCandidate(
    {
      attachmentId: expected.attachmentId,
      filename: expected.filename,
      declaredMimeType: expected.mimeType,
      bytes,
      ...(expected.metadataRemoval === 'removed' ? { metadataRemovalPreference: true } : {}),
    },
    {
      metadataStripGuaranteed: expected.metadataRemoval === 'removed',
    },
  );
  if (!validation.ok) {
    return validation.error.code;
  }
  const actual = validation.value;
  if (
    actual.attachmentId !== expected.attachmentId ||
    actual.filename !== expected.filename ||
    actual.format !== expected.format ||
    actual.mimeType !== expected.mimeType ||
    actual.extension !== expected.extension ||
    actual.byteLength !== expected.byteLength ||
    actual.sha256.toLowerCase() !== expected.sha256.toLowerCase() ||
    actual.metadataRemoval !== expected.metadataRemoval ||
    !sameDimensions(actual.dimensions, expected.dimensions)
  ) {
    return 'content-mismatch';
  }
  return null;
}

function sameDimensions(
  left: AttachmentDimensions | undefined,
  right: AttachmentDimensions | undefined,
): boolean {
  if (left === undefined || right === undefined) {
    return left === right;
  }
  return left.width === right.width && left.height === right.height;
}

/** Type guard used by tests/helpers for parse results. */
export function isPortableAttachmentReference(
  value: unknown,
): value is PortableAttachmentReference {
  return parsePortableAttachmentReference(value).ok;
}
