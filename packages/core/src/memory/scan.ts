/**
 * Bounded memory scan (F3).
 *
 * One pipeline only:
 *
 *     MemoryRef -> getMemory -> decodeMemoryDocument -> scanMemoryRecords
 *       -> MemoryScanResult -> buildMemoryContext -> MemoryContext
 *
 * The store decrypts one record per iteration (`memoryDocumentSource`), the
 * scan decodes one document at a time and keeps only bounded scalar summaries,
 * and it stops before a record would exceed the record or decrypted-byte bound.
 */
import type { MemoryScopeRef } from '../contracts/index.js';
import { decodeMemoryDocument } from './codec.js';
import { MEMORY_CONTEXT_MAX_BYTES, memoryUtf8ByteLength } from './context.js';

/** Default record bound of one scan. */
export const MEMORY_SCAN_MAX_RECORDS = 500;

/** Default decrypted body byte bound of one scan (16 MiB). */
export const MEMORY_SCAN_MAX_BYTES = 16 * 1024 * 1024;

export interface MemoryRefLike {
  readonly workspaceId: string;
  readonly memoryId: string;
  readonly revision: number;
}

export interface MemoryDocumentSource {
  readonly ref: MemoryRefLike;
  readonly document: string;
}

export interface MemoryReadTarget {
  getMemory(ref: MemoryRefLike): Promise<MemoryDocumentSource>;
}

export interface MemorySummary {
  readonly ref: MemoryRefLike;
  readonly id: string;
  readonly kind: string;
  readonly scope: MemoryScopeRef;
  readonly title: string;
  readonly tags: readonly string[];
  readonly pinned: boolean;
  readonly createdAt: string;
  /** Bounded to the remaining prompt budget. */
  readonly body: string;
  /** Full decrypted body size, for the scan bound. */
  readonly bodyBytes: number;
}

export interface MemoryScanResult {
  readonly summaries: readonly MemorySummary[];
  readonly unreadable: readonly { readonly ref: MemoryRefLike; readonly code: string }[];
  readonly scannedRecords: number;
  readonly decryptedBodyBytes: number;
  readonly retainedBodyBytes: number;
  readonly truncated: boolean;
}

export interface MemoryScanLimits {
  readonly maxRecords: number;
  readonly maxBytes: number;
  readonly maxRetainedBodyBytes: number;
}

/**
 * Default limits of one scan, frozen for reuse by shells and tests. The
 * record bound is 500, the decrypted body bound is 16 MiB and the retained
 * body text is bounded by the prompt budget.
 */
export const DEFAULT_MEMORY_SCAN_LIMITS: MemoryScanLimits = Object.freeze({
  maxRecords: MEMORY_SCAN_MAX_RECORDS,
  maxBytes: MEMORY_SCAN_MAX_BYTES,
  maxRetainedBodyBytes: MEMORY_CONTEXT_MAX_BYTES,
});

/**
 * Fail closed on a caller-supplied limit: every limit is a non-negative safe
 * integer. A malformed limit throws before any record is read.
 */
function assertValidLimits(limits: MemoryScanLimits): void {
  for (const name of ['maxRecords', 'maxBytes', 'maxRetainedBodyBytes'] as const) {
    const value = limits[name];
    if (!Number.isSafeInteger(value) || value < 0) {
      throw new TypeError(`memory scan limit ${name} must be a non-negative integer`);
    }
  }
}

/**
 * The ref-to-source generator: the store decrypts one record per iteration and
 * nothing is prefetched. Closing the iterator closes the underlying loop.
 */
export async function* memoryDocumentSource(
  target: MemoryReadTarget,
  refs: Iterable<MemoryRefLike> | AsyncIterable<MemoryRefLike>,
): AsyncGenerator<MemoryDocumentSource, void, undefined> {
  for await (const ref of refs) {
    yield await target.getMemory(ref);
  }
}

/** Copy at most `maxBytes` of UTF-8 text without splitting a surrogate pair. */
function truncateToUtf8Bytes(text: string, maxBytes: number): string {
  if (maxBytes <= 0) {
    return '';
  }
  if (memoryUtf8ByteLength(text) <= maxBytes) {
    return text;
  }
  let bytes = 0;
  let end = 0;
  for (const character of text) {
    const size = memoryUtf8ByteLength(character);
    if (bytes + size > maxBytes) {
      break;
    }
    bytes += size;
    end += character.length;
  }
  return text.slice(0, end);
}

/**
 * Decode and summarize a source of memory documents under three bounds:
 * records, decrypted body bytes and retained body text.
 *
 * - A record that would exceed the record or byte bound is dropped and the
 *   scan stops (`truncated`); the bound is never exceeded. The record bound is
 *   checked before the next record is fetched, so reaching it never decrypts
 *   one more document; because the source cannot say whether more records
 *   exist without being read, reaching the bound reports `truncated`.
 * - A body cut by the prompt budget is reported as truncation.
 * - An undecodable record is reported in `unreadable` and never aborts the
 *   scan or overwrites another summary.
 * - The decoded document lives only for its iteration; the result retains
 *   bounded scalars and at most `maxRetainedBodyBytes` of body text.
 * - The source iterator is closed on every exit path (`for await`).
 * - Caller-supplied limits are validated first; an invalid limit throws a
 *   `TypeError` before any record is read.
 */
export async function scanMemoryRecords(
  source: AsyncIterable<MemoryDocumentSource>,
  limits: MemoryScanLimits = DEFAULT_MEMORY_SCAN_LIMITS,
): Promise<MemoryScanResult> {
  assertValidLimits(limits);
  const summaries: MemorySummary[] = [];
  const unreadable: { ref: MemoryRefLike; code: string }[] = [];
  let scannedRecords = 0;
  let decryptedBodyBytes = 0;
  let retainedBodyBytes = 0;
  let truncated = false;

  const iterator = source[Symbol.asyncIterator]();
  try {
    while (scannedRecords < limits.maxRecords) {
      const next = await iterator.next();
      if (next.done === true) {
        break;
      }
      const { ref, document } = next.value;

      const decoded = decodeMemoryDocument(document);
      if (!decoded.ok) {
        unreadable.push({ ref, code: decoded.error.code });
        scannedRecords += 1;
        continue;
      }

      const record = decoded.value;
      const bodyBytes = memoryUtf8ByteLength(record.body);
      if (decryptedBodyBytes + bodyBytes > limits.maxBytes) {
        truncated = true;
        break;
      }
      decryptedBodyBytes += bodyBytes;

      const remaining = Math.max(0, limits.maxRetainedBodyBytes - retainedBodyBytes);
      const body = truncateToUtf8Bytes(record.body, remaining);
      retainedBodyBytes += memoryUtf8ByteLength(body);
      if (body.length < record.body.length) {
        truncated = true;
      }

      summaries.push({
        ref,
        id: record.id,
        kind: record.kind,
        scope: record.scope,
        title: record.title,
        tags: record.tags,
        pinned: record.pinned,
        createdAt: record.provenance.createdAt,
        body,
        bodyBytes,
      });
      scannedRecords += 1;
    }

    // The record bound was reached and the source was not read further, so
    // whether another record exists is unknown: report possible truncation.
    if (scannedRecords >= limits.maxRecords) {
      truncated = true;
    }
  } finally {
    await iterator.return?.();
  }

  return {
    summaries,
    unreadable,
    scannedRecords,
    decryptedBodyBytes,
    retainedBodyBytes,
    truncated,
  };
}
