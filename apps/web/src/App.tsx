/**
 * Web shell root.
 *
 * Boots the Web composition (IndexedDB store + WebCrypto + passphrase vault),
 * gates the product behind the vault, and routes between the workspace manager
 * and the chat scaffold. It owns no persistence logic: every read and write
 * goes through the ports composed in `lib/storage.ts`.
 */
import { useCallback, useEffect, useState, type CSSProperties } from 'react';
import { t, type MessageKey, type WorkspaceDocument } from '@pi-mobile/core';
import type { StoredWorkspace, VaultState } from '@pi-mobile/storage';

import { errorMessageKey } from './lib/errors.js';
import { createWebStorage, newId, type WebStorage } from './lib/storage.js';
import { buildWorkspaceDocument, type WorkspaceFormValues } from './lib/workspace.js';
import { ChatScreen } from './screens/ChatScreen.js';
import { MemoryScreen } from './screens/MemoryScreen.js';
import { ProvidersScreen } from './screens/ProvidersScreen.js';
import { VaultScreen } from './screens/VaultScreen.js';
import { WorkspaceScreen } from './screens/WorkspaceScreen.js';
import { tokenVariables } from './tokens.js';
import './styles.css';

export function App() {
  const [storage, setStorage] = useState<WebStorage | null>(null);
  const [vaultState, setVaultState] = useState<VaultState>('new');
  const [workspaces, setWorkspaces] = useState<readonly StoredWorkspace[]>([]);
  const [chatWorkspaceId, setChatWorkspaceId] = useState<string | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [providersOpen, setProvidersOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);
  const [bootFailed, setBootFailed] = useState(false);

  useEffect(() => {
    let disposed = false;
    let created: WebStorage | undefined;
    createWebStorage()
      .then((webStorage) => {
        created = webStorage;
        if (disposed) {
          webStorage.close();
          return;
        }
        setStorage(webStorage);
        setVaultState(webStorage.vault.state);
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
    setWorkspaces(await storage.store.list());
  }, [storage]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked') {
      void reloadWorkspaces().catch(() => {
        setErrorKey('error.generic');
      });
    }
  }, [storage, vaultState, reloadWorkspaces]);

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
      setVaultState('unlocked');
    } finally {
      setBusy(false);
    }
  }

  async function handleResetVault(): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    try {
      await storage.resetEverything();
      const fresh = await createWebStorage();
      setStorage(fresh);
      setVaultState(fresh.vault.state);
      setWorkspaces([]);
      setChatWorkspaceId(null);
      setMemoryOpen(false);
      setProvidersOpen(false);
      setErrorKey(null);
      setStatusKey(null);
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
      await storage.store.create(buildWorkspaceDocument({ workspaceId: newId(), values }));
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
      const document = buildWorkspaceDocument({
        workspaceId: workspace.document.workspace_id,
        values,
        base: workspace.document,
      });
      await storage.store.update(document, workspace.revision);
      await reloadWorkspaces();
      setStatusKey('workspace.saved');
    } catch (error) {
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
        setMemoryOpen(false);
      }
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
    setMemoryOpen(false);
    setChatWorkspaceId(null);
    void reloadWorkspaces().catch(() => {
      setErrorKey('error.generic');
    });
  }

  async function handleSaveWorkspaceDocument(document: WorkspaceDocument): Promise<void> {
    if (storage === null) {
      return;
    }
    const current = workspaces.find(
      (workspace) => workspace.document.workspace_id === document.workspace_id,
    );
    if (current === undefined) {
      throw new Error(`unknown workspace: ${document.workspace_id}`);
    }
    try {
      await storage.store.update(document, current.revision);
      await reloadWorkspaces();
    } catch (error) {
      setErrorKey(errorMessageKey(error));
      throw error;
    }
  }

  const chatWorkspace =
    workspaces.find((workspace) => workspace.document.workspace_id === chatWorkspaceId) ?? null;

  let content;
  if (bootFailed) {
    content = (
      <p className="alert" role="alert">
        {t('error.storageUnavailable')}
      </p>
    );
  } else if (storage === null) {
    content = <div className="centered" aria-busy="true" />;
  } else if (vaultState !== 'unlocked') {
    content = (
      <VaultScreen
        state={vaultState === 'new' ? 'new' : 'locked'}
        busy={busy}
        onCreate={handleCreateVault}
        onUnlock={handleUnlockVault}
        onReset={handleResetVault}
      />
    );
  } else if (providersOpen) {
    content = (
      <ProvidersScreen
        storage={storage}
        onBack={() => {
          setProvidersOpen(false);
        }}
      />
    );
  } else if (memoryOpen && chatWorkspace !== null) {
    content = (
      <MemoryScreen
        workspace={chatWorkspace}
        repository={storage.store}
        onBack={() => {
          setMemoryOpen(false);
        }}
      />
    );
  } else if (chatWorkspace !== null) {
    content = (
      <ChatScreen
        workspace={chatWorkspace}
        repository={storage.store}
        memoryRepository={storage.store}
        catalogRepository={storage.store.providerCatalog}
        secrets={storage.secretSources}
        transport={storage.transport}
        onSaveWorkspace={handleSaveWorkspaceDocument}
        onOpenMemory={() => {
          setMemoryOpen(true);
        }}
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
          setChatWorkspaceId(workspace.document.workspace_id);
        }}
      />
    );
  }

  return (
    <div className="app" style={tokenVariables() as CSSProperties}>
      <header className="app-header">
        <h1 className="app-title">Pi-Mobile</h1>
        {vaultState === 'unlocked' ? (
          <button
            className="button button-small"
            type="button"
            aria-pressed={providersOpen}
            onClick={() => {
              setProvidersOpen((open) => !open);
            }}
          >
            {providersOpen ? t('providers.back') : t('providers.open')}
          </button>
        ) : null}
      </header>
      <main className="stack grow">{content}</main>
    </div>
  );
}
