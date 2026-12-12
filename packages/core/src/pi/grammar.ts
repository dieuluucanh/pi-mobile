import { ARRAY_ELEMENT_SCHEMA_KEY, type KnownPathTree } from '../security/own-data.js';
import { appendSafePath, type SafePath } from '../security/paths.js';
import { resolvePiSessionBudget, type PiSessionBudget } from './budget.js';
import type { PiSessionErrorCode, PiSessionErrorDetail } from './errors.js';

/**
 * One bounded JSON grammar pass shared by decode and encode.
 *
 * The pass validates complete JSON syntax, nesting, node/string/collection
 * limits, duplicate decoded member names (escaped spellings included) and the
 * fixed prohibited own keys at every depth. It never converts a numeric token
 * to a JavaScript number and never materializes a value tree; callers that
 * need a payload run it through `JSON.parse` only after this pass succeeds.
 *
 * For a top-level object the pass also reports the decoded string value of the
 * first `type` member, which is the record discriminant. No other member is
 * interpreted. This is what lets opaque lines be classified without touching
 * their payload.
 */

export interface NumericToken {
  /** Exact source token bytes, never a JavaScript number. */
  readonly raw: string;
  /** Sanitized location, following the caller-declared known-path tree. */
  readonly path: SafePath;
}

export interface JsonGrammarFacts {
  /** True when the top-level JSON value is an object. */
  readonly isObject: boolean;
  /** Decoded top-level `type` string, or `null` when absent/not a string. */
  readonly discriminant: string | null;
  /** Numeric tokens in source order when `collectNumbers` is enabled. */
  readonly numbers: readonly NumericToken[];
}

export interface JsonGrammarOptions {
  readonly budget?: Partial<PiSessionBudget>;
  /**
   * Trusted schema locations for safe paths. Unknown object keys are masked
   * as `*`; the three prohibited names are always reported by name. Array
   * indices are structural and retained.
   */
  readonly knownPaths?: KnownPathTree;
  /** Collect exact numeric token text with safe paths. Default `false`. */
  readonly collectNumbers?: boolean;
}

export type JsonGrammarResult =
  | { readonly ok: true; readonly facts: JsonGrammarFacts }
  | { readonly ok: false; readonly error: JsonGrammarFailure };

export interface JsonGrammarFailure {
  readonly code: PiSessionErrorCode;
  readonly path: SafePath;
  readonly detail?: PiSessionErrorDetail;
}

const PROHIBITED_OWN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const HEX_PATTERN = /^[0-9a-fA-F]{4}$/;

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

class GrammarAbort extends Error {
  readonly failure: JsonGrammarFailure;

  constructor(failure: JsonGrammarFailure) {
    super(failure.code);
    this.failure = failure;
  }
}

interface ScannerState {
  readonly text: string;
  readonly length: number;
  index: number;
  readonly budget: PiSessionBudget;
  readonly knownPaths: KnownPathTree | undefined;
  readonly collectNumbers: boolean;
  readonly numbers: NumericToken[];
  nodes: number;
}

function fail(code: PiSessionErrorCode, path: SafePath, detail?: PiSessionErrorDetail): never {
  throw new GrammarAbort(detail === undefined ? { code, path } : { code, path, detail });
}

/** Scan one line/physical text as a complete JSON value. */
export function scanJsonGrammar(text: string, options: JsonGrammarOptions = {}): JsonGrammarResult {
  const budget = resolvePiSessionBudget(options.budget);
  const state: ScannerState = {
    text,
    length: text.length,
    index: 0,
    budget,
    knownPaths: options.knownPaths,
    collectNumbers: options.collectNumbers === true,
    numbers: [],
    nodes: 0,
  };
  try {
    skipWhitespace(state);
    const rootIsObject = peek(state) === 0x7b; /* { */
    let discriminant: string | null = null;
    if (rootIsObject) {
      enterValue(state, 0, []);
      discriminant = parseObject(state, 0, [], state.knownPaths, true);
    } else {
      parseValue(state, 0, [], state.knownPaths, true);
    }
    skipWhitespace(state);
    if (state.index !== state.length) {
      fail('MalformedJson', [], 'grammar');
    }
    return { ok: true, facts: { isObject: rootIsObject, discriminant, numbers: state.numbers } };
  } catch (error) {
    if (error instanceof GrammarAbort) {
      return { ok: false, error: error.failure };
    }
    throw error;
  }
}

function peek(state: ScannerState): number {
  return state.index < state.length ? state.text.charCodeAt(state.index) : -1;
}

function skipWhitespace(state: ScannerState): void {
  while (state.index < state.length) {
    const code = state.text.charCodeAt(state.index);
    if (code === 0x20 || code === 0x09 || code === 0x0a || code === 0x0d) {
      state.index += 1;
    } else {
      return;
    }
  }
}

function enterValue(state: ScannerState, depth: number, path: SafePath): void {
  if (depth > state.budget.maxDepth) {
    fail('DepthLimitExceeded', path);
  }
  state.nodes += 1;
  if (state.nodes > state.budget.maxNodes) {
    fail('NodeLimitExceeded', path);
  }
}

/**
 * Parse one value. Returns the decoded text when the value is a string and
 * `null` otherwise; only the top-level object uses the return value.
 */
function parseValue(
  state: ScannerState,
  depth: number,
  path: SafePath,
  schema: KnownPathTree | undefined,
  isRoot: boolean,
): string | null {
  enterValue(state, depth, path);
  const code = peek(state);
  switch (code) {
    case 0x7b /* { */:
      return parseObject(state, depth, path, schema, isRoot);
    case 0x5b /* [ */:
      parseArray(state, depth, path, schema);
      return null;
    case 0x22 /* " */:
      return parseString(state, path);
    case 0x74 /* t */:
      expectLiteral(state, 'true', path);
      return null;
    case 0x66 /* f */:
      expectLiteral(state, 'false', path);
      return null;
    case 0x6e /* n */:
      expectLiteral(state, 'null', path);
      return null;
    default:
      parseNumber(state, path);
      return null;
  }
}

function expectLiteral(state: ScannerState, literal: string, path: SafePath): void {
  if (state.text.slice(state.index, state.index + literal.length) !== literal) {
    fail('MalformedJson', path, 'grammar');
  }
  state.index += literal.length;
}

function parseObject(
  state: ScannerState,
  depth: number,
  path: SafePath,
  schema: KnownPathTree | undefined,
  isRoot: boolean,
): string | null {
  state.index += 1; // `{`
  skipWhitespace(state);
  let discriminant: string | null = null;
  const seen = new Set<string>();
  if (peek(state) === 0x7d /* } */) {
    state.index += 1;
    return null;
  }
  for (;;) {
    skipWhitespace(state);
    if (peek(state) !== 0x22 /* " */) {
      fail('MalformedJson', path, 'grammar');
    }
    const key = parseString(state, path);
    if (key.length > state.budget.maxKeyLength) {
      fail('StringLimitExceeded', path, 'key-length');
    }
    const keyInfo = knownChild(schema, key);
    const childPath = appendSafePath(
      path,
      PROHIBITED_OWN_KEYS.has(key) || keyInfo.known ? key : '*',
      Number.MAX_SAFE_INTEGER,
    );
    if (PROHIBITED_OWN_KEYS.has(key)) {
      fail('UnsafeObjectKey', childPath, 'prohibited-own-key');
    }
    if (seen.has(key)) {
      fail('DuplicateKey', childPath, 'duplicate');
    }
    seen.add(key);
    if (seen.size > state.budget.maxObjectEntries) {
      fail('CollectionLimitExceeded', path, 'object-entries');
    }
    skipWhitespace(state);
    if (peek(state) !== 0x3a /* : */) {
      fail('MalformedJson', childPath, 'grammar');
    }
    state.index += 1;
    skipWhitespace(state);
    const stringValue = parseValue(state, depth + 1, childPath, keyInfo.child, false);
    if (isRoot && key === 'type') {
      discriminant = stringValue;
    }
    skipWhitespace(state);
    const next = peek(state);
    if (next === 0x2c /* , */) {
      state.index += 1;
      continue;
    }
    if (next === 0x7d /* } */) {
      state.index += 1;
      return discriminant;
    }
    fail('MalformedJson', childPath, 'grammar');
  }
}

function parseArray(
  state: ScannerState,
  depth: number,
  path: SafePath,
  schema: KnownPathTree | undefined,
): void {
  state.index += 1; // `[`
  skipWhitespace(state);
  if (peek(state) === 0x5d /* ] */) {
    state.index += 1;
    return;
  }
  const element = knownChild(schema, ARRAY_ELEMENT_SCHEMA_KEY);
  let count = 0;
  for (;;) {
    count += 1;
    if (count > state.budget.maxArrayLength) {
      fail('CollectionLimitExceeded', path, 'array-length');
    }
    const childPath = appendSafePath(path, count - 1, Number.MAX_SAFE_INTEGER);
    parseValue(state, depth + 1, childPath, element.child, false);
    skipWhitespace(state);
    const next = peek(state);
    if (next === 0x2c /* , */) {
      state.index += 1;
      skipWhitespace(state);
      continue;
    }
    if (next === 0x5d /* ] */) {
      state.index += 1;
      return;
    }
    fail('MalformedJson', childPath, 'grammar');
  }
}

function parseString(state: ScannerState, path: SafePath): string {
  if (peek(state) !== 0x22 /* " */) {
    fail('MalformedJson', path, 'grammar');
  }
  state.index += 1;
  let result = '';
  for (;;) {
    if (state.index >= state.length) {
      fail('MalformedJson', path, 'grammar');
    }
    if (result.length > state.budget.maxStringLength) {
      // Bound accumulation itself, not only the completed value.
      fail('StringLimitExceeded', path, 'length');
    }
    const code = state.text.charCodeAt(state.index);
    if (code === 0x22 /* " */) {
      state.index += 1;
      if (result.length > state.budget.maxStringLength) {
        fail('StringLimitExceeded', path, 'length');
      }
      return result;
    }
    if (code === 0x5c /* \ */) {
      state.index += 1;
      const escape = peek(state);
      switch (escape) {
        case 0x22:
          result += '"';
          state.index += 1;
          break;
        case 0x5c:
          result += '\\';
          state.index += 1;
          break;
        case 0x2f:
          result += '/';
          state.index += 1;
          break;
        case 0x62:
          result += '\b';
          state.index += 1;
          break;
        case 0x66:
          result += '\f';
          state.index += 1;
          break;
        case 0x6e:
          result += '\n';
          state.index += 1;
          break;
        case 0x72:
          result += '\r';
          state.index += 1;
          break;
        case 0x74:
          result += '\t';
          state.index += 1;
          break;
        case 0x75: {
          const hex = state.text.slice(state.index + 1, state.index + 5);
          if (!HEX_PATTERN.test(hex)) {
            fail('MalformedJson', path, 'grammar');
          }
          result += String.fromCharCode(parseInt(hex, 16));
          state.index += 5;
          break;
        }
        default:
          fail('MalformedJson', path, 'grammar');
      }
      continue;
    }
    if (code < 0x20) {
      fail('MalformedJson', path, 'grammar');
    }
    // Consume a surrogate pair as one append for speed; both halves remain in
    // the decoded string exactly as JSON specifies.
    if (code >= 0xd800 && code <= 0xdbff && state.index + 1 < state.length) {
      const next = state.text.charCodeAt(state.index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        result += state.text.slice(state.index, state.index + 2);
        state.index += 2;
        continue;
      }
    }
    result += state.text[state.index] ?? '';
    state.index += 1;
  }
}

function parseNumber(state: ScannerState, path: SafePath): void {
  const start = state.index;
  if (peek(state) === 0x2d /* - */) {
    state.index += 1;
  }
  const first = peek(state);
  if (first === 0x30 /* 0 */) {
    state.index += 1;
    if (isDigit(peek(state))) {
      fail('MalformedJson', path, 'grammar');
    }
  } else if (first >= 0x31 && first <= 0x39) {
    state.index += 1;
    while (isDigit(peek(state))) {
      state.index += 1;
    }
  } else {
    fail('MalformedJson', path, 'grammar');
  }
  if (peek(state) === 0x2e /* . */) {
    state.index += 1;
    if (!isDigit(peek(state))) {
      fail('MalformedJson', path, 'grammar');
    }
    while (isDigit(peek(state))) {
      state.index += 1;
    }
  }
  const exponent = peek(state);
  if (exponent === 0x65 /* e */ || exponent === 0x45 /* E */) {
    state.index += 1;
    const sign = peek(state);
    if (sign === 0x2b /* + */ || sign === 0x2d /* - */) {
      state.index += 1;
    }
    if (!isDigit(peek(state))) {
      fail('MalformedJson', path, 'grammar');
    }
    while (isDigit(peek(state))) {
      state.index += 1;
    }
  }
  const token = state.text.slice(start, state.index);
  if (token.length > state.budget.maxNumericTokenLength) {
    fail('NumberTokenLimitExceeded', path);
  }
  if (state.collectNumbers) {
    state.numbers.push({ raw: token, path });
  }
}

function isDigit(code: number): boolean {
  return code >= 0x30 && code <= 0x39;
}
