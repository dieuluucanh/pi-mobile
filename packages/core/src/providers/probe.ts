/**
 * The `Probe` use case (F2 Step 17).
 *
 * Probe is best effort and opt-in: it runs only after a successful Test and on
 * an explicit request. It performs exactly one bounded metadata request (no
 * inference), derives only what the endpoint reports (model id, context window
 * and max output tokens when present), and writes the merged catalog through
 * an injected catalog port with its expected revision.
 *
 * Capability precedence is `user > probed > declared` (see `rules.ts`): a
 * `user`-sourced model is never modified, a `probed` model is refreshed, and a
 * `declared` model gains reported values and becomes `probed` only when at
 * least one value was filled. Unknown values stay unknown.
 */

import type {
  CapabilityEvidenceEntry,
  ConfigCatalog,
  ModelDocument,
  ProviderDocument,
  ResolvedConfig,
} from '../contracts/index.js';
import { preflightProviderEndpoint } from '../endpoints/preflight.js';
import {
  resolveProviderCredentials,
  type ProviderCredentials,
  type SecretSource,
} from '../transport/credentials.js';
import { createTransportError, type TransportError } from '../transport/errors.js';
import {
  capabilityEvidenceEntry,
  capabilityEvidenceFor,
  modelWireId,
  upsertCapabilityEvidence,
  type CapabilityEvidenceTuple,
} from './model-identity.js';
import { mergeModelCapabilities, normalizeProviderEndpoint, providerCheckKey } from './rules.js';

/** The endpoint's metadata response is bounded to this many models. */
export const PROVIDER_PROBE_MAX_MODELS = 200 as const;

/** One model as reported by the metadata endpoint. Absent fields stay absent. */
export interface ProviderMetadataModel {
  readonly id: string;
  readonly contextWindow?: number;
  readonly maxOutputTokens?: number;
}

export interface ProviderMetadataRequest {
  readonly provider: ProviderDocument;
  /** Header values are non-enumerable and only the transport reads them. */
  readonly credentials: ProviderCredentials;
  readonly signal: AbortSignal;
}

export interface ProviderMetadataSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly models: readonly ProviderMetadataModel[];
}

export type ProviderMetadataOutcome =
  ProviderMetadataSuccess | { readonly ok: false; readonly error: TransportError };

/** One bounded metadata request; the storage adapter owns the HTTP details. */
export interface ProviderMetadataTransport {
  fetchModels(request: ProviderMetadataRequest): Promise<ProviderMetadataOutcome>;
}

/** The catalog row and its optimistic revision. */
export interface ProviderCatalogSnapshot {
  readonly catalog: ConfigCatalog;
  readonly revision: number;
}

/**
 * The narrow catalog port Probe needs.
 *
 * Storage's `ProviderCatalogRepository` satisfies it structurally; the write
 * is optimistic and refuses a stale expected revision.
 */
export interface ProviderCatalogPort {
  get(): Promise<ProviderCatalogSnapshot | null>;
  put(catalog: ConfigCatalog, expectedRevision: number | null): Promise<ProviderCatalogSnapshot>;
}

/** Probe was requested before a successful Test. Nothing was sent. */
export interface ProbeRequiresTest {
  readonly code: 'ProbeRequiresTest';
  readonly message: string;
}

export type ProbeError = TransportError | ProbeRequiresTest;

export interface ProviderProbeDependencies {
  readonly config: ResolvedConfig;
  readonly secretSource: SecretSource;
  readonly metadata: ProviderMetadataTransport;
  readonly catalog: ProviderCatalogPort;
  readonly signal: AbortSignal;
  readonly now: () => number;
  /** True only when the most recent explicit Test succeeded. */
  readonly testPassed: boolean;
  /**
   * Optional check key captured when Test succeeded. When present, Probe
   * refuses before reading a secret or sending anything if the current
   * provider/model configuration no longer matches it.
   */
  readonly testedCheckKey?: string;
}

export interface ProviderProbeSuccess {
  readonly ok: true;
  readonly status: number;
  readonly origin: string;
  readonly latencyMs: number;
  /** Number of models the endpoint reported (after the 200-model bound). */
  readonly reportedModels: number;
  /** Catalog model ids whose record changed. */
  readonly updatedModels: readonly string[];
  readonly revision: number;
  readonly written: boolean;
}

export interface ProviderProbeFailure {
  readonly ok: false;
  readonly error: ProbeError;
  readonly origin: string | null;
  readonly latencyMs: number;
}

export type ProviderProbeResult = ProviderProbeSuccess | ProviderProbeFailure;

export function isProbeRequiresTest(error: ProbeError): error is ProbeRequiresTest {
  return error.code === 'ProbeRequiresTest';
}

function failure(
  error: ProbeError,
  origin: string | null,
  latencyMs: number,
): ProviderProbeFailure {
  return { ok: false, error, origin, latencyMs };
}

function emptyCatalog(provider: ProviderDocument, model: ModelDocument | null): ConfigCatalog {
  return {
    schemaVersion: 2,
    providers: [provider],
    models: model === null ? [] : [model],
  };
}

/**
 * Merge reported values into one catalog model.
 *
 * A declared model's stored numbers are declarations, not user choices, so
 * they are treated as unresolved for the merge and restored when the endpoint
 * reports nothing. A user-sourced model is returned unchanged.
 */
function applyReport(
  model: ModelDocument,
  report: ProviderMetadataModel,
  tuple: CapabilityEvidenceTuple,
): ModelDocument {
  if (model.source === 'user') {
    return model;
  }

  const declared = model.source === 'declared';
  const merged = mergeModelCapabilities(
    {
      source: model.source,
      contextWindow: declared ? null : model.contextWindow,
      maxOutputTokens: declared ? null : model.maxOutputTokens,
    },
    {
      ...(report.contextWindow === undefined ? {} : { contextWindow: report.contextWindow }),
      ...(report.maxOutputTokens === undefined ? {} : { maxOutputTokens: report.maxOutputTokens }),
    },
  );

  const contextWindow = merged.contextWindow ?? model.contextWindow;
  const maxOutputTokens = merged.maxOutputTokens ?? model.maxOutputTokens;

  const additions: CapabilityEvidenceEntry[] = [];
  const existingContext = capabilityEvidenceFor(model, tuple, 'contextWindow');
  if (existingContext?.source !== 'user') {
    if (report.contextWindow !== undefined) {
      additions.push(
        capabilityEvidenceEntry(tuple, 'contextWindow', 'probed', report.contextWindow),
      );
    } else if (existingContext === null) {
      additions.push(capabilityEvidenceEntry(tuple, 'contextWindow', 'unknown'));
    }
  }
  const existingOutput = capabilityEvidenceFor(model, tuple, 'maxOutputTokens');
  if (existingOutput?.source !== 'user') {
    if (report.maxOutputTokens !== undefined) {
      additions.push(
        capabilityEvidenceEntry(tuple, 'maxOutputTokens', 'probed', report.maxOutputTokens),
      );
    } else if (existingOutput === null) {
      additions.push(capabilityEvidenceEntry(tuple, 'maxOutputTokens', 'unknown'));
    }
  }

  if (
    contextWindow === model.contextWindow &&
    maxOutputTokens === model.maxOutputTokens &&
    merged.source === model.source &&
    additions.length === 0
  ) {
    return model;
  }
  const nextEvidence =
    additions.length === 0
      ? model.capabilityEvidence
      : [...upsertCapabilityEvidence(model.capabilityEvidence, additions)];
  return {
    ...model,
    contextWindow,
    maxOutputTokens,
    source: merged.source,
    ...(nextEvidence === undefined ? {} : { capabilityEvidence: nextEvidence }),
  };
}

/**
 * Run one explicit Probe.
 *
 * No request is sent unless `testPassed` is true and the endpoint preflight
 * allows it. The metadata transport enforces its own 5 s deadline and 32 KiB
 * cap; this function enforces the 200-model bound again and never sends an
 * inference request.
 */
export async function probeProvider(
  dependencies: ProviderProbeDependencies,
): Promise<ProviderProbeResult> {
  const { config, secretSource, metadata, catalog, signal, now, testPassed, testedCheckKey } =
    dependencies;

  if (!testPassed) {
    return failure(
      { code: 'ProbeRequiresTest', message: 'A successful Test is required before probing.' },
      null,
      0,
    );
  }

  const preflight = preflightProviderEndpoint(config);
  if (!preflight.ok) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  const { endpoint } = preflight.value;
  if (endpoint.decision !== 'allow' || endpoint.origin === null) {
    return failure(createTransportError('EndpointDenied'), null, 0);
  }
  const origin = endpoint.origin;

  const provider = config.provider;
  if (provider === null) {
    return failure(createTransportError('EndpointDenied'), origin, 0);
  }

  if (testedCheckKey !== undefined) {
    const currentKey = providerCheckKey(provider, config.model);
    if (!currentKey.ok || currentKey.value !== testedCheckKey) {
      return failure(
        { code: 'ProbeRequiresTest', message: 'A successful Test is required before probing.' },
        null,
        0,
      );
    }
  }

  const resolved = await resolveProviderCredentials(provider, secretSource);
  if (!resolved.ok) {
    return failure(resolved.error, origin, 0);
  }

  const started = now();
  let outcome: ProviderMetadataOutcome;
  try {
    outcome = await metadata.fetchModels({ provider, credentials: resolved.credentials, signal });
  } catch {
    return failure(createTransportError('Network'), origin, Math.max(0, now() - started));
  }
  const latencyMs = Math.max(0, now() - started);

  if (!outcome.ok) {
    return failure(outcome.error, origin, latencyMs);
  }
  if (outcome.status !== 200) {
    return failure(createTransportError('HttpStatus', outcome.status), origin, latencyMs);
  }

  const reported = outcome.models.slice(0, PROVIDER_PROBE_MAX_MODELS);
  const byWireId = new Map<string, ProviderMetadataModel>();
  for (const model of reported) {
    if (!byWireId.has(model.id)) {
      byWireId.set(model.id, model);
    }
  }

  const normalizedEndpoint = normalizeProviderEndpoint(provider.baseUrl, {
    path: ['baseUrl'],
  });
  const evidenceTuple: CapabilityEvidenceTuple = {
    protocol: provider.api,
    endpoint: normalizedEndpoint.ok ? normalizedEndpoint.value : provider.baseUrl,
    model: '',
  };

  const snapshot = await catalog.get();
  const base = snapshot?.catalog ?? emptyCatalog(provider, config.model);

  const updatedModels: string[] = [];
  const models = base.models.map((model) => {
    if (model.provider !== provider.id) {
      return model;
    }
    const report = byWireId.get(modelWireId(model));
    if (report === undefined) {
      return model;
    }
    const next = applyReport(model, report, { ...evidenceTuple, model: modelWireId(model) });
    if (next !== model) {
      updatedModels.push(model.id);
    }
    return next;
  });

  if (snapshot !== null && updatedModels.length === 0) {
    return {
      ok: true,
      status: outcome.status,
      origin,
      latencyMs,
      reportedModels: reported.length,
      updatedModels,
      revision: snapshot.revision,
      written: false,
    };
  }

  const nextCatalog: ConfigCatalog = { ...base, models };
  const written = await catalog.put(nextCatalog, snapshot?.revision ?? null);

  return {
    ok: true,
    status: outcome.status,
    origin,
    latencyMs,
    reportedModels: reported.length,
    updatedModels,
    revision: written.revision,
    written: true,
  };
}
