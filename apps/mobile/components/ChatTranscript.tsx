/**
 * Chat transcript helpers and view.
 *
 * A session payload is the Pi v3 document from the F0 codec. The transcript
 * reducer in `@pi-mobile/core` owns the visible chat state; this module only
 * renders it and derives the active use-case chip from the stored assistant
 * identity/version or the frozen legacy prompt mapping: an edited, overridden
 * or workspace-only prompt is `Custom`.
 *
 * Persisted citations render per assistant message after settlement/reload;
 * during a stream the validated ephemeral sources are shown truthfully and
 * replaced once finished. Citation links revalidate safe http(s) URLs and open
 * only on an explicit press via Linking.openURL; nothing is prefetched.
 */
import { StyleSheet, Text, View } from 'react-native';
import * as Linking from 'expo-linking';
import {
  isSafeCitationUrl,
  numberedCitationViews,
  sessionAssistantIdentity,
  t,
  type SessionPayload,
  type TranscriptMessage,
  type WebSearchSourceAnnotation,
  type WebSearchStreamStatus,
} from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';

import { Markdown } from './Markdown';

import { usePaletteStyles } from './Ui';

import { mobileUseCaseLabel } from './UseCaseChip';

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

/** The active use-case label from stored identity/version or legacy mapping. */
export function mobileActiveUseCaseLabel(payload: SessionPayload): string {
  const identity = sessionAssistantIdentity(payload);
  if (
    identity.id === 'general' ||
    identity.id === 'researcher' ||
    identity.id === 'personal-assistant'
  ) {
    return mobileUseCaseLabel(identity.id);
  }
  return t('useCase.custom');
}

export interface ChatTranscriptProps {
  readonly messages: readonly TranscriptMessage[];
  /** Assistant text received in this turn; rendered only while streaming. */
  readonly streamingText: string;
  readonly streaming: boolean;
  readonly searchStatus?: WebSearchStreamStatus | null;
  readonly searchToolCalls?: number;
  readonly sourceAnnotations?: readonly WebSearchSourceAnnotation[];
}

function openCitation(url: string): void {
  if (!isSafeCitationUrl(url)) {
    return;
  }
  void Linking.openURL(url).catch(() => undefined);
}

function CitationMetadata({ citation }: { readonly citation: WebSearchSourceAnnotation }) {
  return (
    <>
      <Text style={stylesInline.muted}>
        {' '}
        · {t('webSearch.retrievedLabel')}: {citation.retrievedAt ?? t('webSearch.notProvided')}
      </Text>
      <Text style={stylesInline.muted}>
        {' '}
        · {t('webSearch.attributionLabel')}: {citation.attribution ?? t('webSearch.notProvided')}
      </Text>
    </>
  );
}

const stylesInline = StyleSheet.create({
  muted: {
    fontSize: tokens.font.sizeSm,
  },
});

/** The message log, announced politely as it grows. */
export function ChatTranscript({
  messages,
  streamingText,
  streaming,
  searchStatus = null,
  searchToolCalls = 0,
  sourceAnnotations = [],
}: ChatTranscriptProps) {
  const styles = usePaletteStyles(buildStyles);
  const citationViews = numberedCitationViews(messages);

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
      {messages.map((entry, messageIndex) => {
        const views = citationViews[messageIndex] ?? [];
        return (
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
            {entry.attachments.length === 0 ? null : (
              <View accessibilityLabel={t('attachments.historicalTitle')}>
                {entry.attachments.map((reference) => (
                  <Text key={reference.attachmentId} style={styles.muted}>
                    {reference.format === 'pdf' ? 'PDF' : 'JPEG'} · {reference.filename} ·{' '}
                    {reference.mimeType}
                  </Text>
                ))}
              </View>
            )}
            {entry.attachmentIssues.length === 0 ? null : (
              <Text style={styles.muted} accessibilityRole="alert">
                {t('attachments.blocked')} · {t('attachments.invalidReference')}
              </Text>
            )}
            {entry.role === 'assistant' && views.length > 0 ? (
              <View style={styles.citations} accessibilityLabel={t('webSearch.citationsLabel')}>
                <Text style={styles.muted}>{t('webSearch.citationsLabel')}</Text>
                <View accessibilityLabel={t('webSearch.inlineReferences')}>
                  {views.map((view) => (
                    <Text key={`inline-${String(view.number)}`} style={styles.text}>
                      <Text
                        style={styles.link}
                        accessibilityRole="link"
                        accessibilityLabel={`${t('webSearch.sourceRef')} ${String(view.number)}: ${view.citation.title}`}
                        suppressHighlighting
                        onPress={() => {
                          openCitation(view.citation.url);
                        }}
                      >
                        [{String(view.number)}] {view.citation.title}
                      </Text>{' '}
                      — “{view.spanText}”
                    </Text>
                  ))}
                </View>
                <View accessibilityLabel={t('webSearch.sourcesLabel')}>
                  {views.map((view) => (
                    <View key={`source-${String(view.number)}`} style={styles.citationRow}>
                      <Text style={styles.text}>
                        [{String(view.number)}]{' '}
                        <Text
                          style={styles.link}
                          accessibilityRole="link"
                          accessibilityLabel={`${t('webSearch.sourceRef')} ${String(view.number)}: ${view.citation.title}`}
                          suppressHighlighting
                          onPress={() => {
                            openCitation(view.citation.url);
                          }}
                        >
                          {view.citation.title}
                        </Text>
                      </Text>
                      <Text style={styles.muted}>{view.citation.url}</Text>
                      <Text style={styles.muted}>
                        {t('webSearch.retrievedLabel')}:{' '}
                        {view.citation.retrievedAt ?? t('webSearch.notProvided')} ·{' '}
                        {t('webSearch.attributionLabel')}:{' '}
                        {view.citation.attribution ?? t('webSearch.notProvided')}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </View>
        );
      })}

      {searchStatus === null ? null : (
        <Text style={styles.muted} accessibilityLiveRegion="polite" accessibilityRole="text">
          {searchStatus === 'searching'
            ? t('webSearch.searching')
            : searchStatus === 'stopped'
              ? t('webSearch.stopped')
              : searchStatus === 'no-sources'
                ? t('webSearch.noSources')
                : t('webSearch.unavailable')}
        </Text>
      )}

      {sourceAnnotations.length === 0 || !streaming ? null : (
        <View accessibilityLabel={`${t('webSearch.sourcesLabel')} (${String(searchToolCalls)})`}>
          <Text style={styles.muted}>{t('webSearch.sourcesLabel')}</Text>
          {sourceAnnotations.map((annotation, index) => (
            <View key={`${annotation.url}-${String(index)}`} style={styles.citationRow}>
              <Text
                style={styles.link}
                accessibilityRole="link"
                accessibilityLabel={`${t('webSearch.sourceRef')} ${String(index + 1)}: ${annotation.title}`}
                suppressHighlighting
                onPress={() => {
                  openCitation(annotation.url);
                }}
              >
                [{String(index + 1)}] {annotation.title}
              </Text>
              <Text style={styles.muted}>{annotation.url}</Text>
              <CitationMetadata citation={annotation} />
            </View>
          ))}
        </View>
      )}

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
    link: {
      color: color.accent,
      textDecorationLine: 'underline',
    },
    citations: {
      gap: tokens.space.xs,
    },
    citationRow: {
      gap: 2,
    },
  });
