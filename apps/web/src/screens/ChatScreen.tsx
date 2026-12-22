/**
 * Chat screen for one workspace.
 *
 * Owns the session navigation list, session lifecycle (create, rename,
 * archive/unarchive, delete) and the composer. The visible chat state comes
 * from the pure transcript reducer in `@pi-mobile/core`; this screen only
 * renders it, calls the platform transport and persists the one assistant
 * entry the turn accumulator produced.
 *
 * Send resolves the effective provider/model/thinking pair, shows the
 * canonical origin before sending, streams through the composed Web transport,
 * offers Stop (abort) while active, disables a second send, persists the
 * complete or partial assistant entry exactly once and never retries
 * automatically. Retry is offered only when nothing was persisted.
 */
import { useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import {
  appendMessage,
  canSend,
  canStop,
  createChatSession,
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
  type SecretSource,
  type SessionPayload,
  type ThinkingConfig,
  type TurnResult,
  type UseCaseId,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import type {
  ProviderCatalogRepository,
  SessionRepository,
  StoredSession,
  StoredWorkspace,
} from '@pi-mobile/storage';

import { SessionList } from '../components/SessionList.js';
import { ModelPicker } from '../components/ModelPicker.js';
import { ThinkingSettings } from '../components/ThinkingSettings.js';
import { ActiveUseCaseChip, UseCaseSelector } from '../components/UseCaseSelector.js';
import { activeUseCaseLabel, chatRoleLabel } from '../lib/chat.js';
import { errorMessageKey } from '../lib/errors.js';
import { EMPTY_CATALOG } from '../lib/providers.js';
import { newId } from '../lib/storage.js';
import type { WebTransport } from '../lib/transport.js';

export interface ChatScreenProps {
  readonly workspace: StoredWorkspace;
  readonly repository: SessionRepository;
  readonly catalogRepository: ProviderCatalogRepository;
  readonly secrets: SecretSource;
  readonly transport: WebTransport;
  readonly onSaveWorkspace: (document: WorkspaceDocument) => Promise<void>;
  readonly onBack: () => void;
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

/** Two-step delete: the destructive call runs only after a second click. */
function DeleteSessionControl({
  disabled,
  onConfirm,
}: {
  readonly disabled: boolean;
  readonly onConfirm: () => void;
}) {
  const [confirming, setConfirming] = useState(false);
  if (!confirming) {
    return (
      <button
        className="button button-ghost button-small"
        type="button"
        disabled={disabled}
        onClick={() => {
          setConfirming(true);
        }}
      >
        {t('session.delete')}
      </button>
    );
  }
  return (
    <span className="row" role="group" aria-label={t('session.delete')}>
      <span className="small muted">{t('session.deleteConfirm')}</span>
      <button
        className="button button-danger button-small"
        type="button"
        disabled={disabled}
        onClick={() => {
          onConfirm();
          setConfirming(false);
        }}
      >
        {t('common.confirm')}
      </button>
      <button
        className="button button-small"
        type="button"
        onClick={() => {
          setConfirming(false);
        }}
      >
        {t('common.cancel')}
      </button>
    </span>
  );
}

export function ChatScreen({
  workspace,
  repository,
  catalogRepository,
  secrets,
  transport,
  onSaveWorkspace,
  onBack,
}: ChatScreenProps) {
  const workspaceId = workspace.document.workspace_id;
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [opened, setOpened] = useState<StoredSession | null>(null);
  const [payload, setPayload] = useState<SessionPayload | null>(null);
  const [catalog, setCatalog] = useState<ConfigCatalog | null>(null);
  const [title, setTitle] = useState('');
  const [archived, setArchived] = useState(false);
  const [newUseCaseId, setNewUseCaseId] = useState<UseCaseId>('general');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [transcript, dispatch] = useReducer(transcriptReducer, undefined, () =>
    createTranscriptState(),
  );

  const abortRef = useRef<AbortController | null>(null);
  const turnRef = useRef<TurnAccumulator | null>(null);
  const finalizedRef = useRef(false);

  const streaming = transcript.phase === 'streaming';
  const canWrite = opened !== null && payload !== null && !busy && !streaming;

  const target = useMemo(
    () =>
      catalog === null ? null : resolveChatTarget({ workspace: workspace.document, catalog }),
    [catalog, workspace.document],
  );

  const selectedModel = useMemo((): ModelDocument | null => {
    if (catalog === null) {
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
  }, [catalog, workspace.document.model, workspace.document.provider]);

  async function persistModelChoice(choice: ModelChoice): Promise<void> {
    try {
      await onSaveWorkspace(workspaceWithModelChoice(workspace.document, choice));
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    }
  }

  useEffect(() => {
    dispatch({ type: 'target', ready: target?.ok === true });
  }, [target]);

  useEffect(() => {
    dispatch({
      type: 'seed',
      messages: payload === null ? [] : transcriptMessages(payload),
    });
  }, [payload]);

  useEffect(() => {
    let disposed = false;
    void catalogRepository
      .get()
      .then((stored) => {
        if (!disposed) {
          setCatalog(stored?.catalog ?? EMPTY_CATALOG);
        }
      })
      .catch(() => {
        if (!disposed) {
          setErrorKey('error.generic');
        }
      });
    return () => {
      disposed = true;
    };
  }, [catalogRepository]);

  function bumpRefresh(): void {
    setRefreshToken((value) => value + 1);
  }

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    try {
      await action();
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function loadSession(sessionId: string): Promise<void> {
    const stored = await repository.getSession(workspaceId, sessionId);
    const decoded = decodeSessionPayload(stored.payload);
    if (!decoded.ok) {
      throw new Error('stored session payload is not a valid Pi document');
    }
    const index = await repository.listSessions(workspaceId);
    const entry = index.find((item) => item.id === sessionId);
    setOpened(stored);
    setPayload(decoded.value);
    setActiveSessionId(sessionId);
    setTitle(entry?.title ?? '');
    setArchived(entry?.archived ?? false);
    setRenaming(false);
    setRenameValue(entry?.title ?? '');
  }

  function handleCreate(): void {
    void run(async () => {
      const now = new Date().toISOString();
      const sessionId = newId();
      const chat = createChatSession({
        workspace: workspace.document,
        useCaseId: newUseCaseId,
        sessionId,
        createdAt: now,
      });
      const encoded = encodeSessionPayload(chat.payload);
      if (!encoded.ok) {
        throw new Error('new chat payload could not be encoded');
      }
      await repository.createSession({ workspaceId, sessionId, payload: encoded.value, now });
      bumpRefresh();
      await loadSession(sessionId);
    });
  }

  /**
   * Persist the one assistant entry the accumulator produced.
   *
   * Called at most once per turn: the synchronous ref guard is set before the
   * first await, so a terminal event racing the pipeline's return cannot write
   * twice. A turn that persisted nothing is not written at all.
   */
  async function finalizeTurn(result: TurnResult, stored: StoredSession): Promise<void> {
    if (finalizedRef.current) {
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
      const saved = await repository.appendMessage({
        workspaceId,
        sessionId: stored.sessionId,
        expectedRevision: stored.revision,
        now: new Date().toISOString(),
        payload: encoded.value,
      });
      const decoded = decodeSessionPayload(saved.payload);
      setOpened(saved);
      if (decoded.ok) {
        setPayload(decoded.value);
      }
      bumpRefresh();
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    }
  }

  /** Stream one turn through the platform transport. It is never retried here. */
  async function streamTurn(
    turn: TurnAccumulator,
    document: SessionPayload,
    stored: StoredSession,
    chosen: ChatTarget,
  ): Promise<void> {
    const controller = new AbortController();
    abortRef.current = controller;
    finalizedRef.current = false;
    dispatch({ type: 'begin' });
    const systemPrompt = payloadSystemPrompt(document);
    try {
      await transport.streamChat({
        provider: chosen.provider,
        model: chosen.model,
        messages: transportMessages(document),
        ...(systemPrompt === undefined ? {} : { systemPrompt }),
        thinking: chosen.thinking,
        maxOutputTokens: chosen.model.maxOutputTokens,
        signal: controller.signal,
        correlationId: newId(),
        secretSource: secrets,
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

  function handleSend(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    if (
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
      const now = new Date().toISOString();
      const next = appendMessage(payload, { role: 'user', text, now });
      const encoded = encodeSessionPayload(next);
      if (!encoded.ok) {
        throw new Error('chat payload could not be encoded');
      }
      const stored = await repository.appendMessage({
        workspaceId,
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
      bumpRefresh();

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

  function handleRename(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    void run(async () => {
      if (opened === null) {
        return;
      }
      const nextTitle = renameValue.trim();
      const stored = await repository.renameSession({
        workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now: new Date().toISOString(),
        title: nextTitle,
      });
      setOpened(stored);
      setTitle(nextTitle);
      setRenaming(false);
      bumpRefresh();
    });
  }

  function handleArchive(): void {
    void run(async () => {
      if (opened === null) {
        return;
      }
      const next = !archived;
      const stored = await repository.setSessionArchived({
        workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now: new Date().toISOString(),
        archived: next,
      });
      setOpened(stored);
      setArchived(next);
      bumpRefresh();
    });
  }

  function handleDelete(): void {
    void run(async () => {
      if (opened === null) {
        return;
      }
      await repository.deleteSession({
        workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
      });
      setOpened(null);
      setPayload(null);
      setActiveSessionId(null);
      setTitle('');
      setArchived(false);
      bumpRefresh();
    });
  }

  const messages = transcript.messages;

  return (
    <div className="stack">
      <div className="row-between">
        <h2 className="panel-title">{workspace.document.name}</h2>
        <button className="button button-small" type="button" onClick={onBack}>
          {t('workspace.select')}
        </button>
      </div>

      <div className="layout-split">
        <section className="panel stack" aria-labelledby="sessions-title">
          <h2 id="sessions-title" className="panel-title">
            {t('session.listLabel')}
          </h2>
          <SessionList
            workspaceId={workspaceId}
            repository={repository}
            activeSessionId={activeSessionId}
            refreshToken={refreshToken}
            onSelect={(sessionId) => void run(() => loadSession(sessionId))}
          />
          <UseCaseSelector
            id="new-session-use-case"
            value={newUseCaseId}
            disabled={busy}
            onChange={(useCaseId) => {
              setNewUseCaseId(useCaseId);
            }}
          />
          <button
            className="button button-primary"
            type="button"
            disabled={busy}
            onClick={handleCreate}
          >
            {t('session.create')}
          </button>
        </section>

        <section className="panel stack" aria-labelledby="chat-title">
          <div className="row-between">
            <h2 id="chat-title" className="panel-title">
              {title.length > 0 ? title : t('session.untitled')}
            </h2>
            {payload === null ? null : <ActiveUseCaseChip label={activeUseCaseLabel(payload)} />}
          </div>

          {archived ? <span className="chip chip-badge">{t('session.archivedBadge')}</span> : null}

          {errorKey !== null ? (
            <p className="alert" role="alert">
              {t(errorKey)}
            </p>
          ) : null}

          {payload === null ? (
            <p className="muted">{t('chat.empty')}</p>
          ) : (
            <>
              <div
                className="messages"
                role="log"
                aria-live="polite"
                aria-busy={streaming}
                aria-label={t('chat.inputLabel')}
              >
                {messages.length === 0 && !streaming ? (
                  <p className="muted">{t('chat.empty')}</p>
                ) : (
                  messages.map((entry) => (
                    <article key={entry.id} className="message" data-role={entry.role}>
                      <span className="message-role">{chatRoleLabel(entry.role)}</span>
                      {entry.text}
                    </article>
                  ))
                )}
                {streaming ? (
                  <article
                    className="message"
                    data-role="assistant"
                    aria-label={t('chat.streaming')}
                  >
                    <span className="message-role">{chatRoleLabel('assistant')}</span>
                    {transcript.streamingText}
                  </article>
                ) : null}
              </div>

              {target === null ? null : target.ok ? (
                <p className="notice" role="status">
                  {t('chat.originLabel')}: {target.target.origin} · {target.target.provider.name}
                  {' / '}
                  {target.target.model.name ?? target.target.model.id}
                </p>
              ) : (
                <p className="notice" role="status">
                  {t(targetNoticeKey(target.reason))}
                </p>
              )}

              {streaming ? (
                <p className="status" role="status">
                  {t('chat.streaming')}
                </p>
              ) : null}
              {transcript.partial ? (
                <p className="notice" role="status">
                  {t('chat.partial')}
                </p>
              ) : null}
              {transcript.phase === 'stopped' ? (
                <p className="status" role="status">
                  {t('chat.stopped')}
                </p>
              ) : null}
              {transcript.error !== null ? (
                <p className="alert" role="alert" aria-live="assertive">
                  {t(transportErrorKey(transcript.error))}
                </p>
              ) : null}

              <div className="row">
                <ModelPicker
                  catalog={catalog ?? EMPTY_CATALOG}
                  selected={
                    selectedModel === null
                      ? null
                      : { provider: selectedModel.provider, model: selectedModel.id }
                  }
                  disabled={streaming}
                  onSelect={(model) => {
                    void persistModelChoice({ provider: model.provider, model: model.id });
                  }}
                />
                <ThinkingSettings
                  model={selectedModel}
                  value={workspace.document.thinking}
                  disabled={streaming}
                  onChange={(thinking: ThinkingConfig) => {
                    if (selectedModel !== null) {
                      void persistModelChoice({
                        provider: selectedModel.provider,
                        model: selectedModel.id,
                        thinking,
                      });
                    }
                  }}
                />
              </div>

              <form className="composer" onSubmit={handleSend}>
                <div className="field grow">
                  <label className="field-label" htmlFor="chat-message">
                    {t('chat.inputLabel')}
                  </label>
                  <textarea
                    id="chat-message"
                    className="textarea"
                    value={transcript.draft}
                    placeholder={t('chat.placeholder')}
                    disabled={opened === null}
                    onChange={(event) => {
                      dispatch({ type: 'draft', text: event.target.value });
                    }}
                  />
                </div>
                <button
                  className="button button-primary"
                  type="submit"
                  aria-label={t('chat.send')}
                  disabled={opened === null || !canSend(transcript)}
                >
                  {t('chat.send')}
                </button>
                <button
                  className="button button-small"
                  type="button"
                  aria-label={t('chat.stop')}
                  disabled={!canStop(transcript)}
                  onClick={handleStop}
                >
                  {t('chat.stop')}
                </button>
                {transcript.retryAvailable ? (
                  <button
                    className="button button-small"
                    type="button"
                    aria-label={t('chat.retry')}
                    onClick={handleRetry}
                  >
                    {t('chat.retry')}
                  </button>
                ) : null}
              </form>

              <div className="row">
                {renaming ? (
                  <form className="row grow" onSubmit={handleRename}>
                    <input
                      className="input grow"
                      aria-label={t('session.titleLabel')}
                      value={renameValue}
                      autoFocus
                      onChange={(event) => {
                        setRenameValue(event.target.value);
                      }}
                    />
                    <button className="button button-small" type="submit">
                      {t('common.save')}
                    </button>
                    <button
                      className="button button-small"
                      type="button"
                      onClick={() => {
                        setRenaming(false);
                      }}
                    >
                      {t('common.cancel')}
                    </button>
                  </form>
                ) : (
                  <button
                    className="button button-small"
                    type="button"
                    disabled={!canWrite}
                    onClick={() => {
                      setRenameValue(title);
                      setRenaming(true);
                    }}
                  >
                    {t('session.rename')}
                  </button>
                )}

                <button
                  className="button button-small"
                  type="button"
                  disabled={!canWrite}
                  onClick={handleArchive}
                >
                  {archived ? t('session.unarchive') : t('session.archive')}
                </button>

                <DeleteSessionControl disabled={!canWrite} onConfirm={handleDelete} />
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}
