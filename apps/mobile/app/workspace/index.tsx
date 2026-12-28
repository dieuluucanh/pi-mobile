/**
 * Workspace list and editor.
 *
 * Every read and write goes through the SQLite repository in the storage
 * context; the screen never touches a platform module or a file directly.
 */
import { useCallback, useEffect, useState } from 'react';
import { Redirect, useRouter } from 'expo-router';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  DEFAULT_WORKSPACE_FORM,
  isUseCaseId,
  t,
  workspaceDocumentFromForm,
  workspaceFormValues,
  type MessageKey,
  type WorkspaceFormValues,
} from '@pi-mobile/core';
import type { StoredWorkspace } from '@pi-mobile/storage';

import { mobileErrorMessageKey } from '../../components/Errors';
import { useStorageContext } from '../../components/StorageProvider';
import { mobileUseCaseLabel } from '../../components/UseCaseChip';
import {
  AlertText,
  BodyText,
  Heading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  StatusText,
  useAccessibilityFocus,
  usePaletteStyles,
} from '../../components/Ui';
import { WorkspaceForm } from '../../components/WorkspaceForm';
import { createId } from '../../lib/storage';
import { tokens, type Palette } from '../../tokens';

export default function WorkspaceIndexScreen() {
  const styles = usePaletteStyles(buildStyles);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const [workspaces, setWorkspaces] = useState<readonly StoredWorkspace[]>([]);
  const [editing, setEditing] = useState<StoredWorkspace | null>(null);
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [statusKey, setStatusKey] = useState<MessageKey | null>(null);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const headingRef = useAccessibilityFocus<View>(`workspaces:${errorKey ?? 'ok'}`);

  const reload = useCallback(async (): Promise<void> => {
    if (storage === null) {
      return;
    }
    setWorkspaces(await storage.store.list());
  }, [storage]);

  useEffect(() => {
    if (storage !== null && vaultState === 'unlocked') {
      void reload().catch(() => {
        setErrorKey('error.generic');
      });
    }
  }, [storage, vaultState, reload]);

  async function run(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    setStatusKey(null);
    try {
      await action();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  function startCreate(): void {
    setEditing(null);
    setConfirmingDelete(false);
  }

  async function handleSubmit(values: WorkspaceFormValues): Promise<void> {
    if (storage === null) {
      return;
    }
    await run(async () => {
      const target = editing;
      const document = workspaceDocumentFromForm({
        workspaceId: target?.document.workspace_id ?? createId(),
        values,
        ...(target === null ? {} : { base: target.document }),
      });
      if (target === null) {
        await storage.store.create(document);
      } else {
        try {
          // Optimistic concurrency against the revision the form was opened
          // at: a concurrent change is a real Conflict, never a silent
          // overwrite. The builder only ever replaces the form's own fields,
          // so the newer session index and saved selection stay intact.
          await storage.store.update(document, target.revision);
        } catch (error) {
          // Resync first, so the reload-and-retry notice matches what the
          // list shows and a Retry uses the newer revision.
          await reload().catch(() => undefined);
          throw error;
        }
      }
      setEditing(null);
      setConfirmingDelete(false);
      await reload();
      setStatusKey('workspace.saved');
    });
  }

  function handleDelete(): void {
    if (storage === null || editing === null) {
      return;
    }
    const target = editing;
    void run(async () => {
      await storage.store.delete(target.document.workspace_id, target.revision);
      setEditing(null);
      setConfirmingDelete(false);
      await reload();
      setStatusKey('workspace.deleted');
    });
  }

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }

  const formValues =
    editing === null ? DEFAULT_WORKSPACE_FORM : workspaceFormValues(editing.document);

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>Pi-Mobile</Heading>
        </View>
        <View style={styles.headerActions}>
          <SecondaryButton
            label={t('providers.open')}
            disabled={busy}
            onPress={() => {
              router.push('/providers');
            }}
          />
          <SecondaryButton
            label={t('privacy.open')}
            disabled={busy}
            onPress={() => {
              router.push('/privacy' as never);
            }}
          />
          <PrimaryButton label={t('workspace.create')} disabled={busy} onPress={startCreate} />
        </View>
      </View>

      <Panel>
        <Heading level={2}>{t('workspace.select')}</Heading>
        {workspaces.length === 0 ? (
          <BodyText muted>{t('workspace.empty')}</BodyText>
        ) : (
          <View style={styles.list} accessibilityRole="list">
            {workspaces.map((workspace) => {
              const active = editing?.document.workspace_id === workspace.document.workspace_id;
              const useCaseId = isUseCaseId(workspace.document.useCase)
                ? workspace.document.useCase
                : 'general';
              return (
                <View key={workspace.document.workspace_id} style={styles.listRow}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={workspace.document.name}
                    accessibilityState={{ selected: active }}
                    onPress={() => {
                      setEditing(workspace);
                      setConfirmingDelete(false);
                    }}
                    style={[styles.listItem, active ? styles.listItemActive : null]}
                  >
                    <Text style={styles.listTitle}>{workspace.document.name}</Text>
                    <Text style={styles.listMeta}>
                      {mobileUseCaseLabel(useCaseId)}
                      {' · '}
                      {String(workspace.document.sessionIndex.length)}
                    </Text>
                  </Pressable>
                  <SecondaryButton
                    label={t('workspace.select')}
                    onPress={() => {
                      router.push(`/workspace/${workspace.document.workspace_id}`);
                    }}
                  />
                </View>
              );
            })}
          </View>
        )}
      </Panel>

      <WorkspaceForm
        key={editing?.document.workspace_id ?? 'new-workspace'}
        heading={editing === null ? t('workspace.create') : t('workspace.rename')}
        initialValues={formValues}
        busy={busy}
        errorKey={errorKey}
        statusKey={statusKey}
        submitLabel={t('common.save')}
        onSubmit={handleSubmit}
        onCancel={editing === null ? undefined : startCreate}
      />

      {editing === null ? null : confirmingDelete ? (
        <Panel>
          <AlertText>{t('workspace.deleteConfirm')}</AlertText>
          <View style={styles.row}>
            <PrimaryButton label={t('common.confirm')} busy={busy} onPress={handleDelete} />
            <SecondaryButton
              label={t('common.cancel')}
              disabled={busy}
              onPress={() => {
                setConfirmingDelete(false);
              }}
            />
          </View>
        </Panel>
      ) : (
        <SecondaryButton
          label={t('workspace.delete')}
          disabled={busy}
          onPress={() => {
            setConfirmingDelete(true);
          }}
        />
      )}

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}
      {statusKey === null ? null : <StatusText>{t(statusKey)}</StatusText>}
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
    headerActions: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    list: {
      gap: tokens.space.sm,
    },
    listRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    listItem: {
      flex: 1,
      gap: 2,
      padding: tokens.space.md,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      backgroundColor: color.background,
    },
    listItemActive: {
      borderColor: color.accent,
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
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      gap: tokens.space.sm,
    },
  });
