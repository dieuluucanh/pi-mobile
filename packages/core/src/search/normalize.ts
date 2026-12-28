/**
 * Deterministic query normalization and folding for local chat search.
 *
 * Everything here is pure and I/O-free: no platform API, no clock, no
 * locale database. Folding is a bounded, linear, code-point walk (the same
 * discipline as `security/linear-scan.ts`): every loop advances past each
 * processed code point and the total input is capped by an explicit constant,
 * so a query or a document can never produce super-linear work.
 *
 * Folding is case-insensitive and — where it is safe — diacritic-insensitive:
 * each code point is lower-cased, decomposed with NFD, and combining marks in
 * the U+0300..U+036F range are dropped. A lone combining mark that would fold
 * to nothing keeps its original code point instead of vanishing. The fold
 * carries a per-folded-unit map back to raw indices so a match found in the
 * folded text can quote a snippet from the ORIGINAL text.
 */

/** Longest query accepted before it is refused (raw UTF-16 units). */
export const MAX_QUERY_LENGTH = 200;

/** Why a raw query was refused, in stable order of checking. */
export type QueryRefusal = 'too-long' | 'control-characters' | 'empty';

export type NormalizedQuery =
  | {
      readonly ok: true;
      readonly terms: readonly string[];
    }
  | {
      readonly ok: false;
      readonly reason: QueryRefusal;
    };

export interface FoldedText {
  /** The folded text that terms are matched against. */
  readonly folded: string;
  /**
   * For each UTF-16 unit of `folded`, the index in the raw text where the
   * source code point started. Maps a folded match range back to raw text.
   */
  readonly map: readonly number[];
  /** True when the raw input exceeded `maxRawLength` and was not fully folded. */
  readonly truncated: boolean;
  /** Raw UTF-16 units consumed by the fold; snippets must not quote beyond it. */
  readonly rawLength: number;
}

/** True for C0, DEL and C1 control characters — never allowed in a query. */
function isControlCode(code: number): boolean {
  return code < 0x20 || code === 0x7f || (code >= 0x80 && code <= 0x9f);
}

/** True for the whitespace run that separates query terms. */
function isTermSeparator(code: number): boolean {
  return code === 0x20 || (code >= 0x09 && code <= 0x0d);
}

/**
 * Fold `raw` for matching, keeping a folded-to-raw index map.
 *
 * The walk processes at most `maxRawLength` raw UTF-16 units and reports
 * `truncated` when it stopped early, so callers surface a partial scan rather
 * than pretending a longer document was fully searched.
 */
export function foldSearchText(raw: string, maxRawLength: number): FoldedText {
  const limit = Math.max(0, Math.min(raw.length, maxRawLength));
  let folded = '';
  const map: number[] = [];
  let index = 0;
  while (index < limit) {
    const code = raw.codePointAt(index);
    if (code === undefined) {
      break;
    }
    const point = String.fromCodePoint(code);
    const pointStart = index;
    // Never consume half of a surrogate pair at the UTF-16 budget boundary.
    if (index + point.length > limit) {
      break;
    }
    index += point.length;
    const lowered = point.toLowerCase();
    let segment = '';
    for (const unit of lowered) {
      const unitCode = unit.codePointAt(0) ?? 0xfffd;
      let kept = '';
      for (const piece of unitCode >= 0x80 ? unit.normalize('NFD') : unit) {
        const pieceCode = piece.codePointAt(0) ?? 0xfffd;
        // Combining Diacritical Marks only; every other mark stays verbatim.
        if (pieceCode >= 0x0300 && pieceCode <= 0x036f) {
          continue;
        }
        kept += piece;
      }
      segment += kept.length > 0 ? kept : unit;
    }
    if (segment.length === 0) {
      // A lone combining mark folds to nothing: keep the original visible.
      segment = point;
    }
    for (let unit = 0; unit < segment.length; unit += 1) {
      map.push(pointStart);
    }
    folded += segment;
  }
  return { folded, map, truncated: index < raw.length, rawLength: index };
}

/**
 * Normalize a raw search query: bounded length, control-character refusal,
 * case + diacritic folding, whitespace term splitting and de-duplication.
 * A query that folds to nothing is refused as `empty` — the caller must show
 * "type a query" rather than treating it as "no results".
 */
export function normalizeQuery(raw: string): NormalizedQuery {
  if (raw.length > MAX_QUERY_LENGTH) {
    return { ok: false, reason: 'too-long' };
  }
  for (let index = 0; index < raw.length; index += 1) {
    if (isControlCode(raw.charCodeAt(index))) {
      return { ok: false, reason: 'control-characters' };
    }
  }
  const folded = foldSearchText(raw, MAX_QUERY_LENGTH).folded;
  const terms: string[] = [];
  let start = 0;
  while (start < folded.length) {
    let end = start;
    while (end < folded.length && !isTermSeparator(folded.charCodeAt(end))) {
      end += 1;
    }
    if (end > start) {
      const term = folded.slice(start, end);
      if (!terms.includes(term)) {
        terms.push(term);
      }
    }
    start = end + 1;
  }
  if (terms.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  return { ok: true, terms };
}

export interface FoldedMatch {
  /** Start index into the folded text (inclusive). */
  readonly start: number;
  /** End index into the folded text (exclusive). */
  readonly end: number;
  /** Index of the term that matched, in query order. */
  readonly termIndex: number;
}

/**
 * Earliest occurrence of any term in already-folded text.
 *
 * One `indexOf` scan per term: the term count is bounded by the query cap and
 * the text length by the caller's fold budget, so the total is linear in the
 * product of two explicit bounds — never a backtracking regex.
 */
export function firstFoldedMatch(
  folded: string,
  terms: readonly string[],
): FoldedMatch | undefined {
  let best: FoldedMatch | undefined;
  for (let termIndex = 0; termIndex < terms.length; termIndex += 1) {
    const term = terms[termIndex];
    if (term === undefined || term.length === 0) {
      continue;
    }
    const found = folded.indexOf(term);
    if (found === -1) {
      continue;
    }
    if (best === undefined || found < best.start) {
      best = { start: found, end: found + term.length, termIndex };
    }
  }
  return best;
}
