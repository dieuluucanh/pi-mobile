/// <reference types="node" />
import { describe, expect, it } from 'vitest';

import { readArchive, writeArchive } from './container.js';

function text(bytes: Uint8Array): string {
  return new TextDecoder().decode(bytes);
}

describe('bounded archive container', () => {
  it('writes deterministic sorted ZIP bytes and reads them back with CRC verification', () => {
    const entries = [
      { path: 'sessions/b.jsonl', bytes: new TextEncoder().encode('{"type":"session"}\n') },
      { path: 'workspace.json', bytes: new TextEncoder().encode('{"schemaVersion":2}\n') },
      { path: 'memory/m1.md', bytes: new TextEncoder().encode('---\nid: m1\n---\nbody') },
    ];
    const first = writeArchive(entries);
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const shuffled = writeArchive([entries[2]!, entries[0]!, entries[1]!]);
    expect(shuffled.ok).toBe(true);
    if (!shuffled.ok) return;
    expect(first.value).toEqual(shuffled.value);
    const read = readArchive(first.value);
    expect(read.ok).toBe(true);
    if (!read.ok) return;
    expect(read.value.map((entry) => entry.path)).toEqual([
      'memory/m1.md',
      'sessions/b.jsonl',
      'workspace.json',
    ]);
    expect(text(read.value[2]!.bytes)).toBe('{"schemaVersion":2}\n');
  });

  it('refuses traversal, absolute, drive, backslash, NUL/control and duplicate/case-colliding paths', () => {
    const payload = new TextEncoder().encode('x');
    const unsafe = [
      '../evil',
      'a/../../evil',
      '/absolute',
      'C:/drive',
      'a\\b',
      'a\u0000b',
      'a\u0007b',
      'sessions//x.jsonl',
      'sessions/./x.jsonl',
      'sessions/..x.jsonl',
    ];
    for (const path of unsafe) {
      const result = writeArchive([{ path, bytes: payload }]);
      expect(result.ok, path).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe('unsafe-path');
      }
    }
    const duplicate = writeArchive([
      { path: 'workspace.json', bytes: payload },
      { path: 'workspace.json', bytes: payload },
    ]);
    expect(duplicate.ok).toBe(false);
    if (!duplicate.ok) expect(duplicate.error.code).toBe('duplicate-path');
    const caseCollision = writeArchive([
      { path: 'workspace.json', bytes: payload },
      { path: 'Workspace.json', bytes: payload },
    ]);
    expect(caseCollision.ok).toBe(false);
    if (!caseCollision.ok) expect(caseCollision.error.code).toBe('case-collision');
  });

  it('refuses excess entry count, entry size, archive size and compression ratio', () => {
    const entries = ['a.json', 'b.json', 'c.json'].map((path) => ({
      path,
      bytes: new TextEncoder().encode('hello'),
    }));
    const limited = writeArchive(entries, { maxEntries: 2 });
    expect(limited.ok).toBe(false);
    if (!limited.ok) expect(limited.error.code).toBe('entry-count-exceeded');
    const small = writeArchive(entries, { maxEntryBytes: 2 });
    expect(small.ok).toBe(false);
    if (!small.ok) expect(small.error.code).toBe('entry-too-large');
    const total = writeArchive(entries, { maxUncompressedBytes: 5 });
    expect(total.ok).toBe(false);
    if (!total.ok) expect(total.error.code).toBe('archive-too-large');

    const compressible = [
      { path: 'bomb.txt', bytes: new TextEncoder().encode('A'.repeat(20_000)) },
    ];
    const generated = writeArchive(compressible, { maxCompressionRatio: 5000 });
    expect(generated.ok).toBe(true);
    if (!generated.ok) return;
    const ratioRead = readArchive(generated.value, { maxCompressionRatio: 10 });
    expect(ratioRead.ok).toBe(false);
    if (!ratioRead.ok) expect(ratioRead.error.code).toBe('compression-ratio-exceeded');
  });

  it('refuses CRC corruption, byte flips, truncation and central-directory damage', () => {
    const original = writeArchive([
      { path: 'workspace.json', bytes: new TextEncoder().encode('{"name":"stable"}\n') },
      { path: 'sessions/s1.jsonl', bytes: new TextEncoder().encode('{"type":"session"}\n') },
    ]);
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    const bytes = original.value;
    // Truncate the end-of-central-directory record.
    const truncated = readArchive(bytes.subarray(0, bytes.length - 10));
    expect(truncated.ok).toBe(false);
    if (!truncated.ok) expect(truncated.error.code).toBe('damaged-archive');
    // Flip a byte in the first local data region (after local header/name).
    const corrupted = bytes.slice();
    const localNameLength = corrupted[26]! | (corrupted[27]! << 8);
    const localExtraLength = corrupted[28]! | (corrupted[29]! << 8);
    const dataOffset = 30 + localNameLength + localExtraLength;
    corrupted[dataOffset] = corrupted[dataOffset]! ^ 0xff;
    const damaged = readArchive(corrupted);
    expect(damaged.ok).toBe(false);
    if (!damaged.ok) expect(damaged.error.code).toBe('damaged-archive');
    // Corrupt the central directory signature.
    const centralCorrupt = bytes.slice();
    const eocd = centralCorrupt.length - 22;
    const centralOffset =
      centralCorrupt[eocd + 16]! |
      (centralCorrupt[eocd + 17]! << 8) |
      (centralCorrupt[eocd + 18]! << 16) |
      (centralCorrupt[eocd + 19]! << 24);
    centralCorrupt[centralOffset] = 0;
    const brokenCentral = readArchive(centralCorrupt);
    expect(brokenCentral.ok).toBe(false);
    if (!brokenCentral.ok) expect(brokenCentral.error.code).toBe('damaged-archive');
  });

  it('refuses encrypted entries and unsupported compression methods', () => {
    const original = writeArchive([
      { path: 'workspace.json', bytes: new TextEncoder().encode('{}\n') },
    ]);
    expect(original.ok).toBe(true);
    if (!original.ok) return;
    const encrypted = original.value.slice();
    // Set the encrypted flag bit in both local and central headers.
    encrypted[6] = encrypted[6]! | 0x01;
    const eocd = encrypted.length - 22;
    const centralOffset =
      encrypted[eocd + 16]! |
      (encrypted[eocd + 17]! << 8) |
      (encrypted[eocd + 18]! << 16) |
      (encrypted[eocd + 19]! << 24);
    encrypted[centralOffset + 8] = encrypted[centralOffset + 8]! | 0x01;
    const refused = readArchive(encrypted);
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('encrypted-entry');

    const unsupported = original.value.slice();
    unsupported[8] = 14; // LZMA method in local header
    unsupported[centralOffset + 10] = 14;
    const method = readArchive(unsupported);
    expect(method.ok).toBe(false);
    if (!method.ok) expect(method.error.code).toBe('unsupported-compression');
  });
});
