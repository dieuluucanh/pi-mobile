/**
 * Chat transcript helpers and view.
 *
 * A session payload is the Pi v3 document from the F0 codec. The transcript
 * reducer in `@pi-mobile/core` owns the visible chat state; this module only
 * renders it and derives the active use-case chip by matching the stored
 * system prompt against the three built-in prompts: an edited, overridden or
 * workspace-only prompt is `Custom`.
 */
import { StyleSheet, Text, View } from 'react-native';
import {
  BUILT_IN_USE_CASES,
  t,
  type PiMessage,
  type PiMessageEntry,
  type SessionPayload,
  type TranscriptMessage,
} from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';
import { Markdown } from './Markdown';
import { usePaletteStyles } from './Ui';
import { mobileUseCaseLabel } from './UseCaseChip';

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
export function mobileChatRoleLabel(role: TranscriptMessage['role']): string {
  if (role === 'user') {
    return t('chat.userRole');
  }
  if (role === 'tool') {
    return 'Tool result';
  }
  return 'Assistant';
}

/** The active use-case label for a payload's stored system prompt snapshot. */
export function mobileActiveUseCaseLabel(payload: SessionPayload): string {
  const system = decodedMessages(payload).find((message) => message.role === 'system');
  if (system === undefined) {
    return t('useCase.custom');
  }
  const match = BUILT_IN_USE_CASES.find((useCase) => useCase.profile.systemPrompt === system.text);
  return match === undefined ? t('useCase.custom') : mobileUseCaseLabel(match.id);
}

export interface ChatTranscriptProps {
  readonly messages: readonly TranscriptMessage[];
  /** Assistant text received in this turn; rendered only while streaming. */
  readonly streamingText: string;
  readonly streaming: boolean;
}

/** The message log, announced politely as it grows. */
export function ChatTranscript({ messages, streamingText, streaming }: ChatTranscriptProps) {
  const styles = usePaletteStyles(buildStyles);
  if (messages.length === 0 && !streaming) {
    return <Text style={styles.muted}>{t('chat.empty')}</Text>;
  }
  return (
    <View
      accessibilityRole="list"
      accessibilityLabel={t('chat.inputLabel')}
      accessibilityLiveRegion="polite"
      style={styles.stack}
    >
      {messages.map((entry) => (
        <View key={entry.id} style={styles.message} role="listitem">
          <Text style={styles.role}>
            {mobileChatRoleLabel(entry.role)}
            {entry.partial ? ` · ${t('chat.partial')}` : ''}
          </Text>
          {entry.role === 'assistant' ? (
            <Markdown text={entry.text} />
          ) : (
            <Text style={styles.text}>{entry.text}</Text>
          )}
        </View>
      ))}
      {streaming ? (
        <View
          style={styles.message}
          role="listitem"
          accessible
          accessibilityLabel={t('chat.streaming')}
        >
          <Text style={styles.role}>{mobileChatRoleLabel('assistant')}</Text>
          <Text style={styles.text}>{streamingText}</Text>
        </View>
      ) : null}
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    stack: {
      gap: tokens.space.sm,
    },
    message: {
      gap: tokens.space.xs,
      padding: tokens.space.md,
      borderRadius: tokens.radius.sm,
      backgroundColor: color.surfaceRaised,
    },
    role: {
      color: color.accent,
      fontSize: tokens.font.sizeSm,
      fontWeight: '700',
    },
    text: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
    },
    muted: {
      color: color.textMuted,
      fontSize: tokens.font.sizeMd,
    },
  });
