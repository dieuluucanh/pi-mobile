/**
 * Transcript panel (split out of the chat screen, task 3.2).
 *
 * Renders the transcript reducer's state with the safe Markdown renderer for
 * assistant bodies (user text is NEVER Markdown-interpreted) and owns the
 * reading position: the stream is followed ONLY while the reader is pinned to
 * the bottom; otherwise a working **Jump to latest** appears. Selection and
 * scroll position are plain DOM state of this mounted element — opening a
 * sheet elsewhere on the page cannot move them.
 */
import { useEffect, useRef, useState } from 'react';
import { t, type TranscriptMessage } from '@pi-mobile/core';

import { Markdown } from '../../components/Markdown.js';

/** Distance (px) from the bottom that still counts as "pinned". */
const PIN_SLACK = 24;

export interface TranscriptPanelProps {
  readonly messages: readonly TranscriptMessage[];
  readonly streamingText: string;
  readonly streaming: boolean;
  /** Localized role label for one entry (shell-owned vocabulary). */
  readonly roleLabel: (role: TranscriptMessage['role']) => string;
}

export function TranscriptPanel({
  messages,
  streamingText,
  streaming,
  roleLabel,
}: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  function jumpToLatest(): void {
    const element = scrollRef.current;
    if (element !== null) {
      element.scrollTop = element.scrollHeight;
    }
    pinnedRef.current = true;
    setShowJump(false);
  }

  // Follow the stream only while pinned; anything else offers the jump.
  useEffect(() => {
    if (pinnedRef.current) {
      const element = scrollRef.current;
      if (element !== null) {
        element.scrollTop = element.scrollHeight;
      }
      return;
    }
    setShowJump(true);
  }, [messages.length, streamingText, streaming]);

  return (
    <div className="transcript-wrap">
      <div
        ref={scrollRef}
        className="messages"
        role="log"
        aria-live="polite"
        aria-busy={streaming}
        aria-label={t('chat.inputLabel')}
        onScroll={(event) => {
          const element = event.currentTarget;
          const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
          pinnedRef.current = distance <= PIN_SLACK;
          if (pinnedRef.current) {
            setShowJump(false);
          }
        }}
      >
        {messages.length === 0 && !streaming ? (
          <p className="muted">{t('chat.empty')}</p>
        ) : (
          messages.map((entry) => (
            <article key={entry.id} className="message" data-role={entry.role}>
              <span className="message-role">{roleLabel(entry.role)}</span>
              {entry.role === 'assistant' ? <Markdown text={entry.text} /> : entry.text}
            </article>
          ))
        )}
        {streaming ? (
          <article className="message" data-role="assistant" aria-label={t('chat.streaming')}>
            <span className="message-role">{roleLabel('assistant')}</span>
            {streamingText}
          </article>
        ) : null}
      </div>
      {showJump ? (
        <button
          className="button button-small jump-latest"
          type="button"
          aria-label={t('chat.jumpToLatest')}
          onClick={jumpToLatest}
        >
          {t('chat.jumpToLatest')}
        </button>
      ) : null}
    </div>
  );
}
