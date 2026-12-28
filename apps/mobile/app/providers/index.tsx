/**
 * Provider settings list.
 *
 * Reads the encrypted provider catalog through the SQLite repository and
 * navigates to the editor. The list itself never touches a secret; it only
 * reports whether a provider has a credential reference configured.
 */
import { useCallback, useState } from 'react';
import { Redirect, useFocusEffect, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { t, type ConfigCatalog, type MessageKey } from '@pi-mobile/core';

import { mobileErrorMessageKey } from '../../components/Errors';
import { useStorageContext } from '../../components/StorageProvider';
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
  usePaletteStyles,
} from '../../components/Ui';
import { EMPTY_CATALOG, PROVIDER_PROTOCOL_LABELS, providerHasSecret } from '../../lib/providers';
import { tokens, type Palette } from '../../tokens';

export default function ProvidersIndexScreen() {
  const styles = usePaletteStyles(buildStyles);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const [catalog, setCatalog] = useState<ConfigCatalog>(EMPTY_CATALOG);
  const [loading, setLoading] = useState(true);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const headingRef = useAccessibilityFocus<View>(`providers-list:${errorKey ?? 'ok'}`);

  const reload = useCallback(async (): Promise<void> => {
    if (storage === null) {
      return;
    }
    const stored = await storage.store.providerCatalog.get();
    setCatalog(stored?.catalog ?? EMPTY_CATALOG);
  }, [storage]);

  useFocusEffect(
    useCallback(() => {
      if (storage !== null && vaultState === 'unlocked') {
        setErrorKey(null);
        void reload()
          .catch((error: unknown) => {
            setErrorKey(mobileErrorMessageKey(error));
          })
          .finally(() => {
            setLoading(false);
          });
      }
    }, [storage, vaultState, reload]),
  );

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{t('providers.title')}</Heading>
        </View>
        <SecondaryButton label={t('providers.back')} onPress={() => router.back()} />
      </View>

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

      <Panel>
        <View style={styles.header}>
          <Heading level={2}>{t('providers.selectProvider')}</Heading>
          <PrimaryButton
            label={t('providers.create')}
            onPress={() => {
              router.push('/providers/new');
            }}
          />
        </View>

        {loading ? (
          <Loading label={t('providers.title')} />
        ) : catalog.providers.length === 0 ? (
          <BodyText muted>{t('providers.empty')}</BodyText>
        ) : (
          <View style={styles.list} accessibilityRole="list">
            {catalog.providers.map((provider) => (
              <Pressable
                key={provider.id}
                accessibilityRole="button"
                accessibilityLabel={provider.name}
                onPress={() => {
                  router.push(`/providers/${provider.id}`);
                }}
                style={styles.listItem}
              >
                <Text style={styles.listTitle}>{provider.name}</Text>
                <Text style={styles.listMeta}>
                  {PROVIDER_PROTOCOL_LABELS[provider.api]}
                  {' · '}
                  {provider.id}
                  {' · '}
                  {providerHasSecret(provider)
                    ? t('providers.secretStored')
                    : t('providers.secretLabel')}
                </Text>
              </Pressable>
            ))}
          </View>
        )}
      </Panel>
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
    list: {
      gap: tokens.space.sm,
    },
    listItem: {
      gap: 2,
      padding: tokens.space.md,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.background,
    },
    listTitle: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
    },
    listMeta: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
    },
  });
