# Production PWA shell (family-chat plan step 26)

This note records the production PWA shell decisions for the approved isolated Cloudflare Pages app
origin (owner decision E, ADR 0011, acceptance Entry 20). Publication remains owner-only and is not
performed here.

## Base and route policy

- `apps/web/vite.config.ts` sets an explicit `base: '/'` for the isolated root origin. Icons,
  manifest, hashed assets and the service-worker scope all resolve at the root.
- `apps/web/src/lib/route.ts` keeps the document on the single static root entry: any entry
  pathname, query or fragment is removed with `history.replaceState` before render. The shell has no
  URL router and never writes workspace/chat IDs, provider names, keys or transcript content into the
  URL; only opaque random UUIDs exist internally inside encrypted storage. There is no static demo
  path or second credential-capable entry in the distribution.

## Manifest, icons and rights

- `apps/web/public/manifest.webmanifest` declares `id`, `start_url` and `scope` as `/`, display
  `standalone`, the `Pi-Mobile` accessible name and the two local SVG icons.
- `apps/web/public/icons/icon.svg` and `maskable.svg` are original geometric artwork authored for
  this repository; provenance, rights, license posture and accessible-name check are recorded in
  `docs/pwa-assets.md`. No remote scripts, fonts, icons or third-party assets are used.

## Service worker

- `apps/web/pwa/sw-template.js` is the hand-written worker source. The Vite build injects a
  content-derived cache version (`pi-mobile-static-<16 hex>`) and the sorted allowlist of files
  emitted into `dist` (excluding `sw.js` and `_headers`), producing `dist/sw.js`.
- Only exact same-origin `GET` paths in that allowlist are served from Cache Storage; navigations to
  `/` or `/index.html` receive the precached shell. Every other request — API, authorization,
  uploads, generated exports, transcripts, provider/cross-origin traffic, non-GET methods and
  non-precached paths — is not intercepted or cached.
- The worker makes no direct network call, has no background/periodic sync, push, notification,
  telemetry or provider check, and never reads, changes or clears IndexedDB or product data.
- A new worker waits. `apps/web/src/lib/pwa.ts` detects it, and `PwaUpdatePrompt` offers a reload
  only after `apps/web/src/lib/streams.ts` reports zero active streams. Accepting posts
  `SKIP_WAITING` and reloads once; other open tabs are not auto-reloaded, so stale tabs keep working
  and their drafts/data stay intact. Update activation removes only old `pi-mobile-static-*` caches.

## Headers and meta-policy limits

- `apps/web/public/_headers` is copied into `dist/_headers` for Cloudflare Pages. It sets the root
  CSP (HTTPS-only `connect-src 'self' https:`, `frame-ancestors 'none'`, `upgrade-insecure-requests`),
  `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`,
  COOP/CORP, `Permissions-Policy` and HSTS, plus `Cache-Control` rules (`no-cache` for
  `index.html`, manifest and `sw.js`; immutable for hashed `/assets/*`).
- `apps/web/index.html` also carries a meta CSP for the static artifact and local loopback preview.
  Meta CSP cannot enforce `frame-ancestors` or `X-Frame-Options` (and cannot supply HSTS); those
  controls exist only in `_headers` and require owner verification on the deployed host.
- A generic CSP cannot enumerate arbitrarily configured provider hosts. Remote provider traffic is
  constrained to HTTPS by the header CSP and further restricted by the reviewed transport policy
  (destination binding, peer verification, redirect/size/timeout limits); local loopback providers
  are allowed only by the preview meta policy and are subject to the same transport policy.
- `vite preview` does not apply `_headers`. Local tests verify the built files and meta policy; the
  delivered response headers remain owner/host verification evidence for plan steps 29 and 32.

## Build and check integration

- `corepack pnpm build` generates `sw.js` and runs `tooling/check-dist.mjs`, which verifies the
  required PWA files, manifest start URL/scope/icons, the service-worker allowlist/version against
  the emitted hashed assets, reviewed header content, no source maps and the existing forbidden
  test/fake marker scan.
- The focused Chromium spec `apps/web/e2e/pwa.spec.ts` exercises the built preview on the existing
  strict loopback ports: root serving, manifest/icons/headers, versioned precache allowlist, no
  API/auth/upload/export/transcript/provider caching, offline boot, stale-tab/update prompt gating
  after streams settle without clearing data, and URL/demo-path hygiene.
