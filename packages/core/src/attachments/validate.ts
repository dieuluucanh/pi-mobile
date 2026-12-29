/**
 * Untrusted attachment validation for PDF and JPEG (ADR 0009, plan step 19).
 *
 * Names, declared MIME types, extensions, bytes and metadata are untrusted:
 * every candidate is checked against the actual signature, bounded JPEG
 * header parsing (dimensions only), the approved count/size budgets, model
 * modality/context limits, encoded-request overhead and (when reported) free
 * space. No active content is executed and no unbounded decode is attempted.
 */
import { utf8ByteLength } from '../pi/text.js';
import { sha256Hex } from './hash.js';
import {
  ATTACHMENT_EXTENSIONS,
  ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
  ATTACHMENT_MAX_FILES,
  ATTACHMENT_MAX_FILE_BYTES,
  ATTACHMENT_MAX_JPEG_DIMENSION,
  ATTACHMENT_MAX_JPEG_PIXELS,
  ATTACHMENT_MAX_TOTAL_BYTES,
  type AttachmentBudgetInput,
  type AttachmentCandidate,
  type AttachmentDimensions,
  type AttachmentExtension,
  type AttachmentFormat,
  type AttachmentMimeType,
  type AttachmentRejection,
  type AttachmentRejectionCode,
  type AttachmentSelectionTotals,
  type AttachmentSelectionValidation,
  type AttachmentState,
  type MetadataRemovalDisposition,
  type ValidatedAttachmentDescriptor,
} from './types.js';

const ATTACHMENT_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const SAFE_FILENAME_MAX_LENGTH = 120;
const MAX_JPEG_SEGMENTS = 1024;
const PDF_EOF_SCAN = 2048;

/** Existing attachment summary that counts toward the next message budget. */
export interface AttachmentSelectionExisting {
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly byteLength: number;
  readonly dimensions?: AttachmentDimensions;
  readonly state?: AttachmentState;
}

export interface AttachmentValidationOptions extends AttachmentBudgetInput {
  readonly platform?: 'web' | 'native';
  /**
   * True only when the platform explicitly guarantees metadata is stripped
   * before the app sees the bytes. Web and the reviewed native picker do not
   * make that claim, so the default is honest "not removed".
   */
  readonly metadataStripGuaranteed?: boolean;
}

export interface AttachmentSelectionInput extends AttachmentValidationOptions {
  readonly existing?: readonly AttachmentSelectionExisting[];
  readonly candidates: readonly AttachmentCandidate[];
}

export type AttachmentValidationResult =
  | { readonly ok: true; readonly value: ValidatedAttachmentDescriptor }
  | { readonly ok: false; readonly error: AttachmentRejection };

function validAttachmentId(value: string): boolean {
  return ATTACHMENT_ID_PATTERN.test(value);
}

function stripControlCharacters(value: string): string {
  let result = '';
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0x20 && code !== 0x7f) {
      result += value[index]!;
    }
  }
  return result;
}

/** Safe display filename: no path, no control characters and a bounded length. */
export function sanitizeAttachmentFilename(raw: string): string {
  const withoutPath = raw.split(/[\\/]/).at(-1) ?? '';
  let clean = stripControlCharacters(withoutPath).replace(/\s+/g, ' ').trim();
  clean = clean.replace(/^\.+/, '').replace(/[. ]+$/g, '');
  if (clean.length === 0) {
    return '';
  }
  if (clean.length > SAFE_FILENAME_MAX_LENGTH) {
    const dot = clean.lastIndexOf('.');
    const extension = dot > 0 && clean.length - dot <= 12 ? clean.slice(dot) : '';
    const base = extension === '' ? clean : clean.slice(0, dot);
    const keep = Math.max(1, SAFE_FILENAME_MAX_LENGTH - extension.length);
    clean = `${base.slice(0, keep)}${extension}`;
  }
  return clean;
}

function splitExtension(filename: string): { readonly base: string; readonly extension: string } {
  const lower = filename.toLowerCase();
  for (const extension of ['.jpeg', '.jpg', '.pdf']) {
    if (lower.endsWith(extension)) {
      return {
        base: filename.slice(0, filename.length - extension.length),
        extension,
      };
    }
  }
  const dot = lower.lastIndexOf('.');
  if (dot > 0) {
    return { base: filename.slice(0, dot), extension: lower.slice(dot) };
  }
  return { base: filename, extension: '' };
}

/** Append a safe `(2)` suffix so duplicate display names never collide. */
export function uniqueAttachmentFilename(base: string, used: ReadonlySet<string>): string {
  if (!used.has(base.toLowerCase())) {
    return base;
  }
  const parts = splitExtension(base);
  for (let counter = 2; counter < 10_000; counter += 1) {
    const candidate = `${parts.base} (${String(counter)})${parts.extension}`;
    if (!used.has(candidate.toLowerCase())) {
      return candidate;
    }
  }
  return `${parts.base} (copy)${parts.extension}`;
}

/** Metadata-removal honesty: offer removal only on an explicit platform guarantee. */
export function metadataRemovalDisposition(input: {
  readonly platform?: 'web' | 'native';
  readonly stripGuaranteed?: boolean;
  readonly preference?: boolean;
}): MetadataRemovalDisposition {
  if (input.stripGuaranteed === true) {
    const removed = input.preference === true;
    return Object.freeze({
      optionAvailable: true,
      removed: removed ? 'removed' : 'not-removed',
      messageKey: removed ? 'attachments.metadataRemoved' : 'attachments.metadataOption',
    });
  }
  return Object.freeze({
    optionAvailable: false,
    removed: 'not-removed',
    messageKey: 'attachments.metadataNotRemoved',
  });
}

function normalizeDeclaredMime(raw: string): string {
  return raw.split(';')[0]!.trim().toLowerCase();
}

function asciiAt(bytes: Uint8Array, start: number, text: string): boolean {
  if (start < 0 || start + text.length > bytes.length) {
    return false;
  }
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[start + index] !== text.charCodeAt(index)) {
      return false;
    }
  }
  return true;
}

/** Bounded PDF signature check: header version plus trailing %%EOF marker. */
function isValidPdf(bytes: Uint8Array): boolean {
  if (bytes.length < 8 || !asciiAt(bytes, 0, '%PDF-')) {
    return false;
  }
  const major = bytes[5]!;
  const dot = bytes[6]!;
  const minor = bytes[7]!;
  if (dot !== 0x2e || major < 0x31 || major > 0x32 || minor < 0x30 || minor > 0x39) {
    return false;
  }
  const from = Math.max(0, bytes.length - PDF_EOF_SCAN);
  for (let index = bytes.length - 5; index >= from; index -= 1) {
    if (asciiAt(bytes, index, '%%EOF')) {
      return true;
    }
  }
  return false;
}

interface JpegHeaderResult {
  readonly ok: boolean;
  readonly dimensions?: AttachmentDimensions;
  readonly code?: AttachmentRejectionCode;
}

/** Parse JPEG markers only, bounded to the header before scan data. */
function inspectJpegHeader(bytes: Uint8Array): JpegHeaderResult {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8 || bytes[2] !== 0xff) {
    return { ok: false, code: 'signature-mismatch' };
  }
  let offset = 2;
  let segments = 0;
  while (offset < bytes.length && segments < MAX_JPEG_SEGMENTS) {
    segments += 1;
    if (bytes[offset] !== 0xff) {
      return { ok: false, code: 'signature-mismatch' };
    }
    while (offset < bytes.length && bytes[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= bytes.length) {
      break;
    }
    const marker = bytes[offset]!;
    offset += 1;
    if (marker === 0xd9) {
      break;
    }
    if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      continue;
    }
    if (offset + 2 > bytes.length) {
      return { ok: false, code: 'signature-mismatch' };
    }
    const length = (bytes[offset]! << 8) | bytes[offset + 1]!;
    if (length < 2 || offset + length > bytes.length) {
      return { ok: false, code: 'signature-mismatch' };
    }
    const isSof =
      (marker >= 0xc0 && marker <= 0xc3) ||
      (marker >= 0xc5 && marker <= 0xc7) ||
      (marker >= 0xc9 && marker <= 0xcb) ||
      (marker >= 0xcd && marker <= 0xcf);
    if (isSof) {
      if (length < 7) {
        return { ok: false, code: 'dimensions-invalid' };
      }
      const height = (bytes[offset + 3]! << 8) | bytes[offset + 4]!;
      const width = (bytes[offset + 5]! << 8) | bytes[offset + 6]!;
      if (width <= 0 || height <= 0) {
        return { ok: false, code: 'dimensions-invalid' };
      }
      if (
        width > ATTACHMENT_MAX_JPEG_DIMENSION ||
        height > ATTACHMENT_MAX_JPEG_DIMENSION ||
        width * height > ATTACHMENT_MAX_JPEG_PIXELS
      ) {
        return { ok: false, code: 'dimensions-too-large' };
      }
      return { ok: true, dimensions: { width, height } };
    }
    if (marker === 0xda) {
      break;
    }
    offset += length;
  }
  return { ok: false, code: 'signature-mismatch' };
}

function fail(
  candidate: AttachmentCandidate,
  code: AttachmentRejectionCode,
): AttachmentValidationResult {
  return {
    ok: false,
    error: {
      attachmentId: candidate.attachmentId,
      filename: sanitizeAttachmentFilename(candidate.filename),
      code,
    },
  };
}

/**
 * Validate one attachment candidate.
 *
 * The returned descriptor never contains a raw path, an active preview or an
 * unverified type: filename, format, MIME, extension and dimensions all agree
 * with the parsed bytes.
 */
export function validateAttachmentCandidate(
  candidate: AttachmentCandidate,
  options: AttachmentValidationOptions = {},
): AttachmentValidationResult {
  if (!validAttachmentId(candidate.attachmentId)) {
    return fail(candidate, 'invalid-id');
  }
  const filename = sanitizeAttachmentFilename(candidate.filename);
  if (filename.length === 0) {
    return fail(candidate, 'invalid-name');
  }
  const maxFileBytes = Math.min(
    ATTACHMENT_MAX_FILE_BYTES,
    options.maxFileBytes ?? ATTACHMENT_MAX_FILE_BYTES,
  );
  if (candidate.sizeHint !== undefined && candidate.sizeHint > maxFileBytes) {
    return fail(candidate, 'file-too-large');
  }
  if (candidate.bytes === null) {
    return fail(candidate, candidate.readError === 'missing' ? 'missing-file' : 'read-failed');
  }
  const bytes = candidate.bytes;
  if (bytes.length === 0) {
    return fail(candidate, 'empty-file');
  }
  if (bytes.length > maxFileBytes) {
    return fail(candidate, 'file-too-large');
  }

  const lower = filename.toLowerCase();
  const supportedExtension = ATTACHMENT_EXTENSIONS.pdf
    .concat(ATTACHMENT_EXTENSIONS.jpeg)
    .some((extension) => lower.endsWith(extension));
  const declaredMime = normalizeDeclaredMime(candidate.declaredMimeType);
  const supportedConcreteMime = declaredMime === 'application/pdf' || declaredMime === 'image/jpeg';
  const unknownMime = declaredMime.length === 0 || declaredMime === 'application/octet-stream';
  if (!supportedExtension || (!supportedConcreteMime && !unknownMime)) {
    return fail(candidate, 'unsupported-format');
  }

  const parts = splitExtension(filename);
  const extension = parts.extension as AttachmentExtension;
  const extensionFormat: AttachmentFormat = extension === '.pdf' ? 'pdf' : 'jpeg';

  let actualFormat: AttachmentFormat | null = null;
  let dimensions: AttachmentDimensions | undefined;
  if (isValidPdf(bytes)) {
    actualFormat = 'pdf';
  } else {
    const jpeg = inspectJpegHeader(bytes);
    if (jpeg.ok && jpeg.dimensions !== undefined) {
      actualFormat = 'jpeg';
      dimensions = jpeg.dimensions;
    } else if (jpeg.code === 'dimensions-too-large' || jpeg.code === 'dimensions-invalid') {
      return fail(candidate, jpeg.code);
    }
  }
  if (actualFormat === null) {
    return fail(candidate, 'signature-mismatch');
  }
  if (actualFormat !== extensionFormat) {
    return fail(candidate, 'signature-mismatch');
  }
  if (supportedConcreteMime) {
    const declaredFormat: AttachmentFormat = declaredMime === 'application/pdf' ? 'pdf' : 'jpeg';
    if (declaredFormat !== actualFormat) {
      return fail(candidate, 'mime-mismatch');
    }
  }

  const discovery = metadataRemovalDisposition({
    ...(options.platform === undefined ? {} : { platform: options.platform }),
    ...(options.metadataStripGuaranteed === undefined
      ? {}
      : { stripGuaranteed: options.metadataStripGuaranteed }),
    ...(candidate.metadataRemovalPreference === undefined
      ? {}
      : { preference: candidate.metadataRemovalPreference }),
  });
  const mimeType: AttachmentMimeType = actualFormat === 'pdf' ? 'application/pdf' : 'image/jpeg';
  const descriptor: ValidatedAttachmentDescriptor = {
    attachmentId: candidate.attachmentId,
    filename,
    format: actualFormat,
    mimeType,
    extension,
    byteLength: bytes.length,
    sha256: sha256Hex(bytes),
    ...(dimensions === undefined ? {} : { dimensions }),
    metadataRemoval: discovery.removed,
  };
  return { ok: true, value: descriptor };
}

/** App-estimate token cost; not a provider claim (used only for pre-send budgets). */
export function estimateAttachmentTokens(input: {
  readonly format: AttachmentFormat;
  readonly byteLength: number;
  readonly dimensions?: AttachmentDimensions;
}): number {
  if (input.format === 'jpeg') {
    const width = input.dimensions?.width ?? 1024;
    const height = input.dimensions?.height ?? 1024;
    return Math.ceil(width / 750) * Math.ceil(height / 750) * 170 + 85;
  }
  return Math.max(256, Math.ceil(input.byteLength / 1024) + 256);
}

function base64EncodedBytes(byteLength: number): number {
  return Math.ceil(byteLength / 3) * 4;
}

function encodedEntryBytes(input: {
  readonly filename: string;
  readonly byteLength: number;
}): number {
  // Conservative JSON envelope for one typed part plus base64 bytes.
  return base64EncodedBytes(input.byteLength) + 160 + utf8ByteLength(input.filename);
}

/**
 * Validate a batch of candidates against existing draft attachments and all
 * applicable budgets. Rejected candidates leave accepted/existing entries
 * untouched so the draft and already-chosen files stay intact.
 */
export function validateAttachmentSelection(
  input: AttachmentSelectionInput,
): AttachmentSelectionValidation {
  const maxFiles = Math.max(
    0,
    Math.min(ATTACHMENT_MAX_FILES, input.maxFiles ?? ATTACHMENT_MAX_FILES),
  );
  const maxTotal = Math.min(
    ATTACHMENT_MAX_TOTAL_BYTES,
    input.maxTotalBytes ?? ATTACHMENT_MAX_TOTAL_BYTES,
  );
  const maxEncoded = Math.min(
    ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
    input.maxEncodedRequestBytes ?? ATTACHMENT_MAX_ENCODED_REQUEST_BYTES,
  );
  const existing = input.existing ?? [];
  const usedNames = new Set(existing.map((entry) => entry.filename.toLowerCase()));
  const accepted: ValidatedAttachmentDescriptor[] = [];
  const rejected: AttachmentRejection[] = [];

  let fileCount = existing.length;
  let totalBytes = existing.reduce((sum, entry) => sum + entry.byteLength, 0);
  let encodedBytes =
    (input.textBytes ?? 0) + existing.reduce((sum, entry) => sum + encodedEntryBytes(entry), 0);
  let estimatedTokens =
    Math.ceil((input.textBytes ?? 0) / 4) +
    existing.reduce((sum, entry) => sum + estimateAttachmentTokens(entry), 0);
  let storedBytes = totalBytes + existing.length * 16;

  const contextAvailable =
    input.contextWindow !== undefined && input.maxOutputTokens !== undefined
      ? input.contextWindow - input.maxOutputTokens
      : null;
  const freeBytes = input.freeBytes;
  const spaceVerified = typeof freeBytes === 'number' && Number.isFinite(freeBytes);

  for (const candidate of input.candidates) {
    const reject = (code: AttachmentRejectionCode): void => {
      rejected.push({
        attachmentId: candidate.attachmentId,
        filename: sanitizeAttachmentFilename(candidate.filename),
        code,
      });
    };

    if (!validAttachmentId(candidate.attachmentId)) {
      reject('invalid-id');
      continue;
    }
    if (fileCount >= maxFiles) {
      reject('too-many-files');
      continue;
    }
    const perFile = Math.min(
      ATTACHMENT_MAX_FILE_BYTES,
      input.maxFileBytes ?? ATTACHMENT_MAX_FILE_BYTES,
    );
    if (candidate.sizeHint !== undefined && candidate.sizeHint > perFile) {
      reject('file-too-large');
      continue;
    }
    if (candidate.bytes !== null && candidate.bytes.length > perFile) {
      reject('file-too-large');
      continue;
    }
    const single = validateAttachmentCandidate(candidate, input);
    if (!single.ok) {
      rejected.push(single.error);
      continue;
    }
    const descriptor: ValidatedAttachmentDescriptor = {
      ...single.value,
      filename: uniqueAttachmentFilename(single.value.filename, usedNames),
    };
    if (input.modelInput !== undefined) {
      const needed = descriptor.format === 'pdf' ? 'file' : 'image';
      if (!input.modelInput.includes(needed)) {
        reject('model-unsupported');
        continue;
      }
    }
    if (totalBytes + descriptor.byteLength > maxTotal) {
      reject('total-too-large');
      continue;
    }
    const nextEncoded = encodedBytes + encodedEntryBytes(descriptor);
    if (nextEncoded > maxEncoded) {
      reject('encoded-request-too-large');
      continue;
    }
    const nextTokens = estimatedTokens + estimateAttachmentTokens(descriptor);
    if (contextAvailable !== null && nextTokens > contextAvailable) {
      reject('context-budget-exceeded');
      continue;
    }
    const nextStored = storedBytes + descriptor.byteLength + 16;
    if (spaceVerified && nextStored > (freeBytes as number)) {
      reject('insufficient-space');
      continue;
    }

    accepted.push(descriptor);
    usedNames.add(descriptor.filename.toLowerCase());
    fileCount += 1;
    totalBytes += descriptor.byteLength;
    encodedBytes = nextEncoded;
    estimatedTokens = nextTokens;
    storedBytes = nextStored;
  }

  const totals: AttachmentSelectionTotals = {
    fileCount,
    totalBytes,
    encodedBytes,
    estimatedTokens,
  };
  return { accepted, rejected, totals, spaceVerified };
}
