/**
 * Attachment descriptors, budgets and lifecycle vocabulary (ADR 0009,
 * family-chat plan step 19).
 *
 * This module is portable and I/O-free. It fixes the approved starting
 * budgets and the closed state machine every shell and storage adapter uses.
 * Names, declared MIME types, bytes and embedded metadata are all treated as
 * untrusted input by the validator; only a validated descriptor may be shown
 * or persisted.
 */

/** Version of the portable attachment manifest / metadata documents. */
export const ATTACHMENT_MANIFEST_VERSION = 1 as const;

/** Approved per-message attachment count budget (ADR 0009 decision 2). */
export const ATTACHMENT_MAX_FILES = 5 as const;

/** Approved per-file decoded-bytes budget: 10 MiB. */
export const ATTACHMENT_MAX_FILE_BYTES: number = 10 * 1024 * 1024;

/** Approved per-message aggregate decoded-bytes budget: 25 MiB. */
export const ATTACHMENT_MAX_TOTAL_BYTES: number = 25 * 1024 * 1024;

/**
 * Conservative application encoded-request ceiling before any network I/O.
 *
 * The strictest applicable limit wins: this ceiling is combined with any
 * smaller caller/model/protocol ceiling. The base64 expansion of the 25 MiB
 * aggregate is roughly 33.34 MiB, so the reference ceiling leaves bounded
 * room for metadata and conversation text while still refusing unbounded
 * requests.
 */
export const ATTACHMENT_MAX_ENCODED_REQUEST_BYTES: number = 36 * 1024 * 1024;

/** Conservative side and pixel bounds used before any bounded JPEG preview. */
export const ATTACHMENT_MAX_JPEG_DIMENSION = 16_384 as const;
export const ATTACHMENT_MAX_JPEG_PIXELS = 40_000_000 as const;

/** Formats enabled in this step: PDF documents and JPEG images only. */
export const ATTACHMENT_FORMATS = ['pdf', 'jpeg'] as const;
export type AttachmentFormat = (typeof ATTACHMENT_FORMATS)[number];

export const ATTACHMENT_MIME_TYPES = ['application/pdf', 'image/jpeg'] as const;
export type AttachmentMimeType = (typeof ATTACHMENT_MIME_TYPES)[number];

/** Legal extensions per supported format (lowercase, with leading dot). */
export const ATTACHMENT_EXTENSIONS: Readonly<Record<AttachmentFormat, readonly string[]>> =
  Object.freeze({
    pdf: Object.freeze(['.pdf']),
    jpeg: Object.freeze(['.jpg', '.jpeg']),
  });

export type AttachmentExtension = '.pdf' | '.jpg' | '.jpeg';

export type AttachmentPlatform = 'web' | 'native';

/** Lifecycle states in explicit order: draft → sent → historical. */
export const ATTACHMENT_STATES = [
  'selected',
  'validating',
  'ready',
  'rejected',
  'sent',
  'retained',
  'removed',
] as const;
export type AttachmentState = (typeof ATTACHMENT_STATES)[number];

export type AttachmentStateScope = 'draft' | 'sent' | 'historical';

/** Blob variants stored encrypted and bound to the attachment identity. */
export const ATTACHMENT_BLOB_VARIANTS = ['original', 'thumbnail'] as const;
export type AttachmentBlobVariant = (typeof ATTACHMENT_BLOB_VARIANTS)[number];

/** Honest metadata-removal state: only claimed when the platform guarantees it. */
export type AttachmentMetadataRemoval = 'removed' | 'not-removed';

export interface AttachmentDimensions {
  readonly width: number;
  readonly height: number;
}

/**
 * A validated attachment descriptor.
 *
 * It carries no filesystem path, no raw provider-preprocessed content and no
 * trust signal: every field is derived from the validated bytes or a safe
 * display name.
 */
export interface ValidatedAttachmentDescriptor {
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly mimeType: AttachmentMimeType;
  readonly extension: AttachmentExtension;
  readonly byteLength: number;
  readonly sha256: string;
  readonly dimensions?: AttachmentDimensions;
  readonly metadataRemoval: AttachmentMetadataRemoval;
}

/** Persisted per-attachment encrypted metadata document (closed, versioned). */
export interface AttachmentMetadata {
  readonly version: typeof ATTACHMENT_MANIFEST_VERSION;
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly mimeType: AttachmentMimeType;
  readonly extension: AttachmentExtension;
  readonly byteLength: number;
  readonly sha256: string;
  readonly dimensions?: AttachmentDimensions;
  readonly metadataRemoval: AttachmentMetadataRemoval;
  readonly state: AttachmentState;
  readonly createdAt: string;
  readonly sentAt?: string;
  readonly hasThumbnail: boolean;
}

/** One versioned portable reference inside a session attachment manifest. */
export interface AttachmentReference {
  readonly version: typeof ATTACHMENT_MANIFEST_VERSION;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly mimeType: AttachmentMimeType;
  readonly extension: AttachmentExtension;
  readonly byteLength: number;
  readonly sha256: string;
  readonly dimensions?: AttachmentDimensions;
  readonly metadataRemoval: AttachmentMetadataRemoval;
  readonly state: AttachmentState;
  readonly hasThumbnail: boolean;
}

/**
 * Versioned portable attachment reference carried inside Pi JSONL message
 * content (ADR 0009 Decision 6). It is metadata only: no blob bytes, no data
 * URL, no filesystem path and no secret. The workspace/session-bound manifest
 * remains the storage authority for the current lifecycle state.
 */
export interface PortableAttachmentReference {
  readonly version: typeof ATTACHMENT_MANIFEST_VERSION;
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly mimeType: AttachmentMimeType;
  readonly extension: AttachmentExtension;
  readonly byteLength: number;
  readonly sha256: string;
  readonly dimensions?: AttachmentDimensions;
  readonly metadataRemoval: AttachmentMetadataRemoval;
}

/**
 * Versioned portable attachment manifest for one session.
 *
 * Large bytes are never part of this document; JSONL never contains blob
 * bytes or raw paths. A newer `version` is refused closed by the parser.
 */
export interface AttachmentManifest {
  readonly version: typeof ATTACHMENT_MANIFEST_VERSION;
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly entries: readonly AttachmentReference[];
}

export type AttachmentRejectionCode =
  | 'empty-file'
  | 'file-too-large'
  | 'total-too-large'
  | 'too-many-files'
  | 'unsupported-format'
  | 'signature-mismatch'
  | 'mime-mismatch'
  | 'extension-mismatch'
  | 'dimensions-too-large'
  | 'dimensions-invalid'
  | 'encoded-request-too-large'
  | 'context-budget-exceeded'
  | 'insufficient-space'
  | 'model-unsupported'
  | 'read-failed'
  | 'missing-file'
  | 'invalid-id'
  | 'invalid-name'
  | 'invalid-reference'
  | 'protocol-unsupported'
  | 'content-mismatch';

export interface AttachmentRejection {
  readonly attachmentId: string;
  readonly filename: string;
  readonly code: AttachmentRejectionCode;
}

export interface AttachmentBudgetInput {
  /** Selected model input modalities; absent means the caller did not check. */
  readonly modelInput?: readonly string[];
  /** Model context window in tokens; combined with `maxOutputTokens`. */
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  /** UTF-8 bytes of the surrounding conversation/system text. */
  readonly textBytes?: number;
  /** Free storage bytes if the platform could report them. */
  readonly freeBytes?: number | null;
  /** Stricter caller/model/protocol encoded request ceiling. */
  readonly maxEncodedRequestBytes?: number;
  /** Stricter per-message overrides (never looser than ADR 0009). */
  readonly maxFiles?: number;
  readonly maxFileBytes?: number;
  readonly maxTotalBytes?: number;
}

export interface AttachmentCandidate {
  /** Opaque app-issued id; never derived from the filename. */
  readonly attachmentId: string;
  readonly filename: string;
  readonly declaredMimeType: string;
  /** Read bytes, or `null` for a missing/failed read. */
  readonly bytes: Uint8Array | null;
  /** Distinguishes missing permission from a failed read. */
  readonly readError?: 'failed' | 'missing';
  /** Optional declared size used to reject oversized input before reading. */
  readonly sizeHint?: number;
  readonly metadataRemovalPreference?: boolean;
}

export interface AttachmentSelectionTotals {
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly encodedBytes: number;
  readonly estimatedTokens: number;
}

export interface AttachmentSelectionValidation {
  readonly accepted: readonly ValidatedAttachmentDescriptor[];
  readonly rejected: readonly AttachmentRejection[];
  readonly totals: AttachmentSelectionTotals;
  readonly spaceVerified: boolean;
}

export interface MetadataRemovalDisposition {
  /** Only true when the platform explicitly guarantees stripping. */
  readonly optionAvailable: boolean;
  readonly removed: AttachmentMetadataRemoval;
  readonly messageKey:
    'attachments.metadataNotRemoved' | 'attachments.metadataRemoved' | 'attachments.metadataOption';
}
