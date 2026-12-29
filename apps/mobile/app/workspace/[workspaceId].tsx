/**
 * Workspace detail: the virtual session list plus session creation.
 *
 * Creating a session snapshots the use-case prompt through
 * `createChatSession`, encodes the Pi payload with the F0 codec and writes it
 * through the repository. No shell code writes a session file.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { StyleSheet, Switch, View } from 'react-native';
import {
  activeProjectIdForWorkspace,
  buildMemoryContext,
  chatReadinessNoticeKey,
  createChatSession,
  createProject,
  deleteProject,
  encodeSessionPayload,
  memoryDocumentSource,
  projectErrorKey,
  renameProject,
  resolveChatReadiness,
  resolveMemoryAccess,
  scanMemoryRecords,
  selectProject,
  setProjectArchived,
  t,
  type ChatReadiness,
  type ConfigCatalog,
  type DeleteProjectSessionsChoice,
  type MemoryContext,
  type MessageKey,
  type ProjectOperationResult,
  type UseCaseId,
  type WorkspaceDocument,
} from '@pi-mobile/core';
import type { StoredWorkspace } from '@pi-mobile/storage';

import { ProjectsPanel } from '../../components/ProjectsPanel';
import { SessionList } from '../../components/SessionList';
import { SearchPanel } from '../../components/SearchPanel';
import { mobileErrorMessageKey } from '../../components/Errors';
import { useStorageContext } from '../../components/StorageProvider';
import { UseCaseSelector } from '../../components/UseCaseChip';
import {
  AlertText,
  BodyText,
  Heading,
  Loading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  useAccessibilityFocus,
} from '../../components/Ui';
import { createIncognitoSession } from '../../lib/incognito-store';
import { EMPTY_CATALOG, providerHasSecret } from '../../lib/providers';
import { createId, currentTimestamp } from '../../lib/storage';
import { tokens } from '../../tokens';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function WorkspaceDetailScreen() {
  const params = useLocalSearchParams<{ workspaceId?: string | string[] }>();
  const workspaceId = firstParam(params.workspaceId);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const [workspace, setWorkspace] = useState<StoredWorkspace | null>(null);
  const [useCaseId, setUseCaseId] = useState<UseCaseId>('general');
  const [includeGlobal, setIncludeGlobal] = useState(false);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState(false);
  const [projectBusy, setProjectBusy] = useState(false);
  const [projectError, setProjectError] = useState<MessageKey | null>(null);
  const [projectStatus, setProjectStatus] = useState<MessageKey | null>(null);
  const [showSearch, setShowSearch] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  // Synchronous double-tap guard: a second tap during the fresh
  // workspace/catalog read is dropped before any work starts.
  const creatingRef = useRef(false);
  const headingRef = useAccessibilityFocus<View>(
    `workspace:${workspaceId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const activeProjectId =
    workspace === null
      ? null
      : (activeProjectIdForWorkspace(workspace.document) ?? workspace.document.defaultProjectId);
  const memoryCeiling = workspace?.document.memoryScope ?? 'off';
  const memoryRequest = workspace?.document.memory ?? 'off';
  // "Policy allows" means the request would reach global if explicitly
  // included; the toggle itself still defaults off.
  const globalAllowed = useMemo(
    () =>
      workspace !== null &&
      resolveMemoryAccess({
        config: { memoryScopeCeiling: memoryCeiling },
        workspace: workspace.document,
        requestedScope: memoryRequest,
        includeGlobal: true,
      }).canReadGlobal,
    [workspace, memoryCeiling, memoryRequest],
  );

  const loadWorkspace = useCallback(async (): Promise<void> => {
    if (storage === null || workspaceId === undefined) {
      return;
    }
    setWorkspace(await storage.store.get(workspaceId));
  }, [storage, workspaceId]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked' && workspaceId !== undefined) {
      void loadWorkspace().catch((error: unknown) => {
        setErrorKey(mobileErrorMessageKey(error));
      });
    }
  }, [storage, vaultState, workspaceId, loadWorkspace]);

  /**
   * One bounded memory read for the next chat, against the FRESH workspace
   * document. With global inclusion the refs span every workspace but only
   * global summaries and this workspace's own records are kept; other
   * workspaces' records are decrypted transiently and discarded.
   */
  async function collectMemoryContextFor(
    workspaceId: string,
    document: WorkspaceDocument,
  ): Promise<MemoryContext | null> {
    if (storage === null) {
      return null;
    }
    const access = resolveMemoryAccess({
      config: { memoryScopeCeiling: document.memoryScope },
      workspace: document,
      requestedScope: document.memory ?? 'off',
      includeGlobal,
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

  /**
   * Fresh workspace document and catalog for one creation attempt.
   *
   * A failed catalog read is reported with `null`: nothing is created or
   * changed and the notice says the catalog could not be read. A
   * successfully-empty read (no provider written yet) is the empty catalog.
   */
  async function readFreshDraftSources(workspaceId: string): Promise<{
    workspace: StoredWorkspace;
    catalog: ConfigCatalog;
  } | null> {
    if (storage === null) {
      return null;
    }
    const freshWorkspace = await storage.store.get(workspaceId);
    let storedCatalog;
    try {
      storedCatalog = await storage.store.providerCatalog.get();
    } catch {
      setErrorKey('chat.catalogReadFailed');
      return null;
    }
    return { workspace: freshWorkspace, catalog: storedCatalog?.catalog ?? EMPTY_CATALOG };
  }

  /** The notice a saved-reference/endpoint refusal surfaces, or `null`. */
  function reconnectOrBlockedNotice(candidate: ChatReadiness): MessageKey | null {
    if (candidate.state === 'reconnect' || candidate.state === 'blocked') {
      return chatReadinessNoticeKey(candidate) ?? 'error.generic';
    }
    return null;
  }

  /** Apply one pure project operation against a fresh re-read and persist it. */
  async function applyProjectMutation<T extends { readonly document: WorkspaceDocument }>(
    operation: (fresh: WorkspaceDocument) => ProjectOperationResult<T>,
    options: {
      readonly successKey?: MessageKey;
      readonly deleteSessionIds?: (result: T) => readonly string[];
    } = {},
  ): Promise<void> {
    if (storage === null || workspaceId === undefined || busy) {
      return;
    }
    setProjectBusy(true);
    setProjectError(null);
    setProjectStatus(null);
    try {
      const fresh = await storage.store.get(workspaceId);
      const result = operation(fresh.document);
      if (!result.ok) {
        setProjectError(projectErrorKey(result.error.code));
        return;
      }
      const deletedIds = options.deleteSessionIds?.(result) ?? [];
      if (deletedIds.length > 0) {
        await storage.store.updateWithSessionDeletions(result.document, fresh.revision, deletedIds);
      } else {
        await storage.store.update(result.document, fresh.revision);
      }
      setWorkspace(await storage.store.get(workspaceId));
      setRefreshToken((value) => value + 1);
      if (options.successKey !== undefined) {
        setProjectStatus(options.successKey);
      }
    } catch (error) {
      setProjectError(mobileErrorMessageKey(error));
    } finally {
      setProjectBusy(false);
    }
  }

  function handleCreateProject(name: string): void {
    void applyProjectMutation(
      (fresh) => createProject(fresh, { projectId: createId(), name, select: true }),
      {
        successKey: 'project.created',
      },
    );
  }

  function handleRenameProject(projectId: string, name: string): void {
    void applyProjectMutation((fresh) => renameProject(fresh, projectId, name), {
      successKey: 'project.saved',
    });
  }

  function handleSelectProject(projectId: string): void {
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
      },
    );
  }

  function handleCreateSession(): void {
    if (
      storage === null ||
      workspace === null ||
      workspaceId === undefined ||
      creatingRef.current
    ) {
      return;
    }
    creatingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    void (async () => {
      try {
        const targetWorkspaceId = workspaceId;
        const fresh = await readFreshDraftSources(targetWorkspaceId);
        if (fresh === null) {
          return;
        }
        // The same shared resolver every other consumer uses: an invalid
        // saved reference refuses here, before any write or request.
        const targetProjectId =
          activeProjectIdForWorkspace(fresh.workspace.document) ??
          fresh.workspace.document.defaultProjectId;
        const decision = resolveChatReadiness({
          workspace: fresh.workspace.document,
          catalog: fresh.catalog,
          projectId: targetProjectId,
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
        const sessionId = createId();
        const now = currentTimestamp();
        const memory = await collectMemoryContextFor(targetWorkspaceId, fresh.workspace.document);
        const chat = createChatSession({
          workspace: fresh.workspace.document,
          catalog: fresh.catalog,
          projectId: targetProjectId,
          useCaseId,
          sessionId,
          createdAt: now,
          memory,
        });
        const encoded = encodeSessionPayload(chat.payload);
        if (!encoded.ok) {
          throw new Error('new chat payload could not be encoded');
        }
        await storage.store.createSession({
          workspaceId: targetWorkspaceId,
          sessionId,
          payload: encoded.value,
          now,
          projectId: targetProjectId,
        });
        // The create rewrote the workspace session index and raised its
        // revision: resync from the store, never from the pre-write read.
        setWorkspace(await storage.store.get(targetWorkspaceId));
        setRefreshToken((value) => value + 1);
        router.push(
          `/session/${targetWorkspaceId}/${sessionId}${memory?.truncated === true ? '?memoryTruncated=1' : ''}`,
        );
      } catch (error) {
        setErrorKey(mobileErrorMessageKey(error));
      } finally {
        creatingRef.current = false;
        setBusy(false);
      }
    })();
  }

  /**
   * Start an ephemeral chat: the payload lives in the module-level incognito
   * store, no session row is created and no memory is read. Same fresh-read
   * and shared-resolver check as regular creation; a failed read or a broken
   * saved reference starts nothing.
   */
  function handleIncognitoSession(): void {
    if (
      storage === null ||
      workspace === null ||
      workspaceId === undefined ||
      creatingRef.current
    ) {
      return;
    }
    creatingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    void (async () => {
      try {
        const targetWorkspaceId = workspaceId;
        const fresh = await readFreshDraftSources(targetWorkspaceId);
        if (fresh === null) {
          return;
        }
        const targetProjectId =
          activeProjectIdForWorkspace(fresh.workspace.document) ??
          fresh.workspace.document.defaultProjectId;
        const decision = resolveChatReadiness({
          workspace: fresh.workspace.document,
          catalog: fresh.catalog,
          projectId: targetProjectId,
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
        const sessionId = createId();
        const chat = createChatSession({
          workspace: fresh.workspace.document,
          catalog: fresh.catalog,
          projectId: targetProjectId,
          useCaseId,
          sessionId,
          createdAt: currentTimestamp(),
          incognito: true,
        });
        createIncognitoSession(targetWorkspaceId, chat.payload);
        router.push(`/session/${targetWorkspaceId}/${sessionId}?incognito=1`);
      } catch (error) {
        setErrorKey(mobileErrorMessageKey(error));
      } finally {
        creatingRef.current = false;
        setBusy(false);
      }
    })();
  }

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (workspaceId === undefined) {
    return <Redirect href="/workspace" />;
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{workspace?.document.name ?? t('workspace.select')}</Heading>
        </View>
        <View style={styles.headerActions}>
          <SecondaryButton
            label={t('memory.title')}
            onPress={() => {
              router.push(`/memory?workspaceId=${workspaceId}`);
            }}
          />
          <SecondaryButton
            label={t('privacy.open')}
            onPress={() => {
              router.push('/privacy' as never);
            }}
          />
          <SecondaryButton label={t('common.cancel')} onPress={() => router.back()} />
        </View>
      </View>

      {/* REAL local search (plan step 14): authorized repository data only,
          bounded and cancellable, in-memory decryption only, ZERO network —
          and clearly LOCAL, never a provider web search. */}
      <SecondaryButton
        label={t('shell.searchChats')}
        onPress={() => {
          setShowSearch((current) => !current);
        }}
      />
      {showSearch && storage !== null ? (
        <Panel>
          <SearchPanel
            store={storage.store}
            workspaceId={workspaceId}
            onOpenResult={(sessionId) => {
              router.push(`/session/${workspaceId}/${sessionId}`);
            }}
          />
        </Panel>
      ) : null}

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

      {workspace === null ? (
        <Loading label={t('session.listLabel')} />
      ) : (
        <>
          <Panel>
            <ProjectsPanel
              workspace={workspace.document}
              activeProjectId={activeProjectId ?? workspace.document.defaultProjectId}
              busy={projectBusy || busy}
              errorKey={projectError}
              statusKey={projectStatus}
              onCreate={handleCreateProject}
              onRename={handleRenameProject}
              onSelect={handleSelectProject}
              onSetArchived={handleSetProjectArchived}
              onDelete={handleDeleteProject}
            />
          </Panel>

          <Panel>
            <SessionList
              workspaceId={workspaceId}
              repository={storage!.store}
              activeSessionId={null}
              projectId={activeProjectId ?? workspace.document.defaultProjectId}
              refreshToken={refreshToken}
              onSelect={(sessionId) => {
                router.push(`/session/${workspaceId}/${sessionId}`);
              }}
            />
          </Panel>

          <Panel>
            <Heading level={2}>{t('session.create')}</Heading>
            <BodyText muted>{t('chat.empty')}</BodyText>
            <UseCaseSelector
              value={useCaseId}
              disabled={busy}
              onChange={(id) => {
                setUseCaseId(id);
              }}
            />
            {globalAllowed ? (
              <View style={styles.inline}>
                <BodyText>{t('memory.includeGlobal')}</BodyText>
                <Switch
                  accessibilityLabel={t('memory.includeGlobal')}
                  value={includeGlobal}
                  disabled={busy}
                  onValueChange={setIncludeGlobal}
                />
              </View>
            ) : null}
            <View style={styles.headerActions}>
              <PrimaryButton
                label={t('session.create')}
                busy={busy}
                onPress={handleCreateSession}
              />
              <SecondaryButton
                label={t('chat.incognitoNew')}
                disabled={busy}
                onPress={handleIncognitoSession}
              />
            </View>
            <BodyText muted>{t('chat.incognitoHint')}</BodyText>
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
  headerActions: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: tokens.space.sm,
  },
  inline: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: tokens.space.md,
  },
});
