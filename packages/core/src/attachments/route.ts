/**
 * Capability intersection and Send-time attachment budgeting (plan step 20).
 *
 * A file may be sent only when every required layer allows it:
 * - the format is one of the approved encoders (PDF or JPEG);
 * - the pinned protocol capability matrix affords that input modality;
 * - the selected model's declared/probed input capability includes it;
 * - the typed-part encoder supports the exact native shape;
 * - the attachment lifecycle state and verified bytes are ready; and
 * - count/size/encoded-request/context/free-space budgets fit.
 *
 * No conversion, downscale, OCR, extraction, public URL or provider upload is
 * ever performed here.
 */
import { CAPABILITY_MATRIX } from '../capability/matrix.js';
import type { ModelDocument, ProviderDocument } from '../contracts/index.js';
import { utf8ByteLength } from '../pi/text.js';
import { resolveModelCapabilities } from '../providers/capabilities.js';
import { parsePortableAttachmentReference } from './manifest.js';
import { attachmentKindForFormat, verifyAttachmentBytes } from './parts.js';
import type {
  AttachmentFormat,
  AttachmentRejection,
  AttachmentRejectionCode,
  PortableAttachmentReference,
} from './types.js';
import { estimateAttachmentTokens, validateAttachmentSelection } from './validate.js';

/** True only for the two formats this build has approved native encoders for. */
export function isEncodableAttachmentFormat(value: unknown): value is AttachmentFormat {
  return value === 'pdf' || value === 'jpeg';
}

/** The modalities this route can actually accept today (always includes text). */
export function availableAttachmentKinds(
  provider: ProviderDocument | null | undefined,
  model: ModelDocument,
): readonly ('image' | 'file')[] {
  const capabilities = resolveModelCapabilities(provider, model);
  const kinds: Array<'image' | 'file'> = [];
  if (capabilities.input.available.includes('image')) {
    kinds.push('image');
  }
  if (capabilities.input.available.includes('file')) {
    kinds.push('file');
  }
  return kinds;
}

/**
 * Why a reference format is refused on this route, or `null` when all layers
 * (format, protocol matrix, model capability and encoder kind) agree.
 */
export function attachmentRouteRejection(
  reference: Pick<PortableAttachmentReference, 'format'>,
  provider: ProviderDocument | null | undefined,
  model: ModelDocument,
): AttachmentRejectionCode | null {
  if (!isEncodableAttachmentFormat(reference.format)) {
    return 'unsupported-format';
  }
  const kind = attachmentKindForFormat(reference.format);
  const capabilities = resolveModelCapabilities(provider, model);
  const matrixCell = CAPABILITY_MATRIX[capabilities.protocol].modalities[kind];
  if (matrixCell.input.affordance !== 'supported') {
    return 'protocol-unsupported';
  }
  const declared = capabilities.input.declared;
  if (declared === null || !declared.includes(kind)) {
    return 'model-unsupported';
  }
  if (!capabilities.input.available.includes(kind)) {
    return 'model-unsupported';
  }
  return null;
}

export interface AttachmentDisclosure {
  readonly attachmentId: string;
  readonly filename: string;
  readonly format: AttachmentFormat;
  readonly mimeType: string;
  readonly byteLength: number;
  readonly sha256: string;
  readonly estimatedTokens: number;
  readonly estimatedEncodedBytes: number;
}

export interface AttachmentSendTotals {
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly encodedBytes: number;
  readonly estimatedTokens: number;
}

/** Bounded user-visible disclosure of what a send/resend would carry. */
export function attachmentDisclosureFor(
  reference: PortableAttachmentReference,
): AttachmentDisclosure {
  return Object.freeze({
    attachmentId: reference.attachmentId,
    filename: reference.filename,
    format: reference.format,
    mimeType: reference.mimeType,
    byteLength: reference.byteLength,
    sha256: reference.sha256,
    estimatedTokens: estimateAttachmentTokens({
      format: reference.format,
      byteLength: reference.byteLength,
      ...(reference.dimensions === undefined ? {} : { dimensions: reference.dimensions }),
    }),
    estimatedEncodedBytes:
      Math.ceil(reference.byteLength / 3) * 4 + 160 + utf8ByteLength(reference.filename),
  });
}

export function attachmentDisclosuresFor(
  references: readonly PortableAttachmentReference[],
): readonly AttachmentDisclosure[] {
  return references.map((reference) => attachmentDisclosureFor(reference));
}

export interface AttachmentResendDisclosure {
  readonly files: readonly AttachmentDisclosure[];
  readonly fileCount: number;
  readonly totalBytes: number;
  readonly encodedBytes: number;
  readonly estimatedTokens: number;
}

/** Bounded disclosure of the historical files a resend/send would carry. */
export function resendDisclosureFor(
  references: readonly PortableAttachmentReference[],
): AttachmentResendDisclosure {
  const files = attachmentDisclosuresFor(references);
  return Object.freeze({
    files,
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.byteLength, 0),
    encodedBytes: files.reduce((sum, file) => sum + file.estimatedEncodedBytes, 0),
    estimatedTokens: files.reduce((sum, file) => sum + file.estimatedTokens, 0),
  });
}

export type AttachmentSendValidationResult =
  | {
      readonly ok: true;
      readonly disclosures: readonly AttachmentDisclosure[];
      readonly totals: AttachmentSendTotals;
    }
  | {
      readonly ok: false;
      readonly rejection: AttachmentRejection;
    };

export interface ValidateSendAttachmentsInput {
  readonly references: readonly PortableAttachmentReference[];
  readonly bytesById: ReadonlyMap<string, Uint8Array>;
  readonly provider: ProviderDocument | null | undefined;
  readonly model: ModelDocument;
  /** UTF-8 bytes of surrounding conversation/system/draft text. */
  readonly textBytes: number;
  readonly freeBytes?: number | null;
  readonly maxEncodedRequestBytes?: number;
}

/**
 * Verify bytes, route capability, lifecycle-ready references and every budget
 * before any provider request is prepared. Returns the fixed rejection on the
 * first failing file; no partial set is ever sent.
 */
export function validateSendAttachmentSet(
  input: ValidateSendAttachmentsInput,
): AttachmentSendValidationResult {
  const references: PortableAttachmentReference[] = [];
  const candidates: Array<{
    attachmentId: string;
    filename: string;
    declaredMimeType: string;
    bytes: Uint8Array | null;
    readError?: 'missing';
  }> = [];
  for (const rawReference of input.references) {
    const parsed = parsePortableAttachmentReference(rawReference);
    if (!parsed.ok) {
      return {
        ok: false,
        rejection: {
          attachmentId: 'unknown',
          filename: 'attachment',
          code: 'invalid-reference',
        },
      };
    }
    const reference = parsed.value;
    const route = attachmentRouteRejection(reference, input.provider, input.model);
    if (route !== null) {
      return {
        ok: false,
        rejection: {
          attachmentId: reference.attachmentId,
          filename: reference.filename,
          code: route,
        },
      };
    }
    const bytes = input.bytesById.get(reference.attachmentId) ?? null;
    if (bytes === null) {
      return {
        ok: false,
        rejection: {
          attachmentId: reference.attachmentId,
          filename: reference.filename,
          code: 'missing-file',
        },
      };
    }
    const failure = verifyAttachmentBytes(reference, bytes);
    if (failure !== null) {
      return {
        ok: false,
        rejection: {
          attachmentId: reference.attachmentId,
          filename: reference.filename,
          code: failure,
        },
      };
    }
    references.push(reference);
    candidates.push({
      attachmentId: reference.attachmentId,
      filename: reference.filename,
      declaredMimeType: reference.mimeType,
      bytes,
    });
  }
  const capabilities = resolveModelCapabilities(input.provider, input.model);
  const contextWindow =
    capabilities.contextWindow.value === null
      ? capabilities.requestBudget.contextWindow
      : Math.min(capabilities.contextWindow.value, capabilities.requestBudget.contextWindow);
  const maxOutputTokens =
    capabilities.maxOutputTokens.value === null
      ? capabilities.requestBudget.maxOutputTokens
      : Math.min(capabilities.maxOutputTokens.value, capabilities.requestBudget.maxOutputTokens);
  const validation = validateAttachmentSelection({
    existing: [],
    candidates,
    modelInput: capabilities.input.available,
    contextWindow,
    maxOutputTokens,
    textBytes: input.textBytes,
    ...(input.freeBytes === undefined || input.freeBytes === null
      ? {}
      : { freeBytes: input.freeBytes }),
    ...(input.maxEncodedRequestBytes === undefined
      ? {}
      : { maxEncodedRequestBytes: input.maxEncodedRequestBytes }),
  });
  const rejection = validation.rejected[0];
  if (rejection !== undefined) {
    return { ok: false, rejection };
  }
  if (validation.accepted.length !== references.length) {
    return {
      ok: false,
      rejection: {
        attachmentId: references[0]?.attachmentId ?? 'unknown',
        filename: references[0]?.filename ?? 'attachment',
        code: 'content-mismatch',
      },
    };
  }
  return {
    ok: true,
    disclosures: attachmentDisclosuresFor(references),
    totals: {
      fileCount: validation.totals.fileCount,
      totalBytes: validation.totals.totalBytes,
      encodedBytes: validation.totals.encodedBytes,
      estimatedTokens: validation.totals.estimatedTokens,
    },
  };
}
