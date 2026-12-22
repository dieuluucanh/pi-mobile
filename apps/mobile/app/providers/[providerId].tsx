/**
 * Provider editor route.
 *
 * `new` creates a provider; any other id edits one. The form owns the catalog
 * interaction, so this route only resolves the parameter and the navigation
 * callbacks.
 */
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { t } from '@pi-mobile/core';

import { ProviderForm } from '../../components/ProviderForm';
import { useStorageContext } from '../../components/StorageProvider';
import { Loading, Screen } from '../../components/Ui';

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

export default function ProviderDetailScreen() {
  const params = useLocalSearchParams<{ providerId?: string | string[] }>();
  const providerId = firstParam(params.providerId);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (providerId === undefined) {
    return <Redirect href="/providers" />;
  }
  if (storage === null) {
    return (
      <Screen>
        <Loading label={t('providers.title')} />
      </Screen>
    );
  }

  return (
    <ProviderForm
      key={providerId}
      storage={storage}
      providerId={providerId === 'new' ? null : providerId}
      onBack={() => {
        router.back();
      }}
      onSaved={(savedId) => {
        router.replace(`/providers/${savedId}`);
      }}
      onDeleted={() => {
        router.replace('/providers');
      }}
    />
  );
}
