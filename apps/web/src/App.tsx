/**
 * Web shell root.
 *
 * Boots the Web composition (IndexedDB store + WebCrypto + passphrase vault)
 * and gates the product behind the vault. It owns no persistence logic:
 * every read and write goes through the ports composed in `lib/storage.ts`.
 *
 * The unlocked app is a PERSISTENT CHAT SHELL (task 3.2): once a workspace
 * is open, the chat stays mounted while the dismissible Settings, Providers,
 * Memory and search surfaces open on top of it as labelled dialog sheets —
 * route, focus, draft, reading position and any in-flight turn survive
 * opening and closing a sheet. Back/Escape unwinds top sheet → drawer →
 * screen with focus returned to the triggering control.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  patchWorkspaceDocument,
  selectProject,
  t,
  workspaceDocumentFromForm,
  type MessageKey,
  type WorkspaceFieldPatch,
  type WorkspaceFormValues,
} from '@pi-mobile/core';
import type { StoredWorkspace, VaultState } from '@pi-mobile/storage';

import { errorMessageKey } from './lib/errors.js';
import {
  clearExplicitLockMarker,
  createWebStorage,
  newId,
  readExplicitLockMarker,
  writeExplicitLockMarker,
  type WebBoot,
  type WebStorage,
} from './lib/storage.js';
import { ChatScreen, type ChatDraftStore } from './screens/ChatScreen.js';
import { MemoryScreen } from './screens/MemoryScreen.js';
import { ProvidersScreen } from './screens/ProvidersScreen.js';
import { SearchPanel } from './screens/SearchPanel.js';
import { SupportScreen } from './screens/SupportScreen.js';
import { TransferScreen } from './screens/TransferScreen.js';
import { TemporaryChat } from './screens/TemporaryChat.js';
import { VaultScreen } from './screens/VaultScreen.js';
import { WorkspaceScreen } from './screens/WorkspaceScreen.js';
import { PwaUpdatePrompt } from './components/PwaUpdatePrompt.js';
import { Sheet } from './components/Sheet.js';
import './styles.css';

/** One open dialog sheet: what it is and which control opened it. */
interface OverlayEntry {
  readonly kind: 'settings' | 'providers' | 'memory' | 'search' | 'support' | 'transfer';
  readonly trigger: HTMLElement | null;
}

export function App() {
  const [storage, setStorage] = useState<WebStorage | null>(null);
  const [vaultState, setVaultState] = useState<VaultState>('new');
  const [workspaces, setWorkspaces] = useState<readonly StoredWorkspace[]>([]);
  const [chatWorkspaceId, setChatWorkspaceId] = useState<string | null>(null);
  // A chosen local-search result the open chat must load (the chat keeps the
  // row-13 open-session/draft behavior; this only routes the selection).
  const [pendingSession, setPendingSession] = useState<{
    readonly workspaceId: string;
    readonly sessionId: string;
  } | null>(null);
  const [railOpen, setRailOpen] = useState(true);
  // Dialog sheets are a STACK: Settings can open Providers on top; closing
  // the top sheet returns to the one below with focus restored.
  const [overlays, setOverlays] = useState<readonly OverlayEntry[]>([]);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);
  const [bootFailed, setBootFailed] = useState(false);
  const [boot, setBoot] = useState<WebBoot | null>(null);
  const [temporaryMode, setTemporaryMode] = useState(false);
  const [recoveryMode, setRecoveryMode] = useState(false);
  const [historyLocked, setHistoryLocked] = useState(false);
  const [confirmClearLocalData, setConfirmClearLocalData] = useState(false);
  const lockEpochRef = useRef(0);

  /**
   * Composer drafts held by the shell owner, not by the chat screen: a
   * vault lock clears them all, and a confirmed incognito discard clears
   * the incognito slot. They live in memory only — never in storage.
   */
  const draftsRef = useRef(new Map<string, string>());
  const incognitoDraftRef = useRef('');
  const chatDrafts = useMemo<ChatDraftStore>(
    () => ({
      readChat: (workspaceId) => draftsRef.current.get(workspaceId) ?? '',
      writeChat: (workspaceId, text) => {
        draftsRef.current.set(workspaceId, text);
      },
      readIncognito: () => incognitoDraftRef.current,
      writeIncognito: (text) => {
        incognitoDraftRef.current = text;
      },
    }),
    [],
  );

  // A vault lock (or reload into the locked screen) clears every unsent
  // draft: nothing decrypted or half-typed survives leaving the unlocked vault.
  useEffect(() => {
    if (vaultState !== 'unlocked') {
      draftsRef.current.clear();
      incognitoDraftRef.current = '';
      setOverlays([]);
    }
  }, [vaultState]);

  useEffect(() => {
    let disposed = false;
    let created: WebStorage | undefined;
    createWebStorage({ explicitlyLocked: readExplicitLockMarker() })
      .then(async (webStorage) => {
        created = webStorage;
        if (disposed) {
          webStorage.close();
          return;
        }
        const bootInfo = webStorage.boot;
        let initialWorkspaces: readonly StoredWorkspace[] = [];
        if (bootInfo.origin === 'history' && webStorage.vault.state === 'unlocked') {
          try {
            initialWorkspaces = await webStorage.store.list();
          } catch {
            initialWorkspaces = [];
          }
        }
        if (disposed) {
          webStorage.close();
          return;
        }
        setStorage(webStorage);
        setBoot(bootInfo);
        setVaultState(webStorage.vault.state);
        setWorkspaces(initialWorkspaces);
        setHistoryLocked(bootInfo.origin === 'history-locked');
        if (
          bootInfo.decision.kind === 'recovery' ||
          (bootInfo.decision.kind === 'unavailable' && bootInfo.origin === 'recovery')
        ) {
          setRecoveryMode(true);
        } else if (bootInfo.origin === 'history' && bootInfo.activeWorkspaceId !== null) {
          setChatWorkspaceId(bootInfo.activeWorkspaceId);
        }
      })
      .catch(() => {
        if (!disposed) {
          setBootFailed(true);
        }
      });
    return () => {
      disposed = true;
      created?.close();
    };
  }, []);

  const reloadWorkspaces = useCallback(async (): Promise<void> => {
    if (storage === null) {
      return;
    }
    const epoch = lockEpochRef.current;
    const loaded = await storage.store.list();
    if (epoch !== lockEpochRef.current) {
      return;
    }
    setWorkspaces(loaded);
  }, [storage]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked') {
      void reloadWorkspaces().catch(() => {
        setErrorKey('error.generic');
      });
    }
  }, [storage, vaultState, reloadWorkspaces]);

  // --- Dialog-sheet stack: open, close, and focus return. -----------------
  const openOverlay = useCallback(
    (kind: OverlayEntry['kind'], trigger: HTMLElement | null): void => {
      setOverlays((current) => [...current, { kind, trigger }]);
    },
    [],
  );
  const closeTopOverlay = useCallback((): void => {
    setOverlays((current) => {
      const top = current.at(-1);
      if (top !== undefined && top.trigger !== null && top.trigger.isConnected) {
        // Return focus to the control that opened the closed sheet.
        requestAnimationFrame(() => {
          top.trigger?.focus();
        });
      }
      return current.slice(0, -1);
    });
  }, []);

  async function handleCreateVault(passphrase: string): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    try {
      // The vault port takes one options object; the implementation reads the
      // exact confirmation from it when no second argument is available.
      const options = { keySource: 'passphrase' as const, passphrase, confirmation: passphrase };
      await storage.vault.create(options);
      setVaultState('unlocked');
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockVault(passphrase: string): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    try {
      await storage.vault.unlock({ keySource: 'passphrase', passphrase });
      clearExplicitLockMarker();
      setRecoveryMode(false);
      setHistoryLocked(false);
      setVaultState('unlocked');
    } finally {
      setBusy(false);
    }
  }

  async function handleUnlockHistory(): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      clearExplicitLockMarker();
      const opened = await storage.unlockHistory();
      const loaded = await storage.store.list();
      lockEpochRef.current += 1;
      setVaultState('unlocked');
      setHistoryLocked(false);
      setRecoveryMode(false);
      setWorkspaces(loaded);
      setChatWorkspaceId(opened.activeWorkspaceId);
      setBoot((current) =>
        current === null
          ? current
          : {
              ...current,
              origin: 'history',
              decision: {
                ...current.decision,
                kind: 'returning',
                reason: 'active-workspace',
                autoUnlock: true,
                openBlankDraft: true,
                showUnlock: false,
              },
              activeWorkspaceId: opened.activeWorkspaceId,
              activeProjectId: opened.activeProjectId,
            },
      );
    } finally {
      setBusy(false);
    }
  }

  function handleLock(): void {
    if (storage === null) {
      return;
    }
    // Invalidate the vault before React unmounts the chat. The chat cleanup
    // aborts its controller and discards the turn identity; session-only
    // plaintext slots are zeroized here as well.
    lockEpochRef.current += 1;
    storage.lock();
    if (boot?.origin === 'history') {
      writeExplicitLockMarker();
      setHistoryLocked(true);
    }
    draftsRef.current.clear();
    incognitoDraftRef.current = '';
    setVaultState('locked');
    setWorkspaces([]);
    setChatWorkspaceId(null);
    setPendingSession(null);
    setOverlays([]);
    setConfirmClearLocalData(false);
    setErrorKey(null);
    setStatusKey(null);
  }

  async function handleResetVault(): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    try {
      storage.lock();
      draftsRef.current.clear();
      incognitoDraftRef.current = '';
      await storage.resetEverything();
      clearExplicitLockMarker();
      const fresh = await createWebStorage();
      setStorage(fresh);
      setBoot(fresh.boot);
      setVaultState(fresh.vault.state);
      setWorkspaces([]);
      setChatWorkspaceId(fresh.boot.activeWorkspaceId);
      setHistoryLocked(false);
      setRecoveryMode(false);
      setTemporaryMode(false);
      setPendingSession(null);
      setOverlays([]);
      setErrorKey(null);
      setStatusKey(null);
      setConfirmClearLocalData(false);
    } catch {
      // A refused/blocked reset never replaces data: reload the intact state
      // from disk and surface the failure.
      try {
        const reopened = await createWebStorage({ explicitlyLocked: false });
        setStorage(reopened);
        setBoot(reopened.boot);
        setVaultState(reopened.vault.state);
        setWorkspaces(reopened.boot.origin === 'history' ? await reopened.store.list() : []);
        setChatWorkspaceId(reopened.boot.activeWorkspaceId);
        setHistoryLocked(reopened.boot.origin === 'history-locked');
      } catch {
        setRecoveryMode(true);
      }
      setErrorKey('error.generic');
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateWorkspace(values: WorkspaceFormValues): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      await storage.store.create(workspaceDocumentFromForm({ workspaceId: newId(), values }));
      await reloadWorkspaces();
      setStatusKey('workspace.saved');
    } catch (error) {
      setErrorKey(errorMessageKey(error));
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateWorkspace(
    workspace: StoredWorkspace,
    values: WorkspaceFormValues,
  ): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      const document = workspaceDocumentFromForm({
        workspaceId: workspace.document.workspace_id,
        values,
        base: workspace.document,
      });
      await storage.store.update(document, workspace.revision);
      await reloadWorkspaces();
      setStatusKey('workspace.saved');
    } catch (error) {
      // A real conflict (or any write failure) resyncs the list first, so a
      // Retry operates against the newer revision, and surfaces the mapped
      // reload-and-retry notice instead of silently clobbering.
      await reloadWorkspaces().catch(() => undefined);
      setErrorKey(errorMessageKey(error));
      throw error;
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteWorkspace(workspace: StoredWorkspace): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      await storage.store.delete(workspace.document.workspace_id, workspace.revision);
      if (chatWorkspaceId === workspace.document.workspace_id) {
        setChatWorkspaceId(null);
        setOverlays([]);
      }
      setPendingSession(null);
      await reloadWorkspaces();
      setStatusKey('workspace.deleted');
    } catch (error) {
      setErrorKey(errorMessageKey(error));
      throw error;
    } finally {
      setBusy(false);
    }
  }

  function handleBackToWorkspaces(): void {
    setOverlays([]);
    setChatWorkspaceId(null);
    setPendingSession(null);
    void reloadWorkspaces().catch(() => {
      setErrorKey('error.generic');
    });
  }

  /**
   * Apply a narrow patch (rename / model choice) to one workspace.
   *
   * The write starts from a validated RE-READ of the current document, so a
   * session mutation that raised the workspace revision since the shell last
   * refreshed neither clobbers the newer state nor fails with a stale-
   * revision conflict: the patch changes only its named fields and carries
   * every other field and the complete session index. A lost race against a
   * truly concurrent writer still returns `Conflict` from the store; the list
   * resyncs and the caller surfaces the reload-and-retry notice.
   */
  const patchWorkspace = useCallback(
    async (workspaceId: string, patch: WorkspaceFieldPatch): Promise<void> => {
      if (storage === null) {
        throw new Error('storage is not ready');
      }
      try {
        const fresh = await storage.store.get(workspaceId);
        await storage.store.update(patchWorkspaceDocument(fresh.document, patch), fresh.revision);
      } catch (error) {
        await reloadWorkspaces().catch(() => undefined);
        throw error;
      }
      await reloadWorkspaces();
    },
    [storage, reloadWorkspaces],
  );

  /** Workspace/session mutations changed the document: resync the shell list. */
  const handleWorkspaceChanged = useCallback(async (): Promise<void> => {
    try {
      await reloadWorkspaces();
    } catch {
      setErrorKey('error.generic');
    }
  }, [reloadWorkspaces]);

  const chatWorkspace =
    workspaces.find((workspace) => workspace.document.workspace_id === chatWorkspaceId) ?? null;

  // Advanced destination (one level below the rail): leave the chat and go
  // to the workspace manager. Unsent drafts stay in the shell's draft store.
  const goToWorkspaces = useCallback((): void => {
    setOverlays([]);
    setChatWorkspaceId(null);
    setPendingSession(null);
    void reloadWorkspaces().catch(() => {
      setErrorKey('error.generic');
    });
  }, [reloadWorkspaces]);

  let content;
  if (temporaryMode) {
    content = (
      <div className="stack">
        <TemporaryChat />
      </div>
    );
  } else if (bootFailed) {
    content = (
      <div className="centered">
        <section className="panel panel-narrow stack" aria-labelledby="boot-failed-title">
          <h2 id="boot-failed-title" className="panel-title">
            {t('boot.recoveryTitle')}
          </h2>
          <p className="alert" role="alert">
            {t('error.storageUnavailable')}
          </p>
          <p className="notice">{t('boot.temporaryWarning')}</p>
          <button
            className="button button-primary"
            type="button"
            onClick={() => {
              setTemporaryMode(true);
            }}
          >
            {t('boot.temporaryOpen')}
          </button>
        </section>
      </div>
    );
  } else if (storage === null) {
    content = <div className="centered" aria-busy="true" />;
  } else if (recoveryMode && vaultState !== 'unlocked') {
    content = (
      <div className="centered">
        <section className="panel panel-narrow stack" aria-labelledby="recovery-title">
          <h2 id="recovery-title" className="panel-title">
            {t('boot.recoveryTitle')}
          </h2>
          <p className="notice">{t('boot.recoveryHint')}</p>
          <p className="notice">{t('boot.temporaryWarning')}</p>
          <button
            className="button button-primary"
            type="button"
            onClick={() => {
              setTemporaryMode(true);
            }}
          >
            {t('boot.temporaryOpen')}
          </button>
        </section>
      </div>
    );
  } else if (vaultState !== 'unlocked') {
    content = (
      <VaultScreen
        state={vaultState === 'new' ? 'new' : 'locked'}
        busy={busy}
        onCreate={handleCreateVault}
        onUnlock={handleUnlockVault}
        onReset={handleResetVault}
        historyLocked={historyLocked}
        onUnlockHistory={handleUnlockHistory}
        onTemporary={
          boot?.origin === 'protected' || boot?.decision.showTemporaryChat === true
            ? () => {
                setTemporaryMode(true);
              }
            : undefined
        }
      />
    );
  } else if (chatWorkspace !== null) {
    // The persistent chat: it stays MOUNTED while any sheet below is open.
    // Keyed by workspace so opening a search result in ANOTHER workspace
    // starts that workspace's own chat state (drafts live in the shell's
    // draft store and survive the switch exactly as before).
    content = (
      <ChatScreen
        key={chatWorkspace.document.workspace_id}
        workspace={chatWorkspace}
        pendingSession={pendingSession}
        onPendingSessionHandled={() => {
          setPendingSession(null);
        }}
        repository={storage.store}
        attachmentRepository={storage.store.attachments}
        searchAuditRepository={storage.store.searchAudits}
        workspaceRepository={storage.store}
        memoryRepository={storage.store}
        catalogRepository={storage.store.providerCatalog}
        secrets={storage.secretSources}
        transport={storage.transport}
        drafts={chatDrafts}
        onPatchWorkspace={(patch) => {
          if (chatWorkspace === null) {
            throw new Error('the chat workspace is gone');
          }
          return patchWorkspace(chatWorkspace.document.workspace_id, patch);
        }}
        onWorkspaceChanged={handleWorkspaceChanged}
        onOpenMemory={() => {
          openOverlay('memory', document.activeElement as HTMLElement | null);
        }}
        onOpenSettings={(trigger) => {
          openOverlay('settings', trigger);
        }}
        onOpenSearch={(trigger) => {
          openOverlay('search', trigger);
        }}
        onOpenProviders={() => {
          openOverlay('providers', document.activeElement as HTMLElement | null);
        }}
        railOpen={railOpen}
        onRailOpenChange={setRailOpen}
        overlayOpen={overlays.length > 0}
        onBack={handleBackToWorkspaces}
      />
    );
  } else {
    content = (
      <WorkspaceScreen
        workspaces={workspaces}
        busy={busy}
        errorKey={errorKey}
        statusKey={statusKey}
        onCreate={handleCreateWorkspace}
        onUpdate={handleUpdateWorkspace}
        onDelete={handleDeleteWorkspace}
        onOpen={(workspace) => {
          setRailOpen(true);
          setChatWorkspaceId(workspace.document.workspace_id);
        }}
      />
    );
  }

  return (
    <div className="app">
      <header className="app-header">
        <h1 className="app-title">Pi-Mobile</h1>
        {vaultState === 'unlocked' ? (
          <div className="row">
            <button
              className="button button-small"
              type="button"
              onClick={(event) => {
                openOverlay('settings', event.currentTarget);
              }}
            >
              {t('privacy.open')}
            </button>
            <button
              className="button button-small"
              type="button"
              aria-expanded={overlays.some((overlay) => overlay.kind === 'providers')}
              onClick={(event) => {
                openOverlay('providers', event.currentTarget);
              }}
            >
              {t('providers.open')}
            </button>
          </div>
        ) : null}
      </header>
      <PwaUpdatePrompt />
      <main className="stack grow app-main">
        {/*
         * While a modal sheet is open the background chat is `inert` and
         * aria-hidden — the standard modal pattern (and what keeps the
         * background out of screen-reader and role queries). `inert` pauses
         * interaction ONLY: the chat stays MOUNTED, so route, focus owner,
         * draft, scroll position and any in-flight turn are untouched.
         */}
        <div
          className="app-content stack grow"
          aria-hidden={overlays.length > 0}
          inert={overlays.length > 0}
        >
          {content}
        </div>

        {/* Dismissible dialog sheets — the chat above them never unmounts. */}
        {overlays.map((overlay, index) =>
          overlay.kind === 'settings' ? (
            <Sheet
              key={`settings-${String(index)}`}
              title={t('shell.settings')}
              onClose={closeTopOverlay}
            >
              <div className="stack">
                <button
                  className="button"
                  type="button"
                  onClick={(event) => {
                    openOverlay('providers', event.currentTarget);
                  }}
                >
                  {t('providers.title')}
                </button>
                {chatWorkspace !== null ? (
                  <button
                    className="button"
                    type="button"
                    onClick={(event) => {
                      openOverlay('memory', event.currentTarget);
                    }}
                  >
                    {t('memory.title')}
                  </button>
                ) : null}
                <p className="notice">{t('boot.savedInBrowser')}</p>
                <button className="button" type="button" onClick={goToWorkspaces}>
                  {t('shell.workspaces')}
                </button>
                <button className="button" type="button" onClick={handleLock} disabled={busy}>
                  {t('vault.lock')}
                </button>
                <p className="notice">{t('vault.lockHint')}</p>
                <button
                  className="button button-danger"
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    setConfirmClearLocalData(true);
                  }}
                >
                  {t('vault.clearLocalData')}
                </button>
                {confirmClearLocalData ? (
                  <div className="stack" role="group" aria-label={t('vault.clearLocalData')}>
                    <p className="alert">{t('vault.clearLocalDataConfirm')}</p>
                    <div className="row">
                      <button
                        className="button button-danger"
                        type="button"
                        disabled={busy}
                        onClick={() => void handleResetVault()}
                      >
                        {t('common.confirm')}
                      </button>
                      <button
                        className="button"
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          setConfirmClearLocalData(false);
                        }}
                      >
                        {t('common.cancel')}
                      </button>
                    </div>
                  </div>
                ) : null}
                <button
                  className="button"
                  type="button"
                  onClick={(event) => {
                    openOverlay('support', event.currentTarget);
                  }}
                >
                  {t('support.title')}
                </button>
                <div className="field">
                  <span className="field-label">{t('shell.appearance')}</span>
                  <p className="notice">{t('shell.appearanceSystem')}</p>
                </div>
                <button
                  className="button"
                  type="button"
                  onClick={(event) => {
                    openOverlay('transfer', event.currentTarget);
                  }}
                >
                  {t('transfer.open')}
                </button>
              </div>
            </Sheet>
          ) : overlay.kind === 'providers' && storage !== null ? (
            <Sheet
              key={`providers-${String(index)}`}
              title={t('providers.title')}
              hideHeading
              className="sheet-wide"
              onClose={closeTopOverlay}
            >
              <ProvidersScreen storage={storage} onBack={closeTopOverlay} />
            </Sheet>
          ) : overlay.kind === 'memory' && chatWorkspace !== null && storage !== null ? (
            <Sheet
              key={`memory-${String(index)}`}
              title={t('memory.title')}
              hideHeading
              className="sheet-wide"
              onClose={closeTopOverlay}
            >
              <MemoryScreen
                workspace={chatWorkspace}
                repository={storage.store}
                onBack={closeTopOverlay}
              />
            </Sheet>
          ) : overlay.kind === 'support' && storage !== null ? (
            <Sheet
              key={`support-${String(index)}`}
              title={t('support.title')}
              hideHeading
              className="sheet-wide"
              onClose={closeTopOverlay}
            >
              <SupportScreen storage={storage} vaultState={vaultState} onBack={closeTopOverlay} />
            </Sheet>
          ) : overlay.kind === 'transfer' && storage !== null ? (
            <Sheet
              key={`transfer-${String(index)}`}
              title={t('transfer.title')}
              hideHeading
              className="sheet-wide"
              onClose={closeTopOverlay}
            >
              <TransferScreen
                storage={storage}
                workspaces={workspaces}
                activeWorkspaceId={chatWorkspaceId}
                onWorkspacesChanged={reloadWorkspaces}
              />
            </Sheet>
          ) : overlay.kind === 'search' ? (
            <Sheet
              key={`search-${String(index)}`}
              title={t('shell.searchChats')}
              onClose={closeTopOverlay}
            >
              {/* REAL local search (plan step 14): authorized repository data
                  only, bounded and cancellable, nothing decrypted is ever
                  persisted, and this path makes ZERO network requests. */}
              {storage !== null ? (
                <SearchPanel
                  store={storage.store}
                  workspaces={workspaces}
                  currentWorkspaceId={chatWorkspaceId}
                  onOpenResult={(workspaceId, sessionId) => {
                    // Close the sheet (unmounting the panel also cancels and
                    // invalidates any in-flight scan), then open the result
                    // through the SAME session-open path as the chat list.
                    // If the result belongs to another project, select that
                    // project first so identical titles/sessions stay isolated.
                    closeTopOverlay();
                    void (async () => {
                      try {
                        if (storage !== null) {
                          const fresh = await storage.store.get(workspaceId);
                          const entry = fresh.document.sessionIndex.find(
                            (item) => item.id === sessionId,
                          );
                          if (
                            entry !== undefined &&
                            entry.projectId !== fresh.document.lastActiveProjectId
                          ) {
                            const selected = selectProject(fresh.document, entry.projectId);
                            if (selected.ok) {
                              await storage.store.update(selected.document, fresh.revision);
                              await reloadWorkspaces();
                            }
                          }
                        }
                      } catch {
                        setErrorKey('error.generic');
                      }
                      if (chatWorkspaceId !== workspaceId) {
                        setChatWorkspaceId(workspaceId);
                      }
                      setPendingSession({ workspaceId, sessionId });
                    })();
                  }}
                />
              ) : null}
            </Sheet>
          ) : null,
        )}
      </main>
    </div>
  );
}
