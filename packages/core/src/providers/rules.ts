/**
 * Provider and model rules (F2 Step 17).
 *
 * These are pure, portable decisions shared by the provider settings surfaces:
 *
 * - endpoint normalization reuses the structural authority reader so a stored
 *   `baseUrl` is always the canonical scheme/host/port plus a normalized path;
 * - LAN consent is cleared whenever the endpoint actually changes, because
 *   consent belongs to one endpoint and must never travel to another;
 * - capability merge keeps the declared precedence `user > probed > declared`
 *   and never overwrites an explicit user choice;
 * - thinking resolution only returns a level the selected model declares, so
 *   an adapter can never send a reasoning hint the model did not request.
 *
 * No function reads a clock, opens a connection or touches host storage.
 */

import {
  readProviderAuthority,
  type ReadProviderAuthorityOptions,
} from '../contracts/authority.js';
import type { ContractResult } from '../contracts/errors.js';
import {
  type ModelDocument,
  type ModelSource,
  type ProviderDocument,
  type ProviderProtocol,
  type ThinkingConfig,
  type ThinkingLevel,
} from '../contracts/index.js';
import { isSecretRef, type SecretRef } from '../security/secret-ref.js';
import { resolveThinkingForModel } from './thinking.js';

/**
 * Normalize the path of a base URL: drop empty and `.` segments, resolve `..`
 * without ever climbing above the authority, and drop query/fragment. A base
 * URL with no path stays an origin with no trailing slash.
 */
function normalizePath(rawPath: string): string {
  const segments: string[] = [];
  for (const segment of rawPath.split('/')) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      segments.pop();
      continue;
    }
    segments.push(segment);
  }
  return segments.length === 0 ? '' : `/${segments.join('/')}`;
}

/** The raw path (without query/fragment) of an already-validated absolute URL. */
function rawPathOf(baseUrl: string): string {
  const schemeEnd = baseUrl.indexOf('://');
  const afterScheme = schemeEnd === -1 ? '' : baseUrl.slice(schemeEnd + 3);
  const pathStart = afterScheme.search(/[/?#]/);
  if (pathStart === -1) {
    return '';
  }
  const afterAuthority = afterScheme.slice(pathStart);
  return afterAuthority.split(/[?#]/, 1)[0] ?? '';
}

/**
 * Return the canonical endpoint for a provider base URL.
 *
 * The authority is read by the same structural reader used by the classifier
 * (userinfo, ambiguous syntax and unsupported schemes are refused there), then
 * the path is normalized. Only the canonical string is returned; the raw input
 * is never echoed in an error.
 */
export function normalizeProviderEndpoint(
  baseUrl: string,
  options: ReadProviderAuthorityOptions = {},
): ContractResult<string> {
  const authority = readProviderAuthority(baseUrl, options);
  if (!authority.ok) {
    return authority;
  }
  return { ok: true, value: `${authority.value.origin}${normalizePath(rawPathOf(baseUrl))}` };
}

const CREDENTIAL_HEADER_SLOTS: ReadonlySet<string> = new Set(['authorization', 'x-api-key']);
const CREDENTIAL_OPTION_SLOTS: ReadonlySet<string> = new Set(['apikey', 'api_key']);
const CREDENTIAL_OBJECT_SLOTS: ReadonlySet<string> = new Set(['apikey', 'api_key']);

function ownDataValue(
  record: object | undefined,
  key: string,
): { present: boolean; value?: unknown } {
  if (record === undefined) {
    return { present: false };
  }
  const ownKey = Object.getOwnPropertyNames(record).find((candidate) => candidate === key);
  if (ownKey === undefined) {
    return { present: false };
  }
  const descriptor = Object.getOwnPropertyDescriptor(record, ownKey);
  if (descriptor === undefined) {
    return { present: false };
  }
  return { present: true, value: 'value' in descriptor ? descriptor.value : undefined };
}

function looseOwnEntries(
  record: object | undefined,
  allowed: ReadonlySet<string>,
): readonly { readonly key: string; readonly value: unknown }[] {
  if (record === undefined) {
    return [];
  }
  const entries: { readonly key: string; readonly value: unknown }[] = [];
  for (const key of Object.getOwnPropertyNames(record).sort()) {
    if (!allowed.has(key.toLowerCase())) {
      continue;
    }
    const descriptor = Object.getOwnPropertyDescriptor(record, key);
    if (descriptor === undefined) {
      continue;
    }
    entries.push({ key, value: 'value' in descriptor ? descriptor.value : undefined });
  }
  return entries;
}

/**
 * Every declared credential reference of one provider, in documented slot
 * order. Matching is case-insensitive for header/option slots because the
 * runtime parser refuses a literal there under any casing.
 */
export function providerCredentialRefs(provider: ProviderDocument): readonly SecretRef[] {
  const refs: SecretRef[] = [];
  const add = (value: unknown): void => {
    if (isSecretRef(value) && !refs.includes(value)) {
      refs.push(value);
    }
  };

  add(ownDataValue(provider.credentials, 'apiKey').value);
  add(ownDataValue(provider.credentials, 'api_key').value);
  for (const entry of looseOwnEntries(provider.credentials, CREDENTIAL_OBJECT_SLOTS)) {
    add(entry.value);
  }
  for (const entry of looseOwnEntries(provider.headers, CREDENTIAL_HEADER_SLOTS)) {
    add(entry.value);
  }
  for (const entry of looseOwnEntries(provider.options, CREDENTIAL_OPTION_SLOTS)) {
    add(entry.value);
  }
  return refs;
}

/**
 * Remove every declared credential slot from one provider. Benign headers,
 * options and all other fields stay untouched. Used whenever a destination
 * changes so an old reference can never travel to a new origin/path/protocol.
 */
export function detachProviderCredentials(provider: ProviderDocument): ProviderDocument {
  const headers: Record<string, unknown> = { ...(provider.headers ?? {}) };
  for (const key of Object.keys(headers)) {
    if (CREDENTIAL_HEADER_SLOTS.has(key.toLowerCase())) {
      delete headers[key];
    }
  }
  const options: Record<string, unknown> = { ...(provider.options ?? {}) };
  for (const key of Object.keys(options)) {
    if (CREDENTIAL_OPTION_SLOTS.has(key.toLowerCase())) {
      delete options[key];
    }
  }
  const { credentials: _credentials, ...rest } = provider;
  let next: ProviderDocument = rest;
  if (Object.keys(headers).length > 0) {
    next = { ...next, headers: headers as NonNullable<ProviderDocument['headers']> };
  }
  if (Object.keys(options).length > 0) {
    next = { ...next, options: options as NonNullable<ProviderDocument['options']> };
  }
  return next;
}

/** Replace every credential slot with one reference. */
export function withProviderCredential(
  provider: ProviderDocument,
  ref: SecretRef,
): ProviderDocument {
  return { ...detachProviderCredentials(provider), credentials: { apiKey: ref } };
}

function stableFingerprint(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * Opaque credential generation for a provider.
 *
 * The generation changes whenever any declared credential slot is added,
 * removed or replaced (for example a key rotation or detach) and never embeds
 * the reference or secret text itself.
 */
export function providerCredentialGeneration(provider: ProviderDocument): string {
  const entries: string[] = [];
  const push = (scope: string, record: object | undefined, allowed: ReadonlySet<string>): void => {
    for (const entry of looseOwnEntries(record, allowed)) {
      const valueType = typeof entry.value;
      const valueToken =
        typeof entry.value === 'string'
          ? `s:${entry.value.length}:${entry.value}`
          : valueType === 'undefined'
            ? 'absent'
            : valueType;
      entries.push(`${scope}.${entry.key.toLowerCase()}=${valueToken}`);
    }
  };
  push('credentials', provider.credentials, CREDENTIAL_OBJECT_SLOTS);
  push('headers', provider.headers, CREDENTIAL_HEADER_SLOTS);
  push('options', provider.options, CREDENTIAL_OPTION_SLOTS);
  entries.sort();
  if (entries.length === 0) {
    return 'gen-none';
  }
  return `gen-${stableFingerprint(entries.join('\u0000'))}`;
}

/** Identity of a provider destination excluding credential generation. */
export interface ProviderLocation {
  readonly endpoint: string;
  readonly protocol: ProviderProtocol;
  readonly providerId: string;
}

/** Complete ADR 0008 destination identity including credential generation. */
export interface ProviderDestination extends ProviderLocation {
  readonly credentialGeneration: string;
}

export function providerLocation(provider: ProviderDocument): ContractResult<ProviderLocation> {
  const endpoint = normalizeProviderEndpoint(provider.baseUrl, { path: ['baseUrl'] });
  if (!endpoint.ok) {
    return endpoint;
  }
  return {
    ok: true,
    value: Object.freeze({
      endpoint: endpoint.value,
      protocol: provider.api,
      providerId: provider.id,
    }),
  };
}

export function providerDestination(
  provider: ProviderDocument,
): ContractResult<ProviderDestination> {
  const location = providerLocation(provider);
  if (!location.ok) {
    return location;
  }
  return {
    ok: true,
    value: Object.freeze({
      ...location.value,
      credentialGeneration: providerCredentialGeneration(provider),
    }),
  };
}

function identityKey(identity: ProviderLocation | ProviderDestination): string {
  return JSON.stringify([
    identity.endpoint,
    identity.protocol,
    identity.providerId,
    'credentialGeneration' in identity ? identity.credentialGeneration : null,
  ]);
}

export function providerDestinationKey(provider: ProviderDocument): ContractResult<string> {
  const destination = providerDestination(provider);
  if (!destination.ok) {
    return destination;
  }
  return { ok: true, value: identityKey(destination.value) };
}

/** Stable key for a provider location without its credential generation. */
export function providerLocationKey(provider: ProviderDocument): ContractResult<string> {
  const location = providerLocation(provider);
  if (!location.ok) {
    return location;
  }
  return { ok: true, value: identityKey(location.value) };
}

export function sameProviderLocation(a: ProviderDocument, b: ProviderDocument): boolean {
  const left = providerLocation(a);
  const right = providerLocation(b);
  return left.ok && right.ok && identityKey(left.value) === identityKey(right.value);
}

export function sameProviderDestination(a: ProviderDocument, b: ProviderDocument): boolean {
  const left = providerDestination(a);
  const right = providerDestination(b);
  return left.ok && right.ok && identityKey(left.value) === identityKey(right.value);
}

/** Stable check-state/correlation key for one provider+model configuration. */
export function providerCheckKey(
  provider: ProviderDocument,
  model: ModelDocument | null,
): ContractResult<string> {
  const destination = providerDestinationKey(provider);
  if (!destination.ok) {
    return destination;
  }
  const modelToken =
    model === null
      ? null
      : [
          model.id,
          model.provider,
          model.wireId ?? null,
          model.input,
          model.contextWindow,
          model.maxOutputTokens,
          model.source,
          model.thinking ?? null,
          model.cost ?? null,
        ];
  return {
    ok: true,
    value: JSON.stringify([destination.value, provider.allowLanHttp === true, modelToken]),
  };
}

/**
 * Build a new provider with a canonical endpoint.
 *
 * LAN consent is kept only when it is the literal `true`; anything else is
 * omitted. Normalization is not authorization: the classifier still decides
 * whether the endpoint may connect.
 */
export function createProvider(input: ProviderDocument): ContractResult<ProviderDocument> {
  const endpoint = normalizeProviderEndpoint(input.baseUrl, { path: ['baseUrl'] });
  if (!endpoint.ok) {
    return endpoint;
  }
  return {
    ok: true,
    value: { ...input, baseUrl: endpoint.value, allowLanHttp: input.allowLanHttp === true },
  };
}

/**
 * Apply an update to one provider.
 *
 * If the canonical endpoint (including base path), protocol or provider id
 * changes, `allowLanHttp` is forced to `false` and every credential slot is
 * detached even when the patch carries a credential or `true` consent:
 * destination binding is total. Only an equivalent spelling of the same
 * canonical destination may keep consent and stored references.
 */
export function updateProvider(
  current: ProviderDocument,
  patch: Partial<ProviderDocument>,
): ContractResult<ProviderDocument> {
  const nextBaseUrl = patch.baseUrl ?? current.baseUrl;
  const endpoint = normalizeProviderEndpoint(nextBaseUrl, { path: ['baseUrl'] });
  if (!endpoint.ok) {
    return endpoint;
  }

  const currentEndpoint = normalizeProviderEndpoint(current.baseUrl);
  const nextApi = patch.api ?? current.api;
  const nextId = patch.id ?? current.id;
  const locationChanged =
    !currentEndpoint.ok ||
    currentEndpoint.value !== endpoint.value ||
    current.api !== nextApi ||
    current.id !== nextId;

  const merged: ProviderDocument = {
    ...current,
    ...patch,
    id: nextId,
    api: nextApi,
    baseUrl: endpoint.value,
    allowLanHttp: locationChanged ? false : (patch.allowLanHttp ?? current.allowLanHttp),
  };
  return {
    ok: true,
    value: locationChanged ? detachProviderCredentials(merged) : merged,
  };
}

/** Capability fields a probe may report. */
export type ModelCapabilityField = 'contextWindow' | 'maxOutputTokens';

/**
 * A capability record with possibly unknown values.
 *
 * `null` is the explicit unknown state: the picker shows a probe hint instead
 * of a number, and no consumer may treat it as a default.
 */
export interface ModelCapabilityRecord {
  readonly source: ModelSource;
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
}

/** What an endpoint reported; absent fields stay unknown. */
export interface ReportedModelCapabilities {
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export interface MergedModelCapabilities extends ModelCapabilityRecord {
  /** Fields this merge took from the report. */
  readonly filled: readonly ModelCapabilityField[];
  /** Fields that remain unknown after the merge. */
  readonly unknown: readonly ModelCapabilityField[];
  /** `probe` when the picker should offer a probe hint, otherwise `null`. */
  readonly pickerHint: 'probe' | null;
}

function positiveInteger(value: number | undefined): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * Merge reported capabilities into one model.
 *
 * - `user`: never modified, even when the endpoint reports a value;
 * - `probed`: reported values refresh the stored ones;
 * - `declared`: only unknown fields are filled, and the source becomes
 *   `probed` only when at least one value was filled.
 *
 * Invalid (non-positive, non-integer) reported values are ignored as if absent.
 */
export function mergeModelCapabilities(
  model: ModelCapabilityRecord,
  reported: ReportedModelCapabilities,
): MergedModelCapabilities {
  const reportedContext = positiveInteger(reported.contextWindow);
  const reportedOutput = positiveInteger(reported.maxOutputTokens);

  let source: ModelSource = model.source;
  let contextWindow = model.contextWindow;
  let maxOutputTokens = model.maxOutputTokens;
  const filled: ModelCapabilityField[] = [];

  if (source !== 'user') {
    const refresh = source === 'probed';
    if (reportedContext !== null && (refresh || contextWindow === null)) {
      contextWindow = reportedContext;
      filled.push('contextWindow');
    }
    if (reportedOutput !== null && (refresh || maxOutputTokens === null)) {
      maxOutputTokens = reportedOutput;
      filled.push('maxOutputTokens');
    }
    if (source === 'declared' && filled.length > 0) {
      source = 'probed';
    }
  }

  const unknown: ModelCapabilityField[] = [];
  if (contextWindow === null) {
    unknown.push('contextWindow');
  }
  if (maxOutputTokens === null) {
    unknown.push('maxOutputTokens');
  }

  return {
    source,
    contextWindow,
    maxOutputTokens,
    filled,
    unknown,
    pickerHint: unknown.length > 0 ? 'probe' : null,
  };
}

/**
 * A protocol-safe thinking request.
 *
 * `mode` distinguishes Provider default (omit the protocol field), explicit
 * Off (only when the model declares a native Off) and an enabled native
 * choice. `invalid` marks a saved selection that the selected model does not
 * offer; the UI resets it visibly instead of guessing a replacement level.
 */
export interface ResolvedThinking {
  readonly enabled: boolean;
  readonly mode: 'provider-default' | 'off' | 'enabled';
  readonly level?: ThinkingLevel;
  readonly native?: string;
  readonly invalid?: boolean;
}

/**
 * Map the model's thinking map plus the config request to a safe setting.
 *
 * Thinking defaults to Provider default (omission). A native choice is
 * enabled only when the request explicitly asks for it **and** the model
 * declares that exact choice id; a missing/undeclared level or an empty model
 * map resolves to Provider default rather than a guessed level and is marked
 * `invalid`. Adapters additionally shape protocol-specific budgets/minimums.
 */
export function resolveThinking(
  model: Pick<ModelDocument, 'thinking'>,
  request?: ThinkingConfig,
): ResolvedThinking {
  const resolved = resolveThinkingForModel(model, request);
  return {
    enabled: resolved.enabled,
    mode: resolved.mode,
    ...(resolved.level === undefined ? {} : { level: resolved.level }),
    ...(resolved.native === undefined ? {} : { native: resolved.native }),
    ...(resolved.invalid ? { invalid: true } : {}),
  };
}
