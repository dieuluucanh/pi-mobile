/**
 * Versioned portable attachment manifest/reference documents (ADR 0009 item 6,
 * plan step 19).
 *
 * The manifest is metadata only: large encrypted bytes live outside JSONL and
 * outside the manifest. A newer version is refused closed, unknown keys are
 * refused, duplicate attachment ids are refused, and missing blobs surface as
 * `missing` rather than corrupting the whole manifest.
 */
import { isSha256Hex } from './hash.js';
import {
  ATTACHMENT_BLOB_VARIANTS,
  ATTACHMENT_EXTENSIONS,
  ATTACHMENT_MANIFEST_VERSION,
  ATTACHMENT_MIME_TYPES,
  ATTACHMENT_STATES,
  type AttachmentBlobVariant,
  type AttachmentDimensions,
  type AttachmentExtension,
  type AttachmentManifest,
  type AttachmentMetadata,
  type AttachmentMimeType,
  type AttachmentReference,
  type AttachmentState,
  type PortableAttachmentReference,
  type ValidatedAttachmentDescriptor,
} from './types.js';

const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const MAX_MANIFEST_ENTRIES = 512;

export type AttachmentManifestParseResult =
  | { readonly ok: true; readonly value: AttachmentManifest }
  | { readonly ok: false; readonly code: 'invalid-manifest' | 'unsupported-version' };
export type AttachmentMetadataParseResult =
  | { readonly ok: true; readonly value: AttachmentMetadata }
  | { readonly ok: false; readonly code: 'invalid-metadata' | 'unsupported-version' };
export type PortableAttachmentReferenceParseResult =
  | { readonly ok: true; readonly value: PortableAttachmentReference }
  | { readonly ok: false; readonly code: 'invalid-reference' | 'unsupported-version' };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(value).every((key) => allowed.includes(key));
}

function parseVersion(value: unknown): 'ok' | 'newer' | 'invalid' {
  if (value === ATTACHMENT_MANIFEST_VERSION) {
    return 'ok';
  }
  if (typeof value === 'number' && Number.isInteger(value) && value > ATTACHMENT_MANIFEST_VERSION) {
    return 'newer';
  }
  return 'invalid';
}

function parseDimensions(value: unknown): AttachmentDimensions | null {
  if (!isRecord(value) || !hasOnlyKeys(value, ['width', 'height'])) {
    return null;
  }
  const { width, height } = value;
  if (
    typeof width !== 'number' ||
    typeof height !== 'number' ||
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width <= 0 ||
    height <= 0
  ) {
    return null;
  }
  return { width, height };
}

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function parseState(value: unknown): AttachmentState | null {
  return typeof value === 'string' && (ATTACHMENT_STATES as readonly string[]).includes(value)
    ? (value as AttachmentState)
    : null;
}

function parseDescriptorFields(
  record: Record<string, unknown>,
): Omit<
  ValidatedAttachmentDescriptor,
  'attachmentId' | 'createdAt' | 'state' | 'sentAt' | 'hasThumbnail'
> | null {
  const filename = record['filename'];
  const format = record['format'];
  const mimeType = record['mimeType'];
  const extension = record['extension'];
  const byteLength = record['byteLength'];
  const sha256 = record['sha256'];
  const metadataRemoval = record['metadataRemoval'];
  if (typeof filename !== 'string' || filename.length === 0 || filename.length > 120) {
    return null;
  }
  if (filename.includes('/') || filename.includes('\\') || hasControlCharacter(filename)) {
    return null;
  }
  if (format !== 'pdf' && format !== 'jpeg') {
    return null;
  }
  if (
    typeof mimeType !== 'string' ||
    !(ATTACHMENT_MIME_TYPES as readonly string[]).includes(mimeType)
  ) {
    return null;
  }
  if (typeof extension !== 'string' || !ATTACHMENT_EXTENSIONS[format].includes(extension)) {
    return null;
  }
  if (mimeType !== (format === 'pdf' ? 'application/pdf' : 'image/jpeg')) {
    return null;
  }
  if (typeof byteLength !== 'number' || !Number.isSafeInteger(byteLength) || byteLength <= 0) {
    return null;
  }
  if (typeof sha256 !== 'string' || !isSha256Hex(sha256)) {
    return null;
  }
  if (metadataRemoval !== 'removed' && metadataRemoval !== 'not-removed') {
    return null;
  }
  const dimensionsRaw = record['dimensions'];
  let dimensions: AttachmentDimensions | undefined;
  if (dimensionsRaw !== undefined) {
    const parsed = parseDimensions(dimensionsRaw);
    if (parsed === null) {
      return null;
    }
    dimensions = parsed;
  }
  return {
    filename,
    format,
    mimeType: mimeType as AttachmentMimeType,
    extension: extension as AttachmentExtension,
    byteLength,
    sha256,
    metadataRemoval,
    ...(dimensions === undefined ? {} : { dimensions }),
  };
}

/** Build the versioned metadata-only reference stored in Pi JSONL. */
export function portableAttachmentReferenceFromDescriptor(
  descriptor: ValidatedAttachmentDescriptor,
): PortableAttachmentReference {
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    attachmentId: descriptor.attachmentId,
    filename: descriptor.filename,
    format: descriptor.format,
    mimeType: descriptor.mimeType,
    extension: descriptor.extension,
    byteLength: descriptor.byteLength,
    sha256: descriptor.sha256,
    ...(descriptor.dimensions === undefined ? {} : { dimensions: descriptor.dimensions }),
    metadataRemoval: descriptor.metadataRemoval,
  });
}

/** Parse and close-validate one portable JSONL attachment reference. */
export function parsePortableAttachmentReference(
  input: unknown,
): PortableAttachmentReferenceParseResult {
  if (!isRecord(input)) {
    return { ok: false, code: 'invalid-reference' };
  }
  const version = parseVersion(input['version']);
  if (version === 'newer') {
    return { ok: false, code: 'unsupported-version' };
  }
  if (version !== 'ok') {
    return { ok: false, code: 'invalid-reference' };
  }
  const allowed = [
    'version',
    'attachmentId',
    'filename',
    'format',
    'mimeType',
    'extension',
    'byteLength',
    'sha256',
    'dimensions',
    'metadataRemoval',
  ];
  if (!hasOnlyKeys(input, allowed)) {
    return { ok: false, code: 'invalid-reference' };
  }
  const attachmentId = input['attachmentId'];
  if (typeof attachmentId !== 'string' || !ID_PATTERN.test(attachmentId)) {
    return { ok: false, code: 'invalid-reference' };
  }
  const descriptor = parseDescriptorFields(input);
  if (descriptor === null) {
    return { ok: false, code: 'invalid-reference' };
  }
  return {
    ok: true,
    value: Object.freeze({
      version: ATTACHMENT_MANIFEST_VERSION,
      attachmentId,
      ...descriptor,
    }),
  };
}

/** Build a portable reference bound to workspace/session/attachment ids. */
export function attachmentReferenceFromMetadata(
  workspaceId: string,
  sessionId: string,
  metadata: AttachmentMetadata,
): AttachmentReference {
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    workspaceId,
    sessionId,
    attachmentId: metadata.attachmentId,
    filename: metadata.filename,
    format: metadata.format,
    mimeType: metadata.mimeType,
    extension: metadata.extension,
    byteLength: metadata.byteLength,
    sha256: metadata.sha256,
    ...(metadata.dimensions === undefined ? {} : { dimensions: metadata.dimensions }),
    metadataRemoval: metadata.metadataRemoval,
    state: metadata.state,
    hasThumbnail: metadata.hasThumbnail,
  });
}

/** Build metadata from a validated descriptor plus explicit identity/timing. */
export function attachmentMetadataFromDescriptor(input: {
  readonly descriptor: ValidatedAttachmentDescriptor;
  readonly state: AttachmentState;
  readonly createdAt: string;
  readonly sentAt?: string;
  readonly hasThumbnail: boolean;
}): AttachmentMetadata {
  const { descriptor } = input;
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    attachmentId: descriptor.attachmentId,
    filename: descriptor.filename,
    format: descriptor.format,
    mimeType: descriptor.mimeType,
    extension: descriptor.extension,
    byteLength: descriptor.byteLength,
    sha256: descriptor.sha256,
    ...(descriptor.dimensions === undefined ? {} : { dimensions: descriptor.dimensions }),
    metadataRemoval: descriptor.metadataRemoval,
    state: input.state,
    createdAt: input.createdAt,
    ...(input.sentAt === undefined ? {} : { sentAt: input.sentAt }),
    hasThumbnail: input.hasThumbnail,
  });
}

export function emptyAttachmentManifest(
  workspaceId: string,
  sessionId: string,
): AttachmentManifest {
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    workspaceId,
    sessionId,
    entries: Object.freeze([]),
  });
}

export function upsertManifestReference(
  manifest: AttachmentManifest,
  reference: AttachmentReference,
): AttachmentManifest {
  const existing = manifest.entries.findIndex(
    (entry) => entry.attachmentId === reference.attachmentId,
  );
  const entries =
    existing === -1
      ? [...manifest.entries, reference]
      : manifest.entries.map((entry, index) => (index === existing ? reference : entry));
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    workspaceId: manifest.workspaceId,
    sessionId: manifest.sessionId,
    entries: Object.freeze(entries),
  });
}

export function removeManifestReference(
  manifest: AttachmentManifest,
  attachmentId: string,
): AttachmentManifest {
  return Object.freeze({
    version: ATTACHMENT_MANIFEST_VERSION,
    workspaceId: manifest.workspaceId,
    sessionId: manifest.sessionId,
    entries: Object.freeze(manifest.entries.filter((entry) => entry.attachmentId !== attachmentId)),
  });
}

function parseReference(
  value: unknown,
  workspaceId: string,
  sessionId: string,
): AttachmentReference | null {
  if (!isRecord(value)) {
    return null;
  }
  const allowed = [
    'version',
    'workspaceId',
    'sessionId',
    'attachmentId',
    'filename',
    'format',
    'mimeType',
    'extension',
    'byteLength',
    'sha256',
    'dimensions',
    'metadataRemoval',
    'state',
    'hasThumbnail',
  ];
  if (!hasOnlyKeys(value, allowed)) {
    return null;
  }
  if (parseVersion(value['version']) !== 'ok') {
    return null;
  }
  if (value['workspaceId'] !== workspaceId || value['sessionId'] !== sessionId) {
    return null;
  }
  const attachmentId = value['attachmentId'];
  if (typeof attachmentId !== 'string' || !ID_PATTERN.test(attachmentId)) {
    return null;
  }
  const descriptor = parseDescriptorFields(value);
  if (descriptor === null) {
    return null;
  }
  const state = parseState(value['state']);
  if (state === null || typeof value['hasThumbnail'] !== 'boolean') {
    return null;
  }
  return {
    version: ATTACHMENT_MANIFEST_VERSION,
    workspaceId,
    sessionId,
    attachmentId,
    ...descriptor,
    state,
    hasThumbnail: value['hasThumbnail'],
  };
}

/** Parse and close-validate a versioned portable attachment manifest. */
export function parseAttachmentManifest(input: unknown): AttachmentManifestParseResult {
  if (!isRecord(input)) {
    return { ok: false, code: 'invalid-manifest' };
  }
  const version = parseVersion(input['version']);
  if (version === 'newer') {
    return { ok: false, code: 'unsupported-version' };
  }
  if (version !== 'ok') {
    return { ok: false, code: 'invalid-manifest' };
  }
  const allowed = ['version', 'workspaceId', 'sessionId', 'entries'];
  if (!hasOnlyKeys(input, allowed)) {
    return { ok: false, code: 'invalid-manifest' };
  }
  const workspaceId = input['workspaceId'];
  const sessionId = input['sessionId'];
  if (
    typeof workspaceId !== 'string' ||
    !ID_PATTERN.test(workspaceId) ||
    typeof sessionId !== 'string' ||
    !ID_PATTERN.test(sessionId)
  ) {
    return { ok: false, code: 'invalid-manifest' };
  }
  const rawEntries = input['entries'];
  if (!Array.isArray(rawEntries) || rawEntries.length > MAX_MANIFEST_ENTRIES) {
    return { ok: false, code: 'invalid-manifest' };
  }
  const entries: AttachmentReference[] = [];
  const seen = new Set<string>();
  for (const rawEntry of rawEntries) {
    const reference = parseReference(rawEntry, workspaceId, sessionId);
    if (reference === null || seen.has(reference.attachmentId)) {
      return { ok: false, code: 'invalid-manifest' };
    }
    seen.add(reference.attachmentId);
    entries.push(Object.freeze(reference));
  }
  return {
    ok: true,
    value: Object.freeze({
      version: ATTACHMENT_MANIFEST_VERSION,
      workspaceId,
      sessionId,
      entries: Object.freeze(entries),
    }),
  };
}

/** Parse and close-validate one encrypted attachment metadata document. */
export function parseAttachmentMetadata(input: unknown): AttachmentMetadataParseResult {
  if (!isRecord(input)) {
    return { ok: false, code: 'invalid-metadata' };
  }
  const version = parseVersion(input['version']);
  if (version === 'newer') {
    return { ok: false, code: 'unsupported-version' };
  }
  if (version !== 'ok') {
    return { ok: false, code: 'invalid-metadata' };
  }
  const allowed = [
    'version',
    'attachmentId',
    'filename',
    'format',
    'mimeType',
    'extension',
    'byteLength',
    'sha256',
    'dimensions',
    'metadataRemoval',
    'state',
    'createdAt',
    'sentAt',
    'hasThumbnail',
  ];
  if (!hasOnlyKeys(input, allowed)) {
    return { ok: false, code: 'invalid-metadata' };
  }
  const attachmentId = input['attachmentId'];
  if (typeof attachmentId !== 'string' || !ID_PATTERN.test(attachmentId)) {
    return { ok: false, code: 'invalid-metadata' };
  }
  const descriptor = parseDescriptorFields(input);
  if (descriptor === null) {
    return { ok: false, code: 'invalid-metadata' };
  }
  const state = parseState(input['state']);
  const createdAt = input['createdAt'];
  const sentAt = input['sentAt'];
  if (
    state === null ||
    typeof createdAt !== 'string' ||
    Number.isNaN(Date.parse(createdAt)) ||
    (sentAt !== undefined && (typeof sentAt !== 'string' || Number.isNaN(Date.parse(sentAt)))) ||
    typeof input['hasThumbnail'] !== 'boolean'
  ) {
    return { ok: false, code: 'invalid-metadata' };
  }
  return {
    ok: true,
    value: Object.freeze({
      version: ATTACHMENT_MANIFEST_VERSION,
      attachmentId,
      ...descriptor,
      state,
      createdAt,
      ...(sentAt === undefined ? {} : { sentAt }),
      hasThumbnail: input['hasThumbnail'],
    }),
  };
}

export interface AttachmentAvailability {
  readonly attachmentId: string;
  readonly state: AttachmentState;
  readonly availability: 'present' | 'missing' | 'removed';
}

/**
 * Missing-file behavior for one manifest reference.
 *
 * A removed entry and a missing blob are distinct honest states; an
 * over-budget historical entry stays readable with its state and can only be
 * removed by explicit user action (never auto-deleted).
 */
export function resolveAttachmentAvailability(
  manifest: AttachmentManifest,
  presentBlobs: ReadonlySet<string>,
): readonly AttachmentAvailability[] {
  return manifest.entries.map((entry) => {
    const availability: AttachmentAvailability['availability'] =
      entry.state === 'removed'
        ? 'removed'
        : presentBlobs.has(`${entry.attachmentId}:original`)
          ? 'present'
          : 'missing';
    return Object.freeze({
      attachmentId: entry.attachmentId,
      state: entry.state,
      availability,
    });
  });
}

/** True for a legal variant token. */
export function isAttachmentBlobVariant(value: string): value is AttachmentBlobVariant {
  return (ATTACHMENT_BLOB_VARIANTS as readonly string[]).includes(value);
}
