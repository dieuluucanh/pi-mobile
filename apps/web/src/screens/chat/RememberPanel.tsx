/**
 * Remember-this-message consent form (split out of the chat screen,
 * task 3.2). An editable draft only: NOTHING is written until Save, and the
 * scope options are the ones policy already allows.
 */
import { type FormEvent } from 'react';
import { t } from '@pi-mobile/core';

export interface RememberDraft {
  readonly id: string;
  readonly sessionId: string;
  readonly createdAt: string;
  readonly title: string;
  readonly body: string;
  readonly scope: 'workspace' | 'global';
}

export interface RememberPanelProps {
  readonly draft: RememberDraft;
  readonly busy: boolean;
  readonly globalAllowed: boolean;
  readonly onChange: (draft: RememberDraft) => void;
  readonly onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  readonly onCancel: () => void;
}

export function RememberPanel({
  draft,
  busy,
  globalAllowed,
  onChange,
  onSubmit,
  onCancel,
}: RememberPanelProps) {
  return (
    <form className="stack" onSubmit={onSubmit}>
      <h3 className="panel-title">{t('memory.rememberTitle')}</h3>
      <div className="field">
        <label className="field-label" htmlFor="chat-remember-title">
          {t('memory.title')}
        </label>
        <input
          id="chat-remember-title"
          className="input"
          value={draft.title}
          disabled={busy}
          onChange={(event) => {
            onChange({ ...draft, title: event.target.value });
          }}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="chat-remember-body">
          {t('memory.rememberPreview')}
        </label>
        <textarea
          id="chat-remember-body"
          className="textarea"
          value={draft.body}
          disabled={busy}
          onChange={(event) => {
            onChange({ ...draft, body: event.target.value });
          }}
        />
      </div>
      <div className="field">
        <label className="field-label" htmlFor="chat-remember-scope">
          {t('workspace.memoryScopeLabel')}
        </label>
        <select
          id="chat-remember-scope"
          className="select"
          value={draft.scope}
          disabled={busy}
          onChange={(event) => {
            onChange({
              ...draft,
              scope: event.target.value === 'global' ? 'global' : 'workspace',
            });
          }}
        >
          <option value="workspace">{t('memory.scope.workspace')}</option>
          {globalAllowed ? <option value="global">{t('memory.scope.global')}</option> : null}
        </select>
      </div>
      <div className="row">
        <button className="button button-primary" type="submit" disabled={busy}>
          {t('memory.rememberSave')}
        </button>
        <button className="button" type="button" disabled={busy} onClick={onCancel}>
          {t('memory.rememberCancel')}
        </button>
      </div>
    </form>
  );
}
