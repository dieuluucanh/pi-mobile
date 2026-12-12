/** Marker appended when bounded diagnostic text had to be shortened. */
export const TRUNCATION_MARKER = '[TRUNCATED]';

export interface TruncateResult {
  readonly text: string;
  readonly truncated: boolean;
}

/**
 * Bound a string to `maxLength` UTF-16 code units, appending a fixed marker
 * when content was dropped. The marker itself is inside the bound.
 */
export function truncateWithMarker(
  text: string,
  maxLength: number,
  marker: string = TRUNCATION_MARKER,
): TruncateResult {
  if (text.length <= maxLength) {
    return { text, truncated: false };
  }
  if (maxLength <= 0) {
    return { text: '', truncated: true };
  }
  if (maxLength <= marker.length) {
    return { text: marker.slice(0, maxLength), truncated: true };
  }
  return { text: text.slice(0, maxLength - marker.length) + marker, truncated: true };
}
