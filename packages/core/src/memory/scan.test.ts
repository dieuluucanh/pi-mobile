import { describe, expect, it } from 'vitest';

import { parseMemoryDocument, type MemoryRecordDocument } from '../contracts/index.js';
import { encodeMemoryDocument } from './codec.js';
import { MEMORY_CONTEXT_MAX_BYTES, memoryUtf8ByteLength } from './context.js';
import {
  DEFAULT_MEMORY_SCAN_LIMITS,
  MEMORY_SCAN_MAX_BYTES,
  MEMORY_SCAN_MAX_RECORDS,
  memoryDocumentSource,
  scanMemoryRecords,
  type MemoryDocumentSource,
  type MemoryRefLike,
} from './scan.js';

const WORKSPACE_ID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

function record(overrides: Partial<MemoryRecordDocument> = {}): MemoryRecordDocument {
  const parsed = parseMemoryDocument({
    id: 'mem-0001',
    kind: 'fact',
    scope: { kind: 'workspace', workspaceId: WORKSPACE_ID },
    title: 'Title',
    body: 'Body',
    provenance: { source: 'user', sessionId: 's-1', createdAt: '2026-12-10T00:00:00.000Z' },
    tags: [],
    confidence: 1,
    pinned: false,
    ...overrides,
  });
  if (!parsed.ok) {
    throw new Error(`test record is not valid: ${parsed.error.code}`);
  }
  return parsed.value;
}

function ref(memoryId: string): MemoryRefLike {
  return { workspaceId: WORKSPACE_ID, memoryId, revision: 1 };
}

async function* sourceOf(
  documents: readonly MemoryRecordDocument[],
): AsyncGenerator<MemoryDocumentSource> {
  for (const [index, document] of documents.entries()) {
    yield { ref: ref(`mem-${index}`), document: encodeMemoryDocument(document) };
  }
}

function bodiesText(result: { summaries: readonly { body: string }[] }): string {
  return result.summaries.map((summary) => summary.body).join('');
}

describe('memory scan bounds', () => {
  it('uses the documented default bounds', () => {
    expect(MEMORY_SCAN_MAX_RECORDS).toBe(500);
    expect(MEMORY_SCAN_MAX_BYTES).toBe(16 * 1024 * 1024);
    expect(MEMORY_CONTEXT_MAX_BYTES).toBe(32_768);
    expect(DEFAULT_MEMORY_SCAN_LIMITS).toEqual({
      maxRecords: 500,
      maxBytes: 16 * 1024 * 1024,
      maxRetainedBodyBytes: 32_768,
    });
    expect(Object.isFrozen(DEFAULT_MEMORY_SCAN_LIMITS)).toBe(true);
  });

  it.each([
    ['negative', -1],
    ['fractional', 1.5],
    ['NaN', Number.NaN],
    ['infinite', Number.POSITIVE_INFINITY],
  ])('rejects a %s limit before reading any record', async (_name, value) => {
    let pulled = 0;
    async function* source(): AsyncGenerator<MemoryDocumentSource> {
      pulled += 1;
      yield { ref: ref('mem-0'), document: encodeMemoryDocument(record()) };
    }
    await expect(
      scanMemoryRecords(source(), {
        maxRecords: value,
        maxBytes: MEMORY_SCAN_MAX_BYTES,
        maxRetainedBodyBytes: MEMORY_CONTEXT_MAX_BYTES,
      }),
    ).rejects.toThrow(TypeError);
    expect(pulled).toBe(0);
  });

  it('stops at 500 of 501 records and reports truncation', async () => {
    const documents = Array.from({ length: 501 }, (_, index) =>
      record({ id: `mem-${index}`, body: `body ${index}` }),
    );
    let yielded = 0;
    let closed = false;
    async function* tracked(): AsyncGenerator<MemoryDocumentSource> {
      try {
        for (const [index, document] of documents.entries()) {
          yielded += 1;
          yield { ref: ref(`mem-${index}`), document: encodeMemoryDocument(document) };
        }
      } finally {
        closed = true;
      }
    }

    const result = await scanMemoryRecords(tracked());
    expect(result.summaries).toHaveLength(500);
    expect(result.scannedRecords).toBe(500);
    expect(result.truncated).toBe(true);
    // The 501st record is never fetched (and so never decrypted).
    expect(yielded).toBe(500);
    expect(closed).toBe(true);
  });

  it('reports truncation at exactly the record bound without fetching further', async () => {
    // Whether more records exist is unknown without reading one more record,
    // so reaching the bound is reported conservatively as truncation.
    const documents = Array.from({ length: 500 }, (_, index) =>
      record({ id: `mem-${index}`, body: `body ${index}` }),
    );
    const result = await scanMemoryRecords(sourceOf(documents));
    expect(result.summaries).toHaveLength(500);
    expect(result.scannedRecords).toBe(500);
    expect(result.truncated).toBe(true);
  });

  it('drops a record that would exceed the decrypted byte bound', async () => {
    // A single record body can be at most ~1 MiB (the codec document cap), so
    // the multi-MB byte bound is exercised with a tight limit on a large body.
    const large = record({ body: 'a'.repeat(600_000) });
    const result = await scanMemoryRecords(sourceOf([large]), {
      maxRecords: 500,
      maxBytes: 300_000,
      maxRetainedBodyBytes: MEMORY_CONTEXT_MAX_BYTES,
    });
    expect(result.summaries).toHaveLength(0);
    expect(result.decryptedBodyBytes).toBe(0);
    expect(result.truncated).toBe(true);
  });

  it('stops when cumulative decrypted bodies exceed the default 16 MiB bound', async () => {
    const documents = Array.from({ length: 17 }, (_, index) =>
      record({ id: `mem-${index}`, body: 'b'.repeat(1_000_000) }),
    );
    const result = await scanMemoryRecords(sourceOf(documents));
    expect(result.summaries).toHaveLength(16);
    expect(result.decryptedBodyBytes).toBeLessThanOrEqual(MEMORY_SCAN_MAX_BYTES);
    expect(result.decryptedBodyBytes).toBe(16_000_000);
    expect(result.truncated).toBe(true);
  }, 30_000);
});

describe('memory scan retained plaintext', () => {
  it('keeps one live document at most, caps retained body text and closes the iterator', async () => {
    const documents = Array.from({ length: 4 }, (_, index) =>
      record({ id: `mem-${index}`, body: `${index}`.repeat(10_000) }),
    );
    let live = 0;
    let maxLive = 0;
    let closed = false;

    async function* tracked(): AsyncGenerator<MemoryDocumentSource> {
      try {
        for (const [index, document] of documents.entries()) {
          live += 1;
          maxLive = Math.max(maxLive, live);
          yield { ref: ref(`mem-${index}`), document: encodeMemoryDocument(document) };
          live -= 1;
        }
      } finally {
        closed = true;
      }
    }

    const result = await scanMemoryRecords(tracked());

    expect(maxLive).toBe(1);
    expect(closed).toBe(true);
    expect(result.retainedBodyBytes).toBeLessThanOrEqual(MEMORY_CONTEXT_MAX_BYTES);
    expect(result.retainedBodyBytes).toBe(
      result.summaries.reduce((sum, summary) => sum + memoryUtf8ByteLength(summary.body), 0),
    );
    expect(result.truncated).toBe(true);
  });

  it('closes the iterator when a bound stops the scan early', async () => {
    const documents = Array.from({ length: 3 }, (_, index) => record({ id: `mem-${index}` }));
    let closed = false;

    async function* tracked(): AsyncGenerator<MemoryDocumentSource> {
      try {
        for (const [index, document] of documents.entries()) {
          yield { ref: ref(`mem-${index}`), document: encodeMemoryDocument(document) };
        }
      } finally {
        closed = true;
      }
    }

    const result = await scanMemoryRecords(tracked(), {
      maxRecords: 1,
      maxBytes: MEMORY_SCAN_MAX_BYTES,
      maxRetainedBodyBytes: MEMORY_CONTEXT_MAX_BYTES,
    });
    expect(result.summaries).toHaveLength(1);
    expect(result.truncated).toBe(true);
    expect(closed).toBe(true);
  });

  it('reports undecodable records without aborting or overwriting others', async () => {
    const good = record({ id: 'mem-good', body: 'kept' });
    const after = record({ id: 'mem-after', body: 'also kept' });
    async function* mixed(): AsyncGenerator<MemoryDocumentSource> {
      yield { ref: ref('mem-1'), document: encodeMemoryDocument(good) };
      yield { ref: ref('mem-bad'), document: 'not a memory document' };
      yield { ref: ref('mem-3'), document: encodeMemoryDocument(after) };
    }

    const result = await scanMemoryRecords(mixed());
    expect(result.summaries.map((summary) => summary.id)).toEqual(['mem-good', 'mem-after']);
    expect(result.unreadable).toEqual([{ ref: ref('mem-bad'), code: 'InvalidDocument' }]);
    expect(result.scannedRecords).toBe(3);
    expect(result.truncated).toBe(false);
  });
});

describe('memoryDocumentSource', () => {
  it('reads one record per iteration through the target', async () => {
    const documents = new Map<string, string>([
      ['mem-a', encodeMemoryDocument(record({ id: 'mem-a' }))],
      ['mem-b', encodeMemoryDocument(record({ id: 'mem-b' }))],
    ]);
    const requested: string[] = [];
    const target = {
      async getMemory(value: MemoryRefLike): Promise<MemoryDocumentSource> {
        requested.push(value.memoryId);
        return { ref: value, document: documents.get(value.memoryId) ?? '' };
      },
    };

    const read: string[] = [];
    for await (const item of memoryDocumentSource(target, [ref('mem-a'), ref('mem-b')])) {
      read.push(item.ref.memoryId);
    }
    expect(read).toEqual(['mem-a', 'mem-b']);
    expect(requested).toEqual(['mem-a', 'mem-b']);
  });
});

describe('memory scan measurement', () => {
  it('measures 600 records and prints one measurement line', async () => {
    const documents = Array.from({ length: 600 }, (_, index) =>
      record({ id: `mem-${index}`, body: `measurement body ${index}` }),
    );
    const result = await scanMemoryRecords(sourceOf(documents));
    expect(result.scannedRecords).toBe(500);
    expect(result.truncated).toBe(true);
    console.log(
      `memory-scan-measurement: ${JSON.stringify({
        records: result.scannedRecords,
        decryptedBodyBytes: result.decryptedBodyBytes,
      })}`,
    );
    expect(bodiesText(result).length).toBeGreaterThan(0);
  });
});
