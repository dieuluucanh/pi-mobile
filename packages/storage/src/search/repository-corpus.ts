/**
 * Authorized-data search corpus over the existing repository ports.
 *
 * The corpus reads ONLY through `WorkspaceRepository` (encrypted workspace
 * documents — their session index carries the bounded metadata) and
 * `SessionRepository` (encrypted session payloads). It is the search side of
 * the two-tier plan: metadata first, single-session decrypted bodies after.
 *
 * Privacy invariants (checked by the storage test suite):
 *
 * - NOTHING here writes. There is no plaintext search index, no cache and no
 *   durable record of what was searched; decrypted text exists only inside
 *   the returned string for the duration of the scan.
 * - Incognito sessions are STRUCTURALLY excluded: an ephemeral chat lives
 *   only in shell memory and is never stored, so it is not reachable through
 *   these ports at all. Search never "filters out" an incognito record —
 *   there is no path by which one could enter the corpus.
 * - Scope is explicit: only the workspace ids the caller passes are ever
 *   read; unknown or unauthorized ids fail their read and surface as a
 *   partial scan, never as a fallback to everything.
 */
import {
  decodeSessionPayload,
  sessionContextEntryIds,
  transcriptMessages,
  type SearchCorpus,
  type SearchCorpusEntry,
  type SearchCorpusPage,
} from '@pi-mobile/core';

import type { SessionRepository, WorkspaceRepository } from '../ports.js';

export interface RepositorySearchCorpusOptions {
  readonly workspaces: WorkspaceRepository;
  readonly sessions: SessionRepository;
  /**
   * The authorized scope: exactly these workspace ids, in the order given.
   * Entries keep each workspace's session-index order (the store's paged
   * `updatedAt DESC, id ASC` order), so results preserve paged ordering.
   */
  readonly workspaceIds: readonly string[];
}

interface FlatScope {
  readonly entries: readonly SearchCorpusEntry[];
  /** True when any workspace in the scope could not be listed. */
  readonly incomplete: boolean;
}

/**
 * The corpus for one search scope. `listingIncomplete` lets the caller
 * distinguish "the scope was fully listed and nothing matched" from "a
 * workspace in the scope could not be listed" — it must then say so instead
 * of claiming a complete search.
 */
export interface RepositorySearchCorpus extends SearchCorpus {
  listingIncomplete(): boolean;
}

/**
 * Build the read-only corpus for one search scope. The scope is read once,
 * lazily, on the first metadata page; body reads go straight to the session
 * repository. A workspace whose read fails contributes no entries and marks
 * the scope incomplete — the scan must then be reported as not fully
 * searched, never guessed at.
 */
export function createRepositorySearchCorpus(
  options: RepositorySearchCorpusOptions,
): RepositorySearchCorpus {
  let flat: FlatScope | undefined;

  async function flatten(): Promise<FlatScope> {
    if (flat !== undefined) {
      return flat;
    }
    const entries: SearchCorpusEntry[] = [];
    let incomplete = false;
    for (const workspaceId of options.workspaceIds) {
      try {
        const stored = await options.workspaces.get(workspaceId);
        const workspaceName = stored.document.name;
        const workspaceEntries = stored.document.sessionIndex.map((entry) => ({
          workspaceId,
          sessionId: entry.id,
          workspaceName,
          title: entry.title,
          updatedAt: entry.updatedAt,
          archived: entry.archived,
        }));
        // Workspace documents retain insertion order; search must use the same
        // total order as SessionRepository.listSessionsPage.
        workspaceEntries.sort((left, right) => {
          if (left.updatedAt !== right.updatedAt) {
            return left.updatedAt > right.updatedAt ? -1 : 1;
          }
          if (left.sessionId === right.sessionId) {
            return 0;
          }
          return left.sessionId < right.sessionId ? -1 : 1;
        });
        entries.push(...workspaceEntries);
      } catch {
        // A failed read contributes nothing; `listingIncomplete` keeps the
        // outcome honest (a whole missing workspace must never be silently
        // treated as "no chats").
        incomplete = true;
      }
    }
    flat = { entries, incomplete };
    return flat;
  }

  return {
    listingIncomplete(): boolean {
      // Safe to call after a completed search: the scope is already flattened.
      return flat?.incomplete === true;
    },
    async metadataPage(offset: number, limit: number): Promise<SearchCorpusPage> {
      const scope = await flatten();
      const safeOffset = Math.max(0, Math.min(offset, scope.entries.length));
      const safeLimit = Math.max(0, limit);
      return {
        entries: scope.entries.slice(safeOffset, safeOffset + safeLimit),
        // A scope that failed to list entirely reports its unknown size as 0;
        // both the page and `listingIncomplete()` keep that honest to the caller.
        total: scope.entries.length,
        complete: !scope.incomplete,
      };
    },
    async bodyText(entry: SearchCorpusEntry): Promise<string | null> {
      try {
        const stored = await options.sessions.getSession(entry.workspaceId, entry.sessionId);
        const decoded = decodeSessionPayload(stored.payload);
        if (!decoded.ok) {
          return null;
        }
        // Only authored transcript text is searchable — never payload plumbing
        // or injected context entries recorded as trusted local context ids.
        const contextIds = new Set(sessionContextEntryIds(decoded.value));
        return transcriptMessages(decoded.value)
          .filter((message) => !contextIds.has(message.id))
          .map((message) => message.text)
          .join('\n');
      } catch {
        return null;
      }
    },
  };
}
