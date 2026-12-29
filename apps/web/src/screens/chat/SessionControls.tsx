/**
 * Session controls (split out of the chat screen, task 3.2): rename,
 * archive/unarchive and the two-step delete. Pure presentation of the
 * screen's existing mutation handlers — no behavior of its own except the
 * rename input and the delete confirmation step.
 */
import { useState, type FormEvent } from 'react';
import { t, type ProjectDocument } from '@pi-mobile/core';

export interface SessionControlsProps {
  readonly disabled: boolean;
  readonly archived: boolean;
  readonly title: string;
  readonly projects: readonly ProjectDocument[];
  readonly currentProjectId: string;
  readonly onRename: (nextTitle: string) => void;
  readonly onArchive: () => void;
  readonly onMove: (destinationProjectId: string) => void;
  readonly onDelete: () => void;
}

export function SessionControls({
  disabled,
  archived,
  title,
  projects,
  currentProjectId,
  onRename,
  onArchive,
  onMove,
  onDelete,
}: SessionControlsProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [moveDestination, setMoveDestination] = useState('');
  const destinations = projects.filter(
    (project) => project.id !== currentProjectId && !project.archived,
  );

  return (
    <div className="stack">
      <div className="row">
        {renaming ? (
          <form
            className="row grow"
            onSubmit={(event: FormEvent<HTMLFormElement>) => {
              event.preventDefault();
              onRename(renameValue.trim());
              setRenaming(false);
            }}
          >
            <input
              className="input grow"
              aria-label={t('session.titleLabel')}
              value={renameValue}
              autoFocus
              onChange={(event) => {
                setRenameValue(event.target.value);
              }}
            />
            <button className="button button-small" type="submit">
              {t('common.save')}
            </button>
            <button
              className="button button-small"
              type="button"
              onClick={() => {
                setRenaming(false);
              }}
            >
              {t('common.cancel')}
            </button>
          </form>
        ) : (
          <button
            className="button button-small"
            type="button"
            disabled={disabled}
            onClick={() => {
              setRenameValue(title);
              setRenaming(true);
            }}
          >
            {t('session.rename')}
          </button>
        )}

        <button
          className="button button-small"
          type="button"
          disabled={disabled}
          onClick={onArchive}
        >
          {archived ? t('session.unarchive') : t('session.archive')}
        </button>

        {!confirmingDelete ? (
          <button
            className="button button-ghost button-small"
            type="button"
            disabled={disabled}
            onClick={() => {
              setConfirmingDelete(true);
            }}
          >
            {t('session.delete')}
          </button>
        ) : (
          <span className="row" role="group" aria-label={t('session.delete')}>
            <span className="small muted">{t('session.deleteConfirm')}</span>
            <button
              className="button button-danger button-small"
              type="button"
              disabled={disabled}
              onClick={() => {
                onDelete();
                setConfirmingDelete(false);
              }}
            >
              {t('common.confirm')}
            </button>
            <button
              className="button button-small"
              type="button"
              onClick={() => {
                setConfirmingDelete(false);
              }}
            >
              {t('common.cancel')}
            </button>
          </span>
        )}
      </div>
      {destinations.length > 0 ? (
        <div className="stack">
          <div className="row">
            <label className="field grow">
              <span className="field-label">{t('project.moveSession')}</span>
              <select
                className="select"
                aria-label={t('project.moveSession')}
                value={moveDestination}
                disabled={disabled}
                onChange={(event) => {
                  setMoveDestination(event.target.value);
                }}
              >
                <option value="">{t('project.chooseDestination')}</option>
                {destinations.map((project) => (
                  <option key={project.id} value={project.id}>
                    {project.name}
                  </option>
                ))}
              </select>
            </label>
            <button
              className="button button-small"
              type="button"
              disabled={disabled || moveDestination.length === 0}
              onClick={() => {
                onMove(moveDestination);
                setMoveDestination('');
              }}
            >
              {t('project.moveSessionAction')}
            </button>
          </div>
          <p className="notice small">{t('project.sessionMoveHint')}</p>
        </div>
      ) : null}
    </div>
  );
}
