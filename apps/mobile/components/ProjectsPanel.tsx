/**
 * Native project management inside one workspace (family-chat plan step 12).
 *
 * Name-only create and rename, select, archive/restore, archived discovery and
 * confirmed deletion with explicit chat destination or explicit chat deletion.
 * Pure operations live in `@pi-mobile/core`; this component only gathers
 * explicit confirmation and renders counts/scope with accessible controls.
 */
import { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  projectSessionCounts,
  t,
  type DeleteProjectSessionsChoice,
  type MessageKey,
  type ProjectDocument,
  type WorkspaceDocument,
} from '@pi-mobile/core';

import { tokens, type Palette } from '../tokens';
import {
  AlertText,
  AppTextInput,
  BodyText,
  DangerButton,
  Field,
  Heading,
  PrimaryButton,
  SecondaryButton,
  StatusText,
  usePaletteStyles,
} from './Ui';

export interface ProjectsPanelProps {
  readonly workspace: WorkspaceDocument;
  readonly activeProjectId: string;
  readonly busy: boolean;
  readonly errorKey: MessageKey | null;
  readonly statusKey: MessageKey | null;
  readonly onCreate: (name: string) => void;
  readonly onRename: (projectId: string, name: string) => void;
  readonly onSelect: (projectId: string) => void;
  readonly onSetArchived: (projectId: string, archived: boolean) => void;
  readonly onDelete: (projectId: string, sessions?: DeleteProjectSessionsChoice) => void;
}

export function ProjectsPanel({
  workspace,
  activeProjectId,
  busy,
  errorKey,
  statusKey,
  onCreate,
  onRename,
  onSelect,
  onSetArchived,
  onDelete,
}: ProjectsPanelProps) {
  const styles = usePaletteStyles(buildStyles);
  const [creating, setCreating] = useState(false);
  const [createName, setCreateName] = useState('');
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameName, setRenameName] = useState('');
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [moveDestination, setMoveDestination] = useState('');

  const projects = workspace.projects;
  const activeProjects = projects.filter((project) => !project.archived);
  const archivedProjects = projects.filter((project) => project.archived);
  const deleting = deletingId === null ? null : (projects.find((p) => p.id === deletingId) ?? null);
  const deleteCounts = deleting === null ? null : projectSessionCounts(workspace, deleting.id);
  const destinationOptions =
    deleting === null
      ? []
      : projects.filter((project) => project.id !== deleting.id && !project.archived);

  function resetForms(): void {
    setCreating(false);
    setCreateName('');
    setRenamingId(null);
    setRenameName('');
    setDeletingId(null);
    setMoveDestination('');
  }

  function renderProject(project: ProjectDocument, archived: boolean) {
    const active = project.id === activeProjectId && !archived;
    return (
      <View key={project.id} style={styles.row}>
        <SecondaryButton
          label={`${t('project.select')}: ${project.name}${active ? ` (${t('project.activeBadge')})` : archived ? ` (${t('project.archivedBadge')})` : ''}`}
          disabled={busy || archived}
          style={active ? styles.selected : undefined}
          onPress={() => {
            onSelect(project.id);
          }}
        />
        {renamingId === project.id ? (
          <View style={styles.form}>
            <Field label={t('project.nameLabel')}>
              <AppTextInput
                label={t('project.nameLabel')}
                value={renameName}
                editable={!busy}
                onChangeText={setRenameName}
              />
            </Field>
            <View style={styles.row}>
              <PrimaryButton
                label={t('common.save')}
                disabled={busy || renameName.trim().length === 0}
                onPress={() => {
                  onRename(project.id, renameName.trim());
                  setRenamingId(null);
                }}
              />
              <SecondaryButton
                label={t('common.cancel')}
                disabled={busy}
                onPress={() => {
                  setRenamingId(null);
                }}
              />
            </View>
          </View>
        ) : (
          <View style={styles.row}>
            <SecondaryButton
              label={`${t('project.rename')}: ${project.name}`}
              disabled={busy}
              onPress={() => {
                resetForms();
                setRenamingId(project.id);
                setRenameName(project.name);
              }}
            />
            <SecondaryButton
              label={`${archived ? t('project.restore') : t('project.archive')}: ${project.name}`}
              disabled={busy}
              onPress={() => {
                onSetArchived(project.id, !archived);
              }}
            />
            <DangerButton
              label={`${t('project.delete')}: ${project.name}`}
              disabled={busy || projects.length <= 1}
              onPress={() => {
                resetForms();
                setDeletingId(project.id);
              }}
            />
          </View>
        )}
      </View>
    );
  }

  return (
    <View style={styles.stack}>
      <View style={styles.headerRow}>
        <Heading level={2}>{t('project.listLabel')}</Heading>
        <PrimaryButton
          label={t('project.create')}
          disabled={busy}
          onPress={() => {
            resetForms();
            setCreating(true);
          }}
        />
      </View>

      {creating ? (
        <View style={styles.form}>
          <Field label={t('project.nameLabel')}>
            <AppTextInput
              label={t('project.nameLabel')}
              value={createName}
              editable={!busy}
              onChangeText={setCreateName}
            />
          </Field>
          <View style={styles.row}>
            <PrimaryButton
              label={t('common.save')}
              disabled={busy || createName.trim().length === 0}
              onPress={() => {
                onCreate(createName.trim());
                setCreating(false);
                setCreateName('');
              }}
            />
            <SecondaryButton
              label={t('common.cancel')}
              disabled={busy}
              onPress={() => {
                setCreating(false);
                setCreateName('');
              }}
            />
          </View>
        </View>
      ) : null}

      {activeProjects.map((project) => renderProject(project, false))}

      {archivedProjects.length > 0 ? (
        <View style={styles.stack}>
          <Heading level={3}>{t('project.archivedGroup')}</Heading>
          {archivedProjects.map((project) => renderProject(project, true))}
        </View>
      ) : null}

      {deleting !== null && deleteCounts !== null ? (
        <View style={styles.confirm}>
          <BodyText>
            {deleteCounts.total === 0
              ? t('project.deleteConfirmEmpty')
              : t('project.deleteConfirmWithChats')}
          </BodyText>
          <BodyText muted>
            {t('project.chatCount')}: {String(deleteCounts.total)}
          </BodyText>
          {deleteCounts.total > 0 ? (
            <>
              <BodyText muted>{t('project.deleteScopeMove')}</BodyText>
              <Heading level={3}>{t('project.moveChatsTo')}</Heading>
              <View style={styles.row}>
                {destinationOptions.map((project) => (
                  <SecondaryButton
                    key={project.id}
                    label={project.name}
                    disabled={busy}
                    style={moveDestination === project.id ? styles.selected : undefined}
                    onPress={() => {
                      setMoveDestination(project.id);
                    }}
                  />
                ))}
              </View>
              <View style={styles.row}>
                <SecondaryButton
                  label={t('project.moveAndDelete')}
                  disabled={busy || moveDestination.length === 0}
                  onPress={() => {
                    onDelete(deleting.id, {
                      kind: 'move',
                      destinationProjectId: moveDestination,
                    });
                    resetForms();
                  }}
                />
              </View>
              <BodyText muted>{t('project.deleteScopeDelete')}</BodyText>
              <View style={styles.row}>
                <DangerButton
                  label={t('project.deleteWithChats')}
                  disabled={busy}
                  onPress={() => {
                    onDelete(deleting.id, { kind: 'delete' });
                    resetForms();
                  }}
                />
                <SecondaryButton label={t('common.cancel')} disabled={busy} onPress={resetForms} />
              </View>
            </>
          ) : (
            <View style={styles.row}>
              <DangerButton
                label={t('project.delete')}
                disabled={busy}
                onPress={() => {
                  onDelete(deleting.id);
                  resetForms();
                }}
              />
              <SecondaryButton label={t('common.cancel')} disabled={busy} onPress={resetForms} />
            </View>
          )}
        </View>
      ) : null}

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}
      {statusKey === null ? null : <StatusText>{t(statusKey)}</StatusText>}
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    stack: {
      gap: tokens.space.md,
    },
    headerRow: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.sm,
    },
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    form: {
      gap: tokens.space.sm,
    },
    selected: {
      borderColor: color.accent,
    },
    confirm: {
      gap: tokens.space.sm,
      padding: tokens.space.md,
      borderRadius: tokens.radius.sm,
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
    },
  });
