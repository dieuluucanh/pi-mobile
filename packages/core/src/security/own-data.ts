import { resolveSecurityBudget, type SecurityBudget } from './budget.js';
import {
  createDiagnostic,
  type SecurityDetailToken,
  type SecurityDiagnostic,
} from './diagnostics.js';
import { appendSafePath, UNKNOWN_PATH_SEGMENT, type SafePath } from './paths.js';

/**
 * Fresh, inert JSON-shaped output values. Records are null-prototype objects
 * with own data descriptors; arrays are fresh ordinary arrays.
 */
export type NormalizedRecord = { readonly [key: string]: NormalizedValue };
export type NormalizedArray = readonly NormalizedValue[];
export type NormalizedValue = null | boolean | number | string | NormalizedArray | NormalizedRecord;

/**
 * Trusted schema-location tree for diagnostic masking.
 *
 * Each key declares a schema location. `true` marks a known leaf whose
 * descendants are not declared; a nested object declares deeper locations.
 * The `*` slot declares the schema for every array element. A location is
 * known only when the whole ancestor chain is declared, so a familiar key at
 * an unknown location stays masked.
 */
export type KnownPathTree = { readonly [key: string]: KnownPathTree | true };

/** Schema slot used for every array element. */
export const ARRAY_ELEMENT_SCHEMA_KEY = '*';

export interface NormalizeOptions {
  readonly budget?: Partial<SecurityBudget>;
  /**
   * Trusted schema-location tree used for diagnostic paths. When absent every
   * object key is treated as unknown and masked as `*`. Array indices are
   * structural and are retained; object keys under them still need a `*`
   * declaration to be known.
   */
  readonly knownPaths?: KnownPathTree;
}

export type NormalizeResult =
  | { readonly ok: true; readonly value: NormalizedValue }
  | { readonly ok: false; readonly error: SecurityDiagnostic };

const FORBIDDEN_OWN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const MAX_ARRAY_INDEX = 4_294_967_294;

const INDEX_KEY_PATTERN = /^(?:0|[1-9][0-9]*)$/;

type Step =
  | { readonly ok: true; readonly value: NormalizedValue }
  | { readonly ok: false; readonly error: SecurityDiagnostic };

interface NormalizeState {
  readonly budget: SecurityBudget;
  readonly stack: Set<object>;
  nodes: number;
}

interface KnownNode {
  readonly known: boolean;
  readonly child: KnownPathTree | undefined;
}

function knownChild(node: KnownPathTree | undefined, key: string): KnownNode {
  if (node === undefined || !Object.prototype.hasOwnProperty.call(node, key)) {
    return { known: false, child: undefined };
  }
  const value = node[key];
  if (value === undefined) {
    return { known: false, child: undefined };
  }
  return value === true ? { known: true, child: undefined } : { known: true, child: value };
}

function ok(value: NormalizedValue): Step {
  return { ok: true, value };
}

function fail(
  code: Parameters<typeof createDiagnostic>[0],
  path: SafePath,
  detail?: SecurityDetailToken,
): Step {
  return { ok: false, error: createDiagnostic(code, path, detail) };
}

function hasOwnValueDescriptor(descriptor: PropertyDescriptor): boolean {
  return Object.prototype.hasOwnProperty.call(descriptor, 'value');
}

function accessorDetail(descriptor: PropertyDescriptor): SecurityDetailToken {
  if (descriptor.get !== undefined) {
    return 'getter';
  }
  if (descriptor.set !== undefined) {
    return 'setter';
  }
  return 'accessor';
}

function arrayIndexFromOwnKey(name: string): number | undefined {
  if (!INDEX_KEY_PATTERN.test(name)) {
    return undefined;
  }
  const index = Number(name);
  return Number.isSafeInteger(index) && index >= 0 && index <= MAX_ARRAY_INDEX ? index : undefined;
}

/** True for a normalized record, or an equivalent hand-built plain record. */
export function isNormalizedRecord(value: unknown): value is NormalizedRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const prototype = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
}

/**
 * Normalize one inert JSON-shaped input into fresh arrays and null-prototype
 * records using only own data descriptors.
 *
 * Refused (typed diagnostic, never a partial value):
 * - any own `__proto__`, `constructor` or `prototype` key at any depth;
 * - accessors (their getters/setters are never invoked);
 * - cycles, exotic prototypes, subclass/cross-realm arrays, symbol keys,
 *   sparse arrays, extra array keys or a non-data/non-numeric own `length`;
 * - non-finite numbers, `undefined`, functions, symbols and bigints;
 * - input exceeding the depth, node, collection, key or string budgets.
 *
 * Inputs are treated as serialized data. This helper reflects own descriptors
 * only and is not a promise about the safety of inspecting live Proxy traps.
 */
export function normalizeOwnData(input: unknown, options: NormalizeOptions = {}): NormalizeResult {
  const budget = resolveSecurityBudget(options.budget);
  const state: NormalizeState = {
    budget,
    stack: new Set<object>(),
    nodes: 0,
  };
  const step = normalizeValue(input, [], 0, options.knownPaths, state);
  return step.ok ? { ok: true, value: step.value } : { ok: false, error: step.error };
}

function normalizeValue(
  value: unknown,
  path: SafePath,
  depth: number,
  schema: KnownPathTree | undefined,
  state: NormalizeState,
): Step {
  if (depth > state.budget.maxDepth) {
    return fail('DepthLimitExceeded', path);
  }
  state.nodes += 1;
  if (state.nodes > state.budget.maxNodes) {
    return fail('NodeLimitExceeded', path);
  }

  if (value === null) {
    return ok(null);
  }

  switch (typeof value) {
    case 'boolean':
      return ok(value);
    case 'number':
      return Number.isFinite(value)
        ? ok(value)
        : fail('UnsupportedValue', path, 'non-finite-number');
    case 'string':
      return value.length > state.budget.maxStringLength
        ? fail('StringLimitExceeded', path)
        : ok(value);
    case 'undefined':
      return fail('UnsupportedValue', path, 'undefined');
    case 'function':
      return fail('UnsupportedValue', path, 'function');
    case 'symbol':
      return fail('UnsupportedValue', path, 'symbol');
    case 'bigint':
      return fail('UnsupportedValue', path, 'bigint');
    case 'object':
      return normalizeObject(value as Reflectable, path, depth, schema, state);
    default:
      return fail('UnsupportedValue', path);
  }
}

type Reflectable = Record<string, unknown> | readonly unknown[];

function normalizeObject(
  value: Reflectable,
  path: SafePath,
  depth: number,
  schema: KnownPathTree | undefined,
  state: NormalizeState,
): Step {
  if (state.stack.has(value)) {
    return fail('Cycle', path);
  }
  state.stack.add(value);
  try {
    return Array.isArray(value)
      ? normalizeArray(value, path, depth, schema, state)
      : normalizeRecord(value as Record<string, unknown>, path, depth, schema, state);
  } finally {
    state.stack.delete(value);
  }
}

function normalizeArray(
  value: readonly unknown[],
  path: SafePath,
  depth: number,
  schema: KnownPathTree | undefined,
  state: NormalizeState,
): Step {
  const budget = state.budget;

  if (Object.getPrototypeOf(value) !== Array.prototype) {
    return fail('ExoticObject', path, 'prototype');
  }

  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, 'length');
  if (lengthDescriptor === undefined || !hasOwnValueDescriptor(lengthDescriptor)) {
    return fail('ExoticObject', path, 'array-length-descriptor');
  }
  const lengthValue: unknown = lengthDescriptor.value as unknown;
  if (typeof lengthValue !== 'number' || !Number.isSafeInteger(lengthValue) || lengthValue < 0) {
    return fail('ExoticObject', path, 'array-length-descriptor');
  }
  const length = lengthValue;

  const names = Object.getOwnPropertyNames(value);

  if (names.length > budget.maxArrayLength + 1) {
    return fail('CollectionLimitExceeded', path, 'array-length');
  }

  for (const name of names) {
    if (name !== 'length' && name.length > budget.maxKeyLength) {
      return fail('StringLimitExceeded', path, 'key-length');
    }
  }

  for (const name of names) {
    if (FORBIDDEN_OWN_KEYS.has(name)) {
      return fail(
        'UnsafeObjectKey',
        appendSafePath(path, name, budget.maxPathSegments),
        'prohibited-own-key',
      );
    }
  }

  if (Object.getOwnPropertySymbols(value).length > 0) {
    return fail(
      'ExoticObject',
      appendSafePath(path, UNKNOWN_PATH_SEGMENT, budget.maxPathSegments),
      'symbol-key',
    );
  }

  if (length > budget.maxArrayLength) {
    return fail('CollectionLimitExceeded', path, 'array-length');
  }

  for (const name of names) {
    if (name === 'length') {
      continue;
    }
    const index = arrayIndexFromOwnKey(name);
    if (index === undefined || index >= length) {
      return fail(
        'ExoticObject',
        appendSafePath(path, UNKNOWN_PATH_SEGMENT, budget.maxPathSegments),
        'array-extra-key',
      );
    }
  }

  const element = knownChild(schema, ARRAY_ELEMENT_SCHEMA_KEY);
  const result: NormalizedValue[] = [];
  for (let index = 0; index < length; index += 1) {
    const childPath = appendSafePath(path, index, budget.maxPathSegments);
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    if (descriptor === undefined) {
      return fail('ExoticObject', childPath, 'sparse-array');
    }
    if (!hasOwnValueDescriptor(descriptor)) {
      return fail('AccessorProperty', childPath, accessorDetail(descriptor));
    }
    const step = normalizeValue(
      descriptor.value as unknown,
      childPath,
      depth + 1,
      element.child,
      state,
    );
    if (!step.ok) {
      return step;
    }
    result.push(step.value);
  }
  return ok(result);
}

function normalizeRecord(
  value: Record<string, unknown>,
  path: SafePath,
  depth: number,
  schema: KnownPathTree | undefined,
  state: NormalizeState,
): Step {
  const budget = state.budget;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) {
    return fail('ExoticObject', path, 'prototype');
  }

  if (Object.getOwnPropertySymbols(value).length > 0) {
    return fail(
      'ExoticObject',
      appendSafePath(path, UNKNOWN_PATH_SEGMENT, budget.maxPathSegments),
      'symbol-key',
    );
  }

  const names = Object.getOwnPropertyNames(value);

  for (const name of names) {
    if (name.length > budget.maxKeyLength) {
      return fail('StringLimitExceeded', path, 'key-length');
    }
  }

  for (const name of names) {
    if (FORBIDDEN_OWN_KEYS.has(name)) {
      return fail(
        'UnsafeObjectKey',
        appendSafePath(path, name, budget.maxPathSegments),
        'prohibited-own-key',
      );
    }
  }

  if (names.length > budget.maxObjectEntries) {
    return fail('CollectionLimitExceeded', path, 'object-entries');
  }

  const result: Record<string, NormalizedValue> = Object.create(null) as Record<
    string,
    NormalizedValue
  >;

  for (const name of names) {
    const descriptor = Object.getOwnPropertyDescriptor(value, name);
    if (descriptor === undefined) {
      continue;
    }
    const keyInfo = knownChild(schema, name);
    const keySegment = keyInfo.known ? name : UNKNOWN_PATH_SEGMENT;
    const childPath = appendSafePath(path, keySegment, budget.maxPathSegments);
    if (!hasOwnValueDescriptor(descriptor)) {
      return fail('AccessorProperty', childPath, accessorDetail(descriptor));
    }
    const step = normalizeValue(
      descriptor.value as unknown,
      childPath,
      depth + 1,
      keyInfo.child,
      state,
    );
    if (!step.ok) {
      return step;
    }
    Object.defineProperty(result, name, {
      value: step.value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }

  return ok(result);
}
