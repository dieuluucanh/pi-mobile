/**
 * Bounded, cancellable two-tier matcher/ranker over an injected read-only
 * corpus.
 *
 * The engine performs no I/O of its own: the caller injects a
 * `SearchCorpus` port (metadata pages first, single-session body text after),
 * exactly like the transport ports elsewhere in this package. Every loop is
 * bounded by an explicit constant or by the corpus itself, cancellation is
 * re-checked before every page, every body read and between await points, and
 * the outcome carries explicit `truncated` / `partial` flags — the caller
 * renders what was actually scanned, never more.
 *
 * The result order is a stable total order: match kind tier first (metadata
 * before body, per the plan's "metadata first"), then the injected corpus
 * sequence — the paged order the list already shows (`updatedAt DESC,
 * id ASC`). No clock, no randomness, no locale database.
 */
import {
  firstFoldedMatch,
  foldSearchText,
  normalizeQuery,
  type FoldedMatch,
  type FoldedText,
  type QueryRefusal,
} from './normalize.js';

// ---------------------------------------------------------------------------
// Explicit bounds (exported so shells and measurements quote the same numbers)
// ---------------------------------------------------------------------------

/** Default cap on returned results; further matches set `truncated`. */
export const SEARCH_RESULT_LIMIT = 50;
/** Metadata rows fetched per corpus page (aligned with the session page size). */
export const SEARCH_METADATA_PAGE_SIZE = 50;
/** Longest single session body folded for one match attempt. */
export const SEARCH_MAX_BODY_CHARS_PER_SESSION = 100_000;
/** Most session bodies read per search; beyond it the scan is `partial`. */
export const SEARCH_MAX_BODY_SESSIONS = 500;
/** Total folded body budget per search. */
export const SEARCH_MAX_TOTAL_BODY_CHARS = 2_000_000;
/** Raw characters of context kept on each side of a snippet match. */
export const SEARCH_SNIPPET_RADIUS = 48;
/** Hard cap on one snippet's length. */
export const SEARCH_MAX_SNIPPET_CHARS = 220;
/** Titles and metadata fields are folded under this bounded budget. */
export const SEARCH_MAX_METADATA_FIELD_CHARS = 2_000;

export interface SearchLimits {
  readonly resultLimit: number;
  readonly metadataPageSize: number;
  readonly maxBodySessions: number;
  readonly maxBodyCharsPerSession: number;
  readonly maxTotalBodyChars: number;
  readonly snippetRadius: number;
  readonly maxSnippetChars: number;
}

export const DEFAULT_SEARCH_LIMITS: SearchLimits = Object.freeze({
  resultLimit: SEARCH_RESULT_LIMIT,
  metadataPageSize: SEARCH_METADATA_PAGE_SIZE,
  maxBodySessions: SEARCH_MAX_BODY_SESSIONS,
  maxBodyCharsPerSession: SEARCH_MAX_BODY_CHARS_PER_SESSION,
  maxTotalBodyChars: SEARCH_MAX_TOTAL_BODY_CHARS,
  snippetRadius: SEARCH_SNIPPET_RADIUS,
  maxSnippetChars: SEARCH_MAX_SNIPPET_CHARS,
});

// ---------------------------------------------------------------------------
// Corpus port and cancellation signal
// ---------------------------------------------------------------------------

/** One read-only corpus row: bounded metadata already decrypted in memory. */
export interface SearchCorpusEntry {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly workspaceName: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archived: boolean;
  /**
   * Seam for a future "deleted but recoverable" record. No current storage
   * format produces a recoverable deletion (deleting a session removes the
   * row), so adapters never set this; the engine handles it when one does.
   */
  readonly recoverableDeleted?: true;
}

export interface SearchCorpusPage {
  readonly entries: readonly SearchCorpusEntry[];
  /** Total rows the scope holds, independent of paging. */
  readonly total: number;
  /**
   * False when the scope could not be listed completely. Omitted means the
   * page is complete; an incomplete page makes the whole outcome partial.
   */
  readonly complete?: boolean;
}

/**
 * The injected, read-only search corpus. `bodyText` returns the session's
 * searchable text already decrypted IN MEMORY only, or `null` when the body
 * cannot be read (the scan is then `partial`). An implementation must never
 * persist, cache or index anything it returns.
 */
export interface SearchCorpus {
  metadataPage(offset: number, limit: number): Promise<SearchCorpusPage>;
  bodyText(entry: SearchCorpusEntry): Promise<string | null>;
}

/** Cooperative cancellation, checked between every await. */
export interface SearchCancelSignal {
  readonly cancelled: boolean;
}

// ---------------------------------------------------------------------------
// Results
// ---------------------------------------------------------------------------

/**
 * How a result matched. `title` covers the metadata tier (session title and
 * workspace name), `archive-state` a match against the archived/active state
 * itself, `body` the decrypted in-memory body, and `deleted-recoverable` a
 * match on a recoverable record (see the `recoverableDeleted` seam — no
 * current store produces one).
 */
export type SearchMatchKind = 'title' | 'archive-state' | 'body' | 'deleted-recoverable';

/** Stable tier order: metadata first, then archive state, then body. */
export const SEARCH_MATCH_KIND_ORDER: readonly SearchMatchKind[] = Object.freeze([
  'title',
  'archive-state',
  'body',
  'deleted-recoverable',
]);

export interface SearchSnippet {
  /** Quoted from the ORIGINAL (unfolded) text around the match. */
  readonly text: string;
  /** Match start within `text` (inclusive). */
  readonly matchStart: number;
  /** Match end within `text` (exclusive). */
  readonly matchEnd: number;
}

export interface SearchResultItem {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly workspaceName: string;
  readonly title: string;
  readonly updatedAt: string;
  readonly archived: boolean;
  readonly kind: SearchMatchKind;
  readonly snippet: SearchSnippet;
  /** Index in the injected corpus order; the stable tie-break. */
  readonly sequence: number;
}

export type SearchStatus = 'completed' | 'cancelled' | 'refused';

export interface SearchOutcome {
  readonly status: SearchStatus;
  /** Present exactly when `status === 'refused'`. */
  readonly refusal?: QueryRefusal;
  /** At most `limits.resultLimit` items, in the stable total order. */
  readonly results: readonly SearchResultItem[];
  /** Every match found, including those beyond the limit. */
  readonly matchedTotal: number;
  /** True when matches existed beyond the result limit. */
  readonly truncated: boolean;
  /** True when the corpus was not fully scanned (budget or cancellation). */
  readonly partial: boolean;
  /** Metadata rows examined (including archived rows skipped by policy). */
  readonly scannedSessions: number;
  /** Archived rows skipped because `includeArchived` was false. */
  readonly skippedArchived: number;
  /** Session bodies actually folded. */
  readonly scannedBodies: number;
  /** Total sessions in the search scope, as the corpus last reported. */
  readonly scopeSessions: number;
  /** The result limit that was applied. */
  readonly limit: number;
}

export interface RunLocalSearchInput {
  readonly query: string;
  readonly includeArchived: boolean;
  readonly corpus: SearchCorpus;
  readonly signal?: SearchCancelSignal;
  readonly limits?: Partial<SearchLimits>;
}

interface PendingHit {
  readonly entry: SearchCorpusEntry;
  readonly kind: SearchMatchKind;
  readonly rawText: string;
  readonly folded: FoldedText;
  readonly match: FoldedMatch;
  readonly sequence: number;
}

function emptyOutcome(status: SearchStatus, limit: number): SearchOutcome {
  return {
    status,
    results: [],
    matchedTotal: 0,
    truncated: false,
    partial: false,
    scannedSessions: 0,
    skippedArchived: 0,
    scannedBodies: 0,
    scopeSessions: 0,
    limit,
  };
}

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(code: number): boolean {
  return code >= 0xdc00 && code <= 0xdfff;
}

/** Move a context boundary out of a surrogate pair without reading more raw text. */
function safeSnippetStart(rawText: string, index: number): number {
  if (
    index > 0 &&
    index < rawText.length &&
    isLowSurrogate(rawText.charCodeAt(index)) &&
    isHighSurrogate(rawText.charCodeAt(index - 1))
  ) {
    return index - 1;
  }
  return index;
}

/** Move an end boundary before a high surrogate if it would split a pair. */
function safeSnippetEnd(rawText: string, index: number): number {
  if (
    index > 0 &&
    index < rawText.length &&
    isHighSurrogate(rawText.charCodeAt(index - 1)) &&
    isLowSurrogate(rawText.charCodeAt(index))
  ) {
    return index - 1;
  }
  return index;
}

/** Build a raw-text snippet for a folded match using the fold's index map. */
export function buildSnippet(
  foldedText: FoldedText,
  rawText: string,
  match: FoldedMatch,
  radius: number,
  maxChars: number,
): SearchSnippet {
  const { map } = foldedText;
  // A truncated fold has a real raw prefix boundary. Never use rawText.length
  // for the end of a match there: that would quote text never searched.
  const searchableRawEnd = foldedText.rawLength;
  const rawMatchStart = map[match.start] ?? searchableRawEnd;
  const rawMatchEnd =
    match.end < map.length ? (map[match.end] ?? searchableRawEnd) : searchableRawEnd;
  let start = Math.max(0, rawMatchStart - radius);
  let end = Math.min(searchableRawEnd, rawMatchEnd + radius);
  if (end - start > maxChars) {
    // Keep the match fully inside the window, biased to show leading context.
    const matchSpan = rawMatchEnd - rawMatchStart;
    end = Math.min(searchableRawEnd, rawMatchEnd + Math.max(4, maxChars - matchSpan - 8));
    start = Math.max(0, end - maxChars);
    if (rawMatchStart < start) {
      start = Math.min(rawMatchStart, Math.max(0, searchableRawEnd - maxChars));
      end = Math.min(searchableRawEnd, start + maxChars);
    }
  }
  start = safeSnippetStart(rawText, start);
  end = safeSnippetEnd(rawText, end);
  return {
    text: rawText.slice(start, end),
    matchStart: Math.max(0, rawMatchStart - start),
    matchEnd: Math.min(end - start, rawMatchEnd - start),
  };
}

function foldField(raw: string, maxChars: number): FoldedText {
  return foldSearchText(raw, maxChars);
}

/**
 * Run one bounded two-tier search.
 *
 * Tier 1 walks metadata pages (title, then workspace name, then the archive
 * state itself). Tier 2 folds body text ONLY for sessions with no metadata
 * hit, stopping at explicit budgets. Cancellation returns an EMPTY result
 * with `status: 'cancelled'` — a cancelled run must never paint anything.
 */
export async function runLocalSearch(input: RunLocalSearchInput): Promise<SearchOutcome> {
  const limits: SearchLimits = { ...DEFAULT_SEARCH_LIMITS, ...(input.limits ?? {}) };
  const signal: SearchCancelSignal = input.signal ?? { cancelled: false };
  const normalized = normalizeQuery(input.query);
  if (!normalized.ok) {
    const refused = emptyOutcome('refused', limits.resultLimit);
    return { ...refused, refusal: normalized.reason };
  }
  const terms = normalized.terms;

  const entries: SearchCorpusEntry[] = [];
  const hits: PendingHit[] = [];
  let partial = false;
  let scannedSessions = 0;
  let skippedArchived = 0;
  let scopeSessions: number;

  // ---- Tier 1: bounded metadata pages, in corpus (paged) order. -----------
  let offset = 0;
  for (;;) {
    if (signal.cancelled) {
      return { ...emptyOutcome('cancelled', limits.resultLimit), partial: true };
    }
    const page = await input.corpus.metadataPage(offset, limits.metadataPageSize);
    if (signal.cancelled) {
      return { ...emptyOutcome('cancelled', limits.resultLimit), partial: true };
    }
    scopeSessions = page.total;
    if (page.complete === false) {
      partial = true;
    }
    for (const entry of page.entries) {
      const sequence = entries.length;
      entries.push(entry);
      scannedSessions += 1;
      if (entry.archived && !input.includeArchived) {
        skippedArchived += 1;
        continue;
      }
      let hit: PendingHit | undefined;
      const titleFold = foldField(entry.title, SEARCH_MAX_METADATA_FIELD_CHARS);
      if (titleFold.truncated) {
        partial = true;
      }
      const titleMatch = firstFoldedMatch(titleFold.folded, terms);
      if (titleMatch !== undefined) {
        hit = {
          entry,
          kind: 'title',
          rawText: entry.title,
          folded: titleFold,
          match: titleMatch,
          sequence,
        };
      }
      if (hit === undefined) {
        const nameFold = foldField(entry.workspaceName, SEARCH_MAX_METADATA_FIELD_CHARS);
        if (nameFold.truncated) {
          partial = true;
        }
        const nameMatch = firstFoldedMatch(nameFold.folded, terms);
        if (nameMatch !== undefined) {
          hit = {
            entry,
            kind: 'title',
            rawText: entry.workspaceName,
            folded: nameFold,
            match: nameMatch,
            sequence,
          };
        }
      }
      if (hit === undefined) {
        const stateText = entry.archived ? 'archived' : 'active';
        const stateFold = foldField(stateText, SEARCH_MAX_METADATA_FIELD_CHARS);
        const stateMatch = firstFoldedMatch(stateFold.folded, terms);
        if (stateMatch !== undefined) {
          hit = {
            entry,
            kind: 'archive-state',
            rawText: stateText,
            folded: stateFold,
            match: stateMatch,
            sequence,
          };
        }
      }
      if (hit !== undefined) {
        hits.push(
          entry.recoverableDeleted === true ? { ...hit, kind: 'deleted-recoverable' } : hit,
        );
      }
    }
    if (page.entries.length === 0) {
      if (offset < page.total) {
        // A short/empty page before the declared total is not a complete scan.
        partial = true;
      }
      break;
    }
    offset += page.entries.length;
    if (offset >= page.total) {
      break;
    }
  }

  // ---- Tier 2: bounded body scan for sessions with no metadata hit. -------
  const matchedIds = new Set(hits.map((hit) => `${hit.entry.workspaceId}/${hit.entry.sessionId}`));
  let scannedBodies = 0;
  let totalBodyChars = 0;
  for (const entry of entries) {
    if (entry.archived && !input.includeArchived) {
      continue;
    }
    if (matchedIds.has(`${entry.workspaceId}/${entry.sessionId}`)) {
      continue;
    }
    if (scannedBodies >= limits.maxBodySessions || totalBodyChars >= limits.maxTotalBodyChars) {
      partial = true;
      break;
    }
    if (signal.cancelled) {
      return {
        ...emptyOutcome('cancelled', limits.resultLimit),
        partial: true,
        scannedSessions,
        skippedArchived,
        scannedBodies,
        scopeSessions,
      };
    }
    scannedBodies += 1;
    const rawBody = await input.corpus.bodyText(entry);
    if (signal.cancelled) {
      return {
        ...emptyOutcome('cancelled', limits.resultLimit),
        partial: true,
        scannedSessions,
        skippedArchived,
        scannedBodies,
        scopeSessions,
      };
    }
    if (rawBody === null) {
      // This body could not be read: honest partial, never a silent skip.
      partial = true;
      continue;
    }
    const bodyBudget = Math.min(
      limits.maxBodyCharsPerSession,
      Math.max(0, limits.maxTotalBodyChars - totalBodyChars),
    );
    totalBodyChars += Math.min(rawBody.length, bodyBudget);
    const folded = foldField(rawBody, bodyBudget);
    if (folded.truncated) {
      partial = true;
    }
    const match = firstFoldedMatch(folded.folded, terms);
    if (match !== undefined) {
      const hit: PendingHit = {
        entry,
        kind: entry.recoverableDeleted === true ? 'deleted-recoverable' : 'body',
        rawText: rawBody,
        folded,
        match,
        sequence: entries.indexOf(entry),
      };
      hits.push(hit);
      matchedIds.add(`${entry.workspaceId}/${entry.sessionId}`);
    }
  }

  // ---- Stable total order: kind tier first, then corpus (paged) order. ----
  const rank = new Map(SEARCH_MATCH_KIND_ORDER.map((kind, index) => [kind, index]));
  hits.sort((left, right) => {
    const leftRank = rank.get(left.kind) ?? SEARCH_MATCH_KIND_ORDER.length;
    const rightRank = rank.get(right.kind) ?? SEARCH_MATCH_KIND_ORDER.length;
    if (leftRank !== rightRank) {
      return leftRank - rightRank;
    }
    return left.sequence - right.sequence;
  });

  const matchedTotal = hits.length;
  const truncated = matchedTotal > limits.resultLimit;
  const results: SearchResultItem[] = hits.slice(0, limits.resultLimit).map((hit) => ({
    workspaceId: hit.entry.workspaceId,
    sessionId: hit.entry.sessionId,
    workspaceName: hit.entry.workspaceName,
    title: hit.entry.title,
    updatedAt: hit.entry.updatedAt,
    archived: hit.entry.archived,
    kind: hit.kind,
    snippet: buildSnippet(
      hit.folded,
      hit.rawText,
      hit.match,
      limits.snippetRadius,
      limits.maxSnippetChars,
    ),
    sequence: hit.sequence,
  }));

  return {
    status: 'completed',
    results,
    matchedTotal,
    truncated,
    partial,
    scannedSessions,
    skippedArchived,
    scannedBodies,
    scopeSessions,
    limit: limits.resultLimit,
  };
}
