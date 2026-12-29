/**
 * Static-entry route policy for the isolated Cloudflare Pages root build.
 *
 * Owner decision E (ADR 0011, acceptance Entry 20) approved the isolated app
 * origin with deployment base `/`. The shell has no URL router: every screen
 * and selected workspace/chat lives in memory, and the only durable identity
 * handles are opaque random UUIDs created by `newId()` inside encrypted
 * storage. Nothing about a workspace, chat, provider, key or transcript is
 * ever written to the URL.
 *
 * Any pathname, query or fragment supplied on entry is removed before the
 * application renders, so a pasted or bookmarked URL cannot smuggle a key or
 * chat content into browser history, logs, the address bar or the app shell,
 * and no `/demo`-style static sub-path can become a second application entry.
 */
export const DEPLOYMENT_BASE = '/' as const;

/** Keep the document on the single static root entry, dropping path/query/hash. */
export function normalizeStaticEntryUrl(): void {
  const { pathname, search, hash } = window.location;
  if (pathname !== DEPLOYMENT_BASE || search !== '' || hash !== '') {
    window.history.replaceState(null, '', DEPLOYMENT_BASE);
  }
}
