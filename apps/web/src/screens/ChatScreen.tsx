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
  activeProjectIdForWorkspace,
  appendMessage,
  appendModelChoiceChanges,
  attachmentMetadataFromDescriptor,
  attachmentRouteRejection,
  attachmentTrayReducer,
  availableAttachmentKinds,
  buildTransportMessages,
  buildWebSearchAuditEvent,
  capabilityThinkingEncodable,
  createAttachmentTrayState,
  resolveCapabilityThinking,
  resolveModelCapabilities,
  sessionModelSelection,
  buildMemoryContext,
  buildRememberedMemory,
  canSend,
  canStop,
  chatDraftScopeKey,
  chatReadinessNoticeKey,
  createChatSession,
  createProject,
  createTranscriptState,
  createTransportError,
  decodeSessionPayload,
  deleteProject,
  describeWebSearchDisclosure,
  encodeSessionPayload,
  exportCitationsMarkdown,
  grantWebSearchTurnPermission,
  MEMORY_DATA_BEGIN,
  memoryDocumentSource,
  modelChoicePatch,
  moveSession,
  payloadAttachmentReferences,
  payloadSystemPrompt,
  pickAndValidateAttachments,
  portableAttachmentReferenceFromDescriptor,
  providerLocationKey,
  resolveDestinationChange,
  projectErrorKey,
  renameProject,
  selectProject,
  setProjectArchived,
  rememberMemory,
  resolveChatReadiness,
  resolveMemoryAccess,
  resolveWebSearchAuditOutcome,
  resolveWebSearchAvailability,
  resolveWebSearchTurn,
  sanitizeAttachmentFilename,
  scanMemoryRecords,
  sessionHasCitations,
  t,
  transcriptMessages,
  trayIncludedAttachments,
  transcriptReducer,
  transportErrorKey,
  validateAttachmentCandidate,
  webSearchCostBucketFor,
  TurnAccumulator,
  TurnRunner,
  type AttachmentDisclosure,
  type AttachmentRejectionCode,
  type AttachmentState,
  type ChatReadiness,
  type ChatTarget,
  type ConfigCatalog,
  type DeleteProjectSessionsChoice,
  type MemoryContext,
  type MemoryScopeRef,
  type MessageKey,
  type ModelChoice,
  type ModelDocument,
  type PortableAttachmentReference,
  type ProjectOperationResult,
  type SecretSource,
  type SessionPayload,
  type ThinkingConfig,
  type TransportAttachmentResolution,
  type TurnIdentity,
  type TurnResult,
  type UseCaseId,
  type ValidatedAttachmentDescriptor,
  type WebSearchTurnPermission,
  type WorkspaceDocument,
  type WorkspaceFieldPatch,
} from '@pi-mobile/core';

import {
  prepareAttachmentSend,
  readVerifiedAttachment,
  type AttachmentRepository,
  type MemoryRepository,
  type ProviderCatalogRepository,
  type SearchAuditRepository,
  type SessionRepository,
  type StoredSession,
  type StoredWorkspace,
  type WorkspaceRepository,
} from '@pi-mobile/storage';

import { AttachmentTray } from '../components/AttachmentTray.js';

import { ProjectsPanel } from '../components/ProjectsPanel.js';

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

import {
  attachmentRejectionKey,
  createPassivePreviewUrl,
  createWebFilePickerPort,
  readBrowserFreeBytes,
  revokePreviewUrl,
} from '../lib/attachments.js';

import { errorMessageKey } from '../lib/errors.js';

import { EMPTY_CATALOG, credentialProbeFor, providerCredentialStatus } from '../lib/providers.js';

import { newId } from '../lib/storage.js';

import { trackActiveStream } from '../lib/streams.js';

import type { WebTransport } from '../lib/transport.js';

/**

 * Composer drafts held by the shell owner (App), keyed per workspace plus a

 * separate incognito slot. Opening Settings unmounts this screen; the draft

 * survives here and is re-seeded on return. A vault lock clears them all,

 * and a confirmed incognito discard clears the incognito slot.

 */

export interface ChatDraftStore {
  readChat(scopeKey: string): string;

  writeChat(scopeKey: string, text: string): void;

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

interface AttachmentRuntimeEntry {
  readonly descriptor: ValidatedAttachmentDescriptor;

  readonly bytes: Uint8Array;

  persistedRevision: number | null;

  readonly previewUrl: string | null;
}

interface SendAttachmentSnapshot {
  readonly attachmentId: string;

  readonly descriptor: ValidatedAttachmentDescriptor;

  readonly bytes: Uint8Array;

  readonly persistedRevision: number | null;
}

interface HistoricalAttachmentView {
  readonly reference: PortableAttachmentReference;

  readonly state: AttachmentState | 'missing';

  readonly blockedCode: AttachmentRejectionCode | null;
}

interface PendingConfirmation {
  readonly kind: 'send' | 'retry';

  readonly target: ChatTarget;

  readonly heldDraft: string;

  readonly destinationKey: string;

  readonly fromLabel: string | null;

  readonly toLabel: string | null;

  readonly historyCount: number;

  readonly memoryIncluded: boolean;

  readonly fileCount: number;

  readonly attachments: readonly SendAttachmentSnapshot[];

  readonly resolutions: ReadonlyMap<string, TransportAttachmentResolution>;

  readonly draftReferences: readonly PortableAttachmentReference[];

  readonly resendFiles: readonly AttachmentDisclosure[];

  readonly resendTotalBytes: number;

  readonly resendEstimatedTokens: number;

  readonly destinationLabel: string;

  readonly reason: 'destination-change' | 'resend-files' | 'both';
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

  readonly attachmentRepository: AttachmentRepository;

  readonly searchAuditRepository: SearchAuditRepository;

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

  /** Notify the shell owner that a workspace mutation changed the document. */

  readonly onWorkspaceChanged: () => Promise<void> | void;

  readonly onOpenMemory: () => void;

  /** Open the dismissible Settings surface (a sheet; the chat stays mounted). */

  readonly onOpenSettings: (trigger: HTMLElement | null) => void;

  /** Open the honest Search affordance (routes to local search when it lands). */

  readonly onOpenSearch: (trigger: HTMLElement | null) => void;

  /** Open Providers without losing this chat's project or draft. */

  readonly onOpenProviders: () => void;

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

interface ActiveWebSearchGrant {
  readonly permission: WebSearchTurnPermission;

  readonly binding: string;

  readonly destinationKey: string | null;
}

/** Stable binding for one search consent: provider, destination, model, thinking. */

function webSearchTargetBinding(target: ChatTarget): string {
  const location = providerLocationKey(target.provider);

  return JSON.stringify([
    target.provider.id,

    target.provider.api,

    target.provider.baseUrl,

    location.ok ? location.value : null,

    target.model.id,

    target.thinking,
  ]);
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

  attachmentRepository,

  searchAuditRepository,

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

  onOpenProviders,

  railOpen,

  onRailOpenChange,

  overlayOpen,

  onBack,
}: ChatScreenProps) {
  const workspaceId = workspace.document.workspace_id;

  const resolvedActiveProjectId = activeProjectIdForWorkspace(workspace.document);

  const activeProjectId = resolvedActiveProjectId ?? workspace.document.defaultProjectId;

  const activeProject =
    workspace.document.projects.find((project) => project.id === activeProjectId) ?? null;

  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);

  const [opened, setOpened] = useState<StoredSession | null>(null);

  const [payload, setPayload] = useState<SessionPayload | null>(null);

  const [sessionDestination, setSessionDestination] = useState<string | null>(null);

  const [credentialStatusVersion, setCredentialStatusVersion] = useState(0);

  const [pendingDestinationChange, setPendingDestinationChange] =
    useState<PendingConfirmation | null>(null);

  const [webSearchGrant, setWebSearchGrant] = useState<ActiveWebSearchGrant | null>(null);

  const [webSearchConsentOpen, setWebSearchConsentOpen] = useState(false);

  const [webSearchConsentBinding, setWebSearchConsentBinding] = useState<string | null>(null);

  const [webSearchNoticeKey, setWebSearchNoticeKey] = useState<MessageKey | null>(null);

  const [webSearchAuditErrorKey, setWebSearchAuditErrorKey] = useState<MessageKey | null>(null);

  const [historicalAttachments, setHistoricalAttachments] = useState<
    readonly HistoricalAttachmentView[]
  >([]);

  const preflightRef = useRef(false);

  const ephemeralBytesRef = useRef(new Map<string, Uint8Array>());

  const incognitoRemovedIdsRef = useRef(new Set<string>());

  const historicalEpochRef = useRef(0);

  useEffect(
    () =>
      providerCredentialStatus.subscribe(() => {
        setCredentialStatusVersion((value) => value + 1);
      }),

    [],
  );

  // Pending, failed and successfully-empty catalog reads are distinct states:

  // pending renders no readiness, failed says so and blocks creation, and a

  // successfully-empty read is the genuine no-provider state.

  const [catalog, setCatalog] = useState<ConfigCatalog | null>(null);

  const [catalogFailed, setCatalogFailed] = useState(false);

  const [title, setTitle] = useState('');

  const [archived, setArchived] = useState(false);

  const [newUseCaseId, setNewUseCaseId] = useState<UseCaseId>('general');

  const [busy, setBusy] = useState(false);

  const [projectBusy, setProjectBusy] = useState(false);

  const [projectError, setProjectError] = useState<MessageKey | null>(null);

  const [projectStatusKey, setProjectStatusKey] = useState<MessageKey | null>(null);

  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);

  const [refreshToken, setRefreshToken] = useState(0);

  const [includeGlobal, setIncludeGlobal] = useState(false);

  const [memoryContext, setMemoryContext] = useState<MemoryContext | null>(null);

  const [incognito, setIncognito] = useState(false);

  // An incognito model selection lives in this state only: nothing durable

  // is ever written from an ephemeral chat.

  const [incognitoChoice, setIncognitoChoice] = useState<ModelChoice | null>(null);

  // Session-level selection recovered from Pi model_change/thinking entries.

  const [sessionModel, setSessionModel] = useState<{
    readonly provider: string;

    readonly model: string;
  } | null>(null);

  const [sessionThinking, setSessionThinking] = useState<ThinkingConfig | null>(null);

  const [thinkingResetNotice, setThinkingResetNotice] = useState(false);

  const lastResetKeyRef = useRef('');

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

  // Invalidates outstanding session/list work when the project scope changes.

  const scopeEpochRef = useRef(0);

  const lastProjectIdRef = useRef(activeProjectId);

  const draftScopeKey = chatDraftScopeKey({
    workspaceId,

    projectId: activeProjectId,

    sessionId: activeSessionId,
  });

  const draftScopeKeyRef = useRef(draftScopeKey);

  draftScopeKeyRef.current = draftScopeKey;

  const [tray, dispatchTray] = useReducer(attachmentTrayReducer, undefined, () =>
    createAttachmentTrayState(),
  );

  const attachmentRuntimeRef = useRef(new Map<string, AttachmentRuntimeEntry>());

  const [previewUrls, setPreviewUrls] = useState<ReadonlyMap<string, string>>(new Map());

  const freeSpaceRef = useRef<number | null>(null);

  function syncPreviewUrls(): void {
    const next = new Map<string, string>();

    for (const [id, entry] of attachmentRuntimeRef.current) {
      if (entry.previewUrl !== null) {
        next.set(id, entry.previewUrl);
      }
    }

    setPreviewUrls(next);
  }

  function discardAttachmentTray(): void {
    for (const entry of attachmentRuntimeRef.current.values()) {
      revokePreviewUrl(entry.previewUrl);
    }

    attachmentRuntimeRef.current.clear();

    setPreviewUrls(new Map());

    dispatchTray({ type: 'discard' });
  }

  async function cancelDraftAttachmentsFor(sessionId: string | null): Promise<void> {
    if (sessionId === null) {
      return;
    }

    try {
      await attachmentRepository.cancelDraftAttachments({ workspaceId, sessionId });
    } catch {
      // Best-effort cleanup; a later session delete still cascades all rows.
    }
  }

  // Lock/reset unmounts this screen. Abort transport immediately, invalidate

  // every late settlement/recovery and revoke local preview URLs.

  useEffect(
    () => () => {
      abortRef.current?.abort();

      turnRunner.discard();

      identityRef.current = null;

      recoveries.current.clear();

      for (const entry of attachmentRuntimeRef.current.values()) {
        revokePreviewUrl(entry.previewUrl);
      }

      attachmentRuntimeRef.current.clear();
    },

    [turnRunner],
  );

  const streaming = transcript.phase === 'streaming';

  const canWrite = opened !== null && payload !== null && !busy && !streaming;

  // A waiting service-worker update is offered only after streams settle;

  // this marks the active stream (including its awaited finalization) until

  // the transcript leaves the streaming phase or the screen unmounts.

  useEffect(() => {
    if (!streaming) {
      return;
    }

    return trackActiveStream();
  }, [streaming]);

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

  /** Route a composer change to the draft store of the current scope. */

  function writeDraft(text: string, ephemeral: boolean): void {
    if (ephemeral) {
      drafts.writeIncognito(text);
    } else {
      drafts.writeChat(draftScopeKeyRef.current, text);
    }
  }

  // Switching (or deleting) the active project drops open chat state, drops

  // outstanding async results through the scope epoch and restores the new

  // project's own draft. No messages, files, memory or context cross over.

  useEffect(() => {
    if (lastProjectIdRef.current === activeProjectId) {
      return;
    }

    lastProjectIdRef.current = activeProjectId;

    scopeEpochRef.current += 1;

    abortRef.current?.abort();

    turnRunner.discard();

    identityRef.current = null;

    recoveries.current.clear();

    if (!incognito) {
      void cancelDraftAttachmentsFor(activeSessionId);
    }

    discardAttachmentTray();

    setActiveSessionId(null);

    setOpened(null);

    setPayload(null);

    setSessionModel(null);

    setSessionThinking(null);

    setThinkingResetNotice(false);

    setWebSearchGrant(null);

    setWebSearchConsentOpen(false);

    setWebSearchConsentBinding(null);

    setWebSearchNoticeKey(null);

    setWebSearchAuditErrorKey(null);

    setTitle('');

    setArchived(false);

    setMemoryContext(null);

    setRecovery(null);

    setRememberDraft(null);

    setErrorKey(null);

    setProjectError(null);

    setProjectStatusKey(null);

    dispatch({ type: 'reset' });
  }, [activeProjectId, turnRunner]);

  // Every workspace/project/chat scope restores its own unsent draft; a fresh

  // mount finds '' after a lock cleared the shell draft store.

  useEffect(() => {
    dispatch({ type: 'draft', text: drafts.readChat(draftScopeKey) });
  }, [drafts, draftScopeKey]);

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

  const effectiveChoice = useMemo((): ModelChoice | null => {
    if (incognito) {
      return incognitoChoice;
    }

    if (sessionModel === null) {
      return null;
    }

    return sessionThinking === null
      ? { provider: sessionModel.provider, model: sessionModel.model }
      : {
          provider: sessionModel.provider,

          model: sessionModel.model,

          thinking: sessionThinking,
        };
  }, [incognito, incognitoChoice, sessionModel, sessionThinking]);

  const readiness = useMemo(
    () =>
      catalog === null
        ? null
        : resolveChatReadiness({
            workspace: workspace.document,

            catalog,

            projectId: activeProjectId,

            sessionChoice: effectiveChoice,

            sessionThinking: incognito ? null : sessionThinking,

            secrets: credentialProbeFor,
          }),

    // credentialStatusVersion republishes readiness when a Test status changes.

    [
      catalog,

      effectiveChoice,

      sessionThinking,

      workspace.document,

      activeProjectId,

      credentialStatusVersion,

      incognito,
    ],
  );

  const webSearchBinding = useMemo(() => {
    if (readiness === null || readiness.state !== 'ready') {
      return null;
    }

    return `${incognito ? 'incognito' : 'normal'}|${webSearchTargetBinding(readiness.target)}`;
  }, [readiness, incognito]);

  const webSearchAvailability = useMemo(() => {
    if (readiness === null || readiness.state !== 'ready') {
      return null;
    }

    return resolveWebSearchAvailability({
      provider: readiness.target.provider,

      model: readiness.target.model,

      incognito,
    });
  }, [readiness, incognito]);

  const webSearchDisclosure = useMemo(() => {
    if (readiness === null || readiness.state !== 'ready') {
      return null;
    }

    return describeWebSearchDisclosure(readiness.target.provider, readiness.target.model);
  }, [readiness]);

  const webSearchUnavailableNotice: MessageKey | null = incognito
    ? 'webSearch.incognitoDisabled'
    : readiness?.state === 'ready' &&
        webSearchAvailability !== null &&
        !webSearchAvailability.available
      ? 'webSearch.unsupported'
      : null;

  const webSearchControlDisabled =
    streaming ||
    incognito ||
    readiness?.state !== 'ready' ||
    webSearchAvailability?.available !== true;

  const webSearchDisplayedNotice = webSearchUnavailableNotice ?? webSearchNoticeKey;

  // A per-turn grant is single-use and bound to the frozen target: any model,

  // destination, thinking, session or incognito change clears it.

  useEffect(() => {
    if (webSearchGrant !== null && webSearchGrant.binding !== webSearchBinding) {
      setWebSearchGrant(null);

      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey(
        incognito
          ? 'webSearch.incognitoDisabled'
          : readiness?.state === 'ready'
            ? 'webSearch.permissionCleared'
            : null,
      );

      return;
    }

    if (webSearchConsentOpen && webSearchConsentBinding !== webSearchBinding) {
      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey(
        incognito
          ? 'webSearch.incognitoDisabled'
          : readiness?.state === 'ready'
            ? 'webSearch.permissionCleared'
            : null,
      );
    }
  }, [
    incognito,

    readiness?.state,

    webSearchBinding,

    webSearchConsentBinding,

    webSearchConsentOpen,

    webSearchGrant,
  ]);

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

  const selectedProvider = useMemo(() => {
    if (catalog === null || selectedModel === null) {
      return null;
    }

    return catalog.providers.find((provider) => provider.id === selectedModel.provider) ?? null;
  }, [catalog, selectedModel]);

  const selectedCapabilities = useMemo(
    () =>
      selectedModel === null ? null : resolveModelCapabilities(selectedProvider, selectedModel),

    [selectedModel, selectedProvider],
  );

  const effectiveThinking = useMemo((): ThinkingConfig | undefined => {
    if (effectiveChoice?.thinking !== undefined) {
      return effectiveChoice.thinking;
    }

    if (!incognito && sessionThinking !== null) {
      return sessionThinking;
    }

    return workspace.document.thinking;
  }, [effectiveChoice, incognito, sessionThinking, workspace.document.thinking]);

  async function refreshHistoricalAttachmentsFor(
    provider: typeof selectedProvider,

    model: ModelDocument | null,
  ): Promise<void> {
    const epoch = historicalEpochRef.current + 1;

    historicalEpochRef.current = epoch;

    if (payload === null) {
      setHistoricalAttachments([]);

      return;
    }

    const references = payloadAttachmentReferences(payload);

    if (references.length === 0) {
      setHistoricalAttachments([]);

      return;
    }

    const views: HistoricalAttachmentView[] = [];

    if (incognito) {
      for (const item of references) {
        const reference = item.reference;

        const route = model === null ? null : attachmentRouteRejection(reference, provider, model);

        if (incognitoRemovedIdsRef.current.has(reference.attachmentId)) {
          views.push({ reference, state: 'removed', blockedCode: null });
        } else if (route !== null) {
          views.push({ reference, state: 'sent', blockedCode: route });
        } else if (ephemeralBytesRef.current.has(reference.attachmentId)) {
          views.push({ reference, state: 'sent', blockedCode: null });
        } else {
          views.push({ reference, state: 'missing', blockedCode: 'missing-file' });
        }
      }
    } else {
      const manifest =
        opened === null
          ? null
          : await attachmentRepository.getManifest(workspaceId, opened.sessionId).catch(() => null);

      for (const item of references) {
        const reference = item.reference;

        const entry = manifest?.manifest.entries.find(
          (candidate) => candidate.attachmentId === reference.attachmentId,
        );

        const route = model === null ? null : attachmentRouteRejection(reference, provider, model);

        if (entry === undefined) {
          views.push({ reference, state: 'missing', blockedCode: 'missing-file' });

          continue;
        }

        if (entry.state === 'removed') {
          views.push({ reference, state: 'removed', blockedCode: null });

          continue;
        }

        if (route !== null) {
          views.push({ reference, state: entry.state, blockedCode: route });

          continue;
        }

        if (opened === null) {
          views.push({ reference, state: 'missing', blockedCode: 'missing-file' });

          continue;
        }

        const loaded = await readVerifiedAttachment(attachmentRepository, {
          workspaceId,

          sessionId: opened.sessionId,

          reference,
        });

        if (loaded.kind === 'loaded') {
          views.push({ reference, state: loaded.metadata.state, blockedCode: null });
        } else if (loaded.kind === 'removed') {
          views.push({ reference, state: 'removed', blockedCode: null });
        } else {
          views.push({ reference, state: 'missing', blockedCode: loaded.code });
        }
      }
    }

    if (historicalEpochRef.current === epoch) {
      setHistoricalAttachments(views);
    }
  }

  useEffect(() => {
    void refreshHistoricalAttachmentsFor(selectedProvider, selectedModel);
  }, [
    payload,

    opened?.sessionId,

    incognito,

    selectedProvider?.id,

    selectedModel?.id,

    refreshToken,
  ]);

  useEffect(() => {
    if (selectedModel === null) {
      return;
    }

    const updates: Array<{ attachmentId: string; code: AttachmentRejectionCode | null }> = [];

    for (const entry of tray.entries) {
      if (entry.format === null) {
        continue;
      }

      if (
        entry.state !== 'ready' &&
        !(
          entry.state === 'rejected' &&
          (entry.rejectionCode === 'model-unsupported' ||
            entry.rejectionCode === 'protocol-unsupported' ||
            entry.rejectionCode === 'context-budget-exceeded' ||
            entry.rejectionCode === 'encoded-request-too-large')
        )
      ) {
        continue;
      }

      const runtime = attachmentRuntimeRef.current.get(entry.attachmentId);

      if (runtime === undefined) {
        continue;
      }

      const reference = portableAttachmentReferenceFromDescriptor(runtime.descriptor);

      const code = attachmentRouteRejection(reference, selectedProvider, selectedModel);

      updates.push({ attachmentId: entry.attachmentId, code });
    }

    if (updates.length > 0) {
      dispatchTray({ type: 'recheck', updates });
    }
  }, [selectedModel, selectedProvider, tray.entries]);

  /**

   * Persist a picker/thinking choice.

   *

   * An incognito selection writes NOTHING. A real session appends applicable

   * Pi model_change/thinking_level_change entries with optimistic revision,

   * and the workspace default is patched through the one narrow re-read

   * operation so no stale overwrite can happen. Restart restores the exact

   * session-level choices from the payload.

   */

  async function persistModelChoice(choice: ModelChoice): Promise<void> {
    if (incognito) {
      setIncognitoChoice(choice);

      return;
    }

    // Any explicit selection invalidates an in-flight session load so a stale

    // read can never paint the previous model/thinking back over this choice.

    scopeEpochRef.current += 1;

    setSessionModel({ provider: choice.provider, model: choice.model });

    if (choice.thinking !== undefined) {
      setSessionThinking(choice.thinking);
    }

    const now = new Date().toISOString();

    try {
      if (opened !== null && payload !== null) {
        const nextPayload = appendModelChoiceChanges(payload, {
          provider: choice.provider,

          model: choice.model,

          ...(choice.thinking === undefined ? {} : { thinking: choice.thinking }),

          now,
        });

        const encoded = encodeSessionPayload(nextPayload);

        if (!encoded.ok) {
          throw new Error('session model choice could not be encoded');
        }

        const saved = await repository.appendMessage({
          workspaceId,

          sessionId: opened.sessionId,

          expectedRevision: opened.revision,

          now,

          payload: encoded.value,

          ...(sessionDestination === null ? {} : { destination: sessionDestination }),
        });

        setOpened(saved);

        setPayload(nextPayload);
      }

      await onPatchWorkspace(modelChoicePatch(choice));
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    }
  }

  function handleSelectModel(model: ModelDocument): void {
    const provider = catalog?.providers.find((item) => item.id === model.provider) ?? null;

    const capabilities = resolveModelCapabilities(provider, model);

    const current = effectiveThinking;

    let nextThinking: ThinkingConfig = { enabled: false };

    let reset = false;

    if (current !== undefined) {
      const resolution = resolveCapabilityThinking(capabilities, current);

      const encodable =
        resolution.mode === 'provider-default'
          ? true
          : capabilityThinkingEncodable(
              capabilities.protocol,

              resolution,

              capabilities.requestBudget.maxOutputTokens,
            );

      if (resolution.invalid || !encodable) {
        reset = true;
      } else {
        nextThinking = current;
      }
    }

    setThinkingResetNotice(reset);

    void persistModelChoice({ provider: model.provider, model: model.id, thinking: nextThinking });
  }

  // An invalid saved thinking selection (for example after switching to a

  // model without that native level) is visibly reset to Provider default

  // once, never silently guessed or left shown as active.

  useEffect(() => {
    if (
      selectedModel === null ||
      selectedCapabilities === null ||
      effectiveThinking === undefined
    ) {
      return;
    }

    const resolution = resolveCapabilityThinking(selectedCapabilities, effectiveThinking);

    const encodable =
      resolution.mode === 'provider-default'
        ? true
        : capabilityThinkingEncodable(
            selectedCapabilities.protocol,

            resolution,

            selectedCapabilities.requestBudget.maxOutputTokens,
          );

    if (!resolution.invalid && encodable) {
      return;
    }

    const key = `${selectedModel.provider}/${selectedModel.id}/${JSON.stringify(effectiveThinking)}`;

    if (lastResetKeyRef.current === key) {
      return;
    }

    lastResetKeyRef.current = key;

    setThinkingResetNotice(true);

    void persistModelChoice({
      provider: selectedModel.provider,

      model: selectedModel.id,

      thinking: { enabled: false },
    });
  }, [effectiveThinking, selectedCapabilities, selectedModel]);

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
    if (overlayOpen) {
      return;
    }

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
  }, [catalogRepository, overlayOpen]);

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

    const previousSessionId = activeSessionId;

    if (previousSessionId !== null && previousSessionId !== sessionId && !incognito) {
      await cancelDraftAttachmentsFor(previousSessionId);
    }

    discardAttachmentTray();

    turnRunner.discard();

    identityRef.current = null;

    scopeEpochRef.current += 1;

    const epoch = scopeEpochRef.current;

    const projectAtStart = activeProjectId;

    const stored = await repository.getSession(workspaceId, sessionId);

    const decoded = decodeSessionPayload(stored.payload);

    if (!decoded.ok) {
      throw new Error('stored session payload is not a valid Pi document');
    }

    const index = await repository.listSessions(workspaceId);

    // A project switch (or a newer session selection) while this read was in

    // flight invalidates it: a stale result never paints into the new scope.

    if (epoch !== scopeEpochRef.current) {
      return;
    }

    const entry = index.find((item) => item.id === sessionId);

    if (entry !== undefined && entry.projectId !== projectAtStart) {
      return;
    }

    const restored = sessionModelSelection(decoded.value);

    setOpened(stored);

    setPayload(decoded.value);

    setSessionModel(restored.model);

    setSessionThinking(restored.thinking);

    setThinkingResetNotice(false);

    lastResetKeyRef.current = '';

    setSessionDestination(entry?.lastDestination ?? null);

    setActiveSessionId(sessionId);

    setTitle(entry?.title ?? '');

    setArchived(entry?.archived ?? false);

    setMemoryContext(null);

    setRecovery(recoveries.current.get(sessionId) ?? null);
  }

  /**

   * Apply one pure project operation against a fresh re-read and persist it

   * atomically at the workspace revision. A real conflict resyncs and is

   * surfaced through the mapped error; the pure refusal is mapped through the

   * shared project error keys.

   */

  async function applyProjectMutation<T extends { readonly document: WorkspaceDocument }>(
    operation: (fresh: WorkspaceDocument) => ProjectOperationResult<T>,

    options: {
      readonly successKey?: MessageKey;

      readonly deleteSessionIds?: (result: T) => readonly string[];

      readonly after?: (result: T) => void;
    } = {},
  ): Promise<void> {
    if (streaming) {
      return;
    }

    setProjectBusy(true);

    setProjectError(null);

    setProjectStatusKey(null);

    try {
      const fresh = await workspaceRepository.get(workspaceId);

      const result = operation(fresh.document);

      if (!result.ok) {
        setProjectError(projectErrorKey(result.error.code));

        return;
      }

      const deletedIds = options.deleteSessionIds?.(result) ?? [];

      if (deletedIds.length > 0) {
        await workspaceRepository.updateWithSessionDeletions(
          result.document,

          fresh.revision,

          deletedIds,
        );
      } else {
        await workspaceRepository.update(result.document, fresh.revision);
      }

      await Promise.resolve(onWorkspaceChanged());

      setRefreshToken((value) => value + 1);

      if (options.successKey !== undefined) {
        setProjectStatusKey(options.successKey);
      }

      options.after?.(result);
    } catch (error) {
      await Promise.resolve(onWorkspaceChanged()).catch(() => undefined);

      setProjectError(errorMessageKey(error));
    } finally {
      setProjectBusy(false);
    }
  }

  function handleCreateProject(name: string): void {
    void applyProjectMutation(
      (fresh) => createProject(fresh, { projectId: newId(), name, select: true }),

      { successKey: 'project.created' },
    );
  }

  function handleRenameProject(projectId: string, name: string): void {
    void applyProjectMutation((fresh) => renameProject(fresh, projectId, name), {
      successKey: 'project.saved',
    });
  }

  function handleSelectProject(projectId: string): void {
    setProjectError(null);

    setProjectStatusKey(null);

    void applyProjectMutation((fresh) => selectProject(fresh, projectId));
  }

  function handleSetProjectArchived(projectId: string, archived: boolean): void {
    void applyProjectMutation((fresh) => setProjectArchived(fresh, projectId, archived), {
      successKey: 'project.saved',
    });
  }

  function handleDeleteProject(projectId: string, sessions?: DeleteProjectSessionsChoice): void {
    void applyProjectMutation(
      (fresh) => deleteProject(fresh, { projectId, ...(sessions ? { sessions } : {}) }),

      {
        successKey: 'project.deleted',

        deleteSessionIds: (result) => result.deletedSessionIds,

        after: () => {
          // Deleting the ACTIVE project may have removed the open chat; drop

          // open state so no deleted chat can be painted or edited.

          if (projectId !== activeProjectId) {
            return;
          }

          scopeEpochRef.current += 1;

          setActiveSessionId(null);

          setOpened(null);

          setPayload(null);

          setTitle('');

          setArchived(false);

          setRecovery(null);

          dispatch({ type: 'reset' });
        },
      },
    );
  }

  function handleMoveSession(destinationProjectId: string): void {
    if (opened === null) {
      return;
    }

    const sessionId = opened.sessionId;

    void applyProjectMutation((fresh) => moveSession(fresh, { sessionId, destinationProjectId }), {
      successKey: 'project.moveSessionSaved',

      after: () => {
        scopeEpochRef.current += 1;

        turnRunner.discard();

        identityRef.current = null;

        recoveries.current.delete(sessionId);

        setActiveSessionId(null);

        setOpened(null);

        setPayload(null);

        setTitle('');

        setArchived(false);

        setRecovery(null);

        dispatch({ type: 'reset' });
      },
    });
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

          projectId: activeProjectId,

          secrets: credentialProbeFor,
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

          projectId: activeProjectId,

          useCaseId: newUseCaseId,

          sessionId,

          createdAt: now,

          memory,
        });

        const encoded = encodeSessionPayload(chat.payload);

        if (!encoded.ok) {
          throw new Error('new chat payload could not be encoded');
        }

        await repository.createSession({
          workspaceId,

          sessionId,

          payload: encoded.value,

          now,

          projectId: activeProjectId,
        });

        bumpRefresh();

        await loadSession(sessionId);

        setMemoryContext(memory);
      } finally {
        creatingRef.current = false;
      }
    });
  }

  function clearAttachmentTrayAfterSend(): void {
    for (const entry of attachmentRuntimeRef.current.values()) {
      revokePreviewUrl(entry.previewUrl);
    }

    attachmentRuntimeRef.current.clear();

    setPreviewUrls(new Map());

    dispatchTray({ type: 'discard' });
  }

  async function commitAttachmentsForSend(
    sessionId: string,

    snapshots: readonly SendAttachmentSnapshot[],

    ephemeral: boolean,

    now: string,
  ): Promise<void> {
    if (snapshots.length === 0) {
      return;
    }

    if (ephemeral) {
      for (const snapshot of snapshots) {
        ephemeralBytesRef.current.set(snapshot.attachmentId, snapshot.bytes);
      }

      const ids = snapshots.map((snapshot) => snapshot.attachmentId);

      dispatchTray({ type: 'mark-sent', attachmentIds: ids });

      dispatchTray({ type: 'retain', attachmentIds: ids });

      clearAttachmentTrayAfterSend();

      return;
    }

    const existingManifest = await attachmentRepository.getManifest(workspaceId, sessionId);

    let manifestRevision = existingManifest?.revision ?? null;

    const prepared: Array<{ readonly attachmentId: string; readonly expectedRevision: number }> =
      [];

    for (const snapshot of snapshots) {
      let revision = snapshot.persistedRevision;

      if (revision === null) {
        const metadata = attachmentMetadataFromDescriptor({
          descriptor: snapshot.descriptor,

          state: 'ready',

          createdAt: now,

          hasThumbnail: false,
        });

        const written = await attachmentRepository.putAttachment({
          workspaceId,

          sessionId,

          metadata,

          original: snapshot.bytes,

          expectedManifestRevision: manifestRevision,
        });

        revision = written.attachment.revision;

        manifestRevision = written.manifest.revision;
      }

      prepared.push({ attachmentId: snapshot.attachmentId, expectedRevision: revision });
    }

    await attachmentRepository.commitSentAttachments({
      workspaceId,

      sessionId,

      attachments: prepared,

      sentAt: now,
    });

    // Draft rows that were excluded/rejected/removed are cleaned up while

    // retained history for this explicit Send stays untouched.

    await attachmentRepository.cancelDraftAttachments({ workspaceId, sessionId });

    const ids = snapshots.map((snapshot) => snapshot.attachmentId);

    dispatchTray({ type: 'mark-sent', attachmentIds: ids });

    dispatchTray({ type: 'retain', attachmentIds: ids });

    clearAttachmentTrayAfterSend();
  }

  function draftSnapshotsForSend():
    | { readonly ok: true; readonly snapshots: readonly SendAttachmentSnapshot[] }
    | { readonly ok: false; readonly code: AttachmentRejectionCode } {
    const included = trayIncludedAttachments(tray);

    const snapshots: SendAttachmentSnapshot[] = [];

    for (const entry of included) {
      const runtime = attachmentRuntimeRef.current.get(entry.attachmentId);

      if (runtime === undefined) {
        return { ok: false, code: 'read-failed' };
      }

      snapshots.push({
        attachmentId: entry.attachmentId,

        descriptor: runtime.descriptor,

        bytes: runtime.bytes,

        persistedRevision: runtime.persistedRevision,
      });
    }

    return { ok: true, snapshots };
  }

  function textBytesForBudget(document: SessionPayload | null, draft: string): number {
    let bytes = new TextEncoder().encode(draft).length;

    if (document !== null) {
      const systemPrompt = payloadSystemPrompt(document);

      if (systemPrompt !== undefined) {
        bytes += new TextEncoder().encode(systemPrompt).length;
      }

      for (const message of transcriptMessages(document)) {
        bytes += new TextEncoder().encode(message.text).length;
      }
    }

    return bytes;
  }

  async function refreshHistoricalAndTray(): Promise<void> {
    await refreshHistoricalAttachmentsFor(selectedProvider, selectedModel);
  }

  async function handleRemoveHistoricalAttachment(
    reference: PortableAttachmentReference,
  ): Promise<void> {
    if (incognito) {
      incognitoRemovedIdsRef.current.add(reference.attachmentId);

      ephemeralBytesRef.current.delete(reference.attachmentId);

      await refreshHistoricalAndTray();

      return;
    }

    if (opened === null) {
      return;
    }

    try {
      const stored = await attachmentRepository.getAttachment(
        workspaceId,

        opened.sessionId,

        reference.attachmentId,
      );

      if (
        stored.metadata.state === 'sent' ||
        stored.metadata.state === 'retained' ||
        stored.metadata.state === 'ready'
      ) {
        await attachmentRepository.transitionAttachment({
          workspaceId,

          sessionId: opened.sessionId,

          attachmentId: reference.attachmentId,

          expectedRevision: stored.revision,

          nextState: 'removed',
        });
      }

      await refreshHistoricalAndTray();
    } catch (error) {
      setErrorKey(errorMessageKey(error));
    }
  }

  async function handleAttachmentFiles(files: readonly File[]): Promise<void> {
    if (files.length === 0 || busy || streaming) {
      return;
    }

    setBusy(true);

    setErrorKey(null);

    const ids = files.map(() => newId());

    const safeNames = files.map((file) => sanitizeAttachmentFilename(file.name) || 'file');

    const targetSessionId = !incognito && opened !== null ? opened.sessionId : null;

    try {
      dispatchTray({
        type: 'select',

        items: files.map((file, index) => ({
          attachmentId: ids[index]!,

          filename: safeNames[index]!,

          declaredMimeType: file.type,

          sizeHint: file.size,
        })),
      });

      dispatchTray({ type: 'mark-validating', attachmentIds: ids });

      const epoch = tray.epoch + 1;

      const bytesById = new Map<string, Uint8Array>();

      const fileById = new Map<string, File>();

      files.forEach((file, index) => {
        const id = ids[index];

        if (id !== undefined) fileById.set(id, file);
      });

      const port = createWebFilePickerPort(files, ids, bytesById);

      const existing = trayIncludedAttachments(tray).flatMap((entry) => {
        const runtime = attachmentRuntimeRef.current.get(entry.attachmentId);

        if (runtime === undefined) {
          return [];
        }

        return [
          {
            attachmentId: entry.attachmentId,

            filename: runtime.descriptor.filename,

            format: runtime.descriptor.format,

            byteLength: runtime.descriptor.byteLength,

            ...(runtime.descriptor.dimensions === undefined
              ? {}
              : { dimensions: runtime.descriptor.dimensions }),
          },
        ];
      });

      const freeBytes = await readBrowserFreeBytes();

      freeSpaceRef.current = freeBytes;

      let cursor = 0;

      const outcome = await pickAndValidateAttachments({
        port,

        existing,

        createAttachmentId: () => ids[cursor++] ?? newId(),

        platform: 'web',

        freeBytes,

        ...(selectedModel === null
          ? {}
          : {
              modelInput: availableAttachmentKinds(selectedProvider, selectedModel),

              contextWindow: selectedModel.contextWindow,

              maxOutputTokens: selectedModel.maxOutputTokens,
            }),

        textBytes: new TextEncoder().encode(transcript.draft).length,
      });

      if (outcome.canceled) {
        for (const id of ids) {
          dispatchTray({ type: 'remove', attachmentId: id });
        }

        return;
      }

      const rejected = [...outcome.rejected];

      const accepted: ValidatedAttachmentDescriptor[] = [];

      let manifestRevision: number | null = null;

      if (targetSessionId !== null) {
        manifestRevision =
          (await attachmentRepository.getManifest(workspaceId, targetSessionId))?.revision ?? null;
      }

      for (const descriptor of outcome.accepted) {
        const bytes = bytesById.get(descriptor.attachmentId);

        if (bytes === undefined) {
          rejected.push({
            attachmentId: descriptor.attachmentId,

            filename: descriptor.filename,

            code: 'read-failed',
          });

          continue;
        }

        const previewUrl = createPassivePreviewUrl(descriptor, bytes);

        let persistedRevision: number | null = null;

        if (targetSessionId !== null) {
          try {
            const metadata = attachmentMetadataFromDescriptor({
              descriptor,

              state: 'ready',

              createdAt: new Date().toISOString(),

              hasThumbnail: false,
            });

            const written = await attachmentRepository.putAttachment({
              workspaceId,

              sessionId: targetSessionId,

              metadata,

              original: bytes,

              expectedManifestRevision: manifestRevision,
            });

            persistedRevision = written.attachment.revision;

            manifestRevision = written.manifest.revision;
          } catch {
            revokePreviewUrl(previewUrl);

            setErrorKey('error.generic');

            rejected.push({
              attachmentId: descriptor.attachmentId,

              filename: descriptor.filename,

              code: 'read-failed',
            });

            continue;
          }
        }

        attachmentRuntimeRef.current.set(descriptor.attachmentId, {
          descriptor,

          bytes,

          persistedRevision,

          previewUrl,
        });

        accepted.push(descriptor);
      }

      const finalRejected = rejected.map((rejection) => {
        if (attachmentRuntimeRef.current.has(rejection.attachmentId)) {
          return rejection;
        }

        const bytes = bytesById.get(rejection.attachmentId);

        const file = fileById.get(rejection.attachmentId);

        if (bytes === undefined || file === undefined) {
          return rejection;
        }

        const validated = validateAttachmentCandidate({
          attachmentId: rejection.attachmentId,

          filename: file.name,

          declaredMimeType: file.type,

          bytes,
        });

        if (!validated.ok) {
          return rejection;
        }

        const descriptor = validated.value;

        const previewUrl = createPassivePreviewUrl(descriptor, bytes);

        attachmentRuntimeRef.current.set(descriptor.attachmentId, {
          descriptor,

          bytes,

          persistedRevision: null,

          previewUrl,
        });

        return {
          ...rejection,

          format: descriptor.format,

          mimeType: descriptor.mimeType,

          byteLength: descriptor.byteLength,

          metadataRemoval: descriptor.metadataRemoval,

          previewKind: descriptor.format === 'jpeg' ? ('image' as const) : ('file' as const),
        };
      });

      syncPreviewUrls();

      dispatchTray({ type: 'validation-result', epoch, accepted, rejected: finalRejected });
    } catch (error) {
      setErrorKey(errorMessageKey(error));

      for (const id of ids) {
        dispatchTray({ type: 'remove', attachmentId: id });
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleRemoveAttachment(attachmentId: string): Promise<void> {
    const entry = tray.entries.find((candidate) => candidate.attachmentId === attachmentId);

    const runtime = attachmentRuntimeRef.current.get(attachmentId);

    if (entry === undefined) {
      return;
    }

    if (
      entry.state === 'ready' &&
      runtime?.persistedRevision !== null &&
      runtime !== undefined &&
      !incognito &&
      opened !== null
    ) {
      try {
        await attachmentRepository.cancelDraftAttachment({
          workspaceId,

          sessionId: opened.sessionId,

          attachmentId,

          expectedRevision: runtime.persistedRevision,
        });
      } catch (error) {
        setErrorKey(errorMessageKey(error));

        return;
      }
    }

    if (runtime !== undefined) {
      revokePreviewUrl(runtime.previewUrl);

      attachmentRuntimeRef.current.delete(attachmentId);

      syncPreviewUrls();
    }

    dispatchTray({ type: 'remove', attachmentId });
  }

  function handleToggleAttachmentIncluded(attachmentId: string, included: boolean): void {
    dispatchTray({ type: 'set-included', attachmentId, included });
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

    /** `null` only for a blank-draft first Send (the session is created then). */

    readonly document: SessionPayload | null;

    /** `null` for a Retry: the user entry is already persisted. */

    readonly userText: string | null;

    readonly isIncognito: boolean;

    /** Blank-draft first Send: create the snapshot and first turn in one create. */

    readonly createFirst?: boolean;

    readonly accumulator?: TurnAccumulator;

    readonly destinationKey: string | null;

    readonly attachments?: readonly SendAttachmentSnapshot[];

    readonly attachmentReferences?: readonly PortableAttachmentReference[];

    readonly attachmentResolutions?: ReadonlyMap<string, TransportAttachmentResolution>;

    readonly searchPermission?: WebSearchTurnPermission | null;
  }): Promise<void> {
    const sendAttachments = options.attachments ?? [];

    const searchPermission =
      options.isIncognito === true ? null : (options.searchPermission ?? null);

    let searchSawStart = false;

    let searchToolCalls = 0;

    let searchSources = 0;

    let searchUnavailable = false;

    let searchNoSources = false;

    const attachmentReferences = options.attachmentReferences ?? [];

    const attachmentResolutions = options.attachmentResolutions ?? new Map();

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
          if (options.createFirst === true) {
            if (options.userText === null) {
              throw new Error('first send needs a user message');
            }

            // Validate target/consent/limits/credential on fresh inputs BEFORE

            // any durable write or provider request. A failed read leaves the

            // draft intact with zero provider calls.

            const fresh = await readFreshDraftSources();

            if (fresh === null) {
              throw new Error('chat sources could not be read');
            }

            const decision = resolveChatReadiness({
              workspace: fresh.document,

              catalog: fresh.catalog,

              projectId: activeProjectId,

              secrets: credentialProbeFor,
            });

            if (decision.state !== 'ready') {
              throw new Error('chat is not ready to send');
            }

            const memory = await collectMemoryContext();

            const chat = createChatSession({
              workspace: fresh.document,

              catalog: fresh.catalog,

              projectId: activeProjectId,

              useCaseId: newUseCaseId,

              sessionId: options.identity.sessionId,

              createdAt: now,

              memory,
            });

            // Pin the effective model/thinking choice into the new session so

            // reopening it after a workspace/project model change restores

            // this chat's own selection instead of inheriting the new default.

            const selected = appendModelChoiceChanges(chat.payload, {
              provider: options.target.provider.id,

              model: options.target.model.id,

              thinking: options.target.thinking,

              now,
            });

            const next = appendMessage(selected, {
              role: 'user',

              text: options.userText,

              now,

              ...(attachmentReferences.length > 0 ? { attachments: attachmentReferences } : {}),
            });

            const encoded = encodeSessionPayload(next);

            if (!encoded.ok) {
              throw new Error('chat payload could not be encoded');
            }

            // ONE session creation stores the prompt snapshot and the first

            // authored turn together, updating the encrypted index atomically.

            const stored = await repository.createSession({
              workspaceId,

              sessionId: options.identity.sessionId,

              payload: encoded.value,

              now,

              projectId: activeProjectId,

              ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
            });

            if (isCurrent()) {
              setSessionDestination(options.destinationKey);
            }

            userSaved = stored;

            const decoded = decodeSessionPayload(stored.payload);

            if (!decoded.ok) {
              throw new Error('stored session payload is not a valid Pi document');
            }

            if (sendAttachments.length > 0) {
              try {
                await commitAttachmentsForSend(
                  options.identity.sessionId,

                  sendAttachments,

                  false,

                  now,
                );
              } catch (error) {
                await repository

                  .deleteSession({
                    workspaceId,

                    sessionId: options.identity.sessionId,

                    expectedRevision: stored.revision,
                  })

                  .catch(() => undefined);

                throw error;
              }
            }

            const index = await repository.listSessions(workspaceId);

            const entry = index.find((item) => item.id === options.identity.sessionId);

            if (isCurrent()) {
              setOpened(stored);

              setPayload(decoded.value);

              setActiveSessionId(options.identity.sessionId);

              setTitle(entry?.title ?? '');

              setArchived(entry?.archived ?? false);

              setMemoryContext(memory);
            }

            bumpRefresh();

            return decoded.value;
          }

          const document = options.document;

          if (document === null) {
            throw new Error('chat document is missing');
          }

          if (options.userText === null) {
            // Retry: the user entry was persisted by the original Send.

            return document;
          }

          const next = appendMessage(document, {
            role: 'user',

            text: options.userText,

            now,

            ...(attachmentReferences.length > 0 ? { attachments: attachmentReferences } : {}),
          });

          if (options.isIncognito) {
            // Accepted in memory: no durable write for an ephemeral chat.

            if (sendAttachments.length > 0) {
              await commitAttachmentsForSend(options.base.sessionId, sendAttachments, true, now);
            }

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

            ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
          });

          if (isCurrent()) {
            setSessionDestination(options.destinationKey);
          }

          userSaved = stored;

          const decoded = decodeSessionPayload(stored.payload);

          if (!decoded.ok) {
            throw new Error('stored session payload is not a valid Pi document');
          }

          if (isCurrent()) {
            setOpened(stored);

            setPayload(decoded.value);
          }

          if (sendAttachments.length > 0) {
            await commitAttachmentsForSend(options.base.sessionId, sendAttachments, false, now);
          }

          return decoded.value;
        },

        stream: async (frozen, document, onEvent): Promise<void> => {
          const systemPrompt = payloadSystemPrompt(document);

          const built = buildTransportMessages(document, attachmentResolutions);

          if (!built.ok) {
            onEvent({ type: 'error', error: createTransportError('InvalidRequest') });

            return;
          }

          await transport.streamChat({
            provider: frozen.target.provider,

            model: frozen.target.model,

            messages: built.messages,

            ...(systemPrompt === undefined ? {} : { systemPrompt }),

            thinking: frozen.target.thinking,

            maxOutputTokens: frozen.target.model.maxOutputTokens,

            signal: controller.signal,

            correlationId: searchPermission === null ? newId() : searchPermission.turnRef,

            secretSource: secrets,

            ...(searchPermission === null
              ? {}
              : {
                  webSearch: {
                    permission: searchPermission,

                    nowMs: Date.now(),

                    queryChars: options.heldDraft.length,

                    incognito: options.isIncognito,
                  },
                }),

            onEvent: (event) => {
              // Late-event isolation: the runner only accepts events for the

              // turn that is still current, so a discarded chat's stragglers

              // never render into the chat open now.

              if (onEvent(event)) {
                if (event.type === 'start') {
                  searchSawStart = true;
                } else if (event.type === 'search-call') {
                  searchToolCalls = Math.min(5, searchToolCalls + 1);
                } else if (event.type === 'source-annotation') {
                  searchSources = Math.min(64, searchSources + 1);
                } else if (event.type === 'search-status') {
                  if (event.status === 'unavailable') searchUnavailable = true;
                  else if (event.status === 'no-sources') searchNoSources = true;
                }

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

            ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
          });

          if (isCurrent()) {
            setSessionDestination(options.destinationKey);
          }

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

      if (searchPermission !== null && searchSawStart && !options.isIncognito) {
        const outcome = resolveWebSearchAuditOutcome({
          outcome:
            settlement.result.stopReason === 'aborted'
              ? 'stopped'
              : settlement.result.stopReason === 'error' || settlement.result.error !== null
                ? 'error'
                : 'completed',

          toolCalls: searchToolCalls,

          sources: searchSources,

          unavailable: searchUnavailable,

          noSources: searchNoSources,
        });

        const counts = { toolCalls: searchToolCalls, sources: searchSources };

        const audit = buildWebSearchAuditEvent({
          sessionRef: options.base.sessionId,

          turnRef: searchPermission.turnRef,

          providerId: options.target.provider.id,

          timestamp: new Date().toISOString(),

          outcome,

          counts,

          costBucket: webSearchCostBucketFor(counts.toolCalls) ?? 'none',
        });

        if (audit === null) {
          if (isCurrent()) {
            setWebSearchAuditErrorKey('webSearch.auditFailed');
          }
        } else {
          try {
            await searchAuditRepository.appendSearchAudit({
              workspaceId,

              sessionId: options.base.sessionId,

              event: audit,
            });

            if (isCurrent()) {
              setWebSearchAuditErrorKey(null);
            }
          } catch {
            // The reply is already saved; surface the failed audit honestly

            // instead of retrying the provider or hiding the reply.

            if (isCurrent()) {
              setWebSearchAuditErrorKey('webSearch.auditFailed');
            }
          }
        }
      }
    }).finally(() => {
      abortRef.current = null;
    });
  }

  function startSend(
    chosen: ChatTarget,

    heldDraft: string,

    destinationKey: string | null,

    attachments: readonly SendAttachmentSnapshot[],

    attachmentReferences: readonly PortableAttachmentReference[] = [],

    attachmentResolutions: ReadonlyMap<string, TransportAttachmentResolution> = new Map(),

    searchPermission: WebSearchTurnPermission | null = null,
  ): void {
    const ephemeral = incognito;

    setWebSearchAuditErrorKey(null);

    if (opened === null || payload === null) {
      if (ephemeral) {
        return;
      }

      // Blank draft: no empty session exists yet. The first Send creates the

      // snapshot and first authored turn in ONE session creation before any

      // streaming. A failed persistence restores the held draft.

      const sessionId = newId();

      const identity: TurnIdentity = { sessionId, turnId: newId() };

      dispatch({ type: 'draft', text: '' });

      writeDraft('', false);

      void beginTurn({
        identity,

        target: chosen,

        heldDraft,

        base: { workspaceId, sessionId, payload: '', revision: 0 },

        document: null,

        userText: heldDraft,

        isIncognito: false,

        createFirst: true,

        destinationKey,

        attachments,

        attachmentReferences,

        attachmentResolutions,

        ...(searchPermission === null ? {} : { searchPermission }),
      });

      return;
    }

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

      destinationKey,

      attachments,

      attachmentReferences,

      attachmentResolutions,

      ...(searchPermission === null ? {} : { searchPermission }),
    });
  }

  function destinationKeyFor(target: ChatTarget): string | null {
    const location = providerLocationKey(target.provider);

    return location.ok ? location.value : null;
  }

  function handleToggleWebSearch(): void {
    if (
      readiness === null ||
      readiness.state !== 'ready' ||
      incognito ||
      streaming ||
      webSearchAvailability === null ||
      !webSearchAvailability.available
    ) {
      return;
    }

    if (webSearchGrant !== null) {
      setWebSearchGrant(null);

      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey(null);

      return;
    }

    if (webSearchConsentOpen) {
      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      return;
    }

    setWebSearchNoticeKey(null);

    setWebSearchConsentBinding(webSearchBinding);

    setWebSearchConsentOpen(true);
  }

  function confirmWebSearchConsent(): void {
    if (readiness === null || readiness.state !== 'ready' || incognito) {
      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      return;
    }

    const availability = resolveWebSearchAvailability({
      provider: readiness.target.provider,

      model: readiness.target.model,

      incognito: false,
    });

    if (!availability.available) {
      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey(
        availability.reason === 'incognito-disabled'
          ? 'webSearch.incognitoDisabled'
          : 'webSearch.unsupported',
      );

      return;
    }

    const permission = grantWebSearchTurnPermission({
      turnRef: newId(),

      provider: readiness.target.provider,

      model: readiness.target.model,

      // Short-lived caller-supplied expiry; core remains clock-free.

      expiresAtMs: Date.now() + 10 * 60_000,
    });

    setWebSearchGrant({
      permission,

      binding: webSearchBinding ?? '',

      destinationKey: destinationKeyFor(readiness.target),
    });

    setWebSearchConsentOpen(false);

    setWebSearchConsentBinding(null);

    setWebSearchNoticeKey('webSearch.enabledForTurn');
  }

  function cancelWebSearchConsent(): void {
    setWebSearchConsentOpen(false);

    setWebSearchConsentBinding(null);

    setWebSearchNoticeKey(null);
  }

  /** Consume the single-use grant for exactly one Send, clearing on any denial. */

  function consumeWebSearchForSend(
    target: ChatTarget,

    draft: string,
  ): WebSearchTurnPermission | null {
    const grant = webSearchGrant;

    if (grant === null) {
      return null;
    }

    setWebSearchGrant(null);

    setWebSearchConsentOpen(false);

    setWebSearchConsentBinding(null);

    if (incognito) {
      setWebSearchNoticeKey('webSearch.incognitoDisabled');

      return null;
    }

    const currentBinding = `${webSearchTargetBinding(target)}`;

    const availability = resolveWebSearchAvailability({
      provider: target.provider,

      model: target.model,

      incognito: false,
    });

    if (!availability.available) {
      setWebSearchNoticeKey('webSearch.unsupported');

      return null;
    }

    if (grant.binding !== `${incognito ? 'incognito' : 'normal'}|${currentBinding}`) {
      setWebSearchNoticeKey('webSearch.permissionCleared');

      return null;
    }

    const resolution = resolveWebSearchTurn({
      provider: target.provider,

      model: target.model,

      turnRef: grant.permission.turnRef,

      permission: grant.permission,

      nowMs: Date.now(),

      queryChars: draft.length,
    });

    if (!resolution.allowed) {
      setWebSearchNoticeKey(
        resolution.reason === 'consent-expired'
          ? 'webSearch.permissionExpired'
          : resolution.reason === 'query-too-long'
            ? 'webSearch.queryTooLong'
            : 'webSearch.permissionCleared',
      );

      return null;
    }

    setWebSearchNoticeKey(null);

    return grant.permission;
  }

  function clearWebSearchForDestinationChange(): void {
    if (webSearchGrant !== null || webSearchConsentOpen) {
      setWebSearchGrant(null);

      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey('webSearch.permissionCleared');
    }
  }

  function requiresDestinationConfirmation(
    target: ChatTarget,

    extraFileCount = 0,

    useTray = true,
  ): {
    readonly destinationKey: string;

    readonly fromLabel: string | null;

    readonly toLabel: string | null;

    readonly historyCount: number;

    readonly memoryIncluded: boolean;

    readonly fileCount: number;
  } | null {
    if (incognito || opened === null || payload === null) {
      return null;
    }

    const destinationKey = destinationKeyFor(target);

    if (destinationKey === null) {
      return null;
    }

    const historyCount = transcript.messages.length;

    const memoryIncluded =
      (memoryContext !== null && memoryContext.included > 0) || payloadHasMemory(payload);

    const fileCount = (useTray ? trayIncludedAttachments(tray).length : 0) + extraFileCount;

    const change = resolveDestinationChange({
      previousLocationKey: sessionDestination,

      nextProvider: target.provider,

      context: { history: historyCount > 0, files: fileCount > 0, memory: memoryIncluded },
    });

    if (!change.required) {
      return null;
    }

    return {
      destinationKey,

      fromLabel: change.previousLabel ?? change.previous,

      toLabel: change.nextLabel ?? change.next,

      historyCount,

      memoryIncluded,

      fileCount,
    };
  }

  async function prepareAttachmentPlan(
    target: ChatTarget,

    draft: string,

    document: SessionPayload | null,

    snapshots: readonly SendAttachmentSnapshot[],
  ): Promise<Awaited<ReturnType<typeof prepareAttachmentSend>> | null> {
    const result = await prepareAttachmentSend({
      workspaceId,

      sessionId: !incognito && opened !== null ? opened.sessionId : null,

      payload: document,

      draft: snapshots.map((snapshot) => ({
        descriptor: snapshot.descriptor,

        bytes: snapshot.bytes,

        persistedRevision: snapshot.persistedRevision,
      })),

      incognito,

      ephemeralBytesById: ephemeralBytesRef.current,

      skippedHistoricalIds: incognitoRemovedIdsRef.current,

      repository: incognito ? null : attachmentRepository,

      provider: target.provider,

      model: target.model,

      textBytes: textBytesForBudget(document, draft),

      freeBytes: freeSpaceRef.current,
    });

    if (!result.ok) {
      setErrorKey(attachmentRejectionKey(result.code));

      await refreshHistoricalAndTray();

      return null;
    }

    return result;
  }

  function handleSend(): void {
    if (
      readiness === null ||
      readiness.state !== 'ready' ||
      !canSend(transcript) ||
      // Synchronous double-submit guard before the first await.

      !turnRunner.canStart ||
      preflightRef.current ||
      pendingDestinationChange !== null
    ) {
      return;
    }

    // Capture the target AT Send: a later picker, catalog or workspace

    // change cannot redirect this in-flight turn.

    const chosen = readiness.target;

    const heldDraft = transcript.draft;

    if (tray.entries.some((entry) => entry.state === 'selected' || entry.state === 'validating')) {
      setErrorKey('attachments.validating');

      return;
    }

    preflightRef.current = true;

    void run(async () => {
      try {
        const snapshotsResult = draftSnapshotsForSend();

        if (!snapshotsResult.ok) {
          setErrorKey(attachmentRejectionKey(snapshotsResult.code));

          return;
        }

        const prepared = await prepareAttachmentPlan(
          chosen,

          heldDraft,

          payload,

          snapshotsResult.snapshots,
        );

        if (prepared === null || !prepared.ok) {
          return;
        }

        const destinationChange = requiresDestinationConfirmation(
          chosen,

          prepared.historicalFiles.length,
        );

        const resendRequired = prepared.historicalFiles.length > 0;

        if (destinationChange !== null || resendRequired) {
          clearWebSearchForDestinationChange();

          const destinationLabel = `${chosen.origin} · ${chosen.provider.name}`;

          const memoryIncluded =
            destinationChange?.memoryIncluded ??
            ((memoryContext !== null && memoryContext.included > 0) ||
              (payload !== null && payloadHasMemory(payload)));

          setPendingDestinationChange({
            kind: 'send',

            target: chosen,

            heldDraft,

            destinationKey: destinationKeyFor(chosen) ?? '',

            fromLabel: destinationChange?.fromLabel ?? null,

            toLabel: destinationChange?.toLabel ?? destinationLabel,

            historyCount: transcript.messages.length,

            memoryIncluded,

            fileCount: prepared.draftReferences.length + prepared.historicalFiles.length,

            attachments: snapshotsResult.snapshots,

            resolutions: prepared.resolutions,

            draftReferences: prepared.draftReferences,

            resendFiles: prepared.resend.files,

            resendTotalBytes: prepared.resend.totalBytes,

            resendEstimatedTokens: prepared.resend.estimatedTokens,

            destinationLabel,

            reason:
              destinationChange !== null
                ? resendRequired
                  ? 'both'
                  : 'destination-change'
                : 'resend-files',
          });

          return;
        }

        const searchPermission = consumeWebSearchForSend(chosen, heldDraft);

        startSend(
          chosen,

          heldDraft,

          destinationKeyFor(chosen),

          snapshotsResult.snapshots,

          prepared.draftReferences,

          prepared.resolutions,

          searchPermission,
        );
      } finally {
        preflightRef.current = false;
      }
    });
  }

  function handleStop(): void {
    abortRef.current?.abort();
  }

  function proceedRetry(
    target: ChatTarget,

    destinationKey: string | null,

    resolutions: ReadonlyMap<string, TransportAttachmentResolution> = new Map(),
  ): void {
    if (opened === null || payload === null) {
      return;
    }

    if (webSearchGrant !== null || webSearchConsentOpen) {
      setWebSearchGrant(null);

      setWebSearchConsentOpen(false);

      setWebSearchConsentBinding(null);

      setWebSearchNoticeKey(null);
    }

    const previous = turnRunner.lastTurn;

    if (previous === null) {
      return;
    }

    const retried = previous.retry();

    if (!retried.ok) {
      return;
    }

    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: newId() };

    void beginTurn({
      identity,

      target,

      heldDraft: '',

      base: opened,

      document: payload,

      userText: null,

      isIncognito: incognito,

      accumulator: retried.turn,

      destinationKey,

      attachmentResolutions: resolutions,
    });
  }

  function confirmDestinationChange(): void {
    const pending = pendingDestinationChange;

    if (pending === null) {
      return;
    }

    setPendingDestinationChange(null);

    if (pending.kind === 'retry') {
      proceedRetry(pending.target, pending.destinationKey, pending.resolutions);

      return;
    }

    startSend(
      pending.target,

      pending.heldDraft,

      pending.destinationKey,

      pending.attachments,

      pending.draftReferences,

      pending.resolutions,
    );
  }

  function cancelDestinationChange(): void {
    setPendingDestinationChange(null);
  }

  function handleRetry(): void {
    const previous = turnRunner.lastTurn;

    if (
      previous === null ||
      opened === null ||
      payload === null ||
      readiness === null ||
      readiness.state !== 'ready' ||
      !turnRunner.canStart ||
      preflightRef.current ||
      pendingDestinationChange !== null
    ) {
      return;
    }

    const target = readiness.target;

    preflightRef.current = true;

    void run(async () => {
      try {
        const prepared = await prepareAttachmentPlan(target, '', payload, []);

        if (prepared === null || !prepared.ok) {
          return;
        }

        const destinationChange = requiresDestinationConfirmation(
          target,

          prepared.historicalFiles.length,

          false,
        );

        const resendRequired = prepared.historicalFiles.length > 0;

        if (destinationChange !== null || resendRequired) {
          clearWebSearchForDestinationChange();

          const destinationLabel = `${target.origin} · ${target.provider.name}`;

          const memoryIncluded = destinationChange?.memoryIncluded ?? payloadHasMemory(payload);

          setPendingDestinationChange({
            kind: 'retry',

            target,

            heldDraft: '',

            destinationKey: destinationKeyFor(target) ?? '',

            fromLabel: destinationChange?.fromLabel ?? null,

            toLabel: destinationChange?.toLabel ?? destinationLabel,

            historyCount: transcript.messages.length,

            memoryIncluded,

            fileCount: prepared.historicalFiles.length,

            attachments: [],

            resolutions: prepared.resolutions,

            draftReferences: [],

            resendFiles: prepared.resend.files,

            resendTotalBytes: prepared.resend.totalBytes,

            resendEstimatedTokens: prepared.resend.estimatedTokens,

            destinationLabel,

            reason:
              destinationChange !== null
                ? resendRequired
                  ? 'both'
                  : 'destination-change'
                : 'resend-files',
          });

          return;
        }

        // The accumulator's refusals stay authoritative: `turn-not-finished`

        // and `assistant-bytes-persisted` can both not Retry here.

        proceedRetry(target, destinationKeyFor(target), prepared.resolutions);
      } finally {
        preflightRef.current = false;
      }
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

      discardAttachmentTray();

      setRecovery(null);

      setOpened(null);

      setPayload(null);

      setSessionDestination(null);

      setPendingDestinationChange(null);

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

          projectId: activeProjectId,

          secrets: credentialProbeFor,
        });

        const notice = reconnectOrBlockedNotice(decision);

        if (notice !== null) {
          setErrorKey(notice);

          return;
        }

        if (activeSessionId !== null && !incognito) {
          await cancelDraftAttachmentsFor(activeSessionId);
        }

        discardAttachmentTray();

        const now = new Date().toISOString();

        const sessionId = newId();

        const chat = createChatSession({
          workspace: fresh.document,

          catalog: fresh.catalog,

          projectId: activeProjectId,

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

        setSessionDestination(null);

        setPendingDestinationChange(null);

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

    discardAttachmentTray();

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

    // The regular composer shows this scope's own unsent draft again.

    dispatch({ type: 'draft', text: drafts.readChat(draftScopeKeyRef.current) });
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

  const citationsAvailable = useMemo(
    () => payload !== null && sessionHasCitations(payload),
    [payload],
  );

  function downloadCitations(): void {
    if (payload === null || !sessionHasCitations(payload)) {
      return;
    }
    try {
      const exported = exportCitationsMarkdown(payload);
      const url = URL.createObjectURL(
        new Blob([exported.text], { type: 'text/markdown;charset=utf-8' }),
      );
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = exported.filename;
      anchor.click();
      setTimeout(() => {
        URL.revokeObjectURL(url);
      }, 0);
      setErrorKey(null);
    } catch {
      setErrorKey('webSearch.exportFailed');
    }
  }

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

          {activeProject === null ? null : (
            <span className="small muted">
              {t('boot.projectLabel')}: {activeProject.name}
            </span>
          )}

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

            <ProjectsPanel
              workspace={workspace.document}

              activeProjectId={activeProjectId}

              busy={projectBusy || streaming}

              errorKey={projectError}

              statusKey={projectStatusKey}

              onCreate={handleCreateProject}

              onRename={handleRenameProject}

              onSelect={handleSelectProject}

              onSetArchived={handleSetProjectArchived}

              onDelete={handleDeleteProject}
            />

            <SessionList
              workspaceId={workspaceId}

              repository={repository}

              activeSessionId={activeSessionId}

              projectId={activeProjectId}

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
            <TranscriptPanel
              messages={messages}

              streamingText={transcript.streamingText}

              streaming={streaming}

              roleLabel={chatRoleLabel}

              searchStatus={transcript.searchStatus}

              searchToolCalls={transcript.searchToolCalls}

              sourceAnnotations={transcript.sourceAnnotations}
            />
          )}

          {catalogFailed ? (
            <p className="alert" role="alert">
              {t('chat.catalogReadFailed')}
            </p>
          ) : null}

          {readiness === null ? null : readiness.state === 'ready' ? (
            <p className="notice" role="status">
              {t('chat.originLabel')}: {readiness.target.origin} · {readiness.target.provider.name}
              {' / '}
              {readiness.target.model.name ?? readiness.target.model.id}
            </p>
          ) : (
            <div className="row" role="status">
              <p className="notice">{t(readinessNoticeKey(readiness) ?? 'error.generic')}</p>

              {readiness.state === 'reconnect' ? (
                <button
                  id="chat-reconnect"

                  className="button button-small"

                  type="button"

                  onClick={onOpenProviders}
                >
                  {t('chat.reconnect')}
                </button>
              ) : null}
            </div>
          )}

          {webSearchConsentOpen &&
          webSearchDisclosure !== null &&
          readiness !== null &&
          readiness.state === 'ready' ? (
            <section
              id="web-search-consent"

              className="stack"

              role="dialog"

              aria-labelledby="web-search-consent-title"
            >
              <h3 id="web-search-consent-title" className="panel-title">
                {t('webSearch.consentTitle')}
              </h3>

              <p className="small">{t('webSearch.consentIntro')}</p>

              <p className="small">
                <strong>{t('webSearch.providerLabel')}:</strong>{' '}
                {webSearchDisclosure.provider.displayName} ({webSearchDisclosure.provider.kind}
                {webSearchDisclosure.provider.destinationOrigin === null
                  ? ''
                  : ` · ${webSearchDisclosure.provider.destinationOrigin}`}
                )
              </p>

              <p className="small">
                <strong>{t('webSearch.downstreamLabel')}:</strong>{' '}
                {webSearchDisclosure.downstreamSearchService}
              </p>

              <p className="small">
                <strong>{t('webSearch.dataSentLabel')}:</strong>{' '}
                {webSearchDisclosure.dataSent.query}{' '}
                {webSearchDisclosure.dataSent.conversationContext}
              </p>

              <p className="small">
                <strong>{t('webSearch.costLabel')}:</strong> {webSearchDisclosure.costBasis}
              </p>

              <p className="small">
                <strong>{t('webSearch.retentionLabel')}:</strong> {webSearchDisclosure.retention}
              </p>

              <p className="small">
                <strong>{t('webSearch.scopeLabel')}:</strong> {webSearchDisclosure.scope.permission}{' '}
                · {webSearchDisclosure.scope.tool} · {webSearchDisclosure.scope.providerToolType}
              </p>

              <p className="small">
                <strong>{t('webSearch.boundsLabel')}:</strong> {t('webSearch.boundsValue')} (
                {webSearchDisclosure.bounds.providerRequestCap.field}=
                {String(webSearchDisclosure.bounds.providerRequestCap.value)} ·{' '}
                {String(webSearchDisclosure.bounds.maxToolCallsPerTurn)} calls ·{' '}
                {String(webSearchDisclosure.bounds.maxWallClockMs / 1000)}s ·{' '}
                {String(webSearchDisclosure.bounds.maxResponseBytes)} B ·{' '}
                {String(webSearchDisclosure.bounds.maxQueryChars)} chars ·{' '}
                {String(webSearchDisclosure.bounds.maxSources)} sources)
              </p>

              <div className="row">
                <button
                  id="web-search-consent-confirm"

                  className="button button-primary button-small"

                  type="button"

                  onClick={confirmWebSearchConsent}
                >
                  {t('webSearch.confirm')}
                </button>

                <button
                  id="web-search-consent-cancel"

                  className="button button-small"

                  type="button"

                  onClick={cancelWebSearchConsent}
                >
                  {t('webSearch.cancel')}
                </button>
              </div>
            </section>
          ) : null}

          {pendingDestinationChange === null ? null : (
            <section
              id="destination-change-confirm"

              className="stack"

              role="alertdialog"

              aria-labelledby="destination-change-title"
            >
              <h3 id="destination-change-title" className="panel-title">
                {pendingDestinationChange.reason === 'resend-files'
                  ? t('chat.resendFilesTitle')
                  : t('chat.destinationChangeTitle')}
              </h3>

              <p className="alert">
                {pendingDestinationChange.reason === 'resend-files'
                  ? t('chat.resendFilesNotice')
                  : t('chat.destinationChangeNotice')}
              </p>

              {pendingDestinationChange.resendFiles.length === 0 ? null : (
                <div id="resend-files-disclosure" className="stack">
                  <p className="small">{t('chat.resendFilesList')}:</p>

                  <ul className="attachment-chips" aria-label={t('chat.resendFilesList')}>
                    {pendingDestinationChange.resendFiles.map((file) => (
                      <li key={file.attachmentId} className="attachment-chip">
                        <span className="small">
                          {file.filename} · {file.mimeType} · {String(file.byteLength)} B
                        </span>
                      </li>
                    ))}
                  </ul>

                  <p className="small">
                    {t('chat.resendDestination')}: {pendingDestinationChange.destinationLabel}
                  </p>

                  <p className="small">
                    {t('chat.resendCost')}: ~
                    {String(pendingDestinationChange.resendEstimatedTokens)} tokens ·{' '}
                    {String(pendingDestinationChange.resendTotalBytes)} B
                  </p>
                </div>
              )}

              <p className="small">
                {t('chat.destinationChangeFrom')}:{' '}
                {pendingDestinationChange.fromLabel ?? t('chat.destinationChangeNone')}
              </p>

              <p className="small">
                {t('chat.destinationChangeTo')}: {pendingDestinationChange.toLabel ?? '-'}
              </p>

              <p className="small">
                {t('chat.destinationChangeHistory')}:{' '}
                {String(pendingDestinationChange.historyCount)} ·{' '}
                {t('chat.destinationChangeIncluded')}
              </p>

              <p className="small">
                {t('chat.destinationChangeFiles')}:{' '}
                {pendingDestinationChange.fileCount > 0
                  ? `${String(pendingDestinationChange.fileCount)} · ${t('attachments.included')}`
                  : t('chat.destinationChangeNone')}
              </p>

              <p className="small">
                {t('chat.destinationChangeMemory')}:{' '}
                {pendingDestinationChange.memoryIncluded
                  ? t('chat.destinationChangeIncluded')
                  : t('chat.destinationChangeOff')}
              </p>

              <div className="row">
                <button
                  id="destination-change-confirm-button"

                  className="button button-primary button-small"

                  type="button"

                  onClick={confirmDestinationChange}
                >
                  {pendingDestinationChange.reason === 'resend-files'
                    ? t('chat.resendConfirm')
                    : t('chat.destinationChangeConfirm')}
                </button>

                <button
                  id="destination-change-cancel-button"

                  className="button button-small"

                  type="button"

                  onClick={cancelDestinationChange}
                >
                  {pendingDestinationChange.reason === 'resend-files'
                    ? t('chat.resendCancel')
                    : t('chat.destinationChangeCancel')}
                </button>
              </div>
            </section>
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

          {webSearchAuditErrorKey === null ? null : (
            <p className="alert" role="alert">
              {t(webSearchAuditErrorKey)}
            </p>
          )}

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

              onSelect={handleSelectModel}
            />

            <ThinkingSettings
              provider={selectedProvider}

              model={selectedModel}

              value={effectiveThinking}

              disabled={streaming}

              onChange={(thinking: ThinkingConfig) => {
                setThinkingResetNotice(false);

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

          {thinkingResetNotice ? (
            <p className="notice" role="status">
              {t('picker.thinkingResetNotice')}
            </p>
          ) : null}

          {historicalAttachments.length === 0 ? null : (
            <section id="historical-attachments" className="stack">
              <p className="small muted">{t('attachments.historicalTitle')}</p>

              <ul className="attachment-chips" aria-label={t('attachments.historicalTitle')}>
                {historicalAttachments.map((item) => (
                  <li
                    key={item.reference.attachmentId}

                    className="historical-attachment-chip"

                    data-attachment-id={item.reference.attachmentId}

                    data-state={item.blockedCode === null ? item.state : 'blocked'}
                  >
                    <div className="attachment-meta stack">
                      <span className="attachment-name">{item.reference.filename}</span>

                      <span className="small muted">
                        {item.reference.format === 'pdf' ? 'PDF' : 'JPEG'} ·{' '}
                        {item.reference.mimeType}
                      </span>

                      {item.blockedCode === null ? null : (
                        <span className="alert small" role="alert">
                          {t('attachments.blocked')} · {t(attachmentRejectionKey(item.blockedCode))}
                        </span>
                      )}

                      {item.blockedCode === null ? null : (
                        <span className="small muted">{t('attachments.changeModelHint')}</span>
                      )}
                    </div>

                    {item.blockedCode === 'model-unsupported' ||
                    item.blockedCode === 'protocol-unsupported' ? (
                      <button
                        className="button button-small"

                        type="button"

                        onClick={() => {
                          const picker = globalThis.document?.getElementById('model-picker');

                          picker?.focus();
                        }}
                      >
                        {t('attachments.changeModel')}
                      </button>
                    ) : null}

                    {item.state === 'removed' ? null : (
                      <button
                        className="button button-small"

                        type="button"

                        onClick={() => {
                          void handleRemoveHistoricalAttachment(item.reference);
                        }}
                      >
                        {t('attachments.remove')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}

          <AttachmentTray
            tray={tray}

            destination={
              readiness?.state === 'ready'
                ? `${readiness.target.origin} · ${readiness.target.provider.name}`
                : null
            }

            disabled={busy || streaming}

            incognito={incognito}

            previewUrls={previewUrls}

            onFiles={(files) => {
              void handleAttachmentFiles(files);
            }}

            onRemove={(attachmentId) => {
              void handleRemoveAttachment(attachmentId);
            }}

            onToggleIncluded={handleToggleAttachmentIncluded}

            onChangeModel={() => {
              const picker = globalThis.document?.getElementById('model-picker');

              picker?.focus();
            }}
          />

          <Composer
            draft={transcript.draft}

            disabled={false}

            canSend={canSend(transcript)}

            canStop={canStop(transcript)}

            retryAvailable={transcript.retryAvailable}

            onChange={(text) => {
              dispatch({ type: 'draft', text });

              writeDraft(text, incognito);
            }}

            onPasteFiles={(files) => {
              void handleAttachmentFiles(files);
            }}

            onSend={handleSend}

            onStop={handleStop}

            onRetry={handleRetry}

            searchEnabled={webSearchGrant !== null}

            searchControlDisabled={webSearchControlDisabled}

            searchNotice={webSearchDisplayedNotice}

            onToggleSearch={handleToggleWebSearch}
          />

          {citationsAvailable ? (
            <button
              id="export-citations"
              className="button button-small"
              type="button"
              disabled={busy || streaming}
              onClick={downloadCitations}
            >
              {t('webSearch.exportDownload')}
            </button>
          ) : null}

          {payload === null || incognito ? null : (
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

          {payload === null || incognito ? null : (
            <SessionControls
              key={opened?.sessionId ?? 'none'}

              disabled={!canWrite || projectBusy}

              archived={archived}

              title={title}

              projects={workspace.document.projects}

              currentProjectId={activeProjectId}

              onRename={handleRename}

              onArchive={handleArchive}

              onMove={handleMoveSession}

              onDelete={handleDelete}
            />
          )}
        </section>
      </div>
    </div>
  );
}
