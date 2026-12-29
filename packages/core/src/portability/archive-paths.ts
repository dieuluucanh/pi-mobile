/**
 * Bounded archive path confinement and role classification.
 *
 * Archive paths are untrusted input. A path must be a relative POSIX-style
 * file path made of safe segments; absolute paths, drive prefixes, backslashes,
 * NUL/control characters, traversal, duplicate paths and case collisions are
 * refused before any archive role is considered.
 */
import { parseMemoryLogicalPath } from '../memory/codec.js';
import { utf8ByteLength } from '../pi/text.js';
import {
  portabilityFailure,
  type ArchiveEntry,
  type ArchiveLimits,
  type ClassifiedArchivePath,
  type PortabilityError,
  type PortabilityErrorCode,
  type PortabilityResult,
} from './types.js';

const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const RECORD_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID_PATTERN =
  /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;

export interface ValidatedArchivePath {
  readonly path: string;
  readonly segments: readonly string[];
}

function hasForbiddenControl(path: string): boolean {
  for (let index = 0; index < path.length; index += 1) {
    const code = path.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return true;
    }
  }
  return false;
}

/** Validate one relative archive path against the explicit limits. */
export function validateArchivePath(
  raw: unknown,
  limits: ArchiveLimits,
): PortabilityResult<ValidatedArchivePath> {
  if (typeof raw !== 'string' || raw.length === 0) {
    return portabilityFailure('unsafe-path', { detail: 'empty' });
  }
  if (utf8ByteLength(raw) > limits.maxPathBytes) {
    return portabilityFailure('unsafe-path', { detail: 'length' });
  }
  if (hasForbiddenControl(raw)) {
    return portabilityFailure('unsafe-path', { detail: 'control' });
  }
  if (raw.includes('\\')) {
    return portabilityFailure('unsafe-path', { detail: 'backslash' });
  }
  if (raw.startsWith('/') || raw.startsWith('//')) {
    return portabilityFailure('unsafe-path', { detail: 'absolute' });
  }
  if (/^[A-Za-z]:/.test(raw)) {
    return portabilityFailure('unsafe-path', { detail: 'drive' });
  }
  if (raw.endsWith('/')) {
    return portabilityFailure('unsafe-path', { detail: 'directory' });
  }
  const segments = raw.split('/');
  if (segments.length === 0 || segments.length > limits.maxPathSegments) {
    return portabilityFailure('unsafe-path', { detail: 'segments' });
  }
  for (const segment of segments) {
    if (segment.length === 0) {
      return portabilityFailure('unsafe-path', { detail: 'empty-segment' });
    }
    if (segment === '.' || segment === '..') {
      return portabilityFailure('unsafe-path', { detail: 'traversal' });
    }
    if (segment.includes('..')) {
      return portabilityFailure('unsafe-path', { detail: 'traversal' });
    }
    if (segment.includes(':')) {
      return portabilityFailure('unsafe-path', { detail: 'colon' });
    }
    if (!SAFE_SEGMENT_PATTERN.test(segment)) {
      return portabilityFailure('unsafe-path', { detail: 'segment' });
    }
  }
  return { ok: true, value: { path: raw, segments } };
}

/** Validate entry count, unique paths, case collisions and safe paths. */
export function validateArchiveEntries(
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
): PortabilityResult<readonly ValidatedArchivePath[]> {
  if (entries.length > limits.maxEntries) {
    return portabilityFailure('entry-count-exceeded');
  }
  const exact = new Set<string>();
  const folded = new Map<string, string>();
  const validated: ValidatedArchivePath[] = [];
  for (const entry of entries) {
    const path = validateArchivePath(entry.path, limits);
    if (!path.ok) {
      return path;
    }
    if (exact.has(path.value.path)) {
      return portabilityFailure('duplicate-path', { path: path.value.path });
    }
    const key = path.value.path.toLowerCase();
    if (folded.has(key)) {
      return portabilityFailure('case-collision', { path: path.value.path });
    }
    exact.add(path.value.path);
    folded.set(key, path.value.path);
    validated.push(path.value);
    if (entry.bytes.length > limits.maxEntryBytes) {
      return portabilityFailure('entry-too-large', { path: path.value.path });
    }
  }
  return { ok: true, value: validated };
}

/** Validate logical uncompressed totals for an in-memory entry list. */
export function validateUncompressedEntries(
  entries: readonly ArchiveEntry[],
  limits: ArchiveLimits,
): PortabilityResult<number> {
  let total = 0;
  for (const entry of entries) {
    if (entry.bytes.length > limits.maxEntryBytes) {
      return portabilityFailure('entry-too-large', { path: entry.path });
    }
    total += entry.bytes.length;
    if (total > limits.maxUncompressedBytes) {
      return portabilityFailure('archive-too-large');
    }
  }
  return { ok: true, value: total };
}

/** Classify one already validated archive path into its portable role. */
export function classifyArchivePath(raw: string): PortabilityResult<ClassifiedArchivePath> {
  const segments = raw.split('/');
  if (raw === 'workspace.json') {
    return { ok: true, value: { kind: 'workspace' } };
  }
  if (raw === 'config/model-profile.json') {
    return { ok: true, value: { kind: 'config' } };
  }
  if (segments.length === 2 && segments[0] === 'sessions') {
    const file = segments[1]!;
    if (!file.endsWith('.jsonl')) {
      return portabilityFailure('invalid-format', { path: raw, detail: 'session-extension' });
    }
    const id = file.slice(0, -'.jsonl'.length);
    if (!RECORD_ID_PATTERN.test(id)) {
      return portabilityFailure('invalid-format', { path: raw, detail: 'session-id' });
    }
    return { ok: true, value: { kind: 'session', id } };
  }
  if (segments[0] === 'memory' && segments.length === 2) {
    const parsed = parseMemoryLogicalPath(raw);
    if (!parsed.ok) {
      return portabilityFailure('invalid-format', { path: raw, detail: 'memory-path' });
    }
    return { ok: true, value: { kind: 'memory', id: parsed.value } };
  }
  if (segments[0] === 'prompts' && segments.length >= 2) {
    if (segments.length === 2) {
      const file = segments[1]!;
      const extension = file.includes('.') ? file.slice(file.lastIndexOf('.')).toLowerCase() : '';
      if (extension !== '.md' && extension !== '.txt' && extension !== '.json') {
        return portabilityFailure('invalid-format', { path: raw, detail: 'prompt-extension' });
      }
      return { ok: true, value: { kind: 'prompt', id: file } };
    }
    if (segments.length === 4 && segments[1] === 'projects') {
      const projectId = segments[2]!;
      if (!UUID_PATTERN.test(projectId)) {
        return portabilityFailure('invalid-format', { path: raw, detail: 'project-id' });
      }
      const file = segments[3]!;
      if (file !== 'agents.md' && file !== 'notes.md') {
        return portabilityFailure('invalid-format', { path: raw, detail: 'project-prompt' });
      }
      return { ok: true, value: { kind: 'prompt', id: `${projectId}/${file}` } };
    }
    return portabilityFailure('invalid-format', { path: raw, detail: 'prompt-path' });
  }
  if (segments.length === 4 && segments[0] === 'attachments') {
    const sessionId = segments[1]!;
    const attachmentId = segments[2]!;
    const part = segments[3]!;
    if (!RECORD_ID_PATTERN.test(sessionId) || !RECORD_ID_PATTERN.test(attachmentId)) {
      return portabilityFailure('invalid-format', { path: raw, detail: 'attachment-id' });
    }
    if (part !== 'metadata.json' && part !== 'original' && part !== 'thumbnail') {
      return portabilityFailure('invalid-format', { path: raw, detail: 'attachment-part' });
    }
    return { ok: true, value: { kind: 'attachment', sessionId, attachmentId, part } };
  }
  return portabilityFailure('invalid-format', { path: raw, detail: 'unknown-role' });
}

/** Fixed safe error builder used by other modules. */
export function archiveError(
  code: PortabilityErrorCode,
  extra: Omit<PortabilityError, 'code'> = {},
): PortabilityError {
  return { code, ...extra };
}
