/**
 * Vault gate for the native shell.
 *
 * Mobile has no PBKDF2 (Hermes ships no WebCrypto and noble provides no KDF),
 * so the vault is SecureStore-only: the durable data key lives in the platform
 * keychain and the envelope stores only its opaque handle. This screen creates
 * the vault on first launch, unlocks it afterwards, reports a missing secure
 * key, and offers an explicitly confirmed destructive reset.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { t, type MessageKey } from '@pi-mobile/core';
import { isStorageError } from '@pi-mobile/storage';

import { MOBILE_VAULT_KEY_HANDLE } from '../lib/storage';
import { clearAllDrafts } from '../lib/draft-store';
import { clearAllIncognitoSessions } from '../lib/incognito-store';
import { clearAllReplyRecoveries } from '../lib/recovery-store';
import { mobileErrorMessageKey } from './Errors';
import { useStorageContext } from './StorageProvider';
import {
  AlertText,
  BodyText,
  DangerButton,
  Heading,
  Panel,
  PrimaryButton,
  SecondaryButton,
  useAccessibilityFocus,
} from './Ui';
import { tokens } from '../tokens';

export function VaultGate() {
  const { storage, vaultState, boot, refreshVaultState } = useStorageContext();
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const headingRef = useAccessibilityFocus<View>(
    `${vaultState}:${boot?.decision.reason ?? 'ok'}:${errorKey === null ? 'ok' : errorKey}`,
  );

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    try {
      await action();
      refreshVaultState();
    } catch (error) {
      setErrorKey(
        isStorageError(error) && error.code === 'VaultUnavailable'
          ? 'vault.secureKeyMissing'
          : mobileErrorMessageKey(error),
      );
    } finally {
      setBusy(false);
    }
  }

  function handleCreate(): void {
    if (storage === null) {
      return;
    }
    void run(() =>
      storage.vault.create({ keySource: 'secure-store', keyHandle: MOBILE_VAULT_KEY_HANDLE }),
    );
  }

  function handleUnlock(): void {
    if (storage === null) {
      return;
    }
    void run(async () => {
      await storage.unlockSecureStore();
    });
  }

  function handleReset(): void {
    if (storage === null) {
      return;
    }
    void run(async () => {
      // Nothing unsent or recovered survives a wipe of the vault and all data.
      clearAllDrafts();
      clearAllIncognitoSessions();
      clearAllReplyRecoveries();
      await storage.resetEverything();
      setConfirmingReset(false);
    });
  }

  const recovering = boot?.decision.kind === 'recovery';
  const protectedLegacy = boot?.decision.kind === 'protected';
  const creating = vaultState === 'new' && !recovering && !protectedLegacy;
  const stateMessageKey: MessageKey | null =
    boot?.decision.reason === 'device-locked'
      ? 'boot.deviceLocked'
      : boot?.decision.reason === 'restored-database'
        ? 'boot.restoredDatabase'
        : boot?.decision.reason === 'missing-key'
          ? 'vault.secureKeyMissing'
          : recovering
            ? 'boot.recoveryHint'
            : protectedLegacy
              ? 'vault.unavailable'
              : errorKey === 'vault.secureKeyMissing'
                ? 'vault.secureKeyMissing'
                : null;
  const resetBlock = confirmingReset ? (
    <View style={styles.stack} accessibilityRole="none">
      <AlertText>{t('vault.resetConfirm')}</AlertText>
      <View style={styles.row}>
        <DangerButton label={t('common.confirm')} busy={busy} onPress={handleReset} />
        <SecondaryButton
          label={t('common.cancel')}
          disabled={busy}
          onPress={() => {
            setConfirmingReset(false);
          }}
        />
      </View>
    </View>
  ) : (
    <SecondaryButton
      label={t('vault.reset')}
      disabled={busy}
      onPress={() => {
        setConfirmingReset(true);
      }}
    />
  );

  return (
    <View style={styles.centered}>
      <Panel style={styles.panel}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{creating ? t('vault.createTitle') : t('vault.unlockTitle')}</Heading>
        </View>
        {creating ? null : <BodyText muted>{t('vault.locked')}</BodyText>}
        <BodyText>
          {creating
            ? t('vault.create')
            : stateMessageKey !== null
              ? t(stateMessageKey)
              : t('vault.unlock')}
        </BodyText>

        {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

        <PrimaryButton
          label={creating ? t('vault.create') : t('vault.unlock')}
          busy={busy}
          disabled={recovering || protectedLegacy}
          onPress={creating ? handleCreate : handleUnlock}
        />

        {creating ? null : resetBlock}
      </Panel>
    </View>
  );
}

const styles = StyleSheet.create({
  centered: {
    flex: 1,
    justifyContent: 'center',
    padding: tokens.space.lg,
  },
  panel: {
    gap: tokens.space.md,
  },
  stack: {
    gap: tokens.space.sm,
  },
  row: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: tokens.space.sm,
  },
});
