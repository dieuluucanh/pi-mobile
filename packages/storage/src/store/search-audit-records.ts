/**
 * Shared search-audit record helpers for both store adapters.
 *
 * The AAD kind and id live here once so SQLite and IndexedDB bind exactly the
 * same `(workspace, session, turn)` identity. The record body is only the
 * strictly validated `pi-mobile.search.audit` v1 event; no query, key, page
 * content or private content has a field.
 */
export const SEARCH_AUDIT_RECORD_KIND = 'search-audit' as const;

export function searchAuditRecordId(
  workspaceId: string,
  sessionId: string,
  turnRef: string,
): string {
  return `${workspaceId}/${sessionId}/${turnRef}`;
}
