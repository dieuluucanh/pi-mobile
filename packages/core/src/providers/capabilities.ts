/**
 * One capability result for pickers and protocol encoders (plan step 17).
 *
 * `resolveModelCapabilities` combines a validated provider/model pair with the
 * step-16 capability evidence recorded at the exact
 * `(protocol, canonical endpoint, wire model id, version)` tuple:
 *
 * - every capability reports an honest `declared | probed | user | unknown`
 *   source; an explicit `unknown` evidence entry yields `null` provider limits,
 *   never a guessed number;
 * - conservative app request budgets (the model document's required numbers)
 *   stay distinct from known provider limits, so UI and encoders can explain
 *   when a request uses an app budget rather than a reported limit;
 * - input modalities are gated honestly and unsupported features are hidden;
 * - thinking choices come from the model/protocol declaration, including
 *   provider-native ids beyond the four canonical levels, Provider default
 *   (omission) and explicit Off only when the model declares a native Off;
 * - both pickers and all three protocol encoders call this one resolver, so
 *   they cannot disagree about what is supported.
 *
 * Nothing here reads a clock, opens a connection or touches host storage.
 */

import { CAPABILITY_MATRIX } from '../capability/matrix.js';
import type {
  CapabilityEvidenceSource,
  InputModality,
  ModelDocument,
  ProviderDocument,
  ProviderProtocol,
  ThinkingConfig,
  ThinkingLevel,
} from '../contracts/index.js';
import { capabilityEvidenceFor, modelWireId } from './model-identity.js';
import { normalizeProviderEndpoint } from './rules.js';
import {
  resolveThinkingChoice,
  thinkingChoicesFor,
  type CapabilityThinkingResolution,
  type ThinkingChoiceSet,
} from './thinking.js';

export interface CapabilityValue<T> {
  readonly value: T | null;
  readonly source: CapabilityEvidenceSource;
}

export interface InputCapability {
  readonly declared: readonly InputModality[] | null;
  readonly source: CapabilityEvidenceSource;
  /** Modes the shell can actually accept today (text only until attachments land). */
  readonly available: readonly InputModality[];
  readonly gated: readonly InputModality[];
}

export interface ThinkingCapability {
  readonly supported: boolean;
  readonly defaultAvailable: boolean;
  readonly offAvailable: boolean;
  readonly choices: ThinkingChoiceSet['choices'];
  readonly offChoice: ThinkingChoiceSet['offChoice'];
  readonly source: CapabilityEvidenceSource;
  readonly declared: Readonly<Record<string, string>> | null;
}

export interface ModelCapabilityResult {
  readonly providerId: string;
  readonly modelId: string;
  readonly wireId: string;
  readonly protocol: ProviderProtocol;
  readonly endpoint: string | null;
  readonly contextWindow: CapabilityValue<number>;
  readonly maxOutputTokens: CapabilityValue<number>;
  readonly input: InputCapability;
  readonly thinking: ThinkingCapability;
  /**
   * Conservative app request budgets carried by the model document. These are
   * NOT claimed provider limits when the matching capability source is
   * `unknown`; `appBudget` is true in that case.
   */
  readonly requestBudget: {
    readonly contextWindow: number;
    readonly maxOutputTokens: number;
    readonly appBudget: boolean;
  };
  readonly capabilities: {
    readonly thinking: boolean;
    readonly imageInput: boolean;
    readonly fileInput: boolean;
  };
}

function recordValue(value: unknown): Record<string, string> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return null;
  }
  const result: Record<string, string> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === 'string' && entry.length > 0) {
      result[key] = entry;
    }
  }
  return result;
}

function modalityList(value: unknown): readonly InputModality[] | null {
  if (!Array.isArray(value) || value.length === 0) {
    return null;
  }
  const result: InputModality[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && !result.includes(entry as InputModality)) {
      result.push(entry as InputModality);
    }
  }
  return result.length > 0 ? result : null;
}

function positive(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function resolveModelCapabilities(
  provider: ProviderDocument | null | undefined,
  model: ModelDocument,
): ModelCapabilityResult {
  const protocol: ProviderProtocol = provider?.api ?? 'openai-completions';
  const wireId = modelWireId(model);
  let endpoint: string | null = null;
  if (provider !== null && provider !== undefined) {
    const normalized = normalizeProviderEndpoint(provider.baseUrl);
    if (normalized.ok) {
      endpoint = normalized.value;
    }
  }
  const tuple =
    provider !== null && provider !== undefined && endpoint !== null
      ? { protocol, endpoint, model: wireId }
      : null;

  const evidence = (capability: 'contextWindow' | 'maxOutputTokens' | 'input' | 'thinking') =>
    tuple === null ? null : capabilityEvidenceFor(model, tuple, capability);

  const contextEntry = evidence('contextWindow');
  let contextWindow: CapabilityValue<number>;
  if (contextEntry !== null) {
    if (contextEntry.source === 'unknown') {
      contextWindow = { value: null, source: 'unknown' };
    } else {
      const value = positive(contextEntry.value);
      contextWindow =
        value === null
          ? { value: null, source: 'unknown' }
          : { value, source: contextEntry.source };
    }
  } else {
    contextWindow = { value: model.contextWindow, source: model.source };
  }

  const outputEntry = evidence('maxOutputTokens');
  let maxOutputTokens: CapabilityValue<number>;
  if (outputEntry !== null) {
    if (outputEntry.source === 'unknown') {
      maxOutputTokens = { value: null, source: 'unknown' };
    } else {
      const value = positive(outputEntry.value);
      maxOutputTokens =
        value === null ? { value: null, source: 'unknown' } : { value, source: outputEntry.source };
    }
  } else {
    maxOutputTokens = { value: model.maxOutputTokens, source: model.source };
  }

  const inputEntry = evidence('input');
  let declaredInput: readonly InputModality[] | null;
  let inputSource: CapabilityEvidenceSource;
  if (inputEntry !== null) {
    if (inputEntry.source === 'unknown') {
      declaredInput = null;
      inputSource = 'unknown';
    } else {
      const list = modalityList(inputEntry.value);
      declaredInput = list ?? [...model.input];
      inputSource = list === null ? 'unknown' : inputEntry.source;
    }
  } else {
    declaredInput = [...model.input];
    inputSource = model.source;
  }
  // Intersect the model's declared/probed input modalities with what the
  // pinned protocol capability matrix affords and what this build's typed-part
  // encoders actually support: JPEG images (image) and PDF documents (file).
  // Audio and video stay gated even if a protocol cell mentions them, because
  // no approved encoder/format path exists for them (C6).
  const availableModes: InputModality[] = ['text'];
  const gatedModes: InputModality[] = [];
  const matrix = CAPABILITY_MATRIX[protocol];
  for (const mode of declaredInput ?? ['text']) {
    if (mode === 'text') {
      continue;
    }
    const matrixAffordance =
      mode === 'image' || mode === 'file' || mode === 'audio' || mode === 'video'
        ? matrix.modalities[mode].input.affordance
        : 'unsupported';
    if (
      (mode === 'image' || mode === 'file') &&
      matrixAffordance === 'supported' &&
      !availableModes.includes(mode)
    ) {
      availableModes.push(mode);
      continue;
    }
    if (!gatedModes.includes(mode)) {
      gatedModes.push(mode);
    }
  }

  const thinkingEntry = evidence('thinking');
  let declaredThinking: Readonly<Record<string, string>> | null;
  let thinkingSource: CapabilityEvidenceSource;
  if (thinkingEntry !== null) {
    if (thinkingEntry.source === 'unknown') {
      declaredThinking = null;
      thinkingSource = 'unknown';
    } else {
      const map = recordValue(thinkingEntry.value);
      declaredThinking = map ?? model.thinking ?? null;
      thinkingSource = map === null ? 'unknown' : thinkingEntry.source;
    }
  } else if (model.thinking !== undefined) {
    declaredThinking = model.thinking;
    thinkingSource = model.source;
  } else {
    declaredThinking = null;
    thinkingSource = 'unknown';
  }
  const choiceSet = thinkingChoicesFor(protocol, declaredThinking ?? undefined);

  const budgetIsApp = contextWindow.source === 'unknown' || maxOutputTokens.source === 'unknown';

  return Object.freeze({
    providerId: model.provider,
    modelId: model.id,
    wireId,
    protocol,
    endpoint,
    contextWindow,
    maxOutputTokens,
    input: Object.freeze({
      declared: declaredInput === null ? null : Object.freeze([...declaredInput]),
      source: inputSource,
      available: Object.freeze(availableModes),
      gated: Object.freeze(gatedModes),
    }),
    thinking: Object.freeze({
      supported: choiceSet.supported,
      defaultAvailable: true,
      offAvailable: choiceSet.offChoice !== null,
      choices: choiceSet.choices,
      offChoice: choiceSet.offChoice,
      source: thinkingSource,
      declared: declaredThinking === null ? null : Object.freeze({ ...declaredThinking }),
    }),
    requestBudget: Object.freeze({
      contextWindow: model.contextWindow,
      maxOutputTokens: model.maxOutputTokens,
      appBudget: budgetIsApp,
    }),
    capabilities: Object.freeze({
      thinking: choiceSet.supported,
      imageInput: availableModes.includes('image'),
      fileInput: availableModes.includes('file'),
    }),
  });
}

/** Resolve a thinking request against one capability result. */
export function resolveCapabilityThinking(
  capabilities: ModelCapabilityResult,
  request?: ThinkingConfig,
): CapabilityThinkingResolution {
  return resolveThinkingChoice(
    {
      supported: capabilities.thinking.supported,
      choices: capabilities.thinking.choices,
      offChoice: capabilities.thinking.offChoice,
    },
    request,
  );
}

/** Resolve a `TransportRequest.thinking` value through the same result. */
export function resolveRequestThinking(
  provider: ProviderDocument,
  model: ModelDocument,
  request:
    | {
        readonly enabled: boolean;
        readonly level?: ThinkingLevel;
        readonly mode?: 'provider-default' | 'off' | 'enabled';
        readonly native?: string;
      }
    | undefined,
): CapabilityThinkingResolution {
  const capabilities = resolveModelCapabilities(provider, model);
  if (request === undefined || request.mode === 'provider-default') {
    return resolveCapabilityThinking(capabilities, { enabled: false });
  }
  if (request.mode === 'off') {
    const offId = capabilities.thinking.offChoice?.id;
    if (offId === undefined) {
      return { mode: 'provider-default', enabled: false, invalid: true };
    }
    return resolveCapabilityThinking(capabilities, { enabled: true, level: offId });
  }
  if (request.enabled === true && request.level !== undefined) {
    return resolveCapabilityThinking(capabilities, { enabled: true, level: request.level });
  }
  return { mode: 'provider-default', enabled: false, invalid: false };
}

/** True when the resolved thinking value can actually be encoded by this protocol/model. */
export function capabilityThinkingEncodable(
  protocol: ProviderProtocol,
  resolution: CapabilityThinkingResolution,
  maxOutputTokens: number,
): boolean {
  if (resolution.mode === 'provider-default') {
    return true;
  }
  if (resolution.invalid || resolution.native === undefined) {
    return false;
  }
  if (protocol === 'anthropic-messages') {
    if (resolution.mode === 'off') {
      return resolution.native === 'disabled';
    }
    if (!/^[1-9][0-9]*$/.test(resolution.native)) {
      return false;
    }
    const budget = Number(resolution.native);
    return Number.isSafeInteger(budget) && budget >= 1024 && budget > 0 && budget < maxOutputTokens;
  }
  return /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/.test(resolution.native);
}

/** Honest label for a capability evidence source. */
export type CapabilitySourceLabel = CapabilityEvidenceSource;

/** Label key suffix used by both pickers for one capability source. */
export function capabilitySourceLabel(source: CapabilityEvidenceSource): CapabilitySourceLabel {
  return source;
}

/** Native choice label token (known levels map to localized keys in picker). */
export function thinkingChoiceId(level: ThinkingLevel): string {
  return level;
}
