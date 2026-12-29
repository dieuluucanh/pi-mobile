/**
 * Explicit metadata-only model discovery (ADR 0008 item 6, plan step 16).
 *
 * `List models` is separate from Test and Probe: it is user-initiated, sends
 * no inference request, applies the same endpoint/credential/transport policy
 * and never polls in the background. The storage transport owns the bounded
 * HTTP request (5 s deadline, 32 KiB response cap, redirect/peer policy and
 * paging where the protocol permits); this use case enforces the 200-model
 * limit, validates service wire ids, deduplicates, maps each wire id to a
 * safe internal model id and returns validated candidate model documents
 * without writing the catalog.
 *
 * Capability evidence is stored per (capability, protocol, endpoint, model,
 * version): reported fields are marked `declared`, absent fields `unknown`
 * while the candidate document carries the conservative app request budget.
 * Nothing is inferred from model names.
 */

import type {
  CapabilityEvidenceEntry,
  InputModality,
  ModelDocument,
  ProviderDocument,
} from '../contracts/index.js';
import { INPUT_MODALITIES } from '../contracts/index.js';
import type { MessageKey } from '../i18n/messages.js';
import { classifyEndpoint } from '../endpoints/classify.js';
import type { EndpointClassification } from '../endpoints/classify.js';
import {
  createEphemeralCredentials,
  resolveProviderCredentials,
  type ProviderCredentials,
  type SecretSource,
} from '../transport/credentials.js';
import { createTransportError, type TransportError } from '../transport/errors.js';
import {
  capabilityEvidenceEntry,
  isValidWireModelId,
  mapWireIdToInternalId,
  modelWireId,
  type CapabilityEvidenceTuple,
} from './model-identity.js';
import { PROVIDER_PROBE_MAX_MODELS } from './probe.js';
import { normalizeProviderEndpoint, providerCheckKey } from './rules.js';
import { SETUP_DEFAULT_CONTEXT_WINDOW, SETUP_DEFAULT_MAX_OUTPUT_TOKENS } from './setup.js';

/** Hard cap on models returned by one listing action (same as Probe). */
export const PROVIDER_LIST_MAX_MODELS = PROVIDER_PROBE_MAX_MODELS;

/** One model as reported by the listing endpoint; absent fields stay absent. */
export interface ProviderListedModel {
  /** Exact service-reported wire id. */
  readonly id: string;
  readonly displayName?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly input?: readonly InputModality[];
}

export interface ProviderModelListRequest {
  readonly provider: ProviderDocument;
  /** Header values are non-enumerable and only the transport reads them. */
  readonly credentials: ProviderCredentials;
  readonly signal: AbortSignal;
}

export interface ProviderModelListTransportSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly models: readonly ProviderListedModel[];
  /** True when the transport stopped at a page/model/byte limit with more data. */
  readonly truncated: boolean;
  readonly pages: number;
  readonly bytes: number;
  readonly invalidEntries: number;
}

export type ProviderModelListTransportOutcome =
  ProviderModelListTransportSuccess | { readonly ok: false; readonly error: TransportError };

/** One explicit bounded metadata request/sequence; the storage adapter owns HTTP. */
export interface ProviderModelListingTransport {
  listModels(request: ProviderModelListRequest): Promise<ProviderModelListTransportOutcome>;
}

export interface ProviderModelReportedCapabilities {
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
  readonly input: readonly InputModality[] | null;
}

/** One validated model candidate mapped from an exact service wire id. */
export interface ProviderModelListCandidate {
  readonly internalId: string;
  readonly wireId: string;
  readonly displayName: string | null;
  readonly reported: ProviderModelReportedCapabilities;
  readonly evidence: readonly CapabilityEvidenceEntry[];
  readonly model: ModelDocument;
}

export interface ProviderModelListSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly latencyMs: number;
  /** Deduplicated, validated exact service wire ids in listing order. */
  readonly wireIds: readonly string[];
  /** Validated candidate model documents (never written by this use case). */
  readonly models: readonly ProviderModelListCandidate[];
  readonly reportedModels: number;
  readonly duplicatesRemoved: number;
  readonly invalidEntries: number;
  readonly truncated: boolean;
  readonly pages: number;
  readonly bytes: number;
}

/** A stale response after an endpoint/destination edit; zero further work. */
export interface ProviderModelListStaleError {
  readonly code: 'StaleResult';
  readonly message: string;
}

export type ProviderModelListError = TransportError | ProviderModelListStaleError;

export interface ProviderModelListFailure {
  readonly ok: false;
  readonly error: ProviderModelListError;
  readonly origin: string | null;
  readonly latencyMs: number;
}

export type ProviderModelListResult = ProviderModelListSuccess | ProviderModelListFailure;

export interface ProviderModelListDependencies {
  readonly provider: ProviderDocument;
  /** Normal provider record credential resolution from a secret source. */
  readonly secretSource?: SecretSource;
  /**
   * One explicit unsaved key for the guided setup List models action. The
   * byte buffer is consumed and zero-filled, like a SecretSource read.
   */
  readonly ephemeralSecret?: Uint8Array;
  readonly listing: ProviderModelListingTransport;
  readonly signal: AbortSignal;
  readonly now: () => number;
  /**
   * Check key captured when the explicit action started. A different current
   * key (endpoint, base path, protocol, provider or credential edit) discards
   * the result and sends nothing when already changed before dispatch.
   */
  readonly expectedCheckKey?: string;
  /** Caller epoch/current-state callback checked before dispatch and after await. */
  readonly isCurrent?: () => boolean;
  /** Existing catalog models for this provider, for stable id mapping. */
  readonly existingModels?: readonly Pick<ModelDocument, 'id' | 'wireId'>[];
}

function staleFailure(): ProviderModelListFailure {
  return {
    ok: false,
    error: {
      code: 'StaleResult',
      message: 'The endpoint changed before the model list arrived.',
    },
    origin: null,
    latencyMs: 0,
  };
}

function failure(
  error: ProviderModelListError,
  origin: string | null,
  latencyMs: number,
): ProviderModelListFailure {
  return { ok: false, error, origin, latencyMs };
}

export function isStaleModelListError(
  error: ProviderModelListError,
): error is ProviderModelListStaleError {
  return error.code === 'StaleResult';
}

/** Honest error classification shared by both shells for recovery copy. */
export type ProviderListErrorKind =
  | 'auth'
  | 'rate-limit'
  | 'unavailable'
  | 'cancelled'
  | 'stale'
  | 'timeout'
  | 'too-large'
  | 'denied'
  | 'failed';

export function providerListErrorKind(error: ProviderModelListError): ProviderListErrorKind {
  if (isStaleModelListError(error)) {
    return 'stale';
  }
  if (error.code === 'HttpStatus') {
    if (error.status === 401 || error.status === 403) {
      return 'auth';
    }
    if (error.status === 429) {
      return 'rate-limit';
    }
    if (error.status === 404 || error.status === 405 || error.status === 501) {
      return 'unavailable';
    }
    return 'failed';
  }
  switch (error.code) {
    case 'Aborted':
      return 'cancelled';
    case 'Timeout':
      return 'timeout';
    case 'ResponseTooLarge':
      return 'too-large';
    case 'EndpointDenied':
    case 'PeerUnverifiable':
    case 'MixedContent':
    case 'PlatformBlocked':
    case 'RedirectRefused':
      return 'denied';
    default:
      return 'failed';
  }
}

export function providerListErrorKey(error: ProviderModelListError): MessageKey {
  switch (providerListErrorKind(error)) {
    case 'auth':
      return 'providers.listAuthFailed';
    case 'rate-limit':
      return 'providers.listRateLimited';
    case 'unavailable':
      return 'providers.listUnavailable';
    case 'cancelled':
      return 'providers.listCancelled';
    case 'stale':
      return 'providers.listCancelled';
    case 'timeout':
      return 'providers.listTimeout';
    case 'too-large':
      return 'providers.listTooLarge';
    case 'denied':
      return 'providers.listDenied';
    default:
      return 'providers.listFailed';
  }
}

function positiveInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

function reportedInput(value: unknown): readonly InputModality[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const seen = new Set<InputModality>();
  const result: InputModality[] = [];
  for (const entry of value) {
    if (
      typeof entry === 'string' &&
      (INPUT_MODALITIES as readonly string[]).includes(entry) &&
      !seen.has(entry as InputModality)
    ) {
      seen.add(entry as InputModality);
      result.push(entry as InputModality);
    }
  }
  return result.length > 0 ? result : null;
}

function boundedDisplayName(value: string | undefined): string | null {
  if (value === undefined) {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    return null;
  }
  for (let index = 0; index < trimmed.length; index += 1) {
    const code = trimmed.charCodeAt(index);
    if (code < 0x20 || code === 0x7f) {
      return null;
    }
  }
  return trimmed;
}

function buildCandidate(input: {
  readonly provider: ProviderDocument;
  readonly endpoint: string;
  readonly wireId: string;
  readonly internalId: string;
  readonly listed: ProviderListedModel;
}): ProviderModelListCandidate {
  const { provider, endpoint, wireId, internalId, listed } = input;
  const contextReported = positiveInteger(listed.contextWindow);
  const outputReported = positiveInteger(listed.maxOutputTokens);
  const inputReported = reportedInput(listed.input);

  const contextBudget =
    contextReported ??
    (outputReported === null
      ? SETUP_DEFAULT_CONTEXT_WINDOW
      : Math.max(SETUP_DEFAULT_CONTEXT_WINDOW, outputReported));
  let outputBudget: number;
  if (outputReported !== null && outputReported <= contextBudget) {
    outputBudget = outputReported;
  } else if (outputReported !== null) {
    // Reported output above the reported context is inconsistent metadata:
    // keep context and treat the output ceiling as unknown.
    outputBudget = Math.min(SETUP_DEFAULT_MAX_OUTPUT_TOKENS, contextBudget);
  } else {
    outputBudget = Math.min(SETUP_DEFAULT_MAX_OUTPUT_TOKENS, contextBudget);
  }

  const tuple: CapabilityEvidenceTuple = {
    protocol: provider.api,
    endpoint,
    model: wireId,
  };
  const evidence: readonly CapabilityEvidenceEntry[] = [
    capabilityEvidenceEntry(
      tuple,
      'contextWindow',
      contextReported === null ? 'unknown' : 'declared',
      contextReported === null ? undefined : contextReported,
    ),
    capabilityEvidenceEntry(
      tuple,
      'maxOutputTokens',
      outputReported === null || outputReported > contextBudget ? 'unknown' : 'declared',
      outputReported === null || outputReported > contextBudget ? undefined : outputReported,
    ),
    capabilityEvidenceEntry(
      tuple,
      'input',
      inputReported === null ? 'unknown' : 'declared',
      inputReported === null ? undefined : inputReported,
    ),
  ];
  const displayName = boundedDisplayName(listed.displayName);
  const model: ModelDocument = {
    id: internalId,
    provider: provider.id,
    ...(displayName === null ? {} : { name: displayName }),
    input: [...(inputReported ?? (['text'] as const))],
    contextWindow: contextBudget,
    maxOutputTokens: outputBudget,
    source: 'declared',
    wireId,
    capabilityEvidence: [...evidence],
  };
  return {
    internalId,
    wireId,
    displayName,
    reported: {
      contextWindow: contextReported,
      maxOutputTokens: outputReported,
      input: inputReported,
    },
    evidence,
    model,
  };
}

function assignInternalIds(
  wireIds: readonly string[],
  existingModels: readonly Pick<ModelDocument, 'id' | 'wireId'>[] | undefined,
): readonly string[] {
  const existingByWire = new Map<string, string>();
  const used = new Set<string>();
  for (const model of existingModels ?? []) {
    used.add(model.id);
    const wire = modelWireId(model);
    if (!existingByWire.has(wire)) {
      existingByWire.set(wire, model.id);
    }
  }
  const assigned: string[] = [];
  for (const wireId of wireIds) {
    const existing = existingByWire.get(wireId);
    if (existing !== undefined && !assigned.includes(existing)) {
      assigned.push(existing);
      continue;
    }
    const mapped = mapWireIdToInternalId(wireId, [...used]);
    if (mapped === null) {
      continue;
    }
    used.add(mapped);
    existingByWire.set(wireId, mapped);
    assigned.push(mapped);
  }
  return assigned;
}

/**
 * Merge a new listing into the last-known-good list for the same destination.
 *
 * Previous entries stay in order and are refreshed when the wire id appears
 * again; genuinely new entries append. Deduplication is by exact wire id.
 */
export function mergeModelListCandidates(
  previous: readonly ProviderModelListCandidate[],
  next: readonly ProviderModelListCandidate[],
): readonly ProviderModelListCandidate[] {
  const nextByWire = new Map<string, ProviderModelListCandidate>();
  for (const candidate of next) {
    if (!nextByWire.has(candidate.wireId)) {
      nextByWire.set(candidate.wireId, candidate);
    }
  }
  const merged: ProviderModelListCandidate[] = [];
  const seen = new Set<string>();
  for (const candidate of previous) {
    if (seen.has(candidate.wireId)) {
      continue;
    }
    seen.add(candidate.wireId);
    merged.push(nextByWire.get(candidate.wireId) ?? candidate);
  }
  for (const candidate of next) {
    if (seen.has(candidate.wireId)) {
      continue;
    }
    seen.add(candidate.wireId);
    merged.push(candidate);
  }
  return merged;
}

function endpointForListing(provider: ProviderDocument): {
  readonly classification: EndpointClassification;
  readonly endpoint: string;
  readonly origin: string;
} | null {
  const classification = classifyEndpoint(provider.baseUrl, {
    allowLanHttp: provider.allowLanHttp === true,
  });
  if (classification.decision !== 'allow' || classification.origin === null) {
    return null;
  }
  const normalized = normalizeProviderEndpoint(provider.baseUrl, { path: ['baseUrl'] });
  if (!normalized.ok) {
    return null;
  }
  return { classification, endpoint: normalized.value, origin: classification.origin };
}

/**
 * Run one explicit List models action.
 *
 * No request is sent for a denied/stale action, an aborted signal, an
 * already-invalidated epoch or a missing/unresolvable credential. The
 * transport enforces the endpoint/peer/redirect/timeout/byte policy and the
 * bounded paging; this function validates and maps the reported metadata and
 * never writes the catalog.
 */
export async function listProviderModels(
  dependencies: ProviderModelListDependencies,
): Promise<ProviderModelListResult> {
  const {
    provider,
    secretSource,
    ephemeralSecret,
    listing,
    signal,
    now,
    expectedCheckKey,
    isCurrent,
    existingModels,
  } = dependencies;

  if (signal.aborted) {
    return failure(createTransportError('Aborted'), null, 0);
  }
  if (isCurrent !== undefined && !isCurrent()) {
    return staleFailure();
  }

  const checkKey = providerCheckKey(provider, null);
  if (!checkKey.ok) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  if (expectedCheckKey !== undefined && checkKey.value !== expectedCheckKey) {
    return staleFailure();
  }

  const endpointInfo = endpointForListing(provider);
  if (endpointInfo === null) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  const origin = endpointInfo.origin;

  let resolved;
  if (secretSource !== undefined) {
    resolved = await resolveProviderCredentials(provider, secretSource);
  } else if (ephemeralSecret !== undefined) {
    resolved = createEphemeralCredentials(provider.api, ephemeralSecret);
  } else {
    resolved = { ok: false as const, error: createTransportError('MissingSecret') };
  }
  if (!resolved.ok) {
    return failure(resolved.error, origin, 0);
  }
  if (signal.aborted) {
    return failure(createTransportError('Aborted'), origin, 0);
  }
  if (isCurrent !== undefined && !isCurrent()) {
    return staleFailure();
  }

  const started = now();
  let outcome: ProviderModelListTransportOutcome;
  try {
    outcome = await listing.listModels({
      provider,
      credentials: resolved.credentials,
      signal,
    });
  } catch {
    return failure(createTransportError('Network'), origin, Math.max(0, now() - started));
  }
  const latencyMs = Math.max(0, now() - started);

  if (isCurrent !== undefined && !isCurrent()) {
    return staleFailure();
  }
  if (!outcome.ok) {
    return failure(outcome.error, origin, latencyMs);
  }
  if (outcome.status !== 200) {
    return failure(createTransportError('HttpStatus', outcome.status), origin, latencyMs);
  }

  let invalidEntries = Math.max(0, outcome.invalidEntries);
  let duplicatesRemoved = 0;
  const seen = new Set<string>();
  const valid: ProviderListedModel[] = [];
  let truncated = outcome.truncated;
  for (const listed of outcome.models) {
    if (!isValidWireModelId(listed.id)) {
      invalidEntries += 1;
      continue;
    }
    if (seen.has(listed.id)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(listed.id);
    if (valid.length >= PROVIDER_LIST_MAX_MODELS) {
      truncated = true;
      break;
    }
    valid.push(listed);
  }

  const wireIds = valid.map((listed) => listed.id);
  const internalIds = assignInternalIds(wireIds, existingModels);
  if (internalIds.length !== wireIds.length) {
    // Mapping can only skip an invalid wire id; those were already filtered.
    truncated = true;
  }
  const models: ProviderModelListCandidate[] = [];
  for (let index = 0; index < valid.length; index += 1) {
    const listed = valid[index];
    const internalId = internalIds[index];
    if (listed === undefined || internalId === undefined) {
      continue;
    }
    models.push(
      buildCandidate({
        provider,
        endpoint: endpointInfo.endpoint,
        wireId: listed.id,
        internalId,
        listed,
      }),
    );
  }

  return {
    ok: true,
    status: outcome.status,
    origin,
    latencyMs,
    wireIds,
    models,
    reportedModels: models.length,
    duplicatesRemoved,
    invalidEntries,
    truncated,
    pages: outcome.pages,
    bytes: outcome.bytes,
  };
}
