/**
 * Session controls (split out of the chat screen, task 3.2): rename,
 * archive/unarchive and the two-step delete. Pure presentation of the
 * screen's existing mutation handlers — no behavior of its own except the
 * rename input and the delete confirmation step.
 */
import { useState, type FormEvent } from 'react';
import { t } from '@pi-mobile/core';

export interface SessionControlsProps {
  readonly disabled: boolean;
  readonly archived: boolean;
  readonly title: string;
  readonly onRename: (nextTitle: string) => void;
  readonly onArchive: () => void;
  readonly onDelete: () => void;
}

export function SessionControls({
  disabled,
  archived,
  title,
  onRename,
  onArchive,
  onDelete,
}: SessionControlsProps) {
  const [renaming, setRenaming] = useState(false);
  const [renameValue, setRenameValue] = useState('');
  const [confirmingDelete, setConfirmingDelete] = useState(false);

  return (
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

      <button className="button button-small" type="button" disabled={disabled} onClick={onArchive}>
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
  );
}
