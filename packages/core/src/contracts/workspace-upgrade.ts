import type { NormalizedRecord, NormalizedValue } from '../security/own-data.js';
import { MEMORY_SCOPES, WORKSPACE_TRUST_VALUES } from './schema.js';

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
