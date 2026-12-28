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
 * canonical origin before sending, and runs the turn through the shared
 * `TurnRunner` contract in `@pi-mobile/core`: the target is captured at
 * Send, a second tap is refused synchronously, late transport events are
 * isolated by session and turn identity, the draft is held until the user
 * message is durably appended (or restored on a failed append with zero
 * provider calls), and ONE awaited finalization writes the single assistant
 * entry on every terminal path (completion, return, Stop, failure). Stop
 * stays usable, the next write is blocked until finalization settles, Retry
 * is offered only when the accumulator permits it, and a failed final save
 * keeps the reply visible with a local Save reply recovery that never
 * re-requests the provider.
 */
import { useEffect, useMemo, useReducer, useRef, useState, type FormEvent } from 'react';
import {
  appendMessage,
  buildMemoryContext,
  buildRememberedMemory,
  canSend,
  canStop,
  chatReadinessNoticeKey,
  createChatSession,
  createTranscriptState,
  createTransportError,
  decodeSessionPayload,
  encodeSessionPayload,
  MEMORY_DATA_BEGIN,
  memoryDocumentSource,
  modelChoicePatch,
  payloadSystemPrompt,
  rememberMemory,
  resolveChatReadiness,
  resolveMemoryAccess,
  scanMemoryRecords,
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
  type MemoryContext,
  type MemoryScopeRef,
  type MessageKey,
  type ModelChoice,
  type ModelDocument,
  type SecretSource,
  type SessionPayload,
  type ThinkingConfig,
  type TurnIdentity,
  type TurnResult,
  type UseCaseId,
  type WorkspaceDocument,
  type WorkspaceFieldPatch,
} from '@pi-mobile/core';
import type {
  MemoryRepository,
  ProviderCatalogRepository,
  SessionRepository,
  StoredSession,
  StoredWorkspace,
  WorkspaceRepository,
} from '@pi-mobile/storage';

import { SessionList } from '../components/SessionList.js';
import { ModelPicker } from '../components/ModelPicker.js';
import { ThinkingSettings } from '../components/ThinkingSettings.js';
import { ActiveUseCaseChip, UseCaseSelector } from '../components/UseCaseSelector.js';
import { Composer } from './chat/Composer.js';
import { IncognitoPanel } from './chat/IncognitoPanel.js';
import { RememberPanel, type RememberDraft } from './chat/RememberPanel.js';
import { SessionControls } from './chat/SessionControls.js';
import { TranscriptPanel } from './chat/TranscriptPanel.js';
import { activeUseCaseLabel, chatRoleLabel } from '../lib/chat.js';
import { errorMessageKey } from '../lib/errors.js';
import { EMPTY_CATALOG, providerHasSecret } from '../lib/providers.js';
import { newId } from '../lib/storage.js';
import type { WebTransport } from '../lib/transport.js';

/**
 * Composer drafts held by the shell owner (App), keyed per workspace plus a
 * separate incognito slot. Opening Settings unmounts this screen; the draft
 * survives here and is re-seeded on return. A vault lock clears them all,
 * and a confirmed incognito discard clears the incognito slot.
 */
export interface ChatDraftStore {
  readChat(workspaceId: string): string;
  writeChat(workspaceId: string, text: string): void;
  readIncognito(): string;
  writeIncognito(text: string): void;
}

/**
 * An unsaved assistant reply kept for the local recovery action: the finished
 * result, the session revision it must be appended to and its visible text.
 */
interface ReplyRecovery {
  readonly sessionId: string;
  readonly baseRevision: number;
  readonly result: TurnResult;
  readonly text: string;
}

export interface ChatScreenProps {
  readonly workspace: StoredWorkspace;
  /**
   * A local-search result the shell asks this chat to open. It routes
   * through the SAME `loadSession` path as the chat list, preserving the
   * row-13 draft/route behavior. Consumed via `onPendingSessionHandled`.
   */
  readonly pendingSession: { readonly workspaceId: string; readonly sessionId: string } | null;
  readonly onPendingSessionHandled: () => void;
  readonly repository: SessionRepository;
  readonly workspaceRepository: WorkspaceRepository;
  readonly memoryRepository: MemoryRepository;
  readonly catalogRepository: ProviderCatalogRepository;
  readonly secrets: SecretSource;
  readonly transport: WebTransport;
  /**
   * Per-workspace and per-incognito composer drafts, held by the shell owner
   * so opening Settings preserves an unsent draft and a vault lock clears
   * every one of them.
   */
  readonly drafts: ChatDraftStore;
  /** Narrow patch through a validated re-read in the shell owner (App). */
  readonly onPatchWorkspace: (patch: WorkspaceFieldPatch) => Promise<void>;
  /** Notify the shell owner that a session mutation changed the workspace. */
  readonly onWorkspaceChanged: () => void;
  readonly onOpenMemory: () => void;
  /** Open the dismissible Settings surface (a sheet; the chat stays mounted). */
  readonly onOpenSettings: (trigger: HTMLElement | null) => void;
  /** Open the honest Search affordance (routes to local search when it lands). */
  readonly onOpenSearch: (trigger: HTMLElement | null) => void;
  /** Rail/drawer visibility, owned by the shell so Back/Escape can unwind it. */
  readonly railOpen: boolean;
  readonly onRailOpenChange: (open: boolean) => void;
  /** True while any dialog sheet is open: the sheet owns Escape first. */
  readonly overlayOpen: boolean;
  readonly onBack: () => void;
}

/** Below this width the rail becomes a drawer and one pane remains. */
const RAIL_QUERY = '(max-width: 1000px)';

/**
 * Notice for a non-ready chat. The shared resolver already decided; this
 * only maps its stable reason to a catalog key (and null for `ready`).
 */
function readinessNoticeKey(readiness: ChatReadiness): MessageKey | null {
  return chatReadinessNoticeKey(readiness);
}

/** Whether a stored payload already carries a memory context message. */
function payloadHasMemory(payload: SessionPayload): boolean {
  return transcriptMessages(payload).some((message) => message.text.includes(MEMORY_DATA_BEGIN));
}

export function ChatScreen({
  workspace,
  pendingSession,
  onPendingSessionHandled,
  repository,
  workspaceRepository,
  memoryRepository,
  catalogRepository,
  secrets,
  transport,
  drafts,
  onPatchWorkspace,
  onWorkspaceChanged,
  onOpenMemory,
  onOpenSettings,
  onOpenSearch,
  railOpen,
  onRailOpenChange,
  overlayOpen,
  onBack,
}: ChatScreenProps) {
  const workspaceId = workspace.document.workspace_id;
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [opened, setOpened] = useState<StoredSession | null>(null);
  const [payload, setPayload] = useState<SessionPayload | null>(null);
  // Pending, failed and successfully-empty catalog reads are distinct states:
  // pending renders no readiness, failed says so and blocks creation, and a
  // successfully-empty read is the genuine no-provider state.
  const [catalog, setCatalog] = useState<ConfigCatalog | null>(null);
  const [catalogFailed, setCatalogFailed] = useState(false);
  const [title, setTitle] = useState('');
  const [archived, setArchived] = useState(false);
  const [newUseCaseId, setNewUseCaseId] = useState<UseCaseId>('general');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [includeGlobal, setIncludeGlobal] = useState(false);
  const [memoryContext, setMemoryContext] = useState<MemoryContext | null>(null);
  const [incognito, setIncognito] = useState(false);
  // An incognito model selection lives in this state only: nothing durable
  // is ever written from an ephemeral chat.
  const [incognitoChoice, setIncognitoChoice] = useState<ModelChoice | null>(null);
  const [confirmExitIncognito, setConfirmExitIncognito] = useState(false);
  const [rememberDraft, setRememberDraft] = useState<RememberDraft | null>(null);
  const [transcript, dispatch] = useReducer(transcriptReducer, undefined, () =>
    createTranscriptState(),
  );

  const abortRef = useRef<AbortController | null>(null);
  // ONE turn lifecycle contract for this screen: it owns the active turn
  // identity, the synchronous double-submit guard and the single awaited
  // finalization (see `TurnRunner` in @pi-mobile/core). No shell-local final
  // text accumulator exists: the core accumulator is the only source of the
  // assistant bytes.
  const [turnRunner] = useState(() => new TurnRunner());
  // The turn whose settlement may still mutate THIS screen's state. A session
  // switch or discard clears it, so a late event or a late settlement can
  // never update the chat that is open now.
  const identityRef = useRef<TurnIdentity | null>(null);
  // Unsaved assistant replies awaiting the local recovery save, keyed by the
  // session they belong to (survives navigation inside the screen).
  const recoveries = useRef(new Map<string, ReplyRecovery>());
  const [recovery, setRecovery] = useState<ReplyRecovery | null>(null);
  // Synchronous double-tap guard for the async creation paths: a second tap
  // during the fresh workspace/catalog read is dropped before any work starts.
  const creatingRef = useRef(false);

  // Lock/reset unmounts this screen. Abort transport immediately and invalidate
  // every late settlement/recovery before any decrypted state can be reused.
  useEffect(
    () => () => {
      abortRef.current?.abort();
      turnRunner.discard();
      identityRef.current = null;
      recoveries.current.clear();
    },
    [turnRunner],
  );

  const streaming = transcript.phase === 'streaming';
  const canWrite = opened !== null && payload !== null && !busy && !streaming;

  // Responsive shell: below RAIL_QUERY the rail is a drawer (one pane); the
  // shell owner holds the open state so Escape can unwind drawer → screen.
  const [narrow, setNarrow] = useState<boolean>(() => window.matchMedia(RAIL_QUERY).matches);
  const railToggleRef = useRef<HTMLButtonElement | null>(null);
  useEffect(() => {
    const query = window.matchMedia(RAIL_QUERY);
    const onChange = (): void => {
      setNarrow(query.matches);
      onRailOpenChange(!query.matches);
    };
    setNarrow(query.matches);
    onRailOpenChange(!query.matches);
    query.addEventListener('change', onChange);
    return () => {
      query.removeEventListener('change', onChange);
    };
  }, [onRailOpenChange]);

  // Back/Escape unwinds in order: a dialog sheet intercepts Escape inside
  // itself (this handler stays silent while one is open); then the narrow
  // drawer closes with focus returned to its trigger; then the screen.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || overlayOpen) {
        return;
      }
      if (narrow) {
        if (railOpen) {
          onRailOpenChange(false);
          railToggleRef.current?.focus();
        }
        return;
      }
      if (incognito && streaming) {
        return;
      }
      onBack();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [narrow, railOpen, overlayOpen, incognito, streaming, onRailOpenChange, onBack]);

  /** Route a composer change to the draft store of the current chat kind. */
  function writeDraft(text: string, ephemeral: boolean): void {
    if (ephemeral) {
      drafts.writeIncognito(text);
    } else {
      drafts.writeChat(workspaceId, text);
    }
  }

  // Returning to this screen (for example from Settings) restores the
  // workspace's unsent draft; a fresh mount finds '' after a lock.
  useEffect(() => {
    dispatch({ type: 'draft', text: drafts.readChat(workspaceId) });
  }, [drafts, workspaceId]);

  const memoryCeiling = workspace.document.memoryScope;
  const memoryRequest = workspace.document.memory ?? 'off';
  const memoryAccess = useMemo(
    () =>
      resolveMemoryAccess({
        config: { memoryScopeCeiling: memoryCeiling },
        workspace: workspace.document,
        requestedScope: memoryRequest,
        includeGlobal,
      }),
    [memoryCeiling, memoryRequest, workspace.document, includeGlobal],
  );
  // "Policy allows" means the request would reach global if explicitly included;
  // the toggle itself still defaults off.
  const globalAllowed = useMemo(
    () =>
      resolveMemoryAccess({
        config: { memoryScopeCeiling: memoryCeiling },
        workspace: workspace.document,
        requestedScope: memoryRequest,
        includeGlobal: true,
      }).canReadGlobal,
    [memoryCeiling, memoryRequest, workspace.document],
  );

  // One shared readiness decision feeds Send, Retry, the destination
  // indicator and the memory-inclusion preview; the credential probe uses the
  // shell's provider helper so a key-less destination cannot enable Send. An
  // incognito selection enters as the session-level choice — never as a
  // workspace write.
  const effectiveChoice = useMemo(
    () => (incognito ? incognitoChoice : null),
    [incognito, incognitoChoice],
  );
  const readiness = useMemo(
    () =>
      catalog === null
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
    [catalog, effectiveChoice, workspace.document],
  );

  const selectedModel = useMemo((): ModelDocument | null => {
    if (catalog === null) {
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
  }, [catalog, effectiveChoice, workspace.document]);

  /**
   * Persist a picker/thinking choice through the one narrow patch operation.
   *
   * The shell owner applies it to a freshly re-read document, so a session
   * mutation that already raised the workspace revision cannot make this
   * write clobber newer state and cannot spuriously conflict; a genuine lost
   * race still surfaces the reload-and-retry notice (never a silent
   * overwrite). An incognito selection writes NOTHING: no workspace default,
   * no durable session state, no catalog write.
   */
  async function persistModelChoice(choice: ModelChoice): Promise<void> {
    if (incognito) {
      setIncognitoChoice(choice);
      return;
    }
    try {
      await onPatchWorkspace(modelChoicePatch(choice));
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    }
  }

  useEffect(() => {
    dispatch({ type: 'target', ready: readiness?.state === 'ready' });
  }, [readiness]);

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
        // `null` is a successfully-empty read (before the first write).
        if (!disposed) {
          setCatalog(stored?.catalog ?? EMPTY_CATALOG);
          setCatalogFailed(false);
        }
      })
      .catch(() => {
        if (!disposed) {
          setCatalog(null);
          setCatalogFailed(true);
          setErrorKey('chat.catalogReadFailed');
        }
      });
    return () => {
      disposed = true;
    };
  }, [catalogRepository]);

  /**
   * Open a local-search result through the same path as the chat list.
   * Defensive guard: while an ephemeral chat is open (search is not
   * reachable then), a request is consumed without loading, so a saved
   * payload can never paint into an incognito view.
   */
  useEffect(() => {
    const pending = pendingSession;
    if (pending === null || pending.workspaceId !== workspaceId) {
      return;
    }
    onPendingSessionHandled();
    if (incognito) {
      // A saved chat is never opened over an ephemeral one: nothing loads,
      // nothing is written, and the notice says exactly what to do next.
      setErrorKey('search.incognitoBlocked');
      return;
    }
    void run(() => loadSession(pending.sessionId));
  }, [pendingSession, workspaceId, incognito, onPendingSessionHandled]);

  function bumpRefresh(): void {
    setRefreshToken((value) => value + 1);
    // Every session mutation rewrote the workspace document's session index
    // and raised its revision: the shell owner resyncs so no later write is
    // built on a stale revision.
    onWorkspaceChanged();
  }

  /**
   * Fresh workspace document and catalog for one creation attempt.
   *
   * A failed catalog read is reported with `null`: the draft stays intact and
   * the notice says the catalog could not be read. A successfully-empty read
   * returns the empty catalog and creation proceeds honestly.
   */
  async function readFreshDraftSources(): Promise<{
    document: WorkspaceDocument;
    catalog: ConfigCatalog;
  } | null> {
    const [freshWorkspace, storedCatalog] = await Promise.all([
      workspaceRepository.get(workspaceId),
      catalogRepository.get().catch(() => undefined),
    ]);
    if (storedCatalog === undefined) {
      setCatalog(null);
      setCatalogFailed(true);
      setErrorKey('chat.catalogReadFailed');
      return null;
    }
    // `null` is the successfully-empty catalog (before the first write).
    const catalog = storedCatalog?.catalog ?? EMPTY_CATALOG;
    setCatalog(catalog);
    setCatalogFailed(false);
    return { document: freshWorkspace.document, catalog };
  }

  /** The notice a saved-reference/endpoint refusal surfaces, or `null`. */
  function reconnectOrBlockedNotice(candidate: ChatReadiness): MessageKey | null {
    if (candidate.state === 'reconnect' || candidate.state === 'blocked') {
      return readinessNoticeKey(candidate) ?? 'error.generic';
    }
    return null;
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
    // Switching chat discards the in-flight turn: its late events are isolated
    // and it still finalizes into ITS OWN session through the captured ports.
    turnRunner.discard();
    identityRef.current = null;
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
    setMemoryContext(null);
    setRecovery(recoveries.current.get(sessionId) ?? null);
  }

  /**
   * One bounded memory read for the next chat. With global inclusion the refs
   * span every workspace but only global summaries and this workspace's own
   * records are kept; other workspaces' records are decrypted transiently and
   * discarded.
   */
  async function collectMemoryContext(): Promise<MemoryContext | null> {
    if (memoryAccess.scope === 'off') {
      return null;
    }
    const refs = memoryAccess.canReadGlobal
      ? await memoryRepository.listMemoryRefs()
      : await memoryRepository.listMemoryRefs(workspaceId);
    const scanned = await scanMemoryRecords(memoryDocumentSource(memoryRepository, refs));
    const result = memoryAccess.canReadGlobal
      ? {
          ...scanned,
          summaries: scanned.summaries.filter(
            (summary) => summary.scope.kind === 'global' || summary.ref.workspaceId === workspaceId,
          ),
          unreadable: scanned.unreadable.filter((entry) => entry.ref.workspaceId === workspaceId),
        }
      : scanned;
    return buildMemoryContext(result);
  }

  function handleCreate(): void {
    if (creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    void run(async () => {
      try {
        const fresh = await readFreshDraftSources();
        if (fresh === null) {
          // Failed read: nothing created, the draft is intact, the notice
          // says the catalog could not be read.
          return;
        }
        // The same shared resolver as Send/Retry, on the fresh inputs: an
        // invalid saved reference refuses here, before any write or request.
        const decision = resolveChatReadiness({
          workspace: fresh.document,
          catalog: fresh.catalog,
          secrets: (provider) =>
            providerHasSecret(provider)
              ? { available: true }
              : { available: false, reason: 'credential-unavailable' },
        });
        const notice = reconnectOrBlockedNotice(decision);
        if (notice !== null) {
          setErrorKey(notice);
          return;
        }
        const now = new Date().toISOString();
        const sessionId = newId();
        const memory = await collectMemoryContext();
        const chat = createChatSession({
          workspace: fresh.document,
          catalog: fresh.catalog,
          useCaseId: newUseCaseId,
          sessionId,
          createdAt: now,
          memory,
        });
        const encoded = encodeSessionPayload(chat.payload);
        if (!encoded.ok) {
          throw new Error('new chat payload could not be encoded');
        }
        await repository.createSession({ workspaceId, sessionId, payload: encoded.value, now });
        bumpRefresh();
        await loadSession(sessionId);
        setMemoryContext(memory);
      } finally {
        creatingRef.current = false;
      }
    });
  }

  /**
   * Run one turn through the shared `TurnRunner` contract.
   *
   * The target is frozen at Send; the runner's guard is synchronous; the
   * draft is held by the caller and restored on a failed user append with
   * ZERO transport calls; every terminal path (terminal event, stream
   * return, abort, failure) settles through the runner's ONE awaited
   * finalization, so exactly one code path appends the assistant entry and
   * bumps the workspace revision. State application is gated on the turn
   * identity: after a session switch or discard, a late settlement cannot
   * touch the chat that is open now.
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
    const controller = new AbortController();
    abortRef.current = controller;
    identityRef.current = options.identity;
    dispatch({ type: 'begin' });
    await run(async () => {
      const now = new Date().toISOString();
      let userSaved: StoredSession | null = null;
      let assistantSaved = false;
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
            // Accepted in memory: no durable write for an ephemeral chat.
            if (isCurrent()) {
              setPayload(next);
            }
            return next;
          }
          const encoded = encodeSessionPayload(next);
          if (!encoded.ok) {
            throw new Error('chat payload could not be encoded');
          }
          const stored = await repository.appendMessage({
            workspaceId,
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
          await transport.streamChat({
            provider: frozen.target.provider,
            model: frozen.target.model,
            messages: transportMessages(document),
            ...(systemPrompt === undefined ? {} : { systemPrompt }),
            thinking: frozen.target.thinking,
            maxOutputTokens: frozen.target.model.maxOutputTokens,
            signal: controller.signal,
            correlationId: newId(),
            secretSource: secrets,
            onEvent: (event) => {
              // Late-event isolation: the runner only accepts events for the
              // turn that is still current, so a discarded chat's stragglers
              // never render into the chat open now.
              if (onEvent(event)) {
                dispatch({ type: 'event', event });
              }
            },
          });
        },
        streamError: () => createTransportError('Network'),
        persistFinal: async (_frozen, result): Promise<void> => {
          if (options.isIncognito) {
            // Ephemeral: the finished payload stays in component state.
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
          const saved = await repository.appendMessage({
            workspaceId,
            sessionId: afterUser.sessionId,
            expectedRevision: afterUser.revision,
            now: new Date().toISOString(),
            payload: encoded.value,
          });
          assistantSaved = true;
          const decoded = decodeSessionPayload(saved.payload);
          if (isCurrent()) {
            setOpened(saved);
            if (decoded.ok) {
              setPayload(decoded.value);
            }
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
          writeDraft(settlement.draft, options.isIncognito);
        }
        setErrorKey(errorMessageKey(settlement.error));
        return;
      }
      if (userSaved !== null || assistantSaved) {
        // A durable append raised the workspace revision: resync so no later
        // workspace write is built on a stale revision.
        bumpRefresh();
      }
      if (settlement.kind === 'final-save-failed') {
        const pending: ReplyRecovery = {
          sessionId: options.base.sessionId,
          baseRevision: (userSaved ?? options.base).revision,
          result: settlement.result,
          text: transcriptMessages(settlement.result.document).at(-1)?.text ?? '',
        };
        recoveries.current.set(pending.sessionId, pending);
        if (isCurrent()) {
          setRecovery(pending);
          // The transcript keeps the streamed text; the recovery panel keeps
          // the reply visible and offers the local save.
          dispatch({ type: 'finish', result: settlement.result });
        }
        setErrorKey(errorMessageKey(settlement.error));
        return;
      }
      if (isCurrent()) {
        dispatch({ type: 'finish', result: settlement.result });
        recoveries.current.delete(options.base.sessionId);
        setRecovery(null);
      }
    }).finally(() => {
      abortRef.current = null;
    });
  }

  function handleSend(): void {
    if (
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
    const heldDraft = transcript.draft;
    const ephemeral = incognito;
    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: newId() };
    dispatch({ type: 'draft', text: '' });
    writeDraft('', ephemeral);
    void beginTurn({
      identity,
      target: chosen,
      heldDraft,
      base: opened,
      document: payload,
      userText: heldDraft,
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
    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: newId() };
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
      const saved = await repository.appendMessage({
        workspaceId,
        sessionId: pending.sessionId,
        expectedRevision: pending.baseRevision,
        now: new Date().toISOString(),
        payload: encoded.value,
      });
      recoveries.current.delete(pending.sessionId);
      setRecovery(null);
      const decoded = decodeSessionPayload(saved.payload);
      if (identityRef.current === null) {
        setOpened(saved);
        if (decoded.ok) {
          setPayload(decoded.value);
        }
      }
      bumpRefresh();
    });
  }

  function handleRename(nextTitle: string): void {
    void run(async () => {
      if (opened === null) {
        return;
      }
      const stored = await repository.renameSession({
        workspaceId,
        sessionId: opened.sessionId,
        expectedRevision: opened.revision,
        now: new Date().toISOString(),
        title: nextTitle,
      });
      setOpened(stored);
      setTitle(nextTitle);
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
      turnRunner.discard();
      identityRef.current = null;
      recoveries.current.delete(opened.sessionId);
      setRecovery(null);
      setOpened(null);
      setPayload(null);
      setActiveSessionId(null);
      setTitle('');
      setArchived(false);
      bumpRefresh();
    });
  }

  /**
   * Start an ephemeral chat: payload in state, no session row, no memory read.
   *
   * Same fresh workspace + catalog read and shared resolver check as regular
   * creation: a broken saved reference must not start a chat that could never
   * send, and a failed catalog read leaves the current state untouched.
   */
  function handleStartIncognito(): void {
    if (creatingRef.current) {
      return;
    }
    creatingRef.current = true;
    void run(async () => {
      try {
        const fresh = await readFreshDraftSources();
        if (fresh === null) {
          return;
        }
        const decision = resolveChatReadiness({
          workspace: fresh.document,
          catalog: fresh.catalog,
          secrets: (provider) =>
            providerHasSecret(provider)
              ? { available: true }
              : { available: false, reason: 'credential-unavailable' },
        });
        const notice = reconnectOrBlockedNotice(decision);
        if (notice !== null) {
          setErrorKey(notice);
          return;
        }
        const now = new Date().toISOString();
        const sessionId = newId();
        const chat = createChatSession({
          workspace: fresh.document,
          catalog: fresh.catalog,
          useCaseId: newUseCaseId,
          sessionId,
          createdAt: now,
          incognito: true,
        });
        setIncognito(true);
        setIncognitoChoice(null);
        setConfirmExitIncognito(false);
        setOpened({ workspaceId, sessionId, payload: '', revision: 0 });
        setPayload(chat.payload);
        setActiveSessionId(null);
        setTitle(t('chat.incognito'));
        setArchived(false);
        setMemoryContext(null);
        setRememberDraft(null);
        setErrorKey(null);
        turnRunner.discard();
        identityRef.current = null;
        // An incognito draft survives Settings in its own slot; seed from it.
        dispatch({ type: 'draft', text: drafts.readIncognito() });
      } finally {
        creatingRef.current = false;
      }
    });
  }

  /** Discard the ephemeral chat after the explicit confirmation. */
  function handleExitIncognito(): void {
    turnRunner.discard();
    identityRef.current = null;
    setConfirmExitIncognito(false);
    setIncognito(false);
    setIncognitoChoice(null);
    setOpened(null);
    setPayload(null);
    setActiveSessionId(null);
    setTitle('');
    setArchived(false);
    setRememberDraft(null);
    setMemoryContext(null);
    setRecovery(null);
    // A CONFIRMED discard clears the incognito draft everywhere it is held.
    drafts.writeIncognito('');
    // The regular composer shows the workspace's own unsent draft again.
    dispatch({ type: 'draft', text: drafts.readChat(workspaceId) });
  }

  /** Open the consent dialog for the latest message; nothing is written yet. */
  function startRemember(): void {
    const latest = transcript.messages.at(-1);
    if (opened === null || latest === undefined) {
      return;
    }
    const scope: MemoryScopeRef = { kind: 'workspace', workspaceId };
    const document = buildRememberedMemory({
      id: newId(),
      scope,
      sessionId: opened.sessionId,
      createdAt: new Date().toISOString(),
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
  async function saveRemember(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    const draft = rememberDraft;
    if (draft === null) {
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
              config: { memoryScopeCeiling: memoryCeiling },
              workspace: workspace.document,
              requestedScope: 'global',
              includeGlobal: true,
            })
          : memoryAccess;
      const result = await rememberMemory({
        target: memoryRepository,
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
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  const messages = transcript.messages;
  const railState = narrow
    ? railOpen
      ? 'drawer-open'
      : 'drawer-closed'
    : railOpen
      ? 'open'
      : 'collapsed';

  return (
    <div className="chat-layout" data-rail={railState}>
      {narrow && railOpen ? (
        <div
          className="drawer-scrim"
          aria-hidden="true"
          onClick={() => {
            onRailOpenChange(false);
            railToggleRef.current?.focus();
          }}
        />
      ) : null}

      {/* Rail: New chat and Search at the top, chat history (the shared
          paged virtualized SessionList) in the middle, Settings below. The
          project level awaits owner gate B, so history is workspace-scoped
          and no project storage is invented here. */}
      <nav className="rail stack" aria-label={t('shell.navLabel')}>
        <div className="rail-head">
          <span className="small muted">{workspace.document.name}</span>
          {narrow && railOpen ? (
            <button
              className="button button-small"
              type="button"
              aria-label={t('shell.closeMenu')}
              onClick={() => {
                onRailOpenChange(false);
                railToggleRef.current?.focus();
              }}
            >
              {t('shell.closeMenu')}
            </button>
          ) : null}
        </div>

        {incognito ? (
          <>
            <button
              className="button"
              type="button"
              disabled={busy || streaming}
              onClick={handleStartIncognito}
            >
              {t('chat.incognitoNew')}
            </button>
            {/* Search stays reachable during an ephemeral chat: it reads the
                STORE only (an incognito session is never stored, so it can
                never appear), and opening a result refuses until incognito
                exits — nothing silently replaces the ephemeral chat. */}
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={(event) => {
                onOpenSearch(event.currentTarget);
              }}
            >
              {t('shell.searchChats')}
            </button>
            <IncognitoPanel
              streaming={streaming}
              confirming={confirmExitIncognito}
              onRequestExit={() => {
                setConfirmExitIncognito(true);
              }}
              onCancel={() => {
                setConfirmExitIncognito(false);
              }}
              onConfirmExit={handleExitIncognito}
            />
          </>
        ) : (
          <>
            <button
              className="button button-primary"
              type="button"
              disabled={busy}
              onClick={handleCreate}
            >
              {t('session.create')}
            </button>
            <button
              className="button"
              type="button"
              disabled={busy}
              onClick={(event) => {
                onOpenSearch(event.currentTarget);
              }}
            >
              {t('shell.searchChats')}
            </button>
            <UseCaseSelector
              id="new-session-use-case"
              value={newUseCaseId}
              disabled={busy}
              onChange={(useCaseId) => {
                setNewUseCaseId(useCaseId);
              }}
            />
            <button
              className="button"
              type="button"
              disabled={busy || streaming}
              onClick={handleStartIncognito}
            >
              {t('chat.incognitoNew')}
            </button>
            <SessionList
              workspaceId={workspaceId}
              repository={repository}
              activeSessionId={activeSessionId}
              refreshToken={refreshToken}
              onSelect={(sessionId) => void run(() => loadSession(sessionId))}
            />
          </>
        )}

        <div className="rail-foot">
          <button
            className="button"
            type="button"
            onClick={(event) => {
              onOpenSettings(event.currentTarget);
            }}
          >
            {t('shell.settings')}
          </button>
        </div>
      </nav>

      <div className="reading stack">
        <div className="row-between">
          <h2 className="panel-title">{workspace.document.name}</h2>
          <div className="row">
            <button
              ref={railToggleRef}
              className="button button-small"
              type="button"
              aria-label={
                narrow ? t('shell.openMenu') : railOpen ? t('shell.hideRail') : t('shell.showRail')
              }
              onClick={() => {
                onRailOpenChange(!railOpen);
              }}
            />
            {incognito ? null : (
              <button className="button button-small" type="button" onClick={onOpenMemory}>
                {t('memory.title')}
              </button>
            )}
            <button
              className="button button-small"
              type="button"
              disabled={incognito && streaming}
              onClick={
                incognito
                  ? () => {
                      setConfirmExitIncognito(true);
                    }
                  : onBack
              }
            >
              {incognito ? t('chat.incognitoExit') : t('workspace.select')}
            </button>
          </div>
        </div>

        <section className="panel stack" aria-labelledby="chat-title">
          <div className="row-between">
            <h2 id="chat-title" className="panel-title">
              {title.length > 0 ? title : t('session.untitled')}
            </h2>
            {payload === null ? null : <ActiveUseCaseChip label={activeUseCaseLabel(payload)} />}
          </div>

          {payload === null ? null : (
            <div className="row">
              {incognito ? (
                <span
                  className="chip chip-badge"
                  aria-live="polite"
                  aria-label={`${t('chat.incognito')}: ${t('chat.incognitoHint')}`}
                  title={t('chat.incognitoHint')}
                >
                  {t('chat.incognito')}
                </span>
              ) : (
                <span className="chip chip-badge" aria-live="polite">
                  {memoryContext !== null && memoryContext.included > 0
                    ? `${t('chat.memoryIncluded')} (${String(memoryContext.included)})`
                    : payloadHasMemory(payload)
                      ? t('chat.memoryIncluded')
                      : t('chat.memoryOff')}
                </span>
              )}
              {!incognito && globalAllowed ? (
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={includeGlobal}
                    onChange={(event) => {
                      setIncludeGlobal(event.target.checked);
                    }}
                  />
                  {t('memory.includeGlobal')}
                </label>
              ) : null}
            </div>
          )}

          {!incognito && memoryContext?.truncated === true ? (
            <p className="notice">{t('chat.memoryTruncated')}</p>
          ) : null}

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
              <TranscriptPanel
                messages={messages}
                streamingText={transcript.streamingText}
                streaming={streaming}
                roleLabel={chatRoleLabel}
              />

              {catalogFailed ? (
                <p className="alert" role="alert">
                  {t('chat.catalogReadFailed')}
                </p>
              ) : null}

              {readiness === null ? null : readiness.state === 'ready' ? (
                <p className="notice" role="status">
                  {t('chat.originLabel')}: {readiness.target.origin} ·{' '}
                  {readiness.target.provider.name}
                  {' / '}
                  {readiness.target.model.name ?? readiness.target.model.id}
                </p>
              ) : (
                <p className="notice" role="status">
                  {t(readinessNoticeKey(readiness) ?? 'error.generic')}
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

              {recovery === null ? null : (
                <div className="stack" role="group" aria-label={t('chat.saveReply')}>
                  <p className="alert" role="alert">
                    {t('chat.replyNotSaved')}
                  </p>
                  <article className="message" data-role="assistant">
                    <span className="message-role">{chatRoleLabel('assistant')}</span>
                    {recovery.text}
                  </article>
                  <button
                    className="button button-small"
                    type="button"
                    disabled={busy || streaming}
                    onClick={handleRecoverSave}
                  >
                    {t('chat.saveReply')}
                  </button>
                </div>
              )}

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

              <Composer
                draft={transcript.draft}
                disabled={opened === null}
                canSend={canSend(transcript)}
                canStop={canStop(transcript)}
                retryAvailable={transcript.retryAvailable}
                onChange={(text) => {
                  dispatch({ type: 'draft', text });
                  writeDraft(text, incognito);
                }}
                onSend={handleSend}
                onStop={handleStop}
                onRetry={handleRetry}
              />

              {incognito ? null : (
                <button
                  className="button button-small"
                  type="button"
                  disabled={busy || streaming || messages.length === 0}
                  onClick={startRemember}
                >
                  {t('memory.remember')}
                </button>
              )}

              {rememberDraft === null ? null : (
                <RememberPanel
                  draft={rememberDraft}
                  busy={busy}
                  globalAllowed={globalAllowed}
                  onChange={setRememberDraft}
                  onSubmit={(event) => {
                    void saveRemember(event);
                  }}
                  onCancel={() => {
                    setRememberDraft(null);
                  }}
                />
              )}

              {incognito ? null : (
                <SessionControls
                  key={opened?.sessionId ?? 'none'}
                  disabled={!canWrite}
                  archived={archived}
                  title={title}
                  onRename={handleRename}
                  onArchive={handleArchive}
                  onDelete={handleDelete}
                />
              )}
            </>
          )}
        </section>
      </div>
    </div>
  );
}
