/**
 * Session chat screen.
 *
 * The visible chat state comes from the pure transcript reducer in
 * `@pi-mobile/core`; this screen renders it and runs turns through the
 * shared `TurnRunner` contract: the target is captured at Send, a second
 * tap is refused synchronously, late transport events are isolated by
 * session and turn identity, the draft is held until the user message is
 * durably appended (or restored on a failed append with zero provider
 * calls), and ONE awaited finalization writes the single assistant entry on
 * every terminal path. Stop stays usable, the next write is blocked until
 * finalization settles, Retry only when the accumulator permits it, and a
 * failed final save keeps the reply visible with a local Save reply
 * recovery that never re-requests the provider.
 */
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { BackHandler, KeyboardAvoidingView, Platform, StyleSheet, View } from 'react-native';
import {
  appendMessage,
  buildRememberedMemory,
  canSend,
  canStop,
  chatReadinessNoticeKey,
  createTranscriptState,
  createTransportError,
  decodeSessionPayload,
  encodeSessionPayload,
  MEMORY_DATA_BEGIN,
  modelChoicePatch,
  patchWorkspaceDocument,
  payloadSystemPrompt,
  rememberMemory,
  resolveChatReadiness,
  resolveMemoryAccess,
  t,
  transcriptMessages,
  transcriptReducer,
  transportErrorKey,
  transportMessages,
  TurnAccumulator,
  TurnRunner,
  type ChatReadiness,
  type ChatTarget,
  type ConfigCatalog,
  type MemoryAccess,
  type MemoryScopeRef,
  type MessageKey,
  type ModelChoice,
  type ModelDocument,
  type SessionPayload,
  type ThinkingConfig,
  type TurnIdentity,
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
  Chip,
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
  usePaletteStyles,
} from '../../../components/Ui';
import {
  discardIncognitoSession,
  readIncognitoSession,
  updateIncognitoSession,
} from '../../../lib/incognito-store';
import {
  deleteReplyRecovery,
  getReplyRecovery,
  setReplyRecovery,
  type ReplyRecovery,
} from '../../../lib/recovery-store';
import {
  readChatDraft,
  readIncognitoDraft,
  writeChatDraft,
  writeIncognitoDraft,
} from '../../../lib/draft-store';
import { EMPTY_CATALOG, providerHasSecret } from '../../../lib/providers';
import { createId, currentTimestamp } from '../../../lib/storage';
import { tokens, type Palette } from '../../../tokens';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Notice for a non-ready chat. The shared resolver decided; this only maps
 * its stable reason to a catalog key (and null for `ready`).
 */
function readinessNoticeKey(readiness: ChatReadiness): MessageKey | null {
  return chatReadinessNoticeKey(readiness);
}

/** Editable consent draft for the Remember dialog; nothing is written until Save. */
interface RememberDraft {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly title: string;
  readonly body: string;
  readonly scope: 'workspace' | 'global';
}

/** Whether a stored payload already carries a memory context message. */
function payloadHasMemory(payload: SessionPayload): boolean {
  return transcriptMessages(payload).some((message) => message.text.includes(MEMORY_DATA_BEGIN));
}

export default function SessionChatScreen() {
  const styles = usePaletteStyles(buildStyles);
  const params = useLocalSearchParams<{
    workspaceId?: string | string[];
    sessionId?: string | string[];
    incognito?: string | string[];
    memoryTruncated?: string | string[];
  }>();
  const workspaceId = firstParam(params.workspaceId);
  const sessionId = firstParam(params.sessionId);
  const incognito = firstParam(params.incognito) === '1';
  const memoryTruncated = firstParam(params.memoryTruncated) === '1';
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
  const [confirmExitIncognito, setConfirmExitIncognito] = useState(false);
  const [incognitoEnded, setIncognitoEnded] = useState(false);
  // An incognito model selection lives in this state only: nothing durable
  // is ever written from an ephemeral chat.
  const [incognitoChoice, setIncognitoChoice] = useState<ModelChoice | null>(null);
  const [rememberDraft, setRememberDraft] = useState<RememberDraft | null>(null);
  const [transcript, dispatch] = useReducer(transcriptReducer, undefined, () =>
    createTranscriptState(),
  );
  const abortRef = useRef<AbortController | null>(null);
  // ONE turn lifecycle contract for this route (see `TurnRunner` in core).
  // No shell-local final text accumulator exists: the core accumulator is
  // the only source of the assistant bytes.
  const [turnRunner] = useState(() => new TurnRunner());
  // The turn whose settlement may still mutate this screen; navigation or
  // discard clears it so late events/settlements cannot touch another chat.
  const identityRef = useRef<TurnIdentity | null>(null);
  const [recovery, setRecovery] = useState<ReplyRecovery | null>(null);

  useEffect(
    () => () => {
      abortRef.current?.abort();
      turnRunner.discard();
      identityRef.current = null;
    },
    [turnRunner],
  );

  const headingRef = useAccessibilityFocus<View>(
    `session:${sessionId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const streaming = transcript.phase === 'streaming';

  /** Route composer text to the in-memory draft slot of the current chat. */
  function writeDraft(text: string): void {
    if (incognito) {
      writeIncognitoDraft(text);
    } else if (workspaceId !== undefined && sessionId !== undefined) {
      writeChatDraft(`${workspaceId}:${sessionId}`, text);
    }
  }

  useEffect(() => {
    // Mount-only seed: reopening this route restores the unsent text.
    dispatch({
      type: 'draft',
      text: incognito
        ? readIncognitoDraft()
        : workspaceId !== undefined && sessionId !== undefined
          ? readChatDraft(`${workspaceId}:${sessionId}`)
          : '',
    });
  }, [workspaceId, sessionId, incognito]);

  // One shared readiness decision feeds Send, Retry, the destination
  // indicator and the memory chip; the credential probe uses the shell's
  // provider helper so a key-less destination cannot enable Send. An
  // incognito selection enters as the session-level choice — never as a
  // workspace write.
  const effectiveChoice = useMemo(
    () => (incognito ? incognitoChoice : null),
    [incognito, incognitoChoice],
  );
  const readiness = useMemo(
    () =>
      catalog === null || workspace === null
        ? null
        : resolveChatReadiness({
            workspace: workspace.document,
            catalog,
            sessionChoice: effectiveChoice,
            secrets: (provider) =>
              providerHasSecret(provider)
                ? { available: true }
                : { available: false, reason: 'credential-unavailable' },
          }),
    [catalog, workspace, effectiveChoice],
  );

  const selectedModel = useMemo((): ModelDocument | null => {
    if (catalog === null || workspace === null) {
      return null;
    }
    const reference =
      effectiveChoice === null
        ? workspace.document.model
        : { provider: effectiveChoice.provider, model: effectiveChoice.model };
    if (reference !== null && reference !== undefined) {
      return (
        catalog.models.find(
          (model) => model.provider === reference.provider && model.id === reference.model,
        ) ?? null
      );
    }
    const providerId =
      effectiveChoice?.provider ?? workspace.document.provider ?? catalog.providers[0]?.id;
    return catalog.models.find((model) => model.provider === providerId) ?? null;
  }, [catalog, workspace, effectiveChoice]);

  const memoryAccess = useMemo((): MemoryAccess | null => {
    if (workspace === null) {
      return null;
    }
    return resolveMemoryAccess({
      config: { memoryScopeCeiling: workspace.document.memoryScope },
      workspace: workspace.document,
      requestedScope: workspace.document.memory ?? 'off',
      includeGlobal: false,
    });
  }, [workspace]);

  // "Policy allows" means the request would reach global if explicitly
  // included; the Remember dialog still defaults to workspace scope.
  const globalAllowed = useMemo(
    () =>
      workspace !== null &&
      resolveMemoryAccess({
        config: { memoryScopeCeiling: workspace.document.memoryScope },
        workspace: workspace.document,
        requestedScope: workspace.document.memory ?? 'off',
        includeGlobal: true,
      }).canReadGlobal,
    [workspace],
  );

  /**
   * Persist a picker/thinking choice through the one narrow patch operation.
   *
   * The write starts from a validated RE-READ of the stored document, so a
   * session mutation (or another screen) that already raised the workspace
   * revision cannot make this write clobber newer state; only a genuine lost
   * race conflicts, and the caller surfaces the reload-and-retry notice.
   * An incognito selection writes NOTHING: no workspace default, no durable
   * session state, no catalog write.
   */
  const persistModelChoice = useCallback(
    async (choice: ModelChoice): Promise<void> => {
      if (storage === null || workspaceId === undefined) {
        return;
      }
      if (incognito) {
        setIncognitoChoice(choice);
        return;
      }
      const fresh = await storage.store.get(workspaceId);
      const document = patchWorkspaceDocument(fresh.document, modelChoicePatch(choice));
      const stored = await storage.store.update(document, fresh.revision);
      setWorkspace(stored);
    },
    [storage, workspaceId, incognito],
  );

  /** Resync the workspace document after a session mutation raised it. */
  const refreshWorkspace = useCallback(async (): Promise<void> => {
    if (storage === null || workspaceId === undefined) {
      return;
    }
    try {
      setWorkspace(await storage.store.get(workspaceId));
    } catch {
      // A later read or write surfaces a real failure; the chat itself is
      // unaffected by a metadata resync miss.
    }
  }, [storage, workspaceId]);

  useEffect(() => {
    dispatch({ type: 'target', ready: readiness?.state === 'ready' });
  }, [readiness]);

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
    // (Re)loading a chat discards any in-flight turn: its late events are
    // isolated and it finalizes into ITS OWN session via the captured ports.
    turnRunner.discard();
    identityRef.current = null;
    const storedWorkspace = await storage.store.get(workspaceId);
    setWorkspace(storedWorkspace);
    // A failed catalog read is distinct from a successfully-empty one: the
    // read failure says so and leaves Send blocked, empty is a real state.
    try {
      const storedCatalog = await storage.store.providerCatalog.get();
      setCatalog(storedCatalog?.catalog ?? EMPTY_CATALOG);
    } catch {
      setCatalog(null);
      setErrorKey('chat.catalogReadFailed');
    }
    if (incognito) {
      // Ephemeral: no session row, no session index, no memory read.
      const ephemeral = readIncognitoSession(sessionId);
      if (ephemeral === undefined) {
        setIncognitoEnded(true);
        return;
      }
      setIncognitoEnded(false);
      setOpened({ workspaceId: ephemeral.workspaceId, sessionId, payload: '', revision: 0 });
      setPayload(ephemeral.payload);
      setTitle(t('chat.incognito'));
      setArchived(false);
      setRenameValue('');
      return;
    }
    const stored = await storage.store.getSession(workspaceId, sessionId);
    const decoded = decodeSessionPayload(stored.payload);
    if (!decoded.ok) {
      throw new Error('stored session payload is not a valid Pi document');
    }
    const index = await storage.store.listSessions(workspaceId);
    const entry = index.find((item) => item.id === sessionId);
    setOpened(stored);
    setPayload(decoded.value);
    setTitle(entry?.title ?? '');
    setArchived(entry?.archived ?? false);
    setRenameValue(entry?.title ?? '');
    setRecovery(getReplyRecovery(sessionId) ?? null);
  }, [storage, workspaceId, sessionId, incognito]);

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
   * Run one turn through the shared `TurnRunner` contract.
   *
   * The target is frozen at Send; the runner's guard is synchronous; the
   * draft is held and restored on a failed user append with ZERO transport
   * calls; every terminal path settles through the ONE awaited finalization,
   * so exactly one code path appends the assistant entry. State application
   * is gated on the turn identity: after navigation or discard, a late
   * settlement cannot touch the chat that is open now.
   */
  async function beginTurn(options: {
    readonly identity: TurnIdentity;
    readonly target: ChatTarget;
    readonly heldDraft: string;
    readonly base: StoredSession;
    readonly document: SessionPayload;
    /** `null` for a Retry: the user entry is already persisted. */
    readonly userText: string | null;
    readonly isIncognito: boolean;
    readonly accumulator?: TurnAccumulator;
  }): Promise<void> {
    if (storage === null || sessionId === undefined) {
      return;
    }
    const controller = new AbortController();
    abortRef.current = controller;
    identityRef.current = options.identity;
    dispatch({ type: 'begin' });
    await run(async () => {
      const now = currentTimestamp();
      let userSaved: StoredSession | null = null;
      const isCurrent = (): boolean =>
        identityRef.current !== null && identityRef.current.turnId === options.identity.turnId;
      const settlement = await turnRunner.begin({
        identity: options.identity,
        target: options.target,
        draft: options.heldDraft,
        now,
        signal: controller.signal,
        ...(options.accumulator === undefined ? {} : { accumulator: options.accumulator }),
        appendUser: async (): Promise<SessionPayload> => {
          if (options.userText === null) {
            // Retry: the user entry was persisted by the original Send.
            return options.document;
          }
          const next = appendMessage(options.document, {
            role: 'user',
            text: options.userText,
            now,
          });
          if (options.isIncognito) {
            // Accepted in memory only: no durable write for an ephemeral chat.
            updateIncognitoSession(sessionId, next);
            if (isCurrent()) {
              setPayload(next);
            }
            return next;
          }
          const encoded = encodeSessionPayload(next);
          if (!encoded.ok) {
            throw new Error('chat payload could not be encoded');
          }
          const stored = await storage.store.appendMessage({
            workspaceId: options.base.workspaceId,
            sessionId: options.base.sessionId,
            expectedRevision: options.base.revision,
            now,
            payload: encoded.value,
          });
          userSaved = stored;
          const decoded = decodeSessionPayload(stored.payload);
          if (!decoded.ok) {
            throw new Error('stored session payload is not a valid Pi document');
          }
          if (isCurrent()) {
            setOpened(stored);
            setPayload(decoded.value);
          }
          return decoded.value;
        },
        stream: async (frozen, document, onEvent): Promise<void> => {
          const systemPrompt = payloadSystemPrompt(document);
          await storage.transport.streamChat({
            provider: frozen.target.provider,
            model: frozen.target.model,
            messages: transportMessages(document),
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
            thinking: frozen.target.thinking,
            maxOutputTokens: frozen.target.model.maxOutputTokens,
            signal: controller.signal,
            correlationId: createId(),
            secretSource: storage.secretSources,
            onEvent: (event) => {
              // Late-event isolation: only the still-current turn renders.
              if (onEvent(event)) {
                dispatch({ type: 'event', event });
              }
            },
          });
        },
        streamError: () => createTransportError('Network'),
        persistFinal: async (_frozen, result): Promise<void> => {
          if (options.isIncognito) {
            updateIncognitoSession(sessionId, result.document);
            if (isCurrent()) {
              setPayload(result.document);
            }
            return;
          }
          const encoded = encodeSessionPayload(result.document);
          if (!encoded.ok) {
            throw new Error('assistant reply could not be encoded');
          }
          const afterUser = userSaved ?? options.base;
          const saved = await storage.store.appendMessage({
            workspaceId: afterUser.workspaceId,
            sessionId: afterUser.sessionId,
            expectedRevision: afterUser.revision,
            now: currentTimestamp(),
            payload: encoded.value,
          });
          const decoded = decodeSessionPayload(saved.payload);
          if (isCurrent()) {
            setOpened(saved);
            if (decoded.ok) {
              setPayload(decoded.value);
            }
            // The mutation raised the workspace revision: resync before any
            // later workspace write so it is never built on a stale one.
            await refreshWorkspace();
          }
        },
      });

      // ---- One settlement path, AFTER the finalization has settled. ----
      abortRef.current = null;
      if (settlement.kind === 'already-active') {
        // Defensive: the synchronous guards upstream make this unreachable.
        dispatch({ type: 'reset' });
        return;
      }
      if (settlement.kind === 'user-persist-failed') {
        // Zero provider calls happened. Restore the exact draft verbatim.
        if (isCurrent()) {
          dispatch({ type: 'reset' });
          dispatch({ type: 'draft', text: settlement.draft });
          writeDraft(settlement.draft);
        }
        setErrorKey(mobileErrorMessageKey(settlement.error));
        return;
      }
      if (settlement.kind === 'final-save-failed') {
        const pending: ReplyRecovery = {
          workspaceId: options.base.workspaceId,
          sessionId: options.base.sessionId,
          baseRevision: (userSaved ?? options.base).revision,
          result: settlement.result,
          text: transcriptMessages(settlement.result.document).at(-1)?.text ?? '',
        };
        setReplyRecovery(pending);
        if (isCurrent()) {
          setRecovery(pending);
          dispatch({ type: 'finish', result: settlement.result });
        }
        setErrorKey(mobileErrorMessageKey(settlement.error));
        return;
      }
      // A durable append (user or assistant) already resynced the workspace
      // revision inside the ports; incognito wrote nothing durable.
      if (isCurrent()) {
        dispatch({ type: 'finish', result: settlement.result });
        deleteReplyRecovery(options.base.sessionId);
        setRecovery(null);
      }
    }).finally(() => {
      abortRef.current = null;
    });
  }

  function handleSend(): void {
    if (
      storage === null ||
      opened === null ||
      payload === null ||
      readiness === null ||
      readiness.state !== 'ready' ||
      !canSend(transcript) ||
      // Synchronous double-submit guard before the first await.
      !turnRunner.canStart
    ) {
      return;
    }
    // Capture the target AT Send: a later picker, catalog or workspace
    // change cannot redirect this in-flight turn.
    const chosen = readiness.target;
    const held = transcript.draft;
    const ephemeral = incognito;
    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: createId() };
    dispatch({ type: 'draft', text: '' });
    writeDraft('');
    void beginTurn({
      identity,
      target: chosen,
      heldDraft: held,
      base: opened,
      document: payload,
      userText: held,
      isIncognito: ephemeral,
    });
  }

  function handleStop(): void {
    abortRef.current?.abort();
  }

  function handleRetry(): void {
    const previous = turnRunner.lastTurn;
    if (
      previous === null ||
      opened === null ||
      payload === null ||
      readiness === null ||
      readiness.state !== 'ready' ||
      !turnRunner.canStart
    ) {
      return;
    }
    // The accumulator's refusals stay authoritative: `turn-not-finished`
    // and `assistant-bytes-persisted` can both not Retry here.
    const retried = previous.retry();
    if (!retried.ok) {
      return;
    }
    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: createId() };
    void beginTurn({
      identity,
      target: readiness.target,
      heldDraft: '',
      base: opened,
      document: payload,
      userText: null,
      isIncognito: incognito,
      accumulator: retried.turn,
    });
  }

  /**
   * Local recovery save for a reply whose final save failed: re-append the
   * SAME finished document to its own session. This performs ZERO provider
   * requests — a reply is never re-requested merely to store it.
   */
  function handleRecoverSave(): void {
    if (storage === null) {
      return;
    }
    const pending = recovery;
    if (pending === null) {
      return;
    }
    void run(async () => {
      const encoded = encodeSessionPayload(pending.result.document);
      if (!encoded.ok) {
        setErrorKey('error.generic');
        return;
      }
      const saved = await storage.store.appendMessage({
        workspaceId: pending.workspaceId,
        sessionId: pending.sessionId,
        expectedRevision: pending.baseRevision,
        now: currentTimestamp(),
        payload: encoded.value,
      });
      deleteReplyRecovery(pending.sessionId);
      setRecovery(null);
      const decoded = decodeSessionPayload(saved.payload);
      if (identityRef.current === null) {
        setOpened(saved);
        if (decoded.ok) {
          setPayload(decoded.value);
        }
      }
      await refreshWorkspace();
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
      await refreshWorkspace();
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
      await refreshWorkspace();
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
      turnRunner.discard();
      identityRef.current = null;
      deleteReplyRecovery(opened.sessionId);
      setRecovery(null);
      setConfirmingDelete(false);
      router.back();
    });
  }

  /** Discard the ephemeral chat after the explicit confirmation. */
  function handleExitIncognito(): void {
    if (sessionId !== undefined) {
      discardIncognitoSession(sessionId);
    }
    turnRunner.discard();
    identityRef.current = null;
    // A CONFIRMED discard clears the incognito draft everywhere it is held.
    writeIncognitoDraft('');
    setConfirmExitIncognito(false);
    router.back();
  }

  /** Android hardware back inside incognito asks first instead of leaving. */
  useEffect(() => {
    if (!incognito) {
      return;
    }
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      setConfirmExitIncognito(true);
      return true;
    });
    return () => {
      subscription.remove();
    };
  }, [incognito]);

  /** Open the consent dialog for the latest message; nothing is written yet. */
  function startRemember(): void {
    const latest = transcript.messages.at(-1);
    if (opened === null || latest === undefined || workspaceId === undefined) {
      return;
    }
    const document = buildRememberedMemory({
      id: createId(),
      scope: { kind: 'workspace', workspaceId },
      sessionId: opened.sessionId,
      createdAt: currentTimestamp(),
      text: latest.text,
    });
    setRememberDraft({
      id: document.id,
      sessionId: opened.sessionId,
      createdAt: document.provenance.createdAt,
      title: document.title,
      body: document.body,
      scope: 'workspace',
    });
  }

  /** One write through `rememberMemory`, only after Save. */
  async function saveRemember(): Promise<void> {
    const draft = rememberDraft;
    if (draft === null || storage === null || workspace === null || workspaceId === undefined) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      const scope: MemoryScopeRef =
        draft.scope === 'global' ? { kind: 'global' } : { kind: 'workspace', workspaceId };
      const document = buildRememberedMemory({
        id: draft.id,
        scope,
        sessionId: draft.sessionId,
        createdAt: draft.createdAt,
        text: draft.body,
        title: draft.title,
      });
      const access =
        draft.scope === 'global'
          ? resolveMemoryAccess({
              config: { memoryScopeCeiling: workspace.document.memoryScope },
              workspace: workspace.document,
              requestedScope: 'global',
              includeGlobal: true,
            })
          : memoryAccess;
      if (access === null) {
        setErrorKey('error.generic');
        return;
      }
      const result = await rememberMemory({
        target: storage.store,
        workspaceId,
        access,
        document,
        incognito,
      });
      if (!result.written) {
        setErrorKey(result.reason === 'global-denied' ? 'memory.globalDisabled' : 'error.generic');
        return;
      }
      setRememberDraft(null);
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (workspaceId === undefined || sessionId === undefined) {
    return <Redirect href="/workspace" />;
  }
  if (incognito && incognitoEnded) {
    return (
      <Screen scroll>
        <Panel>
          <Heading level={1}>{t('chat.incognito')}</Heading>
          <BodyText muted>{t('chat.incognitoEnded')}</BodyText>
          <SecondaryButton label={t('common.cancel')} onPress={() => router.back()} />
        </Panel>
      </Screen>
    );
  }

  const canWrite = opened !== null && payload !== null && !busy && !streaming;

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{title.length > 0 ? title : t('session.untitled')}</Heading>
        </View>
        <View style={styles.row}>
          <SecondaryButton
            label={t('privacy.open')}
            onPress={() => {
              router.push('/privacy' as never);
            }}
          />
          {incognito ? (
            <SecondaryButton
              label={t('chat.incognitoExit')}
              onPress={() => {
                setConfirmExitIncognito(true);
              }}
            />
          ) : (
            <SecondaryButton label={t('common.cancel')} onPress={() => router.back()} />
          )}
        </View>
      </View>

      {incognito && confirmExitIncognito ? (
        <Panel>
          <AlertText>{t('chat.incognitoDiscardConfirm')}</AlertText>
          <View style={styles.row}>
            <DangerButton label={t('common.confirm')} onPress={handleExitIncognito} />
            <SecondaryButton
              label={t('common.cancel')}
              onPress={() => {
                setConfirmExitIncognito(false);
              }}
            />
          </View>
        </Panel>
      ) : null}

      {payload === null ? null : (
        <View style={styles.row}>
          <ActiveUseCaseChip label={mobileActiveUseCaseLabel(payload)} />
          {incognito ? (
            <Chip>{t('chat.incognito')}</Chip>
          ) : (
            <Chip>
              {payloadHasMemory(payload) ? t('chat.memoryIncluded') : t('chat.memoryOff')}
            </Chip>
          )}
          {archived ? (
            <View style={styles.badge}>
              <BodyText muted>{t('session.archivedBadge')}</BodyText>
            </View>
          ) : null}
        </View>
      )}

      {incognito ? <BodyText muted>{t('chat.incognitoHint')}</BodyText> : null}
      {!incognito && memoryTruncated ? (
        <BodyText muted>{t('chat.memoryTruncated')}</BodyText>
      ) : null}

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
            {readiness === null ? null : readiness.state === 'ready' ? (
              <BodyText muted>
                {t('chat.originLabel')}: {readiness.target.origin} ·{' '}
                {readiness.target.provider.name}
                {' / '}
                {readiness.target.model.name ?? readiness.target.model.id}
              </BodyText>
            ) : (
              <BodyText muted>{t(readinessNoticeKey(readiness) ?? 'error.generic')}</BodyText>
            )}
            {streaming ? <StatusText>{t('chat.streaming')}</StatusText> : null}
            {transcript.partial ? <BodyText muted>{t('chat.partial')}</BodyText> : null}
            {transcript.phase === 'stopped' ? <StatusText>{t('chat.stopped')}</StatusText> : null}
            {transcript.error === null ? null : (
              <AlertText>{t(transportErrorKey(transcript.error))}</AlertText>
            )}
            {recovery === null ? null : (
              <View style={styles.stack}>
                <AlertText>{t('chat.replyNotSaved')}</AlertText>
                <BodyText>{recovery.text}</BodyText>
                <SecondaryButton
                  label={t('chat.saveReply')}
                  disabled={busy || streaming}
                  onPress={handleRecoverSave}
                />
              </View>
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

          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : undefined}
            style={styles.keyboardAvoid}
          >
            <Panel>
              <Field label={t('chat.inputLabel')}>
                <AppTextInput
                  label={t('chat.inputLabel')}
                  value={transcript.draft}
                  placeholder={t('chat.placeholder')}
                  editable={opened !== null}
                  multiline
                  returnKeyType="send"
                  enterKeyHint="send"
                  blurOnSubmit={false}
                  onSubmitEditing={() => {
                    // One Send action: the keyboard's send gesture obeys the
                    // same core `canSend` decision as the button.
                    if (canSend(transcript)) {
                      handleSend();
                    }
                  }}
                  onChangeText={(text) => {
                    dispatch({ type: 'draft', text });
                    writeDraft(text);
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
          </KeyboardAvoidingView>

          {incognito ? null : (
            <Panel>
              <SecondaryButton
                label={t('memory.remember')}
                disabled={busy || streaming || transcript.messages.length === 0}
                onPress={startRemember}
              />
              {rememberDraft === null ? null : (
                <View style={styles.stack}>
                  <Heading level={3}>{t('memory.rememberTitle')}</Heading>
                  <Field label={t('memory.title')}>
                    <AppTextInput
                      label={t('memory.title')}
                      value={rememberDraft.title}
                      editable={!busy}
                      onChangeText={(title) => {
                        setRememberDraft((draft) => (draft === null ? null : { ...draft, title }));
                      }}
                    />
                  </Field>
                  <Field label={t('memory.rememberPreview')}>
                    <AppTextInput
                      label={t('memory.rememberPreview')}
                      value={rememberDraft.body}
                      editable={!busy}
                      multiline
                      onChangeText={(body) => {
                        setRememberDraft((draft) => (draft === null ? null : { ...draft, body }));
                      }}
                    />
                  </Field>
                  <View style={styles.fieldGroup}>
                    <BodyText>{t('workspace.memoryScopeLabel')}</BodyText>
                    <View style={styles.row} accessibilityRole="radiogroup">
                      {(['workspace', 'global'] as const).map((scope) =>
                        scope === 'global' && !globalAllowed ? null : (
                          <SecondaryButton
                            key={scope}
                            label={
                              scope === 'global'
                                ? t('memory.scope.global')
                                : t('memory.scope.workspace')
                            }
                            disabled={busy}
                            style={
                              rememberDraft.scope === scope ? styles.selectedOption : undefined
                            }
                            onPress={() => {
                              setRememberDraft((draft) =>
                                draft === null ? null : { ...draft, scope },
                              );
                            }}
                          />
                        ),
                      )}
                    </View>
                  </View>
                  <View style={styles.row}>
                    <PrimaryButton
                      label={t('memory.rememberSave')}
                      busy={busy}
                      onPress={() => void saveRemember()}
                    />
                    <SecondaryButton
                      label={t('memory.rememberCancel')}
                      disabled={busy}
                      onPress={() => {
                        setRememberDraft(null);
                      }}
                    />
                  </View>
                </View>
              )}
            </Panel>
          )}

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

const buildStyles = (color: Palette) =>
  StyleSheet.create({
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
    keyboardAvoid: {
      flexGrow: 0,
      flexShrink: 0,
    },
    stack: {
      gap: tokens.space.sm,
    },
    badge: {
      paddingHorizontal: tokens.space.sm,
      paddingVertical: tokens.space.xs,
      borderRadius: tokens.radius.pill,
      backgroundColor: color.surfaceRaised,
    },
    fieldGroup: {
      gap: tokens.space.sm,
    },
    selectedOption: {
      borderColor: color.accent,
    },
  });
