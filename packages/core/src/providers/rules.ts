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
  THINKING_LEVELS,
  type ModelDocument,
  type ModelSource,
  type ProviderDocument,
  type ThinkingConfig,
  type ThinkingLevel,
} from '../contracts/index.js';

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
 * If the normalized endpoint differs from the current normalized endpoint,
 * `allowLanHttp` is forced to `false` even when the patch carries `true`:
 * consent is always fresh for the new endpoint and must be granted again after
 * the user has seen the new origin. When the endpoint is unchanged, an explicit
 * patch value wins over the stored value.
 */
export function updateProvider(
  current: ProviderDocument,
  patch: Partial<Omit<ProviderDocument, 'id'>>,
): ContractResult<ProviderDocument> {
  const nextBaseUrl = patch.baseUrl ?? current.baseUrl;
  const endpoint = normalizeProviderEndpoint(nextBaseUrl, { path: ['baseUrl'] });
  if (!endpoint.ok) {
    return endpoint;
  }

  const currentEndpoint = normalizeProviderEndpoint(current.baseUrl);
  const endpointChanged = !currentEndpoint.ok || currentEndpoint.value !== endpoint.value;

  const merged: ProviderDocument = {
    ...current,
    ...patch,
    baseUrl: endpoint.value,
    allowLanHttp: endpointChanged ? false : (patch.allowLanHttp ?? current.allowLanHttp),
  };
  return { ok: true, value: merged };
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

/** A protocol-safe thinking request. Off unless a declared level was requested. */
export interface ResolvedThinking {
  readonly enabled: boolean;
  readonly level?: ThinkingLevel;
}

/**
 * Map the model's thinking map plus the config request to a safe setting.
 *
 * Thinking defaults off. It is enabled only when the request explicitly asks
 * for it **and** the model declares the requested level; a missing level, an
 * undeclared level or an empty model map all resolve to off rather than a
 * guessed level. Adapters additionally shape the protocol-specific budget.
 */
export function resolveThinking(
  model: Pick<ModelDocument, 'thinking'>,
  request?: ThinkingConfig,
): ResolvedThinking {
  if (request?.enabled !== true || request.level === undefined) {
    return { enabled: false };
  }
  const declared = model.thinking;
  if (declared === undefined) {
    return { enabled: false };
  }
  const level = request.level;
  if (!THINKING_LEVELS.includes(level) || !Object.prototype.hasOwnProperty.call(declared, level)) {
    return { enabled: false };
  }
  return { enabled: true, level };
}
