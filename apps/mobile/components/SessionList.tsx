/**
 * Virtualized session list.
 *
 * Every page comes from `SessionRepository.listSessionsPage` (the encrypted
 * workspace index only), and only the rows intersecting the measured viewport
 * (plus a small overscan) are rendered: the row range is the shared
 * `computeVisibleWindow` from `@pi-mobile/core`. Scrolling to the end loads the
 * next page; selection is reported upwards and mutations live with the open
 * session.
 */
import { useEffect, useRef, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { computeVisibleWindow, t, type SessionIndexEntry } from '@pi-mobile/core';
import { SESSION_PAGE_SIZE, type SessionRepository } from '@pi-mobile/storage';

import { tokens, type Palette } from '../tokens';
import { BodyText, Heading, usePaletteStyles } from './Ui';

const ROW_HEIGHT = tokens.layout.sessionRowHeight;
const OVERSCAN = tokens.layout.sessionOverscan;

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

export function SessionList({
  workspaceId,
  repository,
  activeSessionId,
  projectId,
  refreshToken,
  onSelect,
}: SessionListProps) {
  const styles = usePaletteStyles(buildStyles);
  const [entries, setEntries] = useState<readonly SessionIndexEntry[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState<number>(tokens.layout.sessionListHeight);
  const generation = useRef(0);
  const loadingMore = useRef(false);

  useEffect(() => {
    generation.current += 1;
    const current = generation.current;
    let cancelled = false;
    setFailed(false);
    setLoading(true);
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
      })
      .finally(() => {
        if (!cancelled && generation.current === current) {
          setLoading(false);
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
    <View style={styles.stack}>
      <View style={styles.headerRow}>
        <Heading level={3}>{t('session.listLabel')}</Heading>
        <Text style={styles.count} accessibilityLiveRegion="polite">
          {total}
        </Text>
      </View>

      {failed ? (
        <Text accessibilityRole="alert" style={styles.alert}>
          {t('error.generic')}
        </Text>
      ) : null}

      {entries.length === 0 ? (
        <BodyText muted>{loading ? `${t('session.listLabel')}…` : t('session.empty')}</BodyText>
      ) : (
        <ScrollView
          style={[styles.viewport, { height: viewportHeight }]}
          onLayout={(event) => {
            const height = event.nativeEvent.layout.height;
            if (height > 0) {
              setViewportHeight(height);
            }
          }}
          onScroll={(event) => {
            setScrollTop(event.nativeEvent.contentOffset.y);
          }}
          scrollEventThrottle={16}
          accessibilityRole="list"
          accessibilityLabel={t('session.listLabel')}
        >
          <View style={{ height: entries.length * ROW_HEIGHT }}>
            {entries.slice(windowRange.first, windowRange.last + 1).map((entry, index) => {
              const active = entry.id === activeSessionId;
              return (
                <Pressable
                  key={entry.id}
                  accessibilityRole="button"
                  accessibilityLabel={entry.title.length > 0 ? entry.title : t('session.untitled')}
                  accessibilityState={{ selected: active }}
                  onPress={() => {
                    onSelect(entry.id);
                  }}
                  style={[
                    styles.row,
                    {
                      top: (windowRange.first + index) * ROW_HEIGHT,
                      height: ROW_HEIGHT,
                    },
                    active ? styles.rowActive : null,
                  ]}
                >
                  {/* Row metrics (task 3.2 re-measure): one LINE — title plus
                      trailing meta, each truncated to one line with an
                      ellipsis. At 100% text the line needs ≈ 18 px + the
                      hairline; at 200% accessibility text it needs
                      28 px × 1.25 ≈ 35 px + padding ≈ 43 px — BOTH fit
                      inside the fixed 56 dp row (which also keeps the
                      44 pt / 48 dp touch target). A stacked two-line row
                      would have needed ≈ 67 dp at 200% and clipped inside
                      56, which is why the layout collapsed to one line. */}
                  <View style={styles.rowLine}>
                    <Text numberOfLines={1} style={styles.rowTitle}>
                      {entry.title.length > 0 ? entry.title : t('session.untitled')}
                    </Text>
                    <Text numberOfLines={1} style={styles.rowMeta}>
                      {new Date(entry.updatedAt).toLocaleString()}
                      {entry.archived ? ` · ${t('session.archivedBadge')}` : ''}
                    </Text>
                  </View>
                </Pressable>
              );
            })}
          </View>
        </ScrollView>
      )}
    </View>
  );
}

const buildStyles = (color: Palette) =>
  StyleSheet.create({
    stack: {
      gap: tokens.space.sm,
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
    },
    count: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
    },
    alert: {
      color: color.danger,
      fontSize: tokens.font.sizeMd,
    },
    viewport: {
      borderWidth: StyleSheet.hairlineWidth,
      borderColor: color.border,
      borderRadius: tokens.radius.sm,
      backgroundColor: color.background,
    },
    row: {
      position: 'absolute',
      left: 0,
      right: 0,
      justifyContent: 'center',
      paddingHorizontal: tokens.space.md,
      minHeight: 48,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: color.border,
    },
    rowLine: {
      flexDirection: 'row',
      alignItems: 'baseline',
      gap: tokens.space.sm,
    },
    rowActive: {
      backgroundColor: color.surfaceRaised,
    },
    rowTitle: {
      color: color.text,
      fontSize: tokens.font.sizeMd,
      fontWeight: '600',
      flexShrink: 1,
    },
    rowMeta: {
      color: color.textMuted,
      fontSize: tokens.font.sizeSm,
      flexShrink: 0,
    },
  });
