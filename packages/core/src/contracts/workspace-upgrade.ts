import type { NormalizedRecord, NormalizedValue } from '../security/own-data.js';
import {
  DEFAULT_PROJECT_NAME,
  MEMORY_SCOPES,
  PRODUCT_SCHEMA_VERSION,
  WORKSPACE_TRUST_VALUES,
} from './schema.js';

/**
 * Explicit, pure v0 workspace upgrade.
 *
 * v0 is an upgrade test contract in F0; it is **not** a claim that v0 ever
 * shipped. The upgrade copies only the closed v1 workspace allowlist, defaults
 * a missing/unknown `trust` to `untrusted`, defaults a missing/unknown
 * `memoryScope` to `off`, and drops every v0-only field (including
 * `allowLanHttp`/`defaults`). It therefore grants no LAN consent and no
 * credential, network, tool or preprocessing authority.
 *
 * The caller revalidates the returned object with the v1 workspace schema, so
 * an invalid copied value still fails as a typed contract error. The input is
 * never mutated.
 */
const COPY_KEYS = [
  'provider',
  'model',
  'profile',
  'thinking',
  'useCase',
  'fallbackModels',
  'systemPrompt',
] as const;

function own(record: NormalizedRecord, key: string): NormalizedValue | undefined {
  return Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;
}

function set(record: NormalizedRecord, key: string, value: NormalizedValue): void {
  Object.defineProperty(record, key, {
    value,
    enumerable: true,
    writable: true,
    configurable: true,
  });
}

function emptyRecord(): NormalizedRecord {
  return Object.create(null) as NormalizedRecord;
}

function memoryScopeOf(value: NormalizedValue | undefined): string {
  return typeof value === 'string' && (MEMORY_SCOPES as readonly string[]).includes(value)
    ? value
    : 'off';
}

function trustOf(value: NormalizedValue | undefined): string {
  return typeof value === 'string' && (WORKSPACE_TRUST_VALUES as readonly string[]).includes(value)
    ? value
    : 'untrusted';
}

function instructionsOf(v0: NormalizedRecord): NormalizedRecord {
  const instructions = emptyRecord();
  const source = own(v0, 'instructions');
  const record =
    typeof source === 'object' && source !== null && !Array.isArray(source)
      ? (source as NormalizedRecord)
      : undefined;
  set(instructions, 'agentsMd', record === undefined ? null : (own(record, 'agentsMd') ?? null));
  set(instructions, 'notes', record === undefined ? null : (own(record, 'notes') ?? null));
  return instructions;
}

function sessionIndexOf(v0: NormalizedRecord): NormalizedValue {
  const value = own(v0, 'sessionIndex');
  return Array.isArray(value) ? value : [];
}

/** Upgrade one already-normalized v0 workspace value into a fresh v1 value. */
export function upgradeV0Workspace(v0: NormalizedRecord): NormalizedRecord {
  const upgraded = emptyRecord();

  set(upgraded, 'schemaVersion', 1);
  set(upgraded, 'workspace_id', own(v0, 'workspace_id') ?? null);
  set(upgraded, 'name', own(v0, 'name') ?? null);
  set(upgraded, 'icon', own(v0, 'icon') ?? null);
  set(upgraded, 'source', own(v0, 'source') ?? null);

  for (const key of COPY_KEYS) {
    if (Object.prototype.hasOwnProperty.call(v0, key)) {
      set(upgraded, key, v0[key] ?? null);
    }
  }

  set(upgraded, 'instructions', instructionsOf(v0));
  set(upgraded, 'memoryScope', memoryScopeOf(own(v0, 'memoryScope')));
  set(upgraded, 'sessionIndex', sessionIndexOf(v0));
  set(upgraded, 'trust', trustOf(own(v0, 'trust')));

  // Policy is always replaced with harmless defaults: no v0 value can carry a
  // permission, memory grant or LAN consent forward.
  const policy = emptyRecord();
  set(policy, 'allowGlobalMemory', false);
  set(policy, 'tools', null);
  set(policy, 'preprocessing', null);
  set(upgraded, 'policy', policy);

  return upgraded;
}

/**
 * Deterministic valid UUID for a legacy workspace's one default project.
 *
 * The storage adapter injects its own generator when available; this pure
 * fallback keeps the contract parse path deterministic and idempotent even
 * before a migrated document is persisted. It is derived only from the opaque
 * workspace id, never from a display name.
 */
export function defaultProjectIdForWorkspace(workspaceId: unknown): string {
  const source = `pi-mobile:default-project:${typeof workspaceId === 'string' ? workspaceId : ''}`;
  const parts: number[] = [0x811c9dc5, 0x9e3779b9, 0x85ebca6b, 0xc2b2ae35];
  for (let index = 0; index < source.length; index += 1) {
    const code = source.charCodeAt(index);
    for (let lane = 0; lane < parts.length; lane += 1) {
      parts[lane] = Math.imul((parts[lane]! ^ code) >>> 0, 0x01000193) >>> 0;
    }
  }
  let hex = parts.map((part) => part.toString(16).padStart(8, '0')).join('');
  // Set UUID version 4 and RFC 4122 variant bits for a shape-valid opaque id.
  hex = `${hex.slice(0, 12)}4${hex.slice(13)}`;
  const variant = parseInt(hex.slice(16, 17), 16);
  hex = `${hex.slice(0, 16)}${(8 | (variant & 3)).toString(16)}${hex.slice(17)}`;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20, 32)}`;
}

function copyRecord(record: NormalizedRecord): NormalizedRecord {
  const copy = emptyRecord();
  for (const key of Object.getOwnPropertyNames(record)) {
    set(copy, key, own(record, key) ?? null);
  }
  return copy;
}

function upgradeSessionEntryV1(entry: NormalizedValue, projectId: string): NormalizedValue {
  if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
    return entry;
  }
  const upgraded = copyRecord(entry as NormalizedRecord);
  // A v1 document is project-less; any smuggled membership is replaced by the
  // one default project, never trusted as a reference.
  set(upgraded, 'projectId', projectId);
  return upgraded;
}

/** Upgrade one already-normalized shipped v1 workspace into a fresh v2 value. */
export function upgradeV1Workspace(
  v1: NormalizedRecord,
  generateProjectId?: () => string,
): NormalizedRecord {
  const upgraded = emptyRecord();
  const workspaceId = own(v1, 'workspace_id') ?? null;
  const projectId =
    typeof generateProjectId === 'function'
      ? generateProjectId()
      : defaultProjectIdForWorkspace(workspaceId);

  set(upgraded, 'schemaVersion', PRODUCT_SCHEMA_VERSION);
  for (const key of Object.getOwnPropertyNames(v1)) {
    if (key === 'schemaVersion' || key === 'sessionIndex' || key === 'projects') {
      continue;
    }
    if (key === 'defaultProjectId' || key === 'lastActiveProjectId') {
      continue;
    }
    set(upgraded, key, v1[key] ?? null);
  }

  const project = emptyRecord();
  set(project, 'id', projectId);
  set(project, 'name', DEFAULT_PROJECT_NAME);
  set(project, 'archived', false);
  const instructions = emptyRecord();
  set(instructions, 'agentsMd', null);
  set(instructions, 'notes', null);
  set(project, 'instructions', instructions);

  set(upgraded, 'projects', [project]);
  set(upgraded, 'defaultProjectId', projectId);
  set(upgraded, 'lastActiveProjectId', projectId);

  const index = sessionIndexOf(v1);
  set(
    upgraded,
    'sessionIndex',
    Array.isArray(index) ? index.map((entry) => upgradeSessionEntryV1(entry, projectId)) : [],
  );
  return upgraded;
}

/**
 * Version-bump a shipped v1 config layer or catalog document. Their closed
 * shapes did not change; the product schema version is shared, so v1 data is
 * copied to a fresh v2 value and fully revalidated by the caller.
 */
export function upgradeV1Document(document: NormalizedRecord): NormalizedRecord {
  const upgraded = copyRecord(document);
  set(upgraded, 'schemaVersion', PRODUCT_SCHEMA_VERSION);
  return upgraded;
}
