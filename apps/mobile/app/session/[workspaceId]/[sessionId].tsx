/**
 * Session chat screen.
 *
 * The visible chat state comes from the pure transcript reducer in
 * `@pi-mobile/core`; this screen only renders it, calls the Expo transport and
 * persists the one assistant entry the turn accumulator produced.
 *
 * Send resolves the effective provider/model/thinking pair, shows the
 * canonical origin before sending, streams through the composed mobile
 * transport, offers Stop (abort) while active, disables a second send,
 * persists the complete or partial assistant entry exactly once and never
 * retries automatically. Retry is offered only when nothing was persisted.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, View } from 'react-native';
import {
  appendMessage,
  canSend,
  canStop,
  createTranscriptState,
  createTransportError,
  decodeSessionPayload,
  encodeSessionPayload,
  payloadSystemPrompt,
  resolveChatTarget,
  t,
  transcriptMessages,
  transcriptReducer,
  transportErrorKey,
  transportMessages,
  TurnAccumulator,
  workspaceWithModelChoice,
  type ChatTarget,
  type ChatTargetRefusal,
  type ConfigCatalog,
  type MessageKey,
  type ModelChoice,
  type ModelDocument,
  type SessionPayload,
  type ThinkingConfig,
  type TurnResult,
} from '@pi-mobile/core';
import type { StoredSession, StoredWorkspace } from '@pi-mobile/storage';

import { ChatTranscript, mobileActiveUseCaseLabel } from '../../../components/ChatTranscript';
import { mobileErrorMessageKey } from '../../../components/Errors';
import { ModelPicker } from '../../../components/ModelPicker';
import { ThinkingSettings } from '../../../components/ThinkingSettings';
import { useStorageContext } from '../../../components/StorageProvider';
import { ActiveUseCaseChip } from '../../../components/UseCaseChip';
import {
  AlertText,
  AppTextInput,
  BodyText,
  DangerButton,
  Field,
  Heading,
  Loading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
  useAccessibilityFocus,
} from '../../../components/Ui';
import { EMPTY_CATALOG } from '../../../lib/providers';
import { createId, currentTimestamp } from '../../../lib/storage';
import { tokens } from '../../../tokens';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Notice shown when no send target can be resolved. */
function targetNoticeKey(reason: ChatTargetRefusal): MessageKey {
  switch (reason) {
    case 'no-provider':
      return 'chat.noProviderNotice';
    case 'no-model':
      return 'chat.noModelNotice';
    case 'endpoint-denied':
      return 'chat.errorEndpointDenied';
    default:
      return 'error.generic';
  }
}

export default function SessionChatScreen() {
  const params = useLocalSearchParams<{
    workspaceId?: string | string[];
    sessionId?: string | string[];
  }>();
  const workspaceId = firstParam(params.workspaceId);
  const sessionId = firstParam(params.sessionId);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const [workspace, setWorkspace] = useState<StoredWorkspace | null>(null);
  const [catalog, setCatalog] = useState<ConfigCatalog | null>(null);
  const [opened, setOpened] = useState<StoredSession | null>(null);
  const [payload, setPayload] = useState<SessionPayload | null>(null);
  const [title, setTitle] = useState('');
  const [archived, setArchived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [transcript, dispatch] = useReducer(transcriptReducer, undefined, () =>
    createTranscriptState(),
  );
  const abortRef = useRef<AbortController | null>(null);
  const turnRef = useRef<TurnAccumulator | null>(null);
  const finalizedRef = useRef(false);
  const headingRef = useAccessibilityFocus<View>(
    `session:${sessionId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const streaming = transcript.phase === 'streaming';

  const target = useMemo(
    () =>
      catalog === null || workspace === null
        ? null
        : resolveChatTarget({ workspace: workspace.document, catalog }),
    [catalog, workspace],
  );

  const selectedModel = useMemo((): ModelDocument | null => {
    if (catalog === null || workspace === null) {
      return null;
    }
    const reference = workspace.document.model;
    if (reference !== null && reference !== undefined) {
      return (
        catalog.models.find(
          (model) => model.provider === reference.provider && model.id === reference.model,
        ) ?? null
      );
    }
    const providerId = workspace.document.provider ?? catalog.providers[0]?.id;
    return catalog.models.find((model) => model.provider === providerId) ?? null;
  }, [catalog, workspace]);

  const persistModelChoice = useCallback(
    async (choice: ModelChoice): Promise<void> => {
      if (storage === null || workspace === null) {
        return;
      }
      const document = workspaceWithModelChoice(workspace.document, choice);
      const stored = await storage.store.update(document, workspace.revision);
      setWorkspace(stored);
    },
    [storage, workspace],
  );

  useEffect(() => {
    dispatch({ type: 'target', ready: target?.ok === true });
  }, [target]);

  useEffect(() => {
    dispatch({
      type: 'seed',
      messages: payload === null ? [] : transcriptMessages(payload),
    });
  }, [payload]);

  const loadSession = useCallback(async (): Promise<void> => {
    if (storage === null || workspaceId === undefined || sessionId === undefined) {
      return;
    }
    const storedWorkspace = await storage.store.get(workspaceId);
    const storedCatalog = await storage.store.providerCatalog.get();
    const stored = await storage.store.getSession(workspaceId, sessionId);
    const decoded = decodeSessionPayload(stored.payload);
    if (!decoded.ok) {
      throw new Error('stored session payload is not a valid Pi document');
    }
    const index = await storage.store.listSessions(workspaceId);
    const entry = index.find((item) => item.id === sessionId);
    setWorkspace(storedWorkspace);
    setCatalog(storedCatalog?.catalog ?? EMPTY_CATALOG);
    setOpened(stored);
    setPayload(decoded.value);
    setTitle(entry?.title ?? '');
    setArchived(entry?.archived ?? false);
    setRenameValue(entry?.title ?? '');
  }, [storage, workspaceId, sessionId]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked') {
      void loadSession().catch((error: unknown) => {
        setErrorKey(mobileErrorMessageKey(error));
      });
    }
  }, [storage, vaultState, loadSession]);

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  /**
   * Persist the one assistant entry the accumulator produced.
   *
   * Called at most once per turn: the synchronous ref guard is set before the
   * first await, so a terminal event racing the pipeline's return cannot write
   * twice. A turn that persisted nothing is not written at all.
   */
  async function finalizeTurn(result: TurnResult, stored: StoredSession): Promise<void> {
    if (storage === null || finalizedRef.current) {
      return;
    }
    finalizedRef.current = true;
    dispatch({ type: 'finish', result });
    if (result.persistence === 'none') {
      return;
    }
    const encoded = encodeSessionPayload(result.document);
    if (!encoded.ok) {
      setErrorKey('error.generic');
      return;
    }
    try {
      const saved = await storage.store.appendMessage({
        workspaceId: stored.workspaceId,
        sessionId: stored.sessionId,
        expectedRevision: stored.revision,
        now: currentTimestamp(),
        payload: encoded.value,
      });
      const decoded = decodeSessionPayload(saved.payload);
      setOpened(saved);
      if (decoded.ok) {
        setPayload(decoded.value);
      }
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    }
  }

  /** Stream one turn through the platform transport. It is never retried here. */
  async function streamTurn(
    turn: TurnAccumulator,
    document: SessionPayload,
    stored: StoredSession,
    chosen: ChatTarget,
  ): Promise<void> {
    if (storage === null) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    finalizedRef.current = false;
    dispatch({ type: 'begin' });
    const systemPrompt = payloadSystemPrompt(document);
    try {
      await storage.transport.streamChat({
        provider: chosen.provider,
        model: chosen.model,
        messages: transportMessages(document),
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
        thinking: chosen.thinking,
        maxOutputTokens: chosen.model.maxOutputTokens,
        signal: controller.signal,
        correlationId: createId(),
        secretSource: storage.secretSources,
        onEvent: (event) => {
          dispatch({ type: 'event', event });
          const pushed = turn.push(event);
          if (pushed.result !== null) {
            void finalizeTurn(pushed.result, stored);
          }
        },
      });
      if (!finalizedRef.current) {
        const result = controller.signal.aborted ? turn.abort() : turn.complete();
        await finalizeTurn(result, stored);
      }
    } catch {
      if (!finalizedRef.current) {
        await finalizeTurn(turn.fail(createTransportError('Network')), stored);
      }
    } finally {
      abortRef.current = null;
    }
  }

  function handleSend(): void {
    if (
      storage === null ||
      opened === null ||
      payload === null ||
      target === null ||
      !target.ok ||
      !canSend(transcript)
    ) {
      return;
    }
    const chosen = target.target;
    const text = transcript.draft;
    void run(async () => {
      const now = currentTimestamp();
      const next = appendMessage(payload, { role: 'user', text, now });
      const encoded = encodeSessionPayload(next);
      if (!encoded.ok) {
        throw new Error('chat payload could not be encoded');
      }
      const stored = await storage.store.appendMessage({
        workspaceId: opened.workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now,
        payload: encoded.value,
      });
      const decoded = decodeSessionPayload(stored.payload);
      if (!decoded.ok) {
        throw new Error('stored session payload is not a valid Pi document');
      }
      setOpened(stored);
      setPayload(decoded.value);
      dispatch({ type: 'draft', text: '' });

      const turn = new TurnAccumulator({
        document: decoded.value,
        now,
        model: { provider: chosen.provider.id, model: chosen.model.id },
      });
      turnRef.current = turn;
      await streamTurn(turn, decoded.value, stored, chosen);
    });
  }

  function handleStop(): void {
    abortRef.current?.abort();
  }

  function handleRetry(): void {
    const previous = turnRef.current;
    if (
      previous === null ||
      opened === null ||
      payload === null ||
      target === null ||
      !target.ok
    ) {
      return;
    }
    const retried = previous.retry();
    if (!retried.ok) {
      return;
    }
    turnRef.current = retried.turn;
    void run(async () => {
      await streamTurn(retried.turn, payload, opened, target.target);
    });
  }

  function handleRename(): void {
    if (storage === null || opened === null) {
      return;
    }
    const nextTitle = renameValue.trim();
    void run(async () => {
      const stored = await storage.store.renameSession({
        workspaceId: opened.workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now: currentTimestamp(),
        title: nextTitle,
      });
      setOpened(stored);
      setTitle(nextTitle);
      setRenaming(false);
    });
  }

  function handleArchive(): void {
    if (storage === null || opened === null) {
      return;
    }
    const next = !archived;
    void run(async () => {
      const stored = await storage.store.setSessionArchived({
        workspaceId: opened.workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now: currentTimestamp(),
        archived: next,
      });
      setOpened(stored);
      setArchived(next);
    });
  }

  function handleDelete(): void {
    if (storage === null || opened === null) {
      return;
    }
    void run(async () => {
      await storage.store.deleteSession({
        workspaceId: opened.workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
      });
      setConfirmingDelete(false);
      router.back();
    });
  }

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (workspaceId === undefined || sessionId === undefined) {
    return <Redirect href="/workspace" />;
  }

  const canWrite = opened !== null && payload !== null && !busy && !streaming;

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{title.length > 0 ? title : t('session.untitled')}</Heading>
        </View>
        <SecondaryButton label={t('common.cancel')} onPress={() => router.back()} />
      </View>

      {payload === null ? null : (
        <View style={styles.row}>
          <ActiveUseCaseChip label={mobileActiveUseCaseLabel(payload)} />
          {archived ? (
            <View style={styles.badge}>
              <BodyText muted>{t('session.archivedBadge')}</BodyText>
            </View>
          ) : null}
        </View>
      )}

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

      {opened === null || payload === null ? (
        <Loading label={t('chat.empty')} />
      ) : (
        <>
          <Panel>
            <ChatTranscript
              messages={transcript.messages}
              streaming={streaming}
              streamingText={transcript.streamingText}
            />
            {target === null ? null : target.ok ? (
              <BodyText muted>
                {t('chat.originLabel')}: {target.target.origin} · {target.target.provider.name}
                {' / '}
                {target.target.model.name ?? target.target.model.id}
              </BodyText>
            ) : (
              <BodyText muted>{t(targetNoticeKey(target.reason))}</BodyText>
            )}
            {streaming ? <StatusText>{t('chat.streaming')}</StatusText> : null}
            {transcript.partial ? <BodyText muted>{t('chat.partial')}</BodyText> : null}
            {transcript.phase === 'stopped' ? <StatusText>{t('chat.stopped')}</StatusText> : null}
            {transcript.error === null ? null : (
              <AlertText>{t(transportErrorKey(transcript.error))}</AlertText>
            )}
          </Panel>

          <Panel>
            <ModelPicker
              catalog={catalog ?? EMPTY_CATALOG}
              selected={
                selectedModel === null
                  ? null
                  : { provider: selectedModel.provider, model: selectedModel.id }
              }
              disabled={streaming}
              onSelect={(model) => {
                void persistModelChoice({ provider: model.provider, model: model.id }).catch(
                  (error: unknown) => {
                    setErrorKey(mobileErrorMessageKey(error));
                  },
                );
              }}
            />
            <ThinkingSettings
              model={selectedModel}
              value={workspace === null ? undefined : workspace.document.thinking}
              disabled={streaming}
              onChange={(thinking: ThinkingConfig) => {
                if (selectedModel !== null) {
                  void persistModelChoice({
                    provider: selectedModel.provider,
                    model: selectedModel.id,
                    thinking,
                  }).catch((error: unknown) => {
                    setErrorKey(mobileErrorMessageKey(error));
                  });
                }
              }}
            />
          </Panel>

          <Panel>
            <Field label={t('chat.inputLabel')}>
              <AppTextInput
                label={t('chat.inputLabel')}
                value={transcript.draft}
                placeholder={t('chat.placeholder')}
                editable={opened !== null}
                multiline
                onChangeText={(text) => {
                  dispatch({ type: 'draft', text });
                }}
              />
            </Field>
            <View style={styles.row}>
              <PrimaryButton
                label={t('chat.send')}
                disabled={opened === null || !canSend(transcript)}
                onPress={handleSend}
              />
              <SecondaryButton
                label={t('chat.stop')}
                disabled={!canStop(transcript)}
                onPress={handleStop}
              />
              {transcript.retryAvailable ? (
                <SecondaryButton label={t('chat.retry')} onPress={handleRetry} />
              ) : null}
            </View>
          </Panel>

          <Panel>
            {renaming ? (
              <View style={styles.stack}>
                <Field label={t('session.titleLabel')}>
                  <AppTextInput
                    label={t('session.titleLabel')}
                    value={renameValue}
                    editable={!busy}
                    onChangeText={setRenameValue}
                  />
                </Field>
                <View style={styles.row}>
                  <PrimaryButton label={t('common.save')} busy={busy} onPress={handleRename} />
                  <SecondaryButton
                    label={t('common.cancel')}
                    disabled={busy}
                    onPress={() => {
                      setRenaming(false);
                    }}
                  />
                </View>
              </View>
            ) : (
              <View style={styles.row}>
                <SecondaryButton
                  label={t('session.rename')}
                  disabled={!canWrite}
                  onPress={() => {
                    setRenameValue(title);
                    setRenaming(true);
                  }}
                />
                <SecondaryButton
                  label={archived ? t('session.unarchive') : t('session.archive')}
                  disabled={!canWrite}
                  onPress={handleArchive}
                />
                {confirmingDelete ? (
                  <DangerButton label={t('common.confirm')} busy={busy} onPress={handleDelete} />
                ) : (
                  <DangerButton
                    label={t('session.delete')}
                    disabled={!canWrite}
                    onPress={() => {
                      setConfirmingDelete(true);
                    }}
                  />
                )}
              </View>
            )}
            {confirmingDelete ? <AlertText>{t('session.deleteConfirm')}</AlertText> : null}
          </Panel>
        </>
      )}
    </Screen>
  );
}

const styles = StyleSheet.create({
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.space.md,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.space.sm,
  },
  stack: {
    gap: tokens.space.sm,
  },
  badge: {
    paddingHorizontal: tokens.space.sm,
    paddingVertical: tokens.space.xs,
    borderRadius: tokens.radius.pill,
    backgroundColor: tokens.color.surfaceRaised,
  },
});
