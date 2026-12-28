/**
 * Local chat search panel (family-chat task 3.3) for the native shell.
 *
 * Same guarantees as the Web panel and the same shared core:
 * `runLocalSearch` over a repository-only corpus (workspace metadata first,
 * then a cancellable, bounded in-memory scan of decrypted session bodies).
 * Nothing is persisted, the scan makes ZERO network requests, and it is
 * explicitly LOCAL — never a provider web search. Incognito sessions are
 * structurally excluded: they are never stored, so the corpus cannot see one.
 *
 * A `SearchGate` token per run means a scope switch, a newer query, a vault
 * lock (this panel unmounts) or unmount itself can never let an older run
 * paint over the newer state.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Switch, View } from 'react-native';
import {
  runLocalSearch,
  SearchGate,
  SearchRunToken,
  t,
  type MessageKey,
  type SearchMatchKind,
  type SearchOutcome,
} from '@pi-mobile/core';
import {
  createRepositorySearchCorpus,
  type SessionRepository,
  type WorkspaceRepository,
} from '@pi-mobile/storage';

import { tokens, type Palette } from '../tokens';
import {
  AlertText,
  AppTextInput,
  BodyText,
  Chip,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  usePaletteStyles,
} from './Ui';

type SearchPhase = 'idle' | 'searching' | 'done';

export interface SearchPanelProps {
  readonly store: WorkspaceRepository & SessionRepository;
  readonly workspaceId: string;
  /** Opens a result through the SAME session route as the chat list. */
  readonly onOpenResult: (sessionId: string) => void;
}

const KIND_KEYS: Readonly<Record<SearchMatchKind, MessageKey>> = Object.freeze({
  title: 'search.matchTitle',
  body: 'search.matchBody',
  'archive-state': 'search.matchArchiveState',
  'deleted-recoverable': 'search.matchDeletedRecoverable',
});

const REFUSAL_KEYS: Readonly<Record<string, MessageKey>> = Object.freeze({
  'too-long': 'search.refusedTooLong',
  'control-characters': 'search.refusedControlCharacters',
  empty: 'search.refusedEmpty',
});

export function SearchPanel({ store, workspaceId, onOpenResult }: SearchPanelProps) {
  const styles = usePaletteStyles(buildStyles);
  const [query, setQuery] = useState('');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [phase, setPhase] = useState<SearchPhase>('idle');
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  const [listingIncomplete, setListingIncomplete] = useState(false);

  const gateRef = useRef(new SearchGate());
  const tokenRef = useRef<SearchRunToken | null>(null);

  // Unmount (including a vault lock): cancel + invalidate. Nothing lands late.
  useEffect(
    () => () => {
      tokenRef.current?.cancel();
      gateRef.current.invalidate();
    },
    [],
  );

  const dropCurrentRun = useCallback((): void => {
    tokenRef.current?.cancel();
    tokenRef.current = null;
    gateRef.current.invalidate();
  }, []);

  const resetToIdle = useCallback((): void => {
    dropCurrentRun();
    setOutcome(null);
    setListingIncomplete(false);
    setPhase('idle');
  }, [dropCurrentRun]);

  // Route/storage scope changes invalidate work even if the panel stays mounted.
  useEffect(() => {
    resetToIdle();
  }, [workspaceId, store, resetToIdle]);

  const runSearch = useCallback(async (): Promise<void> => {
    dropCurrentRun();
    const token = new SearchRunToken();
    tokenRef.current = token;
    const gate = gateRef.current;
    const runId = gate.begin();
    setOutcome(null);
    setListingIncomplete(false);
    setPhase('searching');
    const corpus = createRepositorySearchCorpus({
      workspaces: store,
      sessions: store,
      // The visible scope: this workspace only.
      workspaceIds: [workspaceId],
    });
    const finished = await runLocalSearch({ query, includeArchived, corpus, signal: token });
    if (!gate.isCurrent(runId) || token.cancelled) {
      return;
    }
    tokenRef.current = null;
    setOutcome(finished);
    setListingIncomplete(finished.status === 'completed' && corpus.listingIncomplete());
    setPhase('done');
  }, [dropCurrentRun, includeArchived, query, store, workspaceId]);

  return (
    <View style={styles.stack}>
      {/* The honest framing, always visible: local only, never a web search. */}
      {/* The screen reader already receives status text politely. */}
      <BodyText muted>{t('search.localOnly')}</BodyText>

      <AppTextInput
        label={t('search.queryLabel')}
        value={query}
        maxLength={200}
        autoCorrect={false}
        onChangeText={(next) => {
          // A newer query cancels the old scan before the new text is shown.
          resetToIdle();
          setQuery(next);
        }}
        onSubmitEditing={() => {
          void runSearch();
        }}
      />

      <View style={styles.inline}>
        <BodyText>{t('search.includeArchived')}</BodyText>
        <Switch
          accessibilityLabel={t('search.includeArchived')}
          value={includeArchived}
          onValueChange={(next) => {
            // A scope-option change invalidates in-flight work first.
            resetToIdle();
            setIncludeArchived(next);
          }}
        />
      </View>

      <View style={styles.inline}>
        <PrimaryButton
          label={t('search.run')}
          disabled={phase === 'searching'}
          onPress={() => {
            void runSearch();
          }}
        />
        {phase === 'searching' ? (
          <SecondaryButton label={t('search.cancel')} onPress={resetToIdle} />
        ) : null}
      </View>

      {/* The visible scope statement for the CURRENT selection. */}
      <BodyText muted>
        {t('search.scopeThisWorkspace')}{' '}
        {includeArchived ? t('search.archivedIncluded') : t('search.archivedExcluded')}
      </BodyText>

      {phase === 'searching' ? <StatusText>{t('search.searching')}</StatusText> : null}

      {/* "Not searched yet" and "no results" stay DIFFERENT states. */}
      {phase === 'idle' ? <StatusText>{t('search.notSearched')}</StatusText> : null}

      {phase === 'done' && outcome !== null ? (
        <View style={styles.stack}>
          {outcome.status === 'refused' ? (
            <AlertText>
              {t(REFUSAL_KEYS[outcome.refusal ?? 'empty'] ?? 'search.refusedEmpty')}
            </AlertText>
          ) : null}
          {outcome.status === 'cancelled' ? (
            <StatusText>{t('search.notSearched')}</StatusText>
          ) : null}
          {outcome.status === 'completed' ? (
            <>
              <BodyText muted>
                {t('search.resultLimitLabel')}: {String(outcome.limit)}
              </BodyText>
              {outcome.partial ? <StatusText>{t('search.partial')}</StatusText> : null}
              {listingIncomplete ? <StatusText>{t('search.notFullySearched')}</StatusText> : null}
              {outcome.truncated ? <StatusText>{t('search.truncated')}</StatusText> : null}
              {outcome.results.length === 0 ? (
                <StatusText>{t('search.noResults')}</StatusText>
              ) : (
                <View accessibilityLabel={t('search.resultsLabel')} style={styles.stack}>
                  {outcome.results.map((result) => (
                    <Pressable
                      key={`${result.workspaceId}/${result.sessionId}`}
                      accessibilityRole="button"
                      accessibilityLabel={`${t('search.openResult')}: ${result.title}`}
                      style={({ pressed }) => [
                        styles.result,
                        pressed ? styles.resultPressed : undefined,
                      ]}
                      onPress={() => {
                        onOpenResult(result.sessionId);
                      }}
                    >
                      <BodyText>
                        {result.title.length > 0 ? result.title : t('session.untitled')}
                      </BodyText>
                      <View style={styles.inline}>
                        <Chip>{t(KIND_KEYS[result.kind])}</Chip>
                        {result.archived ? <Chip>{t('session.archivedBadge')}</Chip> : null}
                      </View>
                      <BodyText muted>
                        {result.snippet.text.slice(0, result.snippet.matchStart)}[
                        {result.snippet.text.slice(
                          result.snippet.matchStart,
                          result.snippet.matchEnd,
                        )}
                        ]{result.snippet.text.slice(result.snippet.matchEnd)}
                      </BodyText>
                    </Pressable>
                  ))}
                </View>
              )}
            </>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function buildStyles(palette: Palette) {
  return StyleSheet.create({
    stack: {
      gap: tokens.space.sm,
    },
    inline: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    result: {
      gap: tokens.space.xs,
      padding: tokens.space.md,
      borderRadius: tokens.radius.md,
      borderWidth: 1,
      borderColor: palette.border,
      backgroundColor: palette.surfaceRaised,
    },
    resultPressed: {
      backgroundColor: palette.accentSubtle,
    },
  });
}
