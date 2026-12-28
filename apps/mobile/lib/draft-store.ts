/**
 * In-memory composer draft store for the native shell.
 *
 * A draft belongs to the user's in-progress input, not to durable storage:
 * navigating away (for example to Settings) unmounts the session screen, and
 * the unsent text must come back untouched when the chat reopens. It is never
 * written to any repository and holds no provider data.
 *
 * The incognito draft lives in its own slot: a confirmed incognito discard
 * clears that slot, and a vault reset (or an app restart, which is native
 * "lock" today) clears every slot through `clearAllDrafts`.
 */
const chatDrafts = new Map<string, string>();
let incognitoDraft = '';

/** Draft slot for one durable chat. */
export function readChatDraft(workspaceId: string): string {
  return chatDrafts.get(workspaceId) ?? '';
}

export function writeChatDraft(workspaceId: string, text: string): void {
  chatDrafts.set(workspaceId, text);
}

export function readIncognitoDraft(): string {
  return incognitoDraft;
}

export function writeIncognitoDraft(text: string): void {
  incognitoDraft = text;
}

/** Drop every unsent draft (lock, vault reset, confirmed discards). */
export function clearAllDrafts(): void {
  chatDrafts.clear();
  incognitoDraft = '';
}
