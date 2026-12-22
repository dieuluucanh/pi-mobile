/**
 * Mobile provider settings helpers.
 *
 * Pure form/catalog logic shared by the provider list and editor:
 *
 * - provider and model documents are built through the core rules
 *   (`createProvider` / `updateProvider`), so endpoint normalization and the
 *   LAN-consent reset on an endpoint edit are the same decisions the rest of
 *   the product uses;
 * - every catalog mutation is a new immutable value the caller writes through
 *   `ProviderCatalogRepository`; nothing here touches storage;
 * - a selection is validated with `resolveConfig` before Test/Probe run, so
 *   the screen can never send with a config the product would refuse;
 * - capability source labels are honest (`user`/`probed`/`declared`) and an
 *   unknown value is a hint to probe, never a fabricated default.
 */
import {
  classifyEndpoint,
  createProvider,
  isSecretRef,
  resolveConfig,
  updateProvider,
  type ConfigCatalog,
  type ContractResult,
  type EndpointClassification,
  type InputModality,
  type MessageKey,
  type ModelDocument,
  type ModelSource,
  type ProviderDocument,
  type ProviderProtocol,
  type ResolvedConfig,
  type SecretRef,
} from '@pi-mobile/core';

/**
 * Encode text as UTF-8 without a host `TextEncoder`.
 *
 * Hermes has no `TextEncoder`, so the secret bytes are produced here exactly
 * like `TextEncoder` would (lone surrogates become U+FFFD).
 */
export function encodeSecretText(text: string): Uint8Array {
  const bytes: number[] = [];
  for (let index = 0; index < text.length; index += 1) {
    let code = text.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const low = index + 1 < text.length ? text.charCodeAt(index + 1) : 0;
      if (low >= 0xdc00 && low <= 0xdfff) {
        code = 0x10000 + ((code - 0xd800) << 10) + (low - 0xdc00);
        index += 1;
      } else {
        code = 0xfffd;
      }
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      code = 0xfffd;
    }

    if (code < 0x80) {
      bytes.push(code);
    } else if (code < 0x800) {
      bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
    } else if (code < 0x10000) {
      bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    } else {
      bytes.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      );
    }
  }
  return Uint8Array.from(bytes);
}

/** Valid workspace id used only to resolve a provider selection for Test/Probe. */
export const PROVIDER_SETTINGS_WORKSPACE_ID = '00000000-0000-4000-8000-000000000000' as const;

/** An empty catalog: the state before the first write. */
export const EMPTY_CATALOG: ConfigCatalog = Object.freeze({
  schemaVersion: 1 as const,
  providers: [],
  models: [],
});

/** Technical protocol names shown next to a provider. */
export const PROVIDER_PROTOCOL_LABELS = {
  'openai-completions': 'OpenAI completions',
  'openai-responses': 'OpenAI responses',
  'anthropic-messages': 'Anthropic messages',
} satisfies Record<ProviderProtocol, string>;

/** Model input modality names. */
export const MODEL_INPUT_LABELS = {
  text: 'Text',
  image: 'Image',
  audio: 'Audio',
  video: 'Video',
  file: 'File',
} satisfies Record<InputModality, string>;

/** All input modalities in the contract's fixed order. */
export const MODEL_INPUT_MODALITIES = Object.keys(MODEL_INPUT_LABELS) as readonly InputModality[];

export interface ProviderFormValues {
  readonly id: string;
  readonly name: string;
  readonly baseUrl: string;
  readonly api: ProviderProtocol;
  readonly allowLanHttp: boolean;
}

export const EMPTY_PROVIDER_FORM: ProviderFormValues = Object.freeze({
  id: '',
  name: '',
  baseUrl: '',
  api: 'openai-completions',
  allowLanHttp: false,
});

export interface ModelFormValues {
  readonly id: string;
  readonly name: string;
  readonly contextWindow: string;
  readonly maxOutputTokens: string;
  readonly input: readonly InputModality[];
}

export const EMPTY_MODEL_FORM: ModelFormValues = Object.freeze({
  id: '',
  name: '',
  contextWindow: '',
  maxOutputTokens: '',
  input: ['text'] as const,
});

export function providerFormValues(provider: ProviderDocument): ProviderFormValues {
  return {
    id: provider.id,
    name: provider.name,
    baseUrl: provider.baseUrl,
    api: provider.api,
    allowLanHttp: provider.allowLanHttp === true,
  };
}

export function modelFormValues(model: ModelDocument): ModelFormValues {
  return {
    id: model.id,
    name: model.name ?? '',
    contextWindow: String(model.contextWindow),
    maxOutputTokens: String(model.maxOutputTokens),
    input: model.input,
  };
}

/**
 * Build the provider document for a create or edit.
 *
 * `updateProvider` clears LAN consent when the normalized endpoint actually
 * changes, even if the form still carries the old toggle value.
 */
export function buildProvider(
  values: ProviderFormValues,
  current?: ProviderDocument,
): ContractResult<ProviderDocument> {
  const name = values.name.trim();
  const baseUrl = values.baseUrl.trim();
  if (current === undefined) {
    return createProvider({
      id: values.id.trim(),
      name,
      baseUrl,
      api: values.api,
      allowLanHttp: values.allowLanHttp,
    });
  }
  return updateProvider(current, {
    name,
    baseUrl,
    api: values.api,
    allowLanHttp: values.allowLanHttp,
  });
}

function parsePositiveInteger(value: string): number | null {
  const trimmed = value.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

/**
 * Build a user-sourced model document.
 *
 * A saved model is always `user`: the capabilities were typed by the person,
 * so a later probe must never overwrite them (the core merge rule). Unknown
 * (empty) capabilities are refused here with `null`, and the screen shows the
 * probe hint instead of a default.
 */
export function buildModel(
  providerId: string,
  values: ModelFormValues,
): ContractResult<ModelDocument> {
  const contextWindow = parsePositiveInteger(values.contextWindow);
  const maxOutputTokens = parsePositiveInteger(values.maxOutputTokens);
  if (contextWindow === null || maxOutputTokens === null) {
    return { ok: false, error: { code: 'InvalidDocument', path: [], detail: 'shape' } };
  }
  const name = values.name.trim();
  const input = values.input.length === 0 ? (['text'] as const) : values.input;
  const model: ModelDocument = {
    id: values.id.trim(),
    provider: providerId,
    input: [...input],
    contextWindow,
    maxOutputTokens,
    source: 'user',
  };
  return {
    ok: true,
    value: name.length === 0 ? model : { ...model, name },
  };
}

export function providerById(
  catalog: ConfigCatalog,
  providerId: string,
): ProviderDocument | undefined {
  return catalog.providers.find((provider) => provider.id === providerId);
}

export function modelById(
  catalog: ConfigCatalog,
  providerId: string,
  modelId: string,
): ModelDocument | undefined {
  return catalog.models.find((model) => model.provider === providerId && model.id === modelId);
}

export function modelsOf(catalog: ConfigCatalog, providerId: string): readonly ModelDocument[] {
  return catalog.models.filter((model) => model.provider === providerId);
}

export function withProvider(catalog: ConfigCatalog, provider: ProviderDocument): ConfigCatalog {
  const exists = catalog.providers.some((candidate) => candidate.id === provider.id);
  if (!exists) {
    return { ...catalog, providers: [...catalog.providers, provider] };
  }
  return {
    ...catalog,
    providers: catalog.providers.map((candidate) =>
      candidate.id === provider.id ? provider : candidate,
    ),
  };
}

/** Remove one provider and every model that belongs to it. */
export function withoutProvider(catalog: ConfigCatalog, providerId: string): ConfigCatalog {
  return {
    ...catalog,
    providers: catalog.providers.filter((provider) => provider.id !== providerId),
    models: catalog.models.filter((model) => model.provider !== providerId),
  };
}

export function withModel(catalog: ConfigCatalog, model: ModelDocument): ConfigCatalog {
  const exists = catalog.models.some(
    (candidate) => candidate.provider === model.provider && candidate.id === model.id,
  );
  if (!exists) {
    return { ...catalog, models: [...catalog.models, model] };
  }
  return {
    ...catalog,
    models: catalog.models.map((candidate) =>
      candidate.provider === model.provider && candidate.id === model.id ? model : candidate,
    ),
  };
}

export function withoutModel(catalog: ConfigCatalog, model: ModelDocument): ConfigCatalog {
  return {
    ...catalog,
    models: catalog.models.filter(
      (candidate) => !(candidate.provider === model.provider && candidate.id === model.id),
    ),
  };
}

/** Every declared credential reference of one provider, in slot order. */
export function providerSecretRefs(provider: ProviderDocument): readonly SecretRef[] {
  const candidates: unknown[] = [
    provider.credentials?.apiKey,
    provider.credentials?.api_key,
    provider.headers?.authorization,
    provider.headers?.['x-api-key'],
    provider.options?.apikey,
    provider.options?.api_key,
  ];
  const refs: SecretRef[] = [];
  for (const candidate of candidates) {
    if (isSecretRef(candidate) && !refs.includes(candidate)) {
      refs.push(candidate);
    }
  }
  return refs;
}

export function providerHasSecret(provider: ProviderDocument): boolean {
  return providerSecretRefs(provider).length > 0;
}

function withClearedOptions(
  provider: ProviderDocument,
  options: NonNullable<ProviderDocument['options']>,
): ProviderDocument {
  if (Object.keys(options).length === 0) {
    const { options: _options, ...rest } = provider;
    return rest;
  }
  return { ...provider, options };
}

/**
 * Replace every credential slot with one reference.
 *
 * A provider holds at most one key from this screen: keeping an older header
 * or option reference would leave an unreachable secret behind and make the
 * effective key ambiguous.
 */
export function withProviderSecret(provider: ProviderDocument, ref: SecretRef): ProviderDocument {
  const headers = { ...(provider.headers ?? {}) };
  const options = { ...(provider.options ?? {}) };
  delete headers.authorization;
  delete headers['x-api-key'];
  delete options.apikey;
  delete options.api_key;
  const next: ProviderDocument = { ...provider, credentials: { apiKey: ref } };
  if (Object.keys(headers).length === 0) {
    const { headers: _headers, ...rest } = next;
    return withClearedOptions(rest, options);
  }
  return withClearedOptions({ ...next, headers }, options);
}

/** Remove every credential reference from one provider. */
export function withoutProviderSecret(provider: ProviderDocument): ProviderDocument {
  const headers = { ...(provider.headers ?? {}) };
  const options = { ...(provider.options ?? {}) };
  delete headers.authorization;
  delete headers['x-api-key'];
  delete options.apikey;
  delete options.api_key;
  const { credentials: _credentials, ...rest } = provider;
  let next: ProviderDocument = rest;
  if (Object.keys(headers).length > 0) {
    next = { ...next, headers };
  }
  if (Object.keys(options).length > 0) {
    next = { ...next, options };
  }
  return next;
}

/** Offline endpoint classification for the form's origin/warning display. */
export function endpointFor(provider: ProviderDocument): EndpointClassification {
  return classifyEndpoint(provider.baseUrl, { allowLanHttp: provider.allowLanHttp === true });
}

/**
 * Resolve one provider/model selection exactly as the product would.
 *
 * The workspace is a minimal valid document that selects the pair; no
 * workspace data is mutated or persisted by this helper.
 */
export function resolveProviderSelection(
  catalog: ConfigCatalog,
  providerId: string,
  modelId: string | null,
): ContractResult<ResolvedConfig> {
  const workspace = {
    schemaVersion: 1 as const,
    workspace_id: PROVIDER_SETTINGS_WORKSPACE_ID,
    name: 'Provider settings',
    provider: providerId,
  };
  return resolveConfig({
    workspace:
      modelId === null
        ? workspace
        : { ...workspace, model: { provider: providerId, model: modelId } },
    catalog,
  });
}

/** Honest capability-source label key. */
export function capabilitySourceKey(source: ModelSource): MessageKey {
  switch (source) {
    case 'user':
      return 'providers.capabilityUser';
    case 'probed':
      return 'providers.capabilityProbed';
    case 'declared':
      return 'providers.capabilityDeclared';
    default: {
      const exhaustive: never = source;
      throw new Error(`unknown model source: ${String(exhaustive)}`);
    }
  }
}

/** True when a capability value is unknown and should render as a probe hint. */
export function capabilityUnknown(value: number | null | undefined): boolean {
  return value === null || value === undefined;
}
