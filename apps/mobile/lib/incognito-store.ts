/**
 * Ephemeral incognito chat store.
 *
 * Incognito chats create no session row, no session-index entry and no memory
 * record: their Pi payload lives only in this module-level map, keyed by the
 * payload's own session id, for as long as the app process runs. Nothing here
 * is ever written to storage, and the map holds no memory records (an
 * incognito payload never carries a memory context).
 *
 * Navigation params therefore carry only ids and the `incognito=1` flag,
 * never a payload: the session screen re-reads the entry from here. Discarding
 * an entry (after the user's explicit confirmation) is the only cleanup; a
 * reload or deep link with no entry is an ended chat.
 */
import type { SessionPayload } from '@pi-mobile/core';

/** One ephemeral chat: its owning workspace and the live payload. */
export interface IncognitoSession {
  readonly workspaceId: string;
  readonly payload: SessionPayload;
}

const sessions = new Map<string, IncognitoSession>();

/**
 * Hold a freshly created incognito payload in memory.
 *
 * The session id is the payload header id (`createChatSession` wrote it), so
 * the route id and the payload agree without a second generator. Returns that
 * id for the caller's navigation.
 */
export function createIncognitoSession(workspaceId: string, payload: SessionPayload): string {
  const sessionId = payload.header.id;
  sessions.set(sessionId, { workspaceId, payload });
  return sessionId;
}

/** The live entry, or `undefined` once discarded (reload or deep link). */
export function readIncognitoSession(sessionId: string): IncognitoSession | undefined {
  return sessions.get(sessionId);
}

/** Replace the payload of a live entry; returns false when it no longer exists. */
export function updateIncognitoSession(sessionId: string, payload: SessionPayload): boolean {
  const current = sessions.get(sessionId);
  if (current === undefined) {
    return false;
  }
  sessions.set(sessionId, { workspaceId: current.workspaceId, payload });
  return true;
}

/** Drop one entry after the user confirmed. Returns whether it existed. */
export function discardIncognitoSession(sessionId: string): boolean {
  return sessions.delete(sessionId);
}

/** Drop every ephemeral payload during a manual lock or confirmed local wipe. */
export function clearAllIncognitoSessions(): void {
  sessions.clear();
}
