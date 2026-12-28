/**
 * Workspace form (native).
 *
 * The form edits the workspace defaults stored inside the encrypted workspace
 * document: use case, thinking, memory scope, the memory request, the global
 * memory opt-in, system prompt and the AGENTS.md/notes workspace data.
 * The form VALUE MODEL and the document builder/patch are the shared pure
 * core operations (`workspaceDocumentFromForm`, `patchWorkspaceDocument` in
 * `@pi-mobile/core`); this component only renders and collects values, so
 * there is no second shell-local reconstruction that could drop fields an
 * unrelated edit does not touch.
 */
import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import {
  MEMORY_SCOPES,
  THINKING_LEVELS,
  t,
  type MemoryScope,
  type MessageKey,
  type ThinkingLevel,
  type WorkspaceFormValues,
} from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';
import { UseCaseSelector } from './UseCaseChip';
import {
  AlertText,
  AppTextInput,
  BodyText,
  Field,
  Heading,
  Panel,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  usePaletteStyles,
} from './Ui';

const MEMORY_SCOPE_LABELS = {
  off: 'Off',
  workspace: 'Workspace',
  global: 'Global',
} satisfies Record<MemoryScope, string>;

const THINKING_LEVEL_LABELS = {
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
} satisfies Record<ThinkingLevel, string>;

export interface WorkspaceFormProps {
  readonly heading: string;
  readonly initialValues: WorkspaceFormValues;
  readonly busy: boolean;
  readonly errorKey: MessageKey | null;
  readonly statusKey: MessageKey | null;
  readonly submitLabel: string;
  readonly onSubmit: (values: WorkspaceFormValues) => Promise<void>;
  readonly onCancel?: (() => void) | undefined;
}

/** The create/edit form for one workspace. */
export function WorkspaceForm({
  heading,
  initialValues,
  busy,
  errorKey,
  statusKey,
  submitLabel,
  onSubmit,
  onCancel,
}: WorkspaceFormProps) {
  const styles = usePaletteStyles(buildStyles);
  const [form, setForm] = useState<WorkspaceFormValues>(initialValues);
  const [nameMissing, setNameMissing] = useState(false);

  function patch(values: Partial<WorkspaceFormValues>): void {
    setForm((current) => ({ ...current, ...values }));
  }

  async function handleSubmit(): Promise<void> {
    if (form.name.trim().length === 0) {
      setNameMissing(true);
      return;
    }
    setNameMissing(false);
    await onSubmit(form);
  }

  return (
    <Panel>
      <Heading level={2}>{heading}</Heading>

      <Field
        label={t('workspace.nameLabel')}
        error={nameMissing ? t('workspace.nameRequired') : undefined}
      >
        <AppTextInput
          label={t('workspace.nameLabel')}
          value={form.name}
          editable={!busy}
          onChangeText={(name) => {
            patch({ name });
          }}
        />
      </Field>

      <UseCaseSelector
        value={form.useCaseId}
        disabled={busy}
        onChange={(useCaseId) => {
          patch({ useCaseId });
        }}
      />

      <View style={styles.inline}>
        <BodyText>{t('workspace.thinkingLabel')}</BodyText>
        <Switch
          accessibilityLabel={t('workspace.thinkingLabel')}
          value={form.thinkingEnabled}
          disabled={busy}
          onValueChange={(thinkingEnabled) => {
            patch({ thinkingEnabled });
          }}
        />
      </View>
      <View style={styles.row} accessibilityRole="radiogroup">
        {THINKING_LEVELS.map((level) => {
          const selected = form.thinkingLevel === level;
          return (
            <SecondaryButton
              key={level}
              label={THINKING_LEVEL_LABELS[level]}
              disabled={busy || !form.thinkingEnabled}
              style={selected ? styles.selectedOption : undefined}
              onPress={() => {
                patch({ thinkingLevel: level });
              }}
            />
          );
        })}
      </View>

      <View style={styles.fieldGroup}>
        <BodyText>{t('workspace.memoryScopeLabel')}</BodyText>
        <View style={styles.row} accessibilityRole="radiogroup">
          {MEMORY_SCOPES.map((scope) => {
            const selected = form.memoryScope === scope;
            return (
              <SecondaryButton
                key={scope}
                label={MEMORY_SCOPE_LABELS[scope]}
                disabled={busy}
                style={selected ? styles.selectedOption : undefined}
                onPress={() => {
                  patch({ memoryScope: scope });
                }}
              />
            );
          })}
        </View>
      </View>

      {form.memoryScope === 'global' ? (
        <View style={styles.fieldGroup}>
          <View style={styles.inline}>
            <BodyText>{t('workspace.allowGlobalMemoryLabel')}</BodyText>
            <Switch
              accessibilityLabel={t('workspace.allowGlobalMemoryLabel')}
              accessibilityHint={t('workspace.allowGlobalMemoryHint')}
              value={form.allowGlobalMemory}
              disabled={busy}
              onValueChange={(allowGlobalMemory) => {
                patch({ allowGlobalMemory });
              }}
            />
          </View>
          <BodyText muted>{t('workspace.allowGlobalMemoryHint')}</BodyText>
        </View>
      ) : null}

      <Field label={t('workspace.systemPromptLabel')}>
        <AppTextInput
          label={t('workspace.systemPromptLabel')}
          value={form.systemPrompt}
          editable={!busy}
          multiline
          onChangeText={(systemPrompt) => {
            patch({ systemPrompt });
          }}
        />
      </Field>

      <Field label={t('workspace.agentsMdLabel')}>
        <AppTextInput
          label={t('workspace.agentsMdLabel')}
          value={form.agentsMd}
          editable={!busy}
          multiline
          onChangeText={(agentsMd) => {
            patch({ agentsMd });
          }}
        />
      </Field>

      <Field label={t('workspace.notesLabel')}>
        <AppTextInput
          label={t('workspace.notesLabel')}
          value={form.notes}
          editable={!busy}
          multiline
          onChangeText={(notes) => {
            patch({ notes });
          }}
        />
      </Field>

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}
      {statusKey === null ? null : <StatusText>{t(statusKey)}</StatusText>}

      <View style={styles.row}>
        <PrimaryButton
          label={submitLabel}
          busy={busy}
          onPress={() => {
            void handleSubmit();
          }}
        />
        {onCancel === undefined ? null : (
          <SecondaryButton label={t('common.cancel')} disabled={busy} onPress={onCancel} />
        )}
      </View>
    </Panel>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tokens.space.sm,
    },
    inline: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    fieldGroup: {
      gap: tokens.space.xs,
    },
    selectedOption: {
      borderColor: color.accent,
    },
  });
