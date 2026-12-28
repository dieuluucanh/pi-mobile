/** Manual protection, redacted diagnostics preview and local recovery guidance. */
import { useEffect, useState } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import { useRouter } from 'expo-router';
import {
  previewSupportBundle,
  t,
  type MessageKey,
  type SupportBundleInput,
  type SupportBundlePreview,
} from '@pi-mobile/core';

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
} from '../components/Ui';
import { clearAllDrafts } from '../lib/draft-store';
import { clearAllIncognitoSessions } from '../lib/incognito-store';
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
  const [preview, setPreview] = useState<SupportBundlePreview | null>(null);
  const [busy, setBusy] = useState(true);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);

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
    storage.lock();
    refreshVaultState();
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
    } else {
      setPreview(null);
      setErrorKey('support.failed');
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
        <Heading level={2}>{t('support.title')}</Heading>
        <BodyText muted>{t('support.nativeUnavailable')}</BodyText>
        {errorKey !== null ? <AlertText>{t(errorKey)}</AlertText> : null}
        <View style={styles.row}>
          <SecondaryButton label={t('support.preview')} disabled={busy} onPress={showPreview} />
          <SecondaryButton label={t('support.export')} disabled onPress={() => undefined} />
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
