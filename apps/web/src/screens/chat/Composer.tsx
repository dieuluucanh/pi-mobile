/**

 * Composer (split out of the chat screen, task 3.2).

 *

 * ONE primary submit (Send) and one Stop action whose enabled states are

 * mutually exclusive: while a turn runs only Stop is live, otherwise only

 * Send. Enter sends and Shift+Enter inserts a newline; an IME composition

 * never sends mid-composition (`isComposing`, the 229 keyCode fallback and

 * the composition events all guard it). Multiline paste is allowed and the

 * whole composer input is bounded by `COMPOSER_MAX_LENGTH`. All decisions

 * (canSend/canStop/retry) come from the core transcript state — this

 * component only wires keys to them.

 */

import { useRef, type ClipboardEvent, type FormEvent, type KeyboardEvent } from 'react';

import { t, type MessageKey } from '@pi-mobile/core';

/** Bound for one composer draft, in characters (multiline paste included). */

export const COMPOSER_MAX_LENGTH = 20_000;

export interface ComposerProps {
  readonly draft: string;

  /** No open chat: the composer itself is inert. */

  readonly disabled: boolean;

  readonly canSend: boolean;

  readonly canStop: boolean;

  readonly retryAvailable: boolean;

  readonly onChange: (text: string) => void;

  /** Paste of local files/images is handled by the attachment tray locally. */

  readonly onPasteFiles?: (files: readonly File[]) => void;

  readonly onSend: () => void;

  readonly onStop: () => void;

  readonly onRetry: () => void;

  /** Per-turn provider-hosted web search control state. */

  readonly searchEnabled?: boolean;

  readonly searchControlDisabled?: boolean;

  readonly searchNotice?: MessageKey | null;

  readonly onToggleSearch?: () => void;
}

export function Composer({
  draft,

  disabled,

  canSend,

  canStop,

  retryAvailable,

  onChange,

  onPasteFiles,

  onSend,

  onStop,

  onRetry,

  searchEnabled = false,

  searchControlDisabled = false,

  searchNotice = null,

  onToggleSearch,
}: ComposerProps) {
  // IME guard: composition start/end plus the per-event `isComposing` flag.

  const composingRef = useRef(false);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>): void {
    if (event.key !== 'Enter' || event.shiftKey) {
      return;
    }

    const native = event.nativeEvent as KeyboardEvent['nativeEvent'] & { keyCode?: number };

    if (composingRef.current || event.nativeEvent.isComposing === true || native.keyCode === 229) {
      // Mid-composition Enter belongs to the IME, never to Send.

      return;
    }

    event.preventDefault();

    if (canSend) {
      onSend();
    }
  }

  return (
    <form
      className="composer"

      onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();

        if (canSend) {
          onSend();
        }
      }}
    >
      <div className="field grow">
        <label className="field-label" htmlFor="chat-message">
          {t('chat.inputLabel')}
        </label>

        <textarea
          id="chat-message"

          className="textarea"

          value={draft}

          placeholder={t('chat.placeholder')}

          disabled={disabled}

          maxLength={COMPOSER_MAX_LENGTH}

          onChange={(event) => {
            onChange(event.target.value);
          }}

          onCompositionStart={() => {
            composingRef.current = true;
          }}

          onCompositionEnd={() => {
            composingRef.current = false;
          }}

          onKeyDown={onKeyDown}

          onPaste={(event: ClipboardEvent<HTMLTextAreaElement>) => {
            const files = event.clipboardData?.files;

            if (onPasteFiles !== undefined && files !== undefined && files.length > 0) {
              event.preventDefault();

              onPasteFiles(Array.from(files));
            }
          }}
        />
      </div>

      {onToggleSearch === undefined ? null : (
        <div className="stack web-search-control">
          <button
            id="web-search-toggle"

            className="button button-small"

            type="button"

            aria-label={t('webSearch.control')}

            aria-pressed={searchEnabled}

            disabled={disabled || searchControlDisabled}

            onClick={onToggleSearch}
          >
            {t('webSearch.control')}

            {searchEnabled ? ` · ${t('webSearch.enabledForTurn')}` : ''}
          </button>

          {searchNotice === null ? null : (
            <p className="notice small" role="status">
              {t(searchNotice)}
            </p>
          )}
        </div>
      )}

      <button
        className="button button-primary"

        type="submit"

        aria-label={t('chat.send')}

        disabled={disabled || !canSend}
      >
        {t('chat.send')}
      </button>

      <button
        className="button button-small"

        type="button"

        aria-label={t('chat.stop')}

        disabled={disabled || !canStop}

        onClick={onStop}
      >
        {t('chat.stop')}
      </button>

      {retryAvailable ? (
        <button
          className="button button-small"

          type="button"

          aria-label={t('chat.retry')}

          onClick={onRetry}
        >
          {t('chat.retry')}
        </button>
      ) : null}
    </form>
  );
}
