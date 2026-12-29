/** Manual protection, redacted diagnostics preview and local recovery guidance. */
import { useEffect, useRef, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  previewSupportBundle,
  t,
  type MessageKey,
  type SupportBundleInput,
  type SupportBundlePreview,
} from '@pi-mobile/core';

import { saveSupportBundleToChosenDirectory, type StoredSearchAudit } from '@pi-mobile/storage';

import { mobileErrorMessageKey } from '../components/Errors';
import { useStorageContext } from '../components/StorageProvider';
import {
  AlertText,
  BodyText,
  DangerButton,
  Heading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
} from '../components/Ui';
import { clearAllDrafts } from '../lib/draft-store';
import { clearAllIncognitoSessions } from '../lib/incognito-store';
import { createExpoNativeArchiveSavePort } from '../lib/native-save';
import { clearAllReplyRecoveries } from '../lib/recovery-store';
import { tokens } from '../tokens';

function inputFor(vault: 'new' | 'locked' | 'unlocked'): SupportBundleInput {
  return {
    platform: Platform.OS === 'android' ? 'android' : 'ios',
    appVersion: '0.0.0',
    locale: 'en',
    storage: 'available',
    vault,
    counts: { workspaces: 0, sessions: 0, memories: 0, providers: 0, models: 0 },
  };
}

export default function PrivacyScreen() {
  const router = useRouter();
  const { storage, vaultState, refreshVaultState } = useStorageContext();
  const [input, setInput] = useState<SupportBundleInput>(() => inputFor(vaultState));
  const supportSavingRef = useRef(false);
  const [preview, setPreview] = useState<SupportBundlePreview | null>(null);
  const [busy, setBusy] = useState(true);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [auditWorkspaces, setAuditWorkspaces] = useState<
    readonly { readonly id: string; readonly name: string }[]
  >([]);
  const [auditWorkspaceId, setAuditWorkspaceId] = useState('');
  const [auditSessions, setAuditSessions] = useState<
    readonly { readonly id: string; readonly title: string }[]
  >([]);
  const [auditSessionId, setAuditSessionId] = useState('');
  const [audits, setAudits] = useState<readonly StoredSearchAudit[] | null>(null);
  const [auditBusy, setAuditBusy] = useState(false);
  const [auditErrorKey, setAuditErrorKey] = useState<MessageKey | null>(null);

  useEffect(() => {
    if (storage === null) {
      setBusy(false);
      return;
    }
    let cancelled = false;
    setBusy(true);
    void (async () => {
      const [workspaces, memories, catalog] = await Promise.all([
        storage.store.list(),
        storage.store.listMemoryRefs(),
        storage.store.providerCatalog.get(),
      ]);
      let sessions = 0;
      for (const workspace of workspaces) {
        sessions += (await storage.store.listSessions(workspace.document.workspace_id)).length;
      }
      if (!cancelled) {
        setInput({
          ...inputFor(vaultState),
          counts: {
            workspaces: workspaces.length,
            sessions,
            memories: memories.length,
            providers: catalog?.catalog.providers.length ?? 0,
            models: catalog?.catalog.models.length ?? 0,
          },
        });
        setPreview(null);
        setStatusKey(null);
        setAuditWorkspaces(
          workspaces.map((workspace) => ({
            id: workspace.document.workspace_id,
            name: workspace.document.name,
          })),
        );
        setAuditWorkspaceId((current) =>
          current !== '' || workspaces.length === 0
            ? current
            : workspaces[0]!.document.workspace_id,
        );
      }
    })()
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorKey(mobileErrorMessageKey(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [storage, vaultState]);

  useEffect(() => {
    let cancelled = false;
    if (storage === null || auditWorkspaceId === '') {
      setAuditSessions([]);
      return () => {
        cancelled = true;
      };
    }
    void storage.store
      .listSessions(auditWorkspaceId)
      .then((entries) => {
        if (!cancelled) {
          setAuditSessions(entries.map((entry) => ({ id: entry.id, title: entry.title })));
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAuditSessions([]);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [storage, auditWorkspaceId]);

  async function loadAudits(): Promise<void> {
    if (storage === null || auditWorkspaceId === '') {
      return;
    }
    setAuditBusy(true);
    setAuditErrorKey(null);
    try {
      const rows = await storage.store.searchAudits.listSearchAudits(
        auditWorkspaceId,
        auditSessionId === '' ? undefined : auditSessionId,
      );
      setAudits(rows);
    } catch {
      setAudits(null);
      setAuditErrorKey('webSearch.auditError');
    } finally {
      setAuditBusy(false);
    }
  }

  function clearTransientState(): void {
    clearAllDrafts();
    clearAllIncognitoSessions();
    clearAllReplyRecoveries();
  }

  function lock(): void {
    if (storage === null) {
      return;
    }
    clearTransientState();
    void storage.lock().finally(() => {
      refreshVaultState();
    });
  }

  async function clearLocalData(): Promise<void> {
    if (storage === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      clearTransientState();
      await storage.resetEverything();
      setConfirmClear(false);
      refreshVaultState();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  function showPreview(): void {
    const result = previewSupportBundle(input);
    if (result.ok) {
      setPreview(result.value);
      setErrorKey(null);
      setStatusKey(null);
    } else {
      setPreview(null);
      setErrorKey('support.failed');
      setStatusKey(null);
    }
  }

  async function saveSupportBundle(): Promise<void> {
    if (preview === null || supportSavingRef.current) {
      return;
    }
    supportSavingRef.current = true;
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      const result = await saveSupportBundleToChosenDirectory(
        createExpoNativeArchiveSavePort(),
        input,
      );
      switch (result.status) {
        case 'saved':
          setStatusKey('support.saved');
          setPreview(null);
          break;
        case 'cancelled':
          setStatusKey('support.cancelled');
          break;
        case 'conflict':
          setErrorKey('support.conflict');
          break;
        case 'picker-unavailable':
        case 'folder-unavailable':
          setErrorKey('support.folderUnavailable');
          break;
        case 'write-failed':
        case 'verification-failed':
          setErrorKey('support.writeFailed');
          break;
        case 'export-failed':
        case 'invalid-request':
          setPreview(null);
          setErrorKey('support.failed');
          break;
      }
    } catch {
      setErrorKey('support.failed');
    } finally {
      supportSavingRef.current = false;
      setBusy(false);
    }
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <Heading level={1}>{t('privacy.title')}</Heading>
        <SecondaryButton label={t('memory.back')} onPress={() => router.back()} />
      </View>
      <Panel style={styles.stack}>
        <BodyText>{t('privacy.localOnly')}</BodyText>
        <BodyText muted>{t('vault.lockHint')}</BodyText>
        <PrimaryButton label={t('vault.lock')} disabled={busy} onPress={lock} />
        <DangerButton
          label={t('vault.clearLocalData')}
          disabled={busy}
          onPress={() => {
            setConfirmClear(true);
          }}
        />
        {confirmClear ? (
          <View style={styles.stack}>
            <AlertText>{t('vault.clearLocalDataConfirm')}</AlertText>
            <View style={styles.row}>
              <DangerButton
                label={t('common.confirm')}
                busy={busy}
                onPress={() => void clearLocalData()}
              />
              <SecondaryButton
                label={t('common.cancel')}
                disabled={busy}
                onPress={() => {
                  setConfirmClear(false);
                }}
              />
            </View>
          </View>
        ) : null}
      </Panel>

      <Panel style={styles.stack}>
        <Heading level={2}>{t('transfer.title')}</Heading>
        <BodyText muted>{t('transfer.saveHint')}</BodyText>
        <SecondaryButton
          label={t('transfer.open')}
          disabled={busy}
          onPress={() => {
            router.push('/transfer' as never);
          }}
        />
      </Panel>

      <Panel style={styles.stack}>
        <Heading level={2}>{t('webSearch.auditSection')}</Heading>
        <BodyText muted>{t('webSearch.auditIntro')}</BodyText>
        <BodyText>{t('webSearch.auditWorkspace')}</BodyText>
        <View style={styles.row}>
          {auditWorkspaces.map((workspace) => (
            <SecondaryButton
              key={workspace.id}
              label={`${workspace.name}${workspace.id === auditWorkspaceId ? ' ✓' : ''}`}
              disabled={auditBusy}
              onPress={() => {
                setAuditWorkspaceId(workspace.id);
                setAuditSessionId('');
                setAudits(null);
              }}
            />
          ))}
        </View>
        <BodyText>{t('webSearch.auditSession')}</BodyText>
        <View style={styles.row}>
          <SecondaryButton
            label={`${t('webSearch.auditAllSessions')}${auditSessionId === '' ? ' ✓' : ''}`}
            disabled={auditBusy}
            onPress={() => {
              setAuditSessionId('');
              setAudits(null);
            }}
          />
          {auditSessions.map((session) => (
            <SecondaryButton
              key={session.id}
              label={`${session.id}${session.id === auditSessionId ? ' ✓' : ''}`}
              disabled={auditBusy}
              onPress={() => {
                setAuditSessionId(session.id);
                setAudits(null);
              }}
            />
          ))}
        </View>
        <SecondaryButton
          label={t('webSearch.auditLoad')}
          disabled={auditBusy || auditWorkspaceId === ''}
          onPress={() => void loadAudits()}
        />
        {auditErrorKey !== null ? <AlertText>{t(auditErrorKey)}</AlertText> : null}
        {audits !== null && audits.length === 0 ? (
          <BodyText muted>{t('webSearch.auditEmpty')}</BodyText>
        ) : null}
        {audits !== null && audits.length > 0
          ? audits.map((row, index) => (
              <View key={`${row.event.sessionRef}-${row.event.turnRef}-${String(index)}`}>
                <BodyText>
                  {t('webSearch.auditSessionRef')}: {row.event.sessionRef}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditTurnRef')}: {row.event.turnRef}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditProvider')}: {row.event.providerId}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditTool')}: {row.event.toolId} v{String(row.event.toolVersion)}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditTimestamp')}: {row.event.timestamp}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditOutcome')}: {row.event.outcome}
                </BodyText>
                <BodyText>
                  {t('webSearch.auditCounts')}: {String(row.event.counts.toolCalls)} calls ·{' '}
                  {String(row.event.counts.sources)} sources
                </BodyText>
                <BodyText>
                  {t('webSearch.auditCost')}: {row.event.costBucket}
                </BodyText>
              </View>
            ))
          : null}
      </Panel>

      <Panel style={styles.stack}>
        <Heading level={2}>{t('support.title')}</Heading>
        <BodyText muted>{t('support.saveHint')}</BodyText>
        {errorKey !== null ? <AlertText>{t(errorKey)}</AlertText> : null}
        {statusKey !== null ? <StatusText>{t(statusKey)}</StatusText> : null}
        <View style={styles.row}>
          <SecondaryButton label={t('support.preview')} disabled={busy} onPress={showPreview} />
          <SecondaryButton
            label={t('support.export')}
            disabled={busy || preview === null}
            onPress={() => void saveSupportBundle()}
          />
        </View>
        {preview !== null ? (
          <View style={styles.stack}>
            <BodyText>{t('support.clean')}</BodyText>
            {preview.files.map((file) => (
              <BodyText key={file.path}>{file.path}</BodyText>
            ))}
            <BodyText>{preview.diagnostics}</BodyText>
          </View>
        ) : null}
      </Panel>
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
  stack: {
    gap: tokens.space.sm,
    marginBottom: tokens.space.md,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: tokens.space.sm,
  },
});
