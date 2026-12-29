/**
 * Virtualized session list.
 *
 * Every page comes from `SessionRepository.listSessionsPage` (the encrypted
 * workspace index only), and only the rows intersecting the measured viewport
 * (plus a small overscan) are rendered: the row range is the shared
 * `computeVisibleWindow` from `@pi-mobile/core`. Scrolling to the end loads the
 * next page; selection is reported upwards, mutations live with the open
 * session in the chat screen.
 */
import { useEffect, useRef, useState } from 'react';
import { computeVisibleWindow, t, type SessionIndexEntry } from '@pi-mobile/core';
import { SESSION_PAGE_SIZE, type SessionRepository } from '@pi-mobile/storage';

import { tokens } from '../tokens.js';

export interface SessionListProps {
  readonly workspaceId: string;
  readonly repository: Pick<SessionRepository, 'listSessionsPage'>;
  readonly activeSessionId: string | null;
  /** Show only chats that belong to this project, if provided. */
  readonly projectId?: string;
  /** Bump to reload the first page after a mutation. */
  readonly refreshToken: number;
  readonly onSelect: (sessionId: string) => void;
}

const ROW_HEIGHT = tokens.layout.sessionRowHeight;
const OVERSCAN = tokens.layout.sessionOverscan;

export function SessionList({
  workspaceId,
  repository,
  activeSessionId,
  projectId,
  refreshToken,
  onSelect,
}: SessionListProps) {
  const [entries, setEntries] = useState<readonly SessionIndexEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number>(tokens.layout.sessionListHeight);
  const listRef = useRef<HTMLDivElement>(null);
  const generation = useRef(0);
  const loadingMore = useRef(false);

  useEffect(() => {
    const element = listRef.current;
    if (element === null) {
      return;
    }
    const measure = (): void => {
      setViewportHeight(element.clientHeight || tokens.layout.sessionListHeight);
    };
    measure();
    if (typeof ResizeObserver !== 'function') {
      window.addEventListener('resize', measure);
      return () => {
        window.removeEventListener('resize', measure);
      };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    let cancelled = false;
    setFailed(false);
    setEntries([]);
    setTotal(0);
    setHasMore(false);
    setScrollTop(0);
    repository
      .listSessionsPage(workspaceId, {
        offset: 0,
        limit: SESSION_PAGE_SIZE,
        ...(projectId === undefined ? {} : { projectId }),
      })
      .then((page) => {
        if (cancelled || generation.current !== current) {
          return;
        }
        setEntries(page.items);
        setTotal(page.total);
        setHasMore(page.hasMore);
      })
      .catch(() => {
        if (!cancelled) {
          setFailed(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [repository, workspaceId, projectId, refreshToken]);

  const windowRange = computeVisibleWindow({
    total: entries.length,
    viewportHeight,
    rowHeight: ROW_HEIGHT,
    scrollTop,
    overscan: OVERSCAN,
  });

  const lastVisible = windowRange.last;
  useEffect(() => {
    if (!hasMore || loadingMore.current || entries.length === 0) {
      return;
    }
    if (lastVisible < entries.length - 1) {
      return;
    }
    loadingMore.current = true;
    const offset = entries.length;
    repository
      .listSessionsPage(workspaceId, {
        offset,
        limit: SESSION_PAGE_SIZE,
        ...(projectId === undefined ? {} : { projectId }),
      })
      .then((page) => {
        setEntries((current) =>
          current.length === offset ? [...current, ...page.items] : current,
        );
        setHasMore(page.items.length > 0 && page.hasMore);
        setTotal(page.total);
      })
      .catch(() => {
        setFailed(true);
      })
      .finally(() => {
        loadingMore.current = false;
      });
  }, [lastVisible, hasMore, entries.length, repository, workspaceId, projectId]);

  return (
    <section className="stack" aria-labelledby="session-list-title">
      <div className="row-between">
        <h3 id="session-list-title" className="panel-title">
          {t('session.listLabel')}
        </h3>
        <span className="muted small" aria-live="polite">
          {total}
        </span>
      </div>

      {failed ? (
        <p className="alert" role="alert">
          {t('error.generic')}
        </p>
      ) : null}

      {entries.length === 0 ? (
        <p className="muted">{t('session.empty')}</p>
      ) : (
        <div
          ref={listRef}
          className="session-list"
          role="list"
          aria-label={t('session.listLabel')}
          onScroll={(event) => {
            setScrollTop(event.currentTarget.scrollTop);
          }}
        >
          <div className="session-list-inner" style={{ height: entries.length * ROW_HEIGHT }}>
            {entries.slice(windowRange.first, windowRange.last + 1).map((entry, index) => {
              const active = entry.id === activeSessionId;
              return (
                <div
                  key={entry.id}
                  role="listitem"
                  className="session-row"
                  data-active={active}
                  style={{ top: (windowRange.first + index) * ROW_HEIGHT, height: ROW_HEIGHT }}
                >
                  <button
                    className="session-row-main"
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      onSelect(entry.id);
                    }}
                  >
                    <span className="session-row-title">
                      {entry.title.length > 0 ? entry.title : t('session.untitled')}
                    </span>
                    <span className="session-row-meta">
                      {new Date(entry.updatedAt).toLocaleString()}
                      {entry.archived ? ` · ${t('session.archivedBadge')}` : ''}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
