/**
 * Platform-neutral picker → validation orchestration (plan step 19).
 *
 * Web chooser/paste/drop and the native document picker adapt their platform
 * file handles into `AttachmentPickerPort` sources; this module performs the
 * ordered count/size pre-checks, reads each source once inside a try/catch
 * (stale permissions and failed reads become `read-failed`), validates every
 * candidate against the shared budgets, and yields only validated descriptors.
 * Nothing here opens a network connection or writes storage.
 */
import {
  validateAttachmentSelection,
  type AttachmentSelectionExisting,
  type AttachmentValidationOptions,
} from './validate.js';
import type {
  AttachmentRejection,
  AttachmentSelectionTotals,
  ValidatedAttachmentDescriptor,
} from './types.js';

export interface AttachmentPickerSource {
  readonly filename: string;
  readonly declaredMimeType: string;
  readonly sizeHint?: number;
  /** A missing file distinguishes stale permission/deletion from read failure. */
  readonly missing?: boolean;
  /** Optional idempotent per-source cleanup (for example a copied cache file). */
  readonly cleanup?: () => void | Promise<void>;
  readBytes(): Promise<Uint8Array>;
}

export interface AttachmentPickerResult {
  readonly canceled: boolean;
  /** True when the user canceled after selection or while reading. */
  readonly aborted: boolean;
  readonly sources: readonly AttachmentPickerSource[];
  /**
   * Optional idempotent cleanup for every artifact created by the picker
   * (for example copied cache files). It runs in a `finally` on every outcome:
   * success, validation rejection, read failure, cancel, abort and throw.
   */
  readonly cleanup?: () => void | Promise<void>;
}

/** The one platform capability the picker orchestration needs. */
export interface AttachmentPickerPort {
  /** Idempotent fallback cleanup invoked even when `pick()` throws. */
  readonly cleanup?: () => void | Promise<void>;
  pick(): Promise<AttachmentPickerResult>;
}

export interface PickAndValidateAttachmentsInput extends AttachmentValidationOptions {
  readonly port: AttachmentPickerPort;
  readonly existing?: readonly AttachmentSelectionExisting[];
  readonly signal?: { readonly aborted: boolean };
  readonly createAttachmentId: () => string;
}

export interface PickAndValidateAttachmentsOutcome {
  readonly canceled: boolean;
  readonly accepted: readonly ValidatedAttachmentDescriptor[];
  readonly rejected: readonly AttachmentRejection[];
  readonly totals: AttachmentSelectionTotals;
  readonly spaceVerified: boolean;
}

/**
 * Pick, read and validate attachments.
 *
 * Cancellation at any point (picker cancel, abort before/after a read) returns
 * an empty accepted set so the caller cannot leave partial artifacts behind.
 */
async function runCleanupHooks(hooks: readonly (() => void | Promise<void>)[]): Promise<void> {
  const seen = new Set<() => void | Promise<void>>();
  for (const hook of hooks) {
    if (seen.has(hook)) {
      continue;
    }
    seen.add(hook);
    try {
      await hook();
    } catch {
      // Cleanup is best-effort and must never replace the validation outcome.
    }
  }
}

export async function pickAndValidateAttachments(
  input: PickAndValidateAttachmentsInput,
): Promise<PickAndValidateAttachmentsOutcome> {
  const existing = input.existing ?? [];
  const isAborted = (): boolean => input.signal?.aborted === true;
  const emptyTotals = (): AttachmentSelectionTotals =>
    validateAttachmentSelection({ ...input, existing, candidates: [] }).totals;
  const cleanupHooks: Array<() => void | Promise<void>> = [];
  if (input.port.cleanup !== undefined) {
    cleanupHooks.push(input.port.cleanup);
  }
  let picked: AttachmentPickerResult;
  try {
    if (isAborted()) {
      return {
        canceled: true,
        accepted: [],
        rejected: [],
        totals: emptyTotals(),
        spaceVerified: false,
      };
    }
    try {
      picked = await input.port.pick();
    } catch {
      return {
        canceled: false,
        accepted: [],
        rejected: [],
        totals: emptyTotals(),
        spaceVerified: false,
      };
    }
    if (picked.cleanup !== undefined) {
      cleanupHooks.push(picked.cleanup);
    }
    if (isAborted()) {
      return {
        canceled: true,
        accepted: [],
        rejected: [],
        totals: emptyTotals(),
        spaceVerified: false,
      };
    }
    if (picked.canceled) {
      return {
        canceled: true,
        accepted: [],
        rejected: [],
        totals: emptyTotals(),
        spaceVerified: false,
      };
    }

    const maxFiles = Math.min(5, input.maxFiles ?? 5);
    const maxFileBytes = input.maxFileBytes ?? 10 * 1024 * 1024;
    const accepted: ValidatedAttachmentDescriptor[] = [];
    const rejected: AttachmentRejection[] = [];

    for (const source of picked.sources) {
      if (source.cleanup !== undefined) {
        cleanupHooks.push(source.cleanup);
      }
      if (isAborted()) {
        return {
          canceled: true,
          accepted: [],
          rejected: [],
          totals: emptyTotals(),
          spaceVerified: false,
        };
      }
      const attachmentId = input.createAttachmentId();
      if (existing.length + accepted.length >= maxFiles) {
        rejected.push({
          attachmentId,
          filename: source.filename,
          code: 'too-many-files',
        });
        continue;
      }
      if (source.sizeHint !== undefined && source.sizeHint > maxFileBytes) {
        rejected.push({
          attachmentId,
          filename: source.filename,
          code: 'file-too-large',
        });
        continue;
      }
      if (source.missing === true) {
        rejected.push({ attachmentId, filename: source.filename, code: 'missing-file' });
        continue;
      }
      let bytes: Uint8Array | null;
      let readError: 'failed' | undefined;
      try {
        const read = await source.readBytes();
        if (read instanceof Uint8Array) {
          bytes = read;
        } else {
          bytes = null;
          readError = 'failed';
        }
      } catch {
        bytes = null;
        readError = 'failed';
      }
      if (isAborted()) {
        return {
          canceled: true,
          accepted: [],
          rejected: [],
          totals: emptyTotals(),
          spaceVerified: false,
        };
      }
      const validation = validateAttachmentSelection({
        ...input,
        existing: [
          ...existing,
          ...accepted.map((descriptor) => ({
            attachmentId: descriptor.attachmentId,
            filename: descriptor.filename,
            format: descriptor.format,
            byteLength: descriptor.byteLength,
            ...(descriptor.dimensions === undefined ? {} : { dimensions: descriptor.dimensions }),
          })),
        ],
        candidates: [
          {
            attachmentId,
            filename: source.filename,
            declaredMimeType: source.declaredMimeType,
            bytes,
            ...(source.sizeHint === undefined ? {} : { sizeHint: source.sizeHint }),
            ...(readError === undefined ? {} : { readError }),
          },
        ],
      });
      accepted.push(...validation.accepted);
      rejected.push(...validation.rejected);
    }

    const finalValidation = validateAttachmentSelection({
      ...input,
      existing: [
        ...existing,
        ...accepted.map((descriptor) => ({
          attachmentId: descriptor.attachmentId,
          filename: descriptor.filename,
          format: descriptor.format,
          byteLength: descriptor.byteLength,
          ...(descriptor.dimensions === undefined ? {} : { dimensions: descriptor.dimensions }),
        })),
      ],
      candidates: [],
    });
    return {
      canceled: false,
      accepted,
      rejected,
      totals: finalValidation.totals,
      spaceVerified: finalValidation.spaceVerified,
    };
  } finally {
    await runCleanupHooks(cleanupHooks);
  }
}
