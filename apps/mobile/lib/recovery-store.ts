/** Process-only unsaved reply recovery. Cleared on manual lock or local wipe. */
import type { TurnResult } from '@pi-mobile/core';

export interface ReplyRecovery {
  readonly workspaceId: string;
  readonly sessionId: string;
  readonly baseRevision: number;
  readonly result: TurnResult;
  readonly text: string;
}

const recoveries = new Map<string, ReplyRecovery>();

export function getReplyRecovery(sessionId: string): ReplyRecovery | undefined {
  return recoveries.get(sessionId);
}

export function setReplyRecovery(recovery: ReplyRecovery): void {
  recoveries.set(recovery.sessionId, recovery);
}

export function deleteReplyRecovery(sessionId: string): void {
  recoveries.delete(sessionId);
}

export function clearAllReplyRecoveries(): void {
  recoveries.clear();
}
