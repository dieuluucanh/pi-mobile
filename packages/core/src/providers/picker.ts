/**
 * Model picker decisions (F2 Step 28).
 *
 * The Web and Mobile pickers render the same product rules, so every decision
 * lives here as a pure function and the components only draw the result:
 *
 * - models are grouped by provider in catalog order (an orphan model whose
 *   provider is absent still gets a group instead of disappearing);
 * - the capability source is labelled honestly and an unknown value is a probe
 *   hint, never a fabricated number;
 * - thinking controls exist only when the model declares a thinking map, and a
 *   request resolves through `resolveThinking` so an undeclared level is off;
 * - unsupported input modes are gated because no shell has an attachment UI;
 * - a capability report never rewrites a `user`-sourced model;
 * - a selection is persisted as a workspace/session config layer value, never
 *   by mutating the catalog model.
 *
 * No function reads a clock, opens a connection or touches host storage.
 */

import {
  type CapabilityEvidenceSource,
  type ConfigCatalog,
  type ConfigLayerDocument,
  type InputModality,
  type ModelDocument,
  type ModelSource,
  type ProviderDocument,
  type ThinkingConfig,
  type ThinkingLevel,
  type WorkspaceDocument,
} from '../contracts/index.js';
import { t, type MessageKey } from '../i18n/index.js';
import { parseConfigLayerDocument } from '../contracts/parse.js';
import { modelChoicePatch, patchWorkspaceDocument } from './workspace-patch.js';
import {
  mergeModelCapabilities,
  resolveThinking,
  type MergedModelCapabilities,
  type ModelCapabilityRecord,
  type ReportedModelCapabilities,
  type ResolvedThinking,
} from './rules.js';
import {
  resolveCapabilityThinking,
  resolveModelCapabilities,
  type ModelCapabilityResult,
} from './capabilities.js';
import { isKnownThinkingLevel, thinkingChoicesFor } from './thinking.js';

/** One provider section of the picker, in catalog provider order. */
export interface ProviderModelGroup {
  readonly providerId: string;
  readonly providerName: string;
  readonly models: readonly ModelDocument[];
}

/**
 * Group every catalog model under its provider.
 *
 * Providers keep the catalog's order and model order is preserved. A model
 * whose provider is not in the provider list is grouped under its own id with
 * that id as the display name, so the picker never silently drops a model.
 */
export function groupModelsByProvider(catalog: ConfigCatalog): readonly ProviderModelGroup[] {
  const groups: ProviderModelGroup[] = [];
  const seen = new Set<string>();
  for (const provider of catalog.providers) {
    seen.add(provider.id);
    groups.push(
      Object.freeze({
        providerId: provider.id,
        providerName: provider.name,
        models: Object.freeze(catalog.models.filter((model) => model.provider === provider.id)),
      }),
    );
  }
  for (const model of catalog.models) {
    if (seen.has(model.provider)) {
      continue;
    }
    seen.add(model.provider);
    groups.push(
      Object.freeze({
        providerId: model.provider,
        providerName: model.provider,
        models: Object.freeze(
          catalog.models.filter((candidate) => candidate.provider === model.provider),
        ),
      }),
    );
  }
  return Object.freeze(groups);
}

/** Honest capability-source label key (including explicit unknown). */
export function capabilitySourceKey(source: ModelSource | CapabilityEvidenceSource): MessageKey {
  switch (source) {
    case 'user':
      return 'providers.capabilityUser';
    case 'probed':
      return 'providers.capabilityProbed';
    case 'declared':
      return 'providers.capabilityDeclared';
    case 'unknown':
      return 'providers.capabilityUnknown';
    default: {
      const exhaustive: never = source;
      throw new Error(`unknown model source: ${String(exhaustive)}`);
    }
  }
}

/** A capability record rendered by the picker. */
export interface CapabilityDisplay extends MergedModelCapabilities {
  /** Catalog key for the capability source badge. */
  readonly sourceKey: MessageKey;
  /** Probe hint when a value is unknown (or unverified), otherwise `null`. */
  readonly hintKey: MessageKey | null;
}

/**
 * Render one capability record.
 *
 * Unknown values win the hint: they are shown as a probe hint, never as a
 * default. A complete `declared` record still carries the "not verified" hint;
 * `user` and `probed` records are complete and silent.
 */
export function capabilityDisplay(record: ModelCapabilityRecord): CapabilityDisplay {
  const merged = mergeModelCapabilities(record, {});
  let hintKey: MessageKey | null = null;
  if (merged.unknown.length > 0) {
    hintKey = 'providers.modelCapabilityUnknown';
  } else if (merged.source === 'declared') {
    hintKey = 'providers.capabilityHint';
  }
  return Object.freeze({
    ...merged,
    sourceKey: capabilitySourceKey(merged.source),
    hintKey,
  });
}

/** What the thinking settings may offer for one model. */
export interface ThinkingGating {
  /** True only when the model declares at least one encodable thinking choice/off. */
  readonly supported: boolean;
  /** Declared native choice ids in the stable contract order. */
  readonly levels: readonly ThinkingLevel[];
  /** True when a declared provider-native Off choice exists. */
  readonly offAvailable: boolean;
  /** Choice id used for explicit Off, when offered. */
  readonly offLevel: ThinkingLevel | null;
}

/**
 * Gate thinking controls on the model's declared thinking map for one protocol.
 *
 * No map means no controls at all. Invalid keys/values and Anthropic budgets
 * below the documented minimum are ignored rather than offered, because no
 * adapter could send them. Provider-native ids beyond the four canonical
 * levels are offered with their exact native encoding.
 */
export function thinkingGating(
  model: Pick<ModelDocument, 'thinking'>,
  protocol: ModelCapabilityResult['protocol'] | null = null,
): ThinkingGating {
  const choices = thinkingChoicesFor(protocol, model.thinking);
  return Object.freeze({
    supported: choices.supported,
    levels: Object.freeze(choices.choices.map((choice) => choice.id)),
    offAvailable: choices.offChoice !== null,
    offLevel: choices.offChoice?.id ?? null,
  });
}

/** Resolve a thinking request against one model (same rule the adapters use). */
export function pickerThinking(
  model: Pick<ModelDocument, 'thinking'>,
  request?: ThinkingConfig,
): ResolvedThinking {
  return resolveThinking(model, request);
}

const THINKING_LEVEL_KEYS: Readonly<Record<string, MessageKey>> = Object.freeze({
  minimal: 'thinking.level.minimal',
  low: 'thinking.level.low',
  medium: 'thinking.level.medium',
  high: 'thinking.level.high',
  xhigh: 'thinking.level.xhigh',
  max: 'thinking.level.max',
  none: 'thinking.level.off',
  off: 'thinking.level.off',
});

/** Catalog key for one thinking level label; native ids use the native badge. */
export function thinkingLevelKey(level: ThinkingLevel): MessageKey {
  return THINKING_LEVEL_KEYS[level] ?? 'thinking.level.native';
}

/** Human-readable label for one thinking choice (native id shown verbatim). */
export function thinkingLevelLabel(
  level: ThinkingLevel,
  translate: (key: MessageKey) => string = t,
): string {
  if (!isKnownThinkingLevel(level) && THINKING_LEVEL_KEYS[level] === undefined) {
    return level;
  }
  return translate(thinkingLevelKey(level));
}

/** Result-driven capability display used by both pickers. */
export interface ModelCapabilityDisplay extends CapabilityDisplay {
  readonly result: ModelCapabilityResult;
  readonly contextSourceKey: MessageKey;
  readonly outputSourceKey: MessageKey;
  readonly inputSourceKey: MessageKey;
  readonly thinkingSourceKey: MessageKey;
  readonly usesAppBudget: boolean;
}

/** Render the one unified capability result with honest per-capability labels. */
export function modelCapabilityDisplay(
  provider: ProviderDocument | null | undefined,
  model: ModelDocument,
): ModelCapabilityDisplay {
  const result = resolveModelCapabilities(provider, model);
  const merged = mergeModelCapabilities(
    {
      source:
        result.contextWindow.source === 'unknown' || result.maxOutputTokens.source === 'unknown'
          ? 'declared'
          : result.maxOutputTokens.source,
      contextWindow: result.contextWindow.value,
      maxOutputTokens: result.maxOutputTokens.value,
    },
    {},
  );
  const unknown = [
    ...(result.contextWindow.value === null ? (['contextWindow'] as const) : []),
    ...(result.maxOutputTokens.value === null ? (['maxOutputTokens'] as const) : []),
  ];
  const source =
    result.contextWindow.source === 'unknown' && result.maxOutputTokens.source === 'unknown'
      ? 'unknown'
      : result.maxOutputTokens.source !== 'unknown'
        ? result.maxOutputTokens.source
        : result.contextWindow.source;
  const hintKey: MessageKey | null =
    unknown.length > 0
      ? 'providers.modelCapabilityUnknown'
      : source === 'declared'
        ? 'providers.capabilityHint'
        : null;
  return Object.freeze({
    ...merged,
    unknown,
    pickerHint: unknown.length > 0 ? 'probe' : null,
    sourceKey: capabilitySourceKey(source),
    hintKey,
    result,
    contextSourceKey: capabilitySourceKey(result.contextWindow.source),
    outputSourceKey: capabilitySourceKey(result.maxOutputTokens.source),
    inputSourceKey: capabilitySourceKey(result.input.source),
    thinkingSourceKey: capabilitySourceKey(result.thinking.source),
    usesAppBudget: result.requestBudget.appBudget,
  });
}

/** Resolve thinking through the unified capability result (same as encoders). */
export function pickerCapabilityThinking(
  provider: ProviderDocument | null | undefined,
  model: ModelDocument,
  request?: ThinkingConfig,
): ReturnType<typeof resolveCapabilityThinking> {
  return resolveCapabilityThinking(resolveModelCapabilities(provider, model), request);
}

/** Input modes the composer can actually accept versus the ones it gates. */
export interface InputModeGate {
  readonly available: readonly InputModality[];
  readonly gated: readonly InputModality[];
}

/**
 * Gate the model's input modes on the shell's UI.
 *
 * No shell has an attachment UI in this plan, so with `attachmentsAvailable`
 * false only text is available and every other declared mode is reported as
 * gated instead of being silently offered.
 */
export function inputModeGate(
  model: Pick<ModelDocument, 'input'>,
  attachmentsAvailable = false,
): InputModeGate {
  const available: InputModality[] = [];
  const gated: InputModality[] = [];
  for (const mode of model.input) {
    if (mode === 'text' || attachmentsAvailable) {
      if (!available.includes(mode)) {
        available.push(mode);
      }
    } else if (!gated.includes(mode)) {
      gated.push(mode);
    }
  }
  return Object.freeze({
    available: Object.freeze(available),
    gated: Object.freeze(gated),
  });
}

/**
 * Apply a capability report without ever rewriting a user choice.
 *
 * `user`-sourced models are returned as the identical object: their
 * capabilities, thinking map and input modes are the person's own values. For
 * `declared`/`probed` models only the reported capability fields and the source
 * change; every other field is preserved.
 */
export function withReportedCapabilities(
  model: ModelDocument,
  reported: ReportedModelCapabilities,
): ModelDocument {
  if (model.source === 'user') {
    return model;
  }
  const merged = mergeModelCapabilities(model, reported);
  if (merged.contextWindow === null || merged.maxOutputTokens === null) {
    return model;
  }
  if (
    merged.source === model.source &&
    merged.contextWindow === model.contextWindow &&
    merged.maxOutputTokens === model.maxOutputTokens
  ) {
    return model;
  }
  return Object.freeze({
    ...model,
    source: merged.source,
    contextWindow: merged.contextWindow,
    maxOutputTokens: merged.maxOutputTokens,
  });
}

/** A provider/model/thinking selection the picker can persist. */
export interface ModelChoice {
  readonly provider: string;
  readonly model: string;
  readonly thinking?: ThinkingConfig;
}

function choiceWithThinking(
  base: { provider: string; model: string },
  thinking: ThinkingConfig | undefined,
): ModelChoice {
  if (thinking === undefined) {
    return Object.freeze(base);
  }
  return Object.freeze({ ...base, thinking });
}

/** Read the persisted selection out of a workspace layer, if complete. */
export function workspaceModelChoice(
  workspace: Pick<WorkspaceDocument, 'provider' | 'model' | 'thinking'>,
): ModelChoice | null {
  if (workspace.provider === null || workspace.provider === undefined || workspace.model == null) {
    return null;
  }
  return choiceWithThinking(
    { provider: workspace.model.provider, model: workspace.model.model },
    workspace.thinking,
  );
}

/**
 * Persist a selection into the workspace config layer.
 *
 * This is the picker's use of the one narrow workspace patch operation
 * (`patchWorkspaceDocument`): the whole document is re-validated, so the
 * result is always a valid workspace, and only the
 * `provider`/`model`/`thinking` layer fields change; the catalog model (and
 * therefore a user's capability choices) and every other workspace field —
 * including the complete session index — are never touched.
 */
export function workspaceWithModelChoice(
  workspace: WorkspaceDocument,
  choice: ModelChoice,
): WorkspaceDocument {
  return patchWorkspaceDocument(workspace, modelChoicePatch(choice));
}

/** Read the persisted selection out of a session config layer, if complete. */
export function layerModelChoice(
  layer: Pick<ConfigLayerDocument, 'provider' | 'model' | 'thinking'>,
): ModelChoice | null {
  if (layer.provider === null || layer.provider === undefined || layer.model == null) {
    return null;
  }
  return choiceWithThinking(
    { provider: layer.model.provider, model: layer.model.model },
    layer.thinking,
  );
}

/**
 * Persist a selection into a session config layer.
 *
 * Same rule as the workspace helper: the layer is re-validated and the catalog
 * is untouched, so a model's user-owned capabilities cannot be rewritten by a
 * picker choice.
 */
export function layerWithModelChoice(
  layer: ConfigLayerDocument,
  choice: ModelChoice,
): ConfigLayerDocument {
  const candidate = {
    ...layer,
    provider: choice.provider,
    model: { provider: choice.provider, model: choice.model },
  };
  const parsed =
    choice.thinking === undefined
      ? parseConfigLayerDocument(candidate)
      : parseConfigLayerDocument({ ...candidate, thinking: choice.thinking });
  if (!parsed.ok) {
    throw new Error('model choice produced an invalid config layer document');
  }
  return parsed.value;
}
