/**
 * Memory record Markdown codec (F3).
 *
 * One memory record is one logical Markdown file, `memory/<id>.md`:
 *
 *     ---
 *     <frontmatter>
 *     ---
 *     <body>
 *
 * The body is opaque and returned verbatim. The frontmatter is a deliberately
 * small, bounded YAML subset (no anchors, aliases, tags, flow collections,
 * block scalars, comments, tabs or duplicate keys). It is converted to a plain
 * object and then validated by `parseMemoryDocument`, so `memorySchema` stays
 * the only shape authority for a record.
 *
 * This module is portable (no Node APIs) and performs no I/O.
 */
import { contractError } from '../contracts/errors.js';
import {
  parseMemoryDocument,
  type ContractError,
  type ContractErrorDetail,
  type ContractResult,
  type MemoryRecordDocument,
} from '../contracts/index.js';

/** Maximum size of one encoded memory document, in UTF-8 bytes. */
export const MEMORY_DOCUMENT_MAX_BYTES = 1_048_576;
/** Maximum size of the frontmatter block, in UTF-8 bytes. */
export const MEMORY_FRONTMATTER_MAX_BYTES = 65_536;
/** Maximum number of frontmatter lines. */
export const MEMORY_FRONTMATTER_MAX_LINES = 256;

const OPENER = '---\n';
const CLOSER = '---';
const LOGICAL_FOLDER = 'memory/';
const LOGICAL_SUFFIX = '.md';

/**
 * Mirrors `RECORD_ID_PATTERN` in `../contracts/schema.ts`. The contract keeps
 * its schema internal; this copy only classifies a logical path segment and
 * never validates a record.
 */
const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Keys the encoder may emit without quoting. */
const PLAIN_KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_-]*$/;

/** The decimal number grammar the subset supports (JSON number, no leading zero). */
const NUMBER_PATTERN = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

type YamlScalar = string | number | boolean | null;
type YamlValue = YamlScalar | YamlValue[] | { [key: string]: YamlValue };

type Parsed<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly error: ContractError };

interface FrontmatterLine {
  readonly index: number;
  readonly indent: number;
  readonly content: string;
}

interface BlockOutcome {
  readonly value: YamlValue;
  readonly next: number;
}

function failure(
  path: readonly (string | number)[],
  detail: ContractErrorDetail = 'shape',
): Parsed<never> {
  return { ok: false, error: contractError('InvalidDocument', path, detail) };
}

function lineFailure(line: FrontmatterLine, detail: ContractErrorDetail = 'shape'): Parsed<never> {
  return failure(['frontmatter', line.index], detail);
}

/**
 * UTF-8 byte length without `TextEncoder`/`Buffer`, so the codec stays
 * portable to every shell. Lone surrogates count as the three-byte replacement
 * character, matching `TextEncoder`.
 */
function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

interface CloserLocation {
  readonly frontmatterEnd: number;
  readonly bodyStart: number;
}

/** Locate the first line that is exactly `---` after the opener. */
function findCloser(text: string, start: number): CloserLocation | null {
  let position = start;
  while (position <= text.length) {
    const newline = text.indexOf('\n', position);
    const end = newline === -1 ? text.length : newline;
    if (text.slice(position, end) === CLOSER) {
      return {
        frontmatterEnd: position,
        bodyStart: newline === -1 ? text.length : newline + 1,
      };
    }
    if (newline === -1) {
      return null;
    }
    position = newline + 1;
  }
  return null;
}

function splitFrontmatterLines(frontmatter: string): string[] {
  if (frontmatter === '') {
    return [];
  }
  const lines = frontmatter.split('\n');
  if (lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

function toFrontmatterLines(rawLines: readonly string[]): Parsed<FrontmatterLine[]> {
  const lines: FrontmatterLine[] = [];
  for (let index = 0; index < rawLines.length; index += 1) {
    const raw = rawLines[index] ?? '';
    if (raw.includes('\r') || raw.includes('\t')) {
      return failure(['frontmatter', index]);
    }
    let indent = 0;
    while (indent < raw.length && raw[indent] === ' ') {
      indent += 1;
    }
    const content = raw.slice(indent);
    if (content === '' || content.startsWith('#')) {
      return failure(['frontmatter', index]);
    }
    if (indent % 2 !== 0) {
      return failure(['frontmatter', index]);
    }
    lines.push({ index, indent, content });
  }
  return { ok: true, value: lines };
}

function isSequenceLine(content: string): boolean {
  return content === '-' || content.startsWith('- ');
}

function findQuotedEnd(content: string, quote: '"' | "'"): number {
  for (let index = 1; index < content.length; index += 1) {
    const character = content[index];
    if (quote === '"' && character === '\\') {
      index += 1;
      continue;
    }
    if (character === quote) {
      if (quote === "'" && content[index + 1] === "'") {
        index += 1;
        continue;
      }
      return index;
    }
  }
  return -1;
}

function parseSingleQuoted(token: string): Parsed<string> {
  if (token.length < 2 || !token.endsWith("'")) {
    return failure([]);
  }
  let value = '';
  for (let index = 1; index < token.length - 1; index += 1) {
    const character = token[index];
    if (character === "'") {
      if (token[index + 1] !== "'") {
        return failure([]);
      }
      value += "'";
      index += 1;
    } else {
      value += character;
    }
  }
  return { ok: true, value };
}

function parseDoubleQuoted(token: string): Parsed<string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(token);
  } catch {
    return failure([]);
  }
  return typeof parsed === 'string' ? { ok: true, value: parsed } : failure([]);
}

/** Parse one scalar token from the supported subset. */
function parseScalarToken(rawToken: string): Parsed<YamlValue> {
  const token = rawToken.trim();
  if (token === '') {
    return failure([]);
  }
  const first = token[0];
  if (first === '"') {
    return parseDoubleQuoted(token);
  }
  if (first === "'") {
    return parseSingleQuoted(token);
  }
  // The only flow collections the subset can represent are the empty ones;
  // a block-style subset has no other spelling for an empty list/map.
  if (token === '[]') {
    return { ok: true, value: [] };
  }
  if (token === '{}') {
    return { ok: true, value: {} };
  }
  if (first !== undefined && '[{'.includes(first)) {
    return failure([]);
  }
  if (first !== undefined && '&*!|>#%@`'.includes(first)) {
    return failure([]);
  }
  if (token.includes('\t') || token.includes(' #') || token.includes(': ')) {
    return failure([]);
  }
  if (/[[\]{}]/.test(token)) {
    return failure([]);
  }
  if (token === 'null') {
    return { ok: true, value: null };
  }
  if (token === 'true') {
    return { ok: true, value: true };
  }
  if (token === 'false') {
    return { ok: true, value: false };
  }
  if (NUMBER_PATTERN.test(token)) {
    const value = Number(token);
    return Number.isFinite(value) ? { ok: true, value } : failure([]);
  }
  return { ok: true, value: token };
}

interface KeyValue {
  readonly key: string;
  readonly rest: string;
}

function splitKeyValue(content: string): Parsed<KeyValue> {
  let key: string;
  let rest: string;
  const first = content[0];
  if (first === '"' || first === "'") {
    const end = findQuotedEnd(content, first);
    if (end === -1) {
      return failure([]);
    }
    const keyToken = content.slice(0, end + 1);
    const after = content.slice(end + 1);
    if (!after.startsWith(':')) {
      return failure([]);
    }
    const parsedKey = parseScalarToken(keyToken);
    if (!parsedKey.ok) {
      return parsedKey;
    }
    if (typeof parsedKey.value !== 'string') {
      return failure([]);
    }
    key = parsedKey.value;
    rest = after.slice(1);
  } else {
    const separator = content.indexOf(':');
    if (separator <= 0) {
      return failure([]);
    }
    key = content.slice(0, separator);
    if (!PLAIN_KEY_PATTERN.test(key)) {
      return failure([]);
    }
    rest = content.slice(separator + 1);
  }
  if (rest === '') {
    return { ok: true, value: { key, rest } };
  }
  if (!rest.startsWith(' ')) {
    return failure([]);
  }
  return { ok: true, value: { key, rest: rest.trimStart() } };
}

function parseMapping(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
): Parsed<BlockOutcome> {
  const record: { [key: string]: YamlValue } = Object.create(null);
  let index = start;
  while (index < lines.length) {
    const line = lines[index] as FrontmatterLine;
    if (line.indent < indent) {
      break;
    }
    if (line.indent > indent || isSequenceLine(line.content)) {
      return lineFailure(line);
    }
    const pair = splitKeyValue(line.content);
    if (!pair.ok) {
      return lineFailure(line);
    }
    const { key, rest } = pair.value;
    if (Object.prototype.hasOwnProperty.call(record, key)) {
      return lineFailure(line, 'duplicate');
    }
    if (key === 'body') {
      // `body` is the Markdown body, never a frontmatter key.
      return lineFailure(line);
    }
    index += 1;
    if (rest === '') {
      const child = lines[index];
      if (child === undefined || child.indent <= indent) {
        return lineFailure(line);
      }
      if (child.indent !== indent + 2) {
        return lineFailure(child);
      }
      const nested = parseBlock(lines, index, indent + 2);
      if (!nested.ok) {
        return nested;
      }
      record[key] = nested.value.value;
      index = nested.value.next;
    } else {
      const scalar = parseScalarToken(rest);
      if (!scalar.ok) {
        return lineFailure(line);
      }
      record[key] = scalar.value;
    }
  }
  return { ok: true, value: { value: record, next: index } };
}

function parseSequence(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
): Parsed<BlockOutcome> {
  const items: YamlValue[] = [];
  let index = start;
  while (index < lines.length) {
    const line = lines[index] as FrontmatterLine;
    if (line.indent < indent) {
      break;
    }
    if (line.indent > indent || !isSequenceLine(line.content)) {
      return lineFailure(line);
    }
    const rest = line.content === '-' ? '' : line.content.slice(2);
    if (rest === '') {
      return lineFailure(line);
    }
    const scalar = parseScalarToken(rest);
    if (!scalar.ok) {
      return lineFailure(line);
    }
    items.push(scalar.value);
    index += 1;
  }
  return { ok: true, value: { value: items, next: index } };
}

function parseBlock(
  lines: readonly FrontmatterLine[],
  start: number,
  indent: number,
): Parsed<BlockOutcome> {
  const first = lines[start];
  if (first === undefined || first.indent !== indent) {
    return first === undefined ? failure([]) : lineFailure(first);
  }
  return isSequenceLine(first.content)
    ? parseSequence(lines, start, indent)
    : parseMapping(lines, start, indent);
}

/**
 * Decode one `memory/<id>.md` document.
 *
 * Fails closed on a missing opener at byte 0, a missing closer, an over-limit
 * document/frontmatter (bytes or lines), unsupported frontmatter syntax and
 * any record that `parseMemoryDocument` refuses. The body is returned exactly
 * as written after the closer, including a Markdown `---`.
 */
export function decodeMemoryDocument(text: string): ContractResult<MemoryRecordDocument> {
  if (typeof text !== 'string') {
    return failure([]);
  }
  if (utf8ByteLength(text) > MEMORY_DOCUMENT_MAX_BYTES) {
    return failure([], 'length');
  }
  if (!text.startsWith(OPENER)) {
    return failure([]);
  }
  const closer = findCloser(text, OPENER.length);
  if (closer === null) {
    return failure([]);
  }
  const frontmatter = text.slice(OPENER.length, closer.frontmatterEnd);
  if (utf8ByteLength(frontmatter) > MEMORY_FRONTMATTER_MAX_BYTES) {
    return failure(['frontmatter'], 'length');
  }
  const rawLines = splitFrontmatterLines(frontmatter);
  if (rawLines.length > MEMORY_FRONTMATTER_MAX_LINES) {
    return failure(['frontmatter'], 'length');
  }
  const lines = toFrontmatterLines(rawLines);
  if (!lines.ok) {
    return lines;
  }
  const parsed = parseBlock(lines.value, 0, 0);
  if (!parsed.ok) {
    return parsed;
  }
  if (parsed.value.next !== lines.value.length) {
    return failure(['frontmatter', parsed.value.next]);
  }
  const value = parsed.value.value;
  if (value === null || Array.isArray(value) || typeof value !== 'object') {
    return failure([]);
  }
  const document: Record<string, unknown> = { ...value, body: text.slice(closer.bodyStart) };
  return parseMemoryDocument(document);
}

function containsControlCharacter(value: string): boolean {
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

function needsQuoting(value: string): boolean {
  if (value === '') {
    return true;
  }
  if (/^\s|\s$/.test(value)) {
    return true;
  }
  if (containsControlCharacter(value)) {
    return true;
  }
  if (value === '[]' || value === '{}') {
    return true;
  }
  if (value === 'null' || value === 'true' || value === 'false') {
    return true;
  }
  if (NUMBER_PATTERN.test(value)) {
    return true;
  }
  if (/^[&*!|>'"#%@`{}[\],?:-]/.test(value)) {
    return true;
  }
  if (value.includes(': ') || value.includes(' #')) {
    return true;
  }
  if (/[[\]{}]/.test(value)) {
    return true;
  }
  return false;
}

function encodeScalar(value: YamlScalar): string {
  if (value === null) {
    return 'null';
  }
  if (typeof value === 'boolean') {
    return value ? 'true' : 'false';
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      throw new TypeError('memory document cannot encode a non-finite number');
    }
    return Object.is(value, -0) ? '-0' : String(value);
  }
  return needsQuoting(value) ? JSON.stringify(value) : value;
}

function encodeKey(key: string): string {
  return PLAIN_KEY_PATTERN.test(key) ? key : JSON.stringify(key);
}

function encodeScalarLines(prefix: string, value: YamlScalar): string {
  return `${prefix}${encodeScalar(value)}`;
}

/**
 * Encode one validated record.
 *
 * Keys are emitted in `memorySchema` order, `extensions` keys are sorted, an
 * absent `sessionId` is omitted (an explicit `null` is kept), and a string is
 * quoted only when the plain subset would read it back differently. The output
 * is deterministic: `decode(encode(d))` deep-equals `d` and
 * `encode(decode(encode(d))) === encode(d)`.
 */
export function encodeMemoryDocument(document: MemoryRecordDocument): string {
  const lines: string[] = [
    encodeScalarLines('id: ', document.id),
    encodeScalarLines('kind: ', document.kind),
    'scope:',
    encodeScalarLines('  kind: ', document.scope.kind),
  ];
  if (document.scope.kind === 'workspace') {
    lines.push(encodeScalarLines('  workspaceId: ', document.scope.workspaceId));
  }
  lines.push(encodeScalarLines('title: ', document.title), 'provenance:');
  lines.push(encodeScalarLines('  source: ', document.provenance.source));
  if (document.provenance.sessionId !== undefined) {
    lines.push(encodeScalarLines('  sessionId: ', document.provenance.sessionId));
  }
  lines.push(encodeScalarLines('  createdAt: ', document.provenance.createdAt));
  if (document.tags.length === 0) {
    lines.push('tags: []');
  } else {
    lines.push('tags:');
    for (const tag of document.tags) {
      lines.push(encodeScalarLines('  - ', tag));
    }
  }
  lines.push(
    encodeScalarLines('confidence: ', document.confidence),
    encodeScalarLines('pinned: ', document.pinned),
  );
  if (document.extensions !== undefined) {
    const keys = Object.keys(document.extensions).sort();
    if (keys.length === 0) {
      lines.push('extensions: {}');
    } else {
      lines.push('extensions:');
      for (const key of keys) {
        const value = document.extensions[key];
        lines.push(encodeScalarLines(`  ${encodeKey(key)}: `, value === undefined ? null : value));
      }
    }
  }
  return `${OPENER}${lines.join('\n')}\n${CLOSER}\n${document.body}`;
}

/**
 * The one logical path of a memory record. An id that is not one safe path
 * segment is refused (throws) instead of being normalized.
 */
export function memoryLogicalPath(id: string): string {
  if (typeof id !== 'string' || !RECORD_ID_PATTERN.test(id)) {
    throw new TypeError('memory record id is not a valid logical path segment');
  }
  return `${LOGICAL_FOLDER}${id}${LOGICAL_SUFFIX}`;
}

/**
 * Parse `memory/<id>.md` back to its record id. Refuses anything else:
 * traversal, separators inside the id, an absolute path, a different folder or
 * suffix.
 */
export function parseMemoryLogicalPath(path: string): ContractResult<string> {
  if (typeof path !== 'string') {
    return failure([]);
  }
  if (!path.startsWith(LOGICAL_FOLDER) || !path.endsWith(LOGICAL_SUFFIX)) {
    return failure([]);
  }
  const id = path.slice(LOGICAL_FOLDER.length, path.length - LOGICAL_SUFFIX.length);
  if (
    id.length === 0 ||
    id.includes('/') ||
    id.includes('\\') ||
    id.includes('..') ||
    !RECORD_ID_PATTERN.test(id)
  ) {
    return failure([]);
  }
  return { ok: true, value: id };
}
