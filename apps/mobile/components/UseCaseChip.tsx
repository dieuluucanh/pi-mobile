/**
 * Use-case selector and active-label chip.
 *
 * The three built-ins come from the shared catalog and their labels from the
 * shared message catalog, so the mobile shell shows exactly the same names as
 * the Web shell.
 */
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { BUILT_IN_USE_CASES, t, type MessageKey, type UseCaseId } from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';
import { usePaletteStyles } from './Ui';

const USE_CASE_LABEL_KEYS = {
  general: 'useCase.general',
  researcher: 'useCase.researcher',
  'personal-assistant': 'useCase.personalAssistant',
} satisfies Record<UseCaseId, MessageKey>;

/** Localized label for one built-in use case. */
export function mobileUseCaseLabel(id: UseCaseId): string {
  return t(USE_CASE_LABEL_KEYS[id]);
}

/** The visible chip naming the currently active use case. */
export function ActiveUseCaseChip({ label }: { readonly label: string }) {
  const styles = usePaletteStyles(buildStyles);
  return (
    <View style={styles.chip} accessibilityLabel={`${t('useCase.activeLabel')}: ${label}`}>
      <Text style={styles.chipText}>
        {t('useCase.activeLabel')}: {label}
      </Text>
    </View>
  );
}

export interface UseCaseSelectorProps {
  readonly value: UseCaseId;
  readonly onChange: (id: UseCaseId) => void;
  readonly disabled?: boolean;
}

/** A row of selectable built-ins plus the active chip. */
export function UseCaseSelector({ value, onChange, disabled = false }: UseCaseSelectorProps) {
  const styles = usePaletteStyles(buildStyles);
  return (
    <View style={styles.stack}>
      <Text style={styles.label}>{t('useCase.selectLabel')}</Text>
      <View style={styles.row} accessibilityRole="radiogroup">
        {BUILT_IN_USE_CASES.map((useCase) => {
          const selected = useCase.id === value;
          return (
            <Pressable
              key={useCase.id}
              accessibilityRole="radio"
              accessibilityLabel={mobileUseCaseLabel(useCase.id)}
              accessibilityState={{ selected, disabled }}
              disabled={disabled}
              onPress={() => {
                onChange(useCase.id);
              }}
              style={[styles.option, selected ? styles.optionSelected : null]}
            >
              <Text style={[styles.optionText, selected ? styles.optionTextSelected : null]}>
                {mobileUseCaseLabel(useCase.id)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <ActiveUseCaseChip label={mobileUseCaseLabel(value)} />
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    stack: {
      gap: tokens.space.sm,
    },
    label: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
      fontWeight: '600',
      textTransform: 'uppercase',
    },
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tokens.space.sm,
    },
    option: {
      minHeight: 44,
      justifyContent: 'center',
      paddingHorizontal: tokens.space.md,
      borderRadius: tokens.radius.pill,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.surfaceRaised,
    },
    optionSelected: {
      borderColor: color.accent,
      backgroundColor: color.accent,
    },
    optionText: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
    },
    optionTextSelected: {
      color: color.accentText,
      fontWeight: '700',
    },
    chip: {
      alignSelf: 'flex-start',
      paddingHorizontal: tokens.space.sm,
      paddingVertical: tokens.space.xs,
      borderRadius: tokens.radius.pill,
      backgroundColor: color.surfaceRaised,
    },
    chipText: {
      color: color.accent,
      fontSize: tokens.font.sizeSm,
      fontWeight: '600',
    },
  });
