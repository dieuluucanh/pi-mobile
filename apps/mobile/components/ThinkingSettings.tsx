/**
 * Thinking settings (Mobile).
 *
 * Renders the `thinkingGating` decision from `providers/picker.ts`: no
 * declared thinking map means no controls, and only declared levels are
 * offered. A change is reported to the caller, which persists it through the
 * config layer; the model itself is never edited.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  thinkingGating,
  thinkingLevelKey,
  t,
  type ModelDocument,
  type ThinkingConfig,
  type ThinkingLevel,
} from '@pi-mobile/core';

import { BodyText, usePaletteStyles } from './Ui';
import { tokens, type Palette } from '../tokens';

export interface ThinkingSettingsProps {
  readonly model: ModelDocument | null;
  readonly value: ThinkingConfig | undefined;
  readonly disabled?: boolean;
  readonly onChange: (thinking: ThinkingConfig) => void;
}

export function ThinkingSettings({
  model,
  value,
  disabled = false,
  onChange,
}: ThinkingSettingsProps) {
  const styles = usePaletteStyles(buildStyles);
  const gating = thinkingGating(model ?? {});
  const enabled = value?.enabled === true && gating.supported;
  const level: ThinkingLevel | null =
    value?.level !== undefined && gating.levels.includes(value.level) ? value.level : null;

  if (!gating.supported) {
    return (
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>
          {t('picker.thinkingTitle')}
        </Text>
        <BodyText muted>{t('picker.thinkingUnavailable')}</BodyText>
      </View>
    );
  }

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('picker.thinkingTitle')}
      </Text>
      <Pressable
        accessibilityRole="checkbox"
        accessibilityState={{ checked: enabled, disabled }}
        accessibilityLabel={t('picker.thinkingEnabled')}
        disabled={disabled}
        onPress={() => {
          if (enabled) {
            onChange(level === null ? { enabled: false } : { enabled: false, level });
            return;
          }
          const nextLevel = level ?? gating.levels[0];
          onChange(
            nextLevel === undefined ? { enabled: false } : { enabled: true, level: nextLevel },
          );
        }}
        style={styles.row}
      >
        <Text style={styles.rowTitle}>{t('picker.thinkingEnabled')}</Text>
      </Pressable>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('picker.thinkingLevel')}>
        {gating.levels.map((option) => {
          const checked = enabled && level === option;
          return (
            <Pressable
              key={option}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled: disabled || !enabled }}
              accessibilityLabel={t(thinkingLevelKey(option))}
              disabled={disabled || !enabled}
              onPress={() => {
                onChange({ enabled: true, level: option });
              }}
              style={[styles.row, checked ? styles.rowChecked : null]}
            >
              <Text style={styles.rowTitle}>{t(thinkingLevelKey(option))}</Text>
            </Pressable>
          );
        })}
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
    row: {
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
    },
  });
