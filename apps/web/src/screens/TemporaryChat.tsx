/**
 * Clearly labeled temporary in-memory chat (ADR 0006 / plan step 11).
 *
 * Used only when durable storage is unavailable, while a legacy passphrase
 * vault stays protected, or when the boot decision is recovery. It never
 * writes to IndexedDB, never touches the vault, never mixes histories and
 * makes zero provider requests. A reload loses every message and draft.
 */
import { useState, type FormEvent } from 'react';
import { t } from '@pi-mobile/core';

interface TemporaryMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
}

export function TemporaryChat() {
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<readonly TemporaryMessage[]>([]);

  function handleSubmit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const text = draft;
    if (text.trim().length === 0) {
      return;
    }
    setMessages((current) => [
      ...current,
      { id: `temporary-user-${String(current.length + 1)}`, role: 'user', text },
      {
        id: `temporary-notice-${String(current.length + 1)}`,
        role: 'assistant',
        text: t('boot.temporaryNotice'),
      },
    ]);
    setDraft('');
  }

  return (
    <section className="panel stack" aria-labelledby="temporary-title">
      <div className="row-between">
        <h2 id="temporary-title" className="panel-title">
          {t('boot.temporaryTitle')}
        </h2>
        <span className="chip chip-badge">{t('boot.temporary')}</span>
      </div>
      <p className="notice" role="status">
        {t('boot.temporaryWarning')}
      </p>
      {messages.length > 0 ? (
        <div className="messages stack">
          {messages.map((message) => (
            <article key={message.id} className="message" data-role={message.role}>
              <span className="message-role">
                {message.role === 'user' ? t('chat.userRole') : 'Pi-Mobile'}
              </span>
              {message.text}
            </article>
          ))}
        </div>
      ) : null}
      <form className="composer" onSubmit={handleSubmit}>
        <div className="field grow">
          <label className="field-label" htmlFor="chat-message">
            {t('chat.inputLabel')}
          </label>
          <textarea
            id="chat-message"
            className="textarea"
            value={draft}
            placeholder={t('chat.placeholder')}
            onChange={(event) => {
              setDraft(event.target.value);
            }}
          />
        </div>
        <button
          className="button button-primary"
          type="submit"
          aria-label={t('chat.send')}
          disabled={draft.trim().length === 0}
        >
          {t('chat.send')}
        </button>
      </form>
    </section>
  );
}
