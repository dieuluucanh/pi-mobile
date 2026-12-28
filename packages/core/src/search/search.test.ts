/**
 * Local search core: normalization, folding/snippets, the bounded two-tier
 * matcher, the stable total order, limits/truncation, archive inclusion and
 * exclusion, cancellation and stale-result invalidation.
 */
import { describe, expect, it } from 'vitest';

import {
  buildSnippet,
  foldSearchText,
  normalizeQuery,
  runLocalSearch,
  SearchGate,
  SearchRunToken,
  type SearchCorpus,
  type SearchCorpusEntry,
} from './index.js';

function entry(
  sessionId: string,
  title: string,
  overrides: Partial<SearchCorpusEntry> = {},
): SearchCorpusEntry {
  return {
    workspaceId: overrides.workspaceId ?? 'w-1',
    sessionId,
    workspaceName: overrides.workspaceName ?? 'Search workspace',
    title,
    updatedAt: overrides.updatedAt ?? '2026-01-01T00:00:00.000Z',
    archived: overrides.archived ?? false,
    ...(overrides.recoverableDeleted === true ? { recoverableDeleted: true as const } : {}),
  };
}

interface FakeCorpus {
  readonly corpus: SearchCorpus;
  readonly bodyCalls: string[];
  readonly metadataCalls: number[];
}

function fakeCorpus(
  entries: readonly SearchCorpusEntry[],
  bodies: Readonly<Record<string, string | null>> = {},
  onPage?: (call: number) => void,
): FakeCorpus {
  const bodyCalls: string[] = [];
  const metadataCalls: number[] = [];
  return {
    bodyCalls,
    metadataCalls,
    corpus: {
      async metadataPage(offset, limit) {
        metadataCalls.push(offset);
        onPage?.(metadataCalls.length);
        return {
          entries: entries.slice(offset, offset + limit),
          total: entries.length,
        };
      },
      async bodyText(item) {
        bodyCalls.push(item.sessionId);
        const value = bodies[item.sessionId];
        return value === undefined ? '' : value;
      },
    },
  };
}

const NO_CANCEL = { cancelled: false } as const;

describe('normalizeQuery', () => {
  it('case-folds and splits terms, and is diacritic-insensitive', () => {
    const result = normalizeQuery('  Hello   CAFÉ  Zebra ');
    expect(result).toEqual({ ok: true, terms: ['hello', 'cafe', 'zebra'] });
  });

  it('de-duplicates terms that fold to the same text', () => {
    expect(normalizeQuery('Zebra zebra ZEBRA')).toEqual({ ok: true, terms: ['zebra'] });
  });

  it('refuses a query over the bounded length', () => {
    const result = normalizeQuery('a'.repeat(201));
    expect(result).toEqual({ ok: false, reason: 'too-long' });
    expect(normalizeQuery('a'.repeat(200)).ok).toBe(true);
  });

  it('refuses control characters (C0, DEL and C1)', () => {
    expect(normalizeQuery('he\u0001llo')).toEqual({ ok: false, reason: 'control-characters' });
    expect(normalizeQuery('zebra\u007f')).toEqual({ ok: false, reason: 'control-characters' });
    expect(normalizeQuery('zebra\u0085x')).toEqual({ ok: false, reason: 'control-characters' });
  });

  it('refuses a query that folds to nothing (never treated as "no results")', () => {
    expect(normalizeQuery('    ')).toEqual({ ok: false, reason: 'empty' });
    // Tabs/newlines are control characters: refused even earlier, honestly.
    expect(normalizeQuery('   \t \n ')).toEqual({ ok: false, reason: 'control-characters' });
  });
});

describe('foldSearchText and snippets', () => {
  it('folds case and diacritics while mapping back to raw indices', () => {
    const raw = 'Un café ici';
    const folded = foldSearchText(raw, 1_000);
    expect(folded.folded).toBe('un cafe ici');
    expect(folded.truncated).toBe(false);
    const match = { start: 3, end: 7, termIndex: 0 };
    const snippet = buildSnippet(folded, raw, match, 48, 220);
    // The snippet quotes the ORIGINAL text; the match range is inside it.
    expect(snippet.text.slice(snippet.matchStart, snippet.matchEnd)).toBe('café');
  });

  it('reports truncation and only folds the bounded prefix', () => {
    const folded = foldSearchText('x'.repeat(100), 10);
    expect(folded.folded).toBe('x'.repeat(10));
    expect(folded.truncated).toBe(true);
  });

  it('never consumes a surrogate pair beyond the raw UTF-16 budget', () => {
    const folded = foldSearchText('a😀b', 2);
    expect(folded.folded).toBe('a');
    expect(folded.map).toEqual([0]);
    expect(folded.truncated).toBe(true);
  });

  it('keeps a lone combining mark visible instead of folding it away', () => {
    const folded = foldSearchText('\u0301x', 10);
    expect(folded.folded).toBe('\u0301x');
  });

  it('does not quote raw text beyond a truncated fold', () => {
    const raw = `zebra${'x'.repeat(20)}`;
    const folded = foldSearchText(raw, 5);
    const snippet = buildSnippet(folded, raw, { start: 0, end: 5, termIndex: 0 }, 48, 220);
    expect(snippet.text).toBe('zebra');
  });

  it('keeps context snippet boundaries on whole surrogate pairs', () => {
    const raw = '😀😀zebra';
    const folded = foldSearchText(raw, raw.length);
    const snippet = buildSnippet(folded, raw, { start: 4, end: 9, termIndex: 0 }, 1, 220);
    expect(snippet.text).toBe('😀zebra');
    expect(
      [...snippet.text].every(
        (character) => character.length !== 1 || !/[\uD800-\uDFFF]/.test(character),
      ),
    ).toBe(true);
  });
});

describe('runLocalSearch — tiers and match kinds', () => {
  it('matches titles with kind "title" and a title snippet', async () => {
    const { corpus } = fakeCorpus([entry('s-1', 'Zebra facts')]);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]?.kind).toBe('title');
    expect(outcome.results[0]?.sessionId).toBe('s-1');
    expect(outcome.results[0]?.snippet.text.slice(0, 5)).toBe('Zebra');
  });

  it('matches message bodies with kind "body" only when the title does not match', async () => {
    const { corpus, bodyCalls } = fakeCorpus(
      [entry('s-1', 'Zebra facts'), entry('s-2', 'Groceries')],
      { 's-2': 'milk, eggs, a zebra cake tin' },
    );
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results.map((result) => result.sessionId)).toEqual(['s-1', 's-2']);
    expect(outcome.results[1]?.kind).toBe('body');
    // Only the session without a metadata hit had its body read.
    expect(bodyCalls).toEqual(['s-2']);
  });

  it('matches the archive state itself with kind "archive-state"', async () => {
    const { corpus } = fakeCorpus([entry('s-9', 'Notes', { archived: true })]);
    const outcome = await runLocalSearch({
      query: 'archived',
      includeArchived: true,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]?.kind).toBe('archive-state');
    expect(outcome.results[0]?.archived).toBe(true);
  });

  it('labels a recoverable deleted record distinctly at the declared seam', async () => {
    const { corpus } = fakeCorpus([entry('s-old', 'Zebra old', { recoverableDeleted: true })]);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results[0]?.kind).toBe('deleted-recoverable');
  });

  it('matches workspace names in the metadata tier', async () => {
    const { corpus, bodyCalls } = fakeCorpus([
      entry('s-1', 'Notes', { workspaceName: 'Garden club' }),
    ]);
    const outcome = await runLocalSearch({
      query: 'garden',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results[0]?.kind).toBe('title');
    expect(outcome.results[0]?.snippet.text).toBe('Garden club');
    // A metadata hit (here: the workspace name) skips that session's own
    // body read — the body tier only runs for unmatched sessions.
    expect(bodyCalls).toEqual([]);
  });
});

describe('runLocalSearch — stable total order preserving paged order', () => {
  it('puts metadata matches before body matches, then keeps corpus order', async () => {
    const entries = [
      entry('s-1', 'Alpha'),
      entry('s-2', 'Beta'),
      entry('s-3', 'Gamma'),
      entry('s-4', 'Zebra headline'),
      entry('s-5', 'Delta'),
    ];
    const { corpus } = fakeCorpus(entries, {
      's-1': 'inside is a zebra mention',
      's-5': 'another zebra mention',
      's-2': 'nothing here',
      's-3': 'nothing here',
    });
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    // s-4 matched the metadata tier first; the body matches keep the paged
    // (corpus) order s-1 before s-5.
    expect(outcome.results.map((result) => result.sessionId)).toEqual(['s-4', 's-1', 's-5']);
    expect(outcome.results.map((result) => result.sequence)).toEqual([3, 0, 4]);
  });

  it('is deterministic across runs and object identity', async () => {
    const entries = [entry('a', 'x zebra'), entry('b', 'y')];
    const first = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus: fakeCorpus(entries, { b: 'zebra body' }).corpus,
      signal: NO_CANCEL,
    });
    const second = await runLocalSearch({
      query: 'ZEBRA',
      includeArchived: false,
      corpus: fakeCorpus(entries, { b: 'zebra body' }).corpus,
      signal: NO_CANCEL,
    });
    expect(second.results).toEqual(first.results);
  });
});

describe('runLocalSearch — limits, truncation and partial scans', () => {
  const many = ['t-1', 't-2', 't-3', 't-4'].map((id) => entry(id, `Zebra ${id}`));

  it('caps results at the explicit limit and flags truncation', async () => {
    const { corpus } = fakeCorpus(many);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
      limits: { resultLimit: 2 },
    });
    expect(outcome.results).toHaveLength(2);
    expect(outcome.matchedTotal).toBe(4);
    expect(outcome.truncated).toBe(true);
    expect(outcome.limit).toBe(2);
    expect(outcome.partial).toBe(false);
  });

  it('stops folding bodies past the per-session budget and says partial', async () => {
    const { corpus } = fakeCorpus([entry('s-1', 'Alpha')], {
      's-1': `${'x'.repeat(500)} zebra`,
    });
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
      limits: { maxBodyCharsPerSession: 100 },
    });
    expect(outcome.results).toHaveLength(0);
    expect(outcome.partial).toBe(true);
  });

  it('does not exceed the total body budget when a session straddles it', async () => {
    const { corpus, bodyCalls } = fakeCorpus([entry('s-1', 'Alpha'), entry('s-2', 'Beta')], {
      's-1': 'x'.repeat(100),
      's-2': `${'x'.repeat(60)} zebra`,
    });
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
      limits: { maxBodyCharsPerSession: 100, maxTotalBodyChars: 120, maxBodySessions: 5 },
    });
    expect(bodyCalls).toEqual(['s-1', 's-2']);
    expect(outcome.results).toHaveLength(0);
    expect(outcome.partial).toBe(true);
  });

  it('scans at most maxBodySessions bodies and says partial', async () => {
    const entries = ['a', 'b', 'c'].map((id) => entry(id, `Title ${id}`));
    const { corpus, bodyCalls } = fakeCorpus(entries, {});
    const outcome = await runLocalSearch({
      query: 'nomatch',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
      limits: { maxBodySessions: 1 },
    });
    expect(bodyCalls).toEqual(['a']);
    expect(outcome.scannedBodies).toBe(1);
    expect(outcome.partial).toBe(true);
  });

  it('marks the scan partial when a body cannot be read at all', async () => {
    const { corpus } = fakeCorpus([entry('s-1', 'Alpha')], { 's-1': null });
    const outcome = await runLocalSearch({
      query: 'nomatch',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.partial).toBe(true);
    expect(outcome.results).toHaveLength(0);
  });

  it('marks an early empty metadata page partial instead of claiming a complete scan', async () => {
    const corpus: SearchCorpus = {
      async metadataPage() {
        return { entries: [], total: 1 };
      },
      async bodyText() {
        return 'zebra';
      },
    };
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.status).toBe('completed');
    expect(outcome.partial).toBe(true);
    expect(outcome.scannedSessions).toBe(0);
  });
});

describe('runLocalSearch — archived inclusion and exclusion', () => {
  it('excludes archived sessions from BOTH tiers when not included', async () => {
    const { corpus, bodyCalls } = fakeCorpus(
      [entry('s-a', 'Zebra archived', { archived: true }), entry('s-b', 'Beta')],
      { 's-a': 'zebra body line' },
    );
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results).toHaveLength(0);
    // The excluded session's body was never even requested.
    expect(bodyCalls).toEqual(['s-b']);
    expect(outcome.skippedArchived).toBe(1);
  });

  it('includes archived sessions (labelled archived) when asked', async () => {
    const { corpus } = fakeCorpus([entry('s-a', 'Zebra archived', { archived: true })]);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: true,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results).toHaveLength(1);
    expect(outcome.results[0]?.archived).toBe(true);
    expect(outcome.skippedArchived).toBe(0);
  });
});

describe('runLocalSearch — cancellation and refused queries', () => {
  it('returns an EMPTY cancelled outcome when already cancelled', async () => {
    const { corpus } = fakeCorpus([entry('s-1', 'Zebra facts')]);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: { cancelled: true },
    });
    expect(outcome.status).toBe('cancelled');
    expect(outcome.results).toHaveLength(0);
    expect(outcome.partial).toBe(true);
  });

  it('returns nothing when cancelled mid-scan (a cancelled run never paints)', async () => {
    const token = new SearchRunToken();
    const { corpus } = fakeCorpus(
      [entry('s-1', 'Alpha'), entry('s-2', 'Beta')],
      { 's-1': 'zebra one', 's-2': 'zebra two' },
      (call) => {
        if (call === 1) {
          // Cancel as soon as the metadata tier is done, before body work.
          // The check happens after the page await, so the body pass must
          // return cancelled without reading any body.
          token.cancel();
        }
      },
    );
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: token,
    });
    expect(outcome.status).toBe('cancelled');
    expect(outcome.results).toHaveLength(0);
  });

  it('distinguishes a refused (empty) query from "no results"', async () => {
    const { corpus } = fakeCorpus([entry('s-1', 'Alpha')]);
    const refused = await runLocalSearch({
      query: '    ',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(refused.status).toBe('refused');
    expect(refused.refusal).toBe('empty');

    const noResults = await runLocalSearch({
      query: 'nothing-matches-this',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(noResults.status).toBe('completed');
    expect(noResults.results).toHaveLength(0);
    expect(noResults.truncated).toBe(false);
  });

  it('a session never surfaced by the corpus cannot appear in results', async () => {
    // The engine ONLY sees the injected port — there is no channel by which
    // a live in-memory (incognito) session could enter a search. The storage
    // suite pins the same property against real stores.
    const { corpus } = fakeCorpus([entry('s-1', 'Saved zebra chat')]);
    const outcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus,
      signal: NO_CANCEL,
    });
    expect(outcome.results.map((result) => result.sessionId)).toEqual(['s-1']);
  });
});

describe('SearchGate — stale-result invalidation', () => {
  it('makes only the newest run current', () => {
    const gate = new SearchGate();
    expect(gate.isCurrent(0)).toBe(false);
    const first = gate.begin();
    expect(gate.isCurrent(first)).toBe(true);
    const second = gate.begin();
    expect(gate.isCurrent(first)).toBe(false);
    expect(gate.isCurrent(second)).toBe(true);
  });

  it('drops the current run on invalidate (scope switch, lock, unmount)', () => {
    const gate = new SearchGate();
    const run = gate.begin();
    gate.invalidate();
    expect(gate.isCurrent(run)).toBe(false);
  });

  it('SearchRunToken is a one-way cancellation latch', () => {
    const token = new SearchRunToken();
    expect(token.cancelled).toBe(false);
    token.cancel();
    expect(token.cancelled).toBe(true);
  });

  it('a late completion from an invalidated run must not be used', async () => {
    // Mirrors the shell usage: the shell refuses to paint when the gate has
    // moved on — deterministic because the gate is a pure counter.
    const gate = new SearchGate();
    const firstRun = gate.begin();
    const secondRun = gate.begin();
    const lateOutcome = await runLocalSearch({
      query: 'zebra',
      includeArchived: false,
      corpus: fakeCorpus([entry('s-late', 'Zebra late')]).corpus,
      signal: NO_CANCEL,
    });
    // The late (first) run finds a match, but the shell would refuse it.
    expect(lateOutcome.results).toHaveLength(1);
    expect(gate.isCurrent(firstRun)).toBe(false);
    expect(gate.isCurrent(secondRun)).toBe(true);
  });
});
