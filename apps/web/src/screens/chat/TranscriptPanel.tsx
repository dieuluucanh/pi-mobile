/**
 * Transcript panel (split out of the chat screen, task 3.2).
 *
 * Renders the transcript reducer's state with the safe Markdown renderer for
 * assistant bodies (user text is NEVER Markdown-interpreted) and owns the
 * reading position: the stream is followed ONLY while the reader is pinned to
 * the bottom; otherwise a working **Jump to latest** appears. Selection and
 * scroll position are plain DOM state of this mounted element — opening a
 * sheet elsewhere on the page cannot move them.
 *
 * Persisted citations render per assistant message after settlement/reload;
 * during a stream the validated ephemeral sources are shown truthfully and
 * replaced by the persisted per-message citations once finished (never both).
 * Citation links are revalidated safe http(s) URLs and open only on explicit
 * user action with noopener noreferrer nofollow; nothing is prefetched.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  isSafeCitationUrl,
  numberedCitationViews,
  t,
  type TranscriptMessage,
  type WebSearchSourceAnnotation,
  type WebSearchStreamStatus,
} from '@pi-mobile/core';

import { Markdown } from '../../components/Markdown.js';

/** Distance (px) from the bottom that still counts as "pinned". */
const PIN_SLACK = 24;

export interface TranscriptPanelProps {
  readonly messages: readonly TranscriptMessage[];
  readonly streamingText: string;
  readonly streaming: boolean;
  /** Localized role label for one entry (shell-owned vocabulary). */
  readonly roleLabel: (role: TranscriptMessage['role']) => string;
  readonly searchStatus?: WebSearchStreamStatus | null;
  readonly searchToolCalls?: number;
  readonly sourceAnnotations?: readonly WebSearchSourceAnnotation[];
}

function safeCitationAnchor(
  url: string,
  title: string,
  number: number,
  className: string,
  label?: string,
): ReactNode {
  const accessible = `${t('webSearch.sourceRef')} ${String(number)}: ${title}`;
  if (!isSafeCitationUrl(url)) {
    return (
      <span className={className} aria-label={label ?? accessible}>
        {title}
      </span>
    );
  }
  return (
    <a
      className={className}
      href={url}
      target="_blank"
      rel="noopener noreferrer nofollow"
      aria-label={label ?? accessible}
      data-citation-url={url}
    >
      {title}
    </a>
  );
}

function CitationDetails({
  citation,
  showMissingLabels = false,
}: {
  readonly citation: WebSearchSourceAnnotation;
  readonly showMissingLabels?: boolean;
}) {
  const retrieved =
    citation.retrievedAt === undefined
      ? showMissingLabels
        ? t('webSearch.notProvided')
        : null
      : citation.retrievedAt;
  const attribution =
    citation.attribution === undefined
      ? showMissingLabels
        ? t('webSearch.notProvided')
        : null
      : citation.attribution;
  return (
    <>
      {retrieved === null ? null : (
        <span className="small muted citation-retrieved">
          {' '}
          · {t('webSearch.retrievedLabel')}: {retrieved}
        </span>
      )}
      {attribution === null ? null : (
        <span className="small muted citation-attribution">
          {' '}
          · {t('webSearch.attributionLabel')}: {attribution}
        </span>
      )}
    </>
  );
}

export function TranscriptPanel({
  messages,
  streamingText,
  streaming,
  roleLabel,
  searchStatus = null,
  searchToolCalls = 0,
  sourceAnnotations = [],
}: TranscriptPanelProps) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const citationViews = numberedCitationViews(messages);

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
          messages.map((entry, messageIndex) => {
            const views = citationViews[messageIndex] ?? [];
            return (
              <article
                key={entry.id}
                className="message"
                data-role={entry.role}
                data-attachments={entry.attachments.length}
                data-citations={entry.citations.length}
              >
                <span className="message-role">{roleLabel(entry.role)}</span>
                {entry.role === 'assistant' ? <Markdown text={entry.text} /> : entry.text}
                {entry.attachments.length === 0 ? null : (
                  <ul className="attachment-chips" aria-label={t('attachments.historicalTitle')}>
                    {entry.attachments.map((reference) => (
                      <li
                        key={reference.attachmentId}
                        className="message-attachment-chip"
                        data-attachment-id={reference.attachmentId}
                      >
                        <span className="attachment-icon" aria-hidden="true">
                          {reference.format === 'pdf' ? 'PDF' : 'JPEG'}
                        </span>
                        <span className="small muted">
                          {reference.filename} · {reference.mimeType}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                {entry.attachmentIssues.length === 0 ? null : (
                  <p className="alert small" role="alert">
                    {t('attachments.blocked')} · {t('attachments.invalidReference')}
                  </p>
                )}
                {entry.role === 'assistant' && views.length > 0 ? (
                  <section
                    className="search-sources citation-sources"
                    aria-label={t('webSearch.citationsLabel')}
                    data-citation-count={views.length}
                  >
                    <p className="small muted">{t('webSearch.citationsLabel')}</p>
                    <ul className="citation-inline" aria-label={t('webSearch.inlineReferences')}>
                      {views.map((view) => (
                        <li
                          key={`inline-${String(view.number)}`}
                          data-citation-number={view.number}
                        >
                          {safeCitationAnchor(
                            view.citation.url,
                            `[${String(view.number)}] ${view.citation.title}`,
                            view.number,
                            'citation-inline-link',
                          )}
                          <span className="citation-span"> — “{view.spanText}”</span>
                        </li>
                      ))}
                    </ul>
                    <ol className="citation-list" aria-label={t('webSearch.sourcesLabel')}>
                      {views.map((view) => (
                        <li
                          key={`source-${String(view.number)}`}
                          data-citation-number={view.number}
                        >
                          <span className="citation-number">[{String(view.number)}]</span>{' '}
                          {safeCitationAnchor(
                            view.citation.url,
                            view.citation.title,
                            view.number,
                            'citation-link',
                          )}{' '}
                          <span className="small muted citation-url">{view.citation.url}</span>
                          <CitationDetails citation={view.citation} showMissingLabels />
                        </li>
                      ))}
                    </ol>
                  </section>
                ) : null}
              </article>
            );
          })
        )}
        {searchStatus === null ? null : (
          <p className="status search-status" role="status" data-search-status={searchStatus}>
            {searchStatus === 'searching'
              ? t('webSearch.searching')
              : searchStatus === 'stopped'
                ? t('webSearch.stopped')
                : searchStatus === 'no-sources'
                  ? t('webSearch.noSources')
                  : t('webSearch.unavailable')}
          </p>
        )}
        {sourceAnnotations.length === 0 || !streaming ? null : (
          <section
            className="search-sources"
            aria-label={t('webSearch.sourcesLabel')}
            data-search-tool-calls={searchToolCalls}
          >
            <p className="small muted">{t('webSearch.sourcesLabel')}</p>
            <ul>
              {sourceAnnotations.map((annotation, index) => (
                <li key={`${annotation.url}-${String(index)}`}>
                  {safeCitationAnchor(annotation.url, annotation.title, index + 1, 'citation-link')}{' '}
                  <span className="small muted">{annotation.url}</span>
                  <CitationDetails citation={annotation} />
                </li>
              ))}
            </ul>
          </section>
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
