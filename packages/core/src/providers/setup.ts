/**
 * Shared provider setup policy (ADR 0008 items 3–5, plan step 15).
 *
 * This module is the single pure authority both shells use for the guided
 * `Choose provider → Confirm or enter endpoint → Enter key → Select model →
 * Connect` flow:
 *
 * - reviewed, versioned presets live in code (never downloaded at runtime);
 * - Custom OpenAI-compatible and the advanced Anthropic-compatible option sit
 *   at the same level as paid presets, and nothing is preselected;
 * - internal provider ids are generated locally and never typed by the user;
 * - paid browser/native routes carry the owner-approved convenience-grade
 *   user-owned-key model (Entry 35) while stating honestly that live
 *   platform verification (H5) and native device verification (H4) are still
 *   pending, so no verified support is claimed; custom servers carry their own
 *   honest route note;
 * - endpoint validation reuses the canonical endpoint and classifier rules,
 *   so custom base-path prefixes are preserved and duplicate protocol suffixes
 *   are not invented;
 * - the disclosure shown before key entry lists base URL, canonical
 *   destination, masked key placeholder, key lifetime, test cost and next
 *   action — never real secret text;
 * - a destination change for an existing chat requires explicit confirmation
 *   before history can be transmitted.
 *
 * No function reads a clock, opens a connection, scans a network or touches
 * host storage.
 */

import type { EndpointClassification } from '../endpoints/classify.js';
import { classifyEndpoint } from '../endpoints/classify.js';
import type { MessageKey } from '../i18n/messages.js';
import type {
  CapabilityEvidenceEntry,
  InputModality,
  ModelDocument,
  ProviderDocument,
  ProviderProtocol,
} from '../contracts/index.js';
import {
  capabilityEvidenceEntry,
  isValidWireModelId,
  mapWireIdToInternalId,
} from './model-identity.js';
import { createProvider, normalizeProviderEndpoint, providerLocationKey } from './rules.js';

/** Kind of a setup option. Paid and custom/advanced are peers in the list. */
export type ProviderSetupOptionKind = 'paid' | 'custom' | 'advanced';

/** Client platform a route status is reported for. */
export type ProviderClientPlatform = 'web' | 'native';

/**
 * Honest route status. `approved-unverified` records owner approval under the
 * convenience-grade user-owned-key model (Entry 35) without claiming verified
 * platform or device support.
 */
export type ProviderRouteState = 'approved-unverified' | 'custom';

export interface ProviderPresetLimits {
  readonly contextWindow: number | null;
  readonly maxOutputTokens: number | null;
}

export interface ProviderPreset {
  readonly optionId: string;
  readonly presetId: string;
  readonly version: number;
  readonly kind: ProviderSetupOptionKind;
  readonly displayName: string;
  readonly safeName: string;
  readonly protocol: ProviderProtocol;
  /** Reviewed endpoint for paid presets; empty for custom/advanced options. */
  readonly baseUrl: string;
  readonly basePath: string;
  readonly requiredHeaders: readonly string[];
  /** Non-secret headers a reviewed preset supplies (e.g. API version). */
  readonly defaultHeaders?: Readonly<Record<string, string>>;
  readonly supportedClients: Readonly<Record<ProviderClientPlatform, ProviderRouteState>>;
  readonly documentedLimits: ProviderPresetLimits;
  /** True when the user must enter the base URL (custom/advanced). */
  readonly needsEndpoint: boolean;
}

/** Version stamped on every reviewed preset record. */
export const PROVIDER_PRESET_VERSION = 1 as const;

const UNKNOWN_LIMITS: ProviderPresetLimits = Object.freeze({
  contextWindow: null,
  maxOutputTokens: null,
});

const PAID_ROUTES: ProviderPreset['supportedClients'] = Object.freeze({
  web: 'approved-unverified',
  native: 'approved-unverified',
});

const CUSTOM_ROUTES: ProviderPreset['supportedClients'] = Object.freeze({
  web: 'custom',
  native: 'custom',
});

/**
 * Reviewed setup options. Order is stable but nothing here is preselected;
 * paid, custom and advanced paths appear at the same level.
 */
export const PROVIDER_SETUP_OPTIONS: readonly ProviderPreset[] = Object.freeze([
  Object.freeze({
    optionId: 'openai',
    presetId: 'openai',
    version: PROVIDER_PRESET_VERSION,
    kind: 'paid',
    displayName: 'OpenAI',
    safeName: 'OpenAI',
    protocol: 'openai-responses',
    baseUrl: 'https://api.openai.com/v1',
    basePath: '/v1',
    requiredHeaders: ['authorization', 'content-type', 'accept'],
    supportedClients: PAID_ROUTES,
    documentedLimits: UNKNOWN_LIMITS,
    needsEndpoint: false,
  }),
  Object.freeze({
    optionId: 'anthropic',
    presetId: 'anthropic',
    version: PROVIDER_PRESET_VERSION,
    kind: 'paid',
    displayName: 'Anthropic',
    safeName: 'Anthropic',
    protocol: 'anthropic-messages',
    baseUrl: 'https://api.anthropic.com/v1',
    basePath: '/v1',
    requiredHeaders: [
      'x-api-key',
      'anthropic-version',
      'anthropic-dangerous-direct-browser-access',
      'content-type',
      'accept',
    ],
    defaultHeaders: Object.freeze({
      'anthropic-version': '2023-06-01',
      // Documented non-secret Anthropic header for direct browser clients.
      'anthropic-dangerous-direct-browser-access': 'true',
    }),
    supportedClients: PAID_ROUTES,
    documentedLimits: UNKNOWN_LIMITS,
    needsEndpoint: false,
  }),
  Object.freeze({
    optionId: 'custom-openai-compatible',
    presetId: 'custom-openai-compatible',
    version: PROVIDER_PRESET_VERSION,
    kind: 'custom',
    displayName: 'Custom OpenAI-compatible',
    safeName: 'Custom OpenAI-compatible server',
    protocol: 'openai-completions',
    baseUrl: '',
    basePath: '',
    requiredHeaders: ['authorization', 'content-type', 'accept'],
    supportedClients: CUSTOM_ROUTES,
    documentedLimits: UNKNOWN_LIMITS,
    needsEndpoint: true,
  }),
  Object.freeze({
    optionId: 'advanced-anthropic-compatible',
    presetId: 'advanced-anthropic-compatible',
    version: PROVIDER_PRESET_VERSION,
    kind: 'advanced',
    displayName: 'Anthropic-compatible server',
    safeName: 'Anthropic-compatible server',
    protocol: 'anthropic-messages',
    baseUrl: '',
    basePath: '',
    requiredHeaders: ['x-api-key', 'anthropic-version', 'content-type', 'accept'],
    supportedClients: CUSTOM_ROUTES,
    documentedLimits: UNKNOWN_LIMITS,
    needsEndpoint: true,
  }),
]);

/** Lookup one reviewed setup option by id. */
export function providerSetupOption(optionId: string | null | undefined): ProviderPreset | null {
  if (optionId === null || optionId === undefined) {
    return null;
  }
  return PROVIDER_SETUP_OPTIONS.find((option) => option.optionId === optionId) ?? null;
}

/** The option matching a stored provider record, when one applies. */
export function matchedSetupOption(
  provider: Pick<ProviderDocument, 'baseUrl' | 'api'>,
): ProviderPreset | null {
  const endpoint = normalizeProviderEndpoint(provider.baseUrl);
  for (const option of PROVIDER_SETUP_OPTIONS) {
    if (option.kind !== 'paid' || option.baseUrl.length === 0) {
      continue;
    }
    const presetEndpoint = normalizeProviderEndpoint(option.baseUrl);
    if (
      option.protocol === provider.api &&
      endpoint.ok &&
      presetEndpoint.ok &&
      endpoint.value === presetEndpoint.value
    ) {
      return option;
    }
  }
  return null;
}

/** Honest route-status message for one option/platform. */
export function providerRouteMessageKey(
  option: ProviderPreset,
  platform: ProviderClientPlatform,
): MessageKey {
  if (option.kind === 'paid') {
    return platform === 'web' ? 'providers.routeApprovedWeb' : 'providers.routeApprovedNative';
  }
  return platform === 'web' ? 'providers.routeCustomWeb' : 'providers.routeCustomNative';
}

/** Honest label for the route list (`supported clients` field). */
export function providerRouteStatusLabelKey(option: ProviderPreset): MessageKey {
  return option.kind === 'paid'
    ? 'providers.clientsOwnerApprovedUnverified'
    : 'providers.presetSupportedClients';
}

/** Message key for the option kind badge. */
export function providerOptionKindKey(option: ProviderPreset): MessageKey {
  switch (option.kind) {
    case 'paid':
      return 'providers.presetKindPaid';
    case 'custom':
      return 'providers.presetKindCustom';
    case 'advanced':
      return 'providers.presetKindAdvanced';
    default: {
      const exhaustive: never = option.kind;
      throw new Error(`unknown setup option: ${String(exhaustive)}`);
    }
  }
}

/** Endpoint helper key for the current option. */
export function providerEndpointHintKey(option: ProviderPreset): MessageKey {
  return option.needsEndpoint ? 'providers.customEndpointHint' : 'providers.paidEndpointHint';
}

/** Safe internal provider id, generated locally and unique in the catalog. */
export function generateProviderId(
  option: ProviderPreset,
  existingIds: readonly string[] = [],
): string {
  const base =
    option.kind === 'paid'
      ? option.presetId
      : option.kind === 'custom'
        ? 'custom-openai'
        : 'custom-anthropic';
  const existing = new Set(existingIds);
  if (!existing.has(base)) {
    return base;
  }
  for (let suffix = 2; suffix < 10_000; suffix += 1) {
    const candidate = `${base}-${String(suffix)}`;
    if (!existing.has(candidate)) {
      return candidate;
    }
  }
  throw new RangeError('No free provider id is available.');
}

const PROVIDER_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Conservative app-side request budgets when a user does not type limits. */
export const SETUP_DEFAULT_CONTEXT_WINDOW = 8192 as const;
export const SETUP_DEFAULT_MAX_OUTPUT_TOKENS = 1024 as const;

export interface ProviderSetupEndpointInput {
  readonly optionId: string | null;
  readonly baseUrl: string;
  readonly allowLanHttp?: boolean;
}

export interface ProviderSetupEndpointValid {
  readonly ok: true;
  readonly option: ProviderPreset;
  /** Canonical endpoint including any base-path prefix. */
  readonly endpoint: string;
  readonly origin: string;
  readonly classification: EndpointClassification;
  /** True when a paid preset's endpoint was edited to a different destination. */
  readonly endpointChangedFromPreset: boolean;
}

export interface ProviderSetupValidationFailure {
  readonly ok: false;
  readonly errorKey: MessageKey;
}

export type ProviderSetupEndpointResult =
  ProviderSetupEndpointValid | ProviderSetupValidationFailure;

/**
 * Validate the chosen option and endpoint. Shared by both shells and by the
 * guided and manual forms.
 */
export function validateProviderSetupEndpoint(
  input: ProviderSetupEndpointInput,
): ProviderSetupEndpointResult {
  const option = providerSetupOption(input.optionId);
  if (option === null) {
    return { ok: false, errorKey: 'providers.chooseRequired' };
  }
  const raw = input.baseUrl.trim();
  if (raw.length === 0) {
    return { ok: false, errorKey: 'providers.endpointInvalid' };
  }
  const normalized = normalizeProviderEndpoint(raw, { path: ['baseUrl'] });
  if (!normalized.ok) {
    return { ok: false, errorKey: 'providers.endpointInvalid' };
  }
  const classified = classifyEndpoint(normalized.value, {
    allowLanHttp: input.allowLanHttp === true,
  });
  if (classified.decision !== 'allow' || classified.origin === null) {
    return { ok: false, errorKey: 'providers.endpointDenied' };
  }
  const presetEndpoint =
    option.baseUrl.length > 0 ? normalizeProviderEndpoint(option.baseUrl) : null;
  const endpointChangedFromPreset =
    presetEndpoint !== null && presetEndpoint.ok && presetEndpoint.value !== normalized.value;
  return {
    ok: true,
    option,
    endpoint: normalized.value,
    origin: classified.origin,
    classification: classified,
    endpointChangedFromPreset,
  };
}

export interface BuildProviderSetupInput {
  readonly optionId: string | null;
  readonly providerId?: string;
  readonly name?: string;
  readonly baseUrl: string;
  readonly protocol?: ProviderProtocol;
  readonly allowLanHttp?: boolean;
  readonly headers?: Readonly<Record<string, string>>;
  readonly existingProviderIds?: readonly string[];
}

export interface BuiltProviderSetup {
  readonly ok: true;
  readonly provider: ProviderDocument;
  readonly endpoint: ProviderSetupEndpointValid;
}

export type BuildProviderSetupResult = BuiltProviderSetup | ProviderSetupValidationFailure;

/**
 * Build the provider record for a guided or manual setup. Credentials are
 * never attached here; the save orchestration issues and binds them.
 */
export function buildProviderSetup(input: BuildProviderSetupInput): BuildProviderSetupResult {
  const endpoint = validateProviderSetupEndpoint({
    optionId: input.optionId,
    baseUrl: input.baseUrl,
    ...(input.allowLanHttp === undefined ? {} : { allowLanHttp: input.allowLanHttp }),
  });
  if (!endpoint.ok) {
    return endpoint;
  }
  const option = endpoint.option;
  const existingIds = input.existingProviderIds ?? [];
  const suppliedProviderId =
    input.providerId !== undefined && input.providerId.trim().length > 0
      ? input.providerId.trim()
      : null;
  const providerId = suppliedProviderId ?? generateProviderId(option, existingIds);
  if (!PROVIDER_ID_PATTERN.test(providerId)) {
    return { ok: false, errorKey: 'providers.idInvalid' };
  }
  if (suppliedProviderId !== null && existingIds.includes(suppliedProviderId)) {
    return { ok: false, errorKey: 'error.conflict' };
  }
  const name =
    input.name !== undefined && input.name.trim().length > 0 ? input.name.trim() : option.safeName;
  if (name.length === 0) {
    return { ok: false, errorKey: 'providers.nameRequired' };
  }
  const protocol = input.protocol ?? option.protocol;

  const headers: Record<string, string> = {};
  if (option.defaultHeaders !== undefined) {
    for (const [header, value] of Object.entries(option.defaultHeaders)) {
      headers[header] = value;
    }
  }
  if (input.headers !== undefined) {
    for (const [header, value] of Object.entries(input.headers)) {
      headers[header] = value;
    }
  }

  const created = createProvider({
    id: providerId,
    name,
    baseUrl: endpoint.endpoint,
    api: protocol,
    allowLanHttp: input.allowLanHttp === true,
    ...(Object.keys(headers).length > 0 ? { headers } : {}),
  });
  if (!created.ok) {
    return { ok: false, errorKey: 'providers.endpointInvalid' };
  }
  return { ok: true, provider: created.value, endpoint };
}

export interface SetupModelInput {
  /** Exact provider wire id entered or selected by the user (may contain `vendor/model`). */
  readonly modelId: string;
  readonly name?: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
  readonly input?: readonly InputModality[];
  /** Protocol/endpoint for capability evidence; both must be supplied to record it. */
  readonly protocol?: ProviderProtocol;
  readonly endpoint?: string;
  /** Existing internal model ids for this provider, to avoid collisions. */
  readonly existingIds?: readonly string[];
}

export interface BuiltSetupModel {
  readonly ok: true;
  readonly model: ModelDocument;
}

export type BuildSetupModelResult = BuiltSetupModel | ProviderSetupValidationFailure;

/**
 * Build a validated model document for the guided flow. Token limits are not
 * required; omitted values use conservative app-side budgets and remain
 * distinguishable from explicit user choices through `capabilityEvidence`.
 *
 * The user enters or selects an exact provider wire id; the safe internal id
 * is generated locally and never uses an arbitrary remote string as a file
 * key or filename.
 */
export function buildSetupModel(providerId: string, input: SetupModelInput): BuildSetupModelResult {
  const wireId = input.modelId.trim();
  if (!isValidWireModelId(wireId)) {
    return { ok: false, errorKey: 'providers.idInvalid' };
  }
  const id = mapWireIdToInternalId(wireId, input.existingIds ?? []);
  if (id === null) {
    return { ok: false, errorKey: 'providers.idInvalid' };
  }
  const contextWindow = input.contextWindow ?? SETUP_DEFAULT_CONTEXT_WINDOW;
  const maxOutputTokens =
    input.maxOutputTokens ??
    Math.min(SETUP_DEFAULT_MAX_OUTPUT_TOKENS, contextWindow > 0 ? contextWindow : 0);
  if (
    !Number.isSafeInteger(contextWindow) ||
    contextWindow <= 0 ||
    !Number.isSafeInteger(maxOutputTokens) ||
    maxOutputTokens <= 0
  ) {
    return { ok: false, errorKey: 'providers.numberInvalid' };
  }
  if (maxOutputTokens > contextWindow) {
    return { ok: false, errorKey: 'providers.numberInvalid' };
  }
  const name = input.name !== undefined && input.name.trim().length > 0 ? input.name.trim() : null;
  const inputModalities =
    input.input !== undefined && input.input.length > 0 ? [...input.input] : (['text'] as const);
  const explicitLimits = input.contextWindow !== undefined || input.maxOutputTokens !== undefined;

  let evidence: readonly CapabilityEvidenceEntry[] | undefined;
  if (input.protocol !== undefined && input.endpoint !== undefined) {
    const normalizedEndpoint = normalizeProviderEndpoint(input.endpoint);
    if (!normalizedEndpoint.ok) {
      return { ok: false, errorKey: 'providers.endpointInvalid' };
    }
    const tuple = { protocol: input.protocol, endpoint: normalizedEndpoint.value, model: wireId };
    evidence = [
      capabilityEvidenceEntry(
        tuple,
        'contextWindow',
        input.contextWindow === undefined ? 'unknown' : 'user',
        input.contextWindow,
      ),
      capabilityEvidenceEntry(
        tuple,
        'maxOutputTokens',
        input.maxOutputTokens === undefined ? 'unknown' : 'user',
        input.maxOutputTokens,
      ),
      capabilityEvidenceEntry(
        tuple,
        'input',
        input.input === undefined || input.input.length === 0 ? 'unknown' : 'user',
        input.input === undefined || input.input.length === 0 ? undefined : [...input.input],
      ),
    ];
  }

  const model: ModelDocument = {
    id,
    provider: providerId,
    ...(name === null ? {} : { name }),
    input: [...inputModalities],
    contextWindow,
    maxOutputTokens,
    source: explicitLimits ? 'user' : 'declared',
    wireId,
    ...(evidence === undefined ? {} : { capabilityEvidence: [...evidence] }),
  };
  return { ok: true, model };
}

export interface ProviderSetupDisclosureInput {
  readonly optionId: string | null;
  readonly baseUrl: string;
  readonly allowLanHttp?: boolean;
  readonly secretMode: 'session' | 'encrypted';
  readonly hasEndpoint: boolean;
  readonly hasKey: boolean;
  readonly hasModel: boolean;
  readonly platform?: ProviderClientPlatform;
  /** Existing provider edit: do not require a fresh option choice. */
  readonly existingProvider?: boolean;
}

export interface ProviderSetupDisclosure {
  readonly option: ProviderPreset | null;
  readonly baseUrl: string;
  readonly destination: string | null;
  readonly destinationKey: string | null;
  /** Always the masked placeholder key, never real secret text. */
  readonly maskedKeyKey: MessageKey;
  readonly keyLifetimeKey: MessageKey;
  readonly testCostKey: MessageKey;
  readonly nextActionKey: MessageKey;
  readonly routeKey: MessageKey | null;
  readonly endpointChangedFromPreset: boolean;
}

/** Disclosure shown before any credential is entered. */
export function buildProviderSetupDisclosure(
  input: ProviderSetupDisclosureInput,
): ProviderSetupDisclosure {
  const option = providerSetupOption(input.optionId);
  const rawBaseUrl = input.baseUrl.trim();
  const baseUrl = rawBaseUrl.length > 0 ? rawBaseUrl : (option?.baseUrl ?? '');
  let destination: string | null = null;
  let destinationKey: string | null = null;
  let endpointChangedFromPreset = false;
  if (baseUrl.length > 0) {
    const normalized = normalizeProviderEndpoint(baseUrl);
    if (normalized.ok) {
      destination = normalized.value;
      const key = providerLocationKey({
        id: option?.presetId ?? 'preview',
        name: option?.safeName ?? 'preview',
        baseUrl: normalized.value,
        api: option?.protocol ?? 'openai-completions',
        allowLanHttp: input.allowLanHttp === true,
      });
      destinationKey = key.ok ? key.value : null;
      if (option !== null && option.baseUrl.length > 0) {
        const preset = normalizeProviderEndpoint(option.baseUrl);
        endpointChangedFromPreset = preset.ok && preset.value !== normalized.value;
      }
    }
  }

  let nextActionKey: MessageKey;
  if (option === null && input.existingProvider !== true) {
    nextActionKey = 'providers.nextActionChoose';
  } else if (!input.hasEndpoint || destination === null || baseUrl.length === 0) {
    nextActionKey = 'providers.nextActionConfirmEndpoint';
  } else if (!input.hasKey) {
    nextActionKey = 'providers.nextActionEnterKey';
  } else if (!input.hasModel) {
    nextActionKey = 'providers.nextActionSelectModel';
  } else {
    nextActionKey = 'providers.nextActionConnect';
  }

  const platform = input.platform ?? 'web';
  return {
    option,
    baseUrl,
    destination,
    destinationKey,
    maskedKeyKey: 'providers.secretPlaceholder',
    keyLifetimeKey:
      input.secretMode === 'session'
        ? 'providers.secretSessionOnly'
        : 'providers.secretSaveEncrypted',
    testCostKey: 'providers.disclosureTestCostValue',
    nextActionKey,
    routeKey: option === null ? null : providerRouteMessageKey(option, platform),
    endpointChangedFromPreset,
  };
}

/** Ordered guided steps (labels live in the message catalog). */
export const PROVIDER_SETUP_STEPS = Object.freeze([
  Object.freeze({ id: 'choose', labelKey: 'providers.stepChoose' as const }),
  Object.freeze({ id: 'endpoint', labelKey: 'providers.stepEndpoint' as const }),
  Object.freeze({ id: 'key', labelKey: 'providers.stepKey' as const }),
  Object.freeze({ id: 'model', labelKey: 'providers.stepModel' as const }),
  Object.freeze({ id: 'connect', labelKey: 'providers.stepConnect' as const }),
]);

export interface DestinationChangeContext {
  readonly history: boolean;
  readonly files: boolean;
  readonly memory: boolean;
}

export interface DestinationChangeDecision {
  readonly required: boolean;
  readonly previous: string | null;
  readonly next: string | null;
  readonly previousLabel: string | null;
  readonly nextLabel: string | null;
  readonly history: boolean;
  readonly files: boolean;
  readonly memory: boolean;
}

/** Human-readable label parsed from a stored provider location key. */
export function destinationKeyLabel(key: string | null): string | null {
  if (key === null) {
    return null;
  }
  try {
    const parsed: unknown = JSON.parse(key);
    if (
      Array.isArray(parsed) &&
      typeof parsed[0] === 'string' &&
      typeof parsed[1] === 'string' &&
      typeof parsed[2] === 'string'
    ) {
      return `${parsed[1]} ${parsed[0]} (${parsed[2]})`;
    }
  } catch {
    // Non-JSON legacy values stay opaque; never invent a host.
  }
  return null;
}

/**
 * Decide whether sending the existing chat to the next destination requires
 * explicit confirmation. Compares the canonical location (endpoint including
 * base path, protocol, provider id), not the credential generation: replacing
 * a key for the same server is not a change of destination.
 */
export function resolveDestinationChange(input: {
  readonly previousLocationKey: string | null;
  readonly nextProvider: Pick<ProviderDocument, 'id' | 'baseUrl' | 'api'>;
  readonly context: DestinationChangeContext;
}): DestinationChangeDecision {
  const nextResult = providerLocationKey({
    id: input.nextProvider.id,
    name: input.nextProvider.id,
    baseUrl: input.nextProvider.baseUrl,
    api: input.nextProvider.api,
    allowLanHttp: false,
  });
  const next = nextResult.ok ? nextResult.value : null;
  const previous = input.previousLocationKey;
  const hasTransferable = input.context.history || input.context.files || input.context.memory;
  const required = previous !== null && next !== null && previous !== next && hasTransferable;
  return {
    required,
    previous,
    next,
    previousLabel: destinationKeyLabel(previous),
    nextLabel: destinationKeyLabel(next),
    history: input.context.history,
    files: input.context.files,
    memory: input.context.memory,
  };
}

/** Credential verification status tracked by the shells per destination. */
export type ProviderCredentialStatus = 'unverified' | 'pending' | 'verified' | 'failed';

/** Credential state consumed by the shared chat readiness resolver. */
export type ProviderCredentialState =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly reason:
        | 'credential-unavailable'
        | 'session-ref-expired'
        | 'credential-pending'
        | 'credential-failed';
    };

/** Pure mapping from stored secret presence + verification status. */
export function credentialStateForStatus(
  hasSecret: boolean,
  status: ProviderCredentialStatus,
): ProviderCredentialState {
  if (!hasSecret) {
    return { available: false, reason: 'credential-unavailable' };
  }
  if (status === 'pending') {
    return { available: false, reason: 'credential-pending' };
  }
  if (status === 'failed') {
    return { available: false, reason: 'credential-failed' };
  }
  return { available: true };
}

export interface ProviderCredentialStatusStore {
  get(locationKey: string): ProviderCredentialStatus;
  set(locationKey: string, status: ProviderCredentialStatus): void;
  clear(locationKey?: string): void;
  subscribe(listener: () => void): () => void;
}

/** Small pure status registry; the shells own one instance per app process. */
export function createProviderCredentialStatusStore(): ProviderCredentialStatusStore {
  const statuses = new Map<string, ProviderCredentialStatus>();
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) {
      listener();
    }
  };
  return {
    get(locationKey) {
      return statuses.get(locationKey) ?? 'unverified';
    },
    set(locationKey, status) {
      if (statuses.get(locationKey) === status) {
        return;
      }
      statuses.set(locationKey, status);
      notify();
    },
    clear(locationKey) {
      if (locationKey === undefined) {
        if (statuses.size === 0) {
          return;
        }
        statuses.clear();
      } else if (!statuses.delete(locationKey)) {
        return;
      }
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** True when a Test failure means the key itself is unusable. */
export function isCredentialFailureError(error: {
  readonly code: string;
  readonly status?: number;
}): boolean {
  if (error.code === 'MissingSecret') {
    return true;
  }
  if (error.code === 'HttpStatus') {
    return error.status === 401 || error.status === 403;
  }
  return false;
}
