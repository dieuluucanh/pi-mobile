/**
 * Preview-first, redacted support diagnostics and a store-only ZIP writer.
 *
 * The input is deliberately a closed projection of fixed platform metadata and
 * numeric counts. Prompts, transcripts, attachments, memory bodies, credential
 * material, raw provider errors and private paths have no representation here.
 * Every complete text file and the final ZIP bytes are scanned before export.
 * No dependency, filesystem, network or platform API is used.
 */
import { isCleanScanResult, scanExportText, type ScanRuleId } from './export-scan.js';

export const SUPPORT_BUNDLE_FILENAME = 'support-bundle.zip' as const;

export type SupportBundlePlatform = 'web' | 'android' | 'ios';
export type SupportBundleStorage = 'available' | 'unavailable';
export type SupportBundleVault = 'new' | 'locked' | 'unlocked';

export interface SupportBundleInput {
  readonly platform: SupportBundlePlatform;
  readonly appVersion: string;
  readonly locale?: 'en' | 'test';
  readonly storage: SupportBundleStorage;
  readonly vault: SupportBundleVault;
  readonly counts: {
    readonly workspaces: number;
    readonly sessions: number;
    readonly memories: number;
    readonly providers: number;
    readonly models: number;
  };
}

export interface SupportBundleFile {
  readonly path: string;
  readonly text: string;
}

export interface SupportBundlePreview {
  readonly filename: typeof SUPPORT_BUNDLE_FILENAME;
  readonly files: readonly SupportBundleFile[];
  readonly diagnostics: string;
}

export interface SupportBundleExport {
  readonly filename: typeof SUPPORT_BUNDLE_FILENAME;
  readonly bytes: Uint8Array;
  readonly preview: SupportBundlePreview;
}

export type SupportBundleErrorCode = 'invalid-input' | 'secret-detected' | 'archive-error';

export interface SupportBundleError {
  readonly code: SupportBundleErrorCode;
  readonly ruleId?: ScanRuleId;
}

export type SupportBundleResult<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly error: SupportBundleError };

const MAX_FILES = 16;
const MAX_FILE_BYTES = 1_048_576;
const MAX_TOTAL_BYTES = 8_388_608;
// Numeric semantic versions only: arbitrary text is never accepted as a
// metadata field that could smuggle prompts, paths or provider errors.
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/;
const SAFE_PATH_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.-]*(?:\/[A-Za-z0-9][A-Za-z0-9_.-]*)*$/;

function failure(code: SupportBundleErrorCode, ruleId?: ScanRuleId): SupportBundleResult<never> {
  return { ok: false, error: { code, ...(ruleId === undefined ? {} : { ruleId }) } };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validCount(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 1_000_000
  );
}

/** Validate only the fixed input projection; unknown extra fields are ignored. */
function validInput(input: unknown): input is SupportBundleInput {
  if (!isRecord(input) || !isRecord(input['counts'])) {
    return false;
  }
  if (
    (input['platform'] !== 'web' &&
      input['platform'] !== 'android' &&
      input['platform'] !== 'ios') ||
    typeof input['appVersion'] !== 'string' ||
    !VERSION_PATTERN.test(input['appVersion']) ||
    (input['locale'] !== undefined && input['locale'] !== 'en' && input['locale'] !== 'test') ||
    (input['storage'] !== 'available' && input['storage'] !== 'unavailable') ||
    (input['vault'] !== 'new' && input['vault'] !== 'locked' && input['vault'] !== 'unlocked')
  ) {
    return false;
  }
  const counts = input['counts'];
  return (
    validCount(counts['workspaces']) &&
    validCount(counts['sessions']) &&
    validCount(counts['memories']) &&
    validCount(counts['providers']) &&
    validCount(counts['models'])
  );
}

/** Portable UTF-8 encoder; no host TextEncoder or Buffer is required. */
function utf8(text: string): Uint8Array {
  const bytes: number[] = [];
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Byte-preserving Latin-1 view lets the ASCII secret scanner inspect ZIP bytes. */
function latin1(bytes: Uint8Array): string {
  let text = '';
  for (const byte of bytes) {
    text += String.fromCharCode(byte);
  }
  return text;
}

function scan(text: string): SupportBundleResult<undefined> {
  const result = scanExportText({ completeness: 'complete', text });
  if (!isCleanScanResult(result)) {
    if (result.ok) {
      return failure('secret-detected', result.findings[0]?.ruleId);
    }
    return failure('invalid-input');
  }
  return { ok: true, value: undefined };
}

const README = `# Pi-Mobile support bundle

This archive contains only fixed platform metadata, aggregate counts and
recovery guidance. It intentionally contains no keys or secret references,
prompts, transcripts, attachments, memory bodies, raw provider errors, or
private paths.

Export only after reviewing the preview. Keep the archive local unless you
choose to share it. No signup, hosted database or synchronization is required.
`;

function buildPreview(input: SupportBundleInput): SupportBundlePreview {
  const diagnostics = `${JSON.stringify({
    schemaVersion: 1,
    platform: input.platform,
    appVersion: input.appVersion,
    ...(input.locale === undefined ? {} : { locale: input.locale }),
    storage: input.storage,
    vault: input.vault,
    counts: {
      workspaces: input.counts.workspaces,
      sessions: input.counts.sessions,
      memories: input.counts.memories,
      providers: input.counts.providers,
      models: input.counts.models,
    },
  })}\n`;
  return {
    filename: SUPPORT_BUNDLE_FILENAME,
    files: [
      { path: 'diagnostics.json', text: diagnostics },
      { path: 'README.md', text: README },
    ],
    diagnostics,
  };
}

/** Build and scan a preview without returning archive bytes. */
export function previewSupportBundle(input: unknown): SupportBundleResult<SupportBundlePreview> {
  if (!validInput(input)) {
    return failure('invalid-input');
  }
  const preview = buildPreview(input);
  for (const file of preview.files) {
    const scanned = scan(file.text);
    if (!scanned.ok) {
      return scanned;
    }
  }
  return { ok: true, value: preview };
}

// ---------------------------------------------------------------------------
// Minimal, deterministic store-only ZIP (no compression dependency).
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[index] = value >>> 0;
  }
  return table;
})();

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc = (CRC_TABLE[(crc ^ byte) & 0xff] ?? 0) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function put16(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
}

function put32(target: Uint8Array, offset: number, value: number): void {
  put16(target, offset, value & 0xffff);
  put16(target, offset + 2, (value >>> 16) & 0xffff);
}

function makeZip(files: readonly SupportBundleFile[]): Uint8Array {
  if (files.length === 0 || files.length > MAX_FILES) {
    throw new TypeError('invalid support archive file count');
  }
  const names = new Set<string>();
  let total = 0;
  const encoded = files.map((file) => {
    if (!SAFE_PATH_PATTERN.test(file.path) || file.path.includes('..') || names.has(file.path)) {
      throw new TypeError('unsafe or duplicate support archive path');
    }
    names.add(file.path);
    const name = utf8(file.path);
    const data = utf8(file.text);
    total += data.length;
    if (data.length > MAX_FILE_BYTES || total > MAX_TOTAL_BYTES) {
      throw new RangeError('support archive exceeds its byte budget');
    }
    return { name, data, crc: crc32(data) };
  });

  let localSize = 0;
  for (const file of encoded) {
    localSize += 30 + file.name.length + file.data.length;
  }
  const centralSize = encoded.reduce((sum, file) => sum + 46 + file.name.length, 0);
  const output = new Uint8Array(localSize + centralSize + 22);
  let localOffset = 0;
  let centralOffset = localSize;

  for (const file of encoded) {
    put32(output, localOffset, 0x04034b50);
    put16(output, localOffset + 4, 20);
    put16(output, localOffset + 6, 0x0800);
    put16(output, localOffset + 8, 0);
    put16(output, localOffset + 10, 0);
    put16(output, localOffset + 12, 0);
    put32(output, localOffset + 14, file.crc);
    put32(output, localOffset + 18, file.data.length);
    put32(output, localOffset + 22, file.data.length);
    put16(output, localOffset + 26, file.name.length);
    put16(output, localOffset + 28, 0);
    output.set(file.name, localOffset + 30);
    output.set(file.data, localOffset + 30 + file.name.length);

    put32(output, centralOffset, 0x02014b50);
    put16(output, centralOffset + 4, 20);
    put16(output, centralOffset + 6, 20);
    put16(output, centralOffset + 8, 0x0800);
    put16(output, centralOffset + 10, 0);
    put16(output, centralOffset + 12, 0);
    put16(output, centralOffset + 14, 0);
    put32(output, centralOffset + 16, file.crc);
    put32(output, centralOffset + 20, file.data.length);
    put32(output, centralOffset + 24, file.data.length);
    put16(output, centralOffset + 28, file.name.length);
    put16(output, centralOffset + 30, 0);
    put16(output, centralOffset + 32, 0);
    put16(output, centralOffset + 34, 0);
    put16(output, centralOffset + 36, 0);
    put32(output, centralOffset + 38, 0);
    put32(output, centralOffset + 42, localOffset);
    output.set(file.name, centralOffset + 46);

    localOffset += 30 + file.name.length + file.data.length;
    centralOffset += 46 + file.name.length;
  }

  put32(output, centralOffset, 0x06054b50);
  put16(output, centralOffset + 4, 0);
  put16(output, centralOffset + 6, 0);
  put16(output, centralOffset + 8, encoded.length);
  put16(output, centralOffset + 10, encoded.length);
  put32(output, centralOffset + 12, centralSize);
  put32(output, centralOffset + 16, localSize);
  put16(output, centralOffset + 20, 0);
  return output;
}

/** Scan the preview, then explicitly create and scan the final ZIP bytes. */
export function exportSupportBundle(input: unknown): SupportBundleResult<SupportBundleExport> {
  const preview = previewSupportBundle(input);
  if (!preview.ok) {
    return preview;
  }
  let bytes: Uint8Array;
  try {
    bytes = makeZip(preview.value.files);
  } catch {
    return failure('archive-error');
  }
  const scanned = scan(latin1(bytes));
  if (!scanned.ok) {
    return scanned;
  }
  return { ok: true, value: { filename: SUPPORT_BUNDLE_FILENAME, bytes, preview: preview.value } };
}
