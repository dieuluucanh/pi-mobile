/**
 * Workspace management: list, create, select, edit (rename and defaults) and
 * delete.
 *
 * The form edits the workspace defaults the product stores in the encrypted
 * workspace document: use case, thinking, memory scope, system prompt and the
 * AGENTS.md/notes workspace data. Every write is delegated to the caller, which
 * goes through the storage repository; this screen never touches IndexedDB or a
 * file directly.
 */
import { useState, type FormEvent, type ReactNode } from 'react';
import { MEMORY_SCOPES, THINKING_LEVELS, t, type MessageKey } from '@pi-mobile/core';
import type { StoredWorkspace } from '@pi-mobile/storage';

import { UseCaseSelector } from '../components/UseCaseSelector.js';
import { MEMORY_SCOPE_LABELS, THINKING_LEVEL_LABELS, useCaseLabel } from '../lib/labels.js';
import {
  DEFAULT_WORKSPACE_FORM,
  isUseCaseId,
  workspaceFormValues,
  type WorkspaceFormValues,
} from '../lib/workspace.js';

export interface WorkspaceScreenProps {
  readonly workspaces: readonly StoredWorkspace[];
  readonly busy: boolean;
  readonly errorKey: MessageKey | null;
  readonly statusKey: MessageKey | null;
  readonly onCreate: (values: WorkspaceFormValues) => Promise<void>;
  readonly onUpdate: (workspace: StoredWorkspace, values: WorkspaceFormValues) => Promise<void>;
  readonly onDelete: (workspace: StoredWorkspace) => Promise<void>;
  readonly onOpen: (workspace: StoredWorkspace) => void;
}

export function WorkspaceScreen({
  workspaces,
  busy,
  errorKey,
  statusKey,
  onCreate,
  onUpdate,
  onDelete,
  onOpen,
}: WorkspaceScreenProps) {
  const [editing, setEditing] = useState<StoredWorkspace | null>(null);
  const [form, setForm] = useState<WorkspaceFormValues>(DEFAULT_WORKSPACE_FORM);
  const [nameMissing, setNameMissing] = useState(false);
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  function patch(values: Partial<WorkspaceFormValues>): void {
    setForm((current) => ({ ...current, ...values }));
  }

  function startCreate(): void {
    setEditing(null);
    setForm(DEFAULT_WORKSPACE_FORM);
    setNameMissing(false);
    setConfirmingDelete(false);
  }

  function startEdit(workspace: StoredWorkspace): void {
    setEditing(workspace);
    setForm(workspaceFormValues(workspace.document));
    setNameMissing(false);
    setConfirmingDelete(false);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (form.name.trim().length === 0) {
      setNameMissing(true);
      return;
    }
    setNameMissing(false);
    try {
      if (editing === null) {
        await onCreate(form);
      } else {
        await onUpdate(editing, form);
      }
      startCreate();
    } catch {
      // The caller records the error key; the form keeps its values.
    }
  }

  async function handleDelete(): Promise<void> {
    if (editing === null) {
      return;
    }
    try {
      await onDelete(editing);
      startCreate();
    } catch {
      // The caller records the error key.
    }
  }

  const editTarget = editing;
  let deleteSection: ReactNode = null;
  if (editTarget !== null && confirmingDelete) {
    deleteSection = (
      <div className="stack" role="group" aria-label={t('workspace.delete')}>
        <p className="alert">{t('workspace.deleteConfirm')}</p>
        <div className="row">
          <button
            className="button button-danger"
            type="button"
            disabled={busy}
            onClick={() => void handleDelete()}
          >
            {t('common.confirm')}
          </button>
          <button
            className="button"
            type="button"
            disabled={busy}
            onClick={() => {
              setConfirmingDelete(false);
            }}
          >
            {t('common.cancel')}
          </button>
        </div>
      </div>
    );
  } else if (editTarget !== null) {
    deleteSection = (
      <button
        className="button button-ghost"
        type="button"
        disabled={busy}
        onClick={() => {
          setConfirmingDelete(true);
        }}
      >
        {t('workspace.delete')}
      </button>
    );
  }

  return (
    <div className="layout-split">
      <section className="panel stack" aria-labelledby="workspace-list-title">
        <div className="row-between">
          <h2 id="workspace-list-title" className="panel-title">
            {t('workspace.select')}
          </h2>
          <button className="button button-small" type="button" onClick={startCreate}>
            {t('workspace.create')}
          </button>
        </div>

        {workspaces.length === 0 ? (
          <p className="muted">{t('workspace.empty')}</p>
        ) : (
          <ul className="list">
            {workspaces.map((workspace) => {
              const active = editing?.document.workspace_id === workspace.document.workspace_id;
              const useCaseId = isUseCaseId(workspace.document.useCase)
                ? workspace.document.useCase
                : 'general';
              return (
                <li
                  key={workspace.document.workspace_id}
                  className="list-item"
                  data-active={active}
                >
                  <button
                    className="list-item-button"
                    type="button"
                    aria-pressed={active}
                    onClick={() => {
                      startEdit(workspace);
                    }}
                  >
                    <span className="list-item-title">{workspace.document.name}</span>
                    <span className="row small muted">
                      {useCaseLabel(useCaseId)}
                      {' · '}
                      {String(workspace.document.sessionIndex.length)}
                    </span>
                  </button>
                  <button
                    className="button button-small"
                    type="button"
                    onClick={() => {
                      onOpen(workspace);
                    }}
                  >
                    {t('workspace.select')}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="panel stack" aria-labelledby="workspace-form-title">
        <h2 id="workspace-form-title" className="panel-title">
          {editing === null ? t('workspace.create') : t('workspace.rename')}
        </h2>

        <form className="stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="workspace-name">
              {t('workspace.nameLabel')}
            </label>
            <input
              id="workspace-name"
              className="input"
              value={form.name}
              aria-invalid={nameMissing}
              aria-describedby={nameMissing ? 'workspace-name-error' : undefined}
              onChange={(event) => {
                patch({ name: event.target.value });
              }}
            />
            {nameMissing ? (
              <p id="workspace-name-error" className="alert" role="alert">
                {t('workspace.nameRequired')}
              </p>
            ) : null}
          </div>

          <UseCaseSelector
            id="workspace-use-case"
            value={form.useCaseId}
            disabled={busy}
            onChange={(useCaseId) => {
              patch({ useCaseId });
            }}
          />

          <fieldset className="field fieldset-reset">
            <legend className="field-label">{t('workspace.thinkingLabel')}</legend>
            <div className="row">
              <label className="row">
                <input
                  type="checkbox"
                  checked={form.thinkingEnabled}
                  disabled={busy}
                  onChange={(event) => {
                    patch({ thinkingEnabled: event.target.checked });
                  }}
                />
                {t('workspace.thinkingLabel')}
              </label>
              <select
                className="select"
                aria-label={t('workspace.thinkingLabel')}
                value={form.thinkingLevel}
                disabled={busy || !form.thinkingEnabled}
                onChange={(event) => {
                  const level = THINKING_LEVELS.find(
                    (candidate) => candidate === event.target.value,
                  );
                  if (level !== undefined) {
                    patch({ thinkingLevel: level });
                  }
                }}
              >
                {THINKING_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    {THINKING_LEVEL_LABELS[level]}
                  </option>
                ))}
              </select>
            </div>
          </fieldset>

          <div className="field">
            <label className="field-label" htmlFor="workspace-memory-scope">
              {t('workspace.memoryScopeLabel')}
            </label>
            <select
              id="workspace-memory-scope"
              className="select"
              value={form.memoryScope}
              disabled={busy}
              onChange={(event) => {
                const scope = MEMORY_SCOPES.find((candidate) => candidate === event.target.value);
                if (scope !== undefined) {
                  patch({ memoryScope: scope });
                }
              }}
            >
              {MEMORY_SCOPES.map((scope) => (
                <option key={scope} value={scope}>
                  {MEMORY_SCOPE_LABELS[scope]}
                </option>
              ))}
            </select>
          </div>

          {form.memoryScope === 'global' ? (
            <fieldset className="field fieldset-reset">
              <legend className="visually-hidden">{t('workspace.allowGlobalMemoryLabel')}</legend>
              <label className="row" htmlFor="workspace-allow-global-memory">
                <input
                  id="workspace-allow-global-memory"
                  type="checkbox"
                  checked={form.allowGlobalMemory}
                  disabled={busy}
                  aria-describedby="workspace-allow-global-memory-hint"
                  onChange={(event) => {
                    patch({ allowGlobalMemory: event.target.checked });
                  }}
                />
                {t('workspace.allowGlobalMemoryLabel')}
              </label>
              <p id="workspace-allow-global-memory-hint" className="notice">
                {t('workspace.allowGlobalMemoryHint')}
              </p>
            </fieldset>
          ) : null}

          <div className="field">
            <label className="field-label" htmlFor="workspace-system-prompt">
              {t('workspace.systemPromptLabel')}
            </label>
            <textarea
              id="workspace-system-prompt"
              className="textarea"
              value={form.systemPrompt}
              disabled={busy}
              onChange={(event) => {
                patch({ systemPrompt: event.target.value });
              }}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="workspace-agents-md">
              {t('workspace.agentsMdLabel')}
            </label>
            <textarea
              id="workspace-agents-md"
              className="textarea"
              value={form.agentsMd}
              disabled={busy}
              onChange={(event) => {
                patch({ agentsMd: event.target.value });
              }}
            />
          </div>

          <div className="field">
            <label className="field-label" htmlFor="workspace-notes">
              {t('workspace.notesLabel')}
            </label>
            <textarea
              id="workspace-notes"
              className="textarea"
              value={form.notes}
              disabled={busy}
              onChange={(event) => {
                patch({ notes: event.target.value });
              }}
            />
          </div>

          {errorKey !== null ? (
            <p className="alert" role="alert">
              {t(errorKey)}
            </p>
          ) : null}
          {statusKey !== null ? (
            <p className="status" role="status">
              {t(statusKey)}
            </p>
          ) : null}

          <div className="row">
            <button className="button button-primary" type="submit" disabled={busy}>
              {t('common.save')}
            </button>
            {editTarget === null ? null : (
              <button
                className="button"
                type="button"
                disabled={busy}
                onClick={() => {
                  onOpen(editTarget);
                }}
              >
                {t('workspace.select')}
              </button>
            )}
          </div>
        </form>

        {deleteSection}
      </section>
    </div>
  );
}
