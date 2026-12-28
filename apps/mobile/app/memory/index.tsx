/**
 * Memory viewer for one workspace.
 *
 * Lists the bounded scan of the workspace's encrypted memory records (and,
 * only when the policy allows it and the user explicitly includes them,
 * global records owned by other workspaces). Titles, scopes, tags and pin
 * state come from the scan summary; a body is re-read on demand from the one
 * record the user opened, never from the summary. Every write goes through the
 * memory repository with its optimistic revision, and an undecodable record is
 * shown as unreadable with no destructive action.
 *
 * The workspace is addressed by the `workspaceId` search parameter so the
 * surface stays one route shared by every workspace.
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Redirect, useLocalSearchParams, useRouter } from 'expo-router';
import { Share, StyleSheet, Switch, View } from 'react-native';
import {
  decodeMemoryDocument,
  encodeMemoryDocument,
  exportMemoryMarkdown,
  memoryDocumentSource,
  parseMemoryDocument,
  rememberMemory,
  scanMemoryRecords,
  t,
  type MemoryAccess,
  type MemoryMarkdownExport,
  type MemoryRecordDocument,
  type MemoryScanResult,
  type MemoryScope,
  type MemoryScopeRef,
  type MemorySummary,
  type MessageKey,
} from '@pi-mobile/core';
import type { MemoryRef, MemoryRepository, StoredWorkspace } from '@pi-mobile/storage';

import { mobileErrorMessageKey } from '../../components/Errors';
import { useStorageContext } from '../../components/StorageProvider';
import {
  AlertText,
  AppTextInput,
  BodyText,
  Chip,
  DangerButton,
  Field,
  Heading,
  Loading,
  Panel,
  PrimaryButton,
  Screen,
  SecondaryButton,
  useAccessibilityFocus,
  usePaletteStyles,
} from '../../components/Ui';
import { createId, currentTimestamp } from '../../lib/storage';
import { tokens, type Palette } from '../../tokens';

interface OpenRecord {
  readonly ref: MemoryRef;
  readonly document: MemoryRecordDocument;
}

interface EditDraft {
  readonly title: string;
  readonly body: string;
  readonly tags: string;
  readonly pinned: boolean;
}

interface CreateDraft {
  readonly title: string;
  readonly body: string;
  readonly tags: string;
  readonly scope: 'workspace' | 'global';
}

const EMPTY_EDIT_DRAFT: EditDraft = Object.freeze({ title: '', body: '', tags: '', pinned: false });
const EMPTY_CREATE_DRAFT: CreateDraft = Object.freeze({
  title: '',
  body: '',
  tags: '',
  scope: 'workspace',
});

function firstParam(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** Stable identity of one record across workspaces (ids share one namespace). */
function recordKey(ref: MemoryRef): string {
  return `${ref.workspaceId}/${ref.memoryId}`;
}

/** Comma-separated tag text -> the contract's list (trimmed, non-empty, unique). */
function parseTags(value: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of value.split(',')) {
    const tag = part.trim();
    if (tag.length > 0 && !seen.has(tag)) {
      seen.add(tag);
      tags.push(tag);
    }
  }
  return tags;
}

/** The date part of an ISO timestamp: data, not copy. */
function ageOf(createdAt: string): string {
  return createdAt.slice(0, 10);
}

function scopeLabel(scope: MemoryScopeRef): string {
  return scope.kind === 'global' ? t('memory.scope.global') : t('memory.scope.workspace');
}

/**
 * One bounded view of memory. With `includeGlobal` the refs span every
 * workspace and the same 500-record/16 MiB scan runs; only global summaries
 * and the current workspace's own records are kept. Other workspaces'
 * non-global summaries are dropped here and never rendered.
 */
async function loadMemoryView(
  repository: MemoryRepository,
  workspaceId: string,
  includeGlobal: boolean,
): Promise<MemoryScanResult> {
  const refs = includeGlobal
    ? await repository.listMemoryRefs()
    : await repository.listMemoryRefs(workspaceId);
  const result = await scanMemoryRecords(memoryDocumentSource(repository, refs));
  if (!includeGlobal) {
    return result;
  }
  return {
    ...result,
    summaries: result.summaries.filter(
      (summary) => summary.scope.kind === 'global' || summary.ref.workspaceId === workspaceId,
    ),
    unreadable: result.unreadable.filter((entry) => entry.ref.workspaceId === workspaceId),
  };
}

function matchesSearch(summary: MemorySummary, query: string): boolean {
  if (query.length === 0) {
    return true;
  }
  return (
    summary.title.toLowerCase().includes(query) ||
    summary.body.toLowerCase().includes(query) ||
    summary.tags.some((tag) => tag.toLowerCase().includes(query))
  );
}

export default function MemoryScreen() {
  const styles = usePaletteStyles(buildStyles);
  const params = useLocalSearchParams<{ workspaceId?: string | string[] }>();
  const workspaceId = firstParam(params.workspaceId);
  const { storage, vaultState } = useStorageContext();
  const router = useRouter();
  const repository: MemoryRepository | null = storage === null ? null : storage.store;

  const [workspace, setWorkspace] = useState<StoredWorkspace | null>(null);
  const [scan, setScan] = useState<MemoryScanResult | null>(null);
  const [includeGlobal, setIncludeGlobal] = useState(false);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [errorKey, setErrorKey] = useState<MessageKey | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [opened, setOpened] = useState<OpenRecord | null>(null);
  const [editing, setEditing] = useState(false);
  const [editDraft, setEditDraft] = useState<EditDraft>(EMPTY_EDIT_DRAFT);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [confirmDeleteAll, setConfirmDeleteAll] = useState(false);
  const [creating, setCreating] = useState(false);
  const [createDraft, setCreateDraft] = useState<CreateDraft>(EMPTY_CREATE_DRAFT);
  const [exportPreview, setExportPreview] = useState<MemoryMarkdownExport | null>(null);
  const headingRef = useAccessibilityFocus<View>(
    `memory:${workspaceId ?? 'none'}:${errorKey ?? 'ok'}`,
  );

  const allowGlobal = workspace?.document.policy.allowGlobalMemory ?? false;
  const memoryCeiling: MemoryScope = workspace?.document.memoryScope ?? 'off';

  const refresh = useCallback((): void => {
    setRefreshToken((token) => token + 1);
  }, []);

  useEffect(() => {
    if (storage === null || workspaceId === undefined || vaultState !== 'unlocked') {
      return;
    }
    let cancelled = false;
    void storage.store
      .get(workspaceId)
      .then((value) => {
        if (!cancelled) {
          setWorkspace(value);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorKey(mobileErrorMessageKey(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [storage, workspaceId, vaultState]);

  useEffect(() => {
    if (repository === null || workspace === null) {
      return;
    }
    let cancelled = false;
    setBusy(true);
    setErrorKey(null);
    loadMemoryView(repository, workspace.document.workspace_id, includeGlobal && allowGlobal)
      .then((result) => {
        if (!cancelled) {
          setScan(result);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorKey(mobileErrorMessageKey(error));
        }
      })
      .finally(() => {
        if (!cancelled) {
          setBusy(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repository, workspace, includeGlobal, allowGlobal, refreshToken]);

  const query = search.trim().toLowerCase();
  const visible = useMemo(
    () => (scan?.summaries ?? []).filter((summary) => matchesSearch(summary, query)),
    [scan, query],
  );
  const unpinnedWorkspace = (scan?.summaries ?? []).filter(
    (summary) => !summary.pinned && summary.scope.kind === 'workspace',
  ).length;
  const unpinnedGlobal = (scan?.summaries ?? []).filter(
    (summary) => !summary.pinned && summary.scope.kind === 'global',
  ).length;

  async function reRead(ref: MemoryRef): Promise<OpenRecord | null> {
    if (repository === null) {
      return null;
    }
    const stored = await repository.getMemory(ref);
    const decoded = decodeMemoryDocument(stored.document);
    if (!decoded.ok) {
      setErrorKey('memory.unreadable');
      return null;
    }
    return { ref: stored.ref, document: decoded.value };
  }

  async function viewRecord(ref: MemoryRef): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    try {
      const record = await reRead(ref);
      if (record !== null) {
        setOpened(record);
        setEditing(false);
        setConfirmDelete(null);
        setExportPreview(null);
      }
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function togglePin(ref: MemoryRef): Promise<void> {
    setBusy(true);
    setErrorKey(null);
    try {
      const record = await reRead(ref);
      if (record === null) {
        return;
      }
      const parsed = parseMemoryDocument({
        ...record.document,
        pinned: !record.document.pinned,
      });
      if (!parsed.ok || repository === null) {
        setErrorKey('error.generic');
        return;
      }
      const stored = await repository.updateMemory({
        ref: record.ref,
        expectedRevision: record.ref.revision,
        document: encodeMemoryDocument(parsed.value),
      });
      if (opened?.ref.memoryId === stored.ref.memoryId) {
        setOpened({ ref: stored.ref, document: parsed.value });
      }
      refresh();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  function startEdit(): void {
    if (opened === null) {
      return;
    }
    setEditDraft({
      title: opened.document.title,
      body: opened.document.body,
      tags: opened.document.tags.join(', '),
      pinned: opened.document.pinned,
    });
    setEditing(true);
    setConfirmDelete(null);
  }

  async function saveEdit(): Promise<void> {
    if (opened === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      const parsed = parseMemoryDocument({
        ...opened.document,
        title: editDraft.title,
        body: editDraft.body,
        tags: parseTags(editDraft.tags),
        pinned: editDraft.pinned,
      });
      if (!parsed.ok || repository === null) {
        setErrorKey('error.generic');
        return;
      }
      const stored = await repository.updateMemory({
        ref: opened.ref,
        expectedRevision: opened.ref.revision,
        document: encodeMemoryDocument(parsed.value),
      });
      setOpened({ ref: stored.ref, document: parsed.value });
      setEditing(false);
      refresh();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecord(ref: MemoryRef): Promise<void> {
    if (repository === null) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      await repository.deleteMemory(ref, ref.revision);
      if (opened?.ref.memoryId === ref.memoryId) {
        setOpened(null);
        setEditing(false);
      }
      setConfirmDelete(null);
      refresh();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllUnpinned(): Promise<void> {
    if (repository === null) {
      return;
    }
    const targets = (scan?.summaries ?? []).filter((summary) => !summary.pinned);
    setBusy(true);
    setErrorKey(null);
    try {
      for (const target of targets) {
        await repository.deleteMemory(target.ref, target.ref.revision);
      }
      if (
        opened !== null &&
        targets.some((target) => target.ref.memoryId === opened.ref.memoryId)
      ) {
        setOpened(null);
        setEditing(false);
      }
      setConfirmDeleteAll(false);
      refresh();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function createRecord(): Promise<void> {
    if (repository === null || workspaceId === undefined) {
      return;
    }
    setBusy(true);
    setErrorKey(null);
    try {
      const scope: MemoryScopeRef =
        createDraft.scope === 'global' ? { kind: 'global' } : { kind: 'workspace', workspaceId };
      const access: MemoryAccess = {
        scope: createDraft.scope === 'global' ? 'global' : 'workspace',
        canReadWorkspace: true,
        canReadGlobal: allowGlobal,
      };
      const result = await rememberMemory({
        target: repository,
        workspaceId,
        access,
        document: {
          id: createId(),
          kind: 'note',
          scope,
          title: createDraft.title,
          body: createDraft.body,
          provenance: { source: 'user', createdAt: currentTimestamp() },
          tags: parseTags(createDraft.tags),
          confidence: 1,
          pinned: false,
        },
      });
      if (!result.written) {
        setErrorKey(result.reason === 'global-denied' ? 'memory.globalDisabled' : 'error.generic');
        return;
      }
      setCreateDraft(EMPTY_CREATE_DRAFT);
      setCreating(false);
      refresh();
    } catch (error) {
      setErrorKey(mobileErrorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  const includeToggleAllowed = allowGlobal && memoryCeiling === 'global';

  if (vaultState !== 'unlocked') {
    return <Redirect href="/" />;
  }
  if (workspaceId === undefined) {
    return <Redirect href="/workspace" />;
  }

  return (
    <Screen scroll>
      <View style={styles.header}>
        <View ref={headingRef} accessible accessibilityRole="header">
          <Heading level={1}>{t('memory.title')}</Heading>
        </View>
        <SecondaryButton label={t('memory.back')} onPress={() => router.back()} />
      </View>

      {errorKey === null ? null : <AlertText>{t(errorKey)}</AlertText>}

      {workspace === null ? (
        <Loading label={t('memory.title')} />
      ) : (
        <Panel>
          <View style={styles.rowBetween}>
            <Heading level={2}>{t('memory.title')}</Heading>
            <Chip>
              {t('memory.count')}: {String(scan?.summaries.length ?? 0)}
            </Chip>
          </View>

          <AppTextInput
            label={t('memory.search')}
            value={search}
            editable={!busy}
            onChangeText={setSearch}
          />

          {includeToggleAllowed ? (
            <View style={styles.inline}>
              <BodyText>{t('memory.includeGlobal')}</BodyText>
              <Switch
                accessibilityLabel={t('memory.includeGlobal')}
                value={includeGlobal}
                disabled={busy}
                onValueChange={setIncludeGlobal}
              />
            </View>
          ) : null}

          <View style={styles.row}>
            <SecondaryButton
              label={t('memory.remember')}
              disabled={busy}
              onPress={() => {
                setCreating((open) => !open);
              }}
            />
            <DangerButton
              label={t('memory.deleteAllUnpinned')}
              disabled={busy || (unpinnedWorkspace === 0 && unpinnedGlobal === 0)}
              onPress={() => {
                setConfirmDeleteAll(true);
              }}
            />
          </View>

          {!allowGlobal && memoryCeiling === 'global' ? (
            <BodyText muted>{t('memory.globalDisabled')}</BodyText>
          ) : null}

          {scan?.truncated === true ? <BodyText muted>{t('memory.truncated')}</BodyText> : null}
          <BodyText muted>{t('memory.snapshotScope')}</BodyText>
          <BodyText muted>{t('memory.retentionHint')}</BodyText>

          {confirmDeleteAll ? (
            <View style={styles.fieldGroup}>
              <AlertText>{t('memory.deleteAllConfirm')}</AlertText>
              <AlertText>{t('memory.snapshotDeleteWarning')}</AlertText>
              <BodyText muted>
                {t('memory.scope.workspace')}: {String(unpinnedWorkspace)} ·{' '}
                {t('memory.scope.global')}: {String(unpinnedGlobal)}
              </BodyText>
              <View style={styles.row}>
                <DangerButton
                  label={t('common.confirm')}
                  busy={busy}
                  onPress={() => void deleteAllUnpinned()}
                />
                <SecondaryButton
                  label={t('common.cancel')}
                  disabled={busy}
                  onPress={() => {
                    setConfirmDeleteAll(false);
                  }}
                />
              </View>
            </View>
          ) : null}

          {creating ? (
            <View style={styles.fieldGroup}>
              <Heading level={3}>{t('memory.rememberTitle')}</Heading>
              <Field label={t('memory.title')}>
                <AppTextInput
                  label={t('memory.title')}
                  value={createDraft.title}
                  editable={!busy}
                  onChangeText={(title) => {
                    setCreateDraft((draft) => ({ ...draft, title }));
                  }}
                />
              </Field>
              <Field label={t('memory.rememberPreview')}>
                <AppTextInput
                  label={t('memory.rememberPreview')}
                  value={createDraft.body}
                  editable={!busy}
                  multiline
                  onChangeText={(body) => {
                    setCreateDraft((draft) => ({ ...draft, body }));
                  }}
                />
              </Field>
              <Field label={t('memory.edit')}>
                <AppTextInput
                  label={t('memory.edit')}
                  value={createDraft.tags}
                  editable={!busy}
                  onChangeText={(tags) => {
                    setCreateDraft((draft) => ({ ...draft, tags }));
                  }}
                />
              </Field>
              <View style={styles.fieldGroup}>
                <BodyText>{t('workspace.memoryScopeLabel')}</BodyText>
                <View style={styles.row} accessibilityRole="radiogroup">
                  {(['workspace', 'global'] as const).map((scope) =>
                    scope === 'global' && !allowGlobal ? null : (
                      <SecondaryButton
                        key={scope}
                        label={
                          scope === 'global'
                            ? t('memory.scope.global')
                            : t('memory.scope.workspace')
                        }
                        disabled={busy}
                        style={createDraft.scope === scope ? styles.selectedOption : undefined}
                        onPress={() => {
                          setCreateDraft((draft) => ({ ...draft, scope }));
                        }}
                      />
                    ),
                  )}
                </View>
              </View>
              <View style={styles.row}>
                <PrimaryButton
                  label={t('memory.rememberSave')}
                  busy={busy}
                  onPress={() => void createRecord()}
                />
                <SecondaryButton
                  label={t('memory.rememberCancel')}
                  disabled={busy}
                  onPress={() => {
                    setCreating(false);
                    setCreateDraft(EMPTY_CREATE_DRAFT);
                  }}
                />
              </View>
            </View>
          ) : null}

          {visible.length === 0 && (scan?.summaries.length ?? 0) === 0 ? (
            <BodyText muted>{t('memory.empty')}</BodyText>
          ) : (
            visible.map((summary) => {
              const key = recordKey(summary.ref);
              const isOpened = opened?.ref.memoryId === summary.ref.memoryId;
              return (
                <View key={key} style={styles.listItem}>
                  <View style={styles.row}>
                    <BodyText>{summary.title}</BodyText>
                    <Chip>{scopeLabel(summary.scope)}</Chip>
                    {summary.pinned ? <Chip>{t('memory.pinned')}</Chip> : null}
                  </View>
                  <BodyText muted>
                    {t('session.updatedAt')}: {ageOf(summary.createdAt)}
                  </BodyText>
                  {summary.tags.length > 0 ? (
                    <View style={styles.row}>
                      {summary.tags.map((tag) => (
                        <Chip key={tag}>{tag}</Chip>
                      ))}
                    </View>
                  ) : null}
                  <View style={styles.row}>
                    <SecondaryButton
                      label={t('memory.view')}
                      disabled={busy}
                      onPress={() => void viewRecord(summary.ref)}
                    />
                    <SecondaryButton
                      label={summary.pinned ? t('memory.unpin') : t('memory.pin')}
                      disabled={busy}
                      onPress={() => void togglePin(summary.ref)}
                    />
                    {confirmDelete === key ? (
                      <View style={styles.row} accessibilityLabel={t('memory.delete')}>
                        <BodyText muted>{t('memory.deleteConfirm')}</BodyText>
                        <BodyText muted>{t('memory.snapshotDeleteWarning')}</BodyText>
                        <DangerButton
                          label={t('common.confirm')}
                          busy={busy}
                          onPress={() => void deleteRecord(summary.ref)}
                        />
                        <SecondaryButton
                          label={t('common.cancel')}
                          disabled={busy}
                          onPress={() => {
                            setConfirmDelete(null);
                          }}
                        />
                      </View>
                    ) : (
                      <SecondaryButton
                        label={t('memory.delete')}
                        disabled={busy}
                        onPress={() => {
                          setConfirmDelete(key);
                        }}
                      />
                    )}
                  </View>

                  {isOpened && opened !== null ? (
                    <View style={styles.fieldGroup}>
                      {editing ? (
                        <>
                          <Field label={t('memory.title')}>
                            <AppTextInput
                              label={t('memory.title')}
                              value={editDraft.title}
                              editable={!busy}
                              onChangeText={(title) => {
                                setEditDraft((draft) => ({ ...draft, title }));
                              }}
                            />
                          </Field>
                          <Field label={t('memory.rememberPreview')}>
                            <AppTextInput
                              label={t('memory.rememberPreview')}
                              value={editDraft.body}
                              editable={!busy}
                              multiline
                              onChangeText={(body) => {
                                setEditDraft((draft) => ({ ...draft, body }));
                              }}
                            />
                          </Field>
                          <Field label={t('memory.edit')}>
                            <AppTextInput
                              label={t('memory.edit')}
                              value={editDraft.tags}
                              editable={!busy}
                              onChangeText={(tags) => {
                                setEditDraft((draft) => ({ ...draft, tags }));
                              }}
                            />
                          </Field>
                          <View style={styles.inline}>
                            <BodyText>{t('memory.pinned')}</BodyText>
                            <Switch
                              accessibilityLabel={t('memory.pinned')}
                              value={editDraft.pinned}
                              disabled={busy}
                              onValueChange={(pinned) => {
                                setEditDraft((draft) => ({ ...draft, pinned }));
                              }}
                            />
                          </View>
                          <View style={styles.row}>
                            <PrimaryButton
                              label={t('common.save')}
                              busy={busy}
                              onPress={() => void saveEdit()}
                            />
                            <SecondaryButton
                              label={t('common.cancel')}
                              disabled={busy}
                              onPress={() => {
                                setEditing(false);
                              }}
                            />
                          </View>
                        </>
                      ) : (
                        <>
                          <BodyText>{opened.document.body}</BodyText>
                          <View style={styles.row}>
                            <SecondaryButton
                              label={t('memory.edit')}
                              disabled={busy}
                              onPress={startEdit}
                            />
                            <SecondaryButton
                              label={t('memory.previewExport')}
                              disabled={busy}
                              onPress={() => {
                                try {
                                  setExportPreview(exportMemoryMarkdown(opened.document));
                                  setErrorKey(null);
                                } catch {
                                  setErrorKey('memory.exportFailed');
                                }
                              }}
                            />
                          </View>
                          {exportPreview !== null ? (
                            <View style={styles.fieldGroup}>
                              <BodyText>{exportPreview.text}</BodyText>
                              <PrimaryButton
                                label={t('memory.exportMarkdown')}
                                disabled={busy}
                                onPress={() => {
                                  void Share.share({
                                    message: exportPreview.text,
                                    title: exportPreview.filename,
                                  }).catch(() => {
                                    setErrorKey('memory.exportFailed');
                                  });
                                }}
                              />
                            </View>
                          ) : null}
                        </>
                      )}
                    </View>
                  ) : null}
                </View>
              );
            })
          )}

          {(scan?.unreadable ?? []).map((entry) => (
            <View key={`unreadable:${recordKey(entry.ref)}`} style={styles.listItem}>
              <BodyText>{t('memory.unreadable')}</BodyText>
              <BodyText muted>{entry.code}</BodyText>
            </View>
          ))}
        </Panel>
      )}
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
    row: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      alignItems: 'center',
      gap: tokens.space.sm,
    },
    rowBetween: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    inline: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      gap: tokens.space.md,
    },
    fieldGroup: {
      gap: tokens.space.sm,
    },
    listItem: {
      gap: tokens.space.sm,
      paddingVertical: tokens.space.sm,
      borderTopWidth: StyleSheet.hairlineWidth,
      borderTopColor: color.border,
    },
    selectedOption: {
      borderColor: color.accent,
    },
  });
