/**
 * Chat payload helpers.
 *
 * A session payload is the Pi v3 document from the F0 codec. The transcript
 * reducer in `@pi-mobile/core` owns what is shown (messages, streaming text,
 * partial/stop state); this module only supplies the shell labels for those
 * values and derives the active use-case chip from the stored assistant
 * identity/version or the frozen legacy prompt mapping: an edited, overridden
 * or workspace-only prompt is `Custom`.
 */
import {
  sessionAssistantIdentity,
  t,
  type SessionPayload,
  type TranscriptMessage,
} from '@pi-mobile/core';

import { MESSAGE_ROLE_LABELS, useCaseLabel } from './labels.js';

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

/** The active use-case label from stored identity/version or legacy mapping. */
export function activeUseCaseLabel(payload: SessionPayload): string {
  const identity = sessionAssistantIdentity(payload);
  if (
    identity.id === 'general' ||
    identity.id === 'researcher' ||
    identity.id === 'personal-assistant'
  ) {
    return useCaseLabel(identity.id);
  }
  return t('useCase.custom');
}
