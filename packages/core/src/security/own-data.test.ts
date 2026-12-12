import { describe, expect, it } from 'vitest';

import {
  DEFAULT_SECURITY_BUDGET,
  formatDiagnostic,
  normalizeOwnData,
  resolveSecurityBudget,
  type NormalizedRecord,
  type NormalizedValue,
  type NormalizeResult,
  type SecurityDiagnostic,
} from '@pi-mobile/core';

function expectFailure(result: NormalizeResult, code: string, ruleId: string): SecurityDiagnostic {
  if (result.ok) {
    throw new Error(`expected refusal ${code}, received a normalized value`);
  }
  expect(result.error.code).toBe(code);
  expect(result.error.ruleId).toBe(ruleId);
  return result.error;
}

function normalizedRecord(result: NormalizeResult): NormalizedRecord {
  if (!result.ok) {
    throw new Error(`unexpected refusal ${result.error.code}`);
  }
  const value: NormalizedValue = result.value;
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('expected a normalized record');
  }
  return value as NormalizedRecord;
}

describe('normalizeOwnData', () => {
  it('builds fresh null-prototype records and fresh arrays', () => {
    const input = { name: 'pi', nested: { list: [1, true, null, 'x'] } };
    const result = normalizeOwnData(input);
    const record = normalizedRecord(result);

    expect(record).not.toBe(input);
    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(record['name']).toBe('pi');

    const nested = record['nested'];
    if (typeof nested !== 'object' || nested === null || Array.isArray(nested)) {
      throw new Error('expected nested record');
    }
    expect(Object.getPrototypeOf(nested)).toBeNull();
    const list = nested['list'];
    expect(Array.isArray(list)).toBe(true);
    expect(list).toEqual([1, true, null, 'x']);
    if (Array.isArray(list)) {
      expect(list).not.toBe(input.nested.list);
    }

    input.nested.list.push(2);
    expect(list).toEqual([1, true, null, 'x']);
  });

  it('copies own data only and ignores Object.prototype members', () => {
    const result = normalizeOwnData({ own: 1 });
    const record = normalizedRecord(result);
    expect(Object.prototype.hasOwnProperty.call(record, 'own')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(record, 'toString')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(record, 'constructor')).toBe(false);
  });

  it('refuses custom prototypes instead of inheriting data', () => {
    const prototype = { inherited: 'not-copied' };
    const input = Object.create(prototype) as Record<string, unknown>;
    input['own'] = 1;
    const error = expectFailure(normalizeOwnData(input), 'ExoticObject', 'own-data.exotic');
    expect(error.detail).toBe('prototype');
  });

  it.each(['__proto__', 'constructor', 'prototype'])(
    'refuses own prohibited key %s at any depth, including ignored fields',
    (key) => {
      const input = JSON.parse(`{"known":{"${key}":1},"other":2}`) as Record<string, unknown>;
      const result = normalizeOwnData(input, { knownPaths: { known: true } });
      const error = expectFailure(result, 'UnsafeObjectKey', 'own-data.unsafe-key');
      expect(error.detail).toBe('prohibited-own-key');
      expect(formatDiagnostic(error)).toContain(key);
    },
  );

  it('refuses getters without invoking them', () => {
    let getterCalls = 0;
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, 'danger', {
      enumerable: true,
      configurable: true,
      get() {
        getterCalls += 1;
        return 'secret';
      },
    });

    const error = expectFailure(
      normalizeOwnData(input, { knownPaths: { danger: true } }),
      'AccessorProperty',
      'own-data.accessor',
    );
    expect(error.detail).toBe('getter');
    expect(getterCalls).toBe(0);
  });

  it('refuses setters without invoking them', () => {
    let setterCalls = 0;
    const input: Record<string, unknown> = {};
    Object.defineProperty(input, 'danger', {
      enumerable: true,
      configurable: true,
      set(_value: unknown) {
        setterCalls += 1;
      },
    });

    const error = expectFailure(normalizeOwnData(input), 'AccessorProperty', 'own-data.accessor');
    expect(error.detail).toBe('setter');
    expect(setterCalls).toBe(0);
  });

  it('refuses cycles', () => {
    const input: Record<string, unknown> = {};
    input['self'] = input;
    const error = expectFailure(
      normalizeOwnData(input, { knownPaths: { self: true } }),
      'Cycle',
      'own-data.cycle',
    );
    expect(error.path).toEqual(['self']);
  });

  it('refuses exotic objects and non-data values', () => {
    expect(
      expectFailure(normalizeOwnData(new Date()), 'ExoticObject', 'own-data.exotic').detail,
    ).toBe('prototype');
    expect(
      expectFailure(normalizeOwnData(new Map()), 'ExoticObject', 'own-data.exotic').detail,
    ).toBe('prototype');
    expect(
      expectFailure(
        normalizeOwnData(() => 1),
        'UnsupportedValue',
        'own-data.unsupported-value',
      ).detail,
    ).toBe('function');
    expect(
      expectFailure(normalizeOwnData(undefined), 'UnsupportedValue', 'own-data.unsupported-value')
        .detail,
    ).toBe('undefined');
    expect(
      expectFailure(normalizeOwnData(Symbol('x')), 'UnsupportedValue', 'own-data.unsupported-value')
        .detail,
    ).toBe('symbol');
    expect(
      expectFailure(normalizeOwnData(10n), 'UnsupportedValue', 'own-data.unsupported-value').detail,
    ).toBe('bigint');
    expect(
      expectFailure(normalizeOwnData(Number.NaN), 'UnsupportedValue', 'own-data.unsupported-value')
        .detail,
    ).toBe('non-finite-number');
    expect(
      expectFailure(
        normalizeOwnData(Number.POSITIVE_INFINITY),
        'UnsupportedValue',
        'own-data.unsupported-value',
      ).detail,
    ).toBe('non-finite-number');
  });

  it('refuses symbol keys, sparse arrays and extra array keys', () => {
    const symbolKeyed: Record<PropertyKey, unknown> = {};
    symbolKeyed[Symbol('x')] = 1;
    expect(
      expectFailure(normalizeOwnData(symbolKeyed), 'ExoticObject', 'own-data.exotic').detail,
    ).toBe('symbol-key');

    const sparse: unknown[] = [1];
    sparse[2] = 3;
    expect(expectFailure(normalizeOwnData(sparse), 'ExoticObject', 'own-data.exotic').detail).toBe(
      'sparse-array',
    );

    const extra: unknown[] = [1];
    (extra as unknown as Record<string, unknown>)['extra'] = 2;
    expect(expectFailure(normalizeOwnData(extra), 'ExoticObject', 'own-data.exotic').detail).toBe(
      'array-extra-key',
    );

    const forbiddenOnArray: unknown[] = [1];
    Object.defineProperty(forbiddenOnArray, 'constructor', { value: 1, enumerable: true });
    expect(
      expectFailure(normalizeOwnData(forbiddenOnArray), 'UnsafeObjectKey', 'own-data.unsafe-key')
        .detail,
    ).toBe('prohibited-own-key');
  });

  it('enforces exact depth, node, collection and string budgets', () => {
    expect(normalizeOwnData({ a: 1 }, { budget: { maxDepth: 1 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData({ a: 1 }, { budget: { maxDepth: 0 }, knownPaths: { a: true } }),
        'DepthLimitExceeded',
        'own-data.budget.depth',
      ).path,
    ).toEqual(['a']);

    expect(normalizeOwnData([1], { budget: { maxNodes: 2 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData(1, { budget: { maxNodes: 0 } }),
        'NodeLimitExceeded',
        'own-data.budget.nodes',
      ).path,
    ).toEqual([]);
    expect(
      expectFailure(
        normalizeOwnData([1], { budget: { maxNodes: 1 } }),
        'NodeLimitExceeded',
        'own-data.budget.nodes',
      ).path,
    ).toEqual([0]);

    expect(normalizeOwnData({ a: 1, b: 2 }, { budget: { maxObjectEntries: 2 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData({ a: 1, b: 2 }, { budget: { maxObjectEntries: 1 } }),
        'CollectionLimitExceeded',
        'own-data.budget.collection',
      ).detail,
    ).toBe('object-entries');

    expect(normalizeOwnData([1, 2], { budget: { maxArrayLength: 2 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData([1, 2], { budget: { maxArrayLength: 1 } }),
        'CollectionLimitExceeded',
        'own-data.budget.collection',
      ).detail,
    ).toBe('array-length');

    expect(normalizeOwnData('abcd', { budget: { maxStringLength: 4 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData('abcd', { budget: { maxStringLength: 3 } }),
        'StringLimitExceeded',
        'own-data.budget.string',
      ).path,
    ).toEqual([]);
  });

  it('masks unknown ancestors as * and keeps schema-known keys', () => {
    const input = { arbitraryKey: { deeperKey: 1 } };

    const masked = expectFailure(
      normalizeOwnData(input, { budget: { maxDepth: 1 } }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(masked.path).toEqual(['*', '*']);

    const known = expectFailure(
      normalizeOwnData(input, {
        budget: { maxDepth: 1 },
        knownPaths: { arbitraryKey: true },
      }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(known.path).toEqual(['arbitraryKey', '*']);
  });

  it('keeps a familiar key masked at an unknown schema location', () => {
    const knownPaths = { known: true };
    const error = expectFailure(
      normalizeOwnData({ unknown: { known: 1 } }, { budget: { maxDepth: 1 }, knownPaths }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(error.path).toEqual(['*', '*']);
  });

  it('uses a schema-location tree for array elements and preserves prohibited endpoints', () => {
    const knownPaths = { known: { '*': { deeper: true } } };
    expect(
      normalizeOwnData({ known: [{ deeper: 1 }] }, { budget: { maxDepth: 3 }, knownPaths }).ok,
    ).toBe(true);

    const depth = expectFailure(
      normalizeOwnData({ known: [{ deeper: 1 }] }, { budget: { maxDepth: 2 }, knownPaths }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(depth.path).toEqual(['known', 0, 'deeper']);

    const elementLeaf = expectFailure(
      normalizeOwnData(
        { known: [{ mystery: 1 }] },
        { budget: { maxDepth: 2 }, knownPaths: { known: { '*': true } } },
      ),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(elementLeaf.path).toEqual(['known', 0, '*']);

    const forbidden = expectFailure(
      normalizeOwnData({ known: { constructor: 1 } }, { knownPaths: { known: true } }),
      'UnsafeObjectKey',
      'own-data.unsafe-key',
    );
    expect(forbidden.path).toEqual(['known', 'constructor']);
    expect(forbidden.detail).toBe('prohibited-own-key');
  });

  it('refuses subclass and custom-prototype arrays', () => {
    class SubArray extends Array<number> {}
    expect(
      expectFailure(normalizeOwnData(new SubArray(1)), 'ExoticObject', 'own-data.exotic').detail,
    ).toBe('prototype');

    const array = [1];
    Object.setPrototypeOf(array, { custom: true });
    expect(expectFailure(normalizeOwnData(array), 'ExoticObject', 'own-data.exotic').detail).toBe(
      'prototype',
    );
  });

  it('bounds object and array key lengths exactly', () => {
    const exactKey = 'k'.repeat(DEFAULT_SECURITY_BUDGET.maxKeyLength);
    expect(normalizeOwnData({ [exactKey]: 1 }).ok).toBe(true);

    const longKey = 'k'.repeat(DEFAULT_SECURITY_BUDGET.maxKeyLength + 1);
    const recordError = expectFailure(
      normalizeOwnData({ [longKey]: 1 }),
      'StringLimitExceeded',
      'own-data.budget.string',
    );
    expect(recordError.detail).toBe('key-length');

    const array: unknown[] = [1];
    (array as unknown as Record<string, unknown>)[longKey] = 2;
    const arrayError = expectFailure(
      normalizeOwnData(array),
      'StringLimitExceeded',
      'own-data.budget.string',
    );
    expect(arrayError.detail).toBe('key-length');
  });

  it('never includes arbitrary keys or values in diagnostics', () => {
    const secret = 'super-secret-value-123';
    const input = { [secret]: { [secret]: { [secret]: 1 } } };
    const error = expectFailure(
      normalizeOwnData(input, { budget: { maxDepth: 1 } }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    const rendered = formatDiagnostic(error);
    expect(rendered).not.toContain(secret);
    expect(rendered.length).toBeLessThanOrEqual(DEFAULT_SECURITY_BUDGET.maxDiagnosticLength);
    expect(error.path.every((segment) => segment === '*')).toBe(true);
  });

  it('bounds and marks truncated diagnostic text', () => {
    const error: SecurityDiagnostic = {
      code: 'DepthLimitExceeded',
      ruleId: 'own-data.budget.depth',
      path: ['known'],
    };
    const rendered = formatDiagnostic(error, resolveSecurityBudget({ maxDiagnosticLength: 12 }));
    expect(rendered.length).toBeLessThanOrEqual(12);
    expect(rendered.endsWith('[TRUNCATED]')).toBe(true);
  });

  it('rejects invalid budget overrides loudly', () => {
    expect(() => resolveSecurityBudget({ maxDepth: -1 })).toThrow(RangeError);
    expect(() => resolveSecurityBudget({ maxNodes: 1.5 })).toThrow(RangeError);
    expect(() => resolveSecurityBudget({ maxDepth: Number.NaN })).toThrow(RangeError);
    expect(() => resolveSecurityBudget({ maxStringLength: -0 })).not.toThrow();
  });

  it('refuses accessors on array elements without invoking them', () => {
    let getterCalls = 0;
    let setterCalls = 0;
    const withGetter: unknown[] = [1];
    Object.defineProperty(withGetter, '1', {
      enumerable: true,
      configurable: true,
      get() {
        getterCalls += 1;
        return 'secret';
      },
    });
    Object.defineProperty(withGetter, '2', {
      enumerable: true,
      configurable: true,
      set(_value: unknown) {
        setterCalls += 1;
      },
    });

    const getterError = expectFailure(
      normalizeOwnData(withGetter),
      'AccessorProperty',
      'own-data.accessor',
    );
    expect(getterError.path).toEqual([1]);
    expect(getterError.detail).toBe('getter');

    const withSetter: unknown[] = [1];
    Object.defineProperty(withSetter, '1', {
      enumerable: true,
      configurable: true,
      set(_value: unknown) {
        setterCalls += 1;
      },
    });
    const setterError = expectFailure(
      normalizeOwnData(withSetter),
      'AccessorProperty',
      'own-data.accessor',
    );
    expect(setterError.path).toEqual([1]);
    expect(setterError.detail).toBe('setter');
    expect(getterCalls).toBe(0);
    expect(setterCalls).toBe(0);
  });

  it('refuses a cycle that passes through an array', () => {
    const list: unknown[] = [];
    list.push({ nested: list });
    const error = expectFailure(normalizeOwnData(list), 'Cycle', 'own-data.cycle');
    expect(error.path).toEqual([0, '*']);
  });

  it('names prohibited keys in unknown branches and array elements', () => {
    const unknownBranch = JSON.parse('{"__proto__":1}') as Record<string, unknown>;
    const branchError = expectFailure(
      normalizeOwnData({ unknownBranch }),
      'UnsafeObjectKey',
      'own-data.unsafe-key',
    );
    expect(branchError.path).toEqual(['*', '__proto__']);
    expect(branchError.detail).toBe('prohibited-own-key');

    const element = JSON.parse('{"constructor":1}') as Record<string, unknown>;
    const elementError = expectFailure(
      normalizeOwnData([element], { knownPaths: { '*': true } }),
      'UnsafeObjectKey',
      'own-data.unsafe-key',
    );
    expect(elementError.path).toEqual([0, 'constructor']);

    const nonEnumerable: Record<string, unknown> = {};
    Object.defineProperty(nonEnumerable, 'prototype', {
      value: 'hidden',
      enumerable: false,
      configurable: true,
    });
    const hiddenError = expectFailure(
      normalizeOwnData({ known: nonEnumerable }, { knownPaths: { known: true } }),
      'UnsafeObjectKey',
      'own-data.unsafe-key',
    );
    expect(hiddenError.path).toEqual(['known', 'prototype']);
  });

  it('refuses an accessor nested below a known path and counts zero invocations', () => {
    let calls = 0;
    const nested: Record<string, unknown> = {};
    Object.defineProperty(nested, 'leaf', {
      enumerable: true,
      configurable: true,
      get() {
        calls += 1;
        return 'secret';
      },
    });
    const error = expectFailure(
      normalizeOwnData(
        { known: { nested } },
        { knownPaths: { known: { nested: { leaf: true } } } },
      ),
      'AccessorProperty',
      'own-data.accessor',
    );
    expect(error.path).toEqual(['known', 'nested', 'leaf']);
    expect(calls).toBe(0);
  });

  it('accepts null-prototype records built from own data only', () => {
    const input = Object.create(null) as Record<string, unknown>;
    input['own'] = { nested: [1] };
    const record = normalizedRecord(normalizeOwnData(input));
    expect(Object.getPrototypeOf(record)).toBeNull();
    expect(Object.prototype.hasOwnProperty.call(record, 'own')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(record, 'toString')).toBe(false);
  });

  it('enforces just-under, exact and over key and string lengths', () => {
    const justUnder = 'k'.repeat(DEFAULT_SECURITY_BUDGET.maxKeyLength - 1);
    const exact = 'k'.repeat(DEFAULT_SECURITY_BUDGET.maxKeyLength);
    const over = 'k'.repeat(DEFAULT_SECURITY_BUDGET.maxKeyLength + 1);
    expect(normalizeOwnData({ [justUnder]: 1 }).ok).toBe(true);
    expect(normalizeOwnData({ [exact]: 1 }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData({ [over]: 1 }),
        'StringLimitExceeded',
        'own-data.budget.string',
      ).detail,
    ).toBe('key-length');

    const exactString = 'x'.repeat(DEFAULT_SECURITY_BUDGET.maxStringLength);
    const overString = 'x'.repeat(DEFAULT_SECURITY_BUDGET.maxStringLength + 1);
    expect(normalizeOwnData(exactString).ok).toBe(true);
    expect(
      expectFailure(normalizeOwnData(overString), 'StringLimitExceeded', 'own-data.budget.string')
        .detail,
    ).toBeUndefined();
  });

  it('bounds a deep diagnostic path to the path-segment budget', () => {
    const input = { a: { b: { c: { d: 1 } } } };
    const error = expectFailure(
      normalizeOwnData(input, {
        budget: { maxDepth: 2, maxPathSegments: 2 },
        knownPaths: { a: { b: { c: { d: true } } } },
      }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(error.path).toEqual(['a', '*']);
    expect(error.path.length).toBeLessThanOrEqual(2);

    const longPath = expectFailure(
      normalizeOwnData(input, {
        budget: { maxDepth: 3, maxPathSegments: 8 },
        knownPaths: { a: { b: { c: { d: true } } } },
      }),
      'DepthLimitExceeded',
      'own-data.budget.depth',
    );
    expect(longPath.path).toEqual(['a', 'b', 'c', 'd']);
    expect(formatDiagnostic(longPath, resolveSecurityBudget({ maxPathSegments: 3 }))).toBe(
      'own-data.budget.depth at /a/b/*',
    );
  });

  it('leaks neither sibling keys nor values from a prohibited-key diagnostic', () => {
    const secretValue = 'super-secret-value-123';
    const input = JSON.parse(`{"harmless":1,"constructor":"${secretValue}"}`) as Record<
      string,
      unknown
    >;
    const error = expectFailure(normalizeOwnData(input), 'UnsafeObjectKey', 'own-data.unsafe-key');
    const rendered = formatDiagnostic(error);
    expect(rendered).toContain('constructor');
    expect(rendered).not.toContain(secretValue);
    expect(rendered).not.toContain('harmless');
    expect(error).not.toHaveProperty('value');
  });

  it('counts nodes for arrays, records and scalars exactly', () => {
    expect(normalizeOwnData([{ a: 1 }], { budget: { maxNodes: 3 } }).ok).toBe(true);
    expect(
      expectFailure(
        normalizeOwnData([{ a: 1 }], { budget: { maxNodes: 2 } }),
        'NodeLimitExceeded',
        'own-data.budget.nodes',
      ).path,
    ).toEqual([0, '*']);
  });
});
