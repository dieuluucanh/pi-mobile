/**
 * Chat payload helpers.
 *
 * A session payload is the Pi v3 document from the F0 codec. The transcript
 * reducer in `@pi-mobile/core` owns what is shown (messages, streaming text,
 * partial/stop state); this module only supplies the shell labels for those
 * values and derives the active use-case chip by matching the stored system
 * prompt against the three built-in prompts: an edited, overridden or
 * workspace-only prompt is `Custom`.
 */
import {
  BUILT_IN_USE_CASES,
  t,
  type PiMessage,
  type PiMessageEntry,
  type SessionPayload,
  type TranscriptMessage,
} from '@pi-mobile/core';

import { MESSAGE_ROLE_LABELS, useCaseLabel } from './labels.js';

interface DecodedMessage {
  readonly id: string;
  readonly role: PiMessage['role'];
  readonly text: string;
}

function contentText(content: PiMessage['content']): string {
  if (typeof content === 'string') {
    return content;
  }
  return content
    .map((block) => {
      const text: unknown = (block as { text?: unknown }).text;
      return typeof text === 'string' ? text : '';
    })
    .filter((part) => part.length > 0)
    .join('\n');
}

function decodedMessages(payload: SessionPayload): readonly DecodedMessage[] {
  const messages: DecodedMessage[] = [];
  for (const entry of payload.entries) {
    if (entry.kind !== 'known' || entry.type !== 'message') {
      continue;
    }
    // SAFETY: the codec guarantees a known entry's `value` matches its `type`
    // discriminator; the public entry union does not encode that correlation.
    const value = entry.value as PiMessageEntry;
    messages.push({
      id: value.id,
      role: value.message.role,
      text: contentText(value.message.content),
    });
  }
  return messages;
}

/** Localized role label for one transcript entry. */
export function chatRoleLabel(role: TranscriptMessage['role']): string {
  if (role === 'user') {
    return t('chat.userRole');
  }
  if (role === 'tool') {
    return MESSAGE_ROLE_LABELS.toolResult;
  }
  return MESSAGE_ROLE_LABELS.assistant;
}

/** The active use-case label for a payload's stored system prompt snapshot. */
export function activeUseCaseLabel(payload: SessionPayload): string {
  const system = decodedMessages(payload).find((message) => message.role === 'system');
  if (system === undefined) {
    return t('useCase.custom');
  }
  const match = BUILT_IN_USE_CASES.find((useCase) => useCase.profile.systemPrompt === system.text);
  return match === undefined ? t('useCase.custom') : useCaseLabel(match.id);
}
