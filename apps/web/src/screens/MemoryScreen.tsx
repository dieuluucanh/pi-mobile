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
 */
import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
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

import { errorMessageKey } from '../lib/errors.js';
import { newId } from '../lib/storage.js';

export interface MemoryScreenProps {
  readonly workspace: StoredWorkspace;
  readonly repository: MemoryRepository;
  readonly onBack: () => void;
}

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

export function MemoryScreen({ workspace, repository, onBack }: MemoryScreenProps) {
  const workspaceId = workspace.document.workspace_id;
  const allowGlobal = workspace.document.policy.allowGlobalMemory;
  const memoryCeiling: MemoryScope = workspace.document.memoryScope;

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

  const refresh = useCallback((): void => {
    setRefreshToken((token) => token + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBusy(true);
    setErrorKey(null);
    loadMemoryView(repository, workspaceId, includeGlobal && allowGlobal)
      .then((result) => {
        if (!cancelled) {
          setScan(result);
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setErrorKey(errorMessageKey(error));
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
  }, [repository, workspaceId, includeGlobal, allowGlobal, refreshToken]);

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
      setErrorKey(errorMessageKey(error));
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
      if (!parsed.ok) {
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
      setErrorKey(errorMessageKey(error));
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

  async function saveEdit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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
      if (!parsed.ok) {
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
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteRecord(ref: MemoryRef): Promise<void> {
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
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  async function deleteAllUnpinned(): Promise<void> {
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
      setErrorKey(errorMessageKey(error));
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function createRecord(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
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
          id: newId(),
          kind: 'note',
          scope,
          title: createDraft.title,
          body: createDraft.body,
          provenance: { source: 'user', createdAt: new Date().toISOString() },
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
      setErrorKey(errorMessageKey(error));
    } finally {
      setBusy(false);
    }
  }

  const includeToggleAllowed = allowGlobal && memoryCeiling === 'global';

  return (
    <div className="stack">
      <div className="row-between">
        <h2 className="panel-title">{t('memory.title')}</h2>
        <button className="button button-small" type="button" onClick={onBack}>
          {t('memory.back')}
        </button>
      </div>

      {errorKey !== null ? (
        <p className="alert" role="alert">
          {t(errorKey)}
        </p>
      ) : null}

      <section className="panel stack" aria-labelledby="memory-list-title">
        <div className="row-between">
          <h3 id="memory-list-title" className="panel-title">
            {t('memory.title')}
          </h3>
          <span className="badge" aria-live="polite">
            {t('memory.count')}: {scan?.summaries.length ?? 0}
          </span>
        </div>

        <div className="row memory-toolbar">
          <input
            className="input"
            type="search"
            value={search}
            placeholder={t('memory.search')}
            aria-label={t('memory.search')}
            onChange={(event) => {
              setSearch(event.target.value);
            }}
          />
          {includeToggleAllowed ? (
            <label className="row">
              <input
                type="checkbox"
                checked={includeGlobal}
                disabled={busy}
                onChange={(event) => {
                  setIncludeGlobal(event.target.checked);
                }}
              />
              {t('memory.includeGlobal')}
            </label>
          ) : null}
          <button
            className="button button-small"
            type="button"
            disabled={busy}
            onClick={() => {
              setCreating((open) => !open);
            }}
          >
            {t('memory.remember')}
          </button>
          <button
            className="button button-small button-danger"
            type="button"
            disabled={busy || (unpinnedWorkspace === 0 && unpinnedGlobal === 0)}
            onClick={() => {
              setConfirmDeleteAll(true);
            }}
          >
            {t('memory.deleteAllUnpinned')}
          </button>
        </div>

        {!allowGlobal && memoryCeiling === 'global' ? (
          <p className="notice">{t('memory.globalDisabled')}</p>
        ) : null}

        {scan?.truncated === true ? <p className="notice">{t('memory.truncated')}</p> : null}
        <p className="notice">{t('memory.snapshotScope')}</p>
        <p className="notice">{t('memory.retentionHint')}</p>

        {confirmDeleteAll ? (
          <div className="stack" role="group" aria-label={t('memory.deleteAllUnpinned')}>
            <p className="alert">{t('memory.deleteAllConfirm')}</p>
            <p className="alert">{t('memory.snapshotDeleteWarning')}</p>
            <p className="small muted">
              {t('memory.scope.workspace')}: {unpinnedWorkspace} · {t('memory.scope.global')}:{' '}
              {unpinnedGlobal}
            </p>
            <div className="row">
              <button
                className="button button-danger"
                type="button"
                disabled={busy}
                onClick={() => void deleteAllUnpinned()}
              >
                {t('common.confirm')}
              </button>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => {
                  setConfirmDeleteAll(false);
                }}
              >
                {t('common.cancel')}
              </button>
            </div>
          </div>
        ) : null}

        {creating ? (
          <form className="stack" onSubmit={(event) => void createRecord(event)}>
            <h4 className="panel-title">{t('memory.rememberTitle')}</h4>
            <div className="field">
              <label className="field-label" htmlFor="memory-create-title">
                {t('memory.title')}
              </label>
              <input
                id="memory-create-title"
                className="input"
                value={createDraft.title}
                disabled={busy}
                onChange={(event) => {
                  setCreateDraft((draft) => ({ ...draft, title: event.target.value }));
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="memory-create-body">
                {t('memory.rememberPreview')}
              </label>
              <textarea
                id="memory-create-body"
                className="textarea"
                value={createDraft.body}
                disabled={busy}
                onChange={(event) => {
                  setCreateDraft((draft) => ({ ...draft, body: event.target.value }));
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="memory-create-tags">
                {t('memory.edit')}
              </label>
              <input
                id="memory-create-tags"
                className="input"
                value={createDraft.tags}
                disabled={busy}
                onChange={(event) => {
                  setCreateDraft((draft) => ({ ...draft, tags: event.target.value }));
                }}
              />
            </div>
            <div className="field">
              <label className="field-label" htmlFor="memory-create-scope">
                {t('workspace.memoryScopeLabel')}
              </label>
              <select
                id="memory-create-scope"
                className="select"
                value={createDraft.scope}
                disabled={busy}
                onChange={(event) => {
                  setCreateDraft((draft) => ({
                    ...draft,
                    scope: event.target.value === 'global' ? 'global' : 'workspace',
                  }));
                }}
              >
                <option value="workspace">{t('memory.scope.workspace')}</option>
                {allowGlobal ? <option value="global">{t('memory.scope.global')}</option> : null}
              </select>
            </div>
            <div className="row">
              <button className="button button-primary" type="submit" disabled={busy}>
                {t('memory.rememberSave')}
              </button>
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => {
                  setCreating(false);
                  setCreateDraft(EMPTY_CREATE_DRAFT);
                }}
              >
                {t('memory.rememberCancel')}
              </button>
            </div>
          </form>
        ) : null}

        {visible.length === 0 && (scan?.summaries.length ?? 0) === 0 ? (
          <p className="muted">{t('memory.empty')}</p>
        ) : (
          <ul className="list memory-list">
            {visible.map((summary) => {
              const key = recordKey(summary.ref);
              const isOpened = opened?.ref.memoryId === summary.ref.memoryId;
              return (
                <li className="list-item memory-row" key={key}>
                  <div className="stack grow">
                    <div className="row">
                      <strong className="memory-title">{summary.title}</strong>
                      <span className="badge">{scopeLabel(summary.scope)}</span>
                      {summary.pinned ? <span className="badge">{t('memory.pinned')}</span> : null}
                      <span className="small muted">
                        {t('session.updatedAt')}: {ageOf(summary.createdAt)}
                      </span>
                    </div>
                    {summary.tags.length > 0 ? (
                      <div className="row memory-tags">
                        {summary.tags.map((tag) => (
                          <span className="chip chip-badge" key={tag}>
                            {tag}
                          </span>
                        ))}
                      </div>
                    ) : null}
                    <div className="row">
                      <button
                        className="button button-small"
                        type="button"
                        disabled={busy}
                        onClick={() => void viewRecord(summary.ref)}
                      >
                        {t('memory.view')}
                      </button>
                      <button
                        className="button button-small"
                        type="button"
                        disabled={busy}
                        onClick={() => void togglePin(summary.ref)}
                      >
                        {summary.pinned ? t('memory.unpin') : t('memory.pin')}
                      </button>
                      {confirmDelete === key ? (
                        <span className="row" role="group" aria-label={t('memory.delete')}>
                          <span className="small muted">{t('memory.deleteConfirm')}</span>
                          <span className="small muted">{t('memory.snapshotDeleteWarning')}</span>
                          <button
                            className="button button-danger button-small"
                            type="button"
                            disabled={busy}
                            onClick={() => void deleteRecord(summary.ref)}
                          >
                            {t('common.confirm')}
                          </button>
                          <button
                            className="button button-small"
                            type="button"
                            disabled={busy}
                            onClick={() => {
                              setConfirmDelete(null);
                            }}
                          >
                            {t('common.cancel')}
                          </button>
                        </span>
                      ) : (
                        <button
                          className="button button-small button-ghost"
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setConfirmDelete(key);
                          }}
                        >
                          {t('memory.delete')}
                        </button>
                      )}
                    </div>

                    {isOpened && opened !== null ? (
                      <div className="stack memory-detail">
                        {editing ? (
                          <form className="stack" onSubmit={(event) => void saveEdit(event)}>
                            <div className="field">
                              <label className="field-label" htmlFor="memory-edit-title">
                                {t('memory.title')}
                              </label>
                              <input
                                id="memory-edit-title"
                                className="input"
                                value={editDraft.title}
                                disabled={busy}
                                onChange={(event) => {
                                  setEditDraft((draft) => ({
                                    ...draft,
                                    title: event.target.value,
                                  }));
                                }}
                              />
                            </div>
                            <div className="field">
                              <label className="field-label" htmlFor="memory-edit-body">
                                {t('memory.rememberPreview')}
                              </label>
                              <textarea
                                id="memory-edit-body"
                                className="textarea"
                                value={editDraft.body}
                                disabled={busy}
                                onChange={(event) => {
                                  setEditDraft((draft) => ({
                                    ...draft,
                                    body: event.target.value,
                                  }));
                                }}
                              />
                            </div>
                            <div className="field">
                              <label className="field-label" htmlFor="memory-edit-tags">
                                {t('memory.edit')}
                              </label>
                              <input
                                id="memory-edit-tags"
                                className="input"
                                value={editDraft.tags}
                                disabled={busy}
                                onChange={(event) => {
                                  setEditDraft((draft) => ({
                                    ...draft,
                                    tags: event.target.value,
                                  }));
                                }}
                              />
                            </div>
                            <label className="row">
                              <input
                                type="checkbox"
                                checked={editDraft.pinned}
                                disabled={busy}
                                onChange={(event) => {
                                  setEditDraft((draft) => ({
                                    ...draft,
                                    pinned: event.target.checked,
                                  }));
                                }}
                              />
                              {t('memory.pinned')}
                            </label>
                            <div className="row">
                              <button
                                className="button button-primary"
                                type="submit"
                                disabled={busy}
                              >
                                {t('common.save')}
                              </button>
                              <button
                                className="button"
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  setEditing(false);
                                }}
                              >
                                {t('common.cancel')}
                              </button>
                            </div>
                          </form>
                        ) : (
                          <>
                            <pre className="memory-body">{opened.document.body}</pre>
                            <div className="row">
                              <button
                                className="button button-small"
                                type="button"
                                disabled={busy}
                                onClick={startEdit}
                              >
                                {t('memory.edit')}
                              </button>
                              <button
                                className="button button-small"
                                type="button"
                                disabled={busy}
                                onClick={() => {
                                  try {
                                    setExportPreview(exportMemoryMarkdown(opened.document));
                                    setErrorKey(null);
                                  } catch {
                                    setErrorKey('memory.exportFailed');
                                  }
                                }}
                              >
                                {t('memory.previewExport')}
                              </button>
                            </div>
                            {exportPreview !== null ? (
                              <div className="stack memory-detail">
                                <pre className="memory-body">{exportPreview.text}</pre>
                                <a
                                  className="button button-primary"
                                  href={`data:text/markdown;charset=utf-8,${encodeURIComponent(exportPreview.text)}`}
                                  download={exportPreview.filename}
                                >
                                  {t('memory.exportMarkdown')}
                                </a>
                              </div>
                            ) : null}
                          </>
                        )}
                      </div>
                    ) : null}
                  </div>
                </li>
              );
            })}
            {(scan?.unreadable ?? []).map((entry) => (
              <li
                className="list-item memory-unreadable"
                key={`unreadable:${recordKey(entry.ref)}`}
              >
                <span>{t('memory.unreadable')}</span>
                <code className="small muted">{entry.code}</code>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
