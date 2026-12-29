/**
 * App-local labels for enum option values.
 *
 * The shared catalog (`@pi-mobile/core` i18n) covers the shell's headings,
 * actions and errors; these short option names are Web-shell copy for values
 * that catalog does not name yet. They live here, not inline in a component, so
 * every user-visible string stays in one place and can move to the shared
 * catalog later without touching the screens.
 */
import type {
  InputModality,
  MemoryScope,
  ProviderProtocol,
  THINKING_LEVELS,
} from '@pi-mobile/core';

import { t, type MessageKey, type UseCaseId } from '@pi-mobile/core';

const USE_CASE_LABEL_KEYS = {
  general: 'useCase.general',
  researcher: 'useCase.researcher',
  'personal-assistant': 'useCase.personalAssistant',
} satisfies Record<UseCaseId, MessageKey>;

/** Localized label for one built-in use case. */
export function useCaseLabel(id: UseCaseId): string {
  return t(USE_CASE_LABEL_KEYS[id]);
}

/** Role labels for transcript entries that carry no catalog key of their own. */
export const MESSAGE_ROLE_LABELS = {
  assistant: 'Assistant',
  toolResult: 'Tool result',
} as const;

export const MEMORY_SCOPE_LABELS = {
  off: 'Off',
  workspace: 'Workspace',
  global: 'Global',
} satisfies Record<MemoryScope, string>;

export const THINKING_LEVEL_LABELS = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
} satisfies Record<(typeof THINKING_LEVELS)[number], string>;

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
