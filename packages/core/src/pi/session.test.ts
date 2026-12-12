import { describe, expect, it } from 'vitest';

import { formatPiSessionError } from './errors.js';
import { utf8ByteLength } from './text.js';
import {
  decodePiSession,
  encodePiSession,
  type PiKnownEntry,
  type PiSessionCodecOptions,
  type PiOpaqueEntry,
} from './session.js';

// Core tests have no Node ambient types. The codec itself is I/O-free; this one
// test imports a builtin only to read the accepted reference fixture bytes.
// @ts-expect-error - one test-only Node builtin, never imported by product code.
const { readFileSync } = await import('node:fs');

const repositoryRoot = new URL('../../../../', import.meta.url);

function fixture(relativePath: string): string {
  const text: unknown = readFileSync(new URL(relativePath, repositoryRoot), 'utf8');
  if (typeof text !== 'string') {
    throw new Error('expected fixture text');
  }
  return text;
}

const REFERENCE = fixture('fixtures/pi/session.jsonl');

const HEADER_LINE =
  '{"type":"session","version":3,"id":"22222222-2222-4222-8222-222222222222","timestamp":"2026-12-03T12:00:00.000Z","cwd":"/home/example/sample-workspace"}';

const HEADER_OBJECT = {
  type: 'session',
  version: 3,
  id: '22222222-2222-4222-8222-222222222222',
  timestamp: '2026-12-03T12:00:00.000Z',
  cwd: '/home/example/sample-workspace',
} as const;

const MESSAGE_LINE =
  '{"type":"message","id":"e00000002","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":[{"type":"text","text":"hello"}]}}';

function sessionWith(...lines: string[]): string {
  return `${[HEADER_LINE, ...lines].join('\n')}\n`;
}

function knownMessage(extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    type: 'message',
    id: 'e1',
    parentId: null,
    timestamp: '2026-12-03T12:00:02.000Z',
    message: { role: 'user', content: 'x' },
    ...extra,
  };
}

/** Count every JSON value in `value`, matching the grammar/own-data node rule. */
function countNodes(value: unknown): number {
  if (value === null || typeof value !== 'object') {
    return 1;
  }
  if (Array.isArray(value)) {
    return 1 + value.reduce<number>((sum, item) => sum + countNodes(item), 0);
  }
  return (
    1 +
    Object.values(value as Record<string, unknown>).reduce<number>(
      (sum, item) => sum + countNodes(item),
      0,
    )
  );
}

function decodeValue(text: string, options?: PiSessionCodecOptions) {
  const result = decodePiSession(text, options);
  if (!result.ok) {
    throw new Error(`unexpected decode refusal ${result.error.code}`);
  }
  return result.value;
}

function decodeError(text: string, options?: PiSessionCodecOptions) {
  const result = decodePiSession(text, options);
  if (result.ok) {
    throw new Error('expected a decode refusal');
  }
  return result.error;
}

function encodeValue(document: unknown, options?: PiSessionCodecOptions): string {
  const result = encodePiSession(document, options);
  if (!result.ok) {
    throw new Error(`unexpected encode refusal ${result.error.code}`);
  }
  return result.value;
}

function encodeError(document: unknown, options?: PiSessionCodecOptions) {
  const result = encodePiSession(document, options);
  if (result.ok) {
    throw new Error('expected an encode refusal');
  }
  return result.error;
}

function expectOpaque(entry: PiKnownEntry | PiOpaqueEntry): PiOpaqueEntry {
  expect(entry.kind).toBe('opaque');
  return entry as PiOpaqueEntry;
}

function expectKnown(entry: PiKnownEntry | PiOpaqueEntry): PiKnownEntry {
  expect(entry.kind).toBe('known');
  return entry as PiKnownEntry;
}

describe('reference session round trip', () => {
  it('decodes the matched Pi 1.8.0 session and re-encodes identical bytes', () => {
    const document = decodeValue(REFERENCE);
    expect(document.header.version).toBe(3);
    expect(document.entries).toHaveLength(16);
    expect(document.entries.filter((entry) => entry.kind === 'known')).toHaveLength(10);
    expect(document.entries.filter((entry) => entry.kind === 'opaque')).toHaveLength(6);
    expect(encodeValue(document)).toBe(REFERENCE);
  });

  it('retains usage totals, compaction tokensBefore and tool argument tokens', () => {
    const document = decodeValue(REFERENCE);
    const assistant = expectKnown(document.entries[2] as PiKnownEntry);
    const message = (
      assistant.value as unknown as {
        message: {
          usage: { totalTokens: number };
          content: ReadonlyArray<{ type: string; arguments?: { token?: number } }>;
        };
      }
    ).message;
    expect(message.usage.totalTokens).toBe(1440);
    const toolCall = message.content.find((block) => block.type === 'toolCall');
    expect(toolCall?.arguments?.token).toBe(42);

    const compaction = expectKnown(document.entries[14] as PiKnownEntry);
    expect((compaction.value as unknown as { tokensBefore: number }).tokensBefore).toBe(32768);
  });

  it('pins the known entry kinds observed in the matched evidence', () => {
    const document = decodeValue(REFERENCE);
    const knownTypes = document.entries
      .filter((entry): entry is PiKnownEntry => entry.kind === 'known')
      .map((entry) => entry.type);
    expect(new Set(knownTypes)).toEqual(
      new Set(['message', 'model_change', 'thinking_level_change', 'compaction']),
    );
  });

  it('keeps interleaved unknown record kinds opaque and in order', () => {
    const document = decodeValue(REFERENCE);
    const custom = expectOpaque(document.entries[9] as PiOpaqueEntry);
    expect(custom.raw).toContain('"type":"custom"');
    const usage = expectOpaque(document.entries[11] as PiOpaqueEntry);
    expect(usage.raw).toContain('"type":"usage"');
    expect(encodeValue(document)).toBe(REFERENCE);
  });

  it('accepts CRLF and an optional final newline, and emits canonical LF', () => {
    const withoutFinalNewline = REFERENCE.slice(0, -1);
    expect(decodeValue(withoutFinalNewline).entries).toHaveLength(16);
    const crlf = REFERENCE.replaceAll('\n', '\r\n');
    const document = decodeValue(crlf);
    expect(encodeValue(document)).toBe(REFERENCE);

    const finalCrOnly = decodeValue(`${HEADER_LINE}\r`);
    expect(encodeValue(finalCrOnly)).toBe(`${HEADER_LINE}\n`);
  });

  it('treats trailing CR bytes as the line terminator on opaque lines', () => {
    const custom = '{"type":"custom","n":1}';
    for (const ending of ['\r', '\r\r', '\r\n', '\r\r\n']) {
      const document = decodeValue(`${HEADER_LINE}\n${custom}${ending}`);
      expect(expectOpaque(document.entries[0] as PiOpaqueEntry).raw).toBe(custom);
      expect(encodeValue(document)).toBe(`${HEADER_LINE}\n${custom}\n`);
    }
  });
});

describe('known and unknown fields on known entries', () => {
  it('round-trips nested safe unknown fields and header extensions', () => {
    const headerWithExtension = HEADER_LINE.replace(
      '"cwd":"/home/example/sample-workspace"',
      '"cwd":"/home/example/sample-workspace","extra":{"a":1}',
    );
    const messageLine =
      '{"type":"message","id":"e00000002","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"hello"},"ext":{"nested":{"safe":1.5,"count":3}}}';
    const text = `${headerWithExtension}\n${messageLine}\n`;
    const document = decodeValue(text);
    expect(encodeValue(document)).toBe(text);
  });

  it('round-trips safe integer and decimal extension values', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"safeInt":9007199254740991,"safeDecimal":0.0012}';
    const document = decodeValue(sessionWith(line));
    expect(encodeValue(document)).toBe(sessionWith(line));
  });
});

describe('numeric representability', () => {
  it.each([
    ['1e400', 'overflow'],
    ['1e-400', 'underflow'],
    ['0.1000000000000000055511151231257827', 'precision'],
    ['-0', 'negative-zero'],
    ['9007199254740992', 'unsafe-integer'],
  ])('refuses known-entry token %s as %s at line 2 / *', (token, detail) => {
    const line = `{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"n":${token}}`;
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('UnrepresentableNumber');
    expect(error.line).toBe(2);
    expect(error.path).toEqual(['*']);
    expect(error.detail).toBe(detail);
  });

  it('reports a nested extension path safely', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"ext":{"n":1e400}}';
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('UnrepresentableNumber');
    expect(error.path).toEqual(['*', '*']);
    expect(error.detail).toBe('overflow');
  });

  it('checks header extensions at line 1 with safe paths', () => {
    const unsafe = HEADER_LINE.replace(
      '"cwd":"/home/example/sample-workspace"',
      '"cwd":"/home/example/sample-workspace","n":9007199254740993',
    );
    expect(decodeError(`${unsafe}\n`)).toMatchObject({
      code: 'UnrepresentableNumber',
      line: 1,
      path: ['*'],
      detail: 'unsafe-integer',
    });

    const overflow = HEADER_LINE.replace(
      '"cwd":"/home/example/sample-workspace"',
      '"cwd":"/home/example/sample-workspace","ext":{"n":1e400}',
    );
    expect(decodeError(`${overflow}\n`)).toMatchObject({
      code: 'UnrepresentableNumber',
      line: 1,
      path: ['*', '*'],
      detail: 'overflow',
    });
  });

  it('preserves the same unsafe integer in an opaque raw line', () => {
    const custom = '{"type":"custom","customType":"fixture.number","n":9007199254740993}';
    const text = sessionWith(custom);
    const document = decodeValue(text);
    const opaque = expectOpaque(document.entries[0] as PiOpaqueEntry);
    expect(opaque.raw).toBe(custom);
    expect(encodeValue(document)).toBe(text);
  });

  it('refuses the same unsafe integer in a known extension at line 2 and safe path', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"n":9007199254740993}';
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('UnrepresentableNumber');
    expect(error.line).toBe(2);
    expect(error.path).toEqual(['*']);
    expect(error.detail).toBe('unsafe-integer');
  });
});

describe('header and entry dispatch refusals', () => {
  it('requires a first-line session header', () => {
    expect(decodeError(`${MESSAGE_LINE}\n`).code).toBe('MissingHeader');
    expect(decodeError(sessionWith(HEADER_LINE)).code).toBe('MisplacedHeader');
  });

  it.each([
    ['2', 'older-version'],
    ['4', 'newer-version'],
    ['3.5', 'invalid-version'],
  ])('refuses version %s as %s', (version, detail) => {
    const header = HEADER_LINE.replace('"version":3', `"version":${version}`);
    const error = decodeError(`${header}\n`);
    expect(error.code).toBe('UnsupportedSessionVersion');
    expect(error.line).toBe(1);
    expect(error.detail).toBe(detail);
  });

  it('refuses a missing version and an invalid header shape', () => {
    const missing = HEADER_LINE.replace('"version":3,', '');
    const missingError = decodeError(`${missing}\n`);
    expect(missingError.code).toBe('UnsupportedSessionVersion');
    expect(missingError.detail).toBe('missing');

    const badShape = HEADER_LINE.replace('"id":"22222222-2222-4222-8222-222222222222",', '');
    expect(decodeError(`${badShape}\n`).code).toBe('InvalidHeader');
  });

  it('refuses a malformed known entry instead of demoting it to opaque', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user"}}';
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('InvalidEntry');
    expect(error.line).toBe(2);
  });

  it('refuses a duplicate discriminant, including an escaped spelling', () => {
    const duplicate =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"type":"message"}';
    const error = decodeError(sessionWith(duplicate));
    expect(error.code).toBe('DuplicateKey');
    expect(error.line).toBe(2);
    expect(error.path).toEqual(['type']);

    const escaped =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"\\u0074ype":"message"}';
    expect(decodeError(sessionWith(escaped)).code).toBe('DuplicateKey');
  });

  it('refuses a nested duplicate that could hide an unsafe key', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x","content":"y"}}';
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('DuplicateKey');
    // The discriminant-only first pass masks keys below the top level.
    expect(error.path).toEqual(['*', '*']);
  });
});

describe('document-level typed refusals and diagnostics', () => {
  it('refuses empty and non-string input as whole-operation errors', () => {
    expect(decodeError('')).toMatchObject({ code: 'EmptyInput', line: 0 });
    expect(decodeError(42 as unknown as string)).toMatchObject({
      code: 'InvalidInput',
      line: 0,
      detail: 'not-a-string',
    });
  });

  it('refuses a missing string discriminant on the header or an entry', () => {
    expect(decodeError('{"a":1}\n')).toMatchObject({
      code: 'NoDiscriminant',
      line: 1,
      path: ['type'],
    });
    expect(decodeError(sessionWith('{"a":1}'))).toMatchObject({
      code: 'NoDiscriminant',
      line: 2,
      path: ['type'],
    });
  });

  it('renders fixed codes, line and safe path without input snippets', () => {
    const secret = 'super-secret-token';
    const line = `{"type":"custom","${secret}":1,"${secret}":2}`;
    const error = decodeError(sessionWith(line));
    expect(error).toMatchObject({ code: 'DuplicateKey', line: 2, path: ['*'] });
    const rendered = formatPiSessionError(error);
    expect(rendered).toContain('DuplicateKey at line 2 /*');
    expect(rendered).not.toContain(secret);
    expect(rendered).not.toContain('custom');
  });
});

describe('unsafe object keys', () => {
  it('refuses the unknown-record fixture at line 2 /constructor', () => {
    const text = fixture('fixtures/contracts/session/invalid/unsafe-object-key.jsonl');
    const error = decodeError(text);
    expect(error.code).toBe('UnsafeObjectKey');
    expect(error.line).toBe(2);
    expect(error.path).toEqual(['constructor']);
    expect(error.detail).toBe('prohibited-own-key');
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses a top-level own %s in an unknown record',
    (key) => {
      const line = `{"type":"custom","${key}":1}`;
      const error = decodeError(sessionWith(line));
      expect(error.code).toBe('UnsafeObjectKey');
      expect(error.line).toBe(2);
      expect(error.path).toEqual([key]);
    },
  );

  it('refuses an escaped prohibited key spelling', () => {
    const error = decodeError(sessionWith('{"type":"custom","\\u005f\\u005fproto__":1}'));
    expect(error.code).toBe('UnsafeObjectKey');
    expect(error.line).toBe(2);
    expect(error.path).toEqual(['__proto__']);
  });

  it.each(['__proto__', 'constructor', 'prototype'])('refuses own %s at depth', (key) => {
    const line = `{"type":"custom","customType":"fixture.unsafe","nested":{"${key}":1}}`;
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('UnsafeObjectKey');
    expect(error.line).toBe(2);
  });

  it('refuses an unsafe key in a known nested entry field', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x","constructor":1}}';
    const error = decodeError(sessionWith(line));
    expect(error.code).toBe('UnsafeObjectKey');
    expect(error.line).toBe(2);
  });
});

describe('bounds, lines and bytes', () => {
  it('enforces the entry limit with a 1-based line', () => {
    const custom = '{"type":"custom","n":1}';
    const error = decodeError(sessionWith(custom, custom), { budget: { maxEntries: 2 } });
    expect(error.code).toBe('EntryLimitExceeded');
    expect(error.line).toBe(3);
  });

  it('enforces exact total and line byte limits, including multibyte text', () => {
    const custom = `{"type":"custom","note":"${'é'.repeat(100)}"}`;
    const text = sessionWith(custom);
    const lineBytes = utf8ByteLength(custom);
    const totalBytes = utf8ByteLength(text);
    expect(utf8ByteLength('é')).toBe(2);
    expect(lineBytes).toBeGreaterThan(utf8ByteLength(HEADER_LINE));

    expect(
      decodeValue(text, { budget: { maxTotalBytes: totalBytes, maxLineBytes: lineBytes } }),
    ).toBeDefined();
    expect(decodeError(text, { budget: { maxTotalBytes: totalBytes - 1 } }).code).toBe(
      'TotalByteLimitExceeded',
    );
    expect(decodeError(text, { budget: { maxLineBytes: lineBytes - 1 } }).code).toBe(
      'LineByteLimitExceeded',
    );
  });

  it('refuses an empty intermediate line', () => {
    const text = `${HEADER_LINE}\n\n${MESSAGE_LINE}\n`;
    const error = decodeError(text);
    expect(error.code).toBe('EmptyLine');
    expect(error.line).toBe(2);
  });

  it('enforces the depth limit through the shared grammar', () => {
    const error = decodeError(sessionWith(MESSAGE_LINE), { budget: { maxDepth: 2 } });
    expect(error.code).toBe('DepthLimitExceeded');
  });

  it('enforces the exact node limit in both directions', () => {
    const nodes = countNodes(JSON.parse(MESSAGE_LINE));
    expect(nodes).toBeGreaterThan(1);
    expect(
      decodeValue(sessionWith(MESSAGE_LINE), { budget: { maxNodes: nodes } }).entries,
    ).toHaveLength(1);
    expect(decodeError(sessionWith(MESSAGE_LINE), { budget: { maxNodes: nodes - 1 } }).code).toBe(
      'NodeLimitExceeded',
    );

    const entry = decodeValue(sessionWith(MESSAGE_LINE)).entries[0] as PiKnownEntry;
    const document = { header: HEADER_OBJECT, entries: [entry] };
    expect(encodeValue(document, { budget: { maxNodes: nodes } })).toBe(sessionWith(MESSAGE_LINE));
    const error = encodeError(document, { budget: { maxNodes: nodes - 1 } });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('NodeLimitExceeded');
  });

  it('enforces the exact depth limit in both directions', () => {
    const line =
      '{"type":"message","id":"e1","parentId":null,"timestamp":"2026-12-03T12:00:02.000Z","message":{"role":"user","content":"x"},"ext":{"a":{"b":1}}}';
    const text = sessionWith(line);
    const value = JSON.parse(line) as Record<string, unknown>;
    const document = {
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    };
    expect(decodeError(text, { budget: { maxDepth: 2 } }).code).toBe('DepthLimitExceeded');
    const encodeDepth = encodeError(document, { budget: { maxDepth: 2 } });
    expect(encodeDepth.code).toBe('OwnDataRefused');
    expect(encodeDepth.cause?.code).toBe('DepthLimitExceeded');
    expect(decodeValue(text, { budget: { maxDepth: 3 } }).entries).toHaveLength(1);
    expect(encodeValue(document, { budget: { maxDepth: 3 } })).toBe(text);
  });

  it('enforces the exact string limit on encode', () => {
    const content = 'x'.repeat(200);
    const value = knownMessage({ message: { role: 'user', content } });
    const text = sessionWith(JSON.stringify(value));
    const document = {
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    };
    expect(encodeValue(document, { budget: { maxStringLength: 200 } })).toBe(text);
    const error = encodeError(document, { budget: { maxStringLength: 199 } });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.line).toBe(2);
    expect(error.cause?.code).toBe('StringLimitExceeded');
  });

  it('accepts the exact multibyte line and total byte limits on encode', () => {
    const custom = `{"type":"custom","note":"${'é'.repeat(100)}"}`;
    const document = {
      header: HEADER_OBJECT,
      entries: [{ kind: 'opaque', raw: custom }],
    };
    const full = `${HEADER_LINE}\n${custom}\n`;
    const lineBytes = utf8ByteLength(custom);
    const totalBytes = utf8ByteLength(full);
    expect(lineBytes).toBeGreaterThan(utf8ByteLength(HEADER_LINE));
    expect(
      encodeValue(document, { budget: { maxLineBytes: lineBytes, maxTotalBytes: totalBytes } }),
    ).toBe(full);
    expect(encodeError(document, { budget: { maxLineBytes: lineBytes - 1 } }).code).toBe(
      'LineByteLimitExceeded',
    );
    expect(encodeError(document, { budget: { maxTotalBytes: totalBytes - 1 } }).code).toBe(
      'TotalByteLimitExceeded',
    );
  });
});

describe('encode normalization and serialization safety', () => {
  it('never invokes a header getter', () => {
    let calls = 0;
    const document = {
      get header() {
        calls += 1;
        return HEADER_OBJECT;
      },
      entries: [],
    };
    const error = encodeError(document);
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('AccessorProperty');
    expect(calls).toBe(0);
  });

  it('never invokes an own toJSON hook', () => {
    let calls = 0;
    const value = {
      type: 'message',
      id: 'e1',
      parentId: null,
      timestamp: '2026-12-03T12:00:02.000Z',
      message: { role: 'user', content: 'x' },
      toJSON() {
        calls += 1;
        return { hijacked: true };
      },
    };
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('UnsupportedValue');
    expect(calls).toBe(0);
  });

  it('never invokes an inherited serialization hook', () => {
    let calls = 0;
    const prototype = {
      toJSON() {
        calls += 1;
        return { hijacked: true };
      },
    };
    const value = Object.assign(Object.create(prototype) as Record<string, unknown>, {
      type: 'message',
      id: 'e1',
      parentId: null,
      timestamp: '2026-12-03T12:00:02.000Z',
      message: { role: 'user', content: 'x' },
    });
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('ExoticObject');
    expect(calls).toBe(0);
  });

  it('refuses unsafe integers and negative zero on encode', () => {
    const base = {
      type: 'message',
      id: 'e1',
      parentId: null,
      timestamp: '2026-12-03T12:00:02.000Z',
      message: { role: 'user', content: 'x' },
    };
    const negativeZero = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value: { ...base, n: -0 } }],
    });
    expect(negativeZero.code).toBe('UnrepresentableNumber');
    expect(negativeZero.line).toBe(2);
    expect(negativeZero.detail).toBe('negative-zero');

    const unsafeInteger = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value: { ...base, n: 2 ** 53 } }],
    });
    expect(unsafeInteger.code).toBe('UnrepresentableNumber');
    expect(unsafeInteger.detail).toBe('unsafe-integer');
  });

  it.each([Number.NaN, Infinity, -Infinity])('refuses non-finite input %s on encode', (value) => {
    const message = decodeValue(sessionWith(MESSAGE_LINE)).entries[0];
    if (message?.kind !== 'known') {
      throw new Error('expected a known message');
    }
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ ...message, value: { ...message.value, privateField: value } }],
    });
    expect(error).toMatchObject({
      code: 'UnrepresentableNumber',
      line: 2,
      path: ['*'],
      detail: 'overflow',
    });
  });

  it('refuses a header version that would not decode', () => {
    const error = encodeError({ header: { ...HEADER_OBJECT, version: 4 }, entries: [] });
    expect(error.code).toBe('UnsupportedSessionVersion');
    expect(error.detail).toBe('newer-version');
  });

  it('emits a header-only session with one final LF', () => {
    expect(encodeValue({ header: HEADER_OBJECT, entries: [] })).toBe(`${HEADER_LINE}\n`);
  });

  it('enforces encode total, line and entry limits', () => {
    const headerOnly = `${HEADER_LINE}\n`;
    const totalBytes = utf8ByteLength(headerOnly);
    expect(
      encodeValue(
        { header: HEADER_OBJECT, entries: [] },
        { budget: { maxTotalBytes: totalBytes } },
      ),
    ).toBe(headerOnly);
    expect(
      encodeError(
        { header: HEADER_OBJECT, entries: [] },
        { budget: { maxTotalBytes: totalBytes - 1 } },
      ).code,
    ).toBe('TotalByteLimitExceeded');

    const longCustom = `{"type":"custom","note":"${'é'.repeat(100)}"}`;
    const lineError = encodeError(
      { header: HEADER_OBJECT, entries: [{ kind: 'opaque', raw: longCustom }] },
      { budget: { maxLineBytes: utf8ByteLength(HEADER_LINE) } },
    );
    expect(lineError.code).toBe('LineByteLimitExceeded');
    expect(lineError.line).toBe(2);

    const entryError = encodeError(
      {
        header: HEADER_OBJECT,
        entries: [
          { kind: 'opaque', raw: '{"type":"custom","n":1}' },
          { kind: 'opaque', raw: '{"type":"custom","n":2}' },
        ],
      },
      { budget: { maxEntries: 2 } },
    );
    expect(entryError.code).toBe('EntryLimitExceeded');
    expect(entryError.line).toBe(3);
  });

  it('refuses unrepresentable numbers in header extensions', () => {
    const error = encodeError({
      header: { ...HEADER_OBJECT, ext: { n: 2 ** 53 } },
      entries: [],
    });
    expect(error).toMatchObject({
      code: 'UnrepresentableNumber',
      line: 1,
      path: ['*', '*'],
      detail: 'unsafe-integer',
    });
  });

  it('refuses a nested unsafe integer in a known extension', () => {
    const value = knownMessage({ ext: { deep: { n: 2 ** 53 } } });
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    });
    expect(error).toMatchObject({
      code: 'UnrepresentableNumber',
      line: 2,
      path: ['*', '*', '*'],
      detail: 'unsafe-integer',
    });
  });

  it('never invokes a throwing getter in a header payload', () => {
    let calls = 0;
    const header: Record<string, unknown> = { ...HEADER_OBJECT };
    Object.defineProperty(header, 'ext', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter invoked');
      },
    });
    const error = encodeError({ header, entries: [] });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('AccessorProperty');
    expect(error.line).toBe(1);
    expect(calls).toBe(0);
  });

  it('never invokes a throwing getter in a known extension', () => {
    let calls = 0;
    const ext: Record<string, unknown> = {};
    Object.defineProperty(ext, 'boom', {
      enumerable: true,
      get() {
        calls += 1;
        throw new Error('getter invoked');
      },
    });
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value: knownMessage({ ext }) }],
    });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('AccessorProperty');
    expect(error.line).toBe(2);
    expect(calls).toBe(0);
  });

  it('refuses a callable property without invoking it', () => {
    let calls = 0;
    const value = knownMessage({
      hook: () => {
        calls += 1;
        return 'invoked';
      },
    });
    const error = encodeError({
      header: HEADER_OBJECT,
      entries: [{ kind: 'known', type: 'message', value }],
    });
    expect(error.code).toBe('OwnDataRefused');
    expect(error.cause?.code).toBe('UnsupportedValue');
    expect(error.cause?.detail).toBe('function');
    expect(error.line).toBe(2);
    expect(calls).toBe(0);
  });
});

describe('opaque encode validation', () => {
  const opaque = (raw: string) => ({ header: HEADER_OBJECT, entries: [{ kind: 'opaque', raw }] });

  it('re-emits a safe unknown line only when it is still opaque', () => {
    const custom = '{"type":"custom","customType":"fixture","counters":{"n":9007199254740993}}';
    expect(encodeValue(opaque(custom))).toBe(sessionWith(custom));
  });

  it('refuses a header or known entry masquerading as opaque', () => {
    expect(encodeError(opaque(HEADER_LINE)).code).toBe('InvalidOpaqueRecord');
    expect(encodeError(opaque(HEADER_LINE)).detail).toBe('header-type');
    expect(encodeError(opaque(MESSAGE_LINE)).detail).toBe('known-type');
  });

  it('refuses malformed, duplicate, unsafe and non-object opaque lines', () => {
    expect(encodeError(opaque('{"type":"custom",}')).code).toBe('MalformedJson');
    expect(encodeError(opaque('{"type":"custom","type":"custom"}')).code).toBe('DuplicateKey');
    expect(encodeError(opaque('{"type":"custom","constructor":1}')).code).toBe('UnsafeObjectKey');
    expect(encodeError(opaque('[1,2,3]')).detail).toBe('not-object');
    expect(encodeError(opaque('{"custom":1}')).detail).toBe('no-discriminant');
  });

  it('refuses an embedded line break in an opaque raw line', () => {
    const error = encodeError(opaque('{"type":"custom"}\n{"type":"custom"}'));
    expect(error.code).toBe('InvalidOpaqueRecord');
  });

  it('refuses a caller-supplied opaque raw line that ends in CR', () => {
    const error = encodeError(opaque('{"type":"custom","n":1}\r'));
    expect(error.code).toBe('InvalidOpaqueRecord');
    expect(error.detail).toBe('line-terminator');
  });

  it('preserves opaque numeric token text without JavaScript conversion', () => {
    const custom = '{"type":"custom","spellings":[1.0,1e2,-0,9007199254740993,1e400]}';
    const document = decodeValue(sessionWith(custom));
    expect(expectOpaque(document.entries[0] as PiOpaqueEntry).raw).toBe(custom);
    expect(encodeValue(document)).toBe(sessionWith(custom));
  });
});
