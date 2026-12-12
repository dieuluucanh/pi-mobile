import { createDiagnostic, type SecurityDiagnostic } from '../security/diagnostics.js';
import {
  normalizeOwnData,
  type KnownPathTree,
  type NormalizedRecord,
  type NormalizedValue,
} from '../security/own-data.js';
import type { SafePath } from '../security/paths.js';
import { resolvePiSessionBudget, toSecurityBudget, type PiSessionBudget } from './budget.js';
import { checkNumberToken, checkSerializableNumber } from './decimal.js';
import { piSessionError, type PiSessionResult } from './errors.js';
import { scanJsonGrammar, type JsonGrammarFailure, type NumericToken } from './grammar.js';
import {
  PI_KNOWN_ENTRY_KNOWN_PATHS,
  PI_KNOWN_ENTRY_SCHEMAS,
  PI_RECORD_TOP_LEVEL_KNOWN_PATHS,
  PI_SESSION_HEADER_KNOWN_PATHS,
  PI_SESSION_VERSION,
  isKnownPiEntryType,
  piSessionHeaderSchema,
  type PiKnownEntryType,
  type PiKnownEntryValue,
  type PiSessionHeader,
} from './shapes.js';
import { utf8ByteLength, utf8ByteLengthExceeds } from './text.js';

/**
 * The single bounded Pi session v3 JSONL codec.
 *
 * Behavior contract (see `README.md` for the full written contract):
 * - the first physical line must be a `type: "session"` header at version 3;
 * - known entries are `message`, `model_change`, `thinking_level_change` and
 *   `compaction`; every other record kind is retained as an opaque raw line;
 * - the shared grammar pass runs first on every line in both directions, so a
 *   duplicate, prohibited key or bound violation is refused before JSON can
 *   collapse it;
 * - opaque raw lines keep numeric token text unchanged and are never parsed
 *   into JavaScript values;
 * - materialized numbers must survive an exact decimal round trip and must be
 *   safe integers when integral, otherwise the whole operation is refused with
 *   `UnrepresentableNumber`;
 * - encoding normalizes each caller payload through the Step 2 own-data
 *   boundary and serializes only inert validated data, never a prototype or
 *   `toJSON` hook; every emitted header/known line is revalidated by the same
 *   grammar/dispatch used for decoding;
 * - decode accepts LF or CRLF endings and an optional final newline; a lone CR
 *   is never a terminator and remains JSON whitespace. Encode always emits LF
 *   with one final newline.
 */

export interface PiKnownEntry {
  readonly kind: 'known';
  readonly type: PiKnownEntryType;
  readonly value: PiKnownEntryValue;
}

export interface PiOpaqueEntry {
  readonly kind: 'opaque';
  /** Exact original line, without its terminator, never a parsed payload. */
  readonly raw: string;
}

export type PiSessionEntry = PiKnownEntry | PiOpaqueEntry;

export interface PiSessionDocument {
  readonly header: PiSessionHeader;
  readonly entries: readonly PiSessionEntry[];
}

export interface PiSessionCodecOptions {
  readonly budget?: Partial<PiSessionBudget>;
}

interface PhysicalLine {
  readonly text: string;
  readonly line: number;
}

const FORBIDDEN_OWN_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

const WRAPPER_KEYS: ReadonlySet<string> = new Set(['kind', 'type', 'raw', 'value']);

const MAX_ARRAY_INDEX = 4_294_967_294;
const INDEX_KEY_PATTERN = /^(?:0|[1-9][0-9]*)$/;

function refusal(
  code: Parameters<typeof piSessionError>[0],
  line: number,
  path: SafePath,
  detail?: Parameters<typeof piSessionError>[3],
  cause?: SecurityDiagnostic,
): PiSessionResult<never> {
  return { ok: false, error: piSessionError(code, line, path, detail, cause) };
}

function grammarRefusal(failure: JsonGrammarFailure, line: number): PiSessionResult<never> {
  return refusal(failure.code, line, failure.path, failure.detail);
}

/**
 * Refuse an envelope/wrapper shape through the same fixed codes Step 2 uses,
 * without invoking anything and without reflecting a key or value.
 */
function ownDataRefusal(
  code: 'UnsafeObjectKey' | 'AccessorProperty' | 'ExoticObject',
  line: number,
  path: SafePath,
  detail:
    | 'prohibited-own-key'
    | 'getter'
    | 'setter'
    | 'accessor'
    | 'symbol-key'
    | 'prototype'
    | 'array-extra-key'
    | 'sparse-array'
    | 'array-length-descriptor',
): PiSessionResult<never> {
  return refusal('OwnDataRefused', line, path, detail, createDiagnostic(code, path, detail));
}

/**
 * Physical line splitting: LF separates lines and trailing CR bytes belong to
 * the terminator (CRLF, including a lone final CR and repeated CR bytes). A
 * trailing CR outside a JSON string is insignificant whitespace, and an
 * unescaped CR inside a string is refused by the grammar, so dropping it from
 * the line content cannot change a decoded value. Keeping it would make an
 * opaque raw line end in CR, which encode must refuse because its LF terminator
 * would turn the bytes into CRLF and a re-decode would drop the CR again.
 */
function* physicalLines(input: string): Generator<PhysicalLine> {
  let start = 0;
  let lineNumber = 1;
  for (let index = 0; index < input.length; index += 1) {
    if (input.charCodeAt(index) !== 0x0a) {
      continue;
    }
    let end = index;
    while (end > start && input.charCodeAt(end - 1) === 0x0d) {
      end -= 1;
    }
    yield { text: input.slice(start, end), line: lineNumber };
    lineNumber += 1;
    start = index + 1;
  }
  if (start < input.length) {
    let end = input.length;
    while (end > start && input.charCodeAt(end - 1) === 0x0d) {
      end -= 1;
    }
    yield { text: input.slice(start, end), line: lineNumber };
  }
}

/**
 * Normalize one complete header/known payload with the Step 2 boundary.
 *
 * Non-finite numeric input is a numeric representability problem, not a shape
 * problem, so it is reported as `UnrepresentableNumber` at the safe payload
 * path. Every other own-data refusal keeps its fixed Step 2 cause.
 */
function normalizePayload(
  input: unknown,
  budget: PiSessionBudget,
  knownPaths: KnownPathTree,
  line: number,
): PiSessionResult<NormalizedValue> {
  const normalized = normalizeOwnData(input, {
    budget: toSecurityBudget(budget),
    knownPaths,
  });
  if (!normalized.ok) {
    if (
      normalized.error.code === 'UnsupportedValue' &&
      normalized.error.detail === 'non-finite-number'
    ) {
      return refusal('UnrepresentableNumber', line, normalized.error.path, 'overflow');
    }
    return refusal(
      'OwnDataRefused',
      line,
      normalized.error.path,
      normalized.error.detail,
      normalized.error,
    );
  }
  return { ok: true, value: normalized.value };
}

function isRecord(value: NormalizedValue): value is NormalizedRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

interface DataField {
  readonly kind: 'data';
  readonly value: unknown;
}

interface AccessorField {
  readonly kind: 'accessor';
  readonly detail: 'getter' | 'setter' | 'accessor';
}

interface MissingField {
  readonly kind: 'missing';
}

type FieldRead = DataField | AccessorField | MissingField;

/** Read one own property without invoking an accessor or a prototype hook. */
function readOwnField(record: unknown, key: string): FieldRead {
  if (typeof record !== 'object' || record === null) {
    return { kind: 'missing' };
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, key);
  if (descriptor === undefined) {
    return { kind: 'missing' };
  }
  if (!('value' in descriptor)) {
    const detail =
      descriptor.get !== undefined
        ? 'getter'
        : descriptor.set !== undefined
          ? 'setter'
          : 'accessor';
    return { kind: 'accessor', detail };
  }
  return { kind: 'data', value: descriptor.value as unknown };
}

function arrayIndexFromOwnKey(name: string): number | undefined {
  if (!INDEX_KEY_PATTERN.test(name)) {
    return undefined;
  }
  const index = Number(name);
  return Number.isSafeInteger(index) && index >= 0 && index <= MAX_ARRAY_INDEX ? index : undefined;
}

/**
 * Inspect the outer document with own descriptors only. The per-payload
 * Step 2 budget is applied later, once per header/known value, so a document
 * with several individually valid entries is not rejected by an aggregate
 * node/depth count.
 */
function readEnvelope(
  document: unknown,
  budget: PiSessionBudget,
): PiSessionResult<{ readonly header: unknown; readonly entries: readonly unknown[] }> {
  if (typeof document !== 'object' || document === null || Array.isArray(document)) {
    return refusal('InvalidInput', 0, [], 'shape');
  }
  const prototype = Object.getPrototypeOf(document);
  if (prototype !== null && prototype !== Object.prototype) {
    return ownDataRefusal('ExoticObject', 0, [], 'prototype');
  }
  if (Object.getOwnPropertySymbols(document).length > 0) {
    return ownDataRefusal('ExoticObject', 0, ['*'], 'symbol-key');
  }
  for (const name of Object.getOwnPropertyNames(document)) {
    if (FORBIDDEN_OWN_KEYS.has(name)) {
      return ownDataRefusal('UnsafeObjectKey', 0, [name], 'prohibited-own-key');
    }
  }

  const headerField = readOwnField(document, 'header');
  if (headerField.kind === 'accessor') {
    return ownDataRefusal('AccessorProperty', 1, ['header'], headerField.detail);
  }
  if (headerField.kind === 'missing') {
    return refusal('InvalidHeader', 1, ['header'], 'missing');
  }

  const entriesField = readOwnField(document, 'entries');
  if (entriesField.kind === 'accessor') {
    return ownDataRefusal('AccessorProperty', 0, ['entries'], entriesField.detail);
  }
  if (entriesField.kind === 'missing') {
    return refusal('InvalidInput', 0, ['entries'], 'shape');
  }

  const entries = readEntryArray(entriesField.value, budget);
  if (!entries.ok) {
    return entries;
  }
  return { ok: true, value: { header: headerField.value, entries: entries.value } };
}

function readEntryArray(
  value: unknown,
  budget: PiSessionBudget,
): PiSessionResult<readonly unknown[]> {
  if (!Array.isArray(value)) {
    return refusal('InvalidInput', 0, ['entries'], 'shape');
  }
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    return ownDataRefusal('ExoticObject', 0, ['entries'], 'prototype');
  }
  const lengthField = readOwnField(value, 'length');
  if (
    lengthField.kind !== 'data' ||
    typeof lengthField.value !== 'number' ||
    !Number.isSafeInteger(lengthField.value) ||
    lengthField.value < 0
  ) {
    return ownDataRefusal('ExoticObject', 0, ['entries'], 'array-length-descriptor');
  }
  const length = lengthField.value;
  if (length + 1 > budget.maxEntries) {
    return refusal('EntryLimitExceeded', budget.maxEntries + 1, ['entries']);
  }

  let indices = 0;
  for (const name of Object.getOwnPropertyNames(value)) {
    if (name === 'length') {
      continue;
    }
    const index = arrayIndexFromOwnKey(name);
    if (index === undefined || index >= length) {
      return ownDataRefusal('ExoticObject', 0, ['entries', '*'], 'array-extra-key');
    }
    const field = readOwnField(value, name);
    if (field.kind === 'accessor') {
      return ownDataRefusal('AccessorProperty', index + 2, ['entries', index], field.detail);
    }
    if (field.kind === 'missing') {
      return ownDataRefusal('ExoticObject', index + 2, ['entries', index], 'sparse-array');
    }
    indices += 1;
  }
  if (indices !== length) {
    return ownDataRefusal('ExoticObject', 0, ['entries'], 'sparse-array');
  }
  return { ok: true, value: value as readonly unknown[] };
}

interface EntryWrapper {
  readonly line: number;
  readonly kind: string;
  readonly type: FieldRead;
  readonly raw: FieldRead;
  readonly value: FieldRead;
}

function readWrapper(entry: unknown, index: number): PiSessionResult<EntryWrapper> {
  const line = index + 2;
  const base: SafePath = ['entries', index];
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return refusal('InvalidEntry', line, base, 'shape');
  }
  const prototype = Object.getPrototypeOf(entry);
  if (prototype !== null && prototype !== Object.prototype) {
    return ownDataRefusal('ExoticObject', line, base, 'prototype');
  }
  if (Object.getOwnPropertySymbols(entry).length > 0) {
    return ownDataRefusal('ExoticObject', line, [...base, '*'], 'symbol-key');
  }
  for (const name of Object.getOwnPropertyNames(entry)) {
    if (FORBIDDEN_OWN_KEYS.has(name)) {
      return ownDataRefusal('UnsafeObjectKey', line, [...base, name], 'prohibited-own-key');
    }
    if (!WRAPPER_KEYS.has(name)) {
      return refusal('InvalidEntry', line, [...base, '*'], 'shape');
    }
    const field = readOwnField(entry, name);
    if (field.kind === 'accessor') {
      return ownDataRefusal('AccessorProperty', line, [...base, name], field.detail);
    }
  }
  const kindField = readOwnField(entry, 'kind');
  if (kindField.kind !== 'data' || typeof kindField.value !== 'string') {
    return refusal('InvalidEntry', line, [...base, 'kind'], 'shape');
  }
  return {
    ok: true,
    value: {
      line,
      kind: kindField.value,
      type: readOwnField(entry, 'type'),
      raw: readOwnField(entry, 'raw'),
      value: readOwnField(entry, 'value'),
    },
  };
}

/** Validate representability for every numeric token of a materialized line. */
function checkMaterializedTokens(
  tokens: readonly NumericToken[],
  line: number,
): PiSessionResult<true> {
  for (const token of tokens) {
    const problem = checkNumberToken(token.raw);
    if (problem !== null) {
      return refusal('UnrepresentableNumber', line, token.path, problem);
    }
  }
  return { ok: true, value: true };
}

function runNumberPass(
  text: string,
  budget: PiSessionBudget,
  knownPaths: KnownPathTree,
  line: number,
): PiSessionResult<readonly NumericToken[]> {
  const scan = scanJsonGrammar(text, { budget, knownPaths, collectNumbers: true });
  if (!scan.ok) {
    return grammarRefusal(scan.error, line);
  }
  const checked = checkMaterializedTokens(scan.facts.numbers, line);
  return checked.ok ? { ok: true, value: scan.facts.numbers } : checked;
}

function checkSessionVersion(record: NormalizedRecord, line: number): PiSessionResult<3> {
  if (!Object.prototype.hasOwnProperty.call(record, 'version')) {
    return refusal('UnsupportedSessionVersion', line, ['version'], 'missing');
  }
  const version = record['version'];
  if (typeof version !== 'number' || !Number.isInteger(version)) {
    return refusal('UnsupportedSessionVersion', line, ['version'], 'invalid-version');
  }
  if (version < PI_SESSION_VERSION) {
    return refusal('UnsupportedSessionVersion', line, ['version'], 'older-version');
  }
  if (version > PI_SESSION_VERSION) {
    return refusal('UnsupportedSessionVersion', line, ['version'], 'newer-version');
  }
  return { ok: true, value: PI_SESSION_VERSION };
}

function parseLine(text: string): NormalizedValue | undefined {
  try {
    return JSON.parse(text) as NormalizedValue;
  } catch {
    return undefined;
  }
}

function materializeLine(
  text: string,
  line: number,
  budget: PiSessionBudget,
  knownPaths: KnownPathTree,
): PiSessionResult<NormalizedRecord> {
  const parsed = parseLine(text);
  if (parsed === undefined) {
    return refusal('MalformedJson', line, [], 'grammar');
  }
  const normalized = normalizePayload(parsed, budget, knownPaths, line);
  if (!normalized.ok) {
    return normalized;
  }
  if (!isRecord(normalized.value)) {
    return refusal('InvalidEntry', line, [], 'not-object');
  }
  return { ok: true, value: normalized.value };
}

function readHeader(
  text: string,
  line: number,
  budget: PiSessionBudget,
): PiSessionResult<PiSessionHeader> {
  const numbers = runNumberPass(text, budget, PI_SESSION_HEADER_KNOWN_PATHS, line);
  if (!numbers.ok) {
    return numbers;
  }
  const materialized = materializeLine(text, line, budget, PI_SESSION_HEADER_KNOWN_PATHS);
  if (!materialized.ok) {
    return materialized;
  }
  const version = checkSessionVersion(materialized.value, line);
  if (!version.ok) {
    return version;
  }
  const shape = piSessionHeaderSchema.safeParse(materialized.value);
  if (!shape.success) {
    return refusal('InvalidHeader', line, [], 'shape');
  }
  // SAFETY: `piSessionHeaderSchema.safeParse` just accepted exactly this
  // normalized record, and the version/type gate ran before it.
  return { ok: true, value: materialized.value as unknown as PiSessionHeader };
}

function readKnownEntry(
  text: string,
  line: number,
  type: PiKnownEntryType,
  budget: PiSessionBudget,
): PiSessionResult<PiKnownEntry> {
  const knownPaths = PI_KNOWN_ENTRY_KNOWN_PATHS[type];
  const numbers = runNumberPass(text, budget, knownPaths, line);
  if (!numbers.ok) {
    return numbers;
  }
  const materialized = materializeLine(text, line, budget, knownPaths);
  if (!materialized.ok) {
    return materialized;
  }
  const shape = PI_KNOWN_ENTRY_SCHEMAS[type].safeParse(materialized.value);
  if (!shape.success) {
    return refusal('InvalidEntry', line, [], 'shape');
  }
  return {
    ok: true,
    value: {
      kind: 'known',
      type,
      // SAFETY: the type-specific `PI_KNOWN_ENTRY_SCHEMAS[type]` parse above
      // accepted this normalized record, so the runtime shape is the declared
      // known-entry union member.
      value: materialized.value as unknown as PiKnownEntryValue,
    },
  };
}

/**
 * Decode one complete Pi session JSONL document.
 *
 * Refusals are whole-operation and typed; a malformed known record or header is
 * never silently downgraded to an opaque line. Lines are yielded lazily so a
 * huge input is not split into an unbounded array before the entry cap applies.
 */
export function decodePiSession(
  input: unknown,
  options: PiSessionCodecOptions = {},
): PiSessionResult<PiSessionDocument> {
  const budget = resolvePiSessionBudget(options.budget);
  if (typeof input !== 'string') {
    return refusal('InvalidInput', 0, [], 'not-a-string');
  }
  if (input.length === 0) {
    return refusal('EmptyInput', 0, [], 'missing');
  }
  if (utf8ByteLengthExceeds(input, budget.maxTotalBytes)) {
    return refusal('TotalByteLimitExceeded', 0, []);
  }

  let header: PiSessionHeader | undefined;
  const entries: PiSessionEntry[] = [];

  for (const physical of physicalLines(input)) {
    if (physical.line > budget.maxEntries) {
      return refusal('EntryLimitExceeded', budget.maxEntries + 1, []);
    }
    if (physical.text.length === 0) {
      return refusal('EmptyLine', physical.line, []);
    }
    if (utf8ByteLengthExceeds(physical.text, budget.maxLineBytes)) {
      return refusal('LineByteLimitExceeded', physical.line, []);
    }

    const first = scanJsonGrammar(physical.text, {
      budget,
      knownPaths: PI_RECORD_TOP_LEVEL_KNOWN_PATHS,
    });
    if (!first.ok) {
      return grammarRefusal(first.error, physical.line);
    }
    if (!first.facts.isObject) {
      return refusal('InvalidEntry', physical.line, [], 'not-object');
    }
    const discriminant = first.facts.discriminant;
    if (discriminant === null) {
      return refusal('NoDiscriminant', physical.line, ['type'], 'no-discriminant');
    }

    if (physical.line === 1) {
      if (discriminant !== 'session') {
        return refusal('MissingHeader', 1, [], 'missing');
      }
      const decoded = readHeader(physical.text, physical.line, budget);
      if (!decoded.ok) {
        return decoded;
      }
      header = decoded.value;
      continue;
    }

    if (discriminant === 'session') {
      return refusal('MisplacedHeader', physical.line, [], 'position');
    }
    if (isKnownPiEntryType(discriminant)) {
      const decoded = readKnownEntry(physical.text, physical.line, discriminant, budget);
      if (!decoded.ok) {
        return decoded;
      }
      entries.push(decoded.value);
      continue;
    }
    entries.push({ kind: 'opaque', raw: physical.text });
  }

  if (header === undefined) {
    return refusal('MissingHeader', 1, [], 'missing');
  }
  return { ok: true, value: { header, entries } };
}

function knownChild(schema: KnownPathTree | undefined, key: string): KnownPathTree | undefined {
  if (schema === undefined || !Object.prototype.hasOwnProperty.call(schema, key)) {
    return undefined;
  }
  const value = schema[key];
  return value === true ? undefined : value;
}

function knownKey(schema: KnownPathTree | undefined, key: string): boolean {
  return schema !== undefined && Object.prototype.hasOwnProperty.call(schema, key);
}

function knownArrayElement(schema: KnownPathTree | undefined): KnownPathTree | undefined {
  return knownChild(schema, '*');
}

/**
 * Walk inert normalized data and refuse numbers that cannot be re-serialized
 * without a value change. Only own data descriptors are read; a hook is never
 * invoked.
 */
function checkRepresentableNumbers(
  value: NormalizedValue,
  schema: KnownPathTree | undefined,
  path: SafePath,
  line: number,
): PiSessionResult<true> {
  if (typeof value === 'number') {
    const problem = checkSerializableNumber(value);
    return problem === null
      ? { ok: true, value: true }
      : refusal('UnrepresentableNumber', line, path, problem);
  }
  if (value === null || typeof value !== 'object') {
    return { ok: true, value: true };
  }
  if (Array.isArray(value)) {
    const element = knownArrayElement(schema);
    for (let index = 0; index < value.length; index += 1) {
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !('value' in descriptor)) {
        return refusal('OwnDataRefused', line, [...path, index], 'sparse-array');
      }
      const checked = checkRepresentableNumbers(
        descriptor.value as NormalizedValue,
        element,
        [...path, index],
        line,
      );
      if (!checked.ok) {
        return checked;
      }
    }
    return { ok: true, value: true };
  }
  const record = value as NormalizedRecord;
  for (const name of Object.getOwnPropertyNames(record)) {
    const descriptor = Object.getOwnPropertyDescriptor(record, name);
    const childPath = [...path, knownKey(schema, name) ? name : '*'];
    if (descriptor === undefined || !('value' in descriptor)) {
      return refusal('OwnDataRefused', line, childPath, 'accessor');
    }
    const checked = checkRepresentableNumbers(
      descriptor.value as NormalizedValue,
      knownChild(schema, name),
      childPath,
      line,
    );
    if (!checked.ok) {
      return checked;
    }
  }
  return { ok: true, value: true };
}

class WriterOverflow extends Error {}

class InertWriteError extends Error {}

/**
 * A byte-bounded writer for one physical line. It stops as soon as the next
 * chunk would exceed the smaller of the line cap and the remaining total
 * budget, before the chunk is retained.
 */
class LineWriter {
  readonly #chunks: string[] = [];
  readonly #cap: number;
  #bytes = 0;

  constructor(cap: number) {
    this.#cap = cap;
  }

  push(chunk: string): void {
    const remaining = this.#cap - this.#bytes;
    if (utf8ByteLengthExceeds(chunk, remaining)) {
      throw new WriterOverflow();
    }
    this.#bytes += utf8ByteLength(chunk);
    this.#chunks.push(chunk);
  }

  get bytes(): number {
    return this.#bytes;
  }

  text(): string {
    return this.#chunks.join('');
  }
}

function writeNormalizedValue(value: NormalizedValue, writer: LineWriter): void {
  if (value === null) {
    writer.push('null');
    return;
  }
  if (Array.isArray(value)) {
    writer.push('[');
    for (let index = 0; index < value.length; index += 1) {
      if (index > 0) {
        writer.push(',');
      }
      const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
      if (descriptor === undefined || !('value' in descriptor)) {
        throw new InertWriteError();
      }
      writeNormalizedValue(descriptor.value as NormalizedValue, writer);
    }
    writer.push(']');
    return;
  }
  switch (typeof value) {
    case 'boolean':
      writer.push(value ? 'true' : 'false');
      return;
    case 'number':
      // Finite and representability-checked before serialization.
      writer.push(JSON.stringify(value));
      return;
    case 'string':
      writer.push(JSON.stringify(value));
      return;
    case 'object': {
      writer.push('{');
      let first = true;
      for (const name of Object.getOwnPropertyNames(value)) {
        const descriptor = Object.getOwnPropertyDescriptor(value, name);
        if (descriptor === undefined || !('value' in descriptor)) {
          throw new InertWriteError();
        }
        if (!first) {
          writer.push(',');
        }
        first = false;
        writer.push(JSON.stringify(name));
        writer.push(':');
        writeNormalizedValue(descriptor.value as NormalizedValue, writer);
      }
      writer.push('}');
      return;
    }
    default:
      throw new InertWriteError();
  }
}

interface SerializedLine {
  readonly text: string;
  readonly bytes: number;
}

function serializeLine(
  value: NormalizedValue,
  budget: PiSessionBudget,
  remainingTotal: number,
  line: number,
): PiSessionResult<SerializedLine> {
  if (remainingTotal < 1) {
    return refusal('TotalByteLimitExceeded', 0, []);
  }
  const cap = Math.max(0, Math.min(budget.maxLineBytes, remainingTotal - 1));
  const writer = new LineWriter(cap);
  try {
    writeNormalizedValue(value, writer);
  } catch (error) {
    if (error instanceof WriterOverflow) {
      return cap < budget.maxLineBytes
        ? refusal('TotalByteLimitExceeded', 0, [])
        : refusal('LineByteLimitExceeded', line, []);
    }
    return refusal('InvalidEntry', line, [], 'shape');
  }
  return { ok: true, value: { text: writer.text(), bytes: writer.bytes } };
}

function checkOpaqueLineBytes(
  raw: string,
  budget: PiSessionBudget,
  remainingTotal: number,
  line: number,
): PiSessionResult<true> {
  if (remainingTotal < 1) {
    return refusal('TotalByteLimitExceeded', 0, []);
  }
  const cap = Math.max(0, Math.min(budget.maxLineBytes, remainingTotal - 1));
  if (utf8ByteLengthExceeds(raw, cap)) {
    return cap < budget.maxLineBytes
      ? refusal('TotalByteLimitExceeded', 0, [])
      : refusal('LineByteLimitExceeded', line, []);
  }
  return { ok: true, value: true };
}

function emitOpaqueLine(
  raw: string,
  line: number,
  budget: PiSessionBudget,
): PiSessionResult<string> {
  if (raw.length === 0) {
    return refusal('EmptyLine', line, []);
  }
  if (raw.includes('\n')) {
    return refusal('InvalidOpaqueRecord', line, [], 'line-terminator');
  }
  if (raw.endsWith('\r')) {
    // The writer's LF terminator would combine with this CR into CRLF and a
    // re-decode would drop it, so the raw bytes would not survive.
    return refusal('InvalidOpaqueRecord', line, [], 'line-terminator');
  }
  if (utf8ByteLengthExceeds(raw, budget.maxLineBytes)) {
    return refusal('LineByteLimitExceeded', line, []);
  }
  const scan = scanJsonGrammar(raw, {
    budget,
    knownPaths: PI_RECORD_TOP_LEVEL_KNOWN_PATHS,
  });
  if (!scan.ok) {
    return grammarRefusal(scan.error, line);
  }
  if (!scan.facts.isObject) {
    return refusal('InvalidOpaqueRecord', line, [], 'not-object');
  }
  const discriminant = scan.facts.discriminant;
  if (discriminant === null) {
    return refusal('InvalidOpaqueRecord', line, ['type'], 'no-discriminant');
  }
  if (discriminant === 'session') {
    return refusal('InvalidOpaqueRecord', line, [], 'header-type');
  }
  if (isKnownPiEntryType(discriminant)) {
    return refusal('InvalidOpaqueRecord', line, [], 'known-type');
  }
  return { ok: true, value: raw };
}

/**
 * Encode one complete Pi session JSONL document.
 *
 * The envelope, entry array and entry wrappers are inspected through own data
 * descriptors only. Each complete header/known payload then goes through the
 * bounded own-data boundary, numeric representability and shape validation.
 * Serialization is a local no-hook writer with a per-line/total byte cap, and
 * every emitted header/known line is revalidated by the same grammar/dispatch
 * used for decoding, so encode cannot accept a line decode would refuse.
 */
export function encodePiSession(
  document: unknown,
  options: PiSessionCodecOptions = {},
): PiSessionResult<string> {
  const budget = resolvePiSessionBudget(options.budget);
  const envelope = readEnvelope(document, budget);
  if (!envelope.ok) {
    return envelope;
  }

  const headerNormalized = normalizePayload(
    envelope.value.header,
    budget,
    PI_SESSION_HEADER_KNOWN_PATHS,
    1,
  );
  if (!headerNormalized.ok) {
    return headerNormalized;
  }
  if (!isRecord(headerNormalized.value)) {
    return refusal('InvalidHeader', 1, [], 'not-object');
  }
  const version = checkSessionVersion(headerNormalized.value, 1);
  if (!version.ok) {
    return version;
  }
  const headerShape = piSessionHeaderSchema.safeParse(headerNormalized.value);
  if (!headerShape.success) {
    return refusal('InvalidHeader', 1, [], 'shape');
  }
  const headerNumbers = checkRepresentableNumbers(
    headerNormalized.value,
    PI_SESSION_HEADER_KNOWN_PATHS,
    [],
    1,
  );
  if (!headerNumbers.ok) {
    return headerNumbers;
  }

  const lines: string[] = [];
  let totalBytes = 0;

  const headerLine = serializeLine(
    headerNormalized.value,
    budget,
    budget.maxTotalBytes - totalBytes,
    1,
  );
  if (!headerLine.ok) {
    return headerLine;
  }
  const headerRevalidated = readHeader(headerLine.value.text, 1, budget);
  if (!headerRevalidated.ok) {
    return headerRevalidated;
  }
  totalBytes += headerLine.value.bytes + 1;
  lines.push(headerLine.value.text);

  const entries = envelope.value.entries;
  for (let index = 0; index < entries.length; index += 1) {
    const wrapper = readWrapper(entries[index], index);
    if (!wrapper.ok) {
      return wrapper;
    }
    const line = wrapper.value.line;

    if (wrapper.value.kind === 'opaque') {
      if (wrapper.value.raw.kind !== 'data' || typeof wrapper.value.raw.value !== 'string') {
        return refusal('InvalidOpaqueRecord', line, ['entries', index, 'raw'], 'not-a-string');
      }
      const emitted = emitOpaqueLine(wrapper.value.raw.value, line, budget);
      if (!emitted.ok) {
        return emitted;
      }
      const bounded = checkOpaqueLineBytes(
        emitted.value,
        budget,
        budget.maxTotalBytes - totalBytes,
        line,
      );
      if (!bounded.ok) {
        return bounded;
      }
      totalBytes += utf8ByteLength(emitted.value) + 1;
      lines.push(emitted.value);
      continue;
    }

    if (wrapper.value.kind !== 'known') {
      return refusal('InvalidEntry', line, ['entries', index, 'kind'], 'shape');
    }
    if (
      wrapper.value.type.kind !== 'data' ||
      typeof wrapper.value.type.value !== 'string' ||
      !isKnownPiEntryType(wrapper.value.type.value)
    ) {
      return refusal('InvalidEntry', line, ['entries', index, 'type'], 'shape');
    }
    const type = wrapper.value.type.value;
    if (wrapper.value.value.kind !== 'data') {
      return refusal('InvalidEntry', line, ['entries', index, 'value'], 'shape');
    }

    const knownPaths = PI_KNOWN_ENTRY_KNOWN_PATHS[type];
    const value = normalizePayload(wrapper.value.value.value, budget, knownPaths, line);
    if (!value.ok) {
      return value;
    }
    if (!isRecord(value.value)) {
      return refusal('InvalidEntry', line, [], 'not-object');
    }
    if (value.value['type'] !== type) {
      return refusal('InvalidEntry', line, ['type'], 'shape');
    }
    const shape = PI_KNOWN_ENTRY_SCHEMAS[type].safeParse(value.value);
    if (!shape.success) {
      return refusal('InvalidEntry', line, [], 'shape');
    }
    const numbers = checkRepresentableNumbers(value.value, knownPaths, [], line);
    if (!numbers.ok) {
      return numbers;
    }

    const serialized = serializeLine(value.value, budget, budget.maxTotalBytes - totalBytes, line);
    if (!serialized.ok) {
      return serialized;
    }
    const revalidated = readKnownEntry(serialized.value.text, line, type, budget);
    if (!revalidated.ok) {
      return revalidated;
    }
    totalBytes += serialized.value.bytes + 1;
    lines.push(serialized.value.text);
  }

  return { ok: true, value: `${lines.join('\n')}\n` };
}
