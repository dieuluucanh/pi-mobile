/**
 * Safe diagnostic paths.
 *
 * A path is a list of schema-known key names and array indices. Any key the
 * caller has not declared as schema-known is replaced with `*` before the path
 * is constructed, so an arbitrary or hostile key never reaches a diagnostic.
 * Rendering also sanitizes each segment and bounds the number of segments.
 */
export const UNKNOWN_PATH_SEGMENT = '*';

export type SafePathSegment = string | number;

export type SafePath = readonly SafePathSegment[];

const SAFE_SEGMENT_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

export function toSafePathSegment(segment: SafePathSegment): SafePathSegment {
  if (typeof segment === 'number') {
    return Number.isSafeInteger(segment) && segment >= 0 ? segment : UNKNOWN_PATH_SEGMENT;
  }
  if (segment === UNKNOWN_PATH_SEGMENT) {
    return UNKNOWN_PATH_SEGMENT;
  }
  if (!SAFE_SEGMENT_PATTERN.test(segment) || segment === '.' || segment === '..') {
    return UNKNOWN_PATH_SEGMENT;
  }
  return segment;
}

/**
 * Append one already-classified segment, keeping the path within
 * `maxSegments`. When the bound is hit the tail is replaced by `*` so the
 * result still shows that deeper, unreported context exists.
 */
export function appendSafePath(
  path: SafePath,
  segment: SafePathSegment,
  maxSegments: number,
): SafePath {
  if (maxSegments <= 0) {
    return [];
  }
  const normalized = toSafePathSegment(segment);
  if (path.length < maxSegments) {
    return [...path, normalized];
  }
  return [...path.slice(0, maxSegments - 1), UNKNOWN_PATH_SEGMENT];
}

export function formatSafePath(path: SafePath, maxSegments: number): string {
  if (path.length === 0 || maxSegments <= 0) {
    return '/';
  }
  const bounded =
    path.length > maxSegments ? [...path.slice(0, maxSegments - 1), UNKNOWN_PATH_SEGMENT] : path;
  return `/${bounded.map((segment) => String(toSafePathSegment(segment))).join('/')}`;
}
