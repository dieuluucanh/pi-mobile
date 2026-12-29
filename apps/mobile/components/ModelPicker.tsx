/**
 * Model picker (Mobile).
 *
 * Renders the pure decisions from `providers/picker.ts` with native
 * accessibility roles: a labelled list, one radio row per model, the honest
 * capability-source chip, the unknown-capability probe hint and the input mode
 * gate. It owns no product rule and never edits the catalog.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  groupModelsByProvider,
  inputModeGate,
  modelCapabilityDisplay,
  t,
  type ConfigCatalog,
  type ModelDocument,
  type ModelReference,
} from '@pi-mobile/core';

import { BodyText, Chip, usePaletteStyles } from './Ui';
import { tokens, type Palette } from '../tokens';

export interface ModelPickerProps {
  readonly catalog: ConfigCatalog;
  readonly selected: ModelReference | null;
  readonly disabled?: boolean;
  readonly onSelect: (model: ModelDocument) => void;
}

export function ModelPicker({ catalog, selected, disabled = false, onSelect }: ModelPickerProps) {
  const styles = usePaletteStyles(buildStyles);
  const groups = groupModelsByProvider(catalog);

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('picker.modelLabel')}
      </Text>
      <View accessibilityRole="list" accessibilityLabel={t('picker.modelLabel')}>
        {groups.map((group) => (
          <View key={group.providerId} style={styles.group}>
            <Text style={styles.groupTitle}>{group.providerName}</Text>
            {group.models.map((model) => {
              const checked =
                selected !== null &&
                selected.provider === model.provider &&
                selected.model === model.id;
              const provider =
                catalog.providers.find((candidate) => candidate.id === model.provider) ?? null;
              const capability = modelCapabilityDisplay(provider, model);
              const inputGate = inputModeGate(model);
              return (
                <Pressable
                  key={`${model.provider}:${model.id}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked, disabled }}
                  accessibilityLabel={model.name ?? model.id}
                  disabled={disabled}
                  onPress={() => {
                    onSelect(model);
                  }}
                  style={[styles.row, checked ? styles.rowChecked : null]}
                >
                  <Text style={styles.rowTitle}>{model.name ?? model.id}</Text>
                  <View style={styles.rowMeta}>
                    <Chip>{t(capability.sourceKey)}</Chip>
                    <BodyText muted>
                      {t('providers.modelContextLabel')}: {capability.contextWindow ?? '-'} (
                      {t(capability.contextSourceKey)}) · {t('providers.modelOutputLabel')}:{' '}
                      {capability.maxOutputTokens ?? '-'} ({t(capability.outputSourceKey)})
                    </BodyText>
                    {capability.usesAppBudget ? (
                      <BodyText muted>{t('providers.listUnknownLimits')}</BodyText>
                    ) : null}
                  </View>
                  {capability.hintKey === null ? null : (
                    <Text accessibilityLiveRegion="polite" style={styles.hint}>
                      {t(capability.hintKey)}
                    </Text>
                  )}
                  {inputGate.gated.length === 0 ? null : (
                    <Text style={styles.hint}>{t('picker.inputGated')}</Text>
                  )}
                </Pressable>
              );
            })}
          </View>
        ))}
      </View>
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    section: {
      gap: tokens.space.sm,
    },
    heading: {
      color: color.text,
      fontSize: tokens.font.sizeLg,
      fontWeight: '600',
    },
    group: {
      gap: tokens.space.xs,
    },
    groupTitle: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
      fontWeight: '600',
      textTransform: 'uppercase',
    },
    row: {
      gap: tokens.space.xs,
      padding: tokens.space.sm,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.surface,
    },
    rowChecked: {
      borderColor: color.accent,
    },
    rowTitle: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
    },
    rowMeta: {
      gap: tokens.space.xs,
    },
    hint: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
    },
  });
