/**
 * Entry route: boot the composition and gate the product behind the vault.
 *
 * The foundation marker stays in the bundle so the Expo guard can prove the
 * shell imports the clean built `@pi-mobile/core` value instead of a copied
 * string.
 */
import { Redirect } from 'expo-router';
import { Text } from 'react-native';
import { FOUNDATION_PACKAGE, t } from '@pi-mobile/core';

import { useStorageContext } from '../components/StorageProvider';
import { AlertText, Loading, Screen } from '../components/Ui';
import { VaultGate } from '../components/VaultGate';

/** A real runtime import from the built foundation package, not a copied string. */
export const FOUNDATION_LABEL = `${FOUNDATION_PACKAGE}::mobile-shell`;

export default function IndexScreen() {
  const { storage, vaultState, bootFailed } = useStorageContext();

  if (bootFailed) {
    return (
      <Screen>
        <AlertText>{t('error.storageUnavailable')}</AlertText>
      </Screen>
    );
  }
  if (storage === null) {
    return (
      <Screen>
        <Loading label={t('vault.unlockTitle')} />
      </Screen>
    );
  }
  if (vaultState === 'unlocked') {
    return <Redirect href="/workspace" />;
  }
  return (
    <Screen>
      <VaultGate />
      <Text>{FOUNDATION_LABEL}</Text>
    </Screen>
  );
}
