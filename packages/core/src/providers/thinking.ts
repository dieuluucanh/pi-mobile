/**
 * Provider-native thinking choices (plan step 17).
 *
 * A model's `thinking` map is the single capability declaration for reasoning
 * choices. Keys are bounded choice ids (the four canonical levels plus any
 * provider-native ids such as `xhigh` or `none`); values are the exact
 * protocol-native encoding:
 *
 * - for `anthropic-messages`, a positive integer token budget string whose
 *   value is at least the documented minimum (1024) and below `max_tokens`;
 * - for both OpenAI protocols, a provider effort token string (legacy numeric
 *   budget values keep the key as the effort for backward compatibility).
 *
 * The `off` key (or `none`, or an explicit `disabled`/`off`/`none` value) is
 * an explicit provider-native Off choice. A missing/omitted thinking field is
 * the Provider default: the protocol field is omitted entirely.
 *
 * Nothing here reads a clock, opens a connection or touches host storage.
 */

import {
  THINKING_LEVELS,
  type ModelDocument,
  type ProviderProtocol,
  type ThinkingConfig,
  type ThinkingLevel,
} from '../contracts/index.js';

/** Sentinel persisted in a Pi `thinking_level_change` entry for Provider default. */
export const PI_THINKING_DEFAULT = 'default' as const;

/** Documented minimum extended-thinking budget for Anthropic Messages. */
export const ANTHROPIC_MIN_THINKING_BUDGET = 1024 as const;

/** Bounded token for one choice id or provider-native effort value. */
export const THINKING_TOKEN_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;

export function isThinkingToken(value: unknown): value is string {
  return typeof value === 'string' && THINKING_TOKEN_PATTERN.test(value);
}

/** Canonical known levels in the stable product order. */
export function isKnownThinkingLevel(value: string): boolean {
  return (THINKING_LEVELS as readonly string[]).includes(value);
}

export interface ThinkingOption {
  /** Stable choice id persisted in config/Pi entries. */
  readonly id: string;
  /** Exact protocol-native encoding (effort token or token budget string). */
  readonly native: string;
  /** True when this choice is an explicit provider-native Off. */
  readonly off: boolean;
}

export interface ThinkingChoiceSet {
  readonly supported: boolean;
  readonly choices: readonly ThinkingOption[];
  readonly offChoice: ThinkingOption | null;
}

function isOffKey(key: string): boolean {
  return key === 'off' || key === 'none';
}

function isOffValue(value: string): boolean {
  return value === 'off' || value === 'none' || value === 'disabled';
}

function ownThinkingEntries(map: Record<string, string>): readonly [string, string][] {
  const entries: [string, string][] = [];
  for (const key of Object.keys(map)) {
    if (!isThinkingToken(key)) {
      continue;
    }
    const value = map[key];
    if (typeof value !== 'string' || value.length === 0 || value.length > 128) {
      continue;
    }
    entries.push([key, value]);
  }
  return entries;
}

function sortChoices(entries: readonly ThinkingOption[]): readonly ThinkingOption[] {
  const knownOrder = new Map<string, number>(
    THINKING_LEVELS.map((level, index) => [level, index] as const),
  );
  return [...entries].sort((left, right) => {
    const leftKnown = knownOrder.get(left.id);
    const rightKnown = knownOrder.get(right.id);
    if (leftKnown !== undefined && rightKnown !== undefined) {
      return leftKnown - rightKnown;
    }
    if (leftKnown !== undefined) {
      return -1;
    }
    if (rightKnown !== undefined) {
      return 1;
    }
    return 0;
  });
}

/**
 * Derive the supported thinking choices for one protocol from a declared map.
 *
 * Invalid keys/values are hidden instead of guessed at. For Anthropic, a
 * numeric budget below the documented minimum is not encodable and therefore
 * not offered. For OpenAI, a numeric value is the legacy budget annotation and
 * the key is the effort token; a non-numeric value is the exact native effort
 * (so `{ max: 'xhigh' }` sends `xhigh`).
 */
export function thinkingChoicesFor(
  protocol: ProviderProtocol | null,
  map: Readonly<Record<string, string>> | undefined,
): ThinkingChoiceSet {
  if (map === undefined) {
    return { supported: false, choices: [], offChoice: null };
  }
  const choices: ThinkingOption[] = [];
  let offChoice: ThinkingOption | null = null;
  for (const [key, value] of ownThinkingEntries(map)) {
    if (protocol === 'anthropic-messages') {
      if (isOffKey(key) || value === 'disabled') {
        if (offChoice === null) {
          offChoice = Object.freeze({ id: key, native: 'disabled', off: true });
        }
        continue;
      }
      if (!/^[1-9][0-9]*$/.test(value)) {
        continue;
      }
      const budget = Number(value);
      if (!Number.isSafeInteger(budget) || budget < ANTHROPIC_MIN_THINKING_BUDGET) {
        continue;
      }
      choices.push(Object.freeze({ id: key, native: String(budget), off: false }));
      continue;
    }
    // OpenAI protocols: non-numeric value is the exact effort; numeric value
    // is a budget annotation and the key is the effort token.
    const native = /^[0-9]+$/.test(value) ? key : value;
    if (!isThinkingToken(native)) {
      continue;
    }
    if (isOffKey(key) || isOffValue(native)) {
      if (offChoice === null) {
        offChoice = Object.freeze({ id: key, native, off: true });
      }
      continue;
    }
    choices.push(Object.freeze({ id: key, native, off: false }));
  }
  const sorted = Object.freeze(sortChoices(choices));
  return {
    supported: sorted.length > 0 || offChoice !== null,
    choices: sorted,
    offChoice: offChoice === null ? null : Object.freeze(offChoice),
  };
}

export type ThinkingMode = 'provider-default' | 'off' | 'enabled';

export interface CapabilityThinkingResolution {
  readonly mode: ThinkingMode;
  /** True only when a native level value must be encoded in the request. */
  readonly enabled: boolean;
  readonly level?: ThinkingLevel;
  /** Exact provider-native encoding for enabled/off modes. */
  readonly native?: string;
  readonly choice?: ThinkingOption;
  /** True when the requested selection is not offered by this model. */
  readonly invalid: boolean;
}

/** Resolve one config request against a normalized choice set. */
export function resolveThinkingChoice(
  choices: ThinkingChoiceSet,
  request?: ThinkingConfig,
): CapabilityThinkingResolution {
  if (request === undefined || request.enabled !== true) {
    return { mode: 'provider-default', enabled: false, invalid: false };
  }
  if (request.level === undefined || !isThinkingToken(request.level)) {
    return { mode: 'provider-default', enabled: false, invalid: true };
  }
  if (choices.offChoice !== null && choices.offChoice.id === request.level) {
    return {
      mode: 'off',
      enabled: false,
      level: request.level,
      native: choices.offChoice.native,
      choice: choices.offChoice,
      invalid: false,
    };
  }
  const choice = choices.choices.find((candidate) => candidate.id === request.level);
  if (choice === undefined) {
    return { mode: 'provider-default', enabled: false, invalid: true };
  }
  return {
    mode: 'enabled',
    enabled: true,
    level: request.level,
    native: choice.native,
    choice,
    invalid: false,
  };
}

/**
 * Backward-compatible model-only thinking resolution used by callers that do
 * not have a provider record. Protocol validation (budgets, minimums) happens
 * in `resolveModelCapabilities`; this generic view still supports native ids
 * and explicit Off choices declared in the map.
 */
export function resolveThinkingForModel(
  model: Pick<ModelDocument, 'thinking'>,
  request?: ThinkingConfig,
  protocol: ProviderProtocol | null = null,
): CapabilityThinkingResolution {
  if (model.thinking === undefined) {
    if (request === undefined || request.enabled !== true) {
      return { mode: 'provider-default', enabled: false, invalid: false };
    }
    return { mode: 'provider-default', enabled: false, invalid: true };
  }
  if (protocol === null) {
    // Generic view over the declared map: use protocol-neutral tokens.
    if (!request || request.enabled !== true) {
      return { mode: 'provider-default', enabled: false, invalid: false };
    }
    if (request.level === undefined || !isThinkingToken(request.level)) {
      return { mode: 'provider-default', enabled: false, invalid: true };
    }
    const declared = model.thinking;
    if (!Object.prototype.hasOwnProperty.call(declared, request.level)) {
      return { mode: 'provider-default', enabled: false, invalid: true };
    }
    const value = declared[request.level] ?? '';
    const off = isOffKey(request.level) || isOffValue(value);
    return off
      ? {
          mode: 'off',
          enabled: false,
          level: request.level,
          native: value.length > 0 ? value : request.level,
          invalid: false,
        }
      : {
          mode: 'enabled',
          enabled: true,
          level: request.level,
          native: value,
          invalid: false,
        };
  }
  return resolveThinkingChoice(thinkingChoicesFor(protocol, model.thinking), request);
}

/** Persisted Pi thinking level for one config value (Provider default sentinel). */
export function thinkingToPiLevel(thinking: ThinkingConfig | undefined): string {
  if (thinking === undefined || thinking.enabled !== true || thinking.level === undefined) {
    return PI_THINKING_DEFAULT;
  }
  return isThinkingToken(thinking.level) ? thinking.level : PI_THINKING_DEFAULT;
}

/** Restore a config value from a Pi `thinking_level_change` token. */
export function thinkingFromPiLevel(level: string): ThinkingConfig {
  if (level === PI_THINKING_DEFAULT || level === 'provider-default') {
    return { enabled: false };
  }
  if (level === 'off' || level === 'none') {
    // Explicit Off is represented as enabled true with the native off id so
    // the capability resolver can encode it only when the model declares it.
    return { enabled: true, level };
  }
  return isThinkingToken(level) ? { enabled: true, level } : { enabled: true, level: 'default' };
}
