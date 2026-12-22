import { describe, expect, it } from 'vitest';

import memoryFixture from '../../../../fixtures/contracts/memory/valid/memory.json';
import {
  type ContractError,
  type ContractResult,
  type MemoryRecordDocument,
  parseMemoryDocument,
} from '../contracts/index.js';
import {
  MEMORY_DOCUMENT_MAX_BYTES,
  MEMORY_FRONTMATTER_MAX_BYTES,
  MEMORY_FRONTMATTER_MAX_LINES,
  decodeMemoryDocument,
  encodeMemoryDocument,
  memoryLogicalPath,
  parseMemoryLogicalPath,
} from './codec.js';

function okValue<T>(result: ContractResult<T>): T {
  if (!result.ok) {
    throw new Error(`unexpected refusal ${result.error.code}`);
  }
  return result.value;
}

function errorOf<T>(result: ContractResult<T>): ContractError {
  if (result.ok) {
    throw new Error('expected a refusal, received a value');
  }
  return result.error;
}

function record(overrides: Partial<MemoryRecordDocument> = {}): MemoryRecordDocument {
  return okValue(parseMemoryDocument({ ...memoryFixture, ...overrides }));
}

function roundTrip(document: MemoryRecordDocument): MemoryRecordDocument {
  return okValue(decodeMemoryDocument(encodeMemoryDocument(document)));
}

describe('memory document codec', () => {
  it('round-trips the reviewed memory contract fixture', () => {
    const fixture = okValue(parseMemoryDocument(memoryFixture));
    const encoded = encodeMemoryDocument(fixture);
    expect(encoded.startsWith('---\n')).toBe(true);
    expect(encoded).toContain('\n---\n');
    const decoded = okValue(decodeMemoryDocument(encoded));
    expect(decoded).toEqual(fixture);
    expect(encodeMemoryDocument(decoded)).toBe(encoded);
  });

  it('preserves the body verbatim, including Markdown, ---, colons and whitespace', () => {
    const bodies = [
      '  # Heading\n\nkey: value\nUnicode: héllo 🎉\n trailing  \n',
      '---\ntitle: not a second document\n---\n',
      '\n\nleading blank lines and a trailing newline\n',
      'no trailing newline',
      'windows\r\nline endings\r\n',
      '',
    ];
    for (const body of bodies) {
      expect(roundTrip(record({ body })).body).toBe(body);
    }
  });

  it('round-trips ambiguous strings by quoting only when needed', () => {
    const tricky = [
      'true',
      'false',
      'null',
      '123',
      '0.8',
      '-1',
      'a: b',
      'a #b',
      '#hash',
      ' leading',
      'trailing ',
      'line\nbreak',
      'tab\there',
      'quote"dq',
      "single'q",
      '[]',
      '{}',
      '---',
      'memory: x',
      'héllo 🎉',
      '- item',
    ];
    for (const title of tricky) {
      expect(roundTrip(record({ title })).title).toBe(title);
    }
    const extensions = { empty: '', nullValue: null, number: 1, boolean: true, text: 'a: b' };
    const withExtensions = roundTrip(record({ extensions }));
    expect(withExtensions.extensions).toEqual(extensions);
  });

  it('omits an absent sessionId and keeps an explicit null', () => {
    const fixture = okValue(parseMemoryDocument(memoryFixture));
    const { sessionId: _omitted, ...provenance } = fixture.provenance;
    const absent = record({ provenance });
    expect(encodeMemoryDocument(absent)).not.toContain('sessionId');

    const explicitNull = record({ provenance: { ...provenance, sessionId: null } });
    const encoded = encodeMemoryDocument(explicitNull);
    expect(encoded).toContain('sessionId: null');
    expect(roundTrip(explicitNull).provenance.sessionId).toBeNull();
  });

  it('sorts extensions keys and is deterministic', () => {
    const document = record({ extensions: { z: 'last', a: 'first', n: 1, b: true } });
    const encoded = encodeMemoryDocument(document);
    expect(encoded.indexOf('  a:')).toBeLessThan(encoded.indexOf('  z:'));
    const decoded = okValue(decodeMemoryDocument(encoded));
    expect(encodeMemoryDocument(decoded)).toBe(encoded);
    expect(decoded).toEqual(document);
  });

  it('round-trips empty tags and empty extensions', () => {
    const document = record({ tags: [], extensions: {} });
    expect(decodeMemoryDocument(encodeMemoryDocument(document))).toEqual({
      ok: true,
      value: document,
    });
  });

  it('rejects a missing opener or closer', () => {
    expect(decodeMemoryDocument('id: mem-0001\n---\nbody').ok).toBe(false);
    expect(decodeMemoryDocument('\n---\nid: mem-0001\n---\nbody').ok).toBe(false);
    expect(decodeMemoryDocument('---\nid: mem-0001\nbody').ok).toBe(false);
  });

  it('rejects duplicate keys', () => {
    const error = errorOf(decodeMemoryDocument('---\nid: mem-0001\nid: mem-0002\n---\n'));
    expect(error.code).toBe('InvalidDocument');
    expect(error.detail).toBe('duplicate');
  });

  it('rejects anchors, aliases, tags, block scalars, flow collections and comments', () => {
    const unsupported = [
      '---\nid: &anchor mem-0001\n---\n',
      '---\nid: *anchor\n---\n',
      '---\nid: !!str mem-0001\n---\n',
      '---\nid: mem-0001\ntitle: |\n  block\n---\n',
      '---\nid: mem-0001\ntitle: >\n  folded\n---\n',
      '---\nid: mem-0001\ntags: [a, b]\n---\n',
      '---\nid: mem-0001\nextensions: { a: b }\n---\n',
      '---\n# comment\nid: mem-0001\n---\n',
      '---\nid: mem-0001 # inline comment\n---\n',
      '---\nid:\tmem-0001\n---\n',
      '---\nid: mem-0001\n\tkind: fact\n---\n',
    ];
    for (const text of unsupported) {
      expect(decodeMemoryDocument(text).ok, text).toBe(false);
    }
  });

  it('rejects over-limit frontmatter bytes and lines before parsing', () => {
    const longValue = 'a'.repeat(MEMORY_FRONTMATTER_MAX_BYTES);
    const byteError = errorOf(decodeMemoryDocument(`---\ntitle: ${longValue}\n---\n`));
    expect(byteError.code).toBe('InvalidDocument');
    expect(byteError.detail).toBe('length');
    expect(byteError.path).toEqual(['frontmatter']);

    const manyLines = Array.from(
      { length: MEMORY_FRONTMATTER_MAX_LINES + 1 },
      (_, index) => `k${index}: v`,
    ).join('\n');
    const lineError = errorOf(decodeMemoryDocument(`---\n${manyLines}\n---\n`));
    expect(lineError.detail).toBe('length');
    expect(lineError.path).toEqual(['frontmatter']);
  });

  it('rejects an over-limit document', () => {
    const body = 'x'.repeat(MEMORY_DOCUMENT_MAX_BYTES);
    const error = errorOf(decodeMemoryDocument(`---\nid: mem-0001\n---\n${body}`));
    expect(error.code).toBe('InvalidDocument');
    expect(error.detail).toBe('length');
    expect(error.path).toEqual([]);
  });

  it('validates the parsed subset through parseMemoryDocument', () => {
    const badConfidence = [
      '---',
      'id: mem-0001',
      'kind: fact',
      'scope:',
      '  kind: global',
      'title: T',
      'provenance:',
      '  source: user',
      '  createdAt: 2026-12-10T00:00:00.000Z',
      'tags: []',
      'confidence: 2',
      'pinned: false',
      '---',
      'body',
    ].join('\n');
    const error = errorOf(decodeMemoryDocument(badConfidence));
    expect(error.code).toBe('InvalidDocument');
    expect(error.path).toEqual(['confidence']);

    const badScope = badConfidence.replace('  kind: global', '  kind: nowhere');
    expect(errorOf(decodeMemoryDocument(badScope)).path).toEqual(['scope']);
  });

  it('maps a record to one logical path and refuses traversal', () => {
    expect(memoryLogicalPath('mem-0001')).toBe('memory/mem-0001.md');
    expect(parseMemoryLogicalPath('memory/mem-0001.md')).toEqual({
      ok: true,
      value: 'mem-0001',
    });

    const refused = [
      'memory/../secrets.md',
      'memory/a/b.md',
      'memory/mem.0001.md',
      'memory/.md',
      'memory/mem-0001.txt',
      '/memory/mem-0001.md',
      'mem-0001.md',
      'memory\\mem-0001.md',
    ];
    for (const path of refused) {
      expect(parseMemoryLogicalPath(path).ok, path).toBe(false);
    }
    expect(() => memoryLogicalPath('../secrets')).toThrow(TypeError);
    expect(() => memoryLogicalPath('a/b')).toThrow(TypeError);
    expect(() => memoryLogicalPath('mem.0001')).toThrow(TypeError);
  });
});
