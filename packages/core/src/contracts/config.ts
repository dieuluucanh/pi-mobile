import { resolveSecurityBudget, type SecurityBudget } from '../security/budget.js';
import {
  isNormalizedRecord,
  normalizeOwnData,
  type KnownPathTree,
  type NormalizedRecord,
} from '../security/own-data.js';
import {
  appendSafePath,
  UNKNOWN_PATH_SEGMENT,
  type SafePath,
  type SafePathSegment,
} from '../security/paths.js';
import {
  contractError,
  prefixContractError,
  type ContractError,
  type ContractResult,
} from './errors.js';
import {
  parseConfigCatalogDocument,
  parseConfigLayerDocument,
  parseWorkspaceDocument,
  type ParseOptions,
} from './parse.js';
import {
  PRODUCT_SCHEMA_VERSION,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type MemoryScope,
  type ModelDocument,
  type ModelReference,
  type PreprocessingPolicyData,
  type ProjectDefaults,
  type ProviderDocument,
  type ThinkingConfig,
  type ThinkingLevel,
  type ToolPolicyData,
  type WorkspaceDocument,
  type WorkspaceTrust,
} from './schema.js';

/**
 * Closed per-field configuration precedence:
 * built-in defaults -> global -> workspace -> use case -> session.
 *
 * Only the v1 allowlist below participates. Whole provider records, `baseUrl`,
 * LAN consent (`allowLanHttp`), credential refs/headers/options, workspace
 * trust, workspace scope grants and execution permission are **not**
 * overrides; a strict layer schema refuses them.
 *
 * Layer semantics (per field):
 * - provider/model/profile/use-case references: omitted inherits, `null`
 *   clears, an explicit value replaces as a unit; model refs carry both
 *   provider and model identity.
 * - fallback models: default `[]`; omitted inherits, an explicit array
 *   replaces (including `[]` to clear); no null, concatenation or remap.
 * - thinking: defaults off; `enabled`/`level` inherit independently; explicit
 *   `enabled: false` is a value, not omission.
 * - system prompt: opaque leaf; omitted inherits, `""` explicitly clears.
 * - memory request: defaults `off`; omitted inherits, `off` clears. The
 *   workspace `memoryScope` is an upper bound only, not a request; no request
 *   grants capture or writes, and `policy.allowGlobalMemory` grants nothing.
 * - tools/preprocessing policy: carried as inert data only. The resolved
 *   result always reports `execution: false`; no layer can grant execution,
 *   and null/omission cannot elevate authority.
 */

const MEMORY_SCOPE_RANK: Readonly<Record<MemoryScope, number>> = Object.freeze({
  off: 0,
  workspace: 1,
  global: 2,
});

interface ProjectedLayer {
  readonly provider: string | null | undefined;
  readonly model: ModelReference | null | undefined;
  readonly profile: string | null | undefined;
  readonly thinking: ThinkingConfig | undefined;
  readonly useCase: string | null | undefined;
  readonly fallbackModels: readonly ModelReference[] | undefined;
  readonly systemPrompt: string | undefined;
  readonly memory: MemoryScope | undefined;
  readonly tools: ToolPolicyData | undefined;
  readonly preprocessing: PreprocessingPolicyData | undefined;
}

interface MergeState {
  readonly provider: string | null;
  readonly model: ModelReference | null;
  readonly profile: string | null;
  readonly thinking: { readonly enabled: boolean; readonly level: ThinkingLevel | null };
  readonly useCase: string | null;
  readonly fallbackModels: readonly ModelReference[];
  readonly systemPrompt: string | null;
  readonly memory: MemoryScope;
  readonly tools: ToolPolicyData | null;
  readonly preprocessing: PreprocessingPolicyData | null;
}

interface CatalogMaps {
  readonly providerById: ReadonlyMap<string, ProviderDocument>;
  readonly modelByKey: ReadonlyMap<string, ModelDocument>;
}

interface ResolveContext {
  readonly maps: CatalogMaps;
  readonly ceiling: MemoryScope;
  readonly budget: SecurityBudget;
}

const BUILT_IN: MergeState = Object.freeze({
  provider: null,
  model: null,
  profile: null,
  thinking: Object.freeze({ enabled: false, level: null }),
  useCase: null,
  fallbackModels: Object.freeze([]),
  systemPrompt: null,
  memory: 'off',
  tools: null,
  preprocessing: null,
});

export interface ResolvedFallback {
  readonly ref: ModelReference;
  readonly model: ModelDocument;
}
/**
 * Fully validated effective configuration.
 *
 * `provider` is the effective provider record selected by the explicit
 * provider reference; a non-null model never implies or derives one. Its own
 * `baseUrl` and `allowLanHttp` stay paired, so Step 6 can classify exactly
 * that record. `fallbacks` retain their own provider qualification and order
 * and are never selected, retargeted or assigned another provider's consent
 * here.
 */
export interface ResolvedConfig {
  readonly schemaVersion: typeof PRODUCT_SCHEMA_VERSION;
  readonly workspaceId: string;
  readonly projectId: string;
  readonly trust: WorkspaceTrust;
  readonly memoryScopeCeiling: MemoryScope;
  readonly provider: ProviderDocument | null;
  readonly model: ModelDocument | null;
  readonly profile: string | null;
  readonly thinking: { readonly enabled: boolean; readonly level: ThinkingLevel | null };
  readonly useCase: string | null;
  readonly fallbacks: readonly ResolvedFallback[];
  readonly systemPrompt: string | null;
  readonly memory: {
    readonly scope: MemoryScope;
    readonly capture: false;
    readonly writes: false;
  };
  readonly tools: { readonly execution: false; readonly requested: ToolPolicyData | null };
  readonly preprocessing: {
    readonly execution: false;
    readonly requested: PreprocessingPolicyData | null;
  };
}

export interface ResolveConfigInput {
  /** Raw `workspace.json` value; parsed with the v0/v1 workspace contract. */
  readonly workspace: unknown;
  /** Raw versioned provider/model catalog. */
  readonly catalog: unknown;
  /** Raw global config layer. */
  readonly global?: unknown;
  /** Raw use-case/profile config layer for the active use case. */
  readonly useCase?: unknown;
  /** Raw session config layer. */
  readonly session?: unknown;
  /** Optional project id whose defaults overlay the workspace layer. */
  readonly projectId?: string;
}

/** Closed envelope allowlist for `resolveConfig`. */
const RESOLVE_ENVELOPE_KEYS: ReadonlySet<string> = new Set([
  'workspace',
  'catalog',
  'global',
  'useCase',
  'session',
  'projectId',
]);

const RESOLVE_ENVELOPE_KNOWN_PATHS: KnownPathTree = {
  workspace: true,
  catalog: true,
  global: true,
  useCase: true,
  session: true,
  projectId: true,
};

function hasOwn(record: NormalizedRecord, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/**
 * Normalize the full caller envelope through Step 2 own-data before reading
 * any field, so a getter, inherited property, cycle, accessor or exotic value
 * is refused without being invoked. Unknown envelope keys are refused rather
 * than silently ignored; their name is masked as `*`.
 */
function readResolveEnvelope(
  input: unknown,
  budget: SecurityBudget,
): ContractResult<NormalizedRecord> {
  const normalized = normalizeOwnData(input, {
    budget,
    knownPaths: RESOLVE_ENVELOPE_KNOWN_PATHS,
  });
  if (!normalized.ok) {
    return {
      ok: false,
      error: contractError(
        'InvalidDocument',
        normalized.error.path,
        'normalization',
        normalized.error,
      ),
    };
  }
  if (!isNormalizedRecord(normalized.value)) {
    return { ok: false, error: contractError('InvalidDocument', [], 'shape') };
  }
  const envelope = normalized.value;
  for (const key of Object.getOwnPropertyNames(envelope)) {
    if (!RESOLVE_ENVELOPE_KEYS.has(key)) {
      return {
        ok: false,
        error: contractError('InvalidDocument', [UNKNOWN_PATH_SEGMENT], 'shape'),
      };
    }
  }
  return { ok: true, value: envelope };
}

function at(base: SafePath, segment: SafePathSegment, budget: SecurityBudget): SafePath {
  return appendSafePath(base, segment, budget.maxPathSegments);
}

function modelKey(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
}

function buildMaps(catalog: ConfigCatalog): CatalogMaps {
  const providerById = new Map<string, ProviderDocument>();
  for (const provider of catalog.providers) {
    providerById.set(provider.id, provider);
  }
  const modelByKey = new Map<string, ModelDocument>();
  for (const model of catalog.models) {
    modelByKey.set(modelKey(model.provider, model.id), model);
  }
  return { providerById, modelByKey };
}

function projectConfigLayer(document: ConfigLayerDocument): ProjectedLayer {
  return {
    provider: document.provider,
    model: document.model,
    profile: document.profile,
    thinking: document.thinking,
    useCase: document.useCase,
    fallbackModels: document.fallbackModels,
    systemPrompt: document.systemPrompt,
    memory: document.memory,
    tools: document.tools,
    preprocessing: document.preprocessing,
  };
}

/**
 * The workspace document's override-shaped fields are the workspace layer.
 * `memoryScope` is only the validated ceiling; the optional `memory` leaf is
 * the workspace's own request. Workspace `policy` data is carried but never
 * grants execution or global-memory access.
 */
function projectWorkspace(document: WorkspaceDocument): ProjectedLayer {
  return {
    provider: document.provider,
    model: document.model,
    profile: document.profile,
    thinking: document.thinking,
    useCase: document.useCase,
    fallbackModels: document.fallbackModels,
    systemPrompt: document.systemPrompt,
    memory: document.memory,
    tools: document.policy.tools ?? undefined,
    preprocessing: document.policy.preprocessing ?? undefined,
  };
}

/**
 * A project's optional defaults are an overlay inside the workspace layer on
 * the same closed allowlist. They cannot carry provider records, URLs, LAN
 * consent, credentials, trust or execution permission.
 */
function projectProjectDefaults(defaults: ProjectDefaults): ProjectedLayer {
  return {
    provider: defaults.provider,
    model: defaults.model,
    profile: defaults.profile,
    thinking: defaults.thinking,
    useCase: defaults.useCase,
    fallbackModels: defaults.fallbackModels,
    systemPrompt: defaults.systemPrompt,
    memory: defaults.memory,
    tools: defaults.tools,
    preprocessing: defaults.preprocessing,
  };
}

function mergeLayer(state: MergeState, layer: ProjectedLayer): MergeState {
  const thinking: { enabled: boolean; level: ThinkingLevel | null } =
    layer.thinking === undefined
      ? { enabled: state.thinking.enabled, level: state.thinking.level }
      : {
          enabled:
            layer.thinking.enabled === undefined ? state.thinking.enabled : layer.thinking.enabled,
          level: layer.thinking.level === undefined ? state.thinking.level : layer.thinking.level,
        };
  return {
    provider: layer.provider === undefined ? state.provider : layer.provider,
    model: layer.model === undefined ? state.model : layer.model,
    profile: layer.profile === undefined ? state.profile : layer.profile,
    thinking,
    useCase: layer.useCase === undefined ? state.useCase : layer.useCase,
    fallbackModels:
      layer.fallbackModels === undefined ? state.fallbackModels : layer.fallbackModels,
    systemPrompt: layer.systemPrompt === undefined ? state.systemPrompt : layer.systemPrompt,
    memory: layer.memory === undefined ? state.memory : layer.memory,
    tools: layer.tools === undefined ? state.tools : layer.tools,
    preprocessing: layer.preprocessing === undefined ? state.preprocessing : layer.preprocessing,
  };
}

function validateModelReference(
  reference: ModelReference,
  base: SafePath,
  maps: CatalogMaps,
  budget: SecurityBudget,
): ContractError | undefined {
  if (!maps.providerById.has(reference.provider)) {
    return contractError('UnknownProviderId', at(base, 'provider', budget), 'missing-reference');
  }
  if (!maps.modelByKey.has(modelKey(reference.provider, reference.model))) {
    return contractError('UnknownModelId', at(base, 'model', budget), 'missing-reference');
  }
  return undefined;
}

function validateLayer(
  layer: ProjectedLayer,
  base: SafePath,
  context: ResolveContext,
): ContractError | undefined {
  const { maps, ceiling, budget } = context;

  if (
    layer.provider !== undefined &&
    layer.provider !== null &&
    !maps.providerById.has(layer.provider)
  ) {
    return contractError('UnknownProviderId', at(base, 'provider', budget), 'missing-reference');
  }

  if (layer.model !== undefined && layer.model !== null) {
    const error = validateModelReference(layer.model, at(base, 'model', budget), maps, budget);
    if (error !== undefined) {
      return error;
    }
  }

  if (layer.fallbackModels !== undefined) {
    const fallbackBase = at(base, 'fallbackModels', budget);
    for (let index = 0; index < layer.fallbackModels.length; index += 1) {
      const reference = layer.fallbackModels[index];
      if (reference === undefined) {
        continue;
      }
      const error = validateModelReference(
        reference,
        appendSafePath(fallbackBase, index, budget.maxPathSegments),
        maps,
        budget,
      );
      if (error !== undefined) {
        return error;
      }
    }
  }

  if (layer.memory !== undefined && MEMORY_SCOPE_RANK[layer.memory] > MEMORY_SCOPE_RANK[ceiling]) {
    return contractError('ScopeCeilingExceeded', at(base, 'memory', budget), 'ceiling');
  }

  return undefined;
}

function mergeRawLayer(
  raw: unknown,
  base: SafePath,
  state: MergeState,
  context: ResolveContext,
): ContractResult<MergeState> {
  const parsed = parseConfigLayerDocument(raw, { budget: context.budget });
  if (!parsed.ok) {
    return { ok: false, error: prefixContractError(parsed.error, base, context.budget) };
  }
  const layer = projectConfigLayer(parsed.value);
  const error = validateLayer(layer, base, context);
  if (error !== undefined) {
    return { ok: false, error };
  }
  return { ok: true, value: mergeLayer(state, layer) };
}

function validatePrimary(state: MergeState, context: ResolveContext): ContractError | undefined {
  if (state.model === null) {
    return undefined;
  }
  // A non-null primary model needs an explicit effective provider. It never
  // derives one: an explicit `provider: null` stays cleared and an inherited
  // model cannot select an endpoint or consent after the switch.
  if (state.provider === null || state.model.provider !== state.provider) {
    return contractError('IncompatiblePrimaryModel', ['model'], 'incompatible');
  }
  return validateModelReference(state.model, ['model'], context.maps, context.budget);
}

/**
 * Resolve layered v1 configuration over a parsed workspace and catalog.
 *
 * The workspace and catalog are parsed from raw values here, so normalization,
 * version dispatch and per-provider validation cannot be bypassed. Each
 * projected layer is validated, then the entire resolved result is validated
 * again. A primary model must resolve to a declared model of the unique
 * effective provider; provider switches with an inherited incompatible model
 * fail typed until a higher layer replaces or clears it. Fallbacks are
 * validated independently against their own provider/model and preserved; no
 * fallback is ever selected, remapped or given another provider's consent.
 */
export function resolveConfig(
  input: unknown,
  options: ParseOptions = {},
): ContractResult<ResolvedConfig> {
  const budget = resolveSecurityBudget(options.budget);

  const envelopeResult = readResolveEnvelope(input, budget);
  if (!envelopeResult.ok) {
    return envelopeResult;
  }
  const envelope = envelopeResult.value;
  if (!hasOwn(envelope, 'workspace') || !hasOwn(envelope, 'catalog')) {
    return {
      ok: false,
      error: contractError(
        'InvalidDocument',
        hasOwn(envelope, 'workspace') ? ['catalog'] : ['workspace'],
        'shape',
      ),
    };
  }

  const workspaceResult = parseWorkspaceDocument(envelope['workspace'], { budget });
  if (!workspaceResult.ok) {
    return workspaceResult;
  }
  const catalogResult = parseConfigCatalogDocument(envelope['catalog'], { budget });
  if (!catalogResult.ok) {
    return catalogResult;
  }

  const workspace = workspaceResult.value;
  const context: ResolveContext = {
    maps: buildMaps(catalogResult.value),
    ceiling: workspace.memoryScope,
    budget,
  };

  let state: MergeState = BUILT_IN;

  if (hasOwn(envelope, 'global')) {
    const merged = mergeRawLayer(envelope['global'], ['global'], state, context);
    if (!merged.ok) {
      return merged;
    }
    state = merged.value;
  }

  const workspaceLayer = projectWorkspace(workspace);
  const workspaceError = validateLayer(workspaceLayer, ['workspace'], context);
  if (workspaceError !== undefined) {
    return { ok: false, error: workspaceError };
  }
  state = mergeLayer(state, workspaceLayer);

  let activeProjectId = workspace.defaultProjectId;
  if (hasOwn(envelope, 'projectId')) {
    const rawProjectId = envelope['projectId'];
    if (typeof rawProjectId !== 'string') {
      return {
        ok: false,
        error: contractError('InvalidDocument', ['projectId'], 'shape'),
      };
    }
    activeProjectId = rawProjectId;
  }
  const activeProject = workspace.projects.find((project) => project.id === activeProjectId);
  if (activeProject === undefined) {
    return {
      ok: false,
      error: contractError('UnknownProjectId', ['projectId'], 'missing-reference'),
    };
  }
  if (activeProject.defaults !== undefined) {
    const projectLayer = projectProjectDefaults(activeProject.defaults);
    // A project default can narrow, never widen, the workspace's explicit
    // provider reach. The workspace remains the permission ceiling even when
    // the project references another declared provider in the catalog.
    if (
      workspace.provider !== undefined &&
      workspace.provider !== null &&
      projectLayer.provider !== undefined &&
      projectLayer.provider !== null &&
      projectLayer.provider !== workspace.provider
    ) {
      return {
        ok: false,
        error: contractError(
          'ScopeCeilingExceeded',
          ['workspace', 'project', 'provider'],
          'ceiling',
        ),
      };
    }
    const projectError = validateLayer(projectLayer, ['workspace', 'project'], context);
    if (projectError !== undefined) {
      return { ok: false, error: projectError };
    }
    state = mergeLayer(state, projectLayer);
  }

  if (hasOwn(envelope, 'useCase')) {
    const merged = mergeRawLayer(envelope['useCase'], ['useCase'], state, context);
    if (!merged.ok) {
      return merged;
    }
    state = merged.value;
  }

  if (hasOwn(envelope, 'session')) {
    const merged = mergeRawLayer(envelope['session'], ['session'], state, context);
    if (!merged.ok) {
      return merged;
    }
    state = merged.value;
  }

  const mergedLayer: ProjectedLayer = {
    provider: state.provider,
    model: state.model,
    profile: state.profile,
    thinking: {
      enabled: state.thinking.enabled,
      level: state.thinking.level ?? undefined,
    },
    useCase: state.useCase,
    fallbackModels: state.fallbackModels,
    systemPrompt: state.systemPrompt ?? undefined,
    memory: state.memory,
    tools: state.tools ?? undefined,
    preprocessing: state.preprocessing ?? undefined,
  };
  // Validate each projected layer above, then the entire merged result again,
  // so a merge cannot paper over a reference or ceiling regression.
  const mergedError = validateLayer(mergedLayer, [], context);
  if (mergedError !== undefined) {
    return { ok: false, error: mergedError };
  }

  const primaryError = validatePrimary(state, context);
  if (primaryError !== undefined) {
    return { ok: false, error: primaryError };
  }

  const fallbackBase: SafePath = ['fallbackModels'];
  const fallbacks: ResolvedFallback[] = [];
  for (let index = 0; index < state.fallbackModels.length; index += 1) {
    const reference = state.fallbackModels[index];
    if (reference === undefined) {
      continue;
    }
    const referenceError = validateModelReference(
      reference,
      appendSafePath(fallbackBase, index, budget.maxPathSegments),
      context.maps,
      budget,
    );
    if (referenceError !== undefined) {
      return { ok: false, error: referenceError };
    }
    const model = context.maps.modelByKey.get(modelKey(reference.provider, reference.model));
    if (model === undefined) {
      return {
        ok: false,
        error: contractError(
          'UnknownModelId',
          appendSafePath(
            appendSafePath(fallbackBase, index, budget.maxPathSegments),
            'model',
            budget.maxPathSegments,
          ),
          'missing-reference',
        ),
      };
    }
    fallbacks.push({ ref: reference, model });
  }

  if (MEMORY_SCOPE_RANK[state.memory] > MEMORY_SCOPE_RANK[workspace.memoryScope]) {
    return {
      ok: false,
      error: contractError('ScopeCeilingExceeded', ['memory'], 'ceiling'),
    };
  }

  const effectiveProviderId = state.provider;
  let providerRecord: ProviderDocument | null = null;
  if (effectiveProviderId !== null) {
    const found = context.maps.providerById.get(effectiveProviderId);
    if (found === undefined) {
      return {
        ok: false,
        error: contractError('UnknownProviderId', ['provider'], 'missing-reference'),
      };
    }
    providerRecord = found;
  }

  let modelRecord: ModelDocument | null = null;
  if (state.model !== null) {
    const found = context.maps.modelByKey.get(modelKey(state.model.provider, state.model.model));
    if (found === undefined) {
      return {
        ok: false,
        error: contractError('UnknownModelId', ['model'], 'missing-reference'),
      };
    }
    modelRecord = found;
  }

  return {
    ok: true,
    value: {
      schemaVersion: PRODUCT_SCHEMA_VERSION,
      workspaceId: workspace.workspace_id,
      projectId: activeProjectId,
      trust: workspace.trust,
      memoryScopeCeiling: workspace.memoryScope,
      provider: providerRecord,
      model: modelRecord,
      profile: state.profile,
      thinking: { enabled: state.thinking.enabled, level: state.thinking.level },
      useCase: state.useCase,
      fallbacks,
      systemPrompt: state.systemPrompt,
      memory: { scope: state.memory, capture: false, writes: false },
      tools: { execution: false, requested: state.tools },
      preprocessing: { execution: false, requested: state.preprocessing },
    },
  };
}
