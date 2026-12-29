# PWA asset provenance and rights

This file records the source, license, rights and notices for the Web PWA shell assets added by
family-chat plan step 26 (`apps/web/public/manifest.webmanifest`, `apps/web/public/icons/*.svg`,
`apps/web/public/_headers`, and the generated service worker from
`apps/web/pwa/sw-template.js`). The repository license is MIT (`LICENSE`, Copyright (c) 2026
dieuluucanh, recorded in Entry 35); the original assets below are project content under that license.
The draft third-party inventory is [`THIRD_PARTY_NOTICES.md`](../THIRD_PARTY_NOTICES.md), and owner
H3 license/rights review remains pending.

| Asset                                  | Source                                                                                                                        | License / rights                                                                                                                                                                     | Notices / accessible name                                                                                                                                 |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web/public/manifest.webmanifest` | Original declarations authored for this repository in plan step 26.                                                           | Original project content; no third-party text, icon, brand asset or code. The repository license decision remains the H3 owner gate (no license is granted or implied by this file). | App name and accessible name: **Pi-Mobile**. `id`, `start_url` and `scope` resolve at the approved isolated-origin base `/`.                              |
| `apps/web/public/icons/icon.svg`       | Original geometric mark hand-authored in this repository (a simple rounded-square accent field with a three-bar π-like mark). | Original project artwork; no third-party logo, icon set, font, trace or raster source; no external generator. Repository license decision remains H3.                                | SVG `<title>` and `aria-label` are **Pi-Mobile**; used as the manifest `any` icon and favicon. Rounded-square field is intentional for the `any` purpose. |
| `apps/web/public/icons/maskable.svg`   | Original full-bleed variant of the same geometric mark, with the mark kept inside the maskable safe zone.                     | Original project artwork; same rights as `icon.svg`. No third-party asset. Repository license decision remains H3.                                                                   | SVG `<title>` and `aria-label` are **Pi-Mobile**; manifest icon purpose `maskable` with a full-bleed accent field.                                        |
| `apps/web/public/_headers`             | Original Cloudflare Pages response-header configuration authored from the reviewed policy in ADR 0011 and plan step 26.       | Original project content; no third-party configuration copied.                                                                                                                       | No mark. Header policy only; Cloudflare Pages applies it at deployment, not `vite preview`.                                                               |
| `apps/web/pwa/sw-template.js`          | Original hand-written service worker template; the build injects the content-derived cache version and the static allowlist.  | Original project code; no Workbox, `vite-plugin-pwa` or other third-party worker code (see `docs/dependency-review.md` §9).                                                          | No mark. No telemetry, background sync, provider check or third-party code.                                                                               |

## Fonts, scripts and remote assets

- No remote script, font, stylesheet, image, iframe, telemetry or CDN request is introduced. The
  Web shell uses system font stacks defined in `apps/web/src/tokens.ts`, and all JavaScript is built
  from this repository's pinned dependencies.
- No icon font, image library or brand asset is reused. The two SVG icons are the only image
  assets; they contain no external references, scripts, fonts or embedded data.
- The display name **Pi-Mobile** is the repository's own project name already used in the Expo
  config (`apps/mobile/app.json`), Web title and shell heading. No third-party wordmark or logo is
  used. Any trademark or distribution-rights review remains part of the owner H2/H3 release gates
  (plan steps 31–32) and is not claimed as completed here.
