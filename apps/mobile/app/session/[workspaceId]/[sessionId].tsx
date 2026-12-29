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

import {
  AccessibilityInfo,
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Share,
  StyleSheet,
  View,
} from 'react-native';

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
  chatReadinessNoticeKey,
  createChatSession,
  createTranscriptState,
  isUseCaseId,
  memoryDocumentSource,
  scanMemoryRecords,
  chatDraftScopeKey,
  createTransportError,
  decodeSessionPayload,
  describeWebSearchDisclosure,
  encodeSessionPayload,
  exportCitationsMarkdown,
  grantWebSearchTurnPermission,
  MEMORY_DATA_BEGIN,
  modelChoicePatch,
  moveSession,
  patchWorkspaceDocument,
  payloadAttachmentReferences,
  payloadSystemPrompt,
  pickAndValidateAttachments,
  portableAttachmentReferenceFromDescriptor,
  projectErrorKey,
  providerLocationKey,
  rememberMemory,
  resolveDestinationChange,
  resolveWebSearchAuditOutcome,
  resolveWebSearchAvailability,
  resolveWebSearchTurn,
  sanitizeAttachmentFilename,
  sessionHasCitations,
  trayIncludedAttachments,
  resolveChatReadiness,
  resolveMemoryAccess,
  t,
  transcriptMessages,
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
  type MemoryAccess,
  type MemoryContext,
  type MemoryScopeRef,
  type MessageKey,
  type ModelChoice,
  type ModelDocument,
  type PortableAttachmentReference,
  type SessionPayload,
  type ThinkingConfig,
  type TransportAttachmentResolution,
  type TurnIdentity,
  type ValidatedAttachmentDescriptor,
  type WebSearchTurnPermission,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import {
  prepareAttachmentSend,
  readVerifiedAttachment,
  type StoredSession,
  type StoredWorkspace,
} from '@pi-mobile/storage';

import { AttachmentTray } from '../../../components/AttachmentTray';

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
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
  useAccessibilityFocus,
  usePaletteStyles,
} from '../../../components/Ui';

import {
  attachmentRejectionKey,
  createExpoDocumentPickerPort,
  readNativeFreeBytes,
} from '../../../lib/attachments';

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

import {
  EMPTY_CATALOG,
  credentialProbeFor,
  providerCredentialStatus,
} from '../../../lib/providers';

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

interface AttachmentRuntimeEntry {
  readonly descriptor: ValidatedAttachmentDescriptor;

  readonly bytes: Uint8Array;

  persistedRevision: number | null;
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

  const isNewDraft = sessionId === 'new';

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

  const [moveDestination, setMoveDestination] = useState('');

  const [confirmingDelete, setConfirmingDelete] = useState(false);

  const [confirmExitIncognito, setConfirmExitIncognito] = useState(false);

  const [incognitoEnded, setIncognitoEnded] = useState(false);

  // An incognito model selection lives in this state only: nothing durable

  // is ever written from an ephemeral chat.

  const [incognitoChoice, setIncognitoChoice] = useState<ModelChoice | null>(null);

  const [sessionModel, setSessionModel] = useState<{
    readonly provider: string;

    readonly model: string;
  } | null>(null);

  const [sessionThinking, setSessionThinking] = useState<ThinkingConfig | null>(null);

  const [thinkingResetNotice, setThinkingResetNotice] = useState(false);

  const lastResetKeyRef = useRef('');

  const selectionEpochRef = useRef(0);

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

  const [credentialStatusVersion, setCredentialStatusVersion] = useState(0);

  const [pendingDestinationChange, setPendingDestinationChange] =
    useState<PendingConfirmation | null>(null);

  const [webSearchGrant, setWebSearchGrant] = useState<ActiveWebSearchGrant | null>(null);

  const [webSearchConsentOpen, setWebSearchConsentOpen] = useState(false);

  const [webSearchConsentBinding, setWebSearchConsentBinding] = useState<string | null>(null);

  const [webSearchNoticeKey, setWebSearchNoticeKey] = useState<MessageKey | null>(null);

  const [webSearchAuditErrorKey, setWebSearchAuditErrorKey] = useState<MessageKey | null>(null);

  const [showCitationsPreview, setShowCitationsPreview] = useState(false);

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

  useEffect(
    () => () => {
      abortRef.current?.abort();

      turnRunner.discard();

      identityRef.current = null;

      attachmentRuntimeRef.current.clear();
    },

    [turnRunner],
  );

  const headingRef = useAccessibilityFocus<View>(
    `session:${sessionId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const streaming = transcript.phase === 'streaming';

  const activeProjectId =
    workspace === null
      ? null
      : (activeProjectIdForWorkspace(workspace.document) ?? workspace.document.defaultProjectId);

  const openedEntry =
    opened === null || workspace === null
      ? undefined
      : workspace.document.sessionIndex.find((entry) => entry.id === opened.sessionId);

  const sessionProjectId = isNewDraft
    ? activeProjectId
    : (openedEntry?.projectId ?? activeProjectId);

  const sessionDestination = openedEntry?.lastDestination ?? null;

  const draftScopeKey =
    workspaceId === undefined || sessionId === undefined || sessionProjectId === null
      ? null
      : chatDraftScopeKey({ workspaceId, projectId: sessionProjectId, sessionId });

  const draftScopeKeyRef = useRef<string | null>(draftScopeKey);

  draftScopeKeyRef.current = draftScopeKey;

  const [tray, dispatchTray] = useReducer(attachmentTrayReducer, undefined, () =>
    createAttachmentTrayState(),
  );

  const attachmentRuntimeRef = useRef(new Map<string, AttachmentRuntimeEntry>());

  const freeSpaceRef = useRef<number | null>(null);

  const openedSessionIdRef = useRef<string | null>(null);

  openedSessionIdRef.current = opened?.sessionId ?? null;

  function discardAttachmentTray(): void {
    attachmentRuntimeRef.current.clear();

    dispatchTray({ type: 'discard' });
  }

  async function cancelDraftAttachmentsFor(targetSessionId: string | null): Promise<void> {
    if (storage === null || workspaceId === undefined || targetSessionId === null) {
      return;
    }

    try {
      await storage.store.attachments.cancelDraftAttachments({
        workspaceId,

        sessionId: targetSessionId,
      });
    } catch {
      // Best-effort draft cleanup; session/workspace delete cascades anyway.
    }
  }

  /** Route composer text to the in-memory draft slot of the current scope. */

  function writeDraft(text: string): void {
    if (incognito) {
      writeIncognitoDraft(text);
    } else if (draftScopeKeyRef.current !== null) {
      writeChatDraft(draftScopeKeyRef.current, text);
    }
  }

  useEffect(() => {
    // Reopening a route (or switching project scope) restores its own draft.

    if (incognito) {
      dispatch({ type: 'draft', text: readIncognitoDraft() });

      return;
    }

    if (draftScopeKey === null) {
      return;
    }

    dispatch({ type: 'draft', text: readChatDraft(draftScopeKey) });
  }, [workspaceId, sessionId, incognito, draftScopeKey]);

  // One shared readiness decision feeds Send, Retry, the destination

  // indicator and the memory chip; the credential probe uses the shell's

  // provider helper so a key-less destination cannot enable Send. An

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
      catalog === null || workspace === null
        ? null
        : resolveChatReadiness({
            workspace: workspace.document,

            catalog,

            projectId: sessionProjectId ?? undefined,

            sessionChoice: effectiveChoice,

            sessionThinking: incognito ? null : sessionThinking,

            secrets: credentialProbeFor,
          }),

    // credentialStatusVersion republishes readiness when a Test status changes.

    [
      catalog,

      workspace,

      effectiveChoice,

      sessionThinking,

      sessionProjectId,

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

    return workspace?.document.thinking;
  }, [effectiveChoice, incognito, sessionThinking, workspace]);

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
    } else if (storage === null || workspaceId === undefined) {
      for (const item of references) {
        views.push({ reference: item.reference, state: 'missing', blockedCode: 'missing-file' });
      }
    } else if (opened === null) {
      for (const item of references) {
        views.push({ reference: item.reference, state: 'missing', blockedCode: 'missing-file' });
      }
    } else {
      const manifest = await storage.store.attachments

        .getManifest(workspaceId, opened.sessionId)

        .catch(() => null);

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

        const loaded = await readVerifiedAttachment(storage.store.attachments, {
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

    workspace?.revision,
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

      selectionEpochRef.current += 1;

      setSessionModel({ provider: choice.provider, model: choice.model });

      if (choice.thinking !== undefined) {
        setSessionThinking(choice.thinking);
      }

      const now = currentTimestamp();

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

        const saved = await storage.store.appendMessage({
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

      const fresh = await storage.store.get(workspaceId);

      const document = patchWorkspaceDocument(fresh.document, modelChoicePatch(choice));

      const stored = await storage.store.update(document, fresh.revision);

      setWorkspace(stored);
    },

    [storage, workspaceId, incognito, opened, payload, sessionDestination],
  );

  const handleSelectModel = useCallback(
    (model: ModelDocument): void => {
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

      void persistModelChoice({
        provider: model.provider,

        model: model.id,

        thinking: nextThinking,
      }).catch((error: unknown) => {
        setErrorKey(mobileErrorMessageKey(error));
      });
    },

    [catalog, effectiveThinking, persistModelChoice],
  );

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
    }).catch((error: unknown) => {
      setErrorKey(mobileErrorMessageKey(error));
    });
  }, [effectiveThinking, selectedCapabilities, selectedModel, persistModelChoice]);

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

    const previousSessionId = openedSessionIdRef.current;

    if (previousSessionId !== null && previousSessionId !== sessionId && !incognito) {
      await cancelDraftAttachmentsFor(previousSessionId);
    }

    attachmentRuntimeRef.current.clear();

    dispatchTray({ type: 'discard' });

    // (Re)loading a chat discards any in-flight turn: its late events are

    // isolated and it finalizes into ITS OWN session via the captured ports.

    turnRunner.discard();

    identityRef.current = null;

    setWebSearchGrant(null);

    setWebSearchConsentOpen(false);

    setWebSearchConsentBinding(null);

    setWebSearchNoticeKey(null);

    setWebSearchAuditErrorKey(null);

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

    if (isNewDraft) {
      // Empty draft: nothing durable exists until the first eligible Send.

      setOpened(null);

      setPayload(null);

      setSessionModel(null);

      setSessionThinking(null);

      setThinkingResetNotice(false);

      lastResetKeyRef.current = '';

      setTitle('');

      setArchived(false);

      setRecovery(null);

      return;
    }

    const epoch = selectionEpochRef.current;

    const stored = await storage.store.getSession(workspaceId, sessionId);

    const decoded = decodeSessionPayload(stored.payload);

    if (!decoded.ok) {
      throw new Error('stored session payload is not a valid Pi document');
    }

    const index = await storage.store.listSessions(workspaceId);

    if (epoch !== selectionEpochRef.current) {
      return;
    }

    const entry = index.find((item) => item.id === sessionId);

    const restored = sessionModelSelection(decoded.value);

    setOpened(stored);

    setPayload(decoded.value);

    setSessionModel(restored.model);

    setSessionThinking(restored.thinking);

    setThinkingResetNotice(false);

    lastResetKeyRef.current = '';

    setTitle(entry?.title ?? '');

    setArchived(entry?.archived ?? false);

    setRenameValue(entry?.title ?? '');

    setRecovery(getReplyRecovery(sessionId) ?? null);
  }, [storage, workspaceId, sessionId, incognito, isNewDraft]);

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

  async function collectDraftMemory(document: WorkspaceDocument): Promise<MemoryContext | null> {
    if (storage === null || workspaceId === undefined) {
      return null;
    }

    const access = resolveMemoryAccess({
      config: { memoryScopeCeiling: document.memoryScope },

      workspace: document,

      requestedScope: document.memory ?? 'off',

      includeGlobal: false,
    });

    if (access.scope === 'off') {
      return null;
    }

    const refs = access.canReadGlobal
      ? await storage.store.listMemoryRefs()
      : await storage.store.listMemoryRefs(workspaceId);

    const scanned = await scanMemoryRecords(memoryDocumentSource(storage.store, refs));

    const result = access.canReadGlobal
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

  function clearAttachmentTrayAfterSend(): void {
    attachmentRuntimeRef.current.clear();

    dispatchTray({ type: 'discard' });
  }

  async function commitAttachmentsForSend(
    targetSessionId: string,

    snapshots: readonly SendAttachmentSnapshot[],

    ephemeral: boolean,

    now: string,
  ): Promise<void> {
    if (snapshots.length === 0 || storage === null || workspaceId === undefined) {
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

    const attachments = storage.store.attachments;

    const existingManifest = await attachments.getManifest(workspaceId, targetSessionId);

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

        const written = await attachments.putAttachment({
          workspaceId,

          sessionId: targetSessionId,

          metadata,

          original: snapshot.bytes,

          expectedManifestRevision: manifestRevision,
        });

        revision = written.attachment.revision;

        manifestRevision = written.manifest.revision;
      }

      prepared.push({ attachmentId: snapshot.attachmentId, expectedRevision: revision });
    }

    await attachments.commitSentAttachments({
      workspaceId,

      sessionId: targetSessionId,

      attachments: prepared,

      sentAt: now,
    });

    await attachments.cancelDraftAttachments({ workspaceId, sessionId: targetSessionId });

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

    if (storage === null || opened === null || workspaceId === undefined) {
      return;
    }

    try {
      const stored = await storage.store.attachments.getAttachment(
        workspaceId,

        opened.sessionId,

        reference.attachmentId,
      );

      if (
        stored.metadata.state === 'sent' ||
        stored.metadata.state === 'retained' ||
        stored.metadata.state === 'ready'
      ) {
        await storage.store.attachments.transitionAttachment({
          workspaceId,

          sessionId: opened.sessionId,

          attachmentId: reference.attachmentId,

          expectedRevision: stored.revision,

          nextState: 'removed',
        });
      }

      await refreshHistoricalAndTray();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    }
  }

  async function prepareAttachmentPlan(
    target: ChatTarget,

    draft: string,

    document: SessionPayload | null,

    snapshots: readonly SendAttachmentSnapshot[],
  ): Promise<Awaited<ReturnType<typeof prepareAttachmentSend>> | null> {
    if (workspaceId === undefined) {
      return null;
    }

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

      repository: incognito || storage === null ? null : storage.store.attachments,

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

  async function handlePickAttachments(): Promise<void> {
    if (storage === null || workspaceId === undefined || busy || streaming) {
      return;
    }

    setBusy(true);

    setErrorKey(null);

    const ids: string[] = [];

    const nextIds: string[] = [];

    const bytesById = new Map<string, Uint8Array>();

    const metaById = new Map<string, { filename: string; declaredMimeType: string }>();

    const targetSessionId = !incognito && opened !== null ? opened.sessionId : null;

    let epoch = tray.epoch;

    try {
      const inner = createExpoDocumentPickerPort((index, bytes) => {
        const id = ids[index];

        if (id !== undefined) {
          bytesById.set(id, bytes);
        }
      });

      const port = {
        async pick() {
          const result = await inner.pick();

          if (!result.canceled && result.sources.length > 0) {
            const items = result.sources.map((source) => {
              const id = createId();

              ids.push(id);

              nextIds.push(id);

              const filename = sanitizeAttachmentFilename(source.filename) || 'file';

              metaById.set(id, {
                filename: source.filename,

                declaredMimeType: source.declaredMimeType,
              });

              return {
                attachmentId: id,

                filename,

                declaredMimeType: source.declaredMimeType,

                ...(source.sizeHint === undefined ? {} : { sizeHint: source.sizeHint }),
              };
            });

            dispatchTray({ type: 'select', items });

            dispatchTray({ type: 'mark-validating', attachmentIds: ids });

            epoch = tray.epoch + 1;
          }

          return result;
        },
      };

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

      const freeBytes = readNativeFreeBytes();

      freeSpaceRef.current = freeBytes;

      const outcome = await pickAndValidateAttachments({
        port,

        existing,

        createAttachmentId: () => nextIds.shift() ?? createId(),

        platform: 'native',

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
          (await storage.store.attachments.getManifest(workspaceId, targetSessionId))?.revision ??
          null;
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

        let persistedRevision: number | null = null;

        if (targetSessionId !== null) {
          try {
            const metadata = attachmentMetadataFromDescriptor({
              descriptor,

              state: 'ready',

              createdAt: currentTimestamp(),

              hasThumbnail: false,
            });

            const written = await storage.store.attachments.putAttachment({
              workspaceId,

              sessionId: targetSessionId,

              metadata,

              original: bytes,

              expectedManifestRevision: manifestRevision,
            });

            persistedRevision = written.attachment.revision;

            manifestRevision = written.manifest.revision;
          } catch {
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
        });

        accepted.push(descriptor);
      }

      const finalRejected = rejected.map((rejection) => {
        if (attachmentRuntimeRef.current.has(rejection.attachmentId)) {
          return rejection;
        }

        const bytes = bytesById.get(rejection.attachmentId);

        const meta = metaById.get(rejection.attachmentId);

        if (bytes === undefined || meta === undefined) {
          return rejection;
        }

        const validated = validateAttachmentCandidate({
          attachmentId: rejection.attachmentId,

          filename: meta.filename,

          declaredMimeType: meta.declaredMimeType,

          bytes,
        });

        if (!validated.ok) {
          return rejection;
        }

        const descriptor = validated.value;

        attachmentRuntimeRef.current.set(descriptor.attachmentId, {
          descriptor,

          bytes,

          persistedRevision: null,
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

      dispatchTray({ type: 'validation-result', epoch, accepted, rejected: finalRejected });
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));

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

    if (entry === undefined || storage === null || workspaceId === undefined) {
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
        await storage.store.attachments.cancelDraftAttachment({
          workspaceId,

          sessionId: opened.sessionId,

          attachmentId,

          expectedRevision: runtime.persistedRevision,
        });
      } catch (error) {
        setErrorKey(mobileErrorMessageKey(error));

        return;
      }
    }

    attachmentRuntimeRef.current.delete(attachmentId);

    dispatchTray({ type: 'remove', attachmentId });
  }

  function handleToggleAttachmentIncluded(attachmentId: string, included: boolean): void {
    dispatchTray({ type: 'set-included', attachmentId, included });
  }

  async function beginTurn(options: {
    readonly identity: TurnIdentity;

    readonly target: ChatTarget;

    readonly heldDraft: string;

    readonly base: StoredSession;

    readonly document: SessionPayload | null;

    /** `null` for a Retry: the user entry is already persisted. */

    readonly userText: string | null;

    readonly isIncognito: boolean;

    readonly createFirst?: boolean;

    readonly accumulator?: TurnAccumulator;

    readonly destinationKey: string | null;

    readonly attachments?: readonly SendAttachmentSnapshot[];

    readonly attachmentReferences?: readonly PortableAttachmentReference[];

    readonly attachmentResolutions?: ReadonlyMap<string, TransportAttachmentResolution>;

    readonly searchPermission?: WebSearchTurnPermission | null;
  }): Promise<void> {
    if (storage === null || sessionId === undefined) {
      return;
    }

    const sendAttachments = options.attachments ?? [];

    const attachmentReferences = options.attachmentReferences ?? [];

    const attachmentResolutions = options.attachmentResolutions ?? new Map();

    const searchPermission =
      options.isIncognito === true ? null : (options.searchPermission ?? null);

    let searchSawStart = false;

    let searchToolCalls = 0;

    let searchSources = 0;

    let searchUnavailable = false;

    let searchNoSources = false;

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
          if (options.createFirst === true) {
            if (options.userText === null || workspaceId === undefined) {
              throw new Error('first send needs a user message');
            }

            const freshWorkspace = await storage.store.get(workspaceId);

            let storedCatalog;

            try {
              storedCatalog = await storage.store.providerCatalog.get();
            } catch {
              throw new Error('chat catalog could not be read');
            }

            const freshCatalog = storedCatalog?.catalog ?? EMPTY_CATALOG;

            const freshProjectId =
              activeProjectIdForWorkspace(freshWorkspace.document) ??
              freshWorkspace.document.defaultProjectId;

            setWorkspace(freshWorkspace);

            setCatalog(freshCatalog);

            const freshDecision = resolveChatReadiness({
              workspace: freshWorkspace.document,

              catalog: freshCatalog,

              projectId: freshProjectId,

              secrets: credentialProbeFor,
            });

            if (freshDecision.state !== 'ready') {
              throw new Error('chat is not ready to send');
            }

            const memory = await collectDraftMemory(freshWorkspace.document);

            const useCaseId = isUseCaseId(freshWorkspace.document.useCase)
              ? freshWorkspace.document.useCase
              : 'general';

            const chat = createChatSession({
              workspace: freshWorkspace.document,

              catalog: freshCatalog,

              projectId: freshProjectId,

              useCaseId,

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

            // ONE session creation stores the snapshot and first authored turn.

            const stored = await storage.store.createSession({
              workspaceId,

              sessionId: options.identity.sessionId,

              payload: encoded.value,

              now,

              projectId: freshProjectId,

              ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
            });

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
                await storage.store

                  .deleteSession({
                    workspaceId,

                    sessionId: options.identity.sessionId,

                    expectedRevision: stored.revision,
                  })

                  .catch(() => undefined);

                throw error;
              }
            }

            if (isCurrent()) {
              setOpened(stored);

              setPayload(decoded.value);
            }

            await refreshWorkspace();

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
            // Accepted in memory only: no durable write for an ephemeral chat.

            if (sendAttachments.length > 0) {
              await commitAttachmentsForSend(options.base.sessionId, sendAttachments, true, now);
            }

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

            ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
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

          await storage.transport.streamChat({
            provider: frozen.target.provider,

            model: frozen.target.model,

            messages: built.messages,

            ...(systemPrompt === undefined ? {} : { systemPrompt }),

            thinking: frozen.target.thinking,

            maxOutputTokens: frozen.target.model.maxOutputTokens,

            signal: controller.signal,

            correlationId: searchPermission === null ? createId() : searchPermission.turnRef,

            secretSource: storage.secretSources,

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
              // Late-event isolation: only the still-current turn renders.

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

            ...(options.destinationKey === null ? {} : { destination: options.destinationKey }),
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

          timestamp: currentTimestamp(),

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
            await storage.store.searchAudits.appendSearchAudit({
              workspaceId: options.base.workspaceId,

              sessionId: options.base.sessionId,

              event: audit,
            });

            if (isCurrent()) {
              setWebSearchAuditErrorKey(null);
            }
          } catch {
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

    held: string,

    destinationKey: string | null,

    attachments: readonly SendAttachmentSnapshot[],

    attachmentReferences: readonly PortableAttachmentReference[] = [],

    attachmentResolutions: ReadonlyMap<string, TransportAttachmentResolution> = new Map(),

    searchPermission: WebSearchTurnPermission | null = null,
  ): void {
    const ephemeral = incognito;

    setWebSearchAuditErrorKey(null);

    if (opened === null || payload === null) {
      if (ephemeral || workspaceId === undefined) {
        return;
      }

      const newSessionId = createId();

      const identity: TurnIdentity = { sessionId: newSessionId, turnId: createId() };

      dispatch({ type: 'draft', text: '' });

      writeDraft('');

      void beginTurn({
        identity,

        target: chosen,

        heldDraft: held,

        base: { workspaceId, sessionId: newSessionId, payload: '', revision: 0 },

        document: null,

        userText: held,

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
      turnRef: createId(),

      provider: readiness.target.provider,

      model: readiness.target.model,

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

    const availability = resolveWebSearchAvailability({
      provider: target.provider,

      model: target.model,

      incognito: false,
    });

    if (!availability.available) {
      setWebSearchNoticeKey('webSearch.unsupported');

      return null;
    }

    const currentBinding = `${incognito ? 'incognito' : 'normal'}|${webSearchTargetBinding(target)}`;

    if (grant.binding !== currentBinding) {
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

    const memoryIncluded = payloadHasMemory(payload);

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

  function handleSend(): void {
    if (
      storage === null ||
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

    const held = transcript.draft;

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

          held,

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
            ((payload !== null && payloadHasMemory(payload)) || false);

          setPendingDestinationChange({
            kind: 'send',

            target: chosen,

            heldDraft: held,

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

        const searchPermission = consumeWebSearchForSend(chosen, held);

        startSend(
          chosen,

          held,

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

    const identity: TurnIdentity = { sessionId: opened.sessionId, turnId: createId() };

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

  function handleMoveSession(): void {
    if (
      storage === null ||
      workspaceId === undefined ||
      opened === null ||
      moveDestination.length === 0
    ) {
      return;
    }

    const sessionToMove = opened.sessionId;

    void run(async () => {
      const fresh = await storage.store.get(workspaceId);

      const result = moveSession(fresh.document, {
        sessionId: sessionToMove,

        destinationProjectId: moveDestination,
      });

      if (!result.ok) {
        setErrorKey(projectErrorKey(result.error.code));

        return;
      }

      await storage.store.update(result.document, fresh.revision);

      setMoveDestination('');

      router.back();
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

      discardAttachmentTray();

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

    discardAttachmentTray();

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

  const citationsAvailable = payload !== null && sessionHasCitations(payload);
  const citationsExport =
    citationsAvailable && payload !== null ? exportCitationsMarkdown(payload) : null;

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

      {opened === null || payload === null ? <BodyText muted>{t('chat.empty')}</BodyText> : null}

      {
        <>
          <Panel>
            {payload === null ? null : (
              <ChatTranscript
                messages={transcript.messages}

                streaming={streaming}

                streamingText={transcript.streamingText}

                searchStatus={transcript.searchStatus}

                searchToolCalls={transcript.searchToolCalls}

                sourceAnnotations={transcript.sourceAnnotations}
              />
            )}

            {citationsExport === null ? null : (
              <View style={styles.stack}>
                <View style={styles.row}>
                  <SecondaryButton
                    label={t('webSearch.exportPreview')}
                    disabled={streaming}
                    onPress={() => {
                      setShowCitationsPreview(true);
                    }}
                  />
                </View>
                {showCitationsPreview ? (
                  <View style={styles.stack}>
                    <BodyText>{citationsExport.text}</BodyText>
                    <PrimaryButton
                      label={t('webSearch.exportShare')}
                      disabled={streaming}
                      onPress={() => {
                        void Share.share({
                          message: citationsExport.text,
                          title: citationsExport.filename,
                        }).catch(() => {
                          setErrorKey('webSearch.exportFailed');
                        });
                      }}
                    />
                  </View>
                ) : null}
              </View>
            )}

            {readiness === null ? null : readiness.state === 'ready' ? (
              <BodyText muted>
                {t('chat.originLabel')}: {readiness.target.origin} ·{' '}
                {readiness.target.provider.name}
                {' / '}
                {readiness.target.model.name ?? readiness.target.model.id}
              </BodyText>
            ) : (
              <View style={styles.stack}>
                <BodyText muted>{t(readinessNoticeKey(readiness) ?? 'error.generic')}</BodyText>

                {readiness.state === 'reconnect' ? (
                  <SecondaryButton
                    label={t('chat.reconnect')}

                    onPress={() => {
                      router.push('/providers' as never);
                    }}
                  />
                ) : null}
              </View>
            )}

            {webSearchConsentOpen &&
            webSearchDisclosure !== null &&
            readiness !== null &&
            readiness.state === 'ready' ? (
              <View style={styles.stack} accessibilityRole="alert">
                <Heading level={3}>{t('webSearch.consentTitle')}</Heading>

                <BodyText muted>{t('webSearch.consentIntro')}</BodyText>

                <BodyText>
                  {t('webSearch.providerLabel')}: {webSearchDisclosure.provider.displayName} (
                  {webSearchDisclosure.provider.kind}
                  {webSearchDisclosure.provider.destinationOrigin === null
                    ? ''
                    : ` · ${webSearchDisclosure.provider.destinationOrigin}`}
                  )
                </BodyText>

                <BodyText>
                  {t('webSearch.downstreamLabel')}: {webSearchDisclosure.downstreamSearchService}
                </BodyText>

                <BodyText>
                  {t('webSearch.dataSentLabel')}: {webSearchDisclosure.dataSent.query}{' '}
                  {webSearchDisclosure.dataSent.conversationContext}
                </BodyText>

                <BodyText>
                  {t('webSearch.costLabel')}: {webSearchDisclosure.costBasis}
                </BodyText>

                <BodyText>
                  {t('webSearch.retentionLabel')}: {webSearchDisclosure.retention}
                </BodyText>

                <BodyText>
                  {t('webSearch.scopeLabel')}: {webSearchDisclosure.scope.permission} ·{' '}
                  {webSearchDisclosure.scope.tool} · {webSearchDisclosure.scope.providerToolType}
                </BodyText>

                <BodyText>
                  {t('webSearch.boundsLabel')}: {t('webSearch.boundsValue')} (
                  {webSearchDisclosure.bounds.providerRequestCap.field}=
                  {String(webSearchDisclosure.bounds.providerRequestCap.value)} ·{' '}
                  {String(webSearchDisclosure.bounds.maxToolCallsPerTurn)} calls ·{' '}
                  {String(webSearchDisclosure.bounds.maxWallClockMs / 1000)}s ·{' '}
                  {String(webSearchDisclosure.bounds.maxResponseBytes)} B ·{' '}
                  {String(webSearchDisclosure.bounds.maxQueryChars)} chars ·{' '}
                  {String(webSearchDisclosure.bounds.maxSources)} sources)
                </BodyText>

                <View style={styles.row}>
                  <PrimaryButton
                    label={t('webSearch.confirm')}

                    onPress={confirmWebSearchConsent}
                  />

                  <SecondaryButton
                    label={t('webSearch.cancel')}

                    onPress={cancelWebSearchConsent}
                  />
                </View>
              </View>
            ) : null}

            {pendingDestinationChange === null ? null : (
              <View style={styles.stack} accessibilityRole="alert">
                <BodyText>
                  {pendingDestinationChange.reason === 'resend-files'
                    ? t('chat.resendFilesTitle')
                    : t('chat.destinationChangeTitle')}
                </BodyText>

                <AlertText>
                  {pendingDestinationChange.reason === 'resend-files'
                    ? t('chat.resendFilesNotice')
                    : t('chat.destinationChangeNotice')}
                </AlertText>

                {pendingDestinationChange.resendFiles.length === 0 ? null : (
                  <View style={styles.stack} accessibilityLabel={t('chat.resendFilesList')}>
                    <BodyText>{t('chat.resendFilesList')}:</BodyText>

                    {pendingDestinationChange.resendFiles.map((file) => (
                      <BodyText key={file.attachmentId} muted>
                        {file.filename} · {file.mimeType} · {String(file.byteLength)} B
                      </BodyText>
                    ))}

                    <BodyText muted>
                      {t('chat.resendDestination')}: {pendingDestinationChange.destinationLabel}
                    </BodyText>

                    <BodyText muted>
                      {t('chat.resendCost')}: ~
                      {String(pendingDestinationChange.resendEstimatedTokens)} tokens ·{' '}
                      {String(pendingDestinationChange.resendTotalBytes)} B
                    </BodyText>
                  </View>
                )}

                <BodyText muted>
                  {t('chat.destinationChangeFrom')}:{' '}
                  {pendingDestinationChange.fromLabel ?? t('chat.destinationChangeNone')}
                </BodyText>

                <BodyText muted>
                  {t('chat.destinationChangeTo')}: {pendingDestinationChange.toLabel ?? '-'}
                </BodyText>

                <BodyText muted>
                  {t('chat.destinationChangeHistory')}:{' '}
                  {String(pendingDestinationChange.historyCount)} ·{' '}
                  {t('chat.destinationChangeIncluded')}
                </BodyText>

                <BodyText muted>
                  {t('chat.destinationChangeFiles')}:{' '}
                  {pendingDestinationChange.fileCount > 0
                    ? `${String(pendingDestinationChange.fileCount)} · ${t('attachments.included')}`
                    : t('chat.destinationChangeNone')}
                </BodyText>

                <BodyText muted>
                  {t('chat.destinationChangeMemory')}:{' '}
                  {pendingDestinationChange.memoryIncluded
                    ? t('chat.destinationChangeIncluded')
                    : t('chat.destinationChangeOff')}
                </BodyText>

                <View style={styles.row}>
                  <PrimaryButton
                    label={
                      pendingDestinationChange.reason === 'resend-files'
                        ? t('chat.resendConfirm')
                        : t('chat.destinationChangeConfirm')
                    }

                    onPress={confirmDestinationChange}
                  />

                  <SecondaryButton
                    label={
                      pendingDestinationChange.reason === 'resend-files'
                        ? t('chat.resendCancel')
                        : t('chat.destinationChangeCancel')
                    }

                    onPress={() => {
                      setPendingDestinationChange(null);
                    }}
                  />
                </View>
              </View>
            )}

            {streaming ? <StatusText>{t('chat.streaming')}</StatusText> : null}

            {transcript.partial ? <BodyText muted>{t('chat.partial')}</BodyText> : null}

            {transcript.phase === 'stopped' ? <StatusText>{t('chat.stopped')}</StatusText> : null}

            {transcript.error === null ? null : (
              <AlertText>{t(transportErrorKey(transcript.error))}</AlertText>
            )}

            {webSearchAuditErrorKey === null ? null : (
              <AlertText>{t(webSearchAuditErrorKey)}</AlertText>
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
                  }).catch((error: unknown) => {
                    setErrorKey(mobileErrorMessageKey(error));
                  });
                }
              }}
            />

            {thinkingResetNotice ? (
              <BodyText muted>{t('picker.thinkingResetNotice')}</BodyText>
            ) : null}
          </Panel>

          {historicalAttachments.length === 0 ? null : (
            <Panel>
              <BodyText muted>{t('attachments.historicalTitle')}</BodyText>

              {historicalAttachments.map((item) => (
                <View key={item.reference.attachmentId} style={styles.stack}>
                  <BodyText>
                    {item.reference.format === 'pdf' ? 'PDF' : 'JPEG'} · {item.reference.filename} ·{' '}
                    {item.reference.mimeType}
                  </BodyText>

                  {item.blockedCode === null ? null : (
                    <AlertText>
                      {t('attachments.blocked')} · {t(attachmentRejectionKey(item.blockedCode))}
                    </AlertText>
                  )}

                  {item.blockedCode === null ? null : (
                    <BodyText muted>{t('attachments.changeModelHint')}</BodyText>
                  )}

                  <View style={styles.row}>
                    {item.blockedCode === 'model-unsupported' ||
                    item.blockedCode === 'protocol-unsupported' ? (
                      <SecondaryButton
                        label={t('attachments.changeModel')}

                        onPress={() => {
                          void AccessibilityInfo.announceForAccessibility(
                            t('attachments.changeModelHint'),
                          );
                        }}
                      />
                    ) : null}

                    {item.state === 'removed' ? null : (
                      <DangerButton
                        label={`${t('attachments.remove')}: ${item.reference.filename}`}

                        onPress={() => {
                          void handleRemoveHistoricalAttachment(item.reference);
                        }}
                      />
                    )}
                  </View>
                </View>
              ))}
            </Panel>
          )}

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

                  editable={true}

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

              <AttachmentTray
                tray={tray}

                destination={
                  readiness?.state === 'ready'
                    ? `${readiness.target.origin} · ${readiness.target.provider.name}`
                    : null
                }

                disabled={busy || streaming}

                incognito={incognito}

                onPick={() => {
                  void handlePickAttachments();
                }}

                onRemove={(attachmentId) => {
                  void handleRemoveAttachment(attachmentId);
                }}

                onToggleIncluded={handleToggleAttachmentIncluded}

                onChangeModel={() => {
                  void AccessibilityInfo.announceForAccessibility(t('attachments.changeModelHint'));
                }}
              />

              <View style={styles.row}>
                <PrimaryButton
                  label={t('chat.send')}

                  disabled={!canSend(transcript)}

                  onPress={handleSend}
                />

                <SecondaryButton
                  label={t('chat.stop')}

                  disabled={!canStop(transcript)}

                  onPress={handleStop}
                />

                <SecondaryButton
                  label={
                    webSearchGrant !== null
                      ? `${t('webSearch.control')} · ${t('webSearch.enabledForTurn')}`
                      : t('webSearch.control')
                  }

                  disabled={webSearchControlDisabled}

                  onPress={handleToggleWebSearch}
                />

                {transcript.retryAvailable ? (
                  <SecondaryButton label={t('chat.retry')} onPress={handleRetry} />
                ) : null}
              </View>

              {webSearchDisplayedNotice === null ? null : (
                <StatusText>{t(webSearchDisplayedNotice)}</StatusText>
              )}
            </Panel>
          </KeyboardAvoidingView>

          {incognito || payload === null ? null : (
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

          {opened === null ? null : (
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
          )}

          {workspace !== null && !incognito && opened !== null
            ? (() => {
                const destinations = workspace.document.projects.filter(
                  (project) => project.id !== sessionProjectId && !project.archived,
                );

                if (destinations.length === 0) {
                  return null;
                }

                return (
                  <Panel>
                    <Heading level={2}>{t('project.moveSession')}</Heading>

                    <BodyText muted>{t('project.sessionMoveHint')}</BodyText>

                    <View style={styles.row}>
                      {destinations.map((project) => (
                        <SecondaryButton
                          key={project.id}

                          label={project.name}

                          disabled={busy}

                          style={moveDestination === project.id ? styles.selectedOption : undefined}

                          onPress={() => {
                            setMoveDestination(project.id);
                          }}
                        />
                      ))}
                    </View>

                    <PrimaryButton
                      label={t('project.moveSessionAction')}

                      disabled={busy || moveDestination.length === 0}

                      onPress={handleMoveSession}
                    />
                  </Panel>
                );
              })()
            : null}
        </>
      }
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
