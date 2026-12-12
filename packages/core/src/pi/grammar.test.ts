import { describe, expect, it } from 'vitest';

import type { KnownPathTree } from '../security/own-data.js';
import { scanJsonGrammar, type JsonGrammarOptions } from './grammar.js';

function failure(text: string, options?: JsonGrammarOptions) {
  const result = scanJsonGrammar(text, options);
  if (result.ok) {
    throw new Error('expected a grammar refusal');
  }
  return result.error;
}

function facts(text: string, options?: JsonGrammarOptions) {
  const result = scanJsonGrammar(text, options);
  if (!result.ok) {
    throw new Error(`unexpected refusal ${result.error.code}`);
  }
  return result.facts;
}

describe('scanJsonGrammar syntax', () => {
  it('reports the top-level discriminant without materializing the payload', () => {
    expect(facts('{"type":"message","message":{"role":"user"}}').discriminant).toBe('message');
    expect(facts('{"a":1,"type":"compaction"}').discriminant).toBe('compaction');
    expect(facts('{"type":5}').discriminant).toBeNull();
    expect(facts('[{"type":"message"}]').isObject).toBe(false);
    expect(facts('"just a string"').isObject).toBe(false);
  });

  it('accepts JSON whitespace and complete scalars', () => {
    expect(facts(' \t\r\n{"a": [1, true, false, null, "x"]}\n ').isObject).toBe(true);
    expect(facts('null').isObject).toBe(false);
  });

  it.each([
    '{"a":1,}',
    '{"a":}',
    '{"a" 1}',
    '{a:1}',
    '[1,]',
    '[01]',
    '{"a":+1}',
    '{"a":.5}',
    '{"a":1.}',
    '{"a":1e}',
    '{"a":"unterminated}',
    '{"a":"bad\\escape"}',
    '{"a":"\\u12"}',
    '{"a":1} trailing',
    '{"a":nullx}',
  ])('refuses malformed JSON %s', (text) => {
    expect(failure(text).code).toBe('MalformedJson');
  });

  it('refuses raw control characters inside strings', () => {
    expect(failure('{"a":"line\nbreak"}').code).toBe('MalformedJson');
  });
});

describe('scanJsonGrammar duplicate and prohibited keys', () => {
  it('refuses exact and escaped-equivalent duplicate names', () => {
    const exact = failure('{"type":"a","type":"b"}', { knownPaths: { type: true } });
    expect(exact.code).toBe('DuplicateKey');
    expect(exact.path).toEqual(['type']);

    const escaped = failure('{"type":"a","\\u0074ype":"b"}', {
      knownPaths: { type: true },
    });
    expect(escaped.code).toBe('DuplicateKey');
    expect(escaped.path).toEqual(['type']);

    const nested = failure('{"a":{"b":1,"\\u0062":2}}');
    expect(nested.code).toBe('DuplicateKey');
    expect(nested.path).toEqual(['*', '*']);
  });

  it('refuses prohibited own keys at every depth by fixed name', () => {
    const root = failure('{"constructor":1}');
    expect(root.code).toBe('UnsafeObjectKey');
    expect(root.path).toEqual(['constructor']);
    expect(root.detail).toBe('prohibited-own-key');

    const nested = failure('{"a":{"constructor":1}}');
    expect(nested.code).toBe('UnsafeObjectKey');
    expect(nested.path).toEqual(['*', 'constructor']);

    const hidden = failure('{"a":{"b":1,"prototype":2}}');
    expect(hidden.code).toBe('UnsafeObjectKey');
    expect(hidden.path).toEqual(['*', 'prototype']);

    const proto = failure('{"__proto__":1}');
    expect(proto.code).toBe('UnsafeObjectKey');
  });

  it('refuses escaped prohibited key spellings', () => {
    const escaped = failure('{"\\u005f\\u005fproto__":1}');
    expect(escaped.code).toBe('UnsafeObjectKey');
    expect(escaped.path).toEqual(['__proto__']);

    const constructor = failure('{"a":{"\\u0063onstructor":1}}');
    expect(constructor.code).toBe('UnsafeObjectKey');
    expect(constructor.path).toEqual(['*', 'constructor']);
  });

  it('refuses a duplicate that could hide a prohibited key', () => {
    // The duplicate is refused first, so a later prohibited member cannot be
    // silently collapsed by JSON.parse.
    const result = failure('{"a":1,"a":{"constructor":2}}');
    expect(result.code).toBe('DuplicateKey');
  });
});

describe('scanJsonGrammar bounds', () => {
  it('enforces depth exactly', () => {
    expect(failure('{"a":{"b":1}}', { budget: { maxDepth: 1 } }).code).toBe('DepthLimitExceeded');
    expect(facts('{"a":{"b":1}}', { budget: { maxDepth: 2 } }).isObject).toBe(true);
  });

  it('enforces node count exactly', () => {
    expect(failure('{"a":1}', { budget: { maxNodes: 1 } }).code).toBe('NodeLimitExceeded');
    expect(facts('{"a":1}', { budget: { maxNodes: 2 } }).isObject).toBe(true);
  });

  it('enforces object entries, array length, strings and keys exactly', () => {
    expect(failure('{"a":1}', { budget: { maxObjectEntries: 0 } }).code).toBe(
      'CollectionLimitExceeded',
    );
    expect(facts('{"a":1}', { budget: { maxObjectEntries: 1 } }).isObject).toBe(true);

    expect(failure('[1]', { budget: { maxArrayLength: 0 } }).code).toBe('CollectionLimitExceeded');
    expect(facts('[1]', { budget: { maxArrayLength: 1 } }).isObject).toBe(false);

    expect(failure('{"a":"ab"}', { budget: { maxStringLength: 1 } }).code).toBe(
      'StringLimitExceeded',
    );
    expect(facts('{"a":"ab"}', { budget: { maxStringLength: 2 } }).isObject).toBe(true);

    expect(failure('{"ab":1}', { budget: { maxKeyLength: 1 } }).code).toBe('StringLimitExceeded');
    expect(facts('{"ab":1}', { budget: { maxKeyLength: 2 } }).isObject).toBe(true);
  });

  it('counts decoded string length, not source escapes', () => {
    expect(facts('{"a":"\\u00e9"}', { budget: { maxStringLength: 1 } }).isObject).toBe(true);
    expect(failure('{"a":"\\u00e9"}', { budget: { maxStringLength: 0 } }).code).toBe(
      'StringLimitExceeded',
    );
  });

  it('enforces the numeric token length exactly', () => {
    expect(facts('{"a":12345}', { budget: { maxNumericTokenLength: 5 } }).isObject).toBe(true);
    expect(failure('{"a":12345}', { budget: { maxNumericTokenLength: 4 } }).code).toBe(
      'NumberTokenLimitExceeded',
    );
  });

  it('rejects an impossible depth override', () => {
    expect(() => scanJsonGrammar('{}', { budget: { maxDepth: 1000 } })).toThrow(RangeError);
  });
});

describe('scanJsonGrammar numeric token collection', () => {
  it('collects exact source tokens with safe paths and no conversion', () => {
    const schema: KnownPathTree = { a: true, b: { '*': true } };
    const result = facts('{"a":1.0,"b":[1e2,9007199254740993],"unknown":-0.5}', {
      collectNumbers: true,
      knownPaths: schema,
    });
    expect(result.numbers).toEqual([
      { raw: '1.0', path: ['a'] },
      { raw: '1e2', path: ['b', 0] },
      { raw: '9007199254740993', path: ['b', 1] },
      { raw: '-0.5', path: ['*'] },
    ]);
  });

  it('does not convert numbers when collection is off', () => {
    expect(facts('{"n":9007199254740993}').numbers).toEqual([]);
  });
});
