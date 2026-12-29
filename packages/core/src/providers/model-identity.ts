/**
 * Model wire-ID mapping and capability evidence (ADR 0008 item 7, plan step 16).
 *
 * A provider's service-reported wire model id (for example `vendor/model`)
 * is never used as the internal catalog key or as a filename. This module
 * maps an exact wire id to one bounded, path-safe internal id and back, and
 * records capability evidence per (capability, protocol, endpoint, model,
 * version).
 *
 * Nothing here reads a clock, opens a connection or touches host storage.
 */

import {
  CAPABILITY_EVIDENCE_VERSION,
  MODEL_WIRE_ID_MAX_LENGTH,
  type CapabilityEvidenceEntry,
  type CapabilityEvidenceSource,
  type CapabilityName,
  type InputModality,
  type ModelDocument,
  type ProviderProtocol,
} from '../contracts/index.js';

const INTERNAL_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const MAX_INTERNAL_ID_LENGTH = 64;
const MAX_HASHED_BASE_LENGTH = 48;

/** True when a service-reported id is bounded, printable and control-free. */
export function isValidWireModelId(value: unknown): value is string {
  if (typeof value !== 'string') {
    return false;
  }
  if (value.length === 0 || value.length > MODEL_WIRE_ID_MAX_LENGTH) {
    return false;
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x20 || code >= 0x7f) {
      return false;
    }
  }
  return true;
}

function stableHash(value: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function sanitizeInternalBase(wireId: string): string {
  let base = wireId.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^[^A-Za-z0-9]+/, '');
  if (base.length > MAX_HASHED_BASE_LENGTH) {
    base = base.slice(0, MAX_HASHED_BASE_LENGTH);
  }
  base = base.replace(/[-._]+$/g, '');
  return base.length > 0 ? base : 'model';
}

function withSuffix(base: string, suffix: string): string {
  const room = MAX_INTERNAL_ID_LENGTH - suffix.length;
  const trimmed = base.length > room ? base.slice(0, room).replace(/[-._]+$/g, '') : base;
  const safeBase = trimmed.length > 0 ? trimmed : 'model';
  return `${safeBase}${suffix}`;
}

/**
 * Map one exact service wire id to a safe internal model id.
 *
 * A wire id that is already safe (including simple ids such as `family-model`)
 * keeps a readable local id. Slashes, parentheses, colons and other unsafe
 * characters are replaced and a deterministic hash suffix distinguishes
 * `vendor/model` from `vendor-model`; truncation never loses that suffix.
 * Existing internal ids are avoided by a numeric suffix. Returns `null` for
 * an invalid wire id (empty, over 200 characters, control characters or
 * whitespace) rather than guessing at a transformation.
 */
export function mapWireIdToInternalId(
  wireId: string,
  existingIds: readonly string[] = [],
): string | null {
  if (!isValidWireModelId(wireId)) {
    return null;
  }
  const base = INTERNAL_ID_PATTERN.test(wireId)
    ? wireId
    : withSuffix(sanitizeInternalBase(wireId), `-${stableHash(wireId)}`);
  const existing = new Set(existingIds);
  if (!existing.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = withSuffix(base, `-${String(suffix)}`);
    if (!existing.has(candidate)) {
      return candidate;
    }
  }
  throw new RangeError('No free internal model id is available.');
}

/** Exact service-reported wire id for one validated model document. */
export function modelWireId(model: Pick<ModelDocument, 'id' | 'wireId'>): string {
  return model.wireId ?? model.id;
}

/** Key identifying one capability evidence tuple. */
export function capabilityEvidenceKey(
  entry: Pick<
    CapabilityEvidenceEntry,
    'capability' | 'protocol' | 'endpoint' | 'model' | 'version'
  >,
): string {
  return [
    entry.capability,
    entry.protocol,
    entry.endpoint,
    entry.model,
    String(entry.version),
  ].join('\u0000');
}

export interface CapabilityEvidenceTuple {
  readonly protocol: ProviderProtocol;
  readonly endpoint: string;
  readonly model: string;
}

export interface CapabilityValueMap {
  contextWindow: number;
  maxOutputTokens: number;
  input: readonly InputModality[];
  thinking: Readonly<Record<string, string>>;
}

/** Build one closed evidence entry; `unknown` never carries a value. */
export function capabilityEvidenceEntry(
  tuple: CapabilityEvidenceTuple,
  capability: CapabilityName,
  source: CapabilityEvidenceSource,
  value?: CapabilityValueMap[CapabilityName],
): CapabilityEvidenceEntry {
  const base = {
    capability,
    source,
    protocol: tuple.protocol,
    endpoint: tuple.endpoint,
    model: tuple.model,
    version: CAPABILITY_EVIDENCE_VERSION,
  } as const;
  if (source === 'unknown' || value === undefined) {
    return base;
  }
  return { ...base, value: value as unknown as CapabilityEvidenceEntry['value'] };
}

function isEvidenceValue(
  capability: CapabilityName,
  value: unknown,
): value is CapabilityValueMap[CapabilityName] {
  switch (capability) {
    case 'contextWindow':
    case 'maxOutputTokens':
      return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
    case 'input':
      return Array.isArray(value) && value.length > 0;
    case 'thinking':
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    default:
      return false;
  }
}

/** Replace matching tuple entries, keeping all other evidence records. */
export function upsertCapabilityEvidence(
  existing: readonly CapabilityEvidenceEntry[] | undefined,
  additions: readonly CapabilityEvidenceEntry[],
): readonly CapabilityEvidenceEntry[] {
  const byKey = new Map<string, CapabilityEvidenceEntry>();
  for (const entry of existing ?? []) {
    byKey.set(capabilityEvidenceKey(entry), entry);
  }
  for (const entry of additions) {
    byKey.set(capabilityEvidenceKey(entry), entry);
  }
  return [...byKey.values()];
}

/** Evidence for one capability at the exact current tuple, or `null`. */
export function capabilityEvidenceFor(
  model: Pick<ModelDocument, 'id' | 'wireId' | 'capabilityEvidence'>,
  tuple: CapabilityEvidenceTuple,
  capability: CapabilityName,
): CapabilityEvidenceEntry | null {
  const wireId = modelWireId(model);
  for (const entry of model.capabilityEvidence ?? []) {
    if (
      entry.capability === capability &&
      entry.protocol === tuple.protocol &&
      entry.endpoint === tuple.endpoint &&
      entry.model === wireId &&
      entry.version === CAPABILITY_EVIDENCE_VERSION
    ) {
      return entry;
    }
  }
  return null;
}

/**
 * Honest source label for one capability at the current tuple. Legacy records
 * without evidence are `unknown`, never assumed declared or probed.
 */
export function capabilityEvidenceSourceFor(
  model: Pick<ModelDocument, 'id' | 'wireId' | 'capabilityEvidence'>,
  tuple: CapabilityEvidenceTuple,
  capability: CapabilityName,
): CapabilityEvidenceSource {
  const entry = capabilityEvidenceFor(model, tuple, capability);
  if (entry === null) {
    return 'unknown';
  }
  if (entry.source !== 'unknown' && !isEvidenceValue(entry.capability, entry.value)) {
    return 'unknown';
  }
  return entry.source;
}
