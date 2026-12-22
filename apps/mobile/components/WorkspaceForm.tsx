/**
 * Workspace form model and form.
 *
 * The form edits the workspace defaults stored inside the encrypted workspace
 * document: use case, thinking, memory scope, the memory request, the global
 * memory opt-in, system prompt and the AGENTS.md/notes workspace data.
 * `buildMobileWorkspaceDocument` validates the result through the shared
 * contract and preserves the parts of the document the form does not edit
 * (session index, trust, tools/preprocessing policy) on update.
 */
import { useState } from 'react';
import { StyleSheet, Switch, View } from 'react-native';
import {
  MEMORY_SCOPES,
  parseWorkspaceDocument,
  THINKING_LEVELS,
  USE_CASE_IDS,
  t,
  type MemoryScope,
  type MessageKey,
  type ThinkingLevel,
  type UseCaseId,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { tokens } from '../tokens';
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
} from './Ui';

export interface MobileWorkspaceFormValues {
  readonly name: string;
  readonly useCaseId: UseCaseId;
  readonly thinkingEnabled: boolean;
  readonly thinkingLevel: ThinkingLevel;
  readonly memoryScope: MemoryScope;
  readonly allowGlobalMemory: boolean;
  readonly systemPrompt: string;
  readonly agentsMd: string;
  readonly notes: string;
}

/** Defaults for a new workspace: general use case, thinking off, memory off. */
export const DEFAULT_MOBILE_WORKSPACE_FORM: MobileWorkspaceFormValues = Object.freeze({
  name: '',
  useCaseId: 'general',
  thinkingEnabled: false,
  thinkingLevel: 'medium',
  memoryScope: 'off',
  allowGlobalMemory: false,
  systemPrompt: '',
  agentsMd: '',
  notes: '',
});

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

/** Whether a stored string names a built-in use case. */
export function isKnownUseCase(value: string | null | undefined): value is UseCaseId {
  return (
    value !== undefined && value !== null && (USE_CASE_IDS as readonly string[]).includes(value)
  );
}

/** Populate the form from a stored workspace document. */
export function mobileWorkspaceFormValues(document: WorkspaceDocument): MobileWorkspaceFormValues {
  return {
    name: document.name,
    useCaseId: isKnownUseCase(document.useCase) ? document.useCase : 'general',
    thinkingEnabled: document.thinking?.enabled ?? false,
    thinkingLevel: document.thinking?.level ?? 'medium',
    memoryScope: document.memoryScope,
    allowGlobalMemory: document.policy.allowGlobalMemory,
    systemPrompt: document.systemPrompt ?? '',
    agentsMd: document.instructions.agentsMd ?? '',
    notes: document.instructions.notes ?? '',
  };
}

function textOrNull(value: string): string | null {
  return value.length > 0 ? value : null;
}

/**
 * Build a valid workspace document from the form.
 *
 * `base` is the currently stored document on update: its session index and
 * the metadata the form does not edit are carried over unchanged.
 */
export function buildMobileWorkspaceDocument(input: {
  readonly workspaceId: string;
  readonly values: MobileWorkspaceFormValues;
  readonly base?: WorkspaceDocument;
}): WorkspaceDocument {
  const { values, base } = input;
  const candidate = {
    schemaVersion: 1 as const,
    workspace_id: input.workspaceId,
    name: values.name.trim(),
    icon: base?.icon ?? null,
    source: base?.source ?? null,
    useCase: values.useCaseId,
    thinking: values.thinkingEnabled
      ? { enabled: true, level: values.thinkingLevel }
      : { enabled: false },
    systemPrompt: values.systemPrompt,
    instructions: {
      agentsMd: textOrNull(values.agentsMd),
      notes: textOrNull(values.notes),
    },
    // The selector writes the ceiling and the workspace's own request together;
    // the ceiling stays the upper bound the access resolver enforces.
    memoryScope: values.memoryScope,
    memory: values.memoryScope,
    sessionIndex: base?.sessionIndex ?? [],
    trust: base?.trust ?? 'untrusted',
    policy: {
      allowGlobalMemory: values.allowGlobalMemory,
      tools: base?.policy.tools ?? null,
      preprocessing: base?.policy.preprocessing ?? null,
    },
  };
  const parsed = parseWorkspaceDocument(candidate);
  if (!parsed.ok) {
    throw new Error('workspace form produced an invalid workspace document');
  }
  return parsed.value;
}

export interface WorkspaceFormProps {
  readonly heading: string;
  readonly initialValues: MobileWorkspaceFormValues;
  readonly busy: boolean;
  readonly errorKey: MessageKey | null;
  readonly statusKey: MessageKey | null;
  readonly submitLabel: string;
  readonly onSubmit: (values: MobileWorkspaceFormValues) => Promise<void>;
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
  const [form, setForm] = useState<MobileWorkspaceFormValues>(initialValues);
  const [nameMissing, setNameMissing] = useState(false);

  function patch(values: Partial<MobileWorkspaceFormValues>): void {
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

const styles = StyleSheet.create({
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
    borderColor: tokens.color.accent,
  },
});
