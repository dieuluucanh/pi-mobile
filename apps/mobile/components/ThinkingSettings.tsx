/**
 * Thinking settings (Mobile).
 *
 * Renders the ONE unified capability result (`resolveModelCapabilities`) with
 * native accessibility roles: Provider default, explicit Off only when the
 * model declares a native Off, and every declared provider-native choice.
 * Unsupported models hide the controls; an unencodable saved choice shows a
 * visible reset notice, never a silent guess.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  capabilityThinkingEncodable,
  resolveCapabilityThinking,
  resolveModelCapabilities,
  t,
  thinkingLevelLabel,
  type ModelDocument,
  type ProviderDocument,
  type ThinkingConfig,
} from '@pi-mobile/core';

import { BodyText, usePaletteStyles } from './Ui';
import { tokens, type Palette } from '../tokens';

export interface ThinkingSettingsProps {
  readonly provider?: ProviderDocument | null;
  readonly model: ModelDocument | null;
  readonly value: ThinkingConfig | undefined;
  readonly disabled?: boolean;
  readonly onChange: (thinking: ThinkingConfig) => void;
}

export function ThinkingSettings({
  provider = null,
  model,
  value,
  disabled = false,
  onChange,
}: ThinkingSettingsProps) {
  const styles = usePaletteStyles(buildStyles);
  const result = model === null ? null : resolveModelCapabilities(provider, model);

  if (result === null || !result.thinking.supported) {
    return (
      <View style={styles.section}>
        <Text accessibilityRole="header" style={styles.heading}>
          {t('picker.thinkingTitle')}
        </Text>
        <BodyText muted>{t('picker.thinkingUnavailable')}</BodyText>
      </View>
    );
  }

  const resolution = resolveCapabilityThinking(result, value);
  const encodable =
    resolution.mode === 'provider-default'
      ? true
      : capabilityThinkingEncodable(
          result.protocol,
          resolution,
          result.requestBudget.maxOutputTokens,
        );
  const invalid = resolution.invalid || !encodable;
  const selectedKey = invalid
    ? 'default'
    : resolution.mode === 'off'
      ? `off:${resolution.level ?? ''}`
      : resolution.mode === 'enabled'
        ? `choice:${resolution.level ?? ''}`
        : 'default';

  const options: Array<{ key: string; label: string; thinking: ThinkingConfig }> = [
    {
      key: 'default',
      label: t('picker.thinkingProviderDefault'),
      thinking: { enabled: false },
    },
  ];
  if (result.thinking.offChoice !== null) {
    options.push({
      key: `off:${result.thinking.offChoice.id}`,
      label: t('picker.thinkingOff'),
      thinking: { enabled: true, level: result.thinking.offChoice.id },
    });
  }
  for (const choice of result.thinking.choices) {
    options.push({
      key: `choice:${choice.id}`,
      label:
        choice.native !== choice.id
          ? `${thinkingLevelLabel(choice.id)} (${choice.native})`
          : thinkingLevelLabel(choice.id),
      thinking: { enabled: true, level: choice.id },
    });
  }

  return (
    <View style={styles.section}>
      <Text accessibilityRole="header" style={styles.heading}>
        {t('picker.thinkingTitle')}
      </Text>
      <View accessibilityRole="radiogroup" accessibilityLabel={t('picker.thinkingLevel')}>
        {options.map((option) => {
          const checked = selectedKey === option.key;
          return (
            <Pressable
              key={option.key}
              accessibilityRole="radio"
              accessibilityState={{ checked, disabled }}
              accessibilityLabel={option.label}
              disabled={disabled}
              onPress={() => {
                onChange(option.thinking);
              }}
              style={[styles.row, checked ? styles.rowChecked : null]}
            >
              <Text style={styles.rowTitle}>{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
      {invalid ? (
        <BodyText muted>{t('picker.thinkingResetNotice')}</BodyText>
      ) : (
        <BodyText muted>
          {t('providers.capabilitySourceLabel')}:{' '}
          {t(capabilitySourceKeyFor(result.thinking.source))}
          {result.requestBudget.appBudget ? ` · ${t('providers.listUnknownLimits')}` : ''}
        </BodyText>
      )}
    </View>
  );
}

function capabilitySourceKeyFor(
  source: 'declared' | 'probed' | 'user' | 'unknown',
): Parameters<typeof t>[0] {
  switch (source) {
    case 'user':
      return 'providers.capabilityUser';
    case 'probed':
      return 'providers.capabilityProbed';
    case 'declared':
      return 'providers.capabilityDeclared';
    default:
      return 'providers.capabilityUnknown';
  }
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
