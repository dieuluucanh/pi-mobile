/**
 * Local chat search panel (family-chat task 3.3).
 *
 * Searches ONLY authorized local data through the repository ports: the
 * encrypted workspace documents (title / workspace / archive-state metadata)
 * first, then a cancellable, bounded in-memory scan of decrypted session
 * bodies. Nothing is persisted, nothing is cached on disk and NOTHING here
 * touches the transport: this is a local scan, and every notice says so, so
 * it can never be mistaken for a provider web search.
 *
 * Invalidation mirrors the row-6 late-event discipline: a `SearchGate` token
 * is taken for each run and every invalidation (newer query, scope switch,
 * archived-toggle switch, vault lock via sheet unmount, component unmount)
 * cancels the run token and invalidates the gate, so a late result from an
 * older run can never paint over the newer state.
 *
 * Incognito sessions are STRUCTURALLY excluded: they exist only in shell
 * memory and are never stored, so the repository-only corpus cannot see one.
 */
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import {
  runLocalSearch,
  SearchGate,
  SearchRunToken,
  t,
  type MessageKey,
  type SearchMatchKind,
  type SearchOutcome,
} from '@pi-mobile/core';
import {
  createRepositorySearchCorpus,
  type SessionRepository,
  type WorkspaceRepository,
} from '@pi-mobile/storage';

/** One-run search state. `idle` is "not searched" — never "no results". */
type SearchPhase = 'idle' | 'searching' | 'done';

type SearchScope = 'current' | 'all';

export interface SearchPanelProps {
  readonly store: WorkspaceRepository & SessionRepository;
  readonly workspaces: readonly { readonly document: { readonly workspace_id: string } }[];
  readonly currentWorkspaceId: string | null;
  /** Opening a result uses the SAME session-open path as the chat list. */
  readonly onOpenResult: (workspaceId: string, sessionId: string) => void;
}

const KIND_KEYS: Readonly<Record<SearchMatchKind, MessageKey>> = Object.freeze({
  title: 'search.matchTitle',
  body: 'search.matchBody',
  'archive-state': 'search.matchArchiveState',
  'deleted-recoverable': 'search.matchDeletedRecoverable',
});

const REFUSAL_KEYS: Readonly<Record<string, MessageKey>> = Object.freeze({
  'too-long': 'search.refusedTooLong',
  'control-characters': 'search.refusedControlCharacters',
  empty: 'search.refusedEmpty',
});

export function SearchPanel({
  store,
  workspaces,
  currentWorkspaceId,
  onOpenResult,
}: SearchPanelProps) {
  const [query, setQuery] = useState('');
  const [scope, setScope] = useState<SearchScope>('current');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [phase, setPhase] = useState<SearchPhase>('idle');
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null);
  // True when the last finished run could not list the whole scope.
  const [listingIncomplete, setListingIncomplete] = useState(false);

  const gateRef = useRef(new SearchGate());
  const tokenRef = useRef<SearchRunToken | null>(null);

  // Unmount (including a vault lock closing the sheet): cancel the in-flight
  // run and invalidate its gate — nothing may land after this point.
  useEffect(
    () => () => {
      tokenRef.current?.cancel();
      gateRef.current.invalidate();
    },
    [],
  );

  const dropCurrentRun = useCallback((): void => {
    tokenRef.current?.cancel();
    tokenRef.current = null;
    gateRef.current.invalidate();
  }, []);

  const resetToIdle = useCallback((): void => {
    dropCurrentRun();
    setOutcome(null);
    setListingIncomplete(false);
    setPhase('idle');
  }, [dropCurrentRun]);

  // A prop-level scope/storage change is just as invalidating as the controls.
  useEffect(() => {
    resetToIdle();
  }, [currentWorkspaceId, store, resetToIdle]);

  const runSearch = useCallback(async (): Promise<void> => {
    dropCurrentRun();
    const token = new SearchRunToken();
    tokenRef.current = token;
    const gate = gateRef.current;
    const runId = gate.begin();
    setOutcome(null);
    setListingIncomplete(false);
    setPhase('searching');
    const workspaceIds =
      scope === 'all'
        ? workspaces.map((workspace) => workspace.document.workspace_id)
        : currentWorkspaceId === null
          ? []
          : [currentWorkspaceId];
    const corpus = createRepositorySearchCorpus({
      workspaces: store,
      sessions: store,
      workspaceIds,
    });
    const finished = await runLocalSearch({
      query,
      includeArchived,
      corpus,
      signal: token,
    });
    // Stale-result gate: a cancelled or superseded run NEVER paints.
    if (!gate.isCurrent(runId) || token.cancelled) {
      return;
    }
    tokenRef.current = null;
    setOutcome(finished);
    setListingIncomplete(finished.status === 'completed' && corpus.listingIncomplete());
    setPhase('done');
  }, [dropCurrentRun, includeArchived, currentWorkspaceId, query, scope, store, workspaces]);

  function handleSubmit(event: FormEvent): void {
    event.preventDefault();
    void runSearch();
  }

  function handleCancel(): void {
    resetToIdle();
  }

  /** A scope/archived change invalidates in-flight work BEFORE applying. */
  function changeScope(next: SearchScope): void {
    resetToIdle();
    setScope(next);
  }

  function changeIncludeArchived(next: boolean): void {
    resetToIdle();
    setIncludeArchived(next);
  }

  return (
    <div className="search-panel stack">
      {/* The honest framing, always visible: local only, never a web search. */}
      <p className="notice">{t('search.localOnly')}</p>

      <form className="stack" onSubmit={handleSubmit}>
        <div className="row">
          <label className="field grow">
            <span className="field-label">{t('search.queryLabel')}</span>
            <input
              id="search-query"
              type="text"
              value={query}
              maxLength={200}
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => {
                // Typing a newer query invalidates the previous run immediately.
                resetToIdle();
                setQuery(event.currentTarget.value);
              }}
            />
          </label>
          <label className="field">
            <span className="field-label">{t('search.scopeLabel')}</span>
            <select
              id="search-scope"
              value={scope}
              onChange={(event) => {
                changeScope(event.currentTarget.value === 'all' ? 'all' : 'current');
              }}
            >
              <option value="current">{t('search.scopeCurrentOption')}</option>
              <option value="all">{t('search.scopeAllOption')}</option>
            </select>
          </label>
        </div>
        <label className="row small">
          <input
            id="search-include-archived"
            type="checkbox"
            checked={includeArchived}
            onChange={(event) => {
              changeIncludeArchived(event.currentTarget.checked);
            }}
          />
          {t('search.includeArchived')}
        </label>
        <div className="row">
          <button className="button button-primary" type="submit" disabled={phase === 'searching'}>
            {t('search.run')}
          </button>
          {phase === 'searching' ? (
            <button className="button" type="button" onClick={handleCancel}>
              {t('search.cancel')}
            </button>
          ) : null}
        </div>
      </form>

      {/* The visible scope statement for the CURRENT selection. */}
      <p className="small muted" role="status">
        {scope === 'all' ? t('search.scopeAllWorkspaces') : t('search.scopeThisWorkspace')}{' '}
        {includeArchived ? t('search.archivedIncluded') : t('search.archivedExcluded')}
      </p>

      {phase === 'searching' ? (
        <p className="status" role="status">
          {t('search.searching')}
        </p>
      ) : null}

      {/* "Not searched yet" and "no results" are DIFFERENT states, by design. */}
      {phase === 'idle' ? (
        <p className="notice" role="status">
          {t('search.notSearched')}
        </p>
      ) : null}

      {phase === 'done' && outcome !== null ? (
        <div className="stack">
          {outcome.status === 'refused' ? (
            <p className="alert" role="alert">
              {t(REFUSAL_KEYS[outcome.refusal ?? 'empty'] ?? 'search.refusedEmpty')}
            </p>
          ) : null}

          {outcome.status === 'cancelled' ? (
            <p className="notice" role="status">
              {t('search.notSearched')}
            </p>
          ) : null}

          {outcome.status === 'completed' ? (
            <>
              <p className="small muted">
                {t('search.resultLimitLabel')}: {String(outcome.limit)}
              </p>
              {outcome.partial ? (
                <p className="notice" role="status">
                  {t('search.partial')}
                </p>
              ) : null}
              {listingIncomplete ? (
                <p className="notice" role="status">
                  {t('search.notFullySearched')}
                </p>
              ) : null}
              {outcome.truncated ? (
                <p className="notice" role="status">
                  {t('search.truncated')}
                </p>
              ) : null}
              {outcome.results.length === 0 ? (
                <p className="notice" role="status">
                  {t('search.noResults')}
                </p>
              ) : (
                <ul className="search-results" aria-label={t('search.resultsLabel')} role="list">
                  {outcome.results.map((result) => (
                    <li className="search-result" key={`${result.workspaceId}/${result.sessionId}`}>
                      <button
                        className="button search-result-button"
                        type="button"
                        aria-label={`${t('search.openResult')}: ${result.title}`}
                        onClick={() => {
                          onOpenResult(result.workspaceId, result.sessionId);
                        }}
                      >
                        <span className="search-result-title">
                          {result.title.length > 0 ? result.title : t('session.untitled')}
                        </span>
                        <span className="row">
                          <span className="chip chip-badge">{t(KIND_KEYS[result.kind])}</span>
                          {result.archived ? (
                            <span className="chip chip-badge">{t('session.archivedBadge')}</span>
                          ) : null}
                        </span>
                        <span className="search-snippet small muted">
                          {result.snippet.text.slice(0, result.snippet.matchStart)}
                          <mark>
                            {result.snippet.text.slice(
                              result.snippet.matchStart,
                              result.snippet.matchEnd,
                            )}
                          </mark>
                          {result.snippet.text.slice(result.snippet.matchEnd)}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
