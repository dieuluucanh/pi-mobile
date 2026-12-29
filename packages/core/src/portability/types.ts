/**
 * Portable import/export types and bounded archive limits (plan step 21).
 *
 * Pure, I/O-free and platform-neutral: the storage archive container owns the
 * ZIP bytes, the encrypted stores own persistence and the shells own file
 * pick/download. This module fixes the closed vocabulary shared by all three.
 */
import type { ContractErrorCode } from '../contracts/errors.js';
import type { PiSessionErrorCode } from '../pi/errors.js';
import type { ScanRefusalCode, ScanRuleId } from '../security/export-scan.js';

/** One logical archive file path + exact bytes. */
export interface ArchiveEntry {
  readonly path: string;
  readonly bytes: Uint8Array;
}

/** Explicit bounded archive budgets. Every bound is a non-negative safe integer. */
export interface ArchiveLimits {
  readonly maxEntries: number;
  readonly maxCompressedBytes: number;
  readonly maxUncompressedBytes: number;
  readonly maxEntryBytes: number;
  /** Maximum uncompressed/compressed ratio for any non-trivial entry and the archive. */
  readonly maxCompressionRatio: number;
  readonly maxPathBytes: number;
  readonly maxPathSegments: number;
  /** Maximum bytes for one text entry scanned as complete text. */
  readonly maxTextEntryBytes: number;
  /** Maximum aggregate attachment bytes included in one workspace archive. */
  readonly maxAttachmentTotalBytes: number;
}

/**
 * Safe, bounded defaults for one workspace archive. Text entries stay within
 * the existing 8 MiB export-scan and Pi session ceilings; the whole archive
 * and every entry have independent byte and ratio ceilings so a deflate bomb
 * is refused before inflating.
 */
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = Object.freeze({
  maxEntries: 2048,
  maxCompressedBytes: 64 * 1024 * 1024,
  maxUncompressedBytes: 64 * 1024 * 1024,
  maxEntryBytes: 16 * 1024 * 1024,
  maxCompressionRatio: 200,
  maxPathBytes: 256,
  maxPathSegments: 8,
  maxTextEntryBytes: 8 * 1024 * 1024,
  maxAttachmentTotalBytes: 32 * 1024 * 1024,
});

export function resolveArchiveLimits(overrides?: Partial<ArchiveLimits>): ArchiveLimits {
  const merged = { ...DEFAULT_ARCHIVE_LIMITS, ...overrides };
  for (const key of Object.keys(merged) as ReadonlyArray<keyof ArchiveLimits>) {
    const value = merged[key];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new RangeError(`Invalid archive limit value for ${key}`);
    }
  }
  return Object.freeze(merged);
}

/** Machine-stable portability failures. Additions are deliberate API changes. */
export type PortabilityErrorCode =
  | 'unsafe-path'
  | 'duplicate-path'
  | 'case-collision'
  | 'entry-count-exceeded'
  | 'entry-too-large'
  | 'archive-too-large'
  | 'compression-ratio-exceeded'
  | 'damaged-archive'
  | 'unsupported-compression'
  | 'encrypted-entry'
  | 'unsupported-version'
  | 'missing-required-file'
  | 'invalid-document'
  | 'invalid-format'
  | 'invalid-utf8'
  | 'duplicate-ids'
  | 'conflict'
  | 'scan-finding'
  | 'scan-refused'
  | 'attachment-invalid'
  | 'attachment-too-large'
  | 'serialization-failed'
  | 'not-confirmed'
  | 'missing-id-generator';

export interface PortabilityError {
  readonly code: PortabilityErrorCode;
  /** Fixed safe token or already-validated path; never a secret or raw value. */
  readonly path?: string;
  readonly detail?: string;
  readonly ruleId?: ScanRuleId;
  readonly scanCode?: ScanRefusalCode;
  readonly contractCode?: ContractErrorCode;
  readonly piCode?: PiSessionErrorCode;
  readonly conflicts?: readonly ImportConflict[];
}

export type PortabilityResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: PortabilityError };

export function portabilityFailure<T>(
  code: PortabilityErrorCode,
  extra: Omit<PortabilityError, 'code'> = {},
): PortabilityResult<T> {
  return { ok: false, error: { code, ...extra } };
}

export function portabilityErrorFromContract(
  code: PortabilityErrorCode,
  error: { readonly code: ContractErrorCode },
): PortabilityError {
  if (error.code === 'UnsupportedSchemaVersion') {
    return { code: 'unsupported-version', contractCode: error.code };
  }
  return { code, contractCode: error.code };
}

/** Logical role of one validated workspace archive path. */
export type ArchiveEntryKind =
  'workspace' | 'session' | 'memory' | 'prompt' | 'config' | 'attachment';

export interface ClassifiedArchivePath {
  readonly kind: ArchiveEntryKind;
  readonly id?: string;
  readonly sessionId?: string;
  readonly attachmentId?: string;
  readonly part?: string;
}

export type ImportKind =
  'workspace-archive' | 'pi-session' | 'pi-models' | 'model-profile' | 'prompt' | 'profile';

export type ImportConflictKind =
  'workspace' | 'session' | 'memory' | 'provider' | 'model' | 'prompt' | 'profile';

export interface ImportConflict {
  readonly kind: ImportConflictKind;
  /** Validated schema-safe id/target field; never raw archive content. */
  readonly id: string;
  readonly targetWorkspaceId?: string;
  readonly reason: 'exists' | 'occupied' | 'built-in' | 'duplicate';
}

export type ConflictPolicy = 'reject' | 'new-ids' | 'replace';

/** Version of the portable archive config projection document. */
export const ARCHIVE_CONFIG_PROJECTION_VERSION = 1 as const;

export interface ArchiveConfigProjectionFile {
  readonly schemaVersion: typeof ARCHIVE_CONFIG_PROJECTION_VERSION;
  readonly catalog: unknown;
  readonly profiles: readonly unknown[];
}
